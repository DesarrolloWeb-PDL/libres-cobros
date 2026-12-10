# Event Management Specification

## Purpose

Organizer-rooted catalog of one-off events: the `EventOrganizer` tenant root (optionally linked to a `Club`), event CRUD, the `DRAFT → PUBLISHED → ON_SALE → CLOSED → SETTLED` lifecycle, and the per-event one-off contract whose platform fee mode is agreed per contractor. This capability guarantees that the event domain runs as a parallel, isolated instance model with zero foreign keys to member, plan, fee, or payment data.

## Requirements

### Requirement: Organizer root with optional club link

Every event SHALL belong to exactly one `EventOrganizer` through a mandatory `Event.organizerId`. An organizer MAY carry an optional `clubId` link to an existing `Club`; that link SHALL be additive. Event routes MUST NOT query the `Club` table, read `Club.status`, or derive institution-login semantics (`active_institution_id`, `AdminRole`) from that link. The `clubId` value stored on the `EventOrganizer` row itself MAY be compared against the caller's `institutionId` solely to scope which organizers that session may manage, and SHALL NOT grant any other institution semantics.

#### Scenario: Standalone organizer creates an event

- GIVEN an `EventOrganizer` with no `clubId`
- WHEN the organizer creates an event
- THEN the event SHALL be created with that `organizerId`
- AND no link to any `Club` SHALL be required.

#### Scenario: Institution-linked organizer creates an event

- GIVEN an `EventOrganizer` with an optional `clubId` pointing to an existing `Club`
- WHEN the organizer creates an event
- THEN the event SHALL reference only the `EventOrganizer`
- AND the `clubId` link SHALL NOT grant event routes any institution-login semantics.

### Requirement: Event CRUD

Organizers SHALL be able to create, read, update, and delete events within their own organizer root. Event operations MUST NOT expose or require member, plan, fee, or payment data.

#### Scenario: Organizer reads only its own events

- GIVEN two organizers each with their own events
- WHEN one organizer lists events
- THEN only events whose `organizerId` matches that organizer SHALL be returned.

#### Scenario: Event creation requires no member data

- GIVEN an organizer creating an event
- WHEN the create request is validated
- THEN it SHALL succeed without any `Member`, `Fee`, or `Payment` reference.

### Requirement: Event lifecycle transitions

Events SHALL follow the lifecycle `DRAFT → PUBLISHED → ON_SALE → CLOSED → SETTLED`. Transitions SHALL be forward-only; skipping a state or moving backwards MUST NOT be allowed.

#### Scenario: Forward transition

- GIVEN an event in `DRAFT`
- WHEN the organizer publishes it
- THEN the event SHALL enter `PUBLISHED`.

#### Scenario: Backward transition rejected

- GIVEN an event in `CLOSED`
- WHEN a transition to `ON_SALE` is attempted
- THEN the transition SHALL be rejected
- AND the event SHALL remain in `CLOSED`.

#### Scenario: Settlement requires closed state

- GIVEN an event in `PUBLISHED`
- WHEN settlement is requested
- THEN the request SHALL be rejected until the event reaches `CLOSED`.

### Requirement: One-off contract with configurable fee mode

Each event SHALL carry its own one-off contract storing the platform fee mode as `FIXED | PERCENTAGE | MIXED`. The platform fee is defined per contract with the contractor; this change MUST NOT introduce any global platform pricing policy.

#### Scenario: Contract fixes the fee mode

- GIVEN an event whose contract with the contractor specifies `PERCENTAGE`
- WHEN the contract is stored
- THEN the event's fee mode SHALL be `PERCENTAGE`
- AND no default or global fee mode SHALL be applied.

#### Scenario: Fee mode drives settlement only

- GIVEN an event with fee mode `MIXED`
- WHEN the event is still open for sale
- THEN no fee SHALL be computed before settlement.

### Requirement: Independent event instances

Each event is an independent instance with its own dates, configuration, capacity, and closing. Contracts MAY repeat across events, but instances MUST share no state.

#### Scenario: Repeating contract, separate instances

- GIVEN two events produced from the same repeating contract
- WHEN one event's dates or capacity are changed
- THEN the other event's dates and capacity SHALL remain unchanged.

#### Scenario: Closing isolates instances

- GIVEN two events of the same organizer
- WHEN one event is settled
- THEN the other event's state and totals SHALL be unaffected.

### Requirement: Isolation from the recurring-money domain

Event models MUST have zero foreign keys to `Member`, `Plan`, `Fee`, or `Payment`, and event money MUST NOT feed `MonthlyClosing`, `Commission`, morosidad reports, or KPIs.

#### Scenario: No foreign keys to recurring entities

- GIVEN the event model definitions
- WHEN they are inspected for relations to `Member`, `Plan`, `Fee`, or `Payment`
- THEN no such foreign key SHALL exist.

#### Scenario: Club relation is additive only

- GIVEN the existing `Club` model
- WHEN this change is applied
- THEN the only alteration SHALL be one additive optional relation to `EventOrganizer`
- AND no existing `Club` column, index, or constraint SHALL be altered.

### Requirement: Online-only operation

The system MUST require connectivity for all event operations. There SHALL be no offline mode, no PWA queue, and no conflict reconciliation.

#### Scenario: Checkout without connectivity

- GIVEN a public buyer whose request cannot reach the server
- WHEN checkout is attempted
- THEN the operation SHALL fail
- AND no local queue or deferred submission SHALL be created.

#### Scenario: No reconciliation path

- GIVEN the event subsystem
- WHEN it is inspected for offline queues or conflict-reconciliation logic
- THEN none SHALL exist.

### Requirement: Platform feature gate

The whole event subsystem SHALL be gated by a platform-level `events_enabled` key in `SiteConfig` stored with `clubId = null`. While the gate is off, event navigation MUST be hidden, event routes MUST respond as not found, and event staff login MUST be rejected. Toggling the gate MUST NOT alter any existing behavior outside the event subsystem.

#### Scenario: Gate off hides the subsystem

- GIVEN `events_enabled` is off
- WHEN a user requests any event route or screen
- THEN the route SHALL respond as not found
- AND no event navigation SHALL be rendered.

#### Scenario: Gate off blocks staff login

- GIVEN `events_enabled` is off
- WHEN event staff submit credentials
- THEN authentication SHALL be rejected.

#### Scenario: Gate on restores event access

- GIVEN `events_enabled` is on
- WHEN an organizer requests event screens
- THEN access SHALL be granted according to their role.

#### Scenario: Gate changes nothing outside events

- GIVEN the gate toggling from on to off
- WHEN member fees, payments, closings, and emission are exercised
- THEN their behavior SHALL be unchanged.
