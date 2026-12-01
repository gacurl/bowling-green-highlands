"use client";

import { useRef, useState, type ReactNode } from "react";
import {
  generateArrivalMinutes,
  normalizeOfferedArrivalSchedule,
  type OfferedArrivalSchedule,
} from "../../lib/offered-arrivals";
import type {
  OperatorAvailability,
  OperatorDayAvailability,
} from "../../lib/operator-availability";

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

type MonthCalendarProps = {
  explicitMode?: boolean;
  initialAvailability: OperatorAvailability;
  todayIso: string;
};

export type CalendarCell = {
  dayNumber: number | null;
  isoDate: string | null;
};

export type SelectedDatesAction =
  | { type: "add"; dates: string[] }
  | { type: "clear" }
  | { type: "toggle"; date: string };

type OfferedArrivalUpdate = Omit<OfferedArrivalSchedule, "date"> & {
  confirmLegacyConversion?: true;
  mode: "available";
};

export type AvailabilityUpdate =
  | { mode: "unavailable" }
  | OfferedArrivalUpdate
  | {
      durationMinutes: number;
      mode: "available";
      startMinute: number;
    };

type AvailabilityDateSaver = (
  date: string,
  update: AvailabilityUpdate,
) => Promise<boolean>;

export type AvailabilitySaveResult = {
  confirmedDates: string[];
  unresolvedDates: string[];
};

type AvailabilitySaveError = {
  confirmedCount: number;
  totalCount: number;
  unresolvedCount: number;
};

export type SelectionWindowState =
  | { kind: "none" }
  | { kind: "mixed" }
  | {
      durationMinutes: number;
      kind: "common";
      startMinute: number;
    };

const DEFAULT_DAY_AVAILABILITY: OperatorDayAvailability = {
  mode: "unavailable",
};
const DEFAULT_AVAILABILITY_START_MINUTE = 9 * 60;
const DEFAULT_AVAILABILITY_DURATION_MINUTES = 2 * 60;
const MIN_AVAILABILITY_DURATION_MINUTES = 20;
const MAX_AVAILABILITY_DURATION_MINUTES = 8 * 60;

export const AVAILABILITY_DURATION_OPTIONS = Array.from(
  {
    length:
      MAX_AVAILABILITY_DURATION_MINUTES / MIN_AVAILABILITY_DURATION_MINUTES,
  },
  (_, index) => (index + 1) * MIN_AVAILABILITY_DURATION_MINUTES,
);

function isAvailabilityWindow(startMinute: number, durationMinutes: number) {
  return (
    Number.isInteger(startMinute) &&
    startMinute >= 0 &&
    startMinute < 24 * 60 &&
    Number.isInteger(durationMinutes) &&
    durationMinutes >= MIN_AVAILABILITY_DURATION_MINUTES &&
    durationMinutes <= MAX_AVAILABILITY_DURATION_MINUTES &&
    durationMinutes % MIN_AVAILABILITY_DURATION_MINUTES === 0 &&
    startMinute + durationMinutes <= 24 * 60
  );
}

function getAvailabilityEndMinute(
  startMinute: number,
  durationMinutes: number,
) {
  return isAvailabilityWindow(startMinute, durationMinutes)
    ? startMinute + durationMinutes
    : null;
}

function getDateAvailabilityWindow(
  availability: OperatorAvailability,
  date: string,
) {
  const dayAvailability = availability[date];

  if (dayAvailability?.mode !== "available") {
    return null;
  }

  const startMinute =
    dayAvailability.startMinute ?? DEFAULT_AVAILABILITY_START_MINUTE;
  const durationMinutes =
    dayAvailability.durationMinutes ?? DEFAULT_AVAILABILITY_DURATION_MINUTES;
  const endMinute = getAvailabilityEndMinute(startMinute, durationMinutes);

  return endMinute === null
    ? null
    : { durationMinutes, endMinute, startMinute };
}

function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function addMonths(date: Date, months: number) {
  return new Date(date.getFullYear(), date.getMonth() + months, 1);
}

function formatMonthLabel(date: Date) {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
  }).format(date);
}

function toIsoDate(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

function formatSelectedDate(isoDate: string) {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(`${isoDate}T00:00:00`));
}

export function parseStartTimeValue(value: string) {
  const match = /^(\d{2}):(\d{2})$/.exec(value);

  if (!match) {
    return null;
  }

  const hour = Number(match[1]);
  const minute = Number(match[2]);

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }

  return hour * 60 + minute;
}

export function formatStartTimeValue(totalMinutes: number) {
  const hour = Math.floor(totalMinutes / 60);
  const minute = totalMinutes % 60;

  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function formatClockTime(totalMinutes: number) {
  const normalizedMinutes = totalMinutes % (24 * 60);
  const hour = Math.floor(normalizedMinutes / 60);
  const minute = normalizedMinutes % 60;
  const displayHour = hour % 12 || 12;
  const period = hour < 12 ? "AM" : "PM";

  return `${displayHour}:${String(minute).padStart(2, "0")} ${period}`;
}

export function formatDurationOption(durationMinutes: number) {
  if (durationMinutes < 60) {
    return `${durationMinutes} minutes`;
  }

  const hours = Math.floor(durationMinutes / 60);
  const minutes = durationMinutes % 60;
  const hourLabel = `${hours} ${hours === 1 ? "hour" : "hours"}`;

  return minutes > 0 ? `${hourLabel} ${minutes} minutes` : hourLabel;
}

export function getSelectionWindowState(
  availability: OperatorAvailability,
  dates: string[],
): SelectionWindowState {
  if (dates.length === 0) {
    return { kind: "none" };
  }

  const windows = dates.map((date) =>
    getDateAvailabilityWindow(availability, date),
  );

  if (windows.every((window) => window === null)) {
    return { kind: "none" };
  }

  const firstWindow = windows[0];

  if (
    !firstWindow ||
    !windows.every(
      (window) =>
        window !== null &&
        window.startMinute === firstWindow.startMinute &&
        window.durationMinutes === firstWindow.durationMinutes,
    )
  ) {
    return { kind: "mixed" };
  }

  return {
    durationMinutes: firstWindow.durationMinutes,
    kind: "common",
    startMinute: firstWindow.startMinute,
  };
}

function buildCalendarCells(monthDate: Date): CalendarCell[] {
  const firstDayOfMonth = startOfMonth(monthDate);
  const firstWeekday = firstDayOfMonth.getDay();
  const daysInMonth = new Date(
    monthDate.getFullYear(),
    monthDate.getMonth() + 1,
    0,
  ).getDate();
  const cells: CalendarCell[] = [];

  for (let index = 0; index < firstWeekday; index += 1) {
    cells.push({ dayNumber: null, isoDate: null });
  }

  for (let dayNumber = 1; dayNumber <= daysInMonth; dayNumber += 1) {
    const date = new Date(
      monthDate.getFullYear(),
      monthDate.getMonth(),
      dayNumber,
    );

    cells.push({
      dayNumber,
      isoDate: toIsoDate(date),
    });
  }

  while (cells.length % 7 !== 0) {
    cells.push({ dayNumber: null, isoDate: null });
  }

  return cells;
}

export function buildCalendarWeeks(monthDate: Date): CalendarCell[][] {
  const cells = buildCalendarCells(monthDate);
  const weeks: CalendarCell[][] = [];

  for (let index = 0; index < cells.length; index += 7) {
    weeks.push(cells.slice(index, index + 7));
  }

  return weeks;
}

export function getSelectableDates(cells: CalendarCell[]) {
  return cells.flatMap((cell) => (cell.isoDate ? [cell.isoDate] : []));
}

export function updateSelectedDates(
  current: string[],
  action: SelectedDatesAction,
) {
  if (action.type === "clear") {
    return [];
  }

  if (action.type === "toggle") {
    if (current.includes(action.date)) {
      return current.filter((selectedDate) => selectedDate !== action.date);
    }

    return [...current, action.date].sort((firstDate, secondDate) =>
      firstDate.localeCompare(secondDate),
    );
  }

  return [...new Set([...current, ...action.dates])].sort(
    (firstDate, secondDate) => firstDate.localeCompare(secondDate),
  );
}

export function formatSelectedDateCount(count: number) {
  return `${count} ${count === 1 ? "date" : "dates"} selected`;
}

export async function saveSelectedDateAvailability(
  dates: string[],
  update: AvailabilityUpdate,
  saveDate: AvailabilityDateSaver,
): Promise<AvailabilitySaveResult> {
  const confirmedDates: string[] = [];

  for (const date of dates) {
    try {
      if (!(await saveDate(date, update))) {
        break;
      }
    } catch {
      break;
    }

    confirmedDates.push(date);
  }

  return {
    confirmedDates,
    unresolvedDates: dates.slice(confirmedDates.length),
  };
}

const scheduleInputClass =
  "min-h-11 w-full rounded-2xl border border-[#CFC3AE] bg-white px-4 py-2 text-[#2B2922]";

const hours = Array.from({ length: 12 }, (_, index) => index + 1);
const quarterHourMinutes = [0, 15, 30, 45];

export function toScheduleMinute(
  hour: number,
  minute: number,
  period: "AM" | "PM",
  boundary: "Start Time" | "End Time",
) {
  const minuteOfDay = (hour % 12 + (period === "PM" ? 12 : 0)) * 60 + minute;
  return minuteOfDay === 0 && boundary === "End Time" ? 1440 : minuteOfDay;
}

function ScheduleTimeSelect({
  boundary,
  savedMinute,
  value,
  onChange,
}: {
  boundary: "Start Time" | "End Time";
  savedMinute: number;
  value: number;
  onChange: (minute: number) => void;
}) {
  const hourOfDay = Math.floor(value / 60) % 24;
  const hour = hourOfDay % 12 || 12;
  const minute = value % 60;
  const period = hourOfDay < 12 ? "AM" : "PM";
  const savedMinuteOfHour = savedMinute % 60;
  const minutes = quarterHourMinutes.includes(savedMinuteOfHour)
    ? quarterHourMinutes
    : [...quarterHourMinutes, savedMinuteOfHour].sort((first, second) => first - second);
  const selectClass =
    "min-h-11 rounded-xl border border-[#CFC3AE] bg-white px-2 text-[#2B2922]";

  return (
    <fieldset className="min-w-0 space-y-1 text-sm font-medium">
      <legend>{boundary}</legend>
      <div className="flex flex-wrap gap-2">
        <select
          aria-label={`${boundary} hour`}
          aria-describedby="arrival-preview"
          value={hour}
          onChange={(event) => onChange(toScheduleMinute(Number(event.target.value), minute, period, boundary))}
          className={selectClass}
        >
          {hours.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
        <select
          aria-label={`${boundary} minute`}
          aria-describedby="arrival-preview"
          value={minute}
          onChange={(event) => onChange(toScheduleMinute(hour, Number(event.target.value), period, boundary))}
          className={selectClass}
        >
          {minutes.map((option) => (
            <option key={option} value={option}>{String(option).padStart(2, "0")}</option>
          ))}
        </select>
        <select
          aria-label={`${boundary} period`}
          aria-describedby="arrival-preview"
          value={period}
          onChange={(event) => onChange(toScheduleMinute(hour, minute, event.target.value === "PM" ? "PM" : "AM", boundary))}
          className={selectClass}
        >
          <option value="AM">AM</option>
          <option value="PM">PM</option>
        </select>
      </div>
      {value === 1440 ? <p className="text-xs">Midnight at end of day</p> : null}
    </fieldset>
  );
}

export function ArrivalScheduleEditor({
  date,
  availability,
  convertingLegacy = false,
  isSaving,
  onSave,
  seasonal,
}: {
  date: string;
  convertingLegacy?: boolean;
  availability?: OperatorDayAvailability;
  isSaving: boolean;
  onSave: (update: OfferedArrivalUpdate) => void;
  seasonal?: {
    fields: ReactNode;
    feedback: ReactNode;
    actionLabel: string;
    ready: boolean;
    onDraftChange: () => void;
  };
}) {
  const savedArrivals = availability?.arrivalMinutes;
  const savedStart = availability?.startMinute ?? 540;
  const savedEnd = savedStart + (availability?.durationMinutes ?? 120);
  const savedDuration = availability?.sessionDurationMinutes ?? (convertingLegacy ? null : 30);
  const [startMinute, setStartMinute] = useState(savedStart);
  const [endMinute, setEndMinute] = useState(savedEnd);
  const [duration, setDuration] = useState(
    savedDuration === null ? "" : savedDuration === 20 || savedDuration === 30 ? String(savedDuration) : "custom",
  );
  const [customDuration, setCustomDuration] = useState(savedDuration === null ? "" : String(savedDuration));
  const [interval, setInterval] = useState("");
  const [manual, setManual] = useState<string | null>(
    savedArrivals?.map(formatStartTimeValue).join(", ") ?? null,
  );

  let schedule: OfferedArrivalSchedule | undefined;
  let error: string | undefined;
  try {
    if (!duration) throw new Error("Choose a Session Duration to preview the arrivals.");
    const window = {
      date, startMinute, endMinute,
      sessionDurationMinutes: Number(duration === "custom" ? customDuration : duration),
    };
    const arrivalMinutes = manual === null
      ? generateArrivalMinutes(window, interval === "" ? undefined : Number(interval))
      : manual.trim().split(/[,\n]/).map((value) => {
        const minute = parseStartTimeValue(value.trim());
        if (minute === null) {
          throw new Error("Enter arrival times as HH:MM, separated by commas or new lines.");
        }
        return minute;
      });
    schedule = normalizeOfferedArrivalSchedule({ ...window, arrivalMinutes });
  } catch (validationError) {
    error = validationError instanceof Error ? validationError.message : "Check the arrival schedule.";
  }

  return (
    <form
      className="mt-5 space-y-4"
      onChange={seasonal?.onDraftChange}
      onSubmit={(event) => {
        event.preventDefault();
        if (schedule && !isSaving && (seasonal?.ready ?? true)) {
          const { arrivalMinutes, endMinute, sessionDurationMinutes, startMinute } = schedule;
          onSave({
            arrivalMinutes, endMinute, sessionDurationMinutes, startMinute, mode: "available",
            ...(convertingLegacy ? { confirmLegacyConversion: true } : {}),
          });
        }
      }}
    >
      <fieldset disabled={isSaving} className="space-y-4">
        {seasonal?.fields}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <ScheduleTimeSelect
            boundary="Start Time"
            savedMinute={savedStart}
            value={startMinute}
            onChange={setStartMinute}
          />
          <ScheduleTimeSelect
            boundary="End Time"
            savedMinute={savedEnd}
            value={endMinute}
            onChange={setEndMinute}
          />
          <label className="space-y-1 text-sm font-medium">
            <span className="block">Session Duration</span>
            <select value={duration} onChange={(event) => setDuration(event.target.value)}
              className={scheduleInputClass} aria-describedby="arrival-preview">
              {convertingLegacy ? <option value="" disabled>Choose a duration</option> : null}
              <option value="20">20 minutes</option>
              <option value="30">30 minutes</option>
              <option value="custom">Custom</option>
            </select>
          </label>
        </div>
        {duration === "custom" ? (
          <label className="block space-y-1 text-sm font-medium">
            <span className="block">Custom Session Duration (minutes)</span>
            <input type="number" min={20} max={480} step={1} value={customDuration}
              onChange={(event) => setCustomDuration(event.target.value)} className={scheduleInputClass}
              aria-describedby="arrival-preview" />
          </label>
        ) : null}
        <details className="space-y-3 text-sm">
          <summary className="cursor-pointer font-medium">Arrival options</summary>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={manual !== null} onChange={(event) => {
              setManual(event.target.checked
                ? schedule?.arrivalMinutes.map(formatStartTimeValue).join(", ") ?? ""
                : null);
            }} />
            Edit arrival times manually
          </label>
          {manual === null ? (
            <label className="block space-y-1">
              <span className="block">Arrival Interval (minutes)</span>
              <input type="number" min={20} step={1} value={interval} onChange={(event) => setInterval(event.target.value)}
                placeholder="Same as Session Duration" className={scheduleInputClass}
                aria-describedby="arrival-preview" />
            </label>
          ) : (
            <label className="block space-y-1">
              <span className="block">Arrival times (HH:MM, comma separated)</span>
              <textarea rows={2} value={manual} onChange={(event) => setManual(event.target.value)}
                className={scheduleInputClass} aria-describedby="arrival-preview" />
            </label>
          )}
        </details>
      </fieldset>
      <p id="arrival-preview" aria-live="polite" className={error ? "text-sm text-red-700" : "text-sm"}>
        {schedule ? (
          <>Offered arrivals (Eastern Time) {schedule.arrivalMinutes.map(formatClockTime).join(", ")}</>
        ) : error}
      </p>
      {seasonal?.feedback}
      <button type="submit" disabled={isSaving || !schedule || seasonal?.ready === false}
        className="min-h-11 rounded-full bg-[#2F4A35] px-4 py-2 text-sm font-medium text-[#FFF8EA] disabled:opacity-60">
        {seasonal?.actionLabel ?? (convertingLegacy ? "Save arrivals and replace public hours" : "Save arrival schedule")}
      </button>
    </form>
  );
}

type SeasonalPreview = {
  newCount: number;
  configuredCount: number;
  blockedCount: number;
  fingerprint: string;
};

const FULL_WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
// The template uses an ordinary date. The server checks every eligible season date.
const SCHEDULE_TEMPLATE_DATE = "2000-01-03";

export function SeasonalScheduleEditor({
  isSaving,
  onBusyChange,
  onSaved,
}: {
  isSaving: boolean;
  onBusyChange: (busy: boolean) => void;
  onSaved: (dates: string[], schedule: OfferedArrivalUpdate) => void;
}) {
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [weekdays, setWeekdays] = useState([0, 6]);
  const [preview, setPreview] = useState<SeasonalPreview | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [calendarNeedsRefresh, setCalendarNeedsRefresh] = useState(false);
  const requestInProgress = useRef(false);
  const savingPreview = preview && preview.newCount > 0 ? preview : null;

  async function submitSeason(update: OfferedArrivalUpdate) {
    if (requestInProgress.current || !startDate || !endDate || weekdays.length === 0) return;

    requestInProgress.current = true;
    onBusyChange(true);
    setError("");
    setMessage("");

    const { startMinute, endMinute, sessionDurationMinutes, arrivalMinutes } = update;
    const schedule = { startMinute, endMinute, sessionDurationMinutes, arrivalMinutes };

    try {
      const response = await fetch("/admin/availability/seasonal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: savingPreview ? "save" : "preview",
          startDate, endDate, weekdays, schedule,
          fingerprint: savingPreview?.fingerprint,
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        setPreview(null);
        if (savingPreview && response.status >= 500) setCalendarNeedsRefresh(true);
        setError(typeof result.error === "string" ? result.error : "Preview the season again before saving.");
        return;
      }

      if (savingPreview) {
        const dates: unknown = result.createdDates;
        if (!Array.isArray(dates) || dates.length !== savingPreview.newCount ||
          !dates.every((date) => typeof date === "string")) {
          throw new Error("Unconfirmed seasonal save");
        }
        setPreview(null);
        onSaved(dates, update);
        setMessage(dates.length === 1 ? "Schedule saved for 1 date." : `Schedules saved for ${dates.length} dates.`);
        return;
      }
      if (typeof result.fingerprint !== "string" ||
        !["newCount", "configuredCount", "blockedCount"].every((key) =>
          Number.isInteger(result[key]) && result[key] >= 0)) {
        throw new Error("Invalid seasonal preview");
      }
      setPreview(result as SeasonalPreview);
    } catch {
      setPreview(null);
      if (savingPreview) setCalendarNeedsRefresh(true);
      setError(savingPreview
        ? "The save could not be confirmed. Preview the season again before retrying."
        : "The season could not be previewed. Try again.");
    } finally {
      requestInProgress.current = false;
      onBusyChange(false);
    }
  }

  return (
    <section className="mt-4 rounded-2xl border border-[#D8CDBA] bg-white p-4" aria-labelledby="seasonal-heading">
      <h3 id="seasonal-heading" className="text-lg font-semibold">Seasonal availability</h3>
      <p className="text-sm text-[#5F604E]">Apply one schedule to new dates. Configured and blocked dates stay as they are.</p>
      <ArrivalScheduleEditor
        date={SCHEDULE_TEMPLATE_DATE}
        isSaving={isSaving}
        onSave={submitSeason}
        seasonal={{
          actionLabel: savingPreview
            ? isSaving ? "Saving season…" : "Save season"
            : isSaving ? "Previewing season…" : "Preview season",
          ready: Boolean(startDate && endDate && weekdays.length),
          onDraftChange: () => {
            setPreview(null);
            setError("");
            setMessage("");
          },
          fields: (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block space-y-1 text-sm font-medium">
                  <span className="block">Season Start Date</span>
                  <input type="date" required value={startDate} onChange={(event) => setStartDate(event.target.value)}
                    className={scheduleInputClass} />
                </label>
                <label className="block space-y-1 text-sm font-medium">
                  <span className="block">Season End Date</span>
                  <input type="date" required min={startDate || undefined} value={endDate}
                    onChange={(event) => setEndDate(event.target.value)} className={scheduleInputClass} />
                </label>
              </div>
              <fieldset>
                <legend className="text-sm font-medium">Days of the week</legend>
                <div className="flex flex-wrap gap-x-3">
                  {WEEKDAY_LABELS.map((day, index) => (
                    <label key={day} className="flex min-h-11 items-center gap-1.5 text-sm">
                      <input type="checkbox" checked={weekdays.includes(index)}
                        aria-label={FULL_WEEKDAYS[index]}
                        onChange={(event) => setWeekdays((current) => event.target.checked
                          ? [...current, index]
                          : current.filter((weekday) => weekday !== index))} />
                      {day}
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          ),
          feedback: (
            <>
              <div aria-live="polite" aria-atomic="true" className="text-sm">
                {preview ? (
                  <>
                    <dl className="grid gap-2 sm:grid-cols-3">
                      <div><dt>New dates receiving schedules</dt><dd>{preview.newCount}</dd></div>
                      <div><dt>Configured dates kept</dt><dd>{preview.configuredCount}</dd></div>
                      <div><dt>Blocked dates kept</dt><dd>{preview.blockedCount}</dd></div>
                    </dl>
                    {preview.newCount === 0 ? <p className="mt-2">No new dates to schedule.</p> : null}
                  </>
                ) : message}
              </div>
              {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
              {calendarNeedsRefresh ? (
                <button type="button" disabled={isSaving} onClick={() => window.location.reload()}
                  className="min-h-11 text-sm underline">Refresh calendar to see any saved dates</button>
              ) : null}
            </>
          ),
        }}
      />
    </section>
  );
}

export function MonthCalendar({
  explicitMode = false,
  initialAvailability,
  todayIso,
}: MonthCalendarProps) {
  const [displayMonth, setDisplayMonth] = useState(() =>
    startOfMonth(new Date(`${todayIso}T00:00:00`)),
  );
  const [dayAvailability, setDayAvailability] =
    useState<Record<string, OperatorDayAvailability>>(initialAvailability);
  const [selectedDates, setSelectedDates] = useState<string[]>([]);
  const [showSeasonal, setShowSeasonal] = useState(false);
  const [selectedStartTime, setSelectedStartTime] = useState("");
  const [selectedDurationMinutes, setSelectedDurationMinutes] = useState<
    number | null
  >(null);
  const [selectionWindowKind, setSelectionWindowKind] =
    useState<SelectionWindowState["kind"]>("none");
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<AvailabilitySaveError | null>(
    null,
  );
  const [editPublicHours, setEditPublicHours] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const saveInProgress = useRef(false);
  const calendarWeeks = buildCalendarWeeks(displayMonth);
  const monthDates = calendarWeeks.flatMap(getSelectableDates);
  const selectedCount = selectedDates.length;
  const selectedStartMinute = parseStartTimeValue(selectedStartTime);
  const selectedEndMinute =
    selectedStartMinute !== null && selectedDurationMinutes !== null
      ? getAvailabilityEndMinute(
          selectedStartMinute,
          selectedDurationMinutes,
        )
      : null;
  const hasValidWindow = selectedEndMinute !== null;
  const selectedDateLabel =
    selectedCount === 1 ? formatSelectedDate(selectedDates[0]) : null;
  const selectedDayAvailability = selectedDateLabel
    ? dayAvailability[selectedDates[0]] ?? DEFAULT_DAY_AVAILABILITY
    : null;
  const selectedDayWindow = selectedDateLabel
    ? getDateAvailabilityWindow(
        dayAvailability,
        selectedDates[0],
      )
    : null;
  const convertingLegacy = explicitMode && selectedDayAvailability?.mode === "available" &&
    selectedDayAvailability.arrivalMinutes === undefined;
  const canEditArrivalSchedule = selectedCount === 1 &&
    (explicitMode || selectedDayAvailability?.mode !== "available" ||
      selectedDayAvailability.arrivalMinutes !== undefined);
  const editArrivalSchedule = canEditArrivalSchedule && (explicitMode || !editPublicHours);
  const hasExplicitSelection = selectedDates.some(
    (date) => dayAvailability[date]?.arrivalMinutes !== undefined,
  );
  const selectedDayStateLabel =
    selectedDayAvailability?.mode === "available"
      ? selectedDayAvailability.arrivalMinutes
        ? "Arrival schedule saved"
        : convertingLegacy
        ? "Needs an arrival schedule"
        : selectedDayWindow
        ? `Available, ${formatClockTime(selectedDayWindow.startMinute)}–${formatClockTime(selectedDayWindow.endMinute)}`
        : "Available"
      : "Blocked";

  function setWindowDraftForDates(dates: string[]) {
    const windowState = getSelectionWindowState(dayAvailability, dates);

    setSelectionWindowKind(windowState.kind);

    if (windowState.kind === "common") {
      setSelectedStartTime(formatStartTimeValue(windowState.startMinute));
      setSelectedDurationMinutes(windowState.durationMinutes);
      return;
    }

    setSelectedStartTime("");
    setSelectedDurationMinutes(null);
  }

  async function updateSelectedDayAvailability(
    mode: AvailabilityUpdate["mode"],
    offeredUpdate?: OfferedArrivalUpdate,
  ) {
    if (selectedCount === 0 || saveInProgress.current) {
      return;
    }

    let update: AvailabilityUpdate;

    if (offeredUpdate) {
      update = offeredUpdate;
    } else if (mode === "available") {
      if (explicitMode) return;
      if (
        selectedStartMinute === null ||
        selectedDurationMinutes === null ||
        !isAvailabilityWindow(
          selectedStartMinute,
          selectedDurationMinutes,
        )
      ) {
        return;
      }

      update = {
        durationMinutes: selectedDurationMinutes,
        mode,
        startMinute: selectedStartMinute,
      };
    } else {
      update = { mode };
    }

    const datesToUpdate = [...selectedDates];

    saveInProgress.current = true;
    setIsSaving(true);
    setSaveError(null);
    setScheduleError(null);

    try {
      const savedDays: OperatorAvailability = {};
      const result = await saveSelectedDateAvailability(
        datesToUpdate,
        update,
        async (dateToUpdate, updateToSave) => {
          const response = await fetch("/admin/availability", {
            body: JSON.stringify({ date: dateToUpdate, ...updateToSave }),
            headers: {
              "Content-Type": "application/json",
            },
            method: "POST",
          });

          if (!response.ok) {
            if (response.status === 409 || (offeredUpdate && response.status === 400)) {
              const body = await response.json() as { error: string };
              setScheduleError(body.error);
            }
            return false;
          }

          const body = await response.json() as { availability: OperatorAvailability };
          const saved = body.availability[dateToUpdate];
          if (!saved) return false;
          savedDays[dateToUpdate] = saved;
          return true;
        },
      );

      if (result.confirmedDates.length > 0) {
        setDayAvailability((current) => {
          const nextAvailability = { ...current };
          for (const confirmedDate of result.confirmedDates) {
            nextAvailability[confirmedDate] = savedDays[confirmedDate];
          }
          return nextAvailability;
        });
      }

      if (result.unresolvedDates.length > 0) {
        setSelectedDates(result.unresolvedDates);
        setSelectionWindowKind(
          getSelectionWindowState(
            dayAvailability,
            result.unresolvedDates,
          ).kind,
        );
        setSaveError({
          confirmedCount: result.confirmedDates.length,
          totalCount: datesToUpdate.length,
          unresolvedCount: result.unresolvedDates.length,
        });
      } else if (update.mode === "available") {
        setSelectionWindowKind("common");
      } else {
        setEditPublicHours(false);
        setSelectionWindowKind("none");
        setSelectedStartTime("");
        setSelectedDurationMinutes(null);
      }
    } finally {
      saveInProgress.current = false;
      setIsSaving(false);
    }
  }

  function changeSelectedDates(action: SelectedDatesAction) {
    if (saveInProgress.current) {
      return;
    }

    const nextSelectedDates = explicitMode && action.type === "toggle"
      ? selectedDates.includes(action.date) ? [] : [action.date]
      : updateSelectedDates(selectedDates, action);

    setSaveError(null);
    setScheduleError(null);
    setEditPublicHours(false);
    setShowSeasonal(false);
    setSelectedDates(nextSelectedDates);
    setWindowDraftForDates(nextSelectedDates);
  }

  function toggleSelectedDate(date: string | null) {
    if (date) {
      changeSelectedDates({ type: "toggle", date });
    }
  }

  return (
    <section className="rounded-3xl border border-[#D8CDBA] bg-[#FDF8EF] p-4 shadow-sm sm:p-6">
      <div className="flex items-center justify-between gap-2 sm:gap-4">
        <button
          type="button"
          onClick={() => setDisplayMonth((current) => addMonths(current, -1))}
          className="min-h-11 rounded-full border border-[#CFC3AE] bg-white px-3 py-2 text-sm font-medium text-[#4F4B3F] transition hover:border-[#2F4A35] hover:text-[#2B2922] sm:px-4"
          aria-label="Previous month"
        >
          Previous
        </button>
        <h2 className="text-center text-base font-semibold text-[#2B2922] sm:text-xl">
          {formatMonthLabel(displayMonth)}
        </h2>
        <button
          type="button"
          onClick={() => setDisplayMonth((current) => addMonths(current, 1))}
          className="min-h-11 rounded-full border border-[#CFC3AE] bg-white px-3 py-2 text-sm font-medium text-[#4F4B3F] transition hover:border-[#2F4A35] hover:text-[#2B2922] sm:px-4"
          aria-label="Next month"
        >
          Next
        </button>
      </div>
      <ul
        aria-label="Calendar legend"
        className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[#5F604E] sm:text-sm"
      >
        <li className="inline-flex items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-flex h-5 min-w-5 items-center justify-center rounded-full border border-green-700 bg-green-100 px-1 text-[10px] font-bold leading-none text-green-900"
          >
            ✓
          </span>
          Available
        </li>
        <li className="inline-flex items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-flex h-5 min-w-5 items-center justify-center rounded-full border border-stone-600 bg-stone-200 px-1 text-[10px] font-bold leading-none text-stone-900"
          >
            ×
          </span>
          Blocked
        </li>
        <li className="inline-flex items-center gap-2">
          <span
            aria-hidden="true"
            className="h-4 w-4 rounded border border-[#D6A84F] bg-[#FDF8EF] ring-2 ring-[#D6A84F] ring-offset-1 ring-offset-[#FDF8EF]"
          />
          Selected
        </li>
        <li className="inline-flex items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-stone-700 bg-stone-700 px-1 text-[9px] font-bold leading-none text-white"
          >
            T
          </span>
          Today
        </li>
      </ul>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#D8CDBA] bg-white px-3 py-3 sm:px-4">
        {!explicitMode ? (
          <button
            type="button"
            onClick={() =>
              changeSelectedDates({ type: "add", dates: monthDates })
            }
            disabled={isSaving}
            className="min-h-11 rounded-full border border-[#CFC3AE] bg-white px-4 py-2 text-sm font-medium text-[#4F4B3F] transition hover:border-[#2F4A35] hover:text-[#2B2922] disabled:cursor-wait disabled:opacity-60"
            aria-label={`Select all dates in ${formatMonthLabel(displayMonth)}`}
          >
            Select month
          </button>
        ) : null}
        {explicitMode ? (
          <button
            type="button"
            disabled={isSaving}
            aria-expanded={showSeasonal}
            onClick={() => {
              setSelectedDates([]);
              setShowSeasonal(!showSeasonal);
            }}
            className="min-h-11 rounded-full border border-[#CFC3AE] bg-white px-4 text-sm font-medium"
          >
            {showSeasonal ? "Close seasonal setup" : "Set up a season"}
          </button>
        ) : null}
        <p
          aria-live="polite"
          aria-atomic="true"
          className="text-sm font-medium text-[#2B2922]"
        >
          {formatSelectedDateCount(selectedCount)}
          {isSaving && !showSeasonal ? (
            <span className="ml-2 text-[#5F604E]">Saving availability…</span>
          ) : null}
        </p>
      </div>
      {showSeasonal ? (
        <SeasonalScheduleEditor
          isSaving={isSaving}
          onBusyChange={setIsSaving}
          onSaved={(dates, schedule) => {
            setDayAvailability((current) => {
              const next = { ...current };
              for (const date of dates) {
                next[date] = {
                  mode: "available",
                  startMinute: schedule.startMinute,
                  durationMinutes: schedule.endMinute - schedule.startMinute,
                  sessionDurationMinutes: schedule.sessionDurationMinutes,
                  arrivalMinutes: schedule.arrivalMinutes,
                };
              }
              return next;
            });
          }}
        />
      ) : null}
      <div className="mt-6" aria-label="Month calendar">
        <div className="flex gap-2">
          <div className="grid min-w-0 flex-1 grid-cols-7 gap-1.5 sm:gap-2">
            {WEEKDAY_LABELS.map((weekday) => (
              <div
                key={weekday}
                className="px-1 pb-1 text-center text-[10px] font-medium uppercase tracking-[0.14em] text-[#6F745A] sm:px-2 sm:pb-2 sm:text-xs sm:tracking-[0.16em]"
              >
                {weekday}
              </div>
            ))}
          </div>
          {!explicitMode ? <div aria-hidden="true" className="hidden w-24 shrink-0 sm:block" /> : null}
        </div>
        <div className="space-y-3">
          {calendarWeeks.map((week, weekIndex) => {
            const weekDates = getSelectableDates(week);
            const firstWeekDate = weekDates[0];
            const lastWeekDate = weekDates[weekDates.length - 1];

            return (
              <div
                key={firstWeekDate}
                className="flex flex-col gap-2 sm:flex-row sm:items-stretch"
                role="group"
                aria-label={`Week ${firstWeekDate} through ${lastWeekDate}`}
              >
                <div className="grid min-w-0 flex-1 grid-cols-7 gap-1.5 sm:gap-2">
                  {week.map((cell, cellIndex) => {
                    const isToday = cell.isoDate === todayIso;
                    const dayState = cell.isoDate
                      ? dayAvailability[cell.isoDate] ??
                        DEFAULT_DAY_AVAILABILITY
                      : null;
                    const isBlocked = dayState?.mode === "unavailable";
                    const isSelected =
                      cell.isoDate !== null &&
                      selectedDates.includes(cell.isoDate);
                    const stateLabel = isBlocked
                      ? "Blocked"
                      : dayState?.arrivalMinutes ? "Schedule saved"
                        : explicitMode ? "Needs arrival schedule" : "Available";

                    if (cell.dayNumber === null) {
                      return (
                        <div
                          key={`empty-${weekIndex}-${cellIndex}`}
                          aria-hidden="true"
                          className="min-h-16 rounded-xl border border-transparent bg-transparent sm:min-h-20 sm:rounded-2xl"
                        />
                      );
                    }

                    return (
                      <button
                        key={cell.isoDate}
                        type="button"
                        onClick={() => toggleSelectedDate(cell.isoDate)}
                        disabled={isSaving}
                        className={`flex min-h-16 min-w-0 flex-col items-start rounded-xl border px-1 py-1.5 text-left text-sm transition disabled:cursor-wait disabled:opacity-60 sm:min-h-20 sm:rounded-2xl sm:px-2 sm:py-2 ${
                          isSelected
                            ? isToday
                              ? isBlocked
                                ? "border-[#D6A84F] bg-stone-700 text-white shadow-lg ring-4 ring-[#D6A84F] ring-offset-2 ring-offset-[#FDF8EF]"
                                : "border-[#D6A84F] bg-green-700 text-white shadow-lg ring-4 ring-[#D6A84F] ring-offset-2 ring-offset-[#FDF8EF]"
                              : isBlocked
                                ? "border-[#D6A84F] bg-stone-200 text-stone-900 shadow-lg ring-4 ring-[#D6A84F] ring-offset-2 ring-offset-[#FDF8EF]"
                                : "border-[#D6A84F] bg-green-100 text-stone-900 shadow-lg ring-4 ring-[#D6A84F] ring-offset-2 ring-offset-[#FDF8EF]"
                            : isToday
                              ? isBlocked
                                ? "border-stone-700 bg-stone-700 text-white"
                                : "border-green-700 bg-green-700 text-white"
                              : isBlocked
                                ? "border-stone-500 bg-stone-200 text-stone-900"
                                : "border-green-600 bg-green-100 text-stone-900"
                        }`}
                        aria-current={isToday ? "date" : undefined}
                        aria-label={`${cell.isoDate}, ${stateLabel}${isToday ? ", today" : ""}`}
                        aria-pressed={isSelected}
                      >
                        <span className="font-semibold leading-none">
                          {cell.dayNumber}
                        </span>
                        {isToday ? (
                          <span
                            aria-hidden="true"
                            className="mt-1 max-w-full rounded-sm border border-white/70 bg-white/15 px-px py-0.5 text-[7px] font-bold leading-none text-white sm:text-[9px]"
                          >
                            Today
                          </span>
                        ) : null}
                        <span
                          aria-hidden="true"
                          className={`mt-auto inline-flex min-h-5 min-w-5 max-w-full items-center justify-center gap-1 self-start rounded-full border px-1 py-0.5 text-[10px] font-bold leading-none sm:px-1.5 ${
                            isToday
                              ? "border-white/70 bg-white/15 text-white"
                              : isBlocked
                                ? "border-stone-600 bg-white text-stone-900"
                                : "border-green-700 bg-white text-green-900"
                          }`}
                        >
                          <span>{isBlocked ? "×" : "✓"}</span>
                          <span className="hidden sm:inline">{stateLabel}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                {!explicitMode ? (
                  <button
                    type="button"
                    onClick={() =>
                      changeSelectedDates({ type: "add", dates: weekDates })
                    }
                    disabled={isSaving}
                    className="min-h-11 shrink-0 rounded-full border border-[#CFC3AE] bg-white px-3 py-2 text-sm font-medium text-[#4F4B3F] transition hover:border-[#2F4A35] hover:text-[#2B2922] disabled:cursor-wait disabled:opacity-60 sm:w-24"
                    aria-label={`Select week ${firstWeekDate} through ${lastWeekDate}`}
                  >
                    Select week
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
      {selectedCount > 0 ? (
        <div
          className="mt-6 rounded-3xl border border-[#D8CDBA] bg-[#F6F0E6] p-4 sm:p-5"
          aria-busy={isSaving}
        >
          <div className="flex flex-wrap items-start justify-between gap-3 sm:gap-4">
            <div className="space-y-1">
              <h3 className="text-lg font-semibold text-[#2B2922]">
                Set availability
              </h3>
              <p className="text-sm text-[#5F604E]">
                {selectedDateLabel
                  ? selectedDateLabel
                  : formatSelectedDateCount(selectedCount)}
              </p>
              {selectedDateLabel ? (
                <p role="status" className="text-sm font-medium text-[#2B2922]">
                  Current: {selectedDayStateLabel}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => changeSelectedDates({ type: "clear" })}
              disabled={isSaving}
              className="min-h-11 rounded-full border border-[#CFC3AE] bg-white px-4 py-2 text-sm font-medium text-[#4F4B3F] transition hover:border-[#2F4A35] hover:text-[#2B2922] disabled:cursor-wait disabled:opacity-60"
            >
              Clear selection
            </button>
          </div>
          {editArrivalSchedule ? (
            <>
              {convertingLegacy ? (
                <p className="mt-3 text-sm">Choose a session duration and review the arrivals before replacing these public hours.</p>
              ) : !explicitMode ? (
                <p className="mt-3 text-sm">Saved arrivals become available to guests after arrival scheduling is enabled.</p>
              ) : null}
              <ArrivalScheduleEditor
                key={`${selectedDates[0]}-${selectedDayAvailability?.mode}`}
                convertingLegacy={convertingLegacy}
                date={selectedDates[0]}
                availability={selectedDayAvailability ?? undefined}
                isSaving={isSaving}
                onSave={(update) => updateSelectedDayAvailability("available", update)}
              />
            </>
          ) : explicitMode || hasExplicitSelection ? (
            <p className="mt-4 text-sm">Select one date to edit its arrival schedule.</p>
          ) : (
            <>
              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label
                    htmlFor="availability-start-time"
                    className="block text-sm font-medium text-[#2B2922]"
                  >
                    Start time
                  </label>
                  <input
                    id="availability-start-time"
                    type="time"
                    value={selectedStartTime}
                    onChange={(event) => {
                      setSelectedStartTime(event.target.value);
                      setSaveError(null);
                    }}
                    disabled={isSaving}
                    aria-describedby="availability-window-preview"
                    className="min-h-11 w-full rounded-2xl border border-[#CFC3AE] bg-white px-4 py-3 text-[#2B2922] outline-none transition focus:border-[#2F4A35] disabled:cursor-wait disabled:opacity-60"
                  />
                </div>
                <div className="space-y-2">
                  <label
                    htmlFor="availability-duration"
                    className="block text-sm font-medium text-[#2B2922]"
                  >
                    Window duration
                  </label>
                  <select
                    id="availability-duration"
                    value={selectedDurationMinutes ?? ""}
                    onChange={(event) => {
                      setSelectedDurationMinutes(
                        event.target.value ? Number(event.target.value) : null,
                      );
                      setSaveError(null);
                    }}
                    disabled={isSaving}
                    aria-describedby="availability-window-preview"
                    className="min-h-11 w-full rounded-2xl border border-[#CFC3AE] bg-white px-4 py-3 text-[#2B2922] outline-none transition focus:border-[#2F4A35] disabled:cursor-wait disabled:opacity-60"
                  >
                    <option value="">Select duration</option>
                    {AVAILABILITY_DURATION_OPTIONS.map((durationMinutes) => (
                      <option key={durationMinutes} value={durationMinutes}>
                        {formatDurationOption(durationMinutes)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {selectionWindowKind === "mixed" ? (
                <p
                  role="status"
                  className="mt-4 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
                >
                  Selected dates have different availability. Choose one start
                  time and duration to replace it.
                </p>
              ) : null}
              <p
                id="availability-window-preview"
                aria-live="polite"
                aria-atomic="true"
                className="mt-4 text-sm font-medium text-[#2B2922]"
              >
                {selectedEndMinute !== null && selectedStartMinute !== null ? (
                  <>
                    Available {formatClockTime(selectedStartMinute)}–
                    {formatClockTime(selectedEndMinute)}
                  </>
                ) : selectedStartMinute !== null &&
                  selectedDurationMinutes !== null ? (
                  "Choose a window that ends before midnight."
                ) : (
                  "Choose a start time and duration."
                )}
              </p>
            </>
          )}
          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <button
              type="button"
              onClick={() => updateSelectedDayAvailability("unavailable")}
              disabled={isSaving}
              className="inline-flex min-h-11 w-full items-center justify-center rounded-full border border-stone-300 bg-stone-100 px-4 py-3 text-sm font-medium text-stone-800 transition hover:bg-stone-200 disabled:cursor-wait disabled:opacity-60 sm:w-auto"
            >
              Mark selected blocked
            </button>
            {!explicitMode && !editArrivalSchedule && !hasExplicitSelection ? (
              <button
                type="button"
                onClick={() => updateSelectedDayAvailability("available")}
                disabled={isSaving || !hasValidWindow}
                className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-[#2F4A35] px-4 py-3 text-sm font-medium text-[#FFF8EA] transition-colors hover:bg-[#B86748] disabled:cursor-wait disabled:opacity-60 sm:w-auto"
              >
                Mark selected available
              </button>
            ) : null}
            {!explicitMode && canEditArrivalSchedule && !hasExplicitSelection ? (
              <button
                type="button"
                disabled={isSaving}
                onClick={() => {
                  setEditPublicHours(!editPublicHours);
                  setSaveError(null);
                  setScheduleError(null);
                }}
                className="min-h-11 px-3 text-sm font-medium text-[#2F4A35] underline"
              >
                {editPublicHours ? "Edit an arrival schedule" : "Set current public hours"}
              </button>
            ) : null}
            {scheduleError ? (
              <p role="alert" className="text-sm text-red-700">{scheduleError}</p>
            ) : saveError ? (
              <p
                role="alert"
                className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
              >
                <span className="block font-medium">
                  Availability could not be fully confirmed.
                </span>
                <span>
                  Confirmed saved: {saveError.confirmedCount} of{" "}
                  {saveError.totalCount}{" "}
                  {saveError.totalCount === 1 ? "date" : "dates"}. Could not
                  be confirmed: {saveError.unresolvedCount}{" "}
                  {saveError.unresolvedCount === 1 ? "date" : "dates"}.
                  Unconfirmed dates remain selected. Try again, or refresh to
                  verify current availability.
                </span>
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
