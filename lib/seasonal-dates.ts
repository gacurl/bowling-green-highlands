import { isOperatorAvailabilityDate } from "./offered-arrivals";

const DAY_MS = 86_400_000;
const MAX_SEASON_DAYS = 124;
const farmDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export type SeasonalDateSelection = {
  startDate: string;
  endDate: string;
  weekdays: readonly number[];
};

export class SeasonalValidationError extends Error {}

export function getSeasonalDates(
  { startDate, endDate, weekdays }: SeasonalDateSelection,
  now = new Date(),
): string[] {
  if (!isOperatorAvailabilityDate(startDate) || !isOperatorAvailabilityDate(endDate)) {
    throw new SeasonalValidationError("Choose valid season dates.");
  }
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  if (end < start || (end - start) / DAY_MS + 1 > MAX_SEASON_DAYS) {
    throw new SeasonalValidationError("Choose an ordered date range of at most 124 days.");
  }
  const [month, day, year] = farmDateFormatter.format(now).split("/");
  if (startDate < `${year.padStart(4, "0")}-${month}-${day}`) {
    throw new SeasonalValidationError("Choose a season start date of today or later in Eastern Time.");
  }

  const selectedWeekdays = new Set(weekdays);
  if (
    selectedWeekdays.size === 0 ||
    selectedWeekdays.size > 7 ||
    [...selectedWeekdays].some((weekday) => !Number.isInteger(weekday) || weekday < 0 || weekday > 6)
  ) {
    throw new SeasonalValidationError("Choose at least one valid weekday.");
  }

  const dates: string[] = [];
  // UTC arithmetic advances date labels without shifting weekdays at DST.
  for (let instant = start; instant <= end; instant += DAY_MS) {
    const date = new Date(instant);
    if (selectedWeekdays.has(date.getUTCDay())) {
      dates.push(date.toISOString().slice(0, 10));
    }
  }
  if (dates.length === 0) {
    throw new SeasonalValidationError("No selected weekdays fall within this season.");
  }
  return dates;
}
