import assert from "node:assert/strict";
import test from "node:test";
import { getSeasonalDates } from "./seasonal-dates";

const now = new Date("2026-11-01T02:00:00Z"); // October 31 in New York
const weekdays = [0, 1, 2, 3, 4, 5, 6];

test("uses the farm-local current date and preserves weekdays across DST", () => {
  assert.deepEqual(getSeasonalDates({
    startDate: "2026-10-31", endDate: "2026-11-03", weekdays: [6, 0],
  }, now), ["2026-10-31", "2026-11-01"]);
  assert.throws(() => getSeasonalDates({
    startDate: "2026-10-30", endDate: "2026-11-03", weekdays,
  }, now), /today or later in Eastern Time/);
});

test("enforces the inclusive range cap and calendar validity", () => {
  const input = { startDate: "2027-01-01", endDate: "2027-05-04", weekdays };
  assert.equal(getSeasonalDates(input, now).length, 124);
  assert.throws(() => getSeasonalDates({ ...input, endDate: "2027-05-05" }, now), /124 days/);
  assert.throws(() => getSeasonalDates({ ...input, endDate: "2027-02-29" }, now), /valid season dates/);
  assert.throws(() => getSeasonalDates({ ...input, endDate: "2026-12-31" }, now), /ordered/);
});

test("requires valid weekdays selected within the range", () => {
  const input = { startDate: "2027-01-02", endDate: "2027-01-02" };
  for (const weekdays of [[], [-1], [7], [1.5], [1]]) {
    assert.throws(() => getSeasonalDates({ ...input, weekdays }, now), /weekday/i);
  }
  assert.deepEqual(getSeasonalDates({ ...input, weekdays: [6, 6] }, now), ["2027-01-02"]);
});
