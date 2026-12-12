# Apply progress — eventos-pricing-services

## PR1 — Phase 1: Schema & flag foundation (feat/eventos-pricing-pr1-schema)

- [x] 1.1 `prisma/schema.prisma` — additive: enum `EventQuoteLineKind`, models `EventQuote` (`eventId @unique`) + `EventQuoteLine` (no stored total column; cascade delete). Zero FKs to Member/Plan/Fee/Payment. Money `Decimal(65,30)`.
- [x] 1.2 Migration `prisma/migrations/20261212171026_event_quote_pricing` (generated with `prisma migrate dev`); `prisma/seed.ts` ensures the single `event_quote_pricing_enabled` platform row, OFF by default, idempotent (operator value survives re-seed).
- [x] 1.3 `src/lib/eventos/gate-row.ts` — `ensurePlatformFlagRow(client, key)` extracted; `ensureEventsGateRow` thin wrapper (behavior unchanged); new `ensureEventQuotePricingGateRow` + `EVENT_QUOTE_PRICING_KEY`. Still free of `@/lib/db`.
- [x] Tests: `tests/unit/eventos-gate.test.ts` extended + new `tests/unit/eventos-quote-schema.test.ts` (26 tests green across both).
- [x] Verification: focused vitest 26/26, `tsc --noEmit` clean. (Full-suite figure on the PR1 note was stale at 869 — the correct clean-tree baseline after PR1 landed is **882 passed / 5 skipped**.) **ESLint unavailable for this slice**: the `typescript@7` merge broke `typescript-eslint` (it rejects TS 7.0); a separate fix branch installs the official side-by-side aliases (`typescript` -> `@typescript/typescript6`, `@typescript/native` -> `typescript@7`). Lint was re-run clean on this slice after PR #46.

## PR2 — Phase 2a: Settlement fee math (feat/eventos-pricing-pr2-fee-math)

- [x] 2.1 `src/lib/eventos/settlement.ts` — `SettlementErrorCode` += `'QUOTE_MISSING' | 'QUOTE_INVALID'`; exported `QUOTE_ERROR_TEXT` with the D8 Spanish titles/messages verbatim (for the PR3 route mapping); pure `computeQuotePlatformFee(lines, ticketsIssued)` — per line `unitAmount.mul(effectiveQty)` summed with `.add` in `Prisma.Decimal` (`effectiveQty` = `ticketsIssued` on `TICKETING_PER_TICKET`, else `line.quantity`), `QUOTE_INVALID` on empty line set / unknown kind / negative `unitAmount` / `quantity < 1` on non-per-ticket kinds; absent quote row stays `QUOTE_MISSING` checked at the settlement call site (PR3). `computePlatformFee(contract, revenue)` byte-identical (diff shows no hunk inside it).
- [x] Tests: `tests/unit/eventos-settlement.test.ts` extended (11 pure tests) — four-kind sum exactly `170518.50` (via `toString()` `'170518.5'` + `toFixed(2)` + `eq`), `1500.50 × 37 = 55518.50` via Decimal strings, stored `0` placeholder overridden by `ticketsIssued`, multi-line exact sum (`2592.36`), `0.1`-style float traps (`0.3`), zero-fee quote legal (`0`), each of the four `QUOTE_INVALID` conditions rejected, D8 texts pinned.
- [x] Verification: focused `npx vitest run tests/unit/eventos-settlement.test.ts` 34/34; full `npx vitest run` 893 passed / 5 skipped (clean-tree baseline measured at 882 passed / 5 skipped — the 869 figure carried from PR1's progress note is stale; this slice adds exactly +11, zero failures); `npx tsc --noEmit` exit 0; `npx eslint` on both touched files exit 0.

## Remaining (per tasks.md)

- PR3 Phase 2b: flag read point, event-row lock, route error mapping.
- PR4 Phase 3: quote API `GET/PUT /api/eventos/[id]/quote`.
- PR5 Phase 4a: `EventQuotePanel`.
- PR6 Phase 4b+5+6: detail-page wiring, site-config flag registration, verification & regression sweep.
