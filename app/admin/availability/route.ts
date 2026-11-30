import { NextResponse } from "next/server";
import { normalizeOfferedArrivalSchedule } from "../../../lib/offered-arrivals";
import { getDatabase } from "../../../lib/server/database";
import {
  isOperatorAvailabilityDate,
  isOperatorAvailabilityWindow,
  setOperatorDateAvailability,
  setOperatorDateAvailabilityWindow,
  setOperatorDateOfferedArrivals,
} from "../../../lib/operator-availability";

type AvailabilityUpdateRequest = {
  arrivalMinutes?: unknown;
  date?: unknown;
  endMinute?: unknown;
  durationMinutes?: unknown;
  mode?: unknown;
  sessionDurationMinutes?: unknown;
  startMinute?: unknown;
};

const SAVE_ERROR =
  "Availability could not be saved. No availability changes were saved.";

function invalidAvailabilityResponse(error = SAVE_ERROR) {
  return NextResponse.json({ error }, { status: 400 });
}

async function saveOfferedArrivals(date: string, body: AvailabilityUpdateRequest) {
  const { arrivalMinutes, endMinute, sessionDurationMinutes, startMinute } = body;
  if (typeof startMinute !== "number") {
    return invalidAvailabilityResponse("Choose a Start Time.");
  }
  if (typeof endMinute !== "number") {
    return invalidAvailabilityResponse("Choose an End Time.");
  }
  if (typeof sessionDurationMinutes !== "number") {
    return invalidAvailabilityResponse("Choose a Session Duration in whole minutes.");
  }
  if (!Array.isArray(arrivalMinutes)) {
    return invalidAvailabilityResponse("Enter at least one arrival time.");
  }

  let schedule;
  try {
    schedule = normalizeOfferedArrivalSchedule({
      date, arrivalMinutes, endMinute, sessionDurationMinutes, startMinute,
    });
  } catch (error) {
    return invalidAvailabilityResponse(error instanceof Error ? error.message : SAVE_ERROR);
  }

  return getDatabase().transaction(async (client) => {
    // A legacy window still drives public requests until cutover.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 261))", [date]);
    const legacy = await client.query(
      `SELECT 1 FROM operator_availability
       WHERE availability_date = $1 AND mode = 'available' AND arrival_minutes IS NULL`,
      [date],
    );
    if (legacy.rows.length > 0) {
      return NextResponse.json(
        { error: "This date has public hours. Edit those hours until arrival scheduling is enabled for guests." },
        { status: 409 },
      );
    }

    const availability = await setOperatorDateOfferedArrivals(schedule, {
      query: client.query,
      transaction: (operation) => operation(client),
    });
    return NextResponse.json({ availability });
  });
}

export async function POST(request: Request) {
  let body: AvailabilityUpdateRequest;

  try {
    body = (await request.json()) as AvailabilityUpdateRequest;
  } catch {
    return invalidAvailabilityResponse();
  }

  try {
    if (
      !body ||
      typeof body.date !== "string" ||
      !isOperatorAvailabilityDate(body.date) ||
      (body.mode !== "available" && body.mode !== "unavailable")
    ) {
      return invalidAvailabilityResponse();
    }

    if (body.mode === "available") {
      if ("arrivalMinutes" in body || "sessionDurationMinutes" in body || "endMinute" in body) {
        return await saveOfferedArrivals(body.date, body);
      }
      if (
        typeof body.startMinute !== "number" ||
        typeof body.durationMinutes !== "number" ||
        !isOperatorAvailabilityWindow(
          body.startMinute,
          body.durationMinutes,
        )
      ) {
        return invalidAvailabilityResponse();
      }

      const availability = await setOperatorDateAvailabilityWindow(
        body.date,
        body.startMinute,
        body.durationMinutes,
      );

      return NextResponse.json({ availability });
    }

    const availability = await setOperatorDateAvailability(
      body.date,
      "unavailable",
    );

    return NextResponse.json({ availability });
  } catch {
    return NextResponse.json({ error: SAVE_ERROR }, { status: 500 });
  }
}
