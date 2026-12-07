# Event Settlement Specification

## Purpose

Per-event closing that reconciles the full lifecycle of an event instance: tickets issued versus redeemed, cantina stock sold versus delivered, and the contract fee computed in the event's own fee mode (`FIXED | PERCENTAGE | MIXED`). This capability guarantees that event totals exist only inside `EventSettlement` and never surface in `MonthlyClosing`, `Commission`, morosidad reports, or KPIs.

## Requirements

### Requirement: Settlement runs per closed event

Settlement SHALL run for a single event instance after it reaches `CLOSED` and SHALL compute totals from that event's own records only. Settlement of one event MUST NOT read or write any other event's data.

#### Scenario: Closing a settled event

- GIVEN an event in `CLOSED`
- WHEN settlement runs
- THEN the event SHALL transition to `SETTLED`
- AND its totals SHALL be derived solely from that event's records.

#### Scenario: Settlement before closing rejected

- GIVEN an event in `ON_SALE`
- WHEN settlement is requested
- THEN the request SHALL be rejected.

### Requirement: Issued versus redeemed tickets

Settlement SHALL report tickets issued and tickets redeemed for the event, distinguishing unredeemed issued tickets.

#### Scenario: Reconciliation of ticket counts

- GIVEN an event with 100 issued tickets and 92 redemptions
- WHEN settlement runs
- THEN it SHALL report 100 issued, 92 redeemed, and 8 unredeemed issued tickets.

#### Scenario: Redemptions counted once

- GIVEN a ticket whose redemption is protected by `@@unique([token, kind])`
- WHEN settlement counts redemptions
- THEN that token SHALL contribute at most one redemption of each kind.

### Requirement: Stock sold versus delivered

Settlement SHALL reconcile cantina stock sold against stock delivered, reporting any difference.

#### Scenario: Sold equals delivered

- GIVEN an event where every sold item was delivered
- WHEN settlement runs
- THEN sold and delivered quantities SHALL match.

#### Scenario: Undelivered items reported

- GIVEN an event with 50 units sold and 47 delivered
- WHEN settlement runs
- THEN settlement SHALL report the 3-unit difference.

### Requirement: Contract fee computed for all three fee modes

Settlement SHALL compute the platform fee from the event contract for every mode: `FIXED` SHALL pay the agreed fixed amount, `PERCENTAGE` SHALL pay the agreed percentage of event revenue, and `MIXED` SHALL combine both. All computations SHALL use `Decimal`. The fee is defined per contract with the contractor; no global pricing policy applies.

#### Scenario: Fixed fee

- GIVEN a contract with fee mode `FIXED` and an agreed amount of 50,000
- WHEN settlement runs
- THEN the platform fee SHALL be exactly 50,000.

#### Scenario: Percentage fee

- GIVEN a contract with fee mode `PERCENTAGE` at 10% and event revenue of 1,000,000
- WHEN settlement runs
- THEN the platform fee SHALL be 100,000 with no precision loss.

#### Scenario: Mixed fee

- GIVEN a contract with fee mode `MIXED`, fixed amount 20,000 and 5% of revenue
- WHEN settlement runs on revenue of 400,000
- THEN the platform fee SHALL be 40,000.

### Requirement: Event totals excluded from recurring-money reporting

Event totals MUST NOT appear in `MonthlyClosing`, `Commission`, morosidad reports, or KPIs. This exclusion SHALL hold for every fee mode and every event state.

#### Scenario: MonthlyClosing unaffected

- GIVEN a settled event with revenue and platform fee
- WHEN the monthly closing for the event's month is generated
- THEN neither the event revenue nor the event fee SHALL appear in the closing.

#### Scenario: Commission unaffected

- GIVEN a settled event with a computed platform fee
- WHEN commission records are produced
- THEN no commission record SHALL be derived from event totals.

#### Scenario: Morosidad and KPIs unaffected

- GIVEN settled event totals
- WHEN morosidad reports and KPIs are computed
- THEN they SHALL NOT include any event-derived amount.

#### Scenario: Zero foreign keys preserve the boundary

- GIVEN the event settlement models
- WHEN they are inspected for relations to `Member`, `Plan`, `Fee`, or `Payment`
- THEN no such foreign key SHALL exist.

### Requirement: Cash arqueo reconciled at settlement

Settlement SHALL reconcile the counted cash from closed cash sessions against the event's own recorded POS sales, reporting any difference. Event cash MUST NOT be mixed with recurring-money collection.

#### Scenario: Counted cash matches recorded sales

- GIVEN an event whose closed cash sessions count exactly the recorded POS sales
- WHEN settlement runs
- THEN the reconciliation SHALL report no difference.

#### Scenario: Cash difference reported

- GIVEN an event where counted cash is 3,000 less than recorded POS sales
- WHEN settlement runs
- THEN settlement SHALL report the 3,000 difference.

#### Scenario: Open session blocks settlement

- GIVEN an event with at least one open cash session
- WHEN settlement is requested
- THEN settlement SHALL be rejected until every session is closed.
