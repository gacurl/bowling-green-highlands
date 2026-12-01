# Bowling Green Highlands — System Truths

## 1. Product and experience

Bowling Green Highlands is a lightweight reservation and availability system
for a working farm. Operators control availability and decide which requests
to accept. Keep the product focused on this work. Recurring scheduling,
drag-and-drop calendars, and advanced booking rules are outside the model.

The guest flow is `landing → reserve → confirmation`. Confirmation acknowledges
a submitted request. The interface must make the current state and next action
clear, including when a request is pending, accepted, or declined. Preserve one
primary action per screen, simple controls, and fast operator tasks. Follow the
UX lenses and guest and operator 30-second gates in [AGENTS.md](../AGENTS.md).

## 2. Reservation lifecycle and snapshots

- A successful submission persists a **pending** request before attempting email
  delivery. An email failure can leave a saved request. Pending requests do not
  consume capacity or block other requests.
- Only an operator can transition a pending request to **accepted** or
  **declined**. Submission, email delivery, and payment do not accept a request.
- A canonical session snapshot records the requested farm-local date and start
  minute, with the authoritative session duration when known. Explicit-mode
  submission captures the duration from the server-validated offer. Availability
  edits preserve the original request and its snapshot.
- A legacy request can carry a reliable date and start with no duration.
  Acceptance requires the operator to supply a valid duration explicitly.
  The system captures it only if acceptance succeeds. A request without a
  reliable date and start cannot be accepted. Decline remains available.

## 3. Availability and farm-local time

The operator owns one availability record per date. Unconfigured and blocked
dates are unavailable. Public choices, Admin scheduling, and server validation
derive from the same availability data.

| Implemented mode | Availability rule |
|---|---|
| Legacy | An available date has an operating window. A guest may request a preferred start under the legacy validation rules. A window supplies neither specific offered arrivals nor an authoritative session duration. |
| Explicit | An available date has an operating window, one session duration, and a saved list of offered arrivals. A date is requestable only when at least one valid offered session remains clear of accepted intervals. Legacy window-only writes cannot publish availability in this mode. |

Owners can enter arrivals manually or generate a list from the operating
window. Both methods use the same validation. Generation defaults to an
interval equal to the session duration and permits longer intervals. The saved
arrival list governs public choices. Sessions must be distinct, nonoverlapping,
and fully contained in the window. A session may finish exactly at End Time.
Replacing a legacy operating window in explicit mode requires owner
confirmation under the shared date lock.

Seasonal setup in explicit mode applies one schedule to the selected weekdays
in a bounded date range. It previews new, configured, and blocked dates before
saving and inserts schedules only for dates with no existing row. The save is
atomic and requires a fresh preview if a selected date changes classification.
Configured dates, individual overrides, blocks, and reservation records are
preserved. Owners edit existing dates individually.

Session dates and start minutes are farm-local wall-clock values in
`America/New_York`. Preserve the chosen local date and time through persistence
and display. End-of-day midnight is a finish boundary. Explicit offer validation
rejects ambiguous or nonexistent local session boundaries and sessions that
cross a daylight-saving offset change.

## 4. Submission, acceptance, and conflicts

- In explicit mode, the server verifies the signed selection of date, start,
  and shown duration. Under the shared date lock, it checks the current offer
  and accepted intervals again and saves the authoritative snapshot in the
  same transaction. A removed start, changed duration, or new accepted overlap
  makes an earlier selection stale.
- Acceptance rechecks accepted interval conflicts under the same date lock.
  In explicit mode, it also rechecks that the original request still matches
  the current offer. A changed offer is distinct from a conflict with an
  accepted session. Restore the original offer before accepting, or decline
  and ask the guest to submit a fresh request. Decline does not require a
  current offer or duration.
- The database protects accepted session snapshots and prevents overlapping
  accepted intervals on the same date. Adjacent intervals may share an end and
  start boundary. Scheduling changes never rewrite accepted sessions.
- Protect these invariants with focused regression coverage for availability,
  stale requests, conflict handling, reservation integrity, and payment
  verification. Follow [AGENTS.md](../AGENTS.md) for execution and evidence rules.

## 5. Payments

Stripe Checkout is implemented for eligible accepted, unpaid requests.
A signed Stripe webhook for the current Checkout Session can update payment
state after verification. A Checkout redirect supplies no proof of payment.
Acceptance and payment remain separate states.

Use the [Production deployment gate](production-deployment-gate.md) for
Stripe environment isolation, go-live approval, and hosted verification.
Implementation alone establishes neither live payment configuration nor
successful live payment verification.

## 6. Activation, reconciliation, and rollback

Explicit scheduling in Vercel Production requires both
`VERCEL_ENV=production` and `BGH_PRODUCTION_PUBLIC_ARRIVALS=1`. A missing or
invalid flag leaves Production on the legacy path. Preview and isolated tests
have independent gates. The public page, submission, Admin scheduling, and
Admin acceptance share the gate. These are implemented capabilities. Record the
deployed build, effective mode, and observed behavior separately in release
evidence.

1. **Inventory and reconcile.** Verify migration `0007` on the intended
   Production database. Inventory available legacy windows from the current
   farm-local date onward and record their original rows. Have the owner
   approve exact arrivals and a session duration for each date, or explicitly
   block it. Preserve existing explicit schedules, reservation records, and
   payment state. Never infer visit duration from a legacy window.
2. **Pause writes before conversion.** Pause public submissions, Admin
   availability writes, and Admin acceptance, including writes from older
   deployments that can reach the same database. Stop the cutover if the
   pause cannot be verified. Apply only approved choices using shared
   validation and date-scoped persistence. Verify zero unresolved future
   legacy windows and review dates with no arrivals left after accepted
   overlaps are removed.
3. **Activate and verify.** With separate authorization, enable the exact
   flag on the intended Production deployment while writes remain paused.
   Verify guest arrival choices, rejection of legacy Admin publishing, and
   the treatment of changed pending requests before reopening writes.
4. **Roll back with writes paused.** Before admitting writes in explicit mode,
   reverse only reconciliation changes using the recorded rows if returning to
   legacy mode. After explicit writes begin, preserve the saved schedules,
   reservation snapshots, and payment state. Prefer a verified build that
   supports explicit mode. Disabling the flag alone hides converted schedules
   and restores legacy acceptance rules.
