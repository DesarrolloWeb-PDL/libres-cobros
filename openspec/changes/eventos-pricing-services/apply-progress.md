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

## PR3 — Phase 2b: Flag read point, event-row lock, route error mapping (feat/eventos-pricing-pr3-flag-lock)

- [x] 2.2 `src/lib/eventos/settlement.ts` — `SettlementReadClient` += `siteConfig.findFirst` + `eventQuote.findUnique` (derived from `PrismaClient` via `Pick`, the `gate-row.ts` precedent — hand-written `Record<string, unknown>` args do not relate to Prisma's generic `SelectSubset`/`AtLeast` argument types); the ONE flag read lives inside `computeSettlementTotals` (explicit `clubId: null` + `EVENT_QUOTE_PRICING_KEY` from `gate-row.ts`, full `updatedAt desc, id desc` ordering, fail-closed: only trimmed case-insensitive `'true'` is ON) — flag ON reads the quote (`include: { lines: true }`), throws `QUOTE_MISSING` at the call site when no row exists, and `QUOTE_INVALID` propagates from `computeQuotePlatformFee`; the contract is NOT read for the fee on that path (`revenue` still computed and stored informationally); flag OFF/absent → `computePlatformFee(contract, revenue)` byte-for-byte. D5 lock: exported `lockEventRow(tx, eventId)` (`$queryRaw` tagged template, `SELECT id FROM "Event" WHERE id = ? FOR UPDATE`), invoked as the FIRST statement of the settlement transaction in the route, before any flag, quote, or total read. `src/app/api/eventos/[id]/settlement/route.ts` — `SettlementError` catch maps `QUOTE_MISSING` → 409 *"Presupuesto faltante"* / *"El evento no tiene presupuesto para calcular la comisión"* and `QUOTE_INVALID` → 409 *"Presupuesto inválido"* / *"El presupuesto no define importes válidos para calcular la comisión"* through `QUOTE_ERROR_TEXT` (fixes the PR2 leftover where `QUOTE_*` fell through to the `CONTRACT_INVALID` text); guards and transaction shape otherwise unchanged.
- [x] Tests: `tests/unit/eventos-settlement.test.ts` extended (+7, mocked-Prisma) — flag ON fee from quote lines with a contract present (contract `findUnique` never called; `1×30000 + 37×1500.50 = 85518.5` exact), `QUOTE_MISSING` 409 with `create` never called and no transition (event still `CLOSED`), `QUOTE_INVALID` 409 with nothing written, absent flag row → contract path (quote never read), non-`'true'` row → contract path (fail-closed both ways), exactly ONE `event_quote_pricing_enabled` read per settlement pinned to `clubId: null` (the guard's `events_enabled` read is a separate key), the fixture's second-event quote (`foreignNoise`) never leaks into either path, `$queryRaw` lock mocked and asserted issued once with `FOR UPDATE` for this event BEFORE the flag read, total reads, quote read, insert, and transition. The `siteConfig.findFirst` mock now dispatches per `where.key` so every pre-existing contract-path case passes unmodified. `tests/unit/eventos-settlement-isolation.test.ts` passes unchanged.
- [x] Verification: focused `npx vitest run tests/unit/eventos-settlement.test.ts tests/unit/eventos-settlement-isolation.test.ts` 45/45; full `npx vitest run` 900 passed / 5 skipped (baseline 893 after PR2, +7 new, zero failures); `npx tsc --noEmit` exit 0; `npx eslint` on the four touched files exit 0. Note: task 2.3's remaining verify (snapshot test — settled `platformFee` survives later quote-edit attempts and flag toggles) is NOT covered here; the lock itself landed with this slice.

## PR4 — Phase 3: Quote API (feat/eventos-pricing-pr4-quote-api)

- [x] 3.1 `src/types/eventos.ts` — additive `QuoteLineSchema` + `QuoteUpsertSchema`: four line kinds only, `TICKETING_BASE` quantity forced to 1, per-ticket quantity ignored server-side (stored 0 placeholder), `quantity >= 1` elsewhere, client-supplied totals rejected.
- [x] 3.2 `src/app/api/eventos/[id]/quote/route.ts` — GET (deterministic line order) + PUT mirroring the contract route (`requireOwnedEvent`, `apiSuccess`/`apiError`); replace-all line write (`deleteMany` + `createMany`) inside ONE transaction whose FIRST statement is `lockEventRow`; 409 `QUOTE_LOCKED` (D8 Spanish text) once the event is `SETTLED`, rejected before validation and before any write.
- [x] Tests: `tests/unit/eventos-quote-api.test.ts` — 25 mocked-Prisma cases (contract-route parity, replace-all semantics, pre-entry while the flag is OFF, `QUOTE_LOCKED`, rejected kinds/quantities/amounts/client totals, lock-first ordering, `foreignNoise` isolation).
- [x] Verification: focused 25/25; full suite 925 passed / 5 skipped (900 baseline + 25); `tsc --noEmit` clean; eslint clean.

## PR5 — Phase 4a: Quote panel (feat/eventos-pricing-pr5-quote-panel)

- [x] 4.1 `src/components/admin/eventos/EventQuotePanel.tsx` (new client component) — same primitives as `EventContractPanel` (`Button`, `Input`, `Label`, `Alert`, `toast`, `router.refresh()`, `fetch(...?organizerId=)`); renders exactly the four priced kinds as `fieldset`/`legend` rows (kind label, editable `description`, `quantity`, editable `unitAmount`): `TICKETING_BASE` locked disabled at `1`, `TICKETING_PER_TICKET` disabled with the hint *"Se calcula al liquidar según los tiques emitidos"*, `POS_USER`/`EQUIPMENT` editable integers ≥ 1; "Agregar equipo" appends extra `EQUIPMENT` rows, "Guardar presupuesto" saves; D7 Spanish voseo copy verbatim (*"Ingresá el precio unitario de cada servicio."* doubles as the empty-unit-price validation, *"La conectividad está incluida en el alquiler de equipamiento."*, *"Guardá el presupuesto antes de cerrar el evento."*, toasts *"Presupuesto guardado"* / *"Los importes quedan registrados para la liquidación"*); payload is ONLY `{ lines: [{ kind, description, quantity, unitAmount }] }` — no total anywhere, per-ticket posts the `0` placeholder, base posts `1`. `src/components/admin/eventos/types.ts` (additive): `EventQuoteLineKind`, `EventQuoteLineData`, `EventQuoteData`.
- [x] Tests: `tests/unit/eventos-admin-ui.test.tsx` extended (+5) — exactly four kind groups and zero `option` roles (connectivity never selectable, informational copy still present), base quantity disabled at `1`, per-ticket quantity disabled with the D7 hint text, POS quantity enabled at `1`, "Agregar equipo" → five rows with two "Equipamiento", empty unit price → Spanish alert and NO fetch, save issues `PUT /api/eventos/evt-1/quote?organizerId=org-1` whose body is only `{ lines }` with no `total`/`lineTotal` on any line (`TICKETING_BASE` qty `1`, per-ticket qty `0`) plus `router.refresh()`.
- [x] Verification: focused `npx vitest run tests/unit/eventos-admin-ui.test.tsx` 12/12; full `npx vitest run` 930 passed / 5 skipped (925 baseline after PR4, +5 new, zero failures); `npx tsc --noEmit` exit 0; `npx eslint` on the three touched files exit 0.
- [x] **`size:exception` (maintainer-approved for this run):** the slice exceeds the ~385-line forecast / 400-line review budget because the Verify line demands exhaustive tests for every panel behavior; kept as ONE work unit so no behavior's code is split from its tests (work-unit-commits rule: budget is not code-golf).

## PR6 — Phase 4b+5+6: Page swap + flag registration + verification (feat/eventos-pricing-pr6-wiring)

Branch note: this branch was cut at the PR4 merge while the PR6 page edits already import `EventQuotePanel` (PR5, unmerged). Fast-forwarded `feat/eventos-pricing-pr5-quote-panel` (`fac02b2`, parent = branch tip) into this branch first — no conflicts, working-tree edits preserved — so the chain PR5 → PR6 holds.

- [x] 4.2 `src/app/admin/eventos/[id]/page.tsx` — server-side `isEventQuotePricingEnabled()` read (single read per render): ON → section heading *"Presupuesto por evento"* + `EventQuotePanel` with the quote fetched via `adminFetch('/api/eventos/[id]/quote?organizerId=')`; OFF → the untouched *"Contrato"* branch with `EventContractPanel` exactly as before (rollback stays byte-for-byte).
- [x] 5.1 `src/app/api/admin/site-config/route.ts` — `event_quote_pricing_enabled` registered in `CONFIG_KEYS` + `PLATFORM_ONLY_KEYS` + description map *"Habilita el presupuesto por evento como fuente de la comisión de plataforma"*; GET auto-creates it with `''` (= OFF, fail-closed by the same reader); `events_enabled` still absent from the UI. **Fix applied in this slice:** the pre-existing edit had placed the key in `INSTITUTION_ONLY_KEYS` instead of `CONFIG_KEYS`, so a SUPER_ADMIN toggle was rejected twice over (the `CONFIG_KEYS` membership gate runs first with 400 `VALIDATION_ERROR`, and the platform-scope branch then rejects any `INSTITUTION_ONLY_KEYS` member with 400 *"Clave fuera de alcance"*). Moved to `CONFIG_KEYS`; the derived `PLATFORM_SCOPE_KEYS`/`INSTITUTION_SCOPE_KEYS` then scope it correctly both ways.
- [x] 2.3 snapshot half (lock half shipped in PR3) — `tests/unit/eventos-settlement.test.ts` +1: settle with the flag ON (fee `1×30000 + 37×1500.50 = 85518.50`), then flip the flag OFF and rewrite the quote lines to a wildly different amount; attempt 2 (event `SETTLED`) → 409 `EVENT_NOT_CLOSED`, attempt 3 (existing settlement row) → 409 `SETTLEMENT_ALREADY_EXISTS`, and `$transaction` / `eventSettlement.create` / `event.updateMany` / quote-read counts stay at their post-first-settle values with the captured `create` payload still holding `85518.5`.
- [x] Tests: `tests/unit/eventos-admin-ui.test.tsx` +2 — the detail page rendered by awaiting the server component (the `AdminDashboardPage.test.tsx` pattern) with spy wrappers that delegate to the real panels (so the PR5 describe keeps rendering the actual `EventQuotePanel`): flag ON → *"Presupuesto por evento"* + quote panel mounted + contract panel absent + quote URL fetched; flag OFF → *"Contrato"* + contract panel mounted + quote panel absent + quote URL never fetched. New `tests/unit/site-config-pricing-flag.test.ts` +5 — platform listing with description, absent row surfaces as `''` (= OFF), **Toggle mutates no data** (every `event`/`eventQuote`/`eventQuoteLine`/`eventContract`/`eventSettlement` write delegate asserted never called), OFF write through the update path, institution-scope toggle rejected 400.

### 6.1 isolation sweep — recorded evidence (any hit would block; all zero)

| Check | Command | Observed |
|-------|---------|----------|
| FKs `EventQuote`/`EventQuoteLine` → `Member\|Plan\|Fee\|Payment` | print both model blocks from `prisma/schema.prisma`, grep `Member\|Plan\|Fee\|Payment` | **ZERO HITS** — only `event Event @relation`, `quote EventQuote @relation`, `lines EventQuoteLine[]` |
| `Float` in the change diff | `git diff master` (PR5 commit + PR6 working tree) grep `Float` | **ZERO HITS** |
| `Float` in the new models | grep the two model blocks | **ZERO HITS** (schema-wide `Float` hits at lines 26…488 are pre-existing legacy recurring-money columns, untouched by this change) |
| `computePlatformFee` + contract route byte-identical | `git diff master -- src/lib/eventos/settlement.ts src/app/api/eventos/[id]/contract/route.ts` | empty output — byte-identical to master |
| `MonthlyClosing`/`Commission`/morosidad/`kpis` added under event code | added lines of `git diff master` grep (case-insensitive) | **ZERO HITS** |
| `lineTotal`/`total` column in the schema | grep the two model blocks for `lineTotal\|total` | only the design comment *"No `lineTotal`/`total` column BY DESIGN"* — no column exists |

### 6.2 verification — exact results

- `npx vitest run tests/unit/eventos-admin-ui.test.tsx tests/unit/eventos-settlement.test.ts tests/unit/site-config-arca.test.ts tests/unit/site-config-pricing-flag.test.ts` → **74 passed (4 files), 0 failed**
- `npx vitest run` → **938 passed / 5 skipped (77 files passed, 1 skipped), 0 failed** (baseline after PR5: 930 passed / 5 skipped; +8 new = 2 page + 1 snapshot + 5 site-config-flag; pre-existing tests unmodified)
- `npx tsc --noEmit` → exit 0
- `npx eslint` on the six touched files (`eventos-admin-ui.test.tsx`, `site-config-pricing-flag.test.ts`, `eventos-settlement.test.ts`, `site-config/route.ts`, `eventos/[id]/page.tsx`, `gate.ts`) → exit 0
- `npm run build` → exit 0

### 6.3 rollout checklist — proposal's 7 success criteria with test evidence

| # | Success criterion | Evidence |
|---|-------------------|----------|
| 1 | One quote per event, four line kinds, connectivity never priced | `eventos-quote-api.test.ts` (25: replace-all keeps one quote, `eventId @unique`) + `eventos-admin-ui.test.tsx` PR5 describe (four kind groups, zero `option` roles) |
| 2 | Flag ON: `platformFee = Σ (quantity × unitAmount)` exact in `Decimal`, per-ticket qty from actual tickets | `eventos-settlement.test.ts` 2.1 (`170518.50`, `55518.50` via Decimal strings) + 2.2 flag-ON case (`85518.5`, contract never read) |
| 3 | Quoteless event → 409 `QUOTE_MISSING`, nothing written | 2.2: `create` never called, no transition, event still `CLOSED` |
| 4 | Edits after `SETTLED` rejected; `platformFee` cannot drift | quote route `QUOTE_LOCKED` 409 (PR4) + **2.3 snapshot test (this slice)**: flag flip + quote rewrite leave the stored `85518.5` untouched, second settle idempotent |
| 5 | Flag OFF behaves byte-for-byte as today | untouched contract-path cases green unmodified (7.1/7.4, `eventos-settlement-isolation.test.ts`, `eventos-gate.test.ts`) + page flag-OFF test + toggle-OFF write test |
| 6 | Zero FKs `Event*` → `Member\|Plan\|Fee\|Payment`; no event amount reaches `MonthlyClosing`/`Commission`/morosidad/KPIs | 6.1 sweep above (all zero) |
| 7 | Testing fully fictional — no credentials, gateway calls, or money movement | every suite uses mocked Prisma / in-memory fixtures / `NextRequest`; no network or money path executed |

Deployment-time actions for the maintainer (cannot be automated in tests): operators pre-enter *"Presupuesto por evento"* quotes for open events while the flag is OFF; flip `event_quote_pricing_enabled` from the platform settings UI; settle one event end-to-end; confirm a live 409 `QUOTE_MISSING` with nothing written for a quoteless event and 409 `QUOTE_LOCKED` after settling; flip the flag OFF and confirm rollback restores the contract path with no data migration (all schema changes additive).

## Remaining (per tasks.md)

- ~~PR5 Phase 4a: `EventQuotePanel`.~~ done above.
- ~~PR6 Phase 4b+5+6: detail-page wiring, site-config flag registration, verification & regression sweep.~~ done above — the chain PR1 → PR6 is complete.

## Post-verify correction (sdd-verify finding F-1)

- [x] **F-1 (CRITICAL, PRG-6/SET-9)** — the quote `PUT` checked `SETTLED` only in the pre-lock guard read, so a concurrent settlement could slip through and let a racing PUT rewrite a settled event's quote (TOCTOU). Fixed: the transaction now re-reads the event status UNDER `lockEventRow` and aborts with the existing 409 `QUOTE_LOCKED` payload (`QuoteLockedError` → `quoteLocked()`), writing nothing. Regression test: "answers 409 QUOTE_LOCKED when the event settles under the row lock" (guard sees `CLOSED`, post-lock re-read sees `SETTLED`).

## Follow-ups (tracked, non-blocking)

- **W-1 (WARNING, SET-7)** — the "revenue is informational only" two-run comparison scenario is untested (structurally safe: `computeQuotePlatformFee` takes no revenue parameter). Add the comparative test if the fee function ever grows a revenue input.
- **S-1** — no route-level test asserting `CONNECTIVITY` is rejected as a line kind in `PUT` (the zod schema rejects it; covered at schema level).
- **S-3** — `unitAmount` enters as a JSON number (contract-panel precedent); a string-decimal transport would remove float-bridge risk at the edge.
- Wording note (verify S-2): "pre-existing tests unmodified" in the PR3/PR6 sections means no pre-existing ASSERTION changed; mock/import plumbing in shared harnesses was extended.
