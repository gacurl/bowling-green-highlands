import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  applyMigrations as applyMigrationsAtTarget,
  loadMigrations,
} from "./migration-runner.mjs";

const { Pool } = pg;
const TABLE_PRIVILEGES = [
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "TRUNCATE",
  "REFERENCES",
  "TRIGGER",
];
const EXPECTED_TABLE_PRIVILEGES = {
  admin_owner_credentials: ["SELECT", "INSERT", "UPDATE"],
  operator_availability: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  reservation_requests: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  homepage_content: ["SELECT", "INSERT", "UPDATE"],
};
const SEQUENCE_PRIVILEGES = ["USAGE", "SELECT", "UPDATE"];
const RESERVATION_SEQUENCE = "reservation_requests_sequence_id_seq";
const MIGRATION_IDENTITY_TABLE = "public.bgh_migration_identity";
const PREVIEW_RUNTIME_ROLE = "bgh_preview_app";
const TEST_NEON_PROJECT_ID = "bgh-test-project";
const TEST_PREVIEW_BRANCH_ID = "br-preview-test";
const TEST_PRODUCTION_BRANCH_ID = "br-production-test";

function applyMigrations(options) {
  return applyMigrationsAtTarget({
    expectedNeonBranchId: TEST_PREVIEW_BRANCH_ID,
    expectedNeonProjectId: TEST_NEON_PROJECT_ID,
    target: "preview",
    ...options,
  });
}

function applyProductionMigrations(options) {
  return applyMigrationsAtTarget({
    confirmProduction: true,
    expectedNeonBranchId: TEST_PRODUCTION_BRANCH_ID,
    expectedNeonProjectId: TEST_NEON_PROJECT_ID,
    target: "production",
    ...options,
  });
}

function getTestDatabaseUrl() {
  const databaseUrl = process.env.TEST_DATABASE_URL?.trim();

  if (!databaseUrl) {
    throw new Error("TEST_DATABASE_URL is required for migration tests");
  }

  return databaseUrl;
}

async function createMigrationEnvironment({
  branchMarker = TEST_PREVIEW_BRANCH_ID,
  identityOwner = "migration",
  identityRelation = "table",
  marker = "preview",
  projectMarker = TEST_NEON_PROJECT_ID,
  target = "preview",
} = {}) {
  const suffix = randomUUID().replaceAll("-", "");
  const databaseName = `bgh_migration_${suffix}`;
  const inheritedRole = `bgh_inherited_${suffix}`;
  const runtimeRole =
    target === "preview" ? PREVIEW_RUNTIME_ROLE : `bgh_runtime_${suffix}`;
  const adminPool = new Pool({ connectionString: getTestDatabaseUrl() });

  await adminPool.query(`CREATE ROLE "${inheritedRole}" NOLOGIN`);
  await adminPool.query(`CREATE ROLE "${runtimeRole}" NOLOGIN`);
  await adminPool.query(`GRANT "${inheritedRole}" TO "${runtimeRole}"`);
  await adminPool.query(`CREATE DATABASE "${databaseName}"`);

  const databaseUrl = new URL(getTestDatabaseUrl());
  databaseUrl.pathname = `/${databaseName}`;
  const pool = new Pool({ connectionString: databaseUrl.toString(), max: 4 });
  await pool.query("REVOKE CREATE ON SCHEMA public FROM PUBLIC");

  if (identityRelation === "view") {
    await pool.query(`
      CREATE VIEW ${MIGRATION_IDENTITY_TABLE} AS
      SELECT
        'preview'::text AS migration_target,
        '${TEST_NEON_PROJECT_ID}'::text AS neon_project_id,
        '${TEST_PREVIEW_BRANCH_ID}'::text AS neon_branch_id
    `);
  } else if (identityRelation === "table") {
    await pool.query(`
      CREATE TABLE ${MIGRATION_IDENTITY_TABLE} (
        singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
        migration_target TEXT NOT NULL,
        neon_project_id TEXT NOT NULL,
        neon_branch_id TEXT NOT NULL
      )
    `);

    if (marker !== null && projectMarker !== null && branchMarker !== null) {
      await pool.query(
        `
          INSERT INTO ${MIGRATION_IDENTITY_TABLE} (
            migration_target,
            neon_project_id,
            neon_branch_id
          )
          VALUES ($1, $2, $3)
        `,
        [marker, projectMarker, branchMarker],
      );
    }

    if (identityOwner === "inherited") {
      await pool.query(
        `ALTER TABLE ${MIGRATION_IDENTITY_TABLE} OWNER TO "${inheritedRole}"`,
      );
    }
  }

  return {
    adminPool,
    connectionString: databaseUrl.toString(),
    databaseName,
    inheritedRole,
    pool,
    runtimeRole,
    async cleanup() {
      await pool.end();
      await adminPool.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1",
        [databaseName],
      );
      await adminPool.query(`DROP DATABASE "${databaseName}"`);
      await adminPool.query(`DROP ROLE "${runtimeRole}"`);
      await adminPool.query(`DROP ROLE "${inheritedRole}"`);
      await adminPool.end();
    },
  };
}

async function assertNoMigrationState(pool) {
  const result = await pool.query(`
    SELECT
      to_regclass('public.bgh_schema_migrations') AS migration_table,
      to_regclass('public.admin_owner_credentials') AS credential_table
  `);

  assert.equal(result.rows[0].migration_table, null);
  assert.equal(result.rows[0].credential_table, null);
}

function createIdentityResultPool(rows, relation = {}) {
  const queries = [];
  const client = {
    async query(text) {
      queries.push(text);

      if (text.includes("FROM pg_class AS identity_table")) {
        return {
          rows: [
            {
              migration_role: "migration_role",
              relkind: "r",
              session_role: "migration_role",
              table_owner: "migration_role",
              ...relation,
            },
          ],
        };
      }

      if (text.includes(`FROM ${MIGRATION_IDENTITY_TABLE}`)) {
        return { rows };
      }

      return { rows: [] };
    },
    release() {},
  };

  return {
    pool: {
      async connect() {
        return client;
      },
    },
    queries,
  };
}

async function assertEffectiveRuntimePrivileges(pool, runtimeRole) {
  const schemaPrivileges = await pool.query(
    `
      SELECT
        has_schema_privilege($1, 'public', 'USAGE') AS can_use,
        has_schema_privilege($1, 'public', 'CREATE') AS can_create
    `,
    [runtimeRole],
  );

  assert.equal(schemaPrivileges.rows[0].can_use, true);
  assert.equal(schemaPrivileges.rows[0].can_create, false);

  for (const [table, expectedPrivileges] of Object.entries(
    EXPECTED_TABLE_PRIVILEGES,
  )) {
    for (const privilege of TABLE_PRIVILEGES) {
      const result = await pool.query(
        "SELECT has_table_privilege($1, $2, $3) AS allowed",
        [runtimeRole, table, privilege],
      );

      assert.equal(
        result.rows[0].allowed,
        expectedPrivileges.includes(privilege),
        `${privilege} on ${table}`,
      );
    }
  }

  for (const privilege of TABLE_PRIVILEGES) {
    const result = await pool.query(
      "SELECT has_table_privilege($1, $2, $3) AS allowed",
      [runtimeRole, MIGRATION_IDENTITY_TABLE, privilege],
    );

    assert.equal(result.rows[0].allowed, false, `${privilege} on identity table`);
  }

  for (const privilege of SEQUENCE_PRIVILEGES) {
    const result = await pool.query(
      "SELECT has_sequence_privilege($1, $2, $3) AS allowed",
      [runtimeRole, RESERVATION_SEQUENCE, privilege],
    );

    assert.equal(
      result.rows[0].allowed,
      privilege === "USAGE",
      `${privilege} on ${RESERVATION_SEQUENCE}`,
    );
  }
}

test("migration execution requires an explicit valid target", async () => {
  const pool = {
    async connect() {
      assert.fail("invalid targets must fail before connecting");
    },
  };

  await assert.rejects(
    applyMigrationsAtTarget({ pool, runtimeRole: "bgh_runtime" }),
    /target must be preview or production/,
  );
  await assert.rejects(
    applyMigrationsAtTarget({
      pool,
      runtimeRole: "bgh_runtime",
      target: "staging",
    }),
    /target must be preview or production/,
  );
});

test("migration execution requires explicit valid expected Neon IDs", async () => {
  const pool = {
    async connect() {
      assert.fail("invalid expected IDs must fail before connecting");
    },
  };
  const cases = [
    { expectedNeonProjectId: undefined },
    { expectedNeonProjectId: "INVALID" },
    { expectedNeonBranchId: undefined },
    { expectedNeonBranchId: "preview" },
  ];

  for (const overrides of cases) {
    await assert.rejects(
      applyMigrationsAtTarget({
        expectedNeonBranchId: TEST_PREVIEW_BRANCH_ID,
        expectedNeonProjectId: TEST_NEON_PROJECT_ID,
        pool,
        runtimeRole: PREVIEW_RUNTIME_ROLE,
        target: "preview",
        ...overrides,
      }),
      /Expected Neon (project|branch) ID is required and must be valid/,
    );
  }
});

test("Preview migrations require the fixed Preview runtime role", async () => {
  const pool = {
    async connect() {
      assert.fail("an invalid Preview runtime role must fail before connecting");
    },
  };

  await assert.rejects(
    applyMigrations({ pool, runtimeRole: "another_runtime_role" }),
    /Preview migrations require runtime role bgh_preview_app/,
  );
});

test("missing and malformed database identity fails before writes", async () => {
  for (const [options, expectedError] of [
    [{ identityRelation: null }, /identity table is missing/],
    [{ marker: null }, /identity row is missing/],
    [{ marker: "staging" }, /target marker is malformed/],
  ]) {
    const environment = await createMigrationEnvironment(options);

    try {
      await assert.rejects(
        applyMigrations({
          pool: environment.pool,
          runtimeRole: environment.runtimeRole,
        }),
        expectedError,
      );
      await assertNoMigrationState(environment.pool);
    } finally {
      await environment.cleanup();
    }
  }
});

test("duplicate database identity rows fail before writes", async () => {
  const identityResult = createIdentityResultPool([
    {
      migration_target: "preview",
      neon_project_id: TEST_NEON_PROJECT_ID,
      neon_branch_id: TEST_PREVIEW_BRANCH_ID,
    },
    {
      migration_target: "production",
      neon_project_id: "another-project",
      neon_branch_id: "br-another-branch",
    },
  ]);

  await assert.rejects(
    applyMigrations({
      pool: identityResult.pool,
      runtimeRole: PREVIEW_RUNTIME_ROLE,
    }),
    /identity row is duplicated/,
  );
  assert.equal(
    identityResult.queries.some((query) => query.includes("CREATE TABLE")),
    false,
  );
});

test("Neon identity markers are required, valid, and target-specific", async () => {
  const cases = [
    {
      options: { projectMarker: "INVALID" },
      expectedError: /project ID marker is malformed/,
    },
    {
      options: { branchMarker: "preview" },
      expectedError: /branch ID marker is malformed/,
    },
    {
      options: { projectMarker: "copied-production-project" },
      expectedError: /project ID does not match/,
    },
    {
      options: { branchMarker: TEST_PRODUCTION_BRANCH_ID },
      expectedError: /branch ID does not match/,
    },
  ];

  for (const { expectedError, options } of cases) {
    const environment = await createMigrationEnvironment(options);

    try {
      await assert.rejects(
        applyMigrations({
          pool: environment.pool,
          runtimeRole: environment.runtimeRole,
        }),
        expectedError,
      );
      await assertNoMigrationState(environment.pool);
    } finally {
      await environment.cleanup();
    }
  }
});

test("identity must be an ordinary table owned by the login role", async () => {
  for (const [options, expectedError] of [
    [{ identityRelation: "view" }, /must be an ordinary table/],
    [{ identityOwner: "inherited" }, /owned by the authenticated migration role/],
  ]) {
    const environment = await createMigrationEnvironment(options);

    try {
      await assert.rejects(
        applyMigrations({
          pool: environment.pool,
          runtimeRole: environment.runtimeRole,
        }),
        expectedError,
      );
      await assertNoMigrationState(environment.pool);
    } finally {
      await environment.cleanup();
    }
  }

  const roleMismatch = createIdentityResultPool([], {
    session_role: "authenticated_role",
  });
  await assert.rejects(
    applyMigrations({
      pool: roleMismatch.pool,
      runtimeRole: PREVIEW_RUNTIME_ROLE,
    }),
    /owned by the authenticated migration role/,
  );
});

test("effective runtime and PUBLIC identity access fails before writes", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);

  await environment.pool.query(
    `GRANT SELECT ON ${MIGRATION_IDENTITY_TABLE} TO PUBLIC`,
  );
  await assert.rejects(
    applyMigrations({
      pool: environment.pool,
      runtimeRole: environment.runtimeRole,
    }),
    /must not have SELECT on migration identity/,
  );
  await assertNoMigrationState(environment.pool);
  await environment.pool.query(
    `REVOKE SELECT ON ${MIGRATION_IDENTITY_TABLE} FROM PUBLIC`,
  );

  await environment.pool.query(
    `GRANT SELECT ON ${MIGRATION_IDENTITY_TABLE} TO "${environment.inheritedRole}"`,
  );
  await assert.rejects(
    applyMigrations({
      pool: environment.pool,
      runtimeRole: environment.runtimeRole,
    }),
    /must not have SELECT on migration identity/,
  );
  await assertNoMigrationState(environment.pool);
  await environment.pool.query(
    `REVOKE SELECT ON ${MIGRATION_IDENTITY_TABLE} FROM "${environment.inheritedRole}"`,
  );

  await environment.pool.query(
    `GRANT UPDATE (neon_branch_id) ON ${MIGRATION_IDENTITY_TABLE} TO "${environment.inheritedRole}"`,
  );
  await assert.rejects(
    applyMigrations({
      pool: environment.pool,
      runtimeRole: environment.runtimeRole,
    }),
    /must not have column UPDATE on migration identity/,
  );
  await assertNoMigrationState(environment.pool);
});

test("database target mismatch and unconfirmed Production fail before writes", async () => {
  const environment = await createMigrationEnvironment({
    branchMarker: TEST_PRODUCTION_BRANCH_ID,
    marker: "production",
  });

  try {
    await assert.rejects(
      applyMigrations({
        pool: environment.pool,
        runtimeRole: environment.runtimeRole,
      }),
      /does not match/,
    );
    await assertNoMigrationState(environment.pool);

    await assert.rejects(
      applyMigrationsAtTarget({
        expectedNeonBranchId: TEST_PRODUCTION_BRANCH_ID,
        expectedNeonProjectId: TEST_NEON_PROJECT_ID,
        pool: environment.pool,
        runtimeRole: environment.runtimeRole,
        target: "production",
      }),
      /requires explicit confirmation/,
    );
    await assertNoMigrationState(environment.pool);
  } finally {
    await environment.cleanup();
  }
});

test("database-scoped target ignores session and role spoofing", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);
  const client = await environment.pool.connect();
  const identifiers = await client.query(`
    SELECT
      quote_ident(current_user) AS role,
      quote_ident(current_database()) AS database
  `);

  await client.query(
    `ALTER ROLE ${identifiers.rows[0].role} IN DATABASE ${identifiers.rows[0].database} ` +
      "SET bgh.migration_target TO 'production'",
  );
  await client.query(
    `ALTER ROLE ${identifiers.rows[0].role} IN DATABASE ${identifiers.rows[0].database} ` +
      "SET bgh.neon_project_id TO 'spoofed-project'",
  );
  await client.query(
    `ALTER ROLE ${identifiers.rows[0].role} IN DATABASE ${identifiers.rows[0].database} ` +
      "SET bgh.neon_branch_id TO 'br-spoofed-branch'",
  );
  await client.query("SET bgh.migration_target TO 'production'");
  await client.query("SET bgh.neon_project_id TO 'spoofed-project'");
  await client.query("SET bgh.neon_branch_id TO 'br-spoofed-branch'");
  await applyMigrations({
    pool: {
      async connect() {
        return client;
      },
    },
    runtimeRole: environment.runtimeRole,
  });

  assert.equal(
    (
      await environment.pool.query(
        "SELECT count(*)::int AS count FROM bgh_schema_migrations",
      )
    ).rows[0].count,
    7,
  );
});

test("confirmed Production target applies migrations", async (t) => {
  const environment = await createMigrationEnvironment({
    branchMarker: TEST_PRODUCTION_BRANCH_ID,
    marker: "production",
    target: "production",
  });
  t.after(environment.cleanup);

  const result = await applyProductionMigrations({
    pool: environment.pool,
    runtimeRole: environment.runtimeRole,
  });

  assert.deepEqual(result, [
    "0001_durable_persistence.sql",
    "0002_operator_availability_windows.sql",
    "0003_reservation_start_conflict_key.sql",
    "0004_stripe_checkout_session_guard.sql",
    "0005_reservation_session_intervals.sql",
    "0006_reservation_duration_conflicts.sql",
    "0007_operator_offered_arrivals.sql",
  ]);
  await assertEffectiveRuntimePrivileges(
    environment.pool,
    environment.runtimeRole,
  );
});

test("availability windows migration backfills and constrains legacy rows", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);
  const migrations = await loadMigrations();

  assert.deepEqual(
    migrations.map((migration) => migration.filename),
    [
      "0001_durable_persistence.sql",
      "0002_operator_availability_windows.sql",
      "0003_reservation_start_conflict_key.sql",
      "0004_stripe_checkout_session_guard.sql",
      "0005_reservation_session_intervals.sql",
      "0006_reservation_duration_conflicts.sql",
      "0007_operator_offered_arrivals.sql",
    ],
  );

  await environment.pool.query(migrations[0].sql);
  await environment.pool.query(`
    INSERT INTO operator_availability (availability_date, mode)
    VALUES
      ('2026-06-14', 'available'),
      ('2026-06-15', 'unavailable')
  `);
  await environment.pool.query(migrations[1].sql);

  const rows = await environment.pool.query(`
    SELECT
      availability_date::text AS availability_date,
      duration_minutes,
      mode,
      start_minute
    FROM operator_availability
    ORDER BY availability_date ASC
  `);

  assert.deepEqual(rows.rows, [
    {
      availability_date: "2026-06-14",
      duration_minutes: 120,
      mode: "available",
      start_minute: 540,
    },
    {
      availability_date: "2026-06-15",
      duration_minutes: null,
      mode: "unavailable",
      start_minute: null,
    },
  ]);
  await assert.rejects(
    environment.pool.query(`
      INSERT INTO operator_availability (
        availability_date,
        duration_minutes,
        mode,
        start_minute
      )
      VALUES ('2026-06-16', 15, 'available', 540)
    `),
    /operator_availability_valid_window/,
  );
  await assert.rejects(
    environment.pool.query(`
      INSERT INTO operator_availability (
        availability_date,
        duration_minutes,
        mode,
        start_minute
      )
      VALUES ('2026-06-17', 20, 'unavailable', 540)
    `),
    /operator_availability_valid_window/,
  );
});

test("reservation conflict migration preserves raw values and enforces normalized starts", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);
  const migrations = await loadMigrations();

  await environment.pool.query(migrations[0].sql);
  await environment.pool.query(`
    INSERT INTO reservation_requests (
      id,
      created_at,
      event_type,
      guest_email,
      guest_name,
      request_notes,
      requested_dates,
      status
    )
    VALUES
      (
        'legacy-accepted',
        '2026-06-14T08:00:00.000Z',
        'farm_stay',
        'legacy@example.com',
        'Legacy Guest',
        '',
        '2026-06-14 09:00 to 09:30',
        'accepted'
      ),
      (
        'preferred-accepted',
        '2026-06-14T08:05:00.000Z',
        'retreat',
        'preferred@example.com',
        'Preferred Guest',
        '',
        '2026-06-14 10:00',
        'accepted'
      ),
      (
        'pending-match',
        '2026-06-14T08:10:00.000Z',
        'wedding',
        'pending@example.com',
        'Pending Guest',
        '',
        '2026-06-14 09:00',
        'pending'
      ),
      (
        'declined-match',
        '2026-06-14T08:15:00.000Z',
        'other',
        'declined@example.com',
        'Declined Guest',
        '',
        '2026-06-14 09:00',
        'declined'
      ),
      (
        'unrecognized-accepted',
        '2026-06-14T08:20:00.000Z',
        'other',
        'unrecognized@example.com',
        'Unrecognized Guest',
        '',
        'legacy free-form value',
        'accepted'
      )
  `);

  await environment.pool.query(migrations[2].sql);

  const rows = await environment.pool.query(`
    SELECT id, requested_dates, requested_start_key, status
    FROM reservation_requests
    ORDER BY sequence_id ASC
  `);

  assert.deepEqual(rows.rows, [
    {
      id: "legacy-accepted",
      requested_dates: "2026-06-14 09:00 to 09:30",
      requested_start_key: "2026-06-14 09:00",
      status: "accepted",
    },
    {
      id: "preferred-accepted",
      requested_dates: "2026-06-14 10:00",
      requested_start_key: "2026-06-14 10:00",
      status: "accepted",
    },
    {
      id: "pending-match",
      requested_dates: "2026-06-14 09:00",
      requested_start_key: "2026-06-14 09:00",
      status: "pending",
    },
    {
      id: "declined-match",
      requested_dates: "2026-06-14 09:00",
      requested_start_key: "2026-06-14 09:00",
      status: "declined",
    },
    {
      id: "unrecognized-accepted",
      requested_dates: "legacy free-form value",
      requested_start_key: "legacy free-form value",
      status: "accepted",
    },
  ]);

  const index = await environment.pool.query(`
    SELECT pg_get_indexdef(
      'reservation_requests_one_accepted_exact_slot'::regclass
    ) AS definition
  `);

  assert.match(index.rows[0].definition, /UNIQUE INDEX/);
  assert.match(index.rows[0].definition, /\(requested_start_key\)/);
  assert.match(index.rows[0].definition, /status = 'accepted'/);
  await assert.rejects(
    environment.pool.query(`
      INSERT INTO reservation_requests (
        id,
        created_at,
        event_type,
        guest_email,
        guest_name,
        request_notes,
        requested_dates,
        status
      )
      VALUES (
        'duplicate-preferred',
        '2026-06-14T08:25:00.000Z',
        'farm_stay',
        'duplicate@example.com',
        'Duplicate Guest',
        '',
        '2026-06-14 09:00',
        'accepted'
      )
    `),
    /reservation_requests_one_accepted_exact_slot/,
  );
});

test("reservation conflict migration rolls back atomically on accepted-key collisions", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);
  const migrations = await loadMigrations();

  await environment.pool.query(migrations[0].sql);
  await environment.pool.query(`
    INSERT INTO reservation_requests (
      id,
      created_at,
      event_type,
      guest_email,
      guest_name,
      request_notes,
      requested_dates,
      status
    )
    VALUES
      (
        'legacy-collision',
        '2026-06-14T08:00:00.000Z',
        'farm_stay',
        'legacy-collision@example.com',
        'Legacy Collision',
        '',
        '2026-06-14 09:00 to 09:30',
        'accepted'
      ),
      (
        'preferred-collision',
        '2026-06-14T08:05:00.000Z',
        'retreat',
        'preferred-collision@example.com',
        'Preferred Collision',
        '',
        '2026-06-14 09:00',
        'accepted'
      )
  `);

  const client = await environment.pool.connect();

  try {
    await client.query("BEGIN");
    await assert.rejects(
      client.query(migrations[2].sql),
      /accepted reservations share a date\/start time/,
    );
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }

  const generatedColumn = await environment.pool.query(`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'reservation_requests'
      AND column_name = 'requested_start_key'
  `);
  const originalIndex = await environment.pool.query(`
    SELECT pg_get_indexdef(
      'reservation_requests_one_accepted_exact_slot'::regclass
    ) AS definition
  `);
  const acceptedRows = await environment.pool.query(`
    SELECT requested_dates
    FROM reservation_requests
    WHERE status = 'accepted'
    ORDER BY sequence_id ASC
  `);

  assert.deepEqual(generatedColumn.rows, []);
  assert.match(originalIndex.rows[0].definition, /\(requested_dates\)/);
  assert.doesNotMatch(originalIndex.rows[0].definition, /requested_start_key/);
  assert.deepEqual(
    acceptedRows.rows.map((row) => row.requested_dates),
    ["2026-06-14 09:00 to 09:30", "2026-06-14 09:00"],
  );
});

test("Checkout Session guard migration backfills safely and enforces session ownership", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);
  const migrations = await loadMigrations();

  for (const migration of migrations.slice(0, 3)) {
    await environment.pool.query(migration.sql);
  }
  await environment.pool.query(`
    INSERT INTO reservation_requests (
      id,
      created_at,
      event_type,
      guest_email,
      guest_name,
      request_notes,
      requested_dates,
      status
    )
    VALUES
      (
        'checkout-legacy-one',
        '2026-06-14T08:00:00.000Z',
        'farm_stay',
        'legacy-one@example.com',
        'Legacy One',
        '',
        '2026-09-01 09:00',
        'accepted'
      ),
      (
        'checkout-legacy-two',
        '2026-06-14T08:05:00.000Z',
        'retreat',
        'legacy-two@example.com',
        'Legacy Two',
        '',
        '2026-09-02 09:00',
        'accepted'
      )
  `);

  await environment.pool.query(migrations[3].sql);

  const backfilled = await environment.pool.query(`
    SELECT
      id,
      stripe_checkout_session_id,
      stripe_checkout_session_retryable
    FROM reservation_requests
    ORDER BY sequence_id ASC
  `);

  assert.deepEqual(backfilled.rows, [
    {
      id: "checkout-legacy-one",
      stripe_checkout_session_id: null,
      stripe_checkout_session_retryable: false,
    },
    {
      id: "checkout-legacy-two",
      stripe_checkout_session_id: null,
      stripe_checkout_session_retryable: false,
    },
  ]);
  await assert.rejects(
    environment.pool.query(`
      UPDATE reservation_requests
      SET stripe_checkout_session_retryable = TRUE
      WHERE id = 'checkout-legacy-one'
    `),
    /reservation_requests_checkout_retryable_requires_session/,
  );
  await environment.pool.query(`
    UPDATE reservation_requests
    SET stripe_checkout_session_id = 'cs_test_unique'
    WHERE id = 'checkout-legacy-one'
  `);
  await assert.rejects(
    environment.pool.query(`
      UPDATE reservation_requests
      SET stripe_checkout_session_id = 'cs_test_unique'
      WHERE id = 'checkout-legacy-two'
    `),
    /reservation_requests_stripe_checkout_session_id_unique/,
  );
});

test("reservation session migration backfills only reliable intervals", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);
  const migrations = await loadMigrations();

  for (const migration of migrations.slice(0, 4)) {
    await environment.pool.query(migration.sql);
  }
  await environment.pool.query(`
    INSERT INTO reservation_requests (
      id,
      created_at,
      event_type,
      guest_email,
      guest_name,
      payment_status,
      request_notes,
      requested_dates,
      status,
      status_updated_at,
      stripe_checkout_session_id,
      stripe_checkout_session_retryable
    )
    VALUES
      (
        'reliable-range',
        '2026-06-14T08:00:00.000Z',
        'farm_stay',
        'range@example.com',
        'Range Guest',
        'paid',
        '',
        '2026-06-14 09:00 to 09:30',
        'accepted',
        '2026-06-15T08:00:00.000Z',
        'cs_test_preserved',
        FALSE
      ),
      (
        'known-start',
        '2026-06-14T08:05:00.000Z',
        'retreat',
        'start@example.com',
        'Start Guest',
        'unpaid',
        '',
        '2026-06-15 10:15',
        'pending',
        NULL,
        NULL,
        FALSE
      ),
      (
        'free-form',
        '2026-06-14T08:10:00.000Z',
        'other',
        'free-form@example.com',
        'Free Form Guest',
        'unpaid',
        '',
        'legacy free-form value',
        'declined',
        '2026-06-15T08:10:00.000Z',
        NULL,
        FALSE
      ),
      (
        'invalid-date',
        '2026-06-14T08:15:00.000Z',
        'wedding',
        'invalid-date@example.com',
        'Invalid Date Guest',
        'unpaid',
        '',
        '2026-02-30 11:00 to 11:30',
        'pending',
        NULL,
        NULL,
        FALSE
      ),
      (
        'invalid-clock',
        '2026-06-14T08:20:00.000Z',
        'farm_stay',
        'invalid-clock@example.com',
        'Invalid Clock Guest',
        'unpaid',
        '',
        '2026-06-16 24:00',
        'pending',
        NULL,
        NULL,
        FALSE
      ),
      (
        'equal-range',
        '2026-06-14T08:25:00.000Z',
        'retreat',
        'equal@example.com',
        'Equal Guest',
        'unpaid',
        '',
        '2026-06-17 12:00 to 12:00',
        'pending',
        NULL,
        NULL,
        FALSE
      ),
      (
        'overnight-range',
        '2026-06-14T08:30:00.000Z',
        'other',
        'overnight@example.com',
        'Overnight Guest',
        'unpaid',
        '',
        '2026-06-18 23:30 to 00:30',
        'pending',
        NULL,
        NULL,
        FALSE
      )
  `);

  await environment.pool.query(migrations[4].sql);

  const rows = await environment.pool.query(`
    SELECT
      id,
      payment_status,
      requested_dates,
      session_date::text AS session_date,
      session_duration_minutes,
      session_start_minute,
      status,
      status_updated_at,
      stripe_checkout_session_id,
      stripe_checkout_session_retryable
    FROM reservation_requests
    ORDER BY sequence_id ASC
  `);

  assert.deepEqual(rows.rows, [
    {
      id: "reliable-range",
      payment_status: "paid",
      requested_dates: "2026-06-14 09:00 to 09:30",
      session_date: "2026-06-14",
      session_duration_minutes: 30,
      session_start_minute: 540,
      status: "accepted",
      status_updated_at: "2026-06-15T08:00:00.000Z",
      stripe_checkout_session_id: "cs_test_preserved",
      stripe_checkout_session_retryable: false,
    },
    {
      id: "known-start",
      payment_status: "unpaid",
      requested_dates: "2026-06-15 10:15",
      session_date: "2026-06-15",
      session_duration_minutes: null,
      session_start_minute: 615,
      status: "pending",
      status_updated_at: null,
      stripe_checkout_session_id: null,
      stripe_checkout_session_retryable: false,
    },
    {
      id: "free-form",
      payment_status: "unpaid",
      requested_dates: "legacy free-form value",
      session_date: null,
      session_duration_minutes: null,
      session_start_minute: null,
      status: "declined",
      status_updated_at: "2026-06-15T08:10:00.000Z",
      stripe_checkout_session_id: null,
      stripe_checkout_session_retryable: false,
    },
    ...["invalid-date", "invalid-clock", "equal-range", "overnight-range"].map(
      (id) => ({
        id,
        payment_status: "unpaid",
        requested_dates: {
          "invalid-date": "2026-02-30 11:00 to 11:30",
          "invalid-clock": "2026-06-16 24:00",
          "equal-range": "2026-06-17 12:00 to 12:00",
          "overnight-range": "2026-06-18 23:30 to 00:30",
        }[id],
        session_date: null,
        session_duration_minutes: null,
        session_start_minute: null,
        status: "pending",
        status_updated_at: null,
        stripe_checkout_session_id: null,
        stripe_checkout_session_retryable: false,
      }),
    ),
  ]);

  await assert.rejects(
    environment.pool.query(`
      UPDATE reservation_requests
      SET session_date = NULL
      WHERE id = 'known-start'
    `),
    /reservation_requests_session_start_complete/,
  );
  await assert.rejects(
    environment.pool.query(`
      UPDATE reservation_requests
      SET session_start_minute = 616
      WHERE id = 'known-start'
    `),
    /reservation_requests_session_snapshot_matches_request/,
  );
  await assert.rejects(
    environment.pool.query(`
      UPDATE reservation_requests
      SET session_start_minute = 1440
      WHERE id = 'known-start'
    `),
    /reservation_requests_session_(start_minute_valid|snapshot_matches_request)/,
  );
  await assert.rejects(
    environment.pool.query(`
      UPDATE reservation_requests
      SET session_duration_minutes = 0
      WHERE id = 'known-start'
    `),
    /reservation_requests_session_duration_valid/,
  );
  await assert.rejects(
    environment.pool.query(`
      UPDATE reservation_requests
      SET session_duration_minutes = 826
      WHERE id = 'known-start'
    `),
    /reservation_requests_session_duration_valid/,
  );
  await environment.pool.query(`
    UPDATE reservation_requests
    SET session_duration_minutes = 825
    WHERE id = 'known-start'
  `);
  await assert.rejects(
    environment.pool.query(`
      UPDATE reservation_requests
      SET session_duration_minutes = 31
      WHERE id = 'reliable-range'
    `),
    /reservation_requests_session_snapshot_matches_request/,
  );

  const index = await environment.pool.query(`
    SELECT pg_get_indexdef(
      'reservation_requests_one_accepted_exact_slot'::regclass
    ) AS definition
  `);

  assert.match(index.rows[0].definition, /\(requested_start_key\)/);
  assert.match(index.rows[0].definition, /status = 'accepted'/);
});

test("reservation duration conflict migration enforces accepted intervals and preserves payment transitions", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);
  const migrations = await loadMigrations();

  for (const migration of migrations.slice(0, 5)) {
    await environment.pool.query(migration.sql);
  }
  await environment.pool.query(`
    INSERT INTO reservation_requests (
      id,
      created_at,
      event_type,
      guest_email,
      guest_name,
      payment_status,
      request_notes,
      requested_dates,
      session_date,
      session_duration_minutes,
      session_start_minute,
      status
    )
    VALUES
      (
        'accepted-base',
        '2026-06-14T08:00:00.000Z',
        'farm_stay',
        'accepted-base@example.com',
        'Accepted Base',
        'unpaid',
        '',
        '2026-07-01 09:00 to 10:00',
        '2026-07-01',
        60,
        540,
        'accepted'
      ),
      (
        'accepted-adjacent',
        '2026-06-14T08:05:00.000Z',
        'retreat',
        'accepted-adjacent@example.com',
        'Accepted Adjacent',
        'unpaid',
        '',
        '2026-07-01 10:00 to 11:00',
        '2026-07-01',
        60,
        600,
        'accepted'
      ),
      (
        'pending-overlap',
        '2026-06-14T08:10:00.000Z',
        'wedding',
        'pending-overlap@example.com',
        'Pending Overlap',
        'unpaid',
        '',
        '2026-07-01 09:30 to 10:30',
        '2026-07-01',
        60,
        570,
        'pending'
      ),
      (
        'declined-overlap',
        '2026-06-14T08:15:00.000Z',
        'other',
        'declined-overlap@example.com',
        'Declined Overlap',
        'unpaid',
        '',
        '2026-07-01 09:15 to 09:45',
        '2026-07-01',
        30,
        555,
        'declined'
      ),
      (
        'capture-duration',
        '2026-06-14T08:20:00.000Z',
        'farm_stay',
        'capture-duration@example.com',
        'Capture Duration',
        'unpaid',
        '',
        '2026-07-02 09:00',
        '2026-07-02',
        NULL,
        540,
        'pending'
      ),
      (
        'known-duration',
        '2026-06-14T08:25:00.000Z',
        'retreat',
        'known-duration@example.com',
        'Known Duration',
        'unpaid',
        '',
        '2026-07-03 13:00 to 14:00',
        '2026-07-03',
        60,
        780,
        'pending'
      ),
      (
        'independent-decline',
        '2026-06-14T08:30:00.000Z',
        'wedding',
        'independent-decline@example.com',
        'Independent Decline',
        'unpaid',
        '',
        '2026-07-04 11:00',
        '2026-07-04',
        NULL,
        660,
        'pending'
      )
  `);

  await environment.pool.query(migrations[5].sql);

  const overlapConstraint = await environment.pool.query(`
    SELECT pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE conname = 'reservation_requests_no_accepted_session_overlap'
  `);

  assert.equal(overlapConstraint.rows.length, 1);
  assert.match(overlapConstraint.rows[0].definition, /EXCLUDE USING gist/);
  assert.match(overlapConstraint.rows[0].definition, /int8range/);
  assert.match(overlapConstraint.rows[0].definition, /WITH &&/);
  assert.match(overlapConstraint.rows[0].definition, /status = 'accepted'/);

  await assert.rejects(
    environment.pool.query(`
      UPDATE reservation_requests
      SET status = 'accepted'
      WHERE id = 'pending-overlap'
    `),
    /reservation_requests_no_accepted_session_overlap/,
  );
  assert.equal(
    (
      await environment.pool.query(`
        SELECT status
        FROM reservation_requests
        WHERE id = 'pending-overlap'
      `)
    ).rows[0].status,
    "pending",
  );

  for (const mutation of [
    "SET status = 'declined'",
    "SET requested_dates = '2026-07-01 09:00'",
    "SET session_date = '2026-07-02'",
    "SET session_start_minute = 541",
    "SET session_duration_minutes = 61",
  ]) {
    await assert.rejects(
      environment.pool.query(`
        UPDATE reservation_requests
        ${mutation}
        WHERE id = 'accepted-base'
      `),
      /Accepted reservation session snapshot is immutable/,
    );
  }

  await assert.rejects(
    environment.pool.query(`
      INSERT INTO reservation_requests (
        id,
        created_at,
        event_type,
        guest_email,
        guest_name,
        request_notes,
        requested_dates,
        session_date,
        session_start_minute,
        status
      )
      VALUES (
        'incomplete-accepted',
        '2026-06-14T08:35:00.000Z',
        'other',
        'incomplete-accepted@example.com',
        'Incomplete Accepted',
        '',
        '2026-07-05 09:00',
        '2026-07-05',
        540,
        'accepted'
      )
    `),
    /Accepted reservations require a complete session interval/,
  );
  await assert.rejects(
    environment.pool.query(`
      UPDATE reservation_requests
      SET status = 'accepted'
      WHERE id = 'independent-decline'
    `),
    /Accepted reservations require a complete session interval/,
  );

  await environment.pool.query(`
    UPDATE reservation_requests
    SET session_duration_minutes = 90,
        status = 'accepted'
    WHERE id = 'capture-duration'
  `);
  await environment.pool.query(`
    UPDATE reservation_requests
    SET status = 'accepted'
    WHERE id = 'known-duration'
  `);
  await environment.pool.query(`
    UPDATE reservation_requests
    SET status = 'declined'
    WHERE id = 'independent-decline'
  `);
  await environment.pool.query(`
    UPDATE reservation_requests
    SET stripe_checkout_session_id = 'cs_test_b1',
        stripe_checkout_session_retryable = TRUE
    WHERE id = 'accepted-base'
  `);
  await environment.pool.query(`
    UPDATE reservation_requests
    SET payment_status = 'paid'
    WHERE id = 'accepted-base'
  `);

  const legitimateUpdates = await environment.pool.query(`
    SELECT
      id,
      payment_status,
      session_duration_minutes,
      status,
      stripe_checkout_session_id,
      stripe_checkout_session_retryable
    FROM reservation_requests
    WHERE id IN (
      'accepted-base',
      'capture-duration',
      'known-duration',
      'independent-decline'
    )
    ORDER BY id ASC
  `);

  assert.deepEqual(legitimateUpdates.rows, [
    {
      id: "accepted-base",
      payment_status: "paid",
      session_duration_minutes: 60,
      status: "accepted",
      stripe_checkout_session_id: "cs_test_b1",
      stripe_checkout_session_retryable: true,
    },
    {
      id: "capture-duration",
      payment_status: "unpaid",
      session_duration_minutes: 90,
      status: "accepted",
      stripe_checkout_session_id: null,
      stripe_checkout_session_retryable: false,
    },
    {
      id: "independent-decline",
      payment_status: "unpaid",
      session_duration_minutes: null,
      status: "declined",
      stripe_checkout_session_id: null,
      stripe_checkout_session_retryable: false,
    },
    {
      id: "known-duration",
      payment_status: "unpaid",
      session_duration_minutes: 60,
      status: "accepted",
      stripe_checkout_session_id: null,
      stripe_checkout_session_retryable: false,
    },
  ]);

  const exactStartIndex = await environment.pool.query(`
    SELECT pg_get_indexdef(
      'reservation_requests_one_accepted_exact_slot'::regclass
    ) AS definition
  `);

  assert.match(exactStartIndex.rows[0].definition, /UNIQUE INDEX/);
  assert.match(exactStartIndex.rows[0].definition, /requested_start_key/);
});

test("reservation duration conflict migration rejects incomplete accepted intervals atomically", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);
  const migrations = await loadMigrations();

  for (const migration of migrations.slice(0, 5)) {
    await environment.pool.query(migration.sql);
  }
  await environment.pool.query(`
    INSERT INTO reservation_requests (
      id,
      created_at,
      event_type,
      guest_email,
      guest_name,
      request_notes,
      requested_dates,
      session_date,
      session_start_minute,
      status
    )
    VALUES
      (
        'accepted-missing-duration',
        '2026-06-14T08:00:00.000Z',
        'farm_stay',
        'accepted-missing-duration@example.com',
        'Accepted Missing Duration',
        '',
        '2026-07-01 09:00',
        '2026-07-01',
        540,
        'accepted'
      ),
      (
        'accepted-missing-session',
        '2026-06-14T08:05:00.000Z',
        'other',
        'accepted-missing-session@example.com',
        'Accepted Missing Session',
        '',
        'legacy free-form value',
        NULL,
        NULL,
        'accepted'
      )
  `);
  const client = await environment.pool.connect();

  try {
    await client.query("BEGIN");
    await assert.rejects(
      client.query(migrations[5].sql),
      /accepted reservations have incomplete session intervals/,
    );
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }

  const migrationObjects = await environment.pool.query(`
    SELECT
      to_regprocedure(
        'public.enforce_reservation_accepted_session_integrity()'
      ) AS integrity_function,
      EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'reservation_requests_no_accepted_session_overlap'
      ) AS overlap_constraint,
      EXISTS (
        SELECT 1
        FROM pg_trigger
        WHERE tgname IN (
          'reservation_requests_require_complete_accepted_interval',
          'reservation_requests_protect_accepted_session'
        )
      ) AS integrity_triggers
  `);

  assert.deepEqual(migrationObjects.rows[0], {
    integrity_function: null,
    integrity_triggers: false,
    overlap_constraint: false,
  });
  assert.equal(
    (
      await environment.pool.query(`
        SELECT count(*)::int AS count
        FROM reservation_requests
        WHERE status = 'accepted'
      `)
    ).rows[0].count,
    2,
  );
});

test("reservation duration conflict migration rejects existing accepted overlaps atomically", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);
  const migrations = await loadMigrations();

  for (const migration of migrations.slice(0, 5)) {
    await environment.pool.query(migration.sql);
  }
  await environment.pool.query(`
    INSERT INTO reservation_requests (
      id,
      created_at,
      event_type,
      guest_email,
      guest_name,
      request_notes,
      requested_dates,
      session_date,
      session_duration_minutes,
      session_start_minute,
      status
    )
    VALUES
      (
        'accepted-first-overlap',
        '2026-06-14T08:00:00.000Z',
        'farm_stay',
        'accepted-first-overlap@example.com',
        'Accepted First Overlap',
        '',
        '2026-07-01 09:00 to 10:00',
        '2026-07-01',
        60,
        540,
        'accepted'
      ),
      (
        'accepted-second-overlap',
        '2026-06-14T08:05:00.000Z',
        'retreat',
        'accepted-second-overlap@example.com',
        'Accepted Second Overlap',
        '',
        '2026-07-01 09:30 to 10:30',
        '2026-07-01',
        60,
        570,
        'accepted'
      )
  `);
  const client = await environment.pool.connect();

  try {
    await client.query("BEGIN");
    await assert.rejects(
      client.query(migrations[5].sql),
      /accepted reservation intervals overlap/,
    );
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }

  const migrationObjects = await environment.pool.query(`
    SELECT
      to_regprocedure(
        'public.enforce_reservation_accepted_session_integrity()'
      ) AS integrity_function,
      EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'reservation_requests_no_accepted_session_overlap'
      ) AS overlap_constraint,
      EXISTS (
        SELECT 1
        FROM pg_trigger
        WHERE tgname IN (
          'reservation_requests_require_complete_accepted_interval',
          'reservation_requests_protect_accepted_session'
        )
      ) AS integrity_triggers
  `);

  assert.deepEqual(migrationObjects.rows[0], {
    integrity_function: null,
    integrity_triggers: false,
    overlap_constraint: false,
  });
  assert.equal(
    (
      await environment.pool.query(`
        SELECT count(*)::int AS count
        FROM reservation_requests
        WHERE status = 'accepted'
      `)
    ).rows[0].count,
    2,
  );
});

test("explicit arrivals preserve legacy rows and enforce one canonical schedule", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);
  const migrations = await loadMigrations();
  for (const migration of migrations.slice(0, 6)) {
    await environment.pool.query(migration.sql);
  }

  await environment.pool.query(`
    INSERT INTO operator_availability (availability_date, mode, start_minute, duration_minutes)
    VALUES ('2026-06-14', 'available', 540, 120),
           ('2026-06-15', 'unavailable', NULL, NULL)
  `);
  await environment.pool.query(migrations[6].sql);
  const { rows } = await environment.pool.query(`
    SELECT mode, start_minute, duration_minutes, arrival_minutes, session_duration_minutes
    FROM operator_availability ORDER BY availability_date
  `);
  assert.deepEqual(rows, [
    { mode: "available", start_minute: 540, duration_minutes: 120,
      arrival_minutes: null, session_duration_minutes: null },
    { mode: "unavailable", start_minute: null, duration_minutes: null,
      arrival_minutes: null, session_duration_minutes: null },
  ]);

  const save = (arrivals, duration) => environment.pool.query(`
    UPDATE operator_availability
    SET duration_minutes = 501, arrival_minutes = $1, session_duration_minutes = $2
    WHERE availability_date = '2026-06-14'
  `, [arrivals, duration]);

  for (const [arrivals, duration] of [
    [null, 21], [[540], null], [[540], 19], [[540], 481],
    [[], 21], [[null], 21], [[[540], [561]], 21], [[539], 21],
    [[540, 540], 21], [[540, 560], 21], [[561, 540], 21], [[1021], 21],
  ]) {
    await assert.rejects(save(arrivals, duration), { code: "23514" });
  }

  await save([540, 561, 1020], 21);
  await assert.rejects(environment.pool.query(`
    UPDATE operator_availability SET mode = 'unavailable'
    WHERE availability_date = '2026-06-14'
  `), { code: "23514" });

  const stored = await environment.pool.query(`
    SELECT duration_minutes, arrival_minutes, session_duration_minutes
    FROM operator_availability WHERE availability_date = '2026-06-14'
  `);
  assert.deepEqual(stored.rows, [
    { duration_minutes: 501, arrival_minutes: [540, 561, 1020], session_duration_minutes: 21 },
  ]);
});

test("migration and runtime roles must be distinct", async (t) => {
  const environment = await createMigrationEnvironment({
    branchMarker: TEST_PRODUCTION_BRANCH_ID,
    marker: "production",
    target: "production",
  });
  t.after(environment.cleanup);
  const identity = await environment.pool.query(
    "SELECT current_user::text AS migration_role",
  );

  await assert.rejects(
    applyProductionMigrations({
      pool: environment.pool,
      runtimeRole: identity.rows[0].migration_role,
    }),
    /Migration and runtime database roles must be distinct/,
  );
  await assertNoMigrationState(environment.pool);
});

test("runtime SET ROLE access to the migration role fails before writes", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);
  const identity = await environment.pool.query(
    "SELECT quote_ident(current_user) AS migration_role",
  );

  await environment.pool.query(
    `GRANT ${identity.rows[0].migration_role} TO "${PREVIEW_RUNTIME_ROLE}"`,
  );
  await assert.rejects(
    applyMigrations({
      pool: environment.pool,
      runtimeRole: environment.runtimeRole,
    }),
    /must not access the migration role/,
  );
  await assertNoMigrationState(environment.pool);
});

test("elevated runtime role attributes fail before writes", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);

  for (const [elevatedAttribute, resetAttribute] of [
    ["SUPERUSER", "NOSUPERUSER"],
    ["CREATEROLE", "NOCREATEROLE"],
    ["CREATEDB", "NOCREATEDB"],
    ["REPLICATION", "NOREPLICATION"],
    ["BYPASSRLS", "NOBYPASSRLS"],
  ]) {
    await environment.pool.query(
      `ALTER ROLE "${PREVIEW_RUNTIME_ROLE}" ${elevatedAttribute}`,
    );

    try {
      await assert.rejects(
        applyMigrations({
          pool: environment.pool,
          runtimeRole: environment.runtimeRole,
        }),
        /has elevated role attributes/,
      );
      await assertNoMigrationState(environment.pool);
    } finally {
      await environment.pool.query(
        `ALTER ROLE "${PREVIEW_RUNTIME_ROLE}" ${resetAttribute}`,
      );
    }
  }
});

test("runtime database and schema CREATE fail before writes", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);

  await environment.pool.query(
    `GRANT CREATE ON DATABASE "${environment.databaseName}" TO "${PREVIEW_RUNTIME_ROLE}"`,
  );
  await assert.rejects(
    applyMigrations({
      pool: environment.pool,
      runtimeRole: environment.runtimeRole,
    }),
    /must not create database objects/,
  );
  await assertNoMigrationState(environment.pool);
  await environment.pool.query(
    `REVOKE CREATE ON DATABASE "${environment.databaseName}" FROM "${PREVIEW_RUNTIME_ROLE}"`,
  );

  await environment.pool.query(
    `GRANT CREATE ON SCHEMA public TO "${PREVIEW_RUNTIME_ROLE}"`,
  );
  await assert.rejects(
    applyMigrations({
      pool: environment.pool,
      runtimeRole: environment.runtimeRole,
    }),
    /must not have schema CREATE privilege/,
  );
  await assertNoMigrationState(environment.pool);
  await environment.pool.query(
    `REVOKE CREATE ON SCHEMA public FROM "${PREVIEW_RUNTIME_ROLE}"`,
  );

  await environment.pool.query("CREATE SCHEMA runtime_create_test");
  await environment.pool.query(
    `GRANT CREATE ON SCHEMA runtime_create_test TO "${PREVIEW_RUNTIME_ROLE}"`,
  );
  await assert.rejects(
    applyMigrations({
      pool: environment.pool,
      runtimeRole: environment.runtimeRole,
    }),
    /must not have schema CREATE privilege/,
  );
  await assertNoMigrationState(environment.pool);
});

test("migrations are repeatable, serialized, and grant only runtime DML", async (t) => {
  const environment = await createMigrationEnvironment();

  const secondPool = new Pool({
    connectionString: environment.connectionString,
    max: 1,
  });
  t.after(async () => {
    await secondPool.end();
    await environment.cleanup();
  });

  const results = await Promise.all([
    applyMigrations({
      pool: environment.pool,
      runtimeRole: environment.runtimeRole,
    }),
    applyMigrations({
      pool: secondPool,
      runtimeRole: environment.runtimeRole,
    }),
  ]);

  assert.deepEqual(results[0], [
    "0001_durable_persistence.sql",
    "0002_operator_availability_windows.sql",
    "0003_reservation_start_conflict_key.sql",
    "0004_stripe_checkout_session_guard.sql",
    "0005_reservation_session_intervals.sql",
    "0006_reservation_duration_conflicts.sql",
    "0007_operator_offered_arrivals.sql",
  ]);
  assert.deepEqual(results[1], [
    "0001_durable_persistence.sql",
    "0002_operator_availability_windows.sql",
    "0003_reservation_start_conflict_key.sql",
    "0004_stripe_checkout_session_guard.sql",
    "0005_reservation_session_intervals.sql",
    "0006_reservation_duration_conflicts.sql",
    "0007_operator_offered_arrivals.sql",
  ]);
  await environment.pool.query(`
    GRANT ALL PRIVILEGES
    ON admin_owner_credentials,
       operator_availability,
       reservation_requests,
       homepage_content
    TO "${environment.runtimeRole}"
  `);
  await environment.pool.query(`
    GRANT ALL PRIVILEGES
    ON SEQUENCE ${RESERVATION_SEQUENCE}
    TO "${environment.runtimeRole}"
  `);
  await applyMigrations({
    pool: environment.pool,
    runtimeRole: environment.runtimeRole,
  });

  assert.equal(
    (
      await environment.pool.query(
        "SELECT count(*)::int AS count FROM bgh_schema_migrations",
      )
    ).rows[0].count,
    7,
  );
  await assertEffectiveRuntimePrivileges(
    environment.pool,
    environment.runtimeRole,
  );
});

test("migrations fail closed on inherited or PUBLIC excess privileges", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);
  await applyMigrations({
    pool: environment.pool,
    runtimeRole: environment.runtimeRole,
  });

  await environment.pool.query(
    "GRANT DELETE ON admin_owner_credentials TO PUBLIC",
  );
  await assert.rejects(
    applyMigrations({
      pool: environment.pool,
      runtimeRole: environment.runtimeRole,
    }),
    /DELETE on admin_owner_credentials/,
  );
  await environment.pool.query(
    "REVOKE DELETE ON admin_owner_credentials FROM PUBLIC",
  );
  await applyMigrations({
    pool: environment.pool,
    runtimeRole: environment.runtimeRole,
  });

  await environment.pool.query(
    `GRANT DELETE ON homepage_content TO "${environment.inheritedRole}"`,
  );
  await assert.rejects(
    applyMigrations({
      pool: environment.pool,
      runtimeRole: environment.runtimeRole,
    }),
    /DELETE on homepage_content/,
  );
});

test("changed migration checksums fail without changing applied state", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);
  await applyMigrations({
    pool: environment.pool,
    runtimeRole: environment.runtimeRole,
  });

  const migrationsDirectory = await mkdtemp(
    path.join(tmpdir(), "bgh-migrations-checksum-"),
  );
  t.after(() => rm(migrationsDirectory, { force: true, recursive: true }));
  const [migration] = await loadMigrations();
  await writeFile(
    path.join(migrationsDirectory, migration.filename),
    `${migration.sql}\n-- changed\n`,
    "utf8",
  );

  await assert.rejects(
    applyMigrations({
      migrationsDirectory,
      pool: environment.pool,
      runtimeRole: environment.runtimeRole,
    }),
    /checksum changed/,
  );
  assert.equal(
    (
      await environment.pool.query(
        "SELECT count(*)::int AS count FROM bgh_schema_migrations",
      )
    ).rows[0].count,
    7,
  );
});

test("a failing migration rolls back schema and migration records", async (t) => {
  const environment = await createMigrationEnvironment();
  t.after(environment.cleanup);
  const migrationsDirectory = await mkdtemp(
    path.join(tmpdir(), "bgh-migrations-rollback-"),
  );
  t.after(() => rm(migrationsDirectory, { force: true, recursive: true }));
  await writeFile(
    path.join(migrationsDirectory, "0001_failing.sql"),
    "CREATE TABLE should_rollback (id integer); SELECT * FROM missing_table;\n",
    "utf8",
  );

  await assert.rejects(
    applyMigrations({
      migrationsDirectory,
      pool: environment.pool,
      runtimeRole: environment.runtimeRole,
    }),
  );
  assert.equal(
    (
      await environment.pool.query(
        "SELECT to_regclass('public.should_rollback') AS table_name",
      )
    ).rows[0].table_name,
    null,
  );
  assert.equal(
    (
      await environment.pool.query(
        "SELECT to_regclass('public.bgh_schema_migrations') AS table_name",
      )
    ).rows[0].table_name,
    null,
  );
});
