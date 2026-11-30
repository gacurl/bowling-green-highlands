"use client";

import { useState } from "react";
import type { ArrivalDateOption } from "../../lib/public-arrivals";

const selectClass =
  "min-h-11 w-full rounded-2xl border border-[#CFC3AE] bg-white px-4 py-3 text-[#2B2922] focus:border-[#2F4A35]";

export function ArrivalSelection({
  dates,
}: {
  dates: (ArrivalDateOption & { label: string })[];
}) {
  const [selectedDate, setSelectedDate] = useState("");
  const selected = dates.find(({ date }) => date === selectedDate);

  if (!dates.length) {
    return (
      <p id="no-available-dates-note" className="rounded-2xl bg-stone-50 p-4 text-sm">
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
          onChange={(event) => setSelectedDate(event.target.value)}
          className={selectClass}
        >
          <option value="">Select a date</option>
          {dates.map(({ date, label }) => <option key={date} value={date}>{label}</option>)}
        </select>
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
      {selected && selected.arrivals.length > 1 ? (
        <div className="space-y-2">
          <label htmlFor="arrival" className="block text-sm font-medium">Arrival time (Eastern Time)</label>
          <select key={selected.date} id="arrival" name="arrival" required defaultValue="" className={selectClass}>
            <option value="">Select an arrival time</option>
            {selected.arrivals.map(({ label, value }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
      ) : null}
    </fieldset>
  );
}
