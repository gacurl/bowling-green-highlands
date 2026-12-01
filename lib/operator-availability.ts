import { createHash } from "node:crypto";
import {
  isOperatorAvailabilityDate,
  normalizeOfferedArrivalSchedule,
  type OfferedArrivalSchedule,
} from "./offered-arrivals";
import {
  getSeasonalDates,
  SeasonalValidationError,
  type SeasonalDateSelection,
} from "./seasonal-dates";
import {
  getDatabase,
  type DatabaseAccess,
  type DatabaseQueryable,
} from "./server/database";

export type OperatorAvailabilityMode = "available" | "unavailable";

export type OperatorDayAvailability = {
  arrivalMinutes?: readonly number[];
  durationMinutes?: number;
  sessionDurationMinutes?: number;
  mode: OperatorAvailabilityMode;
  startMinute?: number;
};

export type OperatorAvailability = Record<string, OperatorDayAvailability>;

type AvailabilityRow = {
  availability_date: string;
  arrival_minutes: number[] | null;
  session_duration_minutes: number | null;
  duration_minutes: number | null;
  mode: OperatorAvailabilityMode;
  start_minute: number | null;
};

export const DEFAULT_OPERATOR_DAY_AVAILABILITY: OperatorDayAvailability = {
  mode: "unavailable",
};

export const DEFAULT_OPERATOR_AVAILABILITY_START_MINUTE = 9 * 60;
export const DEFAULT_OPERATOR_AVAILABILITY_DURATION_MINUTES = 2 * 60;
export const MIN_OPERATOR_AVAILABILITY_DURATION_MINUTES = 20;
export const MAX_OPERATOR_AVAILABILITY_DURATION_MINUTES = 8 * 60;

export { isOperatorAvailabilityDate } from "./offered-arrivals";

function isOperatorAvailabilityMode(
  value: unknown,
): value is OperatorAvailabilityMode {
  return value === "available" || value === "unavailable";
}

export function isOperatorAvailabilityWindow(
  startMinute: number,
  durationMinutes: number,
) {
  return (
    Number.isInteger(startMinute) &&
    startMinute >= 0 &&
    startMinute < 24 * 60 &&
    Number.isInteger(durationMinutes) &&
    durationMinutes >= MIN_OPERATOR_AVAILABILITY_DURATION_MINUTES &&
    durationMinutes <= MAX_OPERATOR_AVAILABILITY_DURATION_MINUTES &&
    durationMinutes % MIN_OPERATOR_AVAILABILITY_DURATION_MINUTES === 0 &&
    startMinute + durationMinutes <= 24 * 60
  );
}

export function getOperatorAvailabilityEndMinute(
  startMinute: number,
  durationMinutes: number,
) {
  return isOperatorAvailabilityWindow(startMinute, durationMinutes)
    ? startMinute + durationMinutes
    : null;
}

function normalizeDayAvailability(
  value: unknown,
): OperatorDayAvailability | null {
  const objectValue =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  const mode = typeof value === "string" ? value : objectValue?.mode;

  if (!isOperatorAvailabilityMode(mode)) {
    return null;
  }

  if (mode === "unavailable") {
    return { mode };
  }

  const hasStartMinute = objectValue?.startMinute !== undefined;
  const hasDurationMinutes = objectValue?.durationMinutes !== undefined;

  if (hasStartMinute !== hasDurationMinutes) {
    return null;
  }

  const startMinute = hasStartMinute
    ? objectValue?.startMinute
    : DEFAULT_OPERATOR_AVAILABILITY_START_MINUTE;
  const durationMinutes = hasDurationMinutes
    ? objectValue?.durationMinutes
    : DEFAULT_OPERATOR_AVAILABILITY_DURATION_MINUTES;

  if (
    typeof startMinute !== "number" ||
    typeof durationMinutes !== "number" ||
    !isOperatorAvailabilityWindow(startMinute, durationMinutes)
  ) {
    return null;
  }

  return {
    durationMinutes,
    mode,
    startMinute,
  };
}

function normalizeAvailabilityRecord(values: unknown): OperatorAvailability {
  if (!values || typeof values !== "object" || Array.isArray(values)) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(values)
      .map(([date, value]) => [date, normalizeDayAvailability(value)] as const)
      .filter(
        (entry): entry is readonly [string, OperatorDayAvailability] =>
          isOperatorAvailabilityDate(entry[0]) && entry[1] !== null,
      )
      .sort(([firstDate], [secondDate]) => firstDate.localeCompare(secondDate))
  );
}

export function toOperatorAvailability(
  dates: Record<string, OperatorAvailabilityMode>,
): OperatorAvailability {
  return normalizeAvailabilityRecord(dates);
}

export function getOperatorDateAvailability(
  availability: OperatorAvailability,
  date: string,
): OperatorDayAvailability {
  return availability[date] ?? DEFAULT_OPERATOR_DAY_AVAILABILITY;
}

export function getOperatorDateAvailabilityWindow(
  availability: OperatorAvailability,
  date: string,
) {
  const dayAvailability = getOperatorDateAvailability(availability, date);
  if (dayAvailability.arrivalMinutes !== undefined) {
    return null;
  }
  const legacyAvailability = normalizeDayAvailability(dayAvailability);

  if (!legacyAvailability || legacyAvailability.mode !== "available") {
    return null;
  }

  return {
    durationMinutes: legacyAvailability.durationMinutes!,
    endMinute:
      legacyAvailability.startMinute! + legacyAvailability.durationMinutes!,
    startMinute: legacyAvailability.startMinute!,
  };
}

export function isDateAvailable(
  availability: OperatorAvailability,
  date: string,
) {
  return getOperatorDateAvailability(availability, date).mode === "available";
}

export function isDateUnavailable(
  availability: OperatorAvailability,
  date: string,
) {
  return getOperatorDateAvailability(availability, date).mode === "unavailable";
}

async function readAvailabilityRows(
  database: DatabaseQueryable,
  date?: string,
): Promise<OperatorAvailability> {
  const result = await database.query<AvailabilityRow>(
    `
    SELECT
      availability_date::text AS availability_date,
      arrival_minutes,
      session_duration_minutes,
      duration_minutes,
      mode,
      start_minute
    FROM operator_availability
    ${date === undefined ? "" : "WHERE availability_date = $1"}
    ORDER BY availability_date ASC
    `,
    date === undefined ? [] : [date],
  );

  return Object.fromEntries(
    result.rows.map((row) => {
      if (row.arrival_minutes !== null) {
        const schedule = normalizeOfferedArrivalSchedule({
          date: row.availability_date,
          arrivalMinutes: row.arrival_minutes,
          startMinute: row.start_minute!,
          endMinute: row.start_minute! + row.duration_minutes!,
          sessionDurationMinutes: row.session_duration_minutes!,
        });
        return [row.availability_date, {
          mode: "available",
          startMinute: schedule.startMinute,
          durationMinutes: row.duration_minutes!,
          arrivalMinutes: schedule.arrivalMinutes,
          sessionDurationMinutes: schedule.sessionDurationMinutes,
        } satisfies OperatorDayAvailability];
      }

      const dayAvailability = normalizeDayAvailability({
        durationMinutes: row.duration_minutes,
        mode: row.mode,
        startMinute: row.start_minute,
      });

      if (!dayAvailability) {
        throw new Error("Stored operator availability window is invalid");
      }

      return [row.availability_date, dayAvailability];
    }),
  );
}

export async function readOperatorAvailability(
  database?: DatabaseAccess,
): Promise<OperatorAvailability> {
  return readAvailabilityRows(getDatabase(database));
}

export async function readOperatorDateAvailability(
  date: string,
  database: DatabaseQueryable = getDatabase(),
) {
  return getOperatorDateAvailability(await readAvailabilityRows(database, date), date);
}

async function persistOperatorDateAvailability(
  date: string,
  dayAvailability: OperatorDayAvailability,
  database?: DatabaseAccess,
) {
  return getDatabase(database).transaction(async (client) => {
    // Share the date lock used by reservation acceptance.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 261))",
      [date],
    );
    const result = await client.query(
      `
        INSERT INTO operator_availability (
          availability_date,
          duration_minutes,
          mode,
          start_minute,
          arrival_minutes,
          session_duration_minutes
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (availability_date) DO UPDATE
        SET duration_minutes = EXCLUDED.duration_minutes,
            mode = EXCLUDED.mode,
            start_minute = EXCLUDED.start_minute,
            arrival_minutes = EXCLUDED.arrival_minutes,
            session_duration_minutes = EXCLUDED.session_duration_minutes,
            updated_at = CURRENT_TIMESTAMP
        WHERE operator_availability.arrival_minutes IS NULL
           OR EXCLUDED.arrival_minutes IS NOT NULL
           OR EXCLUDED.mode = 'unavailable'
      `,
      [
        date,
        dayAvailability.durationMinutes ?? null,
        dayAvailability.mode,
        dayAvailability.startMinute ?? null,
        dayAvailability.arrivalMinutes ?? null,
        dayAvailability.sessionDurationMinutes ?? null,
      ],
    );

    if (result.rowCount === 0) {
      throw new Error("Use the arrival schedule editor to update this date.");
    }

    return readAvailabilityRows(client);
  });
}

export async function setOperatorDateAvailability(
  date: string,
  mode: OperatorAvailabilityMode,
  database?: DatabaseAccess,
) {
  if (!isOperatorAvailabilityDate(date)) {
    throw new Error("Invalid availability date");
  }

  if (!isOperatorAvailabilityMode(mode)) {
    throw new Error("Invalid availability mode");
  }

  return persistOperatorDateAvailability(
    date,
    mode === "available"
      ? {
          durationMinutes: DEFAULT_OPERATOR_AVAILABILITY_DURATION_MINUTES,
          mode,
          startMinute: DEFAULT_OPERATOR_AVAILABILITY_START_MINUTE,
        }
      : { mode },
    database,
  );
}

export async function setOperatorDateAvailabilityWindow(
  date: string,
  startMinute: number,
  durationMinutes: number,
  database?: DatabaseAccess,
) {
  if (!isOperatorAvailabilityDate(date)) {
    throw new Error("Invalid availability date");
  }

  if (!isOperatorAvailabilityWindow(startMinute, durationMinutes)) {
    throw new Error("Invalid availability window");
  }

  return persistOperatorDateAvailability(
    date,
    {
      durationMinutes,
      mode: "available",
      startMinute,
    },
    database,
  );
}

export async function setOperatorDateOfferedArrivals(
  schedule: OfferedArrivalSchedule,
  database?: DatabaseAccess,
) {
  const normalized = normalizeOfferedArrivalSchedule(schedule);
  return persistOperatorDateAvailability(
    normalized.date,
    {
      mode: "available",
      startMinute: normalized.startMinute,
      durationMinutes: normalized.endMinute - normalized.startMinute,
      arrivalMinutes: normalized.arrivalMinutes,
      sessionDurationMinutes: normalized.sessionDurationMinutes,
    },
    database,
  );
}

export type SeasonalAvailabilityDraft = SeasonalDateSelection & {
  schedule: Omit<OfferedArrivalSchedule, "date">;
};

export class StaleSeasonalPreviewError extends Error {}

async function buildSeasonalPreview(
  client: DatabaseQueryable,
  draft: SeasonalAvailabilityDraft,
  dates: readonly string[],
) {
  const { rows } = await client.query<Pick<AvailabilityRow, "availability_date" | "mode">>(
    `SELECT availability_date::text AS availability_date, mode
     FROM operator_availability WHERE availability_date = ANY($1::date[])`,
    [dates],
  );
  const modes = new Map(rows.map(({ availability_date, mode }) => [availability_date, mode]));
  const classifications = dates.map((date) => [date, modes.get(date) ?? "new"] as const);
  const arrivals = [...draft.schedule.arrivalMinutes].sort((first, second) => first - second);
  const schedule = {
    startMinute: draft.schedule.startMinute,
    endMinute: draft.schedule.endMinute,
    sessionDurationMinutes: draft.schedule.sessionDurationMinutes,
    arrivalMinutes: arrivals,
  };
  const createdDates: string[] = [];
  for (const [date, classification] of classifications) {
    if (classification !== "new") continue;
    try {
      normalizeOfferedArrivalSchedule({ ...schedule, date });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      throw new SeasonalValidationError(`${date}: ${error.message}`);
    }
    createdDates.push(date);
  }

  const preview = {
    newCount: createdDates.length,
    configuredCount: rows.filter(({ mode }) => mode === "available").length,
    blockedCount: rows.filter(({ mode }) => mode === "unavailable").length,
    fingerprint: createHash("sha256").update(JSON.stringify({
      startDate: draft.startDate,
      endDate: draft.endDate,
      weekdays: [...new Set(draft.weekdays)].sort(),
      schedule,
      classifications,
    })).digest("hex"),
  };
  return { preview, createdDates, schedule };
}

export async function previewSeasonalAvailability(draft: SeasonalAvailabilityDraft) {
  const { preview } = await buildSeasonalPreview(getDatabase(), draft, getSeasonalDates(draft));
  return preview;
}

export async function saveSeasonalAvailability(
  draft: SeasonalAvailabilityDraft,
  fingerprint: string,
) {
  const dates = getSeasonalDates(draft);
  return getDatabase().transaction(async (client) => {
    await client.query("SET LOCAL lock_timeout = '1s'");
    await client.query("SET LOCAL statement_timeout = '3s'");
    // Use the same keys as single-date operations, sorted by key rather than date.
    await client.query(
      `SELECT pg_advisory_xact_lock(lock_key)
       FROM (
         SELECT DISTINCT hashtextextended(selected_date, 261) AS lock_key
         FROM unnest($1::text[]) AS dates(selected_date)
       ) AS keys
       ORDER BY lock_key`,
      [dates],
    );
    // Recheck the farm-local date after waiting for locks, including at midnight.
    const { preview, createdDates, schedule } = await buildSeasonalPreview(
      client, draft, getSeasonalDates(draft),
    );
    if (preview.fingerprint !== fingerprint) throw new StaleSeasonalPreviewError();
    if (createdDates.length === 0) return { createdDates };

    const result = await client.query(
      `INSERT INTO operator_availability
         (availability_date, mode, start_minute, duration_minutes, session_duration_minutes, arrival_minutes)
       SELECT date, 'available', $2, $3, $4, $5::integer[]
       FROM unnest($1::date[]) AS selected(date)
       ON CONFLICT (availability_date) DO NOTHING`,
      [
        createdDates,
        schedule.startMinute,
        schedule.endMinute - schedule.startMinute,
        schedule.sessionDurationMinutes,
        schedule.arrivalMinutes,
      ],
    );
    if (result.rowCount !== createdDates.length) throw new StaleSeasonalPreviewError();
    return { createdDates };
  });
}
