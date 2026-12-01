import test from "node:test";
import assert from "node:assert/strict";
import { setDatabaseForTests } from "../../../lib/server/database";
import {
  createTestDatabase,
  createUnavailableTestDatabase,
} from "../../../lib/test-support/postgres-test-database";
import {
  readOperatorAvailability,
  setOperatorDateAvailabilityWindow,
  setOperatorDateOfferedArrivals,
} from "../../../lib/operator-availability";
import { POST } from "./route";

function createAvailabilityRequest(body: unknown) {
  return new Request("http://localhost/admin/availability", {
    body: JSON.stringify(body),
    headers: {
      "Content-Type": "application/json",
    },
    method: "POST",
  });
}

test("invalid availability updates return a safe recovery message", async () => {
  const response = await POST(
    createAvailabilityRequest({ date: "bad-date", mode: "available" }),
  );
  const body = (await response.json()) as { error?: string };

  assert.equal(response.status, 400);
  assert.equal(
    body.error,
    "Availability could not be saved. No availability changes were saved.",
  );
});

test("invalid calendar date updates return a safe recovery message", async () => {
  const response = await POST(
    createAvailabilityRequest({ date: "2026-02-30", mode: "available" }),
  );
  const body = (await response.json()) as { error?: string };

  assert.equal(response.status, 400);
  assert.equal(
    body.error,
    "Availability could not be saved. No availability changes were saved.",
  );
});

test("available updates require a complete valid window", async () => {
  for (const body of [
    { date: "2026-06-14", mode: "available" },
    { date: "2026-06-14", mode: "available", startMinute: 540 },
    { date: "2026-06-14", durationMinutes: 120, mode: "available" },
    {
      date: "2026-06-14",
      durationMinutes: "120",
      mode: "available",
      startMinute: 540,
    },
    {
      date: "2026-06-14",
      durationMinutes: 15,
      mode: "available",
      startMinute: 540,
    },
    {
      date: "2026-06-14",
      durationMinutes: 500,
      mode: "available",
      startMinute: 540,
    },
    {
      date: "2026-06-14",
      durationMinutes: 480,
      mode: "available",
      startMinute: 1200,
    },
    {
      date: "2026-06-14",
      durationMinutes: 20,
      mode: "available",
      startMinute: 540.5,
    },
  ]) {
    const response = await POST(createAvailabilityRequest(body));
    const responseBody = (await response.json()) as { error?: string };

    assert.equal(response.status, 400);
    assert.equal(
      responseBody.error,
      "Availability could not be saved. No availability changes were saved.",
    );
  }
});

test("malformed availability requests return a safe client error", async () => {
  const response = await POST(
    new Request("http://localhost/admin/availability", {
      body: "{",
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
    }),
  );
  const body = (await response.json()) as { error?: string };

  assert.equal(response.status, 400);
  assert.equal(
    body.error,
    "Availability could not be saved. No availability changes were saved.",
  );
});

test("valid minimum and maximum windows persist", async (t) => {
  const database = await createTestDatabase();
  setDatabaseForTests(database);
  t.after(() => setDatabaseForTests(null));

  const minimumResponse = await POST(
    createAvailabilityRequest({
      date: "2026-06-14",
      durationMinutes: 20,
      mode: "available",
      startMinute: 0,
    }),
  );
  const maximumResponse = await POST(
    createAvailabilityRequest({
      date: "2026-06-15",
      durationMinutes: 480,
      mode: "available",
      startMinute: 960,
    }),
  );

  assert.equal(minimumResponse.status, 200);
  assert.equal(maximumResponse.status, 200);
  assert.deepEqual(await readOperatorAvailability(database), {
    "2026-06-14": {
      durationMinutes: 20,
      mode: "available",
      startMinute: 0,
    },
    "2026-06-15": {
      durationMinutes: 480,
      mode: "available",
      startMinute: 960,
    },
  });
});

test("blocked updates clear an existing window", async (t) => {
  const database = await createTestDatabase();
  setDatabaseForTests(database);
  t.after(() => setDatabaseForTests(null));
  await setOperatorDateAvailabilityWindow(
    "2026-06-14",
    10 * 60,
    80,
    database,
  );

  const response = await POST(
    createAvailabilityRequest({
      date: "2026-06-14",
      mode: "unavailable",
    }),
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await readOperatorAvailability(database), {
    "2026-06-14": { mode: "unavailable" },
  });
});

test("availability persistence failures return a safe recovery message", async () => {
  setDatabaseForTests(createUnavailableTestDatabase());

  try {
    const response = await POST(
      createAvailabilityRequest({
        date: "2026-06-14",
        durationMinutes: 120,
        mode: "available",
        startMinute: 540,
      }),
    );
    const body = (await response.json()) as { error?: string };

    assert.equal(response.status, 500);
    assert.equal(
      body.error,
      "Availability could not be saved. No availability changes were saved.",
    );
  } finally {
    setDatabaseForTests(null);
  }
});

const explicitSchedule = {
  date: "2026-06-14",
  mode: "available",
  startMinute: 600,
  endMinute: 721,
  sessionDurationMinutes: 30,
  arrivalMinutes: [690, 600, 645],
};

test("saves, reopens, edits and blocks an explicit arrival schedule", async (t) => {
  const database = await createTestDatabase();
  setDatabaseForTests(database);
  t.after(() => setDatabaseForTests(null));

  const saved = await POST(createAvailabilityRequest(explicitSchedule));
  assert.equal(saved.status, 200);
  const reopened = await readOperatorAvailability(database);
  assert.deepEqual(await saved.json(), { availability: reopened });
  assert.deepEqual(reopened[explicitSchedule.date], {
    mode: "available", startMinute: 600, durationMinutes: 121,
    sessionDurationMinutes: 30, arrivalMinutes: [600, 645, 690],
  });

  const edited = await POST(createAvailabilityRequest({
    ...explicitSchedule, sessionDurationMinutes: 21, arrivalMinutes: [620, 700],
  }));
  assert.equal(edited.status, 200);
  const updated = (await readOperatorAvailability(database))[explicitSchedule.date];
  assert.equal(updated.sessionDurationMinutes, 21);
  assert.deepEqual(updated.arrivalMinutes, [620, 700]);

  const blocked = await POST(createAvailabilityRequest({
    date: explicitSchedule.date, mode: "unavailable",
  }));
  assert.equal(blocked.status, 200);
  assert.deepEqual(await readOperatorAvailability(database), {
    [explicitSchedule.date]: { mode: "unavailable" },
  });
});

test("returns scheduling validation messages and preserves saved offers", async (t) => {
  const database = await createTestDatabase();
  setDatabaseForTests(database);
  t.after(() => setDatabaseForTests(null));
  assert.equal((await POST(createAvailabilityRequest(explicitSchedule))).status, 200);
  const saved = await readOperatorAvailability(database);

  for (const [change, message] of [
    [{ startMinute: null }, /Start Time/],
    [{ endMinute: 599 }, /End Time/],
    [{ sessionDurationMinutes: 29.5 }, /Session Duration/],
    [{ arrivalMinutes: [] }, /at least one arrival/],
    [{ arrivalMinutes: [600, 629] }, /overlap/],
    [{ arrivalMinutes: [700] }, /finish by End Time/],
  ] as const) {
    const response = await POST(createAvailabilityRequest({ ...explicitSchedule, ...change }));
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, message);
  }
  assert.deepEqual(await readOperatorAvailability(database), saved);
});

test("keeps existing public hours available until cutover", async (t) => {
  const database = await createTestDatabase();
  setDatabaseForTests(database);
  t.after(() => setDatabaseForTests(null));
  await setOperatorDateAvailabilityWindow(explicitSchedule.date, 540, 120, database);

  const response = await POST(createAvailabilityRequest(explicitSchedule));
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /public hours/);
  assert.deepEqual((await readOperatorAvailability(database))[explicitSchedule.date], {
    mode: "available", startMinute: 540, durationMinutes: 120,
  });
});

test("explicit mode rejects legacy writes and requires a confirmed single-date conversion", async (t) => {
  const database = await createTestDatabase();
  setDatabaseForTests(database);
  const previous = process.env.BGH_TEST_PUBLIC_ARRIVALS;
  process.env.BGH_TEST_PUBLIC_ARRIVALS = "1";
  t.after(() => {
    setDatabaseForTests(null);
    if (previous === undefined) delete process.env.BGH_TEST_PUBLIC_ARRIVALS;
    else process.env.BGH_TEST_PUBLIC_ARRIVALS = previous;
  });
  const { date } = explicitSchedule;
  const neighboringDate = "2026-06-15";
  await setOperatorDateAvailabilityWindow(date, 600, 120, database);
  await setOperatorDateOfferedArrivals({ ...explicitSchedule, date: neighboringDate }, database);
  const before = await readOperatorAvailability(database);

  for (const attemptedDate of [date, neighboringDate, "2026-06-16"]) {
    const legacy = await POST(createAvailabilityRequest({
      date: attemptedDate, durationMinutes: 120, mode: "available", startMinute: 540,
    }));
    assert.equal(legacy.status, 409);
    assert.match((await legacy.json()).error, /save an arrival schedule/);
  }
  for (const confirmLegacyConversion of [undefined, false, "true"]) {
    const unconfirmed = await POST(createAvailabilityRequest({
      ...explicitSchedule, confirmLegacyConversion,
    }));
    assert.equal(unconfirmed.status, 409);
    assert.match((await unconfirmed.json()).error, /confirm/);
  }
  assert.deepEqual(await readOperatorAvailability(database), before);

  const responses = await Promise.all([30, 21].map((sessionDurationMinutes) =>
    POST(createAvailabilityRequest({
      ...explicitSchedule, endMinute: 720, sessionDurationMinutes,
      confirmLegacyConversion: true,
    })),
  ));
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
  const saved = await readOperatorAvailability(database);
  const winner = responses.findIndex(({ status }) => status === 200);
  assert.deepEqual(saved[date], {
    mode: "available", startMinute: 600, durationMinutes: 120,
    arrivalMinutes: [600, 645, 690],
    sessionDurationMinutes: [30, 21][winner],
  });
  assert.deepEqual(saved[neighboringDate], before[neighboringDate]);

  const blocked = await POST(createAvailabilityRequest({ date, mode: "unavailable" }));
  assert.equal(blocked.status, 200);
  assert.deepEqual(await readOperatorAvailability(database), {
    [date]: { mode: "unavailable" }, [neighboringDate]: before[neighboringDate],
  });
});
