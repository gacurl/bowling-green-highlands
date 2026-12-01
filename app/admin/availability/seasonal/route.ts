import { NextResponse } from "next/server";
import { isPublicArrivalSelectionEnabled } from "../../../../lib/arrival-cutover";
import {
  previewSeasonalAvailability,
  saveSeasonalAvailability,
  StaleSeasonalPreviewError,
} from "../../../../lib/operator-availability";
import { MINUTES_PER_DAY, MIN_SESSION_DURATION_MINUTES } from "../../../../lib/offered-arrivals";
import { SeasonalValidationError } from "../../../../lib/seasonal-dates";

function errorResponse(status: number, code: string, error: string) {
  return NextResponse.json({ code, error }, { status });
}

export async function POST(request: Request) {
  if (!isPublicArrivalSelectionEnabled()) {
    return errorResponse(409, "explicit_mode_required", "Seasonal scheduling requires explicit arrival scheduling.");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(400, "invalid_draft", "Enter a season date range, weekdays, and arrival schedule.");
  }

  const input = body as Record<string, unknown> | null;
  const schedule = input?.schedule as Record<string, unknown> | null | undefined;
  if (
    (input?.action !== "preview" && input?.action !== "save") ||
    typeof input.startDate !== "string" ||
    typeof input.endDate !== "string" ||
    !Array.isArray(input.weekdays) ||
    input.weekdays.length > 7 ||
    !input.weekdays.every((weekday) => Number.isInteger(weekday)) ||
    typeof schedule?.startMinute !== "number" ||
    typeof schedule.endMinute !== "number" ||
    typeof schedule.sessionDurationMinutes !== "number" ||
    !Array.isArray(schedule.arrivalMinutes) ||
    schedule.arrivalMinutes.length === 0 ||
    schedule.arrivalMinutes.length > MINUTES_PER_DAY / MIN_SESSION_DURATION_MINUTES ||
    !schedule.arrivalMinutes.every((minute) => Number.isInteger(minute))
  ) {
    return errorResponse(400, "invalid_draft", "Enter a season date range, weekdays, and arrival schedule.");
  }

  const draft = {
    startDate: input.startDate,
    endDate: input.endDate,
    weekdays: input.weekdays,
    schedule: {
      startMinute: schedule.startMinute,
      endMinute: schedule.endMinute,
      sessionDurationMinutes: schedule.sessionDurationMinutes,
      arrivalMinutes: schedule.arrivalMinutes,
    },
  };
  try {
    if (input.action === "preview") {
      return NextResponse.json(await previewSeasonalAvailability(draft));
    }
    if (typeof input.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.fingerprint)) {
      return errorResponse(400, "invalid_preview", "Preview the season before saving.");
    }
    return NextResponse.json(await saveSeasonalAvailability(draft, input.fingerprint));
  } catch (error) {
    if (error instanceof SeasonalValidationError) {
      return errorResponse(400, "invalid_draft", error.message);
    }
    if (error instanceof StaleSeasonalPreviewError) {
      return errorResponse(409, "stale_preview", "Availability or the schedule changed. Preview the season again before saving.");
    }
    if (error && typeof error === "object" && "code" in error &&
      (error.code === "55P03" || error.code === "57014" || error.code === "40P01")) {
      return errorResponse(409, "busy", "Availability is busy. Preview the season again and retry.");
    }
    return input.action === "preview"
      ? errorResponse(500, "preview_unavailable", "The season could not be previewed. Try again.")
      : errorResponse(500, "unconfirmed", "The save could not be confirmed. Preview the season again before retrying.");
  }
}
