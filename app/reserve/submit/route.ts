import { NextResponse } from "next/server";
import { validatePreferredTimeRequest } from "../../../lib/reserve-example-availability";
import {
  isPublicArrivalSelectionEnabled,
  submitOfferedArrivalRequest,
} from "../../../lib/public-arrivals";
import { validateReservationForm } from "../../lib/reservation-form-validation";
import { createReservationRequestRecord } from "../../lib/reservation-requests";
import {
  CONFIRMATION_COOKIE_MAX_AGE_SECONDS,
  CONFIRMATION_COOKIE_NAME,
  createConfirmationStateCookieValue,
  getConfirmationCookieSecret,
} from "../../lib/confirmation-state";
import {
  getReservationEmailFailureDiagnostic,
  sendReservationRequestEmail,
} from "../../lib/reservation-email";

const OUTCOME_STATUS = {
  validation: 400,
  arrival: 409,
  configuration: 503,
  persistence: 500,
  delivery: 502,
} as const;

type Failure = keyof typeof OUTCOME_STATUS;

export async function POST(request: Request) {
  const wantsJson = request.headers.get("accept") === "application/json";

  function fail(outcome: Failure, fieldErrors?: Record<string, string>) {
    if (wantsJson) {
      return NextResponse.json(
        fieldErrors ? { outcome, fieldErrors } : { outcome },
        { status: OUTCOME_STATUS[outcome], headers: { "Cache-Control": "no-store" } },
      );
    }
    const url = new URL("/reserve", request.url);
    url.searchParams.set("error", outcome);
    if (fieldErrors) url.searchParams.set("fields", Object.keys(fieldErrors).join(","));
    return NextResponse.redirect(url, { status: 303 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return fail("validation");
  }

  const offeredArrivals = isPublicArrivalSelectionEnabled();
  const validation = validateReservationForm(formData, offeredArrivals);
  if (!validation.ok) return fail("validation", validation.errors);
  const { guest, requestedDate, selectedTime } = validation;

  let legacyRequestedDates: string | null = null;
  if (!offeredArrivals) {
    try {
      legacyRequestedDates = await validatePreferredTimeRequest(requestedDate, selectedTime);
    } catch {
      return fail("persistence");
    }
    if (!legacyRequestedDates) return fail("arrival");
  }

  const signingSecret = getConfirmationCookieSecret();
  if (!signingSecret) return fail("configuration");

  let requestedDates: string;
  try {
    const record = legacyRequestedDates
      ? await createReservationRequestRecord({ ...guest, requestedDates: legacyRequestedDates })
      : await submitOfferedArrivalRequest(requestedDate, selectedTime, signingSecret, guest);
    if (!record) return fail("arrival");
    requestedDates = record.requestedDates;
  } catch {
    return fail("persistence");
  }

  let contactEmail: string;
  try {
    const email = await sendReservationRequestEmail({ ...guest, requestedDates });
    contactEmail = email.contactEmail;
  } catch (error) {
    console.error("reservation_email_delivery_failed", getReservationEmailFailureDiagnostic(error));
    return fail("delivery");
  }

  const response = wantsJson
    ? NextResponse.json(
        { outcome: "success", location: "/confirmation" },
        { status: 201, headers: { "Cache-Control": "no-store" } },
      )
    : NextResponse.redirect(new URL("/confirmation", request.url), { status: 303 });

  response.cookies.set(
    CONFIRMATION_COOKIE_NAME,
    createConfirmationStateCookieValue({ ...guest, contactEmail, requestedDates }, signingSecret),
    {
      httpOnly: true,
      maxAge: CONFIRMATION_COOKIE_MAX_AGE_SECONDS,
      path: "/confirmation",
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    },
  );

  return response;
}
