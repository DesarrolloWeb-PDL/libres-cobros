# Archive report — eventos-pricing-services

**Status:** ARCHIVED — delivered to `master` (final merge `fa36626`), verified, archived 2026-12-13.

## What shipped

Itemized per-service pricing for the one-off events line ("Presupuesto por evento"): one quote per event bundling ticketing (base + per-ticket), POS users and equipment rental (connectivity included in the equipment rental, never priced separately), with the quote's line items replacing the revenue commission as the platform fee source at settlement.

## Delivery record (8 PRs, stacked-to-main, all merged)

| PR | Content | Merge |
|---|---|---|
| #49 | OpenSpec artifacts (proposal, design, specs, tasks) | docs |
| #48 | PR1 — `EventQuote`/`EventQuoteLine`/`EventQuoteLineKind` schema + migration + flag helpers | `3cc3181` |
| #50 | PR2 — `computeQuotePlatformFee` + `QUOTE_MISSING`/`QUOTE_INVALID` | `1a3aed7` |
| #51 | PR3 — flag read point, `lockEventRow` (D5), route 409 mapping | `959a07d` |
| #52 | PR4 — quote API `GET/PUT` (maintainer-approved `size:exception`, 986 lines) | merged |
| #53 | PR5 — `EventQuotePanel` (maintainer-approved `size:exception`, 449 lines) | merged |
| #54 | PR6 — flag-driven page swap + site-config registration + verification sweep | `110cb71` |
| #56 | Post-verify fix F-1 (quote PUT TOCTOU) | `fa36626` |

Chain issue: #47 (closed). Follow-up issue: #55 (closed by #56).

## Verification (final)

- Full suite: **939 passed / 5 skipped**; `tsc --noEmit` clean; `eslint` clean; `npm run build` green.
- SDD verify (`verify-report.md`): 16 requirements verified; 1 CRITICAL (F-1, quote PUT TOCTOU) found, fixed in #56 and rechecked PASS. Overall: **PASS with tracked follow-ups**.
- Isolation sweep: zero FKs `Event*` -> `Member|Plan|Fee|Payment`; zero `Float`; `computePlatformFee` and the contract route byte-identical (flag-OFF rollback proven); no recurring-report references; no stored totals.

## Locked decisions (from the proposal)

One `EventQuote` per event (`eventId @unique`); exactly four line kinds (`TICKETING_BASE`, `TICKETING_PER_TICKET` with quantity derived at settlement from `ticketsIssued`, `POS_USER`, `EQUIPMENT`); operator-entered unit prices (no price table); `platformFee = Σ (quantity × unitAmount)` in `Decimal`; `revenue` informational only; collection off-platform; `EventContract` stays deprecated-but-intact; platform flag `event_quote_pricing_enabled` (OFF by default) is the rollback switch.

## Outstanding (not blocking)

- **Rollout (maintainer actions, see `apply-progress.md` §6.3):** ship OFF → operators pre-enter quotes → flip `event_quote_pricing_enabled` in platform settings → settle one event end-to-end → verify 409 `QUOTE_MISSING`/`QUOTE_LOCKED` → flip OFF to confirm rollback.
- Tracked follow-ups: W-1 (revenue-informational comparison test), S-1 (route-level CONNECTIVITY rejection test), S-3 (string-decimal transport), and the known separate gap (organizer creation UI).

## Artifacts

`openspec/changes/eventos-pricing-services/`: `proposal.md`, `design.md`, `specs/{event-pricing,event-settlement,event-management}/spec.md`, `tasks.md`, `apply-progress.md`, `verify-report.md`, `archive-report.md`.
