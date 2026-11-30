import { NextResponse } from "next/server";
import { validatePreferredTimeRequest } from "../../../lib/reserve-example-availability";
import {
  isPublicArrivalSelectionEnabled,
  submitOfferedArrivalRequest,
} from "../../../lib/public-arrivals";
import { normalizeEventType } from "../../lib/event-type";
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

const BASIC_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONFIGURATION_ERROR_QUERY = "/reserve?error=configuration";
const PERSISTENCE_ERROR_QUERY = "/reserve?error=persistence";
const VALIDATION_ERROR_QUERY = "/reserve?error=validation";
const DELIVERY_ERROR_QUERY = "/reserve?error=delivery";

function readRequiredString(formData: FormData, key: string) {
  const value = formData.get(key);

  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Missing required form field: ${key}`);
  }

  return value.trim();
}

function readOptionalString(formData: FormData, key: string) {
  const value = formData.get(key);

  return typeof value === "string" ? value.trim() : "";
}

function isValidEmail(value: string) {
  return BASIC_EMAIL_PATTERN.test(value);
}

export async function POST(request: Request) {
  const formData = await request.formData();

  try {
    const guestName = readRequiredString(formData, "guestName");
    const guestEmail = readRequiredString(formData, "guestEmail");
    const eventType = readRequiredString(formData, "eventType");
    const requestedDate = readRequiredString(formData, "requestedDate");
    const offeredArrivals = isPublicArrivalSelectionEnabled();
    const selectedTime = readRequiredString(formData, offeredArrivals ? "arrival" : "preferredTime");
    const requestNotes = readOptionalString(formData, "requestNotes");

    if (!isValidEmail(guestEmail)) {
      throw new Error("Invalid email address");
    }

    const legacyRequestedDates = offeredArrivals
      ? null
      : await validatePreferredTimeRequest(requestedDate, selectedTime);

    if (!offeredArrivals && !legacyRequestedDates) {
      throw new Error("Invalid preferred time request");
    }

    const normalizedEventType = normalizeEventType(eventType);

    if (!normalizedEventType) {
      throw new Error("Invalid event type");
    }

    const confirmationCookieSecret = getConfirmationCookieSecret();

    if (!confirmationCookieSecret) {
      return NextResponse.redirect(
        new URL(CONFIGURATION_ERROR_QUERY, request.url),
        { status: 303 },
      );
    }

    const guest = { eventType: normalizedEventType, guestEmail, guestName, requestNotes };
    let requestedDates: string;

    try {
      if (legacyRequestedDates) {
        const record = await createReservationRequestRecord({
          ...guest, requestedDates: legacyRequestedDates,
        });
        requestedDates = record.requestedDates;
      } else {
        const record = await submitOfferedArrivalRequest(
          requestedDate, selectedTime, confirmationCookieSecret, guest,
        );
        if (!record) {
          return NextResponse.redirect(new URL("/reserve?error=arrival", request.url), { status: 303 });
        }
        requestedDates = record.requestedDates;
      }
    } catch {
      return NextResponse.redirect(
        new URL(PERSISTENCE_ERROR_QUERY, request.url),
        { status: 303 },
      );
    }

    let contactEmail: string;

    try {
      const emailResult = await sendReservationRequestEmail({
        eventType: normalizedEventType,
        guestEmail,
        guestName,
        requestNotes,
        requestedDates,
      });
      contactEmail = emailResult.contactEmail;
    } catch (error) {
      console.error(
        "reservation_email_delivery_failed",
        getReservationEmailFailureDiagnostic(error),
      );
      return NextResponse.redirect(
        new URL(DELIVERY_ERROR_QUERY, request.url),
        { status: 303 },
      );
    }

    const response = NextResponse.redirect(
      new URL("/confirmation", request.url),
      { status: 303 },
    );

    response.cookies.set(
      CONFIRMATION_COOKIE_NAME,
      createConfirmationStateCookieValue(
        {
          contactEmail,
          eventType: normalizedEventType,
          guestEmail,
          guestName,
          requestedDates,
          requestNotes,
        },
        confirmationCookieSecret,
      ),
      {
        httpOnly: true,
        maxAge: CONFIRMATION_COOKIE_MAX_AGE_SECONDS,
        path: "/confirmation",
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
      },
    );

    return response;
  } catch {
    return NextResponse.redirect(
      new URL(VALIDATION_ERROR_QUERY, request.url),
      {
        status: 303,
      },
    );
  }
}
