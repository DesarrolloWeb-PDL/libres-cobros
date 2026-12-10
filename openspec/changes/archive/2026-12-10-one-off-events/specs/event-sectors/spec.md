# Event Sectors Specification

## Purpose

Definition of an event's physical layout — sectors, tables, and locations — with capacity accounting and TTL-bound reservations. This capability guarantees that seat and table occupancy can never exceed declared capacity under concurrent writes, and that abandoned holds release automatically when their time-to-live expires.

## Requirements

### Requirement: Sectors, tables, and locations

An event SHALL define its layout as sectors, tables, and locations, each bound to the event and each carrying its own capacity where applicable. Layout entities belong to exactly one event instance and MUST NOT be shared across events.

#### Scenario: Organizer defines a sector

- GIVEN an event in `DRAFT`
- WHEN the organizer creates a sector with capacity 120
- THEN the sector SHALL be stored against that event only.

#### Scenario: Layout is per-instance

- GIVEN two events of the same organizer
- WHEN a table is added to one event
- THEN the other event's layout SHALL be unaffected.

### Requirement: Capacity accounting

The system SHALL track occupancy per sector, table, or location against its declared capacity. A reservation or confirmed placement MUST NOT push occupancy above capacity.

#### Scenario: Placement within capacity

- GIVEN a table with capacity 8 and 7 occupied seats
- WHEN an eighth seat is reserved
- THEN occupancy SHALL become 8.

#### Scenario: Placement beyond capacity rejected

- GIVEN a table at full occupancy
- WHEN a further reservation is attempted
- THEN the reservation SHALL be rejected
- AND occupancy SHALL remain unchanged.

#### Scenario: Concurrency cannot oversell seats

- GIVEN two concurrent reservations for the last free seat of a sector
- WHEN both commits complete
- THEN exactly one SHALL succeed
- AND recorded occupancy SHALL NOT exceed capacity.

### Requirement: TTL-bound reservations release expired holds

Reservations SHALL carry a time-to-live. Expired holds MUST be released automatically so their capacity returns to the pool; a hold SHALL NOT occupy capacity forever.

#### Scenario: Hold expires and releases capacity

- GIVEN a seat reserved with a TTL that has elapsed
- WHEN expiry is evaluated
- THEN the hold SHALL be released
- AND the seat SHALL be available for new reservations.

#### Scenario: Hold redeemed before expiry

- GIVEN a seat reserved with a TTL still active
- WHEN the reservation is confirmed within the window
- THEN the hold SHALL convert to a confirmed placement
- AND TTL expiry SHALL NOT release it.

#### Scenario: Expired hold cannot block a new buyer

- GIVEN a table whose only free seat is held by an expired reservation
- WHEN a new buyer reserves that seat
- THEN the new reservation SHALL succeed
- AND the expired hold SHALL have been released beforehand.

### Requirement: Online-only seat operations

Seat and table operations MUST require connectivity; there SHALL be no offline hold queue or conflict reconciliation.

#### Scenario: Reservation attempt offline

- GIVEN a client that cannot reach the server
- WHEN a seat reservation is attempted
- THEN it SHALL fail
- AND no local hold SHALL be recorded.
