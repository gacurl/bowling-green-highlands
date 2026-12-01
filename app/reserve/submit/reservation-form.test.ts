import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ArrivalSelection } from "../arrival-selection";
import { ReservationForm } from "../reservation-form";

const legacy = {
  offeredDates: null,
  legacyDates: [{ date: "2027-01-02", label: "January 2", window: "9:00 AM to 11:00 AM" }],
  preferredStepSeconds: 900,
};

test("ordinary POST fallback renders allowlisted field issues, links, and inline associations", () => {
  const markup = renderToStaticMarkup(createElement(ReservationForm, {
    ...legacy, initialError: "validation",
    initialFields: "guestEmail,phone,preferredTime,guestEmail,arrival,private-form-value",
  }));
  const form = markup.match(/<form[^>]+>/)?.[0] ?? "";
  assert.match(form, /method="post"/);
  assert.match(form, /action="\/reserve\/submit"/);
  assert.match(markup, /tabindex="-1" role="alert"/);
  for (const field of ["guestEmail", "phone", "preferredTime"]) {
    assert.equal((markup.match(new RegExp(`href="#${field}"`, "g")) ?? []).length, 1);
    const control = markup.match(new RegExp(`<input[^>]*id="${field}"[^>]*>`))?.[0] ?? "";
    assert.match(control, /aria-invalid="true"/);
    assert.match(control, new RegExp(`aria-describedby="[^"]*${field}-error"`));
    assert.match(markup, new RegExp(`id="${field}-error"`));
  }
  assert.match(markup, /aria-describedby="preferred-time-note preferredTime-error"/);
  assert.doesNotMatch(markup, /private-form-value|id="arrival-error"/);
});

test("date and arrival errors attach to labeled controls, with a single arrival submitted automatically", () => {
  const date = "2027-01-02";
  const arrivals = [{ label: "9:00 AM", value: "first" }, { label: "9:30 AM", value: "second" }];
  const render = (choices: typeof arrivals) => renderToStaticMarkup(createElement(ArrivalSelection, {
    dates: [{ date, label: "January 2", arrivals: choices }],
    selectedDate: date, onDateChange() {}, selectionVersion: 0,
    dateInvalid: true, arrivalInvalid: true,
  }));
  const multi = render(arrivals);
  assert.match(multi, /<label for="requestedDate"/);
  assert.match(multi, /<label for="arrival"/);
  assert.match(multi, /name="requestedDate"[^>]*aria-invalid="true" aria-describedby="requestedDate-error"/);
  assert.match(multi, /name="arrival"[^>]*aria-invalid="true" aria-describedby="arrival-error"/);

  const single = render(arrivals.slice(0, 1));
  assert.match(single, /<input type="hidden" name="arrival" value="first"/);
  assert.match(single, /aria-describedby="requestedDate-error arrival-error"/);
  assert.doesNotMatch(single, /<select[^>]*id="arrival"/);
});

test("saved-but-email-failed feedback blocks resubmission while availability remains recoverable", () => {
  const saved = renderToStaticMarkup(createElement(ReservationForm, { ...legacy, initialError: "delivery" }));
  assert.match(saved, /The request was saved, but the email could not be sent/);
  assert.match(saved, /<button type="submit" disabled/);

  const stale = renderToStaticMarkup(createElement(ReservationForm, { ...legacy, initialError: "arrival" }));
  assert.match(stale, /That arrival is no longer available/);
  assert.doesNotMatch(stale, /<button type="submit" disabled/);
});
