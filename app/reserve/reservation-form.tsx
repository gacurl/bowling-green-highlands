"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { EVENT_TYPE_OPTIONS } from "../lib/event-type";
import {
  getReserveErrorMessage,
  RESERVATION_FIELD_MESSAGES,
  type ReserveErrorCode,
} from "../lib/operational-error-messages";
import { ArrivalSelection } from "./arrival-selection";
import type { ArrivalDateOption } from "../../lib/public-arrivals";

type Field = keyof typeof RESERVATION_FIELD_MESSAGES;

const FIELD_LABELS: Record<Field, string> = {
  requestedDate: "Date",
  arrival: "Arrival time",
  preferredTime: "Preferred start time",
  guestName: "Name",
  guestEmail: "Email",
  phone: "Phone",
  eventType: "Event type",
};

const RESPONSE_STATUS = {
  validation: 400, arrival: 409, configuration: 503,
  persistence: 500, delivery: 502,
} satisfies Record<ReserveErrorCode, number>;

function isField(field: string): field is Field {
  return Object.hasOwn(RESERVATION_FIELD_MESSAGES, field);
}

function getFields(names: string[], offeredArrivals: boolean): Field[] {
  return [...new Set(names)].filter(isField).filter((field) =>
    field !== (offeredArrivals ? "preferredTime" : "arrival"));
}

function ReservationFieldError({ field, invalid }: { field: Field; invalid: boolean }) {
  if (!invalid) return null;
  return <p id={`${field}-error`} className="text-sm text-red-700">{RESERVATION_FIELD_MESSAGES[field]}</p>;
}

function RefreshAvailability({ onComplete }: { onComplete: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const requested = useRef(false);

  useEffect(() => {
    if (!pending && requested.current) {
      requested.current = false;
      onComplete();
    }
  }, [pending, onComplete]);

  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => {
        requested.current = true;
        startTransition(() => router.refresh());
      }}
      className="mt-2 min-h-11 font-semibold underline"
    >
      {pending ? "Refreshing availability…" : "Refresh available dates and times"}
    </button>
  );
}

export function ReservationForm({
  offeredDates,
  legacyDates,
  preferredStepSeconds,
  initialError,
  initialFields,
}: {
  offeredDates: (ArrivalDateOption & { label: string })[] | null;
  legacyDates: { date: string; label: string; window: string }[];
  preferredStepSeconds: number;
  initialError?: string;
  initialFields?: string;
}) {
  const offeredArrivals = offeredDates !== null;
  const availableDates = offeredDates ?? legacyDates;
  const hasSelectableDates = availableDates.length > 0;
  const [fields, setFields] = useState<Field[]>(() =>
    initialError === "validation" && typeof initialFields === "string"
      ? getFields(initialFields.split(","), offeredArrivals)
      : []);
  const [error, setError] = useState(fields.length ? undefined : initialError);
  const [selectedDate, setSelectedDate] = useState("");
  const [selectionVersion, setSelectionVersion] = useState(0);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [noticeVersion, setNoticeVersion] = useState(initialError ? 1 : 0);
  const requestInProgress = useRef(false);
  const summary = useRef<HTMLDivElement>(null);
  const usableDate = availableDates.some(({ date }) => date === selectedDate) ? selectedDate : "";
  const hasArrivalControl = (offeredDates?.find(({ date }) => date === usableDate)?.arrivals.length ?? 0) > 1;
  const terminal = error === "delivery" || error === "uncertain";
  const message = error === "uncertain"
    ? {
        title: "We couldn’t confirm whether your request was saved.",
        body: "Contact the farm before sending another request to avoid a duplicate.",
      }
    : getReserveErrorMessage(error);

  useEffect(() => {
    if (noticeVersion > 0) summary.current?.focus();
  }, [noticeVersion]);

  function fieldProps(field: Field, hint?: string) {
    const invalid = fields.includes(field);
    return {
      "aria-invalid": invalid || undefined,
      "aria-describedby": [hint, invalid ? `${field}-error` : undefined].filter(Boolean).join(" ") || undefined,
    };
  }

  function chooseDate(date: string) {
    setSelectedDate(date);
    setFields((current) => current.filter((field) =>
      field !== "requestedDate" && field !== "arrival" && field !== "preferredTime"));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (requestInProgress.current || terminal || needsRefresh || !hasSelectableDates) return;

    const body = new FormData(event.currentTarget);
    requestInProgress.current = true;
    setSubmitting(true);
    setFields([]);
    setError(undefined);
    let navigating = false;
    let keepLocked = false;

    try {
      const response = await fetch("/reserve/submit", {
        method: "POST",
        headers: { Accept: "application/json" },
        body,
      });
      const result = await response.json();
      if (response.status === 201 && result?.outcome === "success" && result.location === "/confirmation") {
        // Load confirmation with the new cookie and remove the submitted form from history.
        window.location.replace("/confirmation");
        navigating = true;
        return;
      }

      const outcome: unknown = result?.outcome;
      if (typeof outcome !== "string" || !Object.hasOwn(RESPONSE_STATUS, outcome) ||
        response.status !== RESPONSE_STATUS[outcome as ReserveErrorCode]) {
        throw new Error("Unconfirmed submission");
      }

      const invalidFields = outcome === "validation" &&
        result.fieldErrors && typeof result.fieldErrors === "object"
        ? getFields(Object.keys(result.fieldErrors), offeredArrivals)
        : [];
      setFields(invalidFields);
      setError(invalidFields.length ? undefined : outcome);
      keepLocked = outcome === "delivery" || outcome === "arrival";
      if (outcome === "arrival") {
        setSelectionVersion((current) => current + 1);
        setNeedsRefresh(true);
      }
    } catch {
      keepLocked = true;
      setError("uncertain");
    } finally {
      if (!navigating) {
        setNoticeVersion((current) => current + 1);
        setSubmitting(false);
        requestInProgress.current = keepLocked;
      }
    }
  }

  return (
    <form
      method="post"
      action="/reserve/submit"
      noValidate
      onSubmit={submit}
      onChange={(event) => {
        const target = event.nativeEvent.target;
        if ((target instanceof HTMLInputElement || target instanceof HTMLSelectElement) && isField(target.name)) {
          setFields((current) => current.filter((field) => field !== target.name));
        }
      }}
      aria-busy={submitting}
      className="space-y-5 rounded-3xl border border-[#D8CDBA] bg-[#FDF8EF] p-4 shadow-sm sm:p-6"
    >
      {fields.length > 0 || message ? (
        <div ref={summary} tabIndex={-1} role="alert"
          className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {fields.length ? (
            <>
              <p className="font-semibold">Check the highlighted fields.</p>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {fields.map((field) => {
                  const scheduleField = field === "requestedDate" || field === "arrival" || field === "preferredTime";
                  const target = scheduleField && !hasSelectableDates
                    ? "no-available-dates-note"
                    : field === "arrival" && !hasArrivalControl ? "requestedDate" : field;
                  return (
                    <li key={field}>
                      <a href={`#${target}`} className="underline"
                        onClick={(event) => {
                          const input = document.getElementById(target);
                          if (input) {
                            event.preventDefault();
                            input.focus();
                          }
                        }}>
                        {FIELD_LABELS[field]} — {RESERVATION_FIELD_MESSAGES[field]}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : message ? (
            <>
              <p className="font-semibold">{message.title}</p>
              <p>{message.body}</p>
            </>
          ) : null}
          {needsRefresh ? (
            <RefreshAvailability onComplete={() => {
              requestInProgress.current = false;
              setNeedsRefresh(false);
              setNoticeVersion((current) => current + 1);
            }} />
          ) : null}
        </div>
      ) : null}
      <fieldset disabled={submitting || terminal} className="space-y-5">
        {offeredDates ? (
          <ArrivalSelection
            dates={offeredDates}
            selectedDate={usableDate}
            onDateChange={chooseDate}
            selectionVersion={selectionVersion}
            dateInvalid={fields.includes("requestedDate")}
            arrivalInvalid={fields.includes("arrival")}
          />
        ) : (
          <>
            <fieldset className="space-y-4">
              <legend className="text-lg font-semibold text-[#2B2922]">
                Choose an available date
              </legend>
              <div className="space-y-1">
                <p className="text-sm text-[#5F604E]">
                  Each date shows the time window set by Bowling Green Highlands.
                </p>
              </div>
              <div className="space-y-3">
                {hasSelectableDates ? (
                  legacyDates.map((dateOption) => (
                    <label
                      key={dateOption.date}
                      className="flex cursor-pointer items-center justify-between gap-4 rounded-2xl border border-green-300 bg-green-50 px-4 py-3 text-sm text-stone-900 transition hover:border-green-600 has-[:checked]:border-[#D6A84F] has-[:checked]:bg-green-100"
                    >
                      <span className="flex items-center gap-3">
                        <input
                          type="radio"
                          id={dateOption.date === legacyDates[0]?.date ? "requestedDate" : undefined}
                          name="requestedDate"
                          checked={usableDate === dateOption.date}
                          onChange={() => chooseDate(dateOption.date)}
                          {...fieldProps("requestedDate")}
                          value={dateOption.date}
                          required
                          className="h-4 w-4 border-green-300 text-[#D6A84F] focus:ring-[#D6A84F]"
                        />
                        <span>
                          <span className="block font-medium">
                            {dateOption.label}
                          </span>
                          <span className="block text-[#5F604E]">
                            {dateOption.window}
                          </span>
                        </span>
                      </span>
                      <span>Available</span>
                    </label>
                  ))
                ) : (
                  <p
                    id="no-available-dates-note"
                    className="rounded-2xl border border-stone-200 bg-stone-50 px-4 py-3 text-sm text-stone-600"
                  >
                    No dates are currently available to request. Please contact
                    us.
                  </p>
                )}
              </div>
              <ReservationFieldError field="requestedDate" invalid={fields.includes("requestedDate")} />
            </fieldset>
            <div className="space-y-2">
              <label
                htmlFor="preferredTime"
                className="block text-sm font-medium text-[#2B2922]"
              >
                Preferred start time
              </label>
              <input
                key={selectionVersion}
                id="preferredTime"
                name="preferredTime"
                type="time"
                step={preferredStepSeconds}
                required
                disabled={!hasSelectableDates}
                {...fieldProps("preferredTime", "preferred-time-note")}
                className="w-full rounded-2xl border border-[#CFC3AE] bg-white px-4 py-3 text-[#2B2922] outline-none transition focus:border-[#2F4A35] disabled:bg-stone-100 disabled:text-stone-500"
              />
              <p id="preferred-time-note" className="text-sm text-[#5F604E]">
                Times are shown in Eastern Time. Choose a time within the selected
                date’s window in 15-minute increments.
              </p>
              <ReservationFieldError field="preferredTime" invalid={fields.includes("preferredTime")} />
            </div>
          </>
        )}
        <div className="space-y-2">
          <label
            htmlFor="guestName"
            className="block text-sm font-medium text-[#2B2922]"
          >
            Name
          </label>
          <input
            id="guestName"
            name="guestName"
                  {...fieldProps("guestName")}
            type="text"
            required
            className="w-full rounded-2xl border border-[#CFC3AE] bg-white px-4 py-3 text-[#2B2922] outline-none transition focus:border-[#2F4A35]"
          />
          <ReservationFieldError field="guestName" invalid={fields.includes("guestName")} />
        </div>
        <div className="space-y-2">
          <label
            htmlFor="guestEmail"
            className="block text-sm font-medium text-[#2B2922]"
          >
            Email
          </label>
          <input
            id="guestEmail"
            name="guestEmail"
                  {...fieldProps("guestEmail")}
            type="email"
            required
            className="w-full rounded-2xl border border-[#CFC3AE] bg-white px-4 py-3 text-[#2B2922] outline-none transition focus:border-[#2F4A35]"
          />
          <ReservationFieldError field="guestEmail" invalid={fields.includes("guestEmail")} />
        </div>
        <div className="space-y-2">
          <label
            htmlFor="phone"
            className="block text-sm font-medium text-[#2B2922]"
          >
            Phone
          </label>
          <input
            id="phone"
            name="phone"
            {...fieldProps("phone")}
            type="tel"
            required
            className="w-full rounded-2xl border border-[#CFC3AE] bg-white px-4 py-3 text-[#2B2922] outline-none transition focus:border-[#2F4A35]"
          />
          <ReservationFieldError field="phone" invalid={fields.includes("phone")} />
        </div>
        <div className="space-y-2">
          <label
            htmlFor="eventType"
            className="block text-sm font-medium text-[#2B2922]"
          >
            Event type
          </label>
          <select
            id="eventType"
            name="eventType"
                  {...fieldProps("eventType")}
            required
            className="w-full rounded-2xl border border-[#CFC3AE] bg-white px-4 py-3 text-[#2B2922] outline-none transition placeholder:text-stone-400 focus:border-[#2F4A35]"
            defaultValue=""
          >
            <option value="" disabled>
              Select an event type
            </option>
            {EVENT_TYPE_OPTIONS.map((eventType) => (
              <option key={eventType.value} value={eventType.value}>
                {eventType.label}
              </option>
            ))}
          </select>
          <ReservationFieldError field="eventType" invalid={fields.includes("eventType")} />
        </div>
        <div className="space-y-2">
          <label
            htmlFor="requestNotes"
            className="block text-sm font-medium text-[#2B2922]"
          >
            Notes
          </label>
          <textarea
            id="requestNotes"
            name="requestNotes"
            rows={4}
            placeholder="Share anything we should know."
            className="w-full rounded-2xl border border-[#CFC3AE] bg-white px-4 py-3 text-[#2B2922] outline-none transition placeholder:text-stone-400 focus:border-[#2F4A35]"
          />
        </div>
        <button
          type="submit"
          disabled={!hasSelectableDates || needsRefresh || submitting || terminal}
          aria-describedby={
            !hasSelectableDates ? "no-available-dates-note" : undefined
          }
          className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-[#2F4A35] px-6 py-3 text-sm font-semibold text-[#FFF8EA] transition-colors hover:bg-[#B86748] disabled:bg-stone-300 disabled:text-stone-600 sm:w-auto"
        >
          {submitting ? "Sending request…" : "Submit reservation request"}
        </button>
      </fieldset>
    </form>
  );
}
