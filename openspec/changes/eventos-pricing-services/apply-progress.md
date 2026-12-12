# Apply progress — eventos-pricing-services

## PR1 — Phase 1: Schema & flag foundation (feat/eventos-pricing-pr1-schema)

- [x] 1.1 `prisma/schema.prisma` — additive: enum `EventQuoteLineKind`, models `EventQuote` (`eventId @unique`) + `EventQuoteLine` (no stored total column; cascade delete). Zero FKs to Member/Plan/Fee/Payment. Money `Decimal(65,30)`.
- [x] 1.2 Migration `prisma/migrations/20261212171026_event_quote_pricing` (generated with `prisma migrate dev`); `prisma/seed.ts` ensures the single `event_quote_pricing_enabled` platform row, OFF by default, idempotent (operator value survives re-seed).
- [x] 1.3 `src/lib/eventos/gate-row.ts` — `ensurePlatformFlagRow(client, key)` extracted; `ensureEventsGateRow` thin wrapper (behavior unchanged); new `ensureEventQuotePricingGateRow` + `EVENT_QUOTE_PRICING_KEY`. Still free of `@/lib/db`.
- [x] Tests: `tests/unit/eventos-gate.test.ts` extended + new `tests/unit/eventos-quote-schema.test.ts` (26 tests green across both).
- [x] Verification: focused vitest 26/26, full suite 869 passed / 5 skipped, `tsc --noEmit` clean. **ESLint unavailable for this slice**: the `typescript@7` merge broke `typescript-eslint` (it rejects TS 7.0); a separate fix branch installs the official side-by-side aliases (`typescript` -> `@typescript/typescript6`, `@typescript/native` -> `typescript@7`). Lint will be re-run on this slice after that fix lands.

## Remaining (per tasks.md)

- PR2 Phase 2a: settlement fee math (`computeQuotePlatformFee`, `QUOTE_*` codes).
- PR3 Phase 2b: flag read point, event-row lock, route error mapping.
- PR4 Phase 3: quote API `GET/PUT /api/eventos/[id]/quote`.
- PR5 Phase 4a: `EventQuotePanel`.
- PR6 Phase 4b+5+6: detail-page wiring, site-config flag registration, verification & regression sweep.
