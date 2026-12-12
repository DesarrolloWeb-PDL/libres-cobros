# Tasks: Itemized Per-Service Pricing for One-Off Events ("Presupuesto por evento")

Source of truth: `proposal.md` (Locked Decisions 1â€“9, scope, rollback plan, success criteria), the three spec deltas under `specs/` (`event-pricing`, `event-settlement`, `event-management` â€” 16 requirements, 39 scenarios), and `design.md` (D1â€“D8, sequence diagrams 1â€“4, data model sketch, File Changes table, Testing Strategy). This file only sequences the work; it adds, removes, or rewords no requirement.

Conventions: one line per task â€” ID, linked requirement IDs / design decision IDs, concrete deliverable, verification. Phases follow the design's File Changes table order: schema â†’ settlement fee math + flag read point â†’ quote API â†’ admin panel â†’ flag registration â†’ tests. Unit tests live inside the phase whose behavior they verify (work-unit discipline: tests ship with the code they cover); Phase 6 holds the cross-cutting regression sweep from the design's Testing Strategy. Default verification per phase: `npx tsc --noEmit`, `npm run lint`, `npm run build`, plus the task's own check. Read `node_modules/next/dist/docs/` before writing any Next.js route or page code.

Requirement IDs (specs use titles, not IDs): `PRG` = event-pricing (PRG-1â€¦7), `SET` = event-settlement (SET-4 modified kept from the archived change; SET-7â€¦10 new), `EMG` = event-management (EMG-4 modified kept from the archived change; EMG-9â€¦11 new).

## Review Workload Forecast

| Field | Value |
|-------|-------|
| Estimated changed lines | ~1,550 authored (range 1,350â€“1,800) |
| 400-line budget risk | High |
| Chained PRs recommended | Yes |

Chained PRs recommended: Yes
400-line budget risk: High
Estimated changed lines: ~1,550 total (range 1,350â€“1,800) â€” PR1 ~185 Â· PR2 ~265 Â· PR3 ~300 Â· PR4 ~365 Â· PR5 ~385 Â· PR6 ~95
Decision needed before apply: Yes â€” delivery strategy is `ask-on-risk` and the forecast is ~4Ã— the 400-line review budget; the stacked-PR split below needs approval before implementation starts.

Chain strategy: stacked-to-main (each slice ships behind the off-by-default `event_quote_pricing_enabled` flag, so no feature-branch integration is required; every slice is independently verifiable).

### Work Units (one stacked PR each)

1. Schema+flag foundation (PR1, Phase 1, ~185) | `npx prisma validate` + `npx vitest run eventos-gate` | seed re-run idempotent, value preserved | drop quote models/migration + flag helpers.
2. Settlement fee math (PR2, Phase 2a, ~265) | `npx vitest run eventos-settlement` | Decimal exactness + QUOTE_INVALID cases | revert `computeQuotePlatformFee` + tests.
3. Settlement flag read + lock (PR3, Phase 2b, ~300) | `npx vitest run eventos-settlement` | flag ON/OFF/absent paths, single read, lock first | revert read point + route mapping.
4. Quote API (PR4, Phase 3, ~365) | `npx vitest run eventos-quote` | PUT/GET contract-route cases, pre-entry while OFF | remove route + zod schema + tests.
5. Quote panel (PR5, Phase 4a, ~385) | `npx vitest run eventos-admin-ui` | four kinds, no connectivity option, payload has no total | remove panel + types + tests.
6. Page swap + flag registration + verification (PR6, Phase 4b+5+6, ~95) | full `npx vitest run`, `tsc`, `lint`, `build` | flag OFF renders contract panel byte-for-byte; rollout checklist | revert page/site-config diffs.

Dependency diagram (each PR body marks itself with ðŸ“):

```
main â”€â”€â–º PR1 â”€â”€â–º PR2 â”€â”€â–º PR3 â”€â”€â–º PR4 â”€â”€â–º PR5 â”€â”€â–º PR6
        ðŸ“(PR1)  ðŸ“(PR2)  ðŸ“(PR3)  ðŸ“(PR4)  ðŸ“(PR5)  ðŸ“(PR6)
```

PR1 is the prerequisite for every later PR; PR2â€“PR3 build the settlement path; PR4 needs PR1 only; PR5 needs PR4 (panel saves through the quote API); PR6 wires the flag to the UI and closes verification. Out of scope everywhere: gateway calls, invoices, ARCA emission, price catalogs, `EventContract` removal, organizer creation UI.

## Phase 1: Schema & flag foundation (PR1)

- [x] 1.1 **[PRG-7, D1]** `prisma/schema.prisma` (additive only): enum `EventQuoteLineKind { TICKETING_BASE TICKETING_PER_TICKET POS_USER EQUIPMENT }`; model `EventQuote` (`eventId @unique`, `event Event @relation`, `lines EventQuoteLine[]`, timestamps); model `EventQuoteLine` (`kind`, `description String @default("")`, `quantity Int`, `unitAmount Decimal`, `quote EventQuote @relation(fields: [quoteId], references: [id], onDelete: Cascade)`, `@@index([quoteId])`); one optional `quote EventQuote?` reverse relation on `Event`; no `lineTotal`/`total` column anywhere; `EventContract` untouched. â€” Verify: `npx prisma validate`; grep of the two new models for `Member|Plan|Fee|Payment` returns zero; grep of the diff for `Float` returns zero; `git diff` shows no existing column, index, or enum altered.
- [x] 1.2 **[EMG-11, D4]** Single additive `prisma migrate dev` on a clean git tree + `prisma/seed.ts` ensures exactly one `event_quote_pricing_enabled` row (`clubId = null`), OFF by default, an existing value never overwritten on re-seed, created through the shared flag helper. â€” Verify: migration applies additively; seed run twice leaves exactly one row and preserves a non-default value (`Re-seed preserves the operator's choice`).
- [x] 1.3 **[EMG-11, D4]** `src/lib/eventos/gate-row.ts`: factor the generic ensure logic into `ensurePlatformFlagRow(client, key)`; `ensureEventsGateRow` becomes a thin wrapper (behavior unchanged); add `ensureEventQuotePricingGateRow`. `src/lib/eventos/gate.ts`: export `EVENT_QUOTE_PRICING_KEY` and `isEventQuotePricingEnabled()` (explicit `clubId: null AND key = â€¦`, ordered `updatedAt desc, id desc`; absent row, `''`, or any non-`'true'` value = OFF). â€” Verify: extended `tests/unit/eventos-gate.test.ts` â€” reader pins `clubId: null`, absent row = OFF, ignores a club-scoped row of the same name, seed helper idempotent and value-preserving, `ensureEventsGateRow` cases green unchanged; `npx vitest run eventos-gate`.

## Phase 2a: Settlement fee math (PR2)

- [x] 2.1 **[PRG-4, SET-7, SET-8, D3, D8]** `src/lib/eventos/settlement.ts`: add `'QUOTE_MISSING' | 'QUOTE_INVALID'` to `SettlementErrorCode` (Spanish messages/titles per D8); add `computeQuotePlatformFee(lines, ticketsIssued)` â€” `effectiveQty(line) = kind === 'TICKETING_PER_TICKET' ? ticketsIssued : line.quantity`, each line total `unitAmount.mul(effectiveQty)` in `Prisma.Decimal`, summed with `.add`; validation at settlement: empty line set, unknown kind, negative `unitAmount`, or `quantity < 1` on any non-per-ticket kind â†’ `QUOTE_INVALID`, absent quote row â†’ `QUOTE_MISSING`; `computePlatformFee(contract, revenue)` byte-for-byte untouched. â€” Verify: extended `tests/unit/eventos-settlement.test.ts` (pure) â€” four-kind sum is exactly `170,518.50` and `1500.50 Ã— 37 = 55518.50` asserted via `Decimal.toString()` (never `toBeCloseTo`), stored `0` placeholder overridden by `ticketsIssued`, multi-line Decimal sum, `0.1`-style trap case, zero-fee quote legal and contributes 0, each `QUOTE_INVALID` condition rejected; `npx vitest run eventos-settlement`.

## Phase 2b: Flag read point, lock, and error mapping (PR3)

- [x] 2.2 **[SET-7, SET-8, SET-4, D4, D8]** Single flag read inside `computeSettlementTotals` through the injected `SettlementReadClient` (add `siteConfig.findFirst` and `eventQuote.findUnique` members â€” not `gate.ts`'s module-level client): flag ON â†’ quote path (contract not read for the fee; `revenue` still computed and stored informational), OFF/absent â†’ `computePlatformFee(contract, revenue)` byte-for-byte; `src/app/api/eventos/[id]/settlement/route.ts` maps `QUOTE_MISSING` â†’ 409 *"El evento no tiene presupuesto para calcular la comisiÃ³n"* (title *"Presupuesto faltante"*) and `QUOTE_INVALID` â†’ 409 *"El presupuesto no define importes vÃ¡lidos para calcular la comisiÃ³n"* (title *"Presupuesto invÃ¡lido"*), guards and transaction shape unchanged. â€” Verify: mocked-Prisma tests â€” flag ON computes fee from quote lines, `QUOTE_MISSING` 409 with settlement `create` never called and event still `CLOSED`, `QUOTE_INVALID` rolled back with nothing written, absent flag row â†’ contract path, exactly one flag read per settlement, fixture carrying a second event's quote leaks nothing (`foreignNoise` style), existing contract-path cases pass unmodified.
- [ ] 2.3 **[PRG-6, SET-9, D5]** Event-row lock: first statement inside the settlement transaction is `SELECT id FROM "Event" WHERE id = $1 FOR UPDATE` via `$queryRaw`, before any quote or total read; existing guards (`EVENT_NOT_CLOSED`, open cash session, `SETTLEMENT_ALREADY_EXISTS`, `eventId @unique` P2002) and the `CLOSED â†’ SETTLED` transition unchanged. â€” Verify: mocked `$queryRaw` test asserts the lock runs before quote/total reads; snapshot test â€” a settled `EventSettlement.platformFee` survives later quote-edit attempts and flag toggles.

## Phase 3: Quote API (PR4)

- [ ] 3.1 **[PRG-2, PRG-3, PRG-4, D2]** `src/types/eventos.ts` (additive): `QuoteLineSchema` + `QuoteUpsertSchema` accepting ONLY `{ lines: [{ kind, description?, quantity?, unitAmount }] }` with `superRefine` (Spanish messages mirroring `ContractUpsertSchema`): `TICKETING_BASE` quantity `1` or omitted â†’ stored `1`; `TICKETING_PER_TICKET` quantity not accepted (stored `0`); `POS_USER`/`EQUIPMENT` integer â‰¥ 1; `unitAmount` required â‰¥ 0; at least one line; unknown keys (posted `total`/`lineTotal`) stripped by zod. â€” Verify: zod unit tests â€” each rejection yields a Spanish detail, posted totals are stripped, per-ticket quantity is ignored, zero-amount line accepted.
- [ ] 3.2 **[PRG-1, PRG-5, PRG-6, EMG-9, D5, D6]** `src/app/api/eventos/[id]/quote/route.ts` (create): `export const dynamic = 'force-dynamic'`, `authError()` mapper (401 `UNAUTHORIZED` / 403 `FORBIDDEN` / plain 404 `NOT_FOUND`), `?organizerId=` scoping via `requireOwnedEvent`. GET â†’ `eventQuote.findUnique({ where: { eventId }, include: { lines: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } } })` â†’ `apiSuccess({ data: quote ?? null })` (absent quote = `200 { data: null }`, not an error). PUT â†’ `requireOwnedEvent(..., { status: true })` â†’ reject `status === 'SETTLED'` with 409 `QUOTE_LOCKED` *"El presupuesto no puede modificarse porque el evento ya estÃ¡ liquidado"* (title *"Presupuesto bloqueado"*, nothing written) â†’ `QuoteUpsertSchema.safeParse` (400 `VALIDATION_ERROR` + `validationDetail`) â†’ D5 event-row lock â†’ replace-all (`upsert` quote for `eventId @unique`, `deleteMany` + `createMany` lines in the same transaction) â†’ 200 quote; no client total ever echoed; `EventSettlement` never touched; live whether the flag is ON or OFF. â€” Verify: route tests (NextRequest + mocked guard, contract-route style) â€” 401/403/plain-404 order with no disclosure, absent quote reads as `null`, foreign event â†’ plain 404, `TICKETING_BASE` qty 2 â†’ 400 Spanish, per-ticket qty 99 stored as `0`, posted `total` absent from response and stored rows, `SETTLED` â†’ 409 `QUOTE_LOCKED` with quote unchanged, edit in `CLOSED` succeeds, re-save keeps exactly one quote row with only the posted lines, two events' quotes never cross, pre-entry PUT succeeds while the flag is OFF; `npx vitest run eventos-quote`.

## Phase 4a: Quote panel (PR5)

- [ ] 4.1 **[PRG-3, PRG-5, EMG-10, D7]** Create `src/components/admin/eventos/EventQuotePanel.tsx` (client component, same primitives as `EventContractPanel`: `Button`, `Input`, `Label`, `Textarea`, `Alert`, `toast`, `router.refresh()`, `fetch(...?organizerId=)`) rendering exactly the four kinds as rows â€” kind label, editable `description`, `quantity` (base locked disabled at `1`; per-ticket disabled with hint *"Se calcula al liquidar segÃºn los tiques emitidos"*; POS/equipment editable integers â‰¥ 1), editable `unitAmount` â€” plus "Agregar equipo" for extra `EQUIPMENT` rows and "Guardar presupuesto"; Spanish voseo copy (*"IngresÃ¡ el precio unitario de cada servicio."*, *"La conectividad estÃ¡ incluida en el alquiler de equipamiento."*, *"GuardÃ¡ el presupuesto antes de cerrar el evento."*, toasts *"Presupuesto guardado"* / *"Los importes quedan registrados para la liquidaciÃ³n"*); no total field anywhere in the payload; connectivity never a selectable kind. `src/components/admin/eventos/types.ts` (additive): `EventQuoteData`, `EventQuoteLineData`, `EventQuoteLineKind`. â€” Verify: extended `tests/unit/eventos-admin-ui.test.tsx` â€” renders exactly four kind rows, no connectivity option, base quantity disabled at 1, per-ticket field disabled with the hint text, save payload contains no total, save issues PUT with `?organizerId=`; `npx vitest run eventos-admin-ui`.

## Phase 4b: Detail-page wiring (part of PR6)

- [ ] 4.2 **[EMG-10, D7]** `src/app/admin/eventos/[id]/page.tsx`: read `isEventQuotePricingEnabled()` server-side; ON â†’ section heading **"Presupuesto por evento"** + `EventQuotePanel`; OFF â†’ the existing `EventContractPanel` under heading "Contrato" exactly as today (panel kept, not deleted). â€” Verify: component tests â€” flag ON renders the quote panel with its heading and hides the contract panel; flag OFF renders the contract panel unchanged; `npx vitest run eventos-admin-ui`.

## Phase 5: Flag registration in platform settings (part of PR6)

- [ ] 5.1 **[EMG-11, D4]** `src/app/api/admin/site-config/route.ts` (additive): register `event_quote_pricing_enabled` in `CONFIG_KEYS`, `PLATFORM_ONLY_KEYS`, and the description map with *"Habilita el presupuesto por evento como fuente de la comisiÃ³n de plataforma"*; GET auto-creates it with `''` (= OFF, fail-closed by the same reader); `events_enabled` stays out of the UI. â€” Verify: tests â€” key listed under platform scope and readable, absent row surfaces as `''` = OFF, a SUPER_ADMIN toggle writes only that `SiteConfig` row (no event, quote, contract, or settlement row created, modified, or deleted â€” `Toggle mutates no data`).

## Phase 6: Verification and regression (PR6)

- [ ] 6.1 **[SET-10, PRG-7, D1]** Isolation sweep: grep `EventQuote`/`EventQuoteLine` for relations to `Member|Plan|Fee|Payment` â†’ zero; grep the change diff for `Float` â†’ zero; `git diff` proves `computePlatformFee` and `src/app/api/eventos/[id]/contract/route.ts` byte-identical; no `MonthlyClosing`, `Commission`, morosidad, or `kpis` reference added anywhere under event code; no `lineTotal`/`total` column in the schema. â€” Verify: recorded grep/diff output; any hit blocks the change (`Reporting unchanged under quote pricing`).
- [ ] 6.2 **[SET-4, regression]** Full suite green with no edits to pre-existing tests: `npx vitest run` (especially the untouched contract-path cases in `eventos-settlement*.test.ts`, `eventos-gate.test.ts`, `eventos-settlement-isolation.test.ts`), `npx tsc --noEmit`, `npm run lint`, `npm run build`. â€” Verify: exact pass counts and command results recorded; any pre-existing failure blocks the change (`Contract API works in both flag states`, `Percentage fee unchanged with flag OFF`).
- [ ] 6.3 **[proposal success criteria, rollback plan]** Rollout rehearsal: ship with `event_quote_pricing_enabled` OFF (byte-identical behavior), operators pre-enter "Presupuesto por evento" quotes for open events, flip the flag from the platform settings UI, settle one event end-to-end, confirm 409 `QUOTE_MISSING` with nothing written for a quoteless event, 409 `QUOTE_LOCKED` after settling, then flip OFF and confirm rollback restores the contract path with no data migration. â€” Verify: checklist of the proposal's 7 success criteria recorded with test evidence (`Toggle flips only the next settlement's fee source`, `Snapshot survives later edits and flag toggles`).

## Traceability

Every requirement from the three spec deltas maps to at least one task.

| ID | Requirement | Tasks |
|----|-------------|-------|
| PRG-1 | One quote per event | 3.2 |
| PRG-2 | Exactly four line kinds, connectivity never priced | 3.1, 3.2, 4.1 |
| PRG-3 | Operator-entered amounts and quantities | 3.1, 4.1 |
| PRG-4 | Server-authoritative line math | 2.1, 3.1, 3.2 |
| PRG-5 | Multiple equipment lines | 3.2, 4.1 |
| PRG-6 | Quote editable until settlement | 2.3, 3.2 |
| PRG-7 | Quote data-model isolation | 1.1, 6.1 |
| SET-4 | Contract fee computed for all three fee modes (MODIFIED) | 2.2, 6.2 |
| SET-7 | Quote-based platform fee when the pricing flag is ON | 2.1, 2.2 |
| SET-8 | Missing or invalid quote blocks settlement | 2.1, 2.2 |
| SET-9 | Settlement snapshot serialized against quote edits | 2.3, 3.2 |
| SET-10 | Quote fees respect the recurring-money boundary | 6.1 |
| EMG-4 | One-off contract with configurable fee mode (MODIFIED) | 1.1, 6.1, 6.2 |
| EMG-9 | Quote endpoint mirrors the contract endpoint | 3.1, 3.2 |
| EMG-10 | Event quote panel supersedes the contract panel's pricing role | 4.1, 4.2 |
| EMG-11 | Platform pricing flag manageable from the platform settings UI | 1.2, 1.3, 5.1 |

Coverage: 16 of 16 requirements mapped; gaps: none. All 39 scenarios are exercised by the named Verifies (scenario-level mapping lives in each task's verify line).

Design decisions: D1 â†’ 1.1; D2 â†’ 3.1, 3.2; D3 â†’ 2.1; D4 â†’ 1.2, 1.3, 2.2, 5.1; D5 â†’ 2.3, 3.2; D6 â†’ 3.2; D7 â†’ 4.1, 4.2; D8 â†’ 2.1, 2.2. All eight covered.

Scope guardrails re-checked: zero foreign keys `Event*` â†’ `Member|Plan|Fee|Payment` (tasks 1.1, 6.1); money as `Decimal` everywhere (tasks 1.1, 2.1); testing fully fictional â€” mocked Prisma, in-memory fixtures, no credentials/gateway/money movement (all Verify lines); UI copy Spanish voseo, this artifact English (task 4.1 vs this file).
