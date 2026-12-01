import assert from "node:assert/strict";
import test from "node:test";
import {
  createReservationRequestRecord,
  readReservationRequests,
  updateReservationRequestStatus,
} from "../../../lib/reservation-requests";
import {
  readOperatorAvailability,
  setOperatorDateAvailability,
  setOperatorDateAvailabilityWindow,
  setOperatorDateOfferedArrivals,
} from "../../../../lib/operator-availability";
import { setDatabaseForTests } from "../../../../lib/server/database";
import { createTestDatabase } from "../../../../lib/test-support/postgres-test-database";
import { POST } from "./route";

const draft = {
  startDate: "2099-06-01",
  endDate: "2099-06-05",
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  schedule: { startMinute: 540, endMinute: 660, sessionDurationMinutes: 30, arrivalMinutes: [600, 540] },
};

function post(input: object) {
  return POST(new Request("http://localhost/admin/availability/seasonal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  }));
}

async function withStore(t: { after: (fn: () => void) => void }) {
  const previous = process.env.BGH_TEST_PUBLIC_ARRIVALS;
  const database = await createTestDatabase();
  process.env.BGH_TEST_PUBLIC_ARRIVALS = "1";
  setDatabaseForTests(database);
  t.after(() => {
    setDatabaseForTests(null);
    if (previous === undefined) delete process.env.BGH_TEST_PUBLIC_ARRIVALS;
    else process.env.BGH_TEST_PUBLIC_ARRIVALS = previous;
  });
  return database;
}

async function preview(input = draft) {
  const response = await post({ ...input, action: "preview" });
  assert.equal(response.status, 200);
  return (await response.json()) as {
    fingerprint: string; newCount: number; configuredCount: number; blockedCount: number;
  };
}

test("both operations require explicit scheduling", async () => {
  for (const action of ["preview", "save"]) {
    const response = await post({ ...draft, action });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "explicit_mode_required");
  }
});

test("preview is read-only and save inserts only missing dates while leaving reservations intact", async (t) => {
  const database = await withStore(t);
  await setOperatorDateAvailabilityWindow("2099-06-02", 540, 120, database);
  await setOperatorDateOfferedArrivals({
    date: "2099-06-03", ...draft.schedule, sessionDurationMinutes: 25,
  }, database);

  const guest = {
    guestName: "Test Guest", guestEmail: "guest@example.test",
    requestNotes: "", eventType: "farm_stay",
  } as const;
  const accepted = await createReservationRequestRecord({
    ...guest, requestedDates: "2099-06-03 09:00", sessionDurationMinutes: 25,
  }, database);
  assert.equal(await updateReservationRequestStatus(accepted.id, "accepted", database), "updated");
  // A blocked date can still have an accepted reservation snapshot.
  await setOperatorDateAvailability("2099-06-03", "unavailable", database);
  await setOperatorDateOfferedArrivals({
    date: "2099-06-04", ...draft.schedule, sessionDurationMinutes: 25,
  }, database);
  await createReservationRequestRecord({
    ...guest, requestedDates: "2099-06-01 09:00", sessionDurationMinutes: 30,
  }, database);

  const before = await readOperatorAvailability(database);
  const reservations = await readReservationRequests(database);
  const { fingerprint, ...counts } = await preview();
  assert.deepEqual(counts, { newCount: 2, configuredCount: 2, blockedCount: 1 });
  assert.deepEqual(await readOperatorAvailability(database), before);

  const result = await post({ ...draft, action: "save", fingerprint });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { createdDates: ["2099-06-01", "2099-06-05"] });
  const after = await readOperatorAvailability(database);
  const created = {
    mode: "available", startMinute: 540, durationMinutes: 120,
    sessionDurationMinutes: 30, arrivalMinutes: [540, 600],
  };
  assert.deepEqual(after, { ...before, "2099-06-01": created, "2099-06-05": created });
  assert.deepEqual(await readReservationRequests(database), reservations);

  assert.equal((await post({ ...draft, action: "save", fingerprint })).status, 409);
  const refreshed = await preview();
  assert.equal(refreshed.newCount, 0);
  const noop = await post({ ...draft, action: "save", fingerprint: refreshed.fingerprint });
  assert.equal(noop.status, 200);
  assert.deepEqual(await noop.json(), { createdDates: [] });
  assert.deepEqual(await readOperatorAvailability(database), after);
});

test("rejects stale classifications and a changed draft without writing any other date", async (t) => {
  const database = await withStore(t);
  const { fingerprint } = await preview();
  const altered = await post({
    ...draft, action: "save", fingerprint, schedule: { ...draft.schedule, sessionDurationMinutes: 25 },
  });
  assert.equal(altered.status, 409);
  assert.equal((await altered.json()).code, "stale_preview");
  assert.deepEqual(await readOperatorAvailability(database), {});

  await setOperatorDateAvailability("2099-06-03", "unavailable", database);
  const stale = await post({ ...draft, action: "save", fingerprint });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, "stale_preview");
  assert.deepEqual(await readOperatorAvailability(database), { "2099-06-03": { mode: "unavailable" } });
});

test("rejects invalid input and identifies an eligible DST transition date", async (t) => {
  const database = await withStore(t);
  const missingPreview = await post({ ...draft, action: "save" });
  assert.equal(missingPreview.status, 400);
  assert.equal((await missingPreview.json()).code, "invalid_preview");
  const past = await post({
    ...draft, startDate: "2020-01-01", endDate: "2020-01-02", action: "preview",
  });
  assert.equal(past.status, 400);
  assert.match((await past.json()).error, /today or later/);

  const dst = {
    ...draft, startDate: "2099-03-07", endDate: "2099-03-09",
    schedule: { startMinute: 90, endMinute: 240, sessionDurationMinutes: 60, arrivalMinutes: [90] },
  };
  for (const action of ["preview", "save"]) {
    const invalid = await post({ ...dst, action, fingerprint: "a".repeat(64) });
    assert.equal(invalid.status, 400);
    assert.match((await invalid.json()).error, /^2099-03-08:.*daylight saving/);
  }
  assert.deepEqual(await readOperatorAvailability(database), {});
});

test("overlapping batches serialize and the losing batch leaves its other dates unconfigured", async (t) => {
  const database = await withStore(t);
  const other = { ...draft, startDate: "2099-06-04", endDate: "2099-06-06" };
  const [firstPreview, secondPreview] = await Promise.all([preview(), preview(other)]);
  const responses = await Promise.all([
    post({ ...draft, action: "save", fingerprint: firstPreview.fingerprint }),
    post({ ...other, action: "save", fingerprint: secondPreview.fingerprint }),
  ]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
  const saved = await responses.find(({ ok }) => ok)!.json();
  assert.deepEqual(Object.keys(await readOperatorAvailability(database)), saved.createdDates);
  const loser = responses.find(({ ok }) => !ok)!;
  assert.equal((await loser.json()).code, "stale_preview");
});

test("lock contention returns safe retry feedback and leaves the entire batch unwritten", async (t) => {
  const database = await withStore(t);
  const { fingerprint } = await preview();
  await database.transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 261))", ["2099-06-03"]);
    const busy = await post({ ...draft, action: "save", fingerprint });
    assert.equal(busy.status, 409);
    assert.equal((await busy.json()).code, "busy");
    assert.deepEqual(await readOperatorAvailability(database), {});
  });
  const result = await post({ ...draft, action: "save", fingerprint });
  assert.equal(result.status, 200);
});

test("a concurrent single-date save wins before bulk write and requires a new preview", async (t) => {
  const database = await withStore(t);
  const { fingerprint } = await preview();
  let reachedLock!: () => void;
  const lockAttempt = new Promise<void>((resolve) => { reachedLock = resolve; });
  setDatabaseForTests({
    query: database.query.bind(database),
    transaction: (operation) => database.transaction((client) => operation({
      query(text, values) {
        if (text.includes("pg_advisory_xact_lock")) reachedLock();
        return client.query(text, values);
      },
    })),
  });
  let saving!: Promise<Response>;
  await database.transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 261))", ["2099-06-03"]);
    saving = post({ ...draft, action: "save", fingerprint });
    await Promise.race([
      lockAttempt,
      saving.then(() => { throw new Error("Seasonal save bypassed the date lock"); }),
    ]);
    await setOperatorDateOfferedArrivals({
      ...draft.schedule, date: "2099-06-03", sessionDurationMinutes: 25,
    }, { query: client.query, transaction: (operation) => operation(client) });
  });
  const response = await saving;
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "stale_preview");
  const rows = await readOperatorAvailability(database);
  assert.deepEqual(Object.keys(rows), ["2099-06-03"]);
  assert.equal(rows["2099-06-03"].sessionDurationMinutes, 25);
});

test("a conflicting insert rolls back dates already inserted within the transaction", async (t) => {
  const database = await withStore(t);
  const { fingerprint } = await preview();
  setDatabaseForTests({
    query: database.query.bind(database),
    transaction: (operation) => database.transaction((client) => operation({
      async query(text, values) {
        if (text.includes("INSERT INTO operator_availability")) {
          // Reproduce a writer that bypasses date locks after the seasonal recheck.
          await database.query(
            "INSERT INTO operator_availability (availability_date, mode) VALUES ($1, 'unavailable')",
            ["2099-06-03"],
          );
        }
        return client.query(text, values);
      },
    })),
  });
  const response = await post({ ...draft, action: "save", fingerprint });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "stale_preview");
  assert.deepEqual(await readOperatorAvailability(database), { "2099-06-03": { mode: "unavailable" } });
});

test("an edit that keeps a date configured is preserved without invalidating the preview", async (t) => {
  const database = await withStore(t);
  const date = "2099-06-03";
  await setOperatorDateOfferedArrivals({ ...draft.schedule, date }, database);
  const { fingerprint } = await preview();
  await setOperatorDateOfferedArrivals({
    ...draft.schedule, date, sessionDurationMinutes: 25, arrivalMinutes: [560],
  }, database);

  const response = await post({ ...draft, action: "save", fingerprint });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).createdDates, [
    "2099-06-01", "2099-06-02", "2099-06-04", "2099-06-05",
  ]);
  assert.deepEqual((await readOperatorAvailability(database))[date], {
    mode: "available", startMinute: 540, durationMinutes: 120,
    sessionDurationMinutes: 25, arrivalMinutes: [560],
  });
});
