# Event Cantina Specification

## Purpose

In-event cantina catalog and stock control: products and combos sold against atomic, database-guarded stock, and two redemption kinds — `ENTRY` and `DELIVERY` — where a `DELIVERY` redemption shows staff exactly what to hand over and records it. This capability guarantees that concurrent point-of-sale writes cannot oversell stock and that redemptions stay idempotent under the database constraint.

## Requirements

### Requirement: Product and combo catalog

An event SHALL have a cantina catalog of products and combos, scoped to that event instance. Each item SHALL carry a `Decimal` price; `Float` MUST NOT be used.

#### Scenario: Organizer adds a product

- GIVEN an event cantina catalog
- WHEN the organizer adds a product with a price
- THEN the product SHALL be stored with a `Decimal` price against that event only.

#### Scenario: Combo references catalog items

- GIVEN a combo composed of catalog items
- WHEN the combo is sold
- THEN its components SHALL be decremented from the same event's stock.

### Requirement: Atomic stock via conditional updateMany

Stock SHALL be moved exclusively through conditional `updateMany` operations with a `gte` guard. Arithmetic on stock values MUST NOT be performed in application code.

#### Scenario: Sale decrements stock atomically

- GIVEN a product with stock 5
- WHEN a sale attempts to decrement 2 units
- THEN a conditional update with `stock >= 2` SHALL apply the decrement
- AND the resulting stock SHALL be 3.

#### Scenario: Insufficient stock rejected by the guard

- GIVEN a product with stock 1
- WHEN a sale attempts to decrement 2 units
- THEN the conditional update SHALL match zero rows
- AND the sale SHALL fail
- AND the stock SHALL remain 1.

#### Scenario: Concurrent sales cannot oversell

- GIVEN a product with stock 1 and two concurrent sales of 1 unit
- WHEN both conditional updates run
- THEN exactly one SHALL match a row
- AND final stock SHALL be 0.

#### Scenario: No arithmetic in application code

- GIVEN the stock-movement code paths
- WHEN they are inspected for read-modify-write arithmetic on stock
- THEN none SHALL exist; only conditional `updateMany` with `gte` SHALL be used.

### Requirement: DELIVERY redemption shows exactly what to hand over

The system SHALL support redemption kinds `ENTRY` and `DELIVERY`. A `DELIVERY` redemption MUST display to staff the exact items and quantities to hand over and MUST record the redemption.

#### Scenario: Staff sees the delivery contents

- GIVEN a cantina order with a `DELIVERY` redemption
- WHEN staff open the redemption
- THEN the screen SHALL show each item and its exact quantity to hand over.

#### Scenario: Delivery is recorded

- GIVEN a `DELIVERY` redemption shown to staff
- WHEN staff confirm handover
- THEN the redemption SHALL be recorded against the token
- AND the delivered stock SHALL be decremented atomically.

#### Scenario: ENTRY kind is distinct

- GIVEN a token with an `ENTRY` redemption
- WHEN it is validated at entry
- THEN it SHALL be handled as entry only
- AND it MUST NOT satisfy a `DELIVERY` redemption of the same token.

### Requirement: Redemption idempotency enforced by the database

Cantina redemptions SHALL be recorded with a `@@unique([token, kind])` constraint inside a transaction. The database constraint — not application logic — is the defense against double use, including two POS stations redeeming the same token simultaneously.

#### Scenario: Double delivery rejected by constraint

- GIVEN a token being delivered at two stations at the same instant
- WHEN both transactions insert the redemption
- THEN exactly one SHALL commit
- AND the other SHALL fail on the `@@unique([token, kind])` constraint.

#### Scenario: Same token, different kinds both allowed

- GIVEN a token with a completed `ENTRY` redemption
- WHEN a `DELIVERY` redemption for that same token is attempted
- THEN it SHALL be allowed, because the unique key is per `kind`.

### Requirement: Cantina requires connectivity

Stock movements and redemptions MUST require connectivity; there SHALL be no offline POS queue or conflict reconciliation.

#### Scenario: POS sale without connectivity

- GIVEN a POS station that cannot reach the server
- WHEN a sale is attempted
- THEN the sale SHALL fail
- AND no stock change SHALL be recorded locally.

### Requirement: Shift and cash session lifecycle

The system SHALL support cash/shift sessions for in-event POS. A session SHALL be opened and closed by event staff holding role `CAJA`, scoped to exactly one event, and SHALL record the opening cash and the closing counted amount. A session MUST NOT span events and MUST NOT outlive its event.

#### Scenario: Opening a cash session

- GIVEN an event staff member with role `CAJA`
- WHEN they open a cash session
- THEN the session SHALL be bound to that event and that staff member
- AND it SHALL record the opening cash amount.

#### Scenario: Only CAJA operates a session

- GIVEN a staff member with role `PUERTA`
- WHEN they attempt to open, close, or count a cash session
- THEN the request SHALL be denied.

#### Scenario: Closing records the counted amount

- GIVEN an open cash session
- WHEN the `CAJA` staff member closes it with a counted amount
- THEN the session SHALL record the closing count and its timestamp
- AND it MUST NOT accept further sales.

#### Scenario: Session does not span events

- GIVEN a cash session opened for event A
- WHEN it is used against event B
- THEN the operation SHALL be rejected.
