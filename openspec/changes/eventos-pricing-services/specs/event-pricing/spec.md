# Event Pricing Specification

## Purpose

The per-event quote ("Presupuesto por evento"): a single itemized quote per event bundling online ticketing (base fee + per-ticket fee), POS users, and equipment rental (the POS PC and the "tiqueadoras"), with connectivity included in the equipment rental and never priced as its own line. Amounts are operator-entered per quote and collection stays off-platform. This capability defines what a quote contains, how its lines are validated and stored, and when it may change.

## Requirements

### Requirement: One quote per event

Each event SHALL hold exactly one quote (`EventQuote.eventId @unique`). The quote SHALL bundle ticketing + POS + equipment services and SHALL be the single pricing artifact for that event. Saving a quote SHALL replace that event's lines, never create a second quote row.
_(Traces to: proposal decision 1; design D1.)_

#### Scenario: Re-saving keeps a single quote

- GIVEN an event with a saved quote of four lines
- WHEN the operator saves the quote again with three lines
- THEN the event SHALL still have exactly one quote row
- AND its stored lines SHALL be exactly the three posted lines.

#### Scenario: Quotes never cross events

- GIVEN two events of the same organizer, each with its own quote
- WHEN either event's quote is read
- THEN only that event's lines SHALL be returned.

### Requirement: Exactly four line kinds, connectivity never priced

A quote line kind SHALL be one of exactly `TICKETING_BASE`, `TICKETING_PER_TICKET`, `POS_USER`, `EQUIPMENT`; no fifth kind SHALL exist. Connectivity SHALL never be a priced line kind: it is included in the `EQUIPMENT` rental and MAY appear only as line description text. Any other kind SHALL be rejected with 400 `VALIDATION_ERROR` and a Spanish validation detail, with nothing written.
_(Traces to: proposal decision 2; design D1, D2.)_

#### Scenario: Unknown kind rejected

- GIVEN a quote PUT posting a line with kind `CONNECTIVITY`
- WHEN the payload is validated
- THEN the request SHALL fail with 400 `VALIDATION_ERROR`
- AND no line SHALL be stored.

#### Scenario: Connectivity only as description

- GIVEN an `EQUIPMENT` line whose description mentions connectivity (e.g. the "tiqueadoras" rental includes it)
- WHEN the quote is saved
- THEN the line SHALL be stored as `EQUIPMENT`
- AND connectivity SHALL NOT be representable anywhere as a priced kind.

### Requirement: Operator-entered amounts and quantities

Unit prices SHALL be operator-entered per quote; there SHALL be no hardcoded price table and no global pricing policy. `TICKETING_BASE` quantity SHALL be `1` (or omitted and stored as `1`); `POS_USER` and `EQUIPMENT` quantities SHALL be operator-entered integers ≥ 1; the `TICKETING_PER_TICKET` quantity SHALL NOT be accepted from the client — it is stored as the placeholder `0` and derived from `ticketsIssued` at settlement. Every `unitAmount` SHALL be required and ≥ 0, and a quote SHALL carry at least one line.
_(Traces to: proposal decisions 3 and 4; design D2.)_

#### Scenario: Base quantity other than one rejected

- GIVEN a PUT posting a `TICKETING_BASE` line with quantity 2
- WHEN the payload is validated
- THEN the request SHALL fail with 400 `VALIDATION_ERROR`.

#### Scenario: Per-ticket quantity is not client-controllable

- GIVEN a PUT posting a `TICKETING_PER_TICKET` line with quantity 99
- WHEN the quote is stored
- THEN the stored quantity SHALL be the placeholder `0`
- AND settlement SHALL later bill the event's actual `ticketsIssued` count, not 99.

#### Scenario: Free services are legal

- GIVEN a line with `unitAmount` 0
- WHEN the quote is saved and settled
- THEN it SHALL be accepted and contribute 0 to the fee.

### Requirement: Server-authoritative line math

The server SHALL store only `kind`, `description`, `quantity`, and `unitAmount` per line. Line totals and quote totals SHALL NOT be persisted, and any client-posted `total` or `lineTotal` SHALL be ignored (stripped by schema validation). Every line total SHALL be recomputed server-side as `quantity × unitAmount` in `Decimal` at settlement; no client-supplied total SHALL ever be accepted or echoed as authoritative, and no float arithmetic SHALL touch quote amounts.
_(Traces to: proposal Approach; design D2, D3.)_

#### Scenario: Tampered total is ignored

- GIVEN a PUT whose lines carry `total: 1` alongside a `unitAmount` of 30000
- WHEN the quote is stored and later settled
- THEN neither the stored quote nor the API response SHALL contain a total field
- AND the fee SHALL be computed from `quantity × unitAmount`, not from the posted total.

### Requirement: Multiple equipment lines

The schema SHALL NOT constrain line uniqueness by kind: several `EQUIPMENT` lines SHALL be storable in one quote (the POS PC and the "tiqueadoras" priced separately). The admin panel SHALL offer extra equipment rows ("Agregar equipo").
_(Traces to: proposal decision 2; design D1.)_

#### Scenario: Two equipment lines priced separately

- GIVEN a quote with one `EQUIPMENT` line for the POS PC and one for the "tiqueadoras"
- WHEN the quote is saved
- THEN both lines SHALL be persisted
- AND both SHALL contribute to the settlement fee.

### Requirement: Quote editable until settlement

The quote SHALL be editable in every event status before `SETTLED` (including `CLOSED`). Once the event is `SETTLED`, a quote PUT SHALL be rejected with 409 `QUOTE_LOCKED`, the Spanish message *"El presupuesto no puede modificarse porque el evento ya está liquidado"* (title *"Presupuesto bloqueado"*), and nothing written. Concurrent quote edits and settlement SHALL be serialized by an event-row lock so an edit can never change a settled event's recorded fee.
_(Traces to: proposal decision 7; design D5, D6, D8.)_

#### Scenario: Edit after settlement rejected

- GIVEN an event in `SETTLED`
- WHEN the operator saves its quote
- THEN the request SHALL fail with 409 `QUOTE_LOCKED`
- AND the stored quote SHALL remain unchanged.

#### Scenario: Edit while closed is allowed

- GIVEN an event in `CLOSED`
- WHEN the operator saves its quote
- THEN the save SHALL succeed, because the quote is finalized before running settlement.

#### Scenario: Concurrent edit versus settlement

- GIVEN a quote PUT racing an in-flight settlement, both contending on the event-row lock
- WHEN the lock is granted
- THEN if settlement commits first the PUT SHALL be rejected with `QUOTE_LOCKED`, and if the PUT commits first settlement SHALL compute its fee from the committed lines.

### Requirement: Quote data-model isolation

`EventQuote` and `EventQuoteLine` SHALL be additive `Event*`-prefixed models; every money column SHALL be typed `Decimal` (no `Float`); `EventQuoteLine` rows SHALL cascade-delete with their quote; and neither model SHALL have any foreign key to `Member`, `Plan`, `Fee`, or `Payment`. The existing `EventContract` SHALL remain in the schema untouched (additive-only rollback).
_(Traces to: proposal Scope guardrails and decision 9; design D1.)_

#### Scenario: Zero foreign keys to recurring entities

- GIVEN the two new quote models
- WHEN they are inspected for relations to `Member`, `Plan`, `Fee`, or `Payment`
- THEN no such foreign key SHALL exist.

#### Scenario: No float money

- GIVEN the new schema diff
- WHEN it is inspected for `Float`
- THEN none SHALL be present on any quote money column.
