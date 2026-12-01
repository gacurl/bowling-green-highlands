import { isOperatorAvailabilityDate } from "../../lib/offered-arrivals";
import { PREFERRED_TIME_INCREMENT_MINUTES } from "../../lib/reserve-example-availability";
import { toMinutes } from "../../lib/slots";
import { normalizeEventType } from "./event-type";

import { RESERVATION_FIELD_MESSAGES } from "./operational-error-messages";

type FieldErrors = Partial<Record<keyof typeof RESERVATION_FIELD_MESSAGES, string>>;
const BASIC_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readText(formData: FormData, field: string) {
  const value = formData.get(field);
  return typeof value === "string" ? value.trim() : "";
}

export function validateReservationForm(formData: FormData, offeredArrivals: boolean) {
  const guestName = readText(formData, "guestName");
  const guestEmail = readText(formData, "guestEmail");
  const phone = readText(formData, "phone");
  const eventType = normalizeEventType(readText(formData, "eventType"));
  const requestedDate = readText(formData, "requestedDate");
  const selectedTime = readText(formData, offeredArrivals ? "arrival" : "preferredTime");
  const errors: FieldErrors = {};

  if (!guestName) errors.guestName = RESERVATION_FIELD_MESSAGES.guestName;
  if (!BASIC_EMAIL_PATTERN.test(guestEmail)) errors.guestEmail = RESERVATION_FIELD_MESSAGES.guestEmail;
  if (!phone) errors.phone = RESERVATION_FIELD_MESSAGES.phone;
  if (!eventType) errors.eventType = RESERVATION_FIELD_MESSAGES.eventType;
  if (!isOperatorAvailabilityDate(requestedDate)) {
    errors.requestedDate = RESERVATION_FIELD_MESSAGES.requestedDate;
  }

  if (offeredArrivals) {
    if (!selectedTime) errors.arrival = RESERVATION_FIELD_MESSAGES.arrival;
  } else {
    const minute = toMinutes(selectedTime);
    if (minute === null || minute % PREFERRED_TIME_INCREMENT_MINUTES !== 0) {
      errors.preferredTime = RESERVATION_FIELD_MESSAGES.preferredTime;
    }
  }

  if (!eventType || Object.keys(errors).length > 0) {
    return { ok: false, errors } as const;
  }
  return {
    ok: true,
    guest: { guestName, guestEmail, eventType, requestNotes: readText(formData, "requestNotes") },
    requestedDate,
    selectedTime,
  } as const;
}
