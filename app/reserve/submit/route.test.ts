import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import ReservePage from "../page";
import { getPublicArrivalOptions, isPublicArrivalSelectionEnabled } from "../../../lib/public-arrivals";
import nodemailer from "nodemailer";
import {
  setDatabaseForTests,
  type DatabaseAccess,
} from "../../../lib/server/database";
import {
  createTestDatabase,
  failDatabaseMutations,
  createUnavailableTestDatabase,
} from "../../../lib/test-support/postgres-test-database";
import { POST } from "./route";
import {
  CONFIRMATION_COOKIE_NAME,
  readConfirmationStateCookieValue,
} from "../../lib/confirmation-state";
import {
  getReserveDateOptions,
} from "../../../lib/reserve-example-availability";
import {
  createReservationRequestRecord,
  readReservationRequests,
  updateReservationRequestStatus,
  writeReservationRequests,
} from "../../lib/reservation-requests";
import {
  setOperatorDateAvailability,
  setOperatorDateAvailabilityWindow,
  setOperatorDateOfferedArrivals,
} from "../../../lib/operator-availability";

type SentEmail = {
  from: string;
  replyTo: string;
  subject: string;
  text: string;
  to: string;
};

const originalCreateTransport = nodemailer.createTransport;
const TEST_DATE = "2026-06-14";

function createReservationRequest(overrides: Record<string, string> = {}, wantsJson = false) {
  const formData = new URLSearchParams({
    eventType: "farm_stay",
    guestEmail: "guest@example.com",
    guestName: "Guest Name",
    phone: "555-0100",
    preferredTime: "09:00",
    requestedDate: TEST_DATE,
    requestNotes: "Please call first.",
    ...overrides,
  });

  return new Request("http://localhost/reserve/submit", {
    body: formData,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...(wantsJson ? { Accept: "application/json" } : {}),
    },
    method: "POST",
  });
}

function readRedirectPath(response: Response) {
  const location = response.headers.get("location");

  assert.ok(location);

  return new URL(location).pathname + new URL(location).search;
}

function setNodeEnv(value: NodeJS.ProcessEnv["NODE_ENV"] | undefined) {
  if (value === undefined) {
    Reflect.deleteProperty(process.env, "NODE_ENV");
    return;
  }

  Object.defineProperty(process.env, "NODE_ENV", {
    configurable: true,
    enumerable: true,
    value,
    writable: true,
  });
}

function withEnvironment(runTest: () => Promise<void> | void) {
  return async () => {
    const previousContactEmail = process.env.CONTACT_EMAIL;
    const previousConfirmationCookieSecret =
      process.env.CONFIRMATION_COOKIE_SECRET;
    const previousEmailFrom = process.env.EMAIL_FROM;
    const previousSmtpUrl = process.env.SMTP_URL;

    process.env.CONTACT_EMAIL = "operator@example.com";
    process.env.CONFIRMATION_COOKIE_SECRET = "test-confirmation-cookie-secret";
    process.env.EMAIL_FROM = "reservations@example.com";
    process.env.SMTP_URL = "smtp://test-smtp-url";

    try {
      await runTest();
    } finally {
      if (previousContactEmail === undefined) {
        delete process.env.CONTACT_EMAIL;
      } else {
        process.env.CONTACT_EMAIL = previousContactEmail;
      }

      if (previousEmailFrom === undefined) {
        delete process.env.EMAIL_FROM;
      } else {
        process.env.EMAIL_FROM = previousEmailFrom;
      }

      if (previousConfirmationCookieSecret === undefined) {
        delete process.env.CONFIRMATION_COOKIE_SECRET;
      } else {
        process.env.CONFIRMATION_COOKIE_SECRET = previousConfirmationCookieSecret;
      }

      if (previousSmtpUrl === undefined) {
        delete process.env.SMTP_URL;
      } else {
        process.env.SMTP_URL = previousSmtpUrl;
      }

      nodemailer.createTransport = originalCreateTransport;
    }
  };
}

function withAvailabilityStore(
  runTest: (database: DatabaseAccess) => Promise<void> | void,
) {
  return async () => {
    const database = await createTestDatabase();
    setDatabaseForTests(database);

    try {
      await runTest(database);
    } finally {
      setDatabaseForTests(null);
    }
  };
}

function mockEmailTransport(sentEmails: SentEmail[]) {
  nodemailer.createTransport = ((() => ({
    sendMail: async (email: SentEmail) => {
      sentEmails.push(email);
    },
  })) as unknown) as typeof nodemailer.createTransport;
}

function mockFailingEmailTransport(error: unknown) {
  nodemailer.createTransport = ((() => ({
    sendMail: async () => {
      throw error;
    },
  })) as unknown) as typeof nodemailer.createTransport;
}

test(
  "valid reservation submissions redirect to confirmation and send email",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability(TEST_DATE, "available");

      const sentEmails: SentEmail[] = [];
      mockEmailTransport(sentEmails);

      const response = await POST(createReservationRequest());
      const cookie = response.headers.get("set-cookie") ?? "";
      const cookieValue = /bgh_confirmation_request=([^;]+)/.exec(cookie)?.[1];

      assert.equal(response.status, 303);
      assert.equal(readRedirectPath(response), "/confirmation");
      assert.match(cookie, new RegExp(`${CONFIRMATION_COOKIE_NAME}=`));
      assert.deepEqual(
        readConfirmationStateCookieValue(
          cookieValue,
          process.env.CONFIRMATION_COOKIE_SECRET,
        ),
        {
          contactEmail: "operator@example.com",
          eventType: "farm_stay",
          guestEmail: "guest@example.com",
          guestName: "Guest Name",
          requestedDates: "2026-06-14 09:00",
          requestNotes: "Please call first.",
        },
      );
      assert.equal(
        readConfirmationStateCookieValue(cookieValue, process.env.SMTP_URL),
        null,
      );
      assert.match(cookie, /Max-Age=300/);
      assert.equal(sentEmails.length, 1);
      assert.equal(sentEmails[0].to, "operator@example.com");
      assert.equal(sentEmails[0].replyTo, "guest@example.com");
      assert.match(sentEmails[0].text, /Guest details/);
      assert.match(sentEmails[0].text, /- Name: Guest Name/);
      assert.match(sentEmails[0].text, /Request details/);
      assert.match(sentEmails[0].text, /- Event type: Farm stay/);
      assert.match(
        sentEmails[0].text,
        /- Requested date and time: Sunday, June 14, 2026 at 9:00 AM Eastern Time/,
      );
      assert.match(
        sentEmails[0].text,
        /This is a request only\. Review and reply directly to the guest\./,
      );

      const reservationRequests = await readReservationRequests();

      assert.equal(reservationRequests.length, 1);
      assert.equal(reservationRequests[0].status, "pending");
      assert.equal(reservationRequests[0].eventType, "farm_stay");
      assert.equal(reservationRequests[0].guestName, "Guest Name");
      assert.equal(reservationRequests[0].guestEmail, "guest@example.com");
      assert.equal(
        reservationRequests[0].requestedDates,
        "2026-06-14 09:00",
      );
      assert.equal(reservationRequests[0].requestNotes, "Please call first.");
      assert.match(reservationRequests[0].id, /^[0-9a-f-]{36}$/);
      assert.ok(!Number.isNaN(Date.parse(reservationRequests[0].createdAt)));
    }),
  ),
);

test(
  "delivery failures redirect to reserve delivery error",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability(TEST_DATE, "available");
      const sentinelCredential = "smtp-password-sentinel";
      const sentinelGuestData = "guest@example.com";
      const smtpError = Object.assign(
        new Error(`${sentinelCredential} ${sentinelGuestData}`),
        {
          code: "EAUTH",
          response: `${sentinelCredential} ${sentinelGuestData}`,
          responseCode: 535,
        },
      );
      mockFailingEmailTransport(smtpError);

      const loggedErrors: unknown[][] = [];
      const originalConsoleError = console.error;
      console.error = (...args: unknown[]) => {
        loggedErrors.push(args);
      };

      try {
        const response = await POST(createReservationRequest());

        assert.equal(response.status, 303);
        assert.equal(readRedirectPath(response), "/reserve?error=delivery");
        assert.equal(response.headers.get("set-cookie"), null);

        const reservationRequests = await readReservationRequests();

        assert.equal(reservationRequests.length, 1);
        assert.deepEqual(loggedErrors, [
          [
            "reservation_email_delivery_failed",
            {
              category: "authentication",
              code: "EAUTH",
              responseCode: 535,
              stage: "smtp_authentication",
            },
          ],
        ]);
        assert.doesNotMatch(JSON.stringify(loggedErrors), /smtp-password-sentinel/);
        assert.doesNotMatch(JSON.stringify(loggedErrors), /guest@example\.com/);
      } finally {
        console.error = originalConsoleError;
      }
    }),
  ),
);

test(
  "delivery failure logging rejects arbitrary SMTP error metadata",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability(TEST_DATE, "available");
      const sentinelCredential = "smtp://user:credential@private.example";
      const sentinelGuestData = "Private Guest Notes";
      mockFailingEmailTransport({
        code: sentinelCredential,
        message: sentinelGuestData,
        response: `${sentinelCredential} ${sentinelGuestData}`,
        responseCode: "535",
        stack: sentinelCredential,
      });

      const loggedErrors: unknown[][] = [];
      const originalConsoleError = console.error;
      console.error = (...args: unknown[]) => {
        loggedErrors.push(args);
      };

      try {
        const response = await POST(createReservationRequest());

        assert.equal(response.status, 303);
        assert.equal(readRedirectPath(response), "/reserve?error=delivery");
        assert.equal(response.headers.get("set-cookie"), null);
        assert.equal((await readReservationRequests()).length, 1);
        assert.deepEqual(loggedErrors, [
          [
            "reservation_email_delivery_failed",
            {
              category: "unknown",
              code: "UNKNOWN",
              stage: "send_mail",
            },
          ],
        ]);
        assert.doesNotMatch(JSON.stringify(loggedErrors), /credential/);
        assert.doesNotMatch(JSON.stringify(loggedErrors), /Private Guest Notes/);
      } finally {
        console.error = originalConsoleError;
      }
    }),
  ),
);

test(
  "reservation persistence failures explain that the request was not saved",
  withAvailabilityStore(
    async (database) =>
      withEnvironment(async () => {
        await setOperatorDateAvailability(TEST_DATE, "available");
        setDatabaseForTests(failDatabaseMutations(database));

        const sentEmails: SentEmail[] = [];
        mockEmailTransport(sentEmails);

        const response = await POST(createReservationRequest());

        assert.equal(response.status, 303);
        assert.equal(readRedirectPath(response), "/reserve?error=persistence");
        assert.equal(response.headers.get("set-cookie"), null);
        assert.equal(sentEmails.length, 0);
      })(),
  ),
);

test(
  "missing production confirmation cookie secret explains that the request was not saved",
  withAvailabilityStore(
    withEnvironment(async () => {
      const previousNodeEnv = process.env.NODE_ENV;

      setNodeEnv("production");
      delete process.env.CONFIRMATION_COOKIE_SECRET;

      try {
        await setOperatorDateAvailability(TEST_DATE, "available");

        const sentEmails: SentEmail[] = [];
        mockEmailTransport(sentEmails);

        const response = await POST(createReservationRequest());

        assert.equal(response.status, 303);
        assert.equal(readRedirectPath(response), "/reserve?error=configuration");
        assert.equal(response.headers.get("set-cookie"), null);
        const jsonResponse = await POST(createReservationRequest({}, true));
        assert.equal(jsonResponse.status, 503);
        assert.deepEqual(await jsonResponse.json(), { outcome: "configuration" });
        assert.equal(jsonResponse.headers.get("set-cookie"), null);
        assert.equal(sentEmails.length, 0);
        assert.deepEqual(await readReservationRequests(), []);
      } finally {
        setNodeEnv(previousNodeEnv);
      }
    }),
  ),
);

test(
  "submit validation accepts a preferred time for a publicly available date",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability(TEST_DATE, "available");

      const sentEmails: SentEmail[] = [];
      mockEmailTransport(sentEmails);
      const [publicOption] = await getReserveDateOptions();

      assert.ok(publicOption);

      const response = await POST(
        createReservationRequest({
          preferredTime: "09:15",
          requestedDate: publicOption.date,
        }),
      );

      assert.equal(response.status, 303);
      assert.equal(readRedirectPath(response), "/confirmation");
      assert.equal(sentEmails.length, 1);
      assert.equal(
        (await readReservationRequests())[0].requestedDates,
        `${TEST_DATE} 09:15`,
      );
    }),
  ),
);

test(
  "submissions can target a second operator-available date",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability("2026-06-14", "available");
      await setOperatorDateAvailability("2026-06-15", "available");

      const sentEmails: SentEmail[] = [];
      mockEmailTransport(sentEmails);
      const secondDateOption = (await getReserveDateOptions()).find(
        (option) => option.date === "2026-06-15",
      );

      assert.ok(secondDateOption);

      const response = await POST(
        createReservationRequest({ requestedDate: secondDateOption.date }),
      );

      assert.equal(response.status, 303);
      assert.equal(readRedirectPath(response), "/confirmation");
      assert.equal(sentEmails.length, 1);
    }),
  ),
);

test(
  "unconfigured dates cannot be submitted",
  withAvailabilityStore(
    withEnvironment(async () => {
      const sentEmails: SentEmail[] = [];
      mockEmailTransport(sentEmails);

      const response = await POST(createReservationRequest());

      assert.equal(response.status, 303);
      assert.equal(readRedirectPath(response), "/reserve?error=arrival");
      assert.equal(response.headers.get("set-cookie"), null);
      assert.equal(sentEmails.length, 0);
      assert.deepEqual(await readReservationRequests(), []);
    }),
  ),
);

test(
  "blocked dates cannot be submitted",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability(TEST_DATE, "unavailable");

      const sentEmails: SentEmail[] = [];
      mockEmailTransport(sentEmails);

      const response = await POST(createReservationRequest());

      assert.equal(response.status, 303);
      assert.equal(readRedirectPath(response), "/reserve?error=arrival");
      assert.equal(response.headers.get("set-cookie"), null);
      assert.equal(sentEmails.length, 0);
      assert.deepEqual(await readReservationRequests(), []);
    }),
  ),
);

test(
  "window-end and out-of-window preferred times cannot be submitted",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability(TEST_DATE, "available");

      for (const preferredTime of ["08:45", "11:00"]) {
        const sentEmails: SentEmail[] = [];
        mockEmailTransport(sentEmails);
        const response = await POST(
          createReservationRequest({ preferredTime }),
        );

        assert.equal(response.status, 303);
        assert.equal(readRedirectPath(response), "/reserve?error=arrival");
        assert.equal(response.headers.get("set-cookie"), null);
        assert.equal(sentEmails.length, 0);
        assert.deepEqual(await readReservationRequests(), []);
      }
    }),
  ),
);

test(
  "non-quarter-hour preferred times fail safely",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability(TEST_DATE, "available");

      const sentEmails: SentEmail[] = [];
      mockEmailTransport(sentEmails);

      const response = await POST(
        createReservationRequest({
          preferredTime: "09:10",
        }),
      );

      assert.equal(response.status, 303);
      assert.equal(readRedirectPath(response), "/reserve?error=validation&fields=preferredTime");
      assert.equal(response.headers.get("set-cookie"), null);
      assert.equal(sentEmails.length, 0);
      assert.deepEqual(await readReservationRequests(), []);
    }),
  ),
);

test(
  "stale preferred times are rejected if the configured window changes",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability(TEST_DATE, "available");
      const [publicOption] = await getReserveDateOptions();

      assert.ok(publicOption);

      await setOperatorDateAvailabilityWindow(
        TEST_DATE,
        10 * 60,
        2 * 60,
      );

      const sentEmails: SentEmail[] = [];
      mockEmailTransport(sentEmails);
      const response = await POST(
        createReservationRequest({ requestedDate: publicOption.date }),
      );

      assert.equal(response.status, 303);
      assert.equal(readRedirectPath(response), "/reserve?error=arrival");
      assert.equal(response.headers.get("set-cookie"), null);
      assert.equal(sentEmails.length, 0);
      assert.deepEqual(await readReservationRequests(), []);
    }),
  ),
);

test(
  "accepted legacy start-time conflicts are rejected before submit",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability(TEST_DATE, "available");
      const acceptedRequest = await createReservationRequestRecord(
        {
          eventType: "farm_stay",
          guestEmail: "accepted@example.com",
          guestName: "Accepted Guest",
          requestNotes: "",
          requestedDates: `${TEST_DATE} 09:00 to 09:30`,
        },
      );
      assert.equal(
        await updateReservationRequestStatus(acceptedRequest.id, "accepted"),
        "updated",
      );

      const sentEmails: SentEmail[] = [];
      mockEmailTransport(sentEmails);
      const staleSubmitResponse = await POST(createReservationRequest());

      assert.equal(staleSubmitResponse.status, 303);
      assert.equal(readRedirectPath(staleSubmitResponse), "/reserve?error=arrival");
      assert.equal(staleSubmitResponse.headers.get("set-cookie"), null);
      assert.equal(sentEmails.length, 0);
      assert.equal((await readReservationRequests()).length, 1);
    }),
  ),
);

test(
  "malformed preferred date and time formats are rejected",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability(TEST_DATE, "available");

      const malformedOverrides: Record<string, string>[] = [
        { preferredTime: "9:00" },
        { requestedDate: "2026-02-30" },
      ];

      for (const overrides of malformedOverrides) {
        const sentEmails: SentEmail[] = [];
        mockEmailTransport(sentEmails);
        const response = await POST(createReservationRequest(overrides));

        assert.equal(response.status, 303);
        assert.equal(
          readRedirectPath(response),
          `/reserve?error=validation&fields=${"requestedDate" in overrides ? "requestedDate" : "preferredTime"}`,
        );
        assert.equal(response.headers.get("set-cookie"), null);
        assert.equal(sentEmails.length, 0);
        assert.deepEqual(await readReservationRequests(), []);
      }
    }),
  ),
);

test(
  "legacy event type values are normalized before confirmation and email",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability(TEST_DATE, "available");

      const sentEmails: SentEmail[] = [];
      mockEmailTransport(sentEmails);
      const response = await POST(
        createReservationRequest({ eventType: "farm stay" }),
      );
      const cookie = response.headers.get("set-cookie") ?? "";
      const cookieValue = /bgh_confirmation_request=([^;]+)/.exec(cookie)?.[1];

      assert.equal(response.status, 303);
      assert.equal(readRedirectPath(response), "/confirmation");
      assert.deepEqual(
        readConfirmationStateCookieValue(
          cookieValue,
          process.env.CONFIRMATION_COOKIE_SECRET,
        ),
        {
          contactEmail: "operator@example.com",
          eventType: "farm_stay",
          guestEmail: "guest@example.com",
          guestName: "Guest Name",
          requestedDates: "2026-06-14 09:00",
          requestNotes: "Please call first.",
        },
      );
      assert.equal(sentEmails.length, 1);
      assert.match(sentEmails[0].text, /- Event type: Farm stay/);
      assert.match(
        sentEmails[0].text,
        /- Requested date and time: Sunday, June 14, 2026 at 9:00 AM Eastern Time/,
      );
    }),
  ),
);

test(
  "unsupported event types are rejected",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability(TEST_DATE, "available");

      const sentEmails: SentEmail[] = [];
      mockEmailTransport(sentEmails);
      const response = await POST(
        createReservationRequest({ eventType: "birthday-party" }),
      );

      assert.equal(response.status, 303);
      assert.equal(readRedirectPath(response), "/reserve?error=validation&fields=eventType");
      assert.equal(response.headers.get("set-cookie"), null);
      assert.equal(sentEmails.length, 0);
    }),
  ),
);

test(
  "invalid submission payloads fail safely",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability(TEST_DATE, "available");

      const sentEmails: SentEmail[] = [];
      mockEmailTransport(sentEmails);

      const response = await POST(createReservationRequest({ guestEmail: "bad" }));

      assert.equal(response.status, 303);
      assert.equal(readRedirectPath(response), "/reserve?error=validation&fields=guestEmail");
      assert.equal(response.headers.get("set-cookie"), null);
      assert.equal(sentEmails.length, 0);
    }),
  ),
);

test(
  "missing required submission fields fail safely",
  withAvailabilityStore(
    withEnvironment(async () => {
      await setOperatorDateAvailability(TEST_DATE, "available");

      const sentEmails: SentEmail[] = [];
      mockEmailTransport(sentEmails);

      const response = await POST(createReservationRequest({ guestName: "" }));

      assert.equal(response.status, 303);
      assert.equal(readRedirectPath(response), "/reserve?error=validation&fields=guestName");
      assert.equal(response.headers.get("set-cookie"), null);
      assert.equal(sentEmails.length, 0);
    }),
  ),
);

const offeredSchedule = {
  date: TEST_DATE,
  startMinute: 600,
  endMinute: 720,
  sessionDurationMinutes: 30,
  arrivalMinutes: [600, 630, 660, 690],
};

function withOfferedFlow(runTest: (database: DatabaseAccess) => Promise<void>) {
  return withAvailabilityStore(async (database) => {
    await withEnvironment(async () => {
      const oldFlag = process.env.BGH_TEST_PUBLIC_ARRIVALS;
      process.env.BGH_TEST_PUBLIC_ARRIVALS = "1";
      try {
        await runTest(database);
      } finally {
        if (oldFlag === undefined) delete process.env.BGH_TEST_PUBLIC_ARRIVALS;
        else process.env.BGH_TEST_PUBLIC_ARRIVALS = oldFlag;
      }
    })();
  });
}

async function publicOptions() {
  return getPublicArrivalOptions(process.env.CONFIRMATION_COOKIE_SECRET!);
}

test("the offered flow stays dormant outside test mode even with the test flag", () => {
  const previous = process.env.NODE_ENV;
  const oldFlag = process.env.BGH_TEST_PUBLIC_ARRIVALS;
  setNodeEnv("production");
  process.env.BGH_TEST_PUBLIC_ARRIVALS = "1";
  try {
    assert.equal(isPublicArrivalSelectionEnabled(), false);
  } finally {
    setNodeEnv(previous);
    if (oldFlag === undefined) delete process.env.BGH_TEST_PUBLIC_ARRIVALS;
    else process.env.BGH_TEST_PUBLIC_ARRIVALS = oldFlag;
  }
});

test("public availability excludes blocked, legacy-only and fully occupied dates", withOfferedFlow(async () => {
  await setOperatorDateOfferedArrivals(offeredSchedule);
  await setOperatorDateAvailability("2026-06-15", "unavailable");
  await setOperatorDateAvailability("2026-06-16", "available");
  await setOperatorDateOfferedArrivals({ ...offeredSchedule, date: "2026-06-17", arrivalMinutes: [600] });

  // Model reservations accepted before the offered-arrival cutover.
  await writeReservationRequests(
    [`${TEST_DATE} 10:15 to 11:00`, "2026-06-17 10:00 to 10:30"].map(
      (requestedDates, index) => ({
        id: `legacy-accepted-${index}`, status: "accepted",
        createdAt: "2026-06-01T12:00:00Z", eventType: "farm_stay",
        guestEmail: "other@example.com", guestName: "Other Guest",
        requestNotes: "", requestedDates,
      }),
    ),
  );

  const options = await publicOptions();
  assert.deepEqual(options.map(({ date, arrivals }) => ({
    date, labels: arrivals.map(({ label }) => label),
  })), [{ date: TEST_DATE, labels: ["11:00 AM", "11:30 AM"] }]);

  const markup = renderToStaticMarkup(await ReservePage({ searchParams: Promise.resolve({}) }));
  assert.match(markup, /<legend[^>]*>Choose a date and arrival time/);
  assert.match(markup, /<label for="requestedDate"[^>]*>Date/);
  assert.match(markup, /<select id="requestedDate" name="requestedDate" required/);
  assert.doesNotMatch(markup, /type="time"|preferredTime|value="2026-06-1[567]"/);
}));

test("two guests can request the same arrival and retain server-owned snapshots", withOfferedFlow(async () => {
  await setOperatorDateOfferedArrivals(offeredSchedule);
  const [{ arrivals }] = await publicOptions();
  const sentEmails: SentEmail[] = [];
  mockEmailTransport(sentEmails);

  const responses = await Promise.all(["first", "second"].map((name) =>
    POST(createReservationRequest({
      guestEmail: `${name}@example.com`,
      arrival: arrivals[0].value,
      sessionDurationMinutes: "480",
    })),
  ));
  assert.deepEqual(responses.map(readRedirectPath), ["/confirmation", "/confirmation"]);
  assert.ok(responses.every((response) => response.status === 303 && response.headers.has("set-cookie")));
  assert.equal(sentEmails.length, 2);
  await setOperatorDateAvailability(TEST_DATE, "unavailable");
  const stored = await readReservationRequests();
  assert.equal(stored.length, 2);
  for (const request of stored) {
    assert.equal(request.status, "pending");
    assert.equal(request.requestedDates, `${TEST_DATE} 10:00`);
    assert.equal(request.sessionDate, TEST_DATE);
    assert.equal(request.sessionStartMinute, 600);
    assert.equal(request.sessionDurationMinutes, 30);
  }
}));

test("rejects forged, cross-date, removed and stale-duration selections", withOfferedFlow(async () => {
  await setOperatorDateOfferedArrivals(offeredSchedule);
  const otherDate = "2026-06-15";
  await setOperatorDateOfferedArrivals({ ...offeredSchedule, date: otherDate });
  const [{ arrivals }] = await publicOptions();
  const sentEmails: SentEmail[] = [];
  mockEmailTransport(sentEmails);
  const firstChoice = arrivals[0].value;

  await setOperatorDateOfferedArrivals({ ...offeredSchedule, arrivalMinutes: [630, 660, 690] });
  const removed = await POST(createReservationRequest({ arrival: firstChoice }));
  assert.equal(readRedirectPath(removed), "/reserve?error=arrival");

  await setOperatorDateOfferedArrivals({ ...offeredSchedule, sessionDurationMinutes: 20 });
  const staleSelections: Record<string, string>[] = [
    { arrival: firstChoice },
    { arrival: firstChoice.replace("600.30.", "600.20.") },
    { arrival: firstChoice.replace("600.", "601.") },
    { arrival: firstChoice, requestedDate: otherDate },
    { arrival: "10:00" },
  ];
  for (const fields of staleSelections) {
    const response = await POST(createReservationRequest(fields));
    assert.equal(readRedirectPath(response), "/reserve?error=arrival");
    assert.equal(response.headers.get("set-cookie"), null);
  }
  assert.deepEqual(await readReservationRequests(), []);
  assert.equal(sentEmails.length, 0);
}));

for (const change of ["duration", "acceptance"] as const) {
  test(`submission waits for a concurrent ${change} and revalidates after the date lock`,
    withOfferedFlow(async (database) => {
      await setOperatorDateOfferedArrivals(offeredSchedule);
      const [{ arrivals }] = await publicOptions();
      const pending = await createReservationRequestRecord({
        eventType: "farm_stay", guestEmail: "other@example.com", guestName: "Other Guest",
        requestNotes: "", requestedDates: `${TEST_DATE} 10:00 to 10:30`,
      });
      const sentEmails: SentEmail[] = [];
      mockEmailTransport(sentEmails);

      let observeLockAttempt!: () => void;
      const lockAttempt = new Promise<void>((resolve) => { observeLockAttempt = resolve; });
      const observedDatabase: DatabaseAccess = {
        query: database.query.bind(database),
        transaction: (operation) => database.transaction((client) => operation({
          query(text, values) {
            if (text.includes("pg_advisory_xact_lock")) observeLockAttempt();
            return client.query(text, values);
          },
        })),
      };

      let submission!: Promise<Response>;
      await database.transaction(async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 261))", [TEST_DATE]);
        const lockedDatabase: DatabaseAccess = {
          query: client.query,
          transaction: (operation) => operation(client),
        };
        setDatabaseForTests(observedDatabase);
        submission = POST(createReservationRequest({ arrival: arrivals[0].value }));
        await Promise.race([
          lockAttempt,
          submission.then(() => { throw new Error("Submission bypassed the date lock"); }),
        ]);
        if (change === "duration") {
          await setOperatorDateOfferedArrivals({
            ...offeredSchedule, sessionDurationMinutes: 20,
          }, lockedDatabase);
        } else {
          assert.equal(
            await updateReservationRequestStatus(pending.id, "accepted", lockedDatabase),
            "updated",
          );
        }
      });
      assert.equal(readRedirectPath(await submission), "/reserve?error=arrival");
      assert.equal(sentEmails.length, 0);
      assert.deepEqual((await readReservationRequests()).map(({ id }) => id), [pending.id]);
    }),
  );
}

test("JSON reports simultaneous field errors before availability checks or side effects", withEnvironment(async () => {
  setDatabaseForTests(createUnavailableTestDatabase());
  const sentEmails: SentEmail[] = [];
  mockEmailTransport(sentEmails);
  const marker = "private-form-value";
  const invalid = {
    guestName: " ", guestEmail: marker, phone: " ", eventType: marker,
    requestedDate: "2026-02-30", preferredTime: "09:10", requestNotes: marker,
  };
  try {
    const response = await POST(createReservationRequest(invalid, true));
    assert.equal(response.status, 400);
    const body = await response.text();
    assert.doesNotMatch(body, new RegExp(marker));
    assert.deepEqual(JSON.parse(body), {
      outcome: "validation",
      fieldErrors: {
        guestName: "Enter your name.",
        guestEmail: "Enter a valid email address, such as name@example.com.",
        phone: "Enter your phone number.",
        eventType: "Choose an event type from the list.",
        requestedDate: "Choose a valid date.",
        preferredTime: "Enter a start time in 15-minute increments.",
      },
    });
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("location"), null);
    assert.equal(response.headers.get("set-cookie"), null);

    const fallback = await POST(createReservationRequest(invalid));
    assert.equal(fallback.status, 303);
    const location = new URL(fallback.headers.get("location")!);
    assert.equal(location.pathname, "/reserve");
    assert.equal(location.searchParams.get("error"), "validation");
    assert.equal(location.searchParams.get("fields"), "guestName,guestEmail,phone,eventType,requestedDate,preferredTime");
    assert.doesNotMatch(location.toString(), new RegExp(marker));
    assert.equal(fallback.headers.get("set-cookie"), null);
    assert.deepEqual(sentEmails, []);
  } finally {
    setDatabaseForTests(null);
  }
}));

test("malformed request bodies return a safe JSON validation outcome", async () => {
  const response = await POST(new Request("http://localhost/reserve/submit", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: '{"guestName":"private-form-value"}',
  }));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { outcome: "validation" });
  assert.equal(response.headers.get("set-cookie"), null);
});

test("JSON distinguishes failed availability reads from unavailable selections", withAvailabilityStore(async (database) => {
  const unavailable = await POST(createReservationRequest({}, true));
  assert.equal(unavailable.status, 409);
  assert.deepEqual(await unavailable.json(), { outcome: "arrival" });
  assert.equal(unavailable.headers.get("set-cookie"), null);

  setDatabaseForTests(createUnavailableTestDatabase());
  try {
    const failure = await POST(createReservationRequest({}, true));
    assert.equal(failure.status, 500);
    assert.deepEqual(await failure.json(), { outcome: "persistence" });
    assert.equal(failure.headers.get("set-cookie"), null);
  } finally {
    setDatabaseForTests(database);
  }
  assert.deepEqual(await readReservationRequests(database), []);
}));

test("JSON success keeps the confirmation cookie and phone is presence-only", withAvailabilityStore(
  withEnvironment(async () => {
    await setOperatorDateAvailability(TEST_DATE, "available");
    const sentEmails: SentEmail[] = [];
    mockEmailTransport(sentEmails);
    const phone = "extension reception";
    const response = await POST(createReservationRequest({ phone, eventType: "Farm Stay" }, true));

    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { outcome: "success", location: "/confirmation" });
    const cookie = response.headers.get("set-cookie")!;
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Path=\/confirmation/);
    const value = /bgh_confirmation_request=([^;]+)/.exec(cookie)?.[1];
    const confirmation = readConfirmationStateCookieValue(value, process.env.CONFIRMATION_COOKIE_SECRET);
    assert.equal(confirmation?.eventType, "farm_stay");
    assert.doesNotMatch(JSON.stringify(confirmation), new RegExp(phone));
    assert.doesNotMatch(sentEmails[0].text, new RegExp(phone));
    assert.equal((await readReservationRequests())[0].status, "pending");
  }),
));

test("JSON email failure reports a saved request and returns no cookie", withAvailabilityStore(
  withEnvironment(async () => {
    await setOperatorDateAvailability(TEST_DATE, "available");
    mockFailingEmailTransport(new Error("private SMTP diagnostic"));
    const response = await POST(createReservationRequest({}, true));
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { outcome: "delivery" });
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal((await readReservationRequests())[0].status, "pending");
  }),
));

test("explicit mode reports missing arrival as a field error and stale arrival as availability", withOfferedFlow(async () => {
  const invalid = await POST(createReservationRequest({ arrival: "" }, true));
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), {
    outcome: "validation", fieldErrors: { arrival: "Choose an arrival time for your selected date." },
  });

  await setOperatorDateOfferedArrivals(offeredSchedule);
  const [{ arrivals }] = await publicOptions();
  await setOperatorDateAvailability(TEST_DATE, "unavailable");
  const stale = await POST(createReservationRequest({ arrival: arrivals[0].value }, true));
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { outcome: "arrival" });
  assert.equal(stale.headers.get("set-cookie"), null);
  assert.deepEqual(await readReservationRequests(), []);
}));
