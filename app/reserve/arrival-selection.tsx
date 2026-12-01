"use client";

import { RESERVATION_FIELD_MESSAGES } from "../lib/operational-error-messages";
import type { ArrivalDateOption } from "../../lib/public-arrivals";

const selectClass =
  "min-h-11 w-full rounded-2xl border border-[#CFC3AE] bg-white px-4 py-3 text-[#2B2922] focus:border-[#2F4A35]";

export function ArrivalSelection({
  dates, selectedDate, onDateChange, selectionVersion, dateInvalid, arrivalInvalid,
}: {
  dates: (ArrivalDateOption & { label: string })[];
  selectedDate: string;
  onDateChange: (date: string) => void;
  selectionVersion: number;
  dateInvalid: boolean;
  arrivalInvalid: boolean;
}) {
  const selected = dates.find(({ date }) => date === selectedDate);

  const hasArrivalControl = (selected?.arrivals.length ?? 0) > 1;
  const dateDescriptions = [
    dateInvalid ? "requestedDate-error" : null,
    arrivalInvalid && !hasArrivalControl ? "arrival-error" : null,
  ].filter(Boolean).join(" ");

  if (!dates.length) {
    return (
      <p id="no-available-dates-note" tabIndex={-1} className="rounded-2xl bg-stone-50 p-4 text-sm">
        No dates are currently available to request. Please contact us.
      </p>
    );
  }

  return (
    <fieldset className="space-y-4">
      <legend className="text-lg font-semibold">Choose a date and arrival time</legend>
      <div className="space-y-2">
        <label htmlFor="requestedDate" className="block text-sm font-medium">Date</label>
        <select
          id="requestedDate"
          name="requestedDate"
          required
          value={selectedDate}
          onChange={(event) => onDateChange(event.target.value)}
          aria-invalid={dateInvalid || undefined}
          aria-describedby={dateDescriptions || undefined}
          className={selectClass}
        >
          <option value="">Select a date</option>
          {dates.map(({ date, label }) => <option key={date} value={date}>{label}</option>)}
        </select>
        {dateInvalid ? <p id="requestedDate-error" className="text-sm text-red-700">{RESERVATION_FIELD_MESSAGES.requestedDate}</p> : null}
        {arrivalInvalid && !hasArrivalControl ? (
          <p id="arrival-error" className="text-sm text-red-700">{RESERVATION_FIELD_MESSAGES.arrival}</p>
        ) : null}
      </div>
      <div aria-live="polite" className="text-sm">
        {selected?.arrivals.length === 1 ? (
          <>
            <p>Arrival time {selected.arrivals[0].label} Eastern Time</p>
            <input type="hidden" name="arrival" value={selected.arrivals[0].value} />
          </>
        ) : selected ? (
          <p>{selected.arrivals.length} arrival times available in Eastern Time.</p>
        ) : null}
      </div>
      {selected && hasArrivalControl ? (
        <div className="space-y-2">
          <label htmlFor="arrival" className="block text-sm font-medium">Arrival time (Eastern Time)</label>
          <select
            key={`${selected.date}-${selectionVersion}`}
            id="arrival"
            name="arrival"
            required
            defaultValue=""
            aria-invalid={arrivalInvalid || undefined}
            aria-describedby={arrivalInvalid ? "arrival-error" : undefined}
            className={selectClass}
          >
            <option value="">Select an arrival time</option>
            {selected.arrivals.map(({ label, value }) => <option key={value} value={value}>{label}</option>)}
          </select>
          {arrivalInvalid ? <p id="arrival-error" className="text-sm text-red-700">{RESERVATION_FIELD_MESSAGES.arrival}</p> : null}
        </div>
      ) : null}
    </fieldset>
  );
}
