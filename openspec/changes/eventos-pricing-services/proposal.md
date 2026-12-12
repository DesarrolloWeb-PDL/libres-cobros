# Proposal: Itemized Per-Service Pricing for One-Off Events ("Presupuesto por evento")

## Intent

Today the events domain monetizes through ONE `EventContract` per event with `feeMode FIXED | PERCENTAGE | MIXED` over event revenue (sum of `PAID` orders across POS/Stripe/Mercado Pago), computed at settlement in `src/lib/eventos/settlement.ts`. The maintainer's approved model is not a revenue commission: each event is quoted as a single **"Presupuesto por evento"** bundling the event's services — online ticketing (base fee + per-ticket fee), POS users, and equipment rental (the POS PC and the ticket printers, **"tiqueadoras"**) — with connectivity included in the equipment rental. Amounts are entered by the operator per quote; collection stays off-platform per the contractor agreement. This change replaces the revenue-commission fee with an itemized quote whose line items become the platform fee at settlement.

## Locked Decisions

| # | Decision |
|---|----------|
| 1 | **One quote per event ("Presupuesto por evento").** Exactly one `EventQuote` row per event (`eventId @unique`), holding itemized `EventQuoteLine` rows. The quote bundles ticketing + POS + equipment and is billed together before or at event close. |
| 2 | **Four line kinds, no fifth:** `TICKETING_BASE` (flat fee for enabling online sales, quantity 1), `TICKETING_PER_TICKET` (unit price × tickets issued), `POS_USER` (unit price per POS user created — one user per point of sale — charged once per event), `EQUIPMENT` (per-unit rental of the POS PC and the "tiqueadoras"). **Connectivity is NOT a priced line kind** — it is included in the `EQUIPMENT` rental and may only appear as line description text. |
| 3 | **Unit prices and non-derived quantities are operator-entered per quote.** No hardcoded price table, no global pricing policy (consistent with one-off-events decision 4). |
| 4 | **The `TICKETING_PER_TICKET` quantity is derived at settlement** from the event's issued-ticket count (already computed as `ticketsIssued`) — it cannot be known when the quote is written. All other quantities are operator-entered. |
| 5 | **Settlement bases `platformFee` on the quote line items** — `Σ (quantity × unitAmount)` in `Decimal` — replacing the `FIXED/PERCENTAGE/MIXED` revenue commission. `revenue` is still computed and stored on `EventSettlement` as an informational total, but no longer multiplies into the fee. |
| 6 | **Collection stays off-platform.** The system computes and records the quote and the settlement fee; no gateway charge, no invoice, no ARCA emission — real charging follows the contractor agreement. |
| 7 | **Quote lifecycle:** editable until the event settles; settlement snapshots `platformFee` into the idempotent `EventSettlement` (`eventId @unique`), and quote edits are rejected once the event is `SETTLED`. |
| 8 | **A missing quote blocks settlement** with `QUOTE_MISSING` (409, Spanish domain message), mirroring today's `CONTRACT_MISSING` behavior. Settlement never invents a default fee. |
| 9 | **Additive schema only.** `EventContract` stays in the schema (deprecated, no longer read by settlement while the pricing flag is on) so rollback needs no destructive migration; dropping it is deferred to a later change. |

## Scope

### In Scope
- `EventQuote` + `EventQuoteLine` models (additive, `Event*`-prefixed, all money `Decimal`).
- Quote CRUD behind the existing event guard: `GET/PUT /api/eventos/[id]/quote` mirroring the contract route's shape (`requireOwnedEvent`, zod schema in `src/types/eventos.ts`, `apiSuccess/apiError`).
- Admin quote panel (operator enters unit prices and quantities; line kinds constrained by decision 2) replacing the contract panel's pricing role on the event detail screen.
- Settlement: `platformFee` = sum of quote line totals; `QUOTE_MISSING` / `QUOTE_INVALID` errors; per-ticket quantity derived from `ticketsIssued`.
- Platform `SiteConfig` flag `event_quote_pricing_enabled` (`clubId = null`, same pattern as `events_enabled`) switching the settlement fee source.
- Unit tests mirroring `tests/unit/eventos-settlement.test.ts` (fee math, missing quote, isolation, Decimal exactness).

### Out of Scope
- Automatic charge, payout, invoice, or ARCA emission for quotes — collection is off-platform by contract (decision 6).
- A hardcoded/global price catalog (decision 3).
- Changing the revenue definition, cash arqueo, ticket/cantina reconciliation, or any other settlement total — only the fee source changes.
- Removing `EventContract` or `EventContractFeeMode` from the schema (deferred; decision 9).
- Any foreign key `Event*` → `Member | Plan | Fee | Payment`, and any effect on `MonthlyClosing`, `Commission`, morosidad, or KPIs.
- Organizer creation UI (known separate gap; only `POST /api/eventos/organizers` exists today).

## Capabilities

### New Capabilities
- `event-pricing`: the per-event quote ("Presupuesto por evento") — one quote per event, the four line kinds, operator-entered unit prices, connectivity included in equipment rental (never priced separately), derived per-ticket quantity, edit-until-settlement rules.

### Modified Capabilities
- `event-settlement`: `platformFee` computed from quote line items instead of the contract's revenue commission; `QUOTE_MISSING` blocks settlement; `revenue` retained as an informational total only.
- `event-management`: the one-off contract requirement gives way to the quote as the pricing artifact; the contract panel is superseded by the quote panel (contract row kept, deprecated).

## Approach

Additive Prisma models `EventQuote` (`eventId @unique`) and `EventQuoteLine` (`kind`, `description`, `quantity Int`, `unitAmount Decimal`) plus enum `EventQuoteLineKind`. The quote endpoint clones the proven contract route pattern; validation enforces decision 2 (no connectivity kind; `TICKETING_BASE` quantity fixed at 1) and rejects client-supplied totals — the server recomputes every line total as `quantity × unitAmount` in `Decimal`, never trusting a posted total.

`settlement.ts` gains a quote-based fee path: when `event_quote_pricing_enabled` is ON it reads the event's quote lines, substitutes the derived `ticketsIssued` into `TICKETING_PER_TICKET`, and sums line totals; when OFF it keeps the current `computePlatformFee(contract, revenue)` path byte-for-byte, which is also the rollback. The existing transaction shape (compute → insert `EventSettlement` → `CLOSED → SETTLED`) and every other total stay untouched.

## Affected Areas

| Area | Impact |
|------|--------|
| `prisma/schema.prisma` | New — `EventQuote`, `EventQuoteLine`, `EventQuoteLineKind` (additive only) |
| `src/lib/eventos/settlement.ts` | Modified — quote-based `platformFee`, `QUOTE_MISSING`/`QUOTE_INVALID` errors |
| `src/types/eventos.ts` | Modified — quote zod schema (line kinds, Decimal amounts, no client totals) |
| `src/app/api/eventos/[id]/quote/route.ts` | New — quote GET/PUT (mirrors `contract/route.ts`) |
| `src/components/admin/eventos/EventQuotePanel.tsx` | New — replaces `EventContractPanel`'s pricing role |
| `src/app/admin/eventos/[id]/page.tsx` | Modified — render quote panel |
| `src/lib/eventos/gate.ts` / `gate-row.ts` | Modified — new platform flag `event_quote_pricing_enabled` |
| `tests/unit/eventos-settlement*.test.ts`, `eventos-admin-ui.test.tsx` | Modified/new — fee math, flag on/off, panel |
| `openspec/changes/eventos-pricing-services/specs/*` | New — deltas for `event-pricing`, `event-settlement`, `event-management` |

## Risks

| Risk | Likelihood | Mitigation |
|------|------------|------------|
| Events already holding an `EventContract` (FIXED/PERCENTAGE/MIXED) mid-flight need re-quoting | Med | Flag off by default; contract path intact while off; operator enters the quote before enabling |
| Quote edited after settlement would change the reported fee | Med | Settlement snapshots `platformFee`; quote edits rejected once `SETTLED` |
| Client posts a tampered line total | Med | Server recomputes `quantity × unitAmount` in `Decimal`; posted totals ignored |
| Dual fee paths (flag on/off) diverge | Med | Single read point in `computeSettlementTotals`; both paths covered by unit tests |
| Per-ticket fee drifts from actual tickets issued | Low | Quantity derived at settlement from the same `ticketsIssued` count already reconciled |
| Quote models leak toward club/members data | High (impact) | `Event*` prefix, zero FKs to `Member/Plan/Fee/Payment`, enforced and verified in review |
| `Float` money reused | Med | `Decimal` on every new money column; no app-side float arithmetic |

## Rollback Plan

Gate the fee-source switch behind the platform `SiteConfig` key `event_quote_pricing_enabled` (`clubId = null`, absent row = OFF): OFF restores the current contract-based `computePlatformFee` path exactly and hides the quote panel. Schema changes are additive-only — no existing table, column, index, or enum is altered, and `EventContract` remains readable — so rolling back the flag restores current behavior with no data migration.

## Dependencies

- Operator workflow to enter a "Presupuesto por evento" for open events before enabling the flag.
- Confirmation that previously signed `PERCENTAGE` contracts are re-quoted as line items (off-platform collection is unchanged).
- Existing Stripe/Mercado Pago credentials are irrelevant to this change (no gateway call is made).

## Success Criteria

- [ ] An operator creates one quote per event with the four line kinds; connectivity can never become a priced line.
- [ ] With the flag ON, settlement computes `platformFee = Σ (quantity × unitAmount)` with `TICKETING_PER_TICKET` using the event's actual issued-ticket count, exact in `Decimal`.
- [ ] An event without a quote is rejected at settlement with 409 `QUOTE_MISSING` and nothing written.
- [ ] Quote edits after `SETTLED` are rejected; `EventSettlement.platformFee` cannot drift after the fact.
- [ ] With the flag OFF, settlement behaves byte-for-byte as today (contract path regression-free).
- [ ] Zero foreign keys `Event*` → `Member|Plan|Fee|Payment`; no event amount reaches `MonthlyClosing`, `Commission`, morosidad, or KPIs.
- [ ] No real credentials, gateway calls, or money movement anywhere in tests (fictional testing only).
