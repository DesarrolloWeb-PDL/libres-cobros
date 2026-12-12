# Delta for Event Settlement

## MODIFIED Requirements

### Requirement: Contract fee computed for all three fee modes

Settlement SHALL compute the platform fee from the event contract for every mode — `FIXED` pays the agreed fixed amount, `PERCENTAGE` pays the agreed percentage of event revenue, `MIXED` combines both — **only while the platform flag `event_quote_pricing_enabled` is OFF (or its row is absent)**, exactly as before this change: `computePlatformFee(contract, revenue)` byte-for-byte, all computations in `Decimal`. While the flag is ON, the contract SHALL NOT be read for the fee. The fee remains defined per contract with the contractor; no global pricing policy applies in either state.
(Previously: the contract was unconditionally the settlement fee source.)
_(Traces to: proposal decision 5 and Rollback Plan; design D3, D4.)_

#### Scenario: Percentage fee unchanged with flag OFF

- GIVEN flag OFF, a contract with fee mode `PERCENTAGE` at 10% and event revenue of 1,000,000
- WHEN settlement runs
- THEN the platform fee SHALL be exactly 100,000 with no precision loss.

#### Scenario: Absent flag row is OFF (fail-closed)

- GIVEN no `event_quote_pricing_enabled` row in `SiteConfig`
- WHEN settlement runs
- THEN the contract path SHALL be used.

#### Scenario: Flag ON ignores the contract

- GIVEN flag ON and an event contract with fee mode `FIXED` at 50,000
- WHEN settlement runs
- THEN the contract SHALL NOT be read for the fee
- AND the fee SHALL come from the quote lines.

## ADDED Requirements

### Requirement: Quote-based platform fee when the pricing flag is ON

While `event_quote_pricing_enabled` is ON, settlement SHALL compute `platformFee = Σ (quantity × unitAmount)` over the event's quote lines in exact `Decimal` (multiplication per line, addition across lines — no division, no percentage, no float conversion). For `TICKETING_PER_TICKET` lines the quantity SHALL be substituted with the event's `ticketsIssued` — the same event-scoped issued-ticket count settlement already computes — overriding the stored `0` placeholder. `revenue` SHALL still be computed and stored on `EventSettlement`, but as an informational total only: it SHALL never multiply into the fee. The existing `EventSettlement` insert (`eventId @unique`) and the `CLOSED → SETTLED` transition SHALL be unchanged.
_(Traces to: proposal decisions 4 and 5; design D3.)_

#### Scenario: Four-kind sum is exact

- GIVEN flag ON with lines: `TICKETING_BASE` 1 × 30000, `TICKETING_PER_TICKET` (stored quantity 0) × 1500.50, `POS_USER` 2 × 20000, `EQUIPMENT` 3 × 15000, and `ticketsIssued` = 37
- WHEN settlement runs
- THEN the platform fee SHALL be exactly 170,518.50 (asserted via its `Decimal` string, never via floating-point comparison).

#### Scenario: Derived quantity replaces the stored placeholder

- GIVEN a `TICKETING_PER_TICKET` line stored with quantity 0 and an event with 37 issued tickets
- WHEN settlement runs
- THEN that line SHALL bill 37 units, not 0.

#### Scenario: Revenue is informational only

- GIVEN identical quote lines and `ticketsIssued`
- WHEN settlement runs on revenue of 1,000,000 and later (hypothetically) on revenue of 900,000
- THEN the platform fee SHALL be the same in both runs
- AND each `EventSettlement` SHALL store its own `revenue` as a reported total.

#### Scenario: Zero-fee quote is legal

- GIVEN a valid quote whose lines are all `unitAmount` 0
- WHEN settlement runs
- THEN the fee SHALL be 0 and settlement SHALL succeed (surfaced in the report, never blocked).

### Requirement: Missing or invalid quote blocks settlement

While the flag is ON, settlement SHALL reject an event with no `EventQuote` with 409 `QUOTE_MISSING` and the Spanish message *"El evento no tiene presupuesto para calcular la comisión"* (title *"Presupuesto faltante"*), mirroring `CONTRACT_MISSING`. A quote that is unusable — empty line set, unknown kind, negative `unitAmount`, or `quantity < 1` on any non-per-ticket kind — SHALL be rejected with 409 `QUOTE_INVALID` and the Spanish message *"El presupuesto no define importes válidos para calcular la comisión"* (title *"Presupuesto inválido"*), mirroring `CONTRACT_INVALID`. Both SHALL roll back with the transaction with nothing written, and settlement SHALL never invent a default fee. With the flag OFF, the `CONTRACT_MISSING` / `CONTRACT_INVALID` codes and messages SHALL remain byte-for-byte unchanged.
_(Traces to: proposal decision 8; design D3, D8.)_

#### Scenario: Missing quote leaves no partial state

- GIVEN flag ON and an event in `CLOSED` with no quote
- WHEN settlement is requested
- THEN the request SHALL fail with 409 `QUOTE_MISSING`
- AND no `EventSettlement` row SHALL be created
- AND the event SHALL remain `CLOSED`.

#### Scenario: Invalid quote rolled back

- GIVEN flag ON and a quote containing a negative `unitAmount`
- WHEN settlement is requested
- THEN the request SHALL fail with 409 `QUOTE_INVALID`
- AND nothing SHALL be written.

### Requirement: Settlement snapshot serialized against quote edits

Settlement SHALL take a row lock on the event (`SELECT id FROM "Event" WHERE id = ? FOR UPDATE`) as the first statement inside its existing transaction, before reading the quote, and SHALL snapshot the computed fee into the idempotent `EventSettlement` (`eventId @unique`). A quote PUT racing settlement SHALL block on the same lock: settlement-first commits the fee and rejects the later edit with `QUOTE_LOCKED`; edit-first lets settlement compute from the committed lines. Already-created `EventSettlement` rows SHALL never change when the quote or the flag changes afterwards.
_(Traces to: proposal decisions 7 and 9; design D5.)_

#### Scenario: Settlement locks before reading the quote

- GIVEN flag ON and a settlement run
- WHEN the transaction starts
- THEN the event-row lock SHALL be taken before any quote or total is read.

#### Scenario: Snapshot survives later edits and flag toggles

- GIVEN an event settled with a quote-based fee of 170,518.50
- WHEN the operator later edits the quote (rejected: `QUOTE_LOCKED`) or the flag is toggled OFF
- THEN the stored `EventSettlement.platformFee` SHALL remain 170,518.50.

### Requirement: Quote fees respect the recurring-money boundary

Quote-derived fees SHALL observe the same isolation as contract fees: event amounts MUST NOT appear in `MonthlyClosing`, `Commission`, morosidad reports, or KPIs, and the quote models SHALL carry zero foreign keys to `Member`, `Plan`, `Fee`, or `Payment`.
_(Traces to: proposal Scope (isolation guardrails); design Context constraints.)_

#### Scenario: Reporting unchanged under quote pricing

- GIVEN a settled event whose fee came from quote lines
- WHEN monthly closing, commissions, morosidad, and KPIs are computed
- THEN no event-derived amount SHALL appear in any of them.
