# Bowling Green Highlands — System Truths

## Purpose

This document defines the immutable operational truths of the Bowling Green Highlands system.

These truths exist to prevent:

- feature drift
- booking-platform sprawl
- unnecessary complexity
- operator confusion
- misleading system behavior

If implementation convenience conflicts with these truths:

> the truths win.

---

# Product Identity

Bowling Green Highlands is:

> a lightweight operational reservation and availability system for a working farm.

It is NOT:

- a generic booking platform
- a full event-management system
- a CMS-first product
- an enterprise scheduling platform

---

# Core Operational Truths

## Reservations are request-based

Reservations are requests until explicitly accepted by the operator.

The system must never imply automatic booking confirmation unless true.
No payment or submit action may be treated as booking confirmation.

---

## Operators control availability

Operator-controlled availability is the source of truth.

Public availability must always derive from operator availability state.
Unconfigured dates are unavailable by default.

---

## Blocked dates cannot be requested

Dates marked unavailable must not appear selectable publicly.

Public users must never be able to request blocked dates.

---

## Availability truth stays explicit

Availability state must be explicit and operator-owned.

The UI and backend must never infer hidden availability from unrelated actions.

---

## Date-level simplicity is intentional

The MVP uses one operator-controlled availability record per date. The current
reservation flow validates preferred times against legacy operating windows.
Those windows do not imply specific arrivals or a visit duration.

The explicit arrival model stores an operating window, one session duration,
and the arrival times the owner chooses to offer. Owners can enter times
individually or generate a list from their window. Generated arrivals are
spaced by the session duration by default, and owners can choose a longer
interval. Every session must fit within the window without overlapping
another offered session.

The public flow will use explicit offers after the integrated cutover.
Owners must configure dates they intend to offer. Blocked dates and dates
without configured offers will be unavailable in that flow. Offered arrivals
allow guests to submit requests. A request does not reserve capacity or confirm
a reservation. Accepted session intervals determine which offers conflict.

### Production cutover

The server enables explicit scheduling in Vercel Production only when
`VERCEL_ENV=production` and `BGH_PRODUCTION_PUBLIC_ARRIVALS=1`. A missing or
invalid flag leaves Production on the legacy path. Preview and isolated tests
use their own flags. The public form, submission, Admin availability writes,
and Admin acceptance share the same gate.

1. **Reconcile future availability.** Verify migration `0007` on the intended
   Production database and inventory available legacy windows from the current
   farm-local date onward. Record the original availability rows. For each
   legacy date, have the owner approve exact arrivals and a session duration
   or explicitly block the date. Preserve existing explicit schedules and
   reservation records. Operating-window length supplies no visit duration.
2. **Pause writes before conversion.** Pause public submissions, Admin
   availability writes, and Admin acceptance, including writes from older
   deployments that can reach the same database. If that pause cannot be
   verified, stop the cutover. Apply only the approved choices using shared
   schedule validation and date-scoped persistence. Verify zero unresolved
   future legacy windows and review dates with no arrival left after accepted
   overlaps are removed.
3. **Activate and verify.** With separate authorization, set the exact flag
   on the intended Production deployment while writes remain paused.
   Verify guest arrival choices, the rejection of legacy Admin publish
   payloads, and the treatment of changed pending requests before reopening
   writes. To accept a changed offer, restore the requested arrival and
   duration or decline and ask the guest to submit a new request.
4. **Roll back with writes paused.** Before the activated flow admits writes,
   reverse only the reconciliation changes using the recorded availability
   rows if returning to legacy mode. After the flow admits writes, preserve
   explicit schedules, reservation snapshots, and payment state. Prefer a
   verified build that supports explicit mode. Disabling the flag alone
   would hide converted schedules and restore legacy acceptance rules.

The system intentionally avoids:

- recurring scheduling
- drag-and-drop calendars
- advanced scheduling rules
- booking-platform behavior that increases operator complexity

---

# UX Truths

## One primary action per screen

Every screen should make the next action obvious within seconds.

Avoid competing actions and unnecessary decisions.

---

## Simplicity is more important than feature depth

Prefer:

- fewer controls
- fewer words
- fewer states
- fewer decisions

The system should feel calm and understandable immediately.

---

## The system should not require instruction

Users should understand:

- availability
- reservation requests
- operator actions

without training or explanation.

---

## Operator speed matters more than feature richness

Operators should be able to:

- view availability
- block/unblock dates
- review requests

within seconds.

---

## The UI must not pretend

The interface must never imply behavior that does not actually exist.

Avoid:

- fake persistence
- misleading confirmation states
- unsupported workflow implications
- placeholder operational language in production flows
- auto-booking behavior when the system is request-based

---

# Architecture Truths

## Structured systems over flexible systems

Prefer:

- constrained workflows
- structured content
- controlled inputs
- predictable behavior

Avoid:

- arbitrary builders
- highly dynamic systems
- speculative abstractions

---

## Shared truth layers are required

Public availability, operator availability, and reservation integrity must derive from shared system truth.

Avoid duplicated availability logic.
Do not split truth between frontend assumptions and backend persistence.

---

## MVP-first development is mandatory

Build only what is necessary to prove operational value.

Avoid premature:

- dashboards
- analytics
- automation
- CMS expansion
- account systems
- enterprise workflows

---

# Workflow Truths

## Every issue must be atomic

Issues should:

- solve one problem
- have clear operational value
- avoid mixed concerns

---

## Working behavior is more important than architectural elegance

Definition of done:

- behavior works
- user flow is clear
- trust is preserved
- regressions are avoided

---

## Regression protection matters

Critical operational flows must be protected with tests before complexity expands.

Especially:

- availability
- reservation integrity
- payment verification
- conflict prevention

---

# Final Truth

If a feature increases:

- confusion
- cognitive load
- operator hesitation
- workflow friction
- maintenance burden

without significantly improving operational value:

> it should not be added.
