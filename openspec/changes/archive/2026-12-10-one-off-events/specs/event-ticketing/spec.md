# Event Ticketing Specification

## Purpose

Ticket definition and public sale for one-off events: ticket types with caps and per-order limits, a public checkout that reuses the existing Stripe and Mercado Pago libraries, and QR issuance as a signed HMAC token. This capability guarantees idempotent, double-use-safe redemption whose integrity rests on a database constraint, with all money represented as `Decimal` and no personal data in the QR payload.

## Requirements

### Requirement: Ticket types with caps and per-order limits

Events SHALL offer ticket types `GENERAL | ANTICIPADA | CORTESIA`, each with an optional quantity cap and an optional per-order purchase limit. Sales MUST NOT exceed a type's cap.

#### Scenario: Cap enforced at sale

- GIVEN a ticket type with a remaining cap of 1
- WHEN a buyer attempts to purchase 2 units
- THEN the purchase SHALL be rejected
- AND the cap SHALL NOT be exceeded.

#### Scenario: Per-order limit enforced

- GIVEN a ticket type with a per-order limit of 4
- WHEN a buyer adds 5 units to one order
- THEN the order SHALL be rejected.

#### Scenario: Concurrency cannot oversell

- GIVEN two concurrent purchases for a ticket type with 1 unit left
- WHEN both purchases commit
- THEN exactly one SHALL succeed
- AND total issued tickets SHALL NOT exceed the cap.

### Requirement: Money uses Decimal

All monetary values in ticketing models and computations MUST use `Decimal`; `Float` MUST NOT be used.

#### Scenario: Price stored as Decimal

- GIVEN a ticket type priced at 1500.50
- WHEN it is stored
- THEN the stored value SHALL be exact `Decimal`
- AND no floating-point rounding SHALL occur.

#### Scenario: Order total computed exactly

- GIVEN an order of 3 tickets at Decimal prices
- WHEN the total is computed
- THEN the result SHALL be a `Decimal` sum with no precision loss.

### Requirement: Public checkout reusing existing payment providers

The public checkout SHALL create its own event orders and reuse the existing `stripe.ts` and `mercadopago.ts` libraries for session and preference creation. The existing member checkout and webhook handlers MUST NOT be modified.

#### Scenario: Buyer pays with Mercado Pago

- GIVEN a public buyer with a completed order
- WHEN checkout creates a payment preference
- THEN the existing Mercado Pago library SHALL be used
- AND the member `Payment` model SHALL NOT receive a record.

#### Scenario: Existing checkout untouched

- GIVEN the existing `/api/checkout` and webhook handlers
- WHEN this change is applied
- THEN those files SHALL remain unmodified.

### Requirement: QR issuance as signed HMAC token

On confirmed purchase, the system SHALL issue a QR carrying a signed HMAC token with `ticketId`, `eventId`, and a nonce. The payload MUST contain no PII.

#### Scenario: Confirmed purchase issues a QR

- GIVEN an order confirmed as paid
- WHEN the ticket is issued
- THEN a QR SHALL be generated containing a validly signed token with `ticketId`, `eventId`, and a nonce.

#### Scenario: No PII in payload

- GIVEN the decoded content of any issued QR token
- WHEN it is inspected
- THEN it SHALL contain only `ticketId`, `eventId`, nonce, and the signature
- AND no buyer name, email, document, or phone SHALL be present.

#### Scenario: Tampered token rejected

- GIVEN a QR token whose payload was altered after signing
- WHEN the door validates it
- THEN HMAC verification SHALL fail
- AND the ticket SHALL NOT be redeemed.

### Requirement: Redemption idempotency enforced by the database

Each redemption SHALL be recorded with a `@@unique([token, kind])` constraint inside a transaction. The database constraint — not application logic — is the sole defense against double use, including two doors scanning the same ticket simultaneously.

#### Scenario: First scan succeeds

- GIVEN an unredeemed ticket token
- WHEN a door scans it
- THEN the redemption SHALL be inserted inside a transaction
- AND the scan SHALL succeed.

#### Scenario: Simultaneous second scan rejected by constraint

- GIVEN a ticket whose token is being redeemed at two doors at the same instant
- WHEN both transactions attempt the insert
- THEN exactly one SHALL commit
- AND the other SHALL fail on the `@@unique([token, kind])` constraint
- AND no application-level pre-check SHALL be relied upon as the defense.

#### Scenario: Retry after failed transaction is safe

- GIVEN a redemption transaction that rolled back
- WHEN the same token is scanned again
- THEN the scan SHALL succeed because no redemption row exists.

### Requirement: QR redemption validates event state and window

Redemption SHALL validate that the event is in a redeemable state and that the current time falls within the sale/redemption window before accepting the token.

#### Scenario: Scan outside redemption window

- GIVEN an event whose redemption window has not opened
- WHEN a valid QR is scanned
- THEN the redemption SHALL be rejected with a window error
- AND no redemption record SHALL be written.

#### Scenario: Scan after redemption is no longer allowed

- GIVEN an event in a state where redemption is no longer allowed (`SETTLED`, or a pre-sale state such as `DRAFT`)
- WHEN a valid QR is scanned
- THEN the redemption SHALL be rejected.

#### Scenario: Sales closed does not stop the door

- GIVEN an event whose status is `CLOSED` (sales ended) while its redemption window is still open
- WHEN a valid QR is scanned
- THEN the redemption SHALL be accepted.

### Requirement: Online-only ticketing

Ticket sales and redemption MUST require connectivity. There SHALL be no offline validation path for QR tokens.

#### Scenario: Door scan requires connectivity

- GIVEN a door device without connectivity
- WHEN staff attempt to scan a QR
- THEN the scan SHALL fail
- AND the ticket SHALL NOT be marked redeemed locally.
