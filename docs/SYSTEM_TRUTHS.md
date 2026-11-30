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

During isolated integration tests, one test-only switch enables offered-arrival
submission and offer checks at acceptance together. Hosted operation retains
the legacy path until a separately approved cutover.

Before cutover, inventory future legacy windows in farm-local dates and have
the owner choose the arrivals and session duration for each date, or explicitly
block it. Apply those reviewed choices during a coordinated cutover while
legacy writes and submissions are paused. Verify that every future legacy date
has been reconciled before opening the new flow. Acceptance of a changed offer
requires restoring the requested arrival and duration, or declining and asking
the guest to submit a new request. Existing accepted sessions retain their
saved intervals and payment state.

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
