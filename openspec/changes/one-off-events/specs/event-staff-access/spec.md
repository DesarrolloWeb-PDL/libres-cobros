# Event Staff Access Specification

## Purpose

Temporary, event-scoped access for event staff: a separate `EventStaff` model with roles `PUERTA | CAJA | CANTINA`, PIN authentication built on the proven SHA-256 hash + expiry + attempt-counter pattern, and short-lived sessions. This capability guarantees that event staff can reach only their own event's screens — never member, fee, or institution-administration data — while the existing `AdminRole` enum remains untouched.

## Requirements

### Requirement: Temporary event-scoped roles

Event staff access SHALL be modeled as `EventStaff` with roles `PUERTA | CAJA | CANTINA`, scoped to exactly one event and valid only for a limited time. The `AdminRole` enum MUST NOT be modified.

#### Scenario: Staff member assigned to one event

- GIVEN an `EventStaff` record with role `PUERTA`
- WHEN it is created
- THEN it SHALL reference exactly one event
- AND it SHALL grant no access to any other event.

#### Scenario: AdminRole untouched

- GIVEN the existing `AdminRole` enum
- WHEN this change is applied
- THEN no value SHALL be added to, removed from, or altered in that enum.

#### Scenario: Temporary assignment expires

- GIVEN an `EventStaff` assignment whose validity period has ended
- WHEN authentication is attempted
- THEN the login SHALL be rejected.

### Requirement: PIN authentication with hash, expiry, and attempt counter

Staff SHALL authenticate with a PIN stored as a SHA-256 hash, guarded by an expiry and an attempt counter. Plaintext PINs MUST NOT be stored, and an exceeded attempt counter MUST lock the attempt.

#### Scenario: Correct PIN within attempts

- GIVEN a staff member with a valid unexpired PIN hash and an attempt counter below the limit
- WHEN the correct PIN is submitted
- THEN authentication SHALL succeed.

#### Scenario: Exceeded attempt counter locks access

- GIVEN a staff member whose attempt counter has reached the limit
- WHEN any PIN is submitted
- THEN authentication SHALL be rejected
- AND no further attempts SHALL be accepted until the lock condition clears.

#### Scenario: Expired credential rejected

- GIVEN a stored PIN credential past its expiry
- WHEN login is attempted
- THEN authentication SHALL be rejected.

#### Scenario: PIN stored hashed

- GIVEN the staff credential record
- WHEN it is inspected
- THEN it SHALL contain only a SHA-256 hash, expiry, and attempt counter
- AND no plaintext PIN SHALL be present.

### Requirement: Short-lived sessions

Staff sessions SHALL be short-lived and event-scoped. A session MUST expire automatically and MUST NOT outlive the event assignment it was issued for.

#### Scenario: Session expires

- GIVEN an authenticated staff session past its TTL
- WHEN a protected request is made
- THEN the session SHALL be rejected
- AND re-authentication SHALL be required.

#### Scenario: Session bound to its assignment

- GIVEN a staff assignment that is revoked before the session TTL elapses
- WHEN the session is used
- THEN the request SHALL be rejected.

### Requirement: Hard isolation from member, fee, and institution data

Event staff MUST NOT reach member, fee, or institution-administration data through any event route. The event guard SHALL be event-scoped, mirroring the shape of the existing access guard without inheriting institution semantics, and event routes MUST NOT hang off member or admin-member endpoints.

#### Scenario: Door staff cannot read members

- GIVEN a user authenticated as event staff with role `PUERTA`
- WHEN they request any member-listing or member-detail endpoint
- THEN the request SHALL be denied.

#### Scenario: Cantina staff cannot read fees or closings

- GIVEN a user authenticated as event staff with role `CANTINA`
- WHEN they request fee, payment, or monthly-closing data
- THEN the request SHALL be denied.

#### Scenario: Event guard does not inherit institution semantics

- GIVEN the event-scoped guard applied to event routes
- WHEN it is inspected
- THEN it SHALL validate event staff context without consulting institution membership status or institution-admin roles.

#### Scenario: Staff screen scope

- GIVEN a staff session for event A
- WHEN the staff member requests screens for event B
- THEN access SHALL be denied.
