export const MIN_SESSION_DURATION_MINUTES = 20;
export const MAX_SESSION_DURATION_MINUTES = 480;
export const MINUTES_PER_DAY = 1440;

export type OfferedArrivalWindow = {
  date: string;
  startMinute: number;
  endMinute: number;
  sessionDurationMinutes: number;
};

export type OfferedArrivalSchedule = OfferedArrivalWindow & {
  arrivalMinutes: readonly number[];
};

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isOperatorAvailabilityDate(value: string) {
  if (!DATE_PATTERN.test(value)) {
    return false;
  }

  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const farmOffsetFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  timeZoneName: "longOffset",
});

function farmOffsetMinutes(instant: number) {
  const offset = farmOffsetFormatter.formatToParts(instant)
    .find((part) => part.type === "timeZoneName")!.value;
  const sign = offset[3] === "-" ? -1 : 1;
  return sign * (Number(offset.slice(4, 6)) * 60 + Number(offset.slice(7, 9)));
}

function validateFarmLocalSessions(schedule: OfferedArrivalSchedule) {
  const midnight = Date.parse(`${schedule.date}T00:00:00Z`);
  const minuteMs = 60_000;
  // Bracket the entire farm-local date, including its following midnight.
  const offsets = [
    farmOffsetMinutes(midnight),
    farmOffsetMinutes(midnight + 36 * 60 * minuteMs),
  ];
  if (offsets[0] === offsets[1]) return;

  function matchingOffsets(minute: number) {
    return offsets.filter((offset) =>
      farmOffsetMinutes(midnight + (minute - offset) * minuteMs) === offset,
    );
  }

  for (const arrival of schedule.arrivalMinutes) {
    const starts = matchingOffsets(arrival);
    const ends = matchingOffsets(arrival + schedule.sessionDurationMinutes);
    if (starts.length !== 1 || ends.length !== 1 || starts[0] !== ends[0]) {
      throw new Error("Choose session times outside the daylight saving time change.");
    }
  }
}

function validateWindow({
  date,
  startMinute,
  endMinute,
  sessionDurationMinutes,
}: OfferedArrivalWindow) {
  if (!isOperatorAvailabilityDate(date)) {
    throw new Error("Choose a valid availability date.");
  }

  if (
    !Number.isInteger(startMinute) ||
    !Number.isInteger(endMinute) ||
    startMinute < 0 ||
    endMinute > MINUTES_PER_DAY ||
    startMinute >= endMinute
  ) {
    throw new Error("End Time must be after Start Time within the same day.");
  }

  if (
    !Number.isInteger(sessionDurationMinutes) ||
    sessionDurationMinutes < MIN_SESSION_DURATION_MINUTES ||
    sessionDurationMinutes > MAX_SESSION_DURATION_MINUTES
  ) {
    throw new Error("Session Duration must be 20 to 480 whole minutes.");
  }

  if (startMinute + sessionDurationMinutes > endMinute) {
    throw new Error("The operating window must fit at least one session.");
  }
}

export function generateArrivalMinutes(
  window: OfferedArrivalWindow,
  arrivalIntervalMinutes = window.sessionDurationMinutes,
): number[] {
  validateWindow(window);

  if (
    !Number.isSafeInteger(arrivalIntervalMinutes) ||
    arrivalIntervalMinutes < window.sessionDurationMinutes
  ) {
    throw new Error("Arrival Interval must be at least as long as Session Duration, in whole minutes.");
  }

  const arrivals: number[] = [];
  for (
    let minute = window.startMinute;
    minute + window.sessionDurationMinutes <= window.endMinute;
    minute += arrivalIntervalMinutes
  ) {
    arrivals.push(minute);
  }
  validateFarmLocalSessions({ ...window, arrivalMinutes: arrivals });
  return arrivals;
}

export function normalizeOfferedArrivalSchedule(
  schedule: OfferedArrivalSchedule,
): OfferedArrivalSchedule {
  validateWindow(schedule);

  if (
    !Array.isArray(schedule.arrivalMinutes) ||
    schedule.arrivalMinutes.length === 0 ||
    schedule.arrivalMinutes.length > MINUTES_PER_DAY / MIN_SESSION_DURATION_MINUTES
  ) {
    throw new Error("Enter at least one arrival time, with room for each session.");
  }

  const arrivalMinutes = [...schedule.arrivalMinutes].sort((first, second) => first - second);
  for (const [index, minute] of arrivalMinutes.entries()) {
    if (
      !Number.isInteger(minute) ||
      minute < schedule.startMinute ||
      minute + schedule.sessionDurationMinutes > schedule.endMinute
    ) {
      throw new Error("Each arrival must leave enough time to finish by End Time.");
    }

    if (index > 0 && minute - arrivalMinutes[index - 1] < schedule.sessionDurationMinutes) {
      throw new Error("Arrival times must be distinct and sessions cannot overlap.");
    }
  }

  const normalized = { ...schedule, arrivalMinutes };
  validateFarmLocalSessions(normalized);
  return normalized;
}
