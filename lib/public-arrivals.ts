import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { createReservationRequestRecord } from "../app/lib/reservation-requests";
import {
  readOperatorAvailability,
  readOperatorDateAvailability,
  type OperatorDayAvailability,
} from "./operator-availability";
import { isOperatorAvailabilityDate } from "./offered-arrivals";
import { formatFarmLocalTime } from "./requested-slot";
import { getDatabase, type DatabaseQueryable } from "./server/database";
import { toTimeString } from "./slots";

export type ArrivalDateOption = {
  date: string;
  arrivals: { label: string; value: string }[];
};

type AcceptedInterval = {
  session_date: string;
  session_start_minute: number;
  session_duration_minutes: number;
};

export { isPublicArrivalSelectionEnabled } from "./arrival-cutover";

async function readAcceptedIntervals(database: DatabaseQueryable, date?: string) {
  const { rows } = await database.query<AcceptedInterval>(
    `SELECT session_date::text, session_start_minute, session_duration_minutes
     FROM reservation_requests
     WHERE status = 'accepted'
     ${date === undefined ? "" : "AND session_date = $1"}`,
    date === undefined ? [] : [date],
  );
  return rows;
}

function getEligibleArrivals(
  day: OperatorDayAvailability,
  date: string,
  accepted: readonly AcceptedInterval[],
) {
  const { sessionDurationMinutes } = day;
  if (day.mode !== "available" || !day.arrivalMinutes || sessionDurationMinutes === undefined) {
    return null;
  }

  // The availability reader already applies shared schedule validation.
  const starts = day.arrivalMinutes.filter((minute) =>
    !accepted.some((session) =>
      session.session_date === date &&
      minute < session.session_start_minute + session.session_duration_minutes &&
      session.session_start_minute < minute + sessionDurationMinutes,
    ),
  );
  return { starts, sessionDurationMinutes };
}

function signSelection(date: string, start: number, duration: number, secret: string) {
  return createHmac("sha256", secret)
    .update(`public-arrival-v1:${date}:${start}:${duration}`)
    .digest("base64url");
}

export async function getPublicArrivalOptions(secret: string): Promise<ArrivalDateOption[]> {
  const [availability, accepted] = await Promise.all([
    readOperatorAvailability(),
    readAcceptedIntervals(getDatabase()),
  ]);

  return Object.entries(availability).flatMap(([date, day]) => {
    const eligible = getEligibleArrivals(day, date, accepted);
    if (!eligible?.starts.length) return [];

    return [{
      date,
      arrivals: eligible.starts.map((start) => ({
        label: formatFarmLocalTime(toTimeString(start)),
        value: `${start}.${eligible.sessionDurationMinutes}.${signSelection(
          date, start, eligible.sessionDurationMinutes, secret,
        )}`,
      })),
    }];
  });
}

export async function submitOfferedArrivalRequest(
  date: string,
  selection: string,
  secret: string,
  guest: Pick<
    Parameters<typeof createReservationRequestRecord>[0],
    "eventType" | "guestEmail" | "guestName" | "requestNotes"
  >,
) {
  if (!isOperatorAvailabilityDate(date)) return null;
  const selectionParts = /^(\d{1,4})\.(\d{1,3})\.([\w-]{43})$/.exec(selection);
  if (!selectionParts) return null;

  const [, rawStart, rawDuration, signature] = selectionParts;
  const start = Number(rawStart);
  const shownDuration = Number(rawDuration);
  const expectedSignature = signSelection(date, start, shownDuration, secret);
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature))) {
    return null;
  }

  return getDatabase().transaction(async (client) => {
    // Schedule writes and acceptance take the same lock before changing this date.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 261))", [date]);
    const day = await readOperatorDateAvailability(date, client);
    const accepted = await readAcceptedIntervals(client, date);
    const eligible = getEligibleArrivals(day, date, accepted);
    if (
      !eligible ||
      eligible.sessionDurationMinutes !== shownDuration ||
      !eligible.starts.includes(start)
    ) {
      return null;
    }

    return createReservationRequestRecord({
      ...guest,
      requestedDates: `${date} ${toTimeString(start)}`,
      sessionDurationMinutes: eligible.sessionDurationMinutes,
    }, client);
  });
}
