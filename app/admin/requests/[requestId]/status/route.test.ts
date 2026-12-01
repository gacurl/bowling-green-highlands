import assert from "node:assert/strict";
import test from "node:test";
import {
  setDatabaseForTests,
  type DatabaseAccess,
} from "../../../../../lib/server/database";
import {
  createTestDatabase,
  createUnavailableTestDatabase,
} from "../../../../../lib/test-support/postgres-test-database";
import {
  createReservationRequestRecord,
  readReservationRequests,
  updateReservationRequestStatus,
} from "../../../../lib/reservation-requests";
import { setOperatorDateOfferedArrivals } from "../../../../../lib/operator-availability";
import { POST } from "./route";

const REQUEST_ORIGIN = "http://localhost";

function createStatusRequest(
  requestId: string,
  status?: string,
  sessionDurationMinutes?: string,
) {
  const body = new URLSearchParams();

  if (status !== undefined) {
    body.set("status", status);
  }

  if (sessionDurationMinutes !== undefined) {
    body.set("sessionDurationMinutes", sessionDurationMinutes);
  }

  return new Request(
    `${REQUEST_ORIGIN}/admin/requests/${requestId}/status`,
    {
      body,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
      },
      method: "POST",
    },
  );
}

function createRouteProps(requestId: string) {
  return {
    params: Promise.resolve({ requestId }),
  };
}

async function createPendingRequest(
  database: DatabaseAccess,
  requestedDates: string,
) {
  return createReservationRequestRecord(
    {
      eventType: "farm_stay",
      guestEmail: "route-test@example.com",
      guestName: "Route Test Guest",
      requestNotes: "",
      requestedDates,
    },
    database,
  );
}

async function withTestDatabase(
  database: DatabaseAccess,
  runTest: () => Promise<void>,
) {
  setDatabaseForTests(database);

  try {
    await runTest();
  } finally {
    setDatabaseForTests(null);
  }
}

function assertSeeOther(response: Response, destination: string) {
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), `${REQUEST_ORIGIN}${destination}`);
}

test("successful acceptance redirects with 303 and persists accepted status", async () => {
  const database = await createTestDatabase();
  const reservationRequest = await createPendingRequest(
    database,
    "2026-12-01 09:00 to 09:30",
  );

  await withTestDatabase(database, async () => {
    const response = await POST(
      createStatusRequest(reservationRequest.id, "accepted"),
      createRouteProps(reservationRequest.id),
    );

    assertSeeOther(response, `/admin/requests/${reservationRequest.id}`);
    assert.equal((await readReservationRequests(database))[0].status, "accepted");
  });
});

test("acceptance captures a supplied duration for a start-only request", async () => {
  const database = await createTestDatabase();
  const reservationRequest = await createPendingRequest(
    database,
    "2026-12-01 09:30",
  );

  await withTestDatabase(database, async () => {
    const response = await POST(
      createStatusRequest(reservationRequest.id, "accepted", "30"),
      createRouteProps(reservationRequest.id),
    );

    assertSeeOther(response, `/admin/requests/${reservationRequest.id}`);
    const [persistedRequest] = await readReservationRequests(database);

    assert.equal(persistedRequest.status, "accepted");
    assert.equal(persistedRequest.sessionDurationMinutes, 30);
  });
});

test("missing duration redirects with 303 and leaves a start-only request pending", async () => {
  const database = await createTestDatabase();
  const reservationRequest = await createPendingRequest(
    database,
    "2026-12-01 09:45",
  );

  await withTestDatabase(database, async () => {
    const response = await POST(
      createStatusRequest(reservationRequest.id, "accepted"),
      createRouteProps(reservationRequest.id),
    );

    assertSeeOther(
      response,
      `/admin/requests/${reservationRequest.id}?error=session_duration_required`,
    );
    const [persistedRequest] = await readReservationRequests(database);

    assert.equal(persistedRequest.status, "pending");
    assert.equal(persistedRequest.sessionDurationMinutes, undefined);
  });
});

test("invalid supplied durations redirect with 303 without changing the request", async () => {
  const database = await createTestDatabase();
  const reservationRequest = await createPendingRequest(
    database,
    "2026-12-01 10:00",
  );

  await withTestDatabase(database, async () => {
    for (const invalidDuration of ["0", "-1", "30.5", "1e2", "1441"]) {
      const response = await POST(
        createStatusRequest(
          reservationRequest.id,
          "accepted",
          invalidDuration,
        ),
        createRouteProps(reservationRequest.id),
      );

      assertSeeOther(
        response,
        `/admin/requests/${reservationRequest.id}?error=invalid_session_duration`,
      );
    }
    const [persistedRequest] = await readReservationRequests(database);

    assert.equal(persistedRequest.status, "pending");
    assert.equal(persistedRequest.sessionDurationMinutes, undefined);
  });
});

test("duration that crosses midnight redirects with 303 and remains unsaved", async () => {
  const database = await createTestDatabase();
  const reservationRequest = await createPendingRequest(
    database,
    "2026-12-01 23:45",
  );

  await withTestDatabase(database, async () => {
    const response = await POST(
      createStatusRequest(reservationRequest.id, "accepted", "16"),
      createRouteProps(reservationRequest.id),
    );

    assertSeeOther(
      response,
      `/admin/requests/${reservationRequest.id}?error=invalid_session_duration`,
    );
    const [persistedRequest] = await readReservationRequests(database);

    assert.equal(persistedRequest.status, "pending");
    assert.equal(persistedRequest.sessionDurationMinutes, undefined);
  });
});

test("unresolved session interval redirects with 303 and remains pending", async () => {
  const database = await createTestDatabase();
  const reservationRequest = await createPendingRequest(
    database,
    "Call to arrange a date",
  );

  await withTestDatabase(database, async () => {
    const response = await POST(
      createStatusRequest(reservationRequest.id, "accepted", "30"),
      createRouteProps(reservationRequest.id),
    );

    assertSeeOther(
      response,
      `/admin/requests/${reservationRequest.id}?error=session_interval_unavailable`,
    );
    const [persistedRequest] = await readReservationRequests(database);

    assert.equal(persistedRequest.status, "pending");
    assert.equal(persistedRequest.sessionDurationMinutes, undefined);
  });
});

test("conflicting supplied duration cannot overwrite a known duration", async () => {
  const database = await createTestDatabase();
  const reservationRequest = await createPendingRequest(
    database,
    "2026-12-01 10:30 to 11:00",
  );

  await withTestDatabase(database, async () => {
    const response = await POST(
      createStatusRequest(reservationRequest.id, "accepted", "45"),
      createRouteProps(reservationRequest.id),
    );

    assertSeeOther(
      response,
      `/admin/requests/${reservationRequest.id}?error=invalid_session_duration`,
    );
    const [persistedRequest] = await readReservationRequests(database);

    assert.equal(persistedRequest.status, "pending");
    assert.equal(persistedRequest.sessionDurationMinutes, 30);
  });
});

test("successful decline redirects with 303 and persists declined status", async () => {
  const database = await createTestDatabase();
  const reservationRequest = await createPendingRequest(
    database,
    "2026-12-01 10:00 to 10:30",
  );

  await withTestDatabase(database, async () => {
    const response = await POST(
      createStatusRequest(reservationRequest.id, "declined"),
      createRouteProps(reservationRequest.id),
    );

    assertSeeOther(response, `/admin/requests/${reservationRequest.id}`);
    assert.equal((await readReservationRequests(database))[0].status, "declined");
  });
});

test("decline ignores supplied duration and does not require one", async () => {
  const database = await createTestDatabase();
  const reservationRequest = await createPendingRequest(
    database,
    "2026-12-01 10:45",
  );

  await withTestDatabase(database, async () => {
    const response = await POST(
      createStatusRequest(
        reservationRequest.id,
        "declined",
        "not-a-duration",
      ),
      createRouteProps(reservationRequest.id),
    );

    assertSeeOther(response, `/admin/requests/${reservationRequest.id}`);
    const [persistedRequest] = await readReservationRequests(database);

    assert.equal(persistedRequest.status, "declined");
    assert.equal(persistedRequest.sessionDurationMinutes, undefined);
  });
});

test("missing status redirects with 303 to invalid status", async () => {
  const requestId = "missing-status-id";
  const response = await POST(
    createStatusRequest(requestId),
    createRouteProps(requestId),
  );

  assertSeeOther(
    response,
    `/admin/requests/${requestId}?error=invalid_status`,
  );
});

test("invalid status redirects with 303 to invalid status", async () => {
  const requestId = "invalid-status-id";
  const response = await POST(
    createStatusRequest(requestId, "pending"),
    createRouteProps(requestId),
  );

  assertSeeOther(
    response,
    `/admin/requests/${requestId}?error=invalid_status`,
  );
});

test("unknown request redirects with 303 to the Admin not-found error", async () => {
  const database = await createTestDatabase();
  const requestId = "unknown-request-id";

  await withTestDatabase(database, async () => {
    const response = await POST(
      createStatusRequest(requestId, "accepted"),
      createRouteProps(requestId),
    );

    assertSeeOther(response, "/admin?error=request_not_found");
  });
});

test("invalid transition redirects with 303 to the request error", async () => {
  const database = await createTestDatabase();
  const reservationRequest = await createPendingRequest(
    database,
    "2026-12-01 11:00 to 11:30",
  );
  assert.equal(
    await updateReservationRequestStatus(
      reservationRequest.id,
      "accepted",
      database,
    ),
    "updated",
  );

  await withTestDatabase(database, async () => {
    const response = await POST(
      createStatusRequest(reservationRequest.id, "declined"),
      createRouteProps(reservationRequest.id),
    );

    assertSeeOther(
      response,
      `/admin/requests/${reservationRequest.id}?error=invalid_transition`,
    );
    assert.equal((await readReservationRequests(database))[0].status, "accepted");
  });
});

test("overlap conflict redirects with 303 and leaves the request pending", async () => {
  const database = await createTestDatabase();
  const acceptedRequest = await createPendingRequest(
    database,
    "2026-12-01 12:00 to 13:00",
  );
  const conflictingRequest = await createPendingRequest(
    database,
    "2026-12-01 12:30",
  );
  assert.equal(
    await updateReservationRequestStatus(
      acceptedRequest.id,
      "accepted",
      database,
    ),
    "updated",
  );

  await withTestDatabase(database, async () => {
    const response = await POST(
      createStatusRequest(conflictingRequest.id, "accepted", "60"),
      createRouteProps(conflictingRequest.id),
    );

    assertSeeOther(
      response,
      `/admin/requests/${conflictingRequest.id}?error=slot_conflict`,
    );
    const persistedRequest = (await readReservationRequests(database)).find(
      ({ id }) => id === conflictingRequest.id,
    );
    assert.equal(persistedRequest?.status, "pending");
    assert.equal(persistedRequest?.sessionDurationMinutes, undefined);
  });
});

test("persistence exception redirects with 303 to action failed", async () => {
  const database = createUnavailableTestDatabase();
  const requestId = "unavailable-database-id";

  await withTestDatabase(database, async () => {
    const response = await POST(
      createStatusRequest(requestId, "accepted"),
      createRouteProps(requestId),
    );

    assertSeeOther(
      response,
      `/admin/requests/${requestId}?error=action_failed`,
    );
  });
});

const offered = {
  date: "2026-06-16",
  startMinute: 540,
  endMinute: 660,
  sessionDurationMinutes: 30,
  arrivalMinutes: [540, 570, 600, 630],
};

function useArrivalCutover(t: { after: (cleanup: () => void) => void }) {
  const previous = process.env.BGH_TEST_PUBLIC_ARRIVALS;
  process.env.BGH_TEST_PUBLIC_ARRIVALS = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.BGH_TEST_PUBLIC_ARRIVALS;
    else process.env.BGH_TEST_PUBLIC_ARRIVALS = previous;
  });
}

test("changed duration requires restoring the original offer and preserves the snapshot", async (t) => {
  const database = await createTestDatabase();
  useArrivalCutover(t);
  await withTestDatabase(database, async () => {
    const request = await createPendingRequest(database, `${offered.date} 09:00 to 09:30`);
    const before = await readReservationRequests(database);
    const path = `/admin/requests/${request.id}`;
    await setOperatorDateOfferedArrivals({ ...offered, sessionDurationMinutes: 20 });
    assertSeeOther(await POST(createStatusRequest(request.id, "accepted"), createRouteProps(request.id)),
      `${path}?error=offer_changed`);
    assertSeeOther(await POST(createStatusRequest(request.id, "accepted", "20"), createRouteProps(request.id)),
      `${path}?error=invalid_session_duration`);
    assert.deepEqual(await readReservationRequests(database), before);

    await setOperatorDateOfferedArrivals(offered);
    assertSeeOther(await POST(createStatusRequest(request.id, "accepted"), createRouteProps(request.id)), path);
    await setOperatorDateOfferedArrivals({ ...offered, arrivalMinutes: [570] });
    const [accepted] = await readReservationRequests(database);
    assert.equal(accepted.status, "accepted");
    assert.equal(accepted.requestedDates, request.requestedDates);
    assert.equal(accepted.sessionDurationMinutes, 30);
    assert.equal(accepted.paymentStatus, "unpaid");
  });
});

test("legacy start-only requests require explicit duration and can independently decline", async (t) => {
  const database = await createTestDatabase();
  useArrivalCutover(t);
  await withTestDatabase(database, async () => {
    await setOperatorDateOfferedArrivals(offered);
    const request = await createPendingRequest(database, `${offered.date} 09:00`);
    const path = `/admin/requests/${request.id}`;
    assertSeeOther(await POST(createStatusRequest(request.id, "accepted"), createRouteProps(request.id)),
      `${path}?error=session_duration_required`);
    assertSeeOther(await POST(createStatusRequest(request.id, "accepted", "20"), createRouteProps(request.id)),
      `${path}?error=offer_changed`);
    assert.equal((await readReservationRequests(database))[0].sessionDurationMinutes, undefined);
    assertSeeOther(await POST(createStatusRequest(request.id, "accepted", "30"), createRouteProps(request.id)), path);

    const other = await createPendingRequest(database, `${offered.date} 09:00`);
    const otherPath = `/admin/requests/${other.id}`;
    assertSeeOther(await POST(createStatusRequest(other.id, "accepted", "30"), createRouteProps(other.id)),
      `${otherPath}?error=slot_conflict`);
    await setOperatorDateOfferedArrivals({ ...offered, arrivalMinutes: [570] });
    assertSeeOther(await POST(createStatusRequest(other.id, "declined", "invalid"), createRouteProps(other.id)), otherPath);
    const declined = (await readReservationRequests(database)).find(({ id }) => id === other.id);
    assert.equal(declined?.status, "declined");
    assert.equal(declined?.sessionDurationMinutes, undefined);
  });
});

test("acceptance waits for a concurrent schedule write before checking the original offer", async (t) => {
  const database = await createTestDatabase();
  useArrivalCutover(t);
  await setOperatorDateOfferedArrivals(offered, database);
  const request = await createPendingRequest(database, `${offered.date} 09:00 to 09:30`);
  const before = await readReservationRequests(database);
  let lockAttempted!: () => void;
  const atDateLock = new Promise<void>((resolve) => { lockAttempted = resolve; });
  const observed: DatabaseAccess = {
    query: database.query.bind(database),
    transaction: (operation) => database.transaction((client) => operation({
      query(text, values) {
        if (text.includes("pg_advisory_xact_lock")) lockAttempted();
        return client.query(text, values);
      },
    })),
  };
  await withTestDatabase(observed, async () => {
    let acceptance!: Promise<Response>;
    await database.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 261))", [offered.date]);
      acceptance = POST(createStatusRequest(request.id, "accepted"), createRouteProps(request.id));
      await Promise.race([
        atDateLock,
        acceptance.then(() => { throw new Error("Acceptance bypassed the date lock"); }),
      ]);
      await setOperatorDateOfferedArrivals({ ...offered, arrivalMinutes: [570, 600] }, {
        query: client.query,
        transaction: (operation) => operation(client),
      });
    });
    assertSeeOther(await acceptance, `/admin/requests/${request.id}?error=offer_changed`);
    assert.deepEqual(await readReservationRequests(database), before);
  });
});
