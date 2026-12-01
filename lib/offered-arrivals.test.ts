import assert from "node:assert/strict";
import test from "node:test";
import {
  generateArrivalMinutes,
  normalizeOfferedArrivalSchedule,
} from "./offered-arrivals";

const window = {
  date: "2026-06-14",
  startMinute: 600,
  endMinute: 720,
  sessionDurationMinutes: 30,
};

test("defaults to session-length increments and accepts an exact finish", () => {
  assert.deepEqual(generateArrivalMinutes(window), [600, 630, 660, 690]);
  assert.deepEqual(generateArrivalMinutes(window, 45), [600, 645, 690]);
  assert.deepEqual(generateArrivalMinutes({ ...window, endMinute: 719 }, 45), [600, 645]);
  for (const interval of [29, 30.5, Infinity]) {
    assert.throws(() => generateArrivalMinutes(window, interval), /Arrival Interval/);
  }
});

test("accepts minute precision and both duration bounds", () => {
  for (const duration of [20, 21, 480]) {
    assert.deepEqual(generateArrivalMinutes({
      ...window,
      endMinute: 600 + duration,
      sessionDurationMinutes: duration,
    }), [600]);
  }
  for (const duration of [19, 20.5, 481, NaN]) {
    assert.throws(() => generateArrivalMinutes({
      ...window,
      sessionDurationMinutes: duration,
    }), /Session Duration/);
  }
  assert.throws(() => generateArrivalMinutes({ ...window, endMinute: 629 }), /fit at least one/);
  assert.throws(() => generateArrivalMinutes({ ...window, endMinute: 1441 }), /same day/);
  assert.throws(() => generateArrivalMinutes({ ...window, date: "2026-02-30" }), /valid availability date/);
});

test("sorts manual arrivals and rejects empty, duplicate, overlapping or out-of-window lists", () => {
  const arrivalMinutes = [690, 601, 631];
  assert.deepEqual(
    normalizeOfferedArrivalSchedule({ ...window, arrivalMinutes }).arrivalMinutes,
    [601, 631, 690],
  );
  assert.deepEqual(arrivalMinutes, [690, 601, 631]);

  for (const invalid of [[], [600, 600], [600, 629], [599], [691], [600.5]]) {
    assert.throws(() => normalizeOfferedArrivalSchedule({ ...window, arrivalMinutes: invalid }));
  }
});

test("rejects sessions at or across farm-local clock changes", () => {
  for (const [date, startMinute] of [
    ["2026-03-08", 110],
    ["2026-03-08", 130],
    ["2026-11-01", 65],
  ] as const) {
    const transition = { ...window, date, startMinute, endMinute: startMinute + 30 };
    assert.throws(() => generateArrivalMinutes(transition), /daylight saving/);
    assert.throws(() => normalizeOfferedArrivalSchedule({
      ...transition,
      arrivalMinutes: [startMinute],
    }), /daylight saving/);
  }
  assert.deepEqual(generateArrivalMinutes({ ...window, date: "2026-11-01" }), [600, 630, 660, 690]);
});
