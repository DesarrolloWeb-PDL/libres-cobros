# Verify report — eventos-pricing-services (sdd-verify)

- **Change:** `eventos-pricing-services` (artifact store: `openspec`)
- **Repository:** `libres-cobros`, branch `master`, HEAD `110cb71` (6-PR chain #48/#50/#51/#52/#53/#54 merged)
- **Verification date:** 2026-12-13
- **Mode:** read-only verification + this one report artifact. No application code or spec was modified.
- **Scope:** 16 requirements / 39 scenarios across `specs/event-pricing`, `specs/event-settlement`, `specs/event-management`.

## Overall verdict

**BLOCKED — not ready to archive.** 1 CRITICAL finding (F-1) violates an explicitly enumerated spec scenario (`PRG-6` "Concurrent edit versus settlement") and a SHALL clause of `SET-9`, and contradicts design D5's own sequence diagram. Per the verify-phase rule, any CRITICAL blocks archive; WARNING/SUGGESTION do not.

| Severity | Count |
|----------|-------|
| CRITICAL | 1 |
| WARNING  | 1 |
| SUGGESTION | 3 |

| Verdict | Requirements |
|---------|--------------|
| PASS (14) | PRG-1, PRG-2, PRG-3, PRG-4, PRG-5, PRG-7, SET-4, SET-7, SET-8, SET-10, EMG-4, EMG-9, EMG-10, EMG-11 |
| FAIL (2) | PRG-6, SET-9 (both trace to the single finding F-1) |

## Observed command results (run for this report)

| Command | Observed result |
|---------|-----------------|
| `npx vitest run tests/unit/eventos-settlement.test.ts tests/unit/eventos-quote-api.test.ts tests/unit/eventos-admin-ui.test.tsx tests/unit/site-config-pricing-flag.test.ts tests/unit/eventos-gate.test.ts tests/unit/eventos-quote-schema.test.ts` | **Test Files 6 passed (6) — Tests 112 passed (112)**, 0 failed |
| `npx vitest run` (full baseline) | **Test Files 77 passed \| 1 skipped (78) — Tests 938 passed \| 5 skipped (943)**, 0 failed — observed twice (two independent runs), identical; matches the recorded baseline 938/5 exactly |
| `npx tsc --noEmit` | **exit 0** (observed twice) |
| `npm run build` | **Not re-run** (per phase instructions — already verified at merge). Cited from `apply-progress.md` §6.2: `npm run build` → exit 0 |
| `git rev-parse HEAD` / `git status` | HEAD = `110cb71` as expected; tree contains only 3 pre-existing untracked, non-code files (`manual/comprobante de pago.pdf`, `public/img/cobro1.jpeg`, `public/img/cobro2.jpeg`) — untouched by this verification |

Environmental note: vitest prints a Vite `configLoader: 'native'` deprecation warning on every run. It is unrelated to this change and does not affect exit codes.

Additional evidence executed directly for this report (beyond the named commands):

- `git diff 4be9eed HEAD` (base = first parent of PR #48) — full change surface reviewed: 21 files, +3117/−55.
- Byte-comparison of `computePlatformFee` between `4be9eed` and HEAD: **1241 bytes, case-sensitive identical** (extraction via regex over both blobs, `System.IO.File` byte compare).
- `git diff 4be9eed HEAD -- src/app/api/eventos/[id]/contract/route.ts`: **empty** (contract route byte-identical).
- Isolation sweep re-executed: `Float` in schema diff → 0 hits; `Member|Plan|Fee|Payment` inside the `EventQuote`/`EventQuoteLine` model blocks → **0 hits**; `lineTotal|total` in those blocks → **0 hits** (only the design comment); added `src`/`prisma` lines matching `MonthlyClosing|Commission|morosidad|kpis` (case-insensitive) → **0 hits**; `Event*` model relation targets extracted from the whole schema → only `organizer/event/sector/order/ticketType/staff/quote` (no recurring-regime entity anywhere in `Event*`).
- `prisma/migrations/20261212171026_event_quote_pricing/migration.sql` read in full: CREATE TYPE + CREATE TABLE + CREATE INDEX + ADD FK only — purely additive, no DROP/ALTER of existing objects; `unitAmount DECIMAL(65,30)`.
- `git diff 4be9eed HEAD -- prisma/schema.prisma`: insertions only (49 lines), zero deletions — `EventContract` (schema.prisma:627-639) untouched.

---

## Findings register

### F-1 — CRITICAL — Quote `PUT` checks `SETTLED` outside the event-row lock (TOCTOU): the settlement-first race branch of the spec is not implemented

**Requirements failed:** `PRG-6` (scenario *Concurrent edit versus settlement*, event-pricing spec.md:112-116) and `SET-9` (requirement body, event-settlement spec.md:84: "settlement-first commits the fee and rejects the later edit with `QUOTE_LOCKED`").

**What the spec requires:** given a quote `PUT` racing an in-flight settlement on the event-row lock, *when the lock is granted*, if settlement committed first the `PUT` SHALL be rejected with `QUOTE_LOCKED`. The design's own sequence diagram restates the mechanism: after the lock is granted, the route must **re-read `status = SETTLED`** and answer 409 with no write (design.md:251-258, re-read step at line 256; D5 prose at design.md:101).

**What the implementation does:** the status read and the `QUOTE_LOCKED` check run in `requireOwnedEvent` **before** the transaction opens — there is no status re-read after the lock is acquired:

- `src/app/api/eventos/[id]/quote/route.ts:81` — guard reads `event.status` (no lock held).
- `src/app/api/eventos/[id]/quote/route.ts:86-93` — `if (event.status === 'SETTLED')` → 409 `QUOTE_LOCKED`. This is the ONLY status check in the route.
- `src/app/api/eventos/[id]/quote/route.ts:103-107` — transaction opens, `lockEventRow(tx, eventId)` runs first (correct lock-first ordering), but nothing re-reads status afterwards.
- `src/app/api/eventos/[id]/quote/route.ts:109-128` — `upsert`/`deleteMany`/`createMany` execute unconditionally on the locked row.

**Concrete violating interleaving:**

1. `PUT` guard reads `status = CLOSED` (route.ts:81) — no lock held yet.
2. Settlement takes the event-row lock (settlement/route.ts:103), computes the fee, inserts `EventSettlement`, transitions `CLOSED → SETTLED`, commits (lock released).
3. `PUT` opens its transaction, acquires the now-free lock (no block needed), and — with no post-lock status check — **replaces the lines of the now-`SETTLED` event's quote and returns 200**, where the spec demands 409 `QUOTE_LOCKED` with nothing written.

The same outcome occurs when the `PUT` genuinely blocks at `FOR UPDATE` until settlement commits: once granted, it proceeds instead of rejecting.

**Why this is CRITICAL, not a warning:** it is a literal violation of an enumerated scenario and of a SHALL clause, and design.md:101/256 describe a post-lock status read that does not exist in the code (design D6's flow at design.md:116 omits it — the design is internally inconsistent, and the implementation followed the branch the spec rejects). Observable wrong behavior: a settled event's quote artifact can be mutated after settlement, so the quote shown on the detail page can diverge from the fee `EventSettlement` recorded.

**Scope of damage (important for triage):** the *money* invariant survives. `EventSettlement.platformFee` is a snapshot (settlement/route.ts:106-123), re-settlement is blocked by `eventId @unique`/`SETTLEMENT_ALREADY_EXISTS` (settlement/route.ts:79-90, 182-191), so the recorded fee cannot drift — which is the property the 2.3 snapshot test pins (`tests/unit/eventos-settlement.test.ts:1375`). The defect is confined to post-settlement mutation of the quote rows themselves (integrity/audit display), not to the computed fee.

**Why no test catches it:** every quote/settlement test uses mocked Prisma; a true interleaving between the guard read and the lock cannot be expressed in that harness. The existing `QUOTE_LOCKED` test (`tests/unit/eventos-quote-api.test.ts:596`) covers only the non-racy path where the guard read already sees `SETTLED`. Design.md:109 accepts mocked `$queryRaw` for unit tests, so the gap is structural to the chosen test strategy.

**Suggested remediation (not applied — verify phase is read-only):** inside the quote `PUT` transaction, immediately after `lockEventRow` (route.ts:107), re-read the locked event's `status` (the row is locked, so the read is stable) and return the same 409 `QUOTE_LOCKED` payload when it is `SETTLED`, before `upsert`. That single re-check makes both race branches match design.md:256 and spec PRG-6/SET-9. Consider also a real-database concurrency test (two interactive transactions) as the only harness that can pin this scenario.

### W-1 — WARNING — SET-7 scenario *Revenue is informational only* is not exercised comparatively

`tests/unit/eventos-settlement.test.ts:1197` pins that `revenue` is still computed and stored (`'100000'`) while the fee comes from quote lines (`'85518.5'`), and the invariant is structurally strong: `computeQuotePlatformFee(lines, ticketsIssued)` (settlement.ts:307-332) has **no `revenue` parameter at all**, so revenue cannot multiply into the fee on the quote path. However, no test runs settlement twice with identical lines/`ticketsIssued` under two different revenues and asserts the fee is identical — the literal two-run comparison of the scenario (event-settlement spec.md:49-54) is untested. Coverage gap / drift risk only; tasks.md's claim that "all 39 scenarios are exercised" is at best partial for this scenario.

### S-1 — SUGGESTION — No route-level `CONNECTIVITY` POST test

The unknown-kind scenario (event-pricing spec.md:32-37: a `PUT` posting `CONNECTIVITY` → 400 `VALIDATION_ERROR`, nothing stored) is covered at schema level only (`tests/unit/eventos-quote-api.test.ts:288` parses `QuoteUpsertSchema` directly). The route's 400 + no-write path is tested with a different invalid payload (base quantity 2, test at :529), and code review confirms the route funnels every `safeParse` failure through the same 400 branch (route.ts:96-99). Composition satisfies the scenario, but a single route-level test posting `kind: 'CONNECTIVITY'` would pin it end-to-end.

### S-2 — SUGGESTION — `apply-progress.md` §6.2 wording "pre-existing tests unmodified" is imprecise

Three pre-existing test *files* were modified (diff `4be9eed..HEAD`): `eventos-settlement.test.ts` (one removed line — the `siteConfig.findFirst` mock harness, replaced by per-key dispatch), `eventos-admin-ui.test.tsx` (import/hoisted-mock plumbing), `eventos-gate.test.ts` (pure extension, zero removed lines). **No pre-existing assertion (`expect`) was changed or removed** — verified by listing all removed lines in the diff — and the pre-existing contract-path cases pass unmodified in the full run. Suggest rewording to "no pre-existing test *assertions* were edited" so future readers do not take the stronger claim literally.

### S-3 — SUGGESTION — `unitAmount` enters as a JSON number (client `Number()` conversion)

`EventQuotePanel` converts input strings with `Number()` (EventQuotePanel.tsx:163) and `QuoteLineSchema` accepts `z.number()` (src/types/eventos.ts:130), so an amount with more than 15-17 significant digits would lose precision at the JSON boundary before Prisma's `Decimal` sees it. This matches the pre-existing `ContractUpsertSchema`/contract-panel precedent and the design (D2 mandates `z.number()`), and realistic money values are far below `2^53`; settlement math itself is fully `Decimal`. A future hardening option is a decimal-string input type for `unitAmount`.

---

## Per-requirement verdicts

### event-pricing (PRG)

#### PRG-1 — One quote per event — **PASS**

- Schema: `EventQuote.eventId @unique` (prisma/schema.prisma:917); reverse `quote EventQuote?` on `Event` (:607).
- Replace-all, never a second row: quote route upsert + `deleteMany` + `createMany` in one transaction (quote/route.ts:109-128). Scenario *Re-saving keeps a single quote* → `tests/unit/eventos-quote-api.test.ts:635` (one row, only posted lines, `deleteMany` scoped to own quote).
- Scenario *Quotes never cross events* → GET scoping test :481 and PUT `foreignNoise` test :663 (deleted ids equal own quote only; read-back pinned to `eventId`).

#### PRG-2 — Exactly four line kinds, connectivity never priced — **PASS** (S-1)

- Enum has exactly four values (schema.prisma:907-912); zod enum (types/eventos.ts:121-124); settlement guard set `QUOTE_LINE_KINDS` of four (settlement.ts:257-262); panel `KINDS`/`KIND_LABELS` of four with no connectivity entry (EventQuotePanel.tsx:20-32).
- Scenario *Unknown kind rejected* → schema test `eventos-quote-api.test.ts:288` + route 400 branch (route.ts:96-99, tested at :529) — composition; see S-1.
- Scenario *Connectivity only as description* → panel informational copy only (EventQuotePanel.tsx:267), zero selectable options asserted (`eventos-admin-ui.test.tsx:209`), and unknown kind rejected as `QUOTE_INVALID` at settlement (`eventos-settlement.test.ts:1106`).

#### PRG-3 — Operator-entered amounts and quantities — **PASS**

- No hardcoded price table anywhere in the change (diff review); panel free-form inputs.
- Scenario *Base quantity other than one rejected* → `eventos-quote-api.test.ts:298` (schema) and :529 (route 400, nothing written); `superRefine` at types/eventos.ts:133-141.
- Scenario *Per-ticket quantity is not client-controllable* → transform forces `0` (types/eventos.ts:143-175), stored as `0` (`eventos-quote-api.test.ts:548`, panel posts `0` at EventQuotePanel.tsx:160-161), settlement bills `ticketsIssued` (`eventos-settlement.test.ts:1048`).
- Scenario *Free services are legal* → `eventos-quote-api.test.ts:386` + `eventos-settlement.test.ts:1085`.
- `unitAmount` required ≥ 0 (types/eventos.ts:130); at least one line (types/eventos.ts:186-189).

#### PRG-4 — Server-authoritative line math — **PASS**

- Stored columns are exactly `kind`, `description`, `quantity`, `unitAmount` (schema.prisma:931-945) — no total column anywhere (grep: 0 hits; schema comment :925).
- Client `total`/`lineTotal` stripped by zod object mode (types/eventos.ts:111-112) → tests `eventos-quote-api.test.ts:371` (root + line level) and :565 (never stored nor echoed).
- Scenario *Tampered total is ignored* → fee recomputed as `quantity × unitAmount` in `Prisma.Decimal` (settlement.ts:329), exactness asserted via `toString()`/`toFixed()`/`eq()` — never `toBeCloseTo` (`eventos-settlement.test.ts:1021,1037,1070`); no float in any added line (diff grep: only a doc comment mentions "float").

#### PRG-5 — Multiple equipment lines — **PASS**

- No uniqueness on `kind` in `EventQuoteLine` (schema.prisma:931-945, comment :929).
- Panel "Agregar equipo" appends rows (`EventQuotePanel.tsx:121-126`), test `eventos-admin-ui.test.tsx:258` (five rows, two "Equipamiento").
- Scenario halves compose: persistence through replace-all (any number of lines, `eventos-quote-api.test.ts:635` pattern) + settlement sums multiple lines of the same kind exactly (`eventos-settlement.test.ts:1059`).

#### PRG-6 — Quote editable until settlement — **FAIL (F-1)**

- Scenario *Edit after settlement rejected* → PASS: route.ts:86-93 returns 409 `QUOTE_LOCKED` with the exact D8 text (title "Presupuesto bloqueado", message "El presupuesto no puede modificarse porque el evento ya está liquidado" — verbatim vs event-pricing spec.md:96), rejected before validation and before any write; test `eventos-quote-api.test.ts:596` (quote unchanged).
- Scenario *Edit while closed is allowed* → PASS: test :623; no status restriction before `SETTLED` in the route.
- Scenario *Concurrent edit versus settlement* → **FAIL (F-1)**: the settlement-first branch does not reject the racing `PUT`; the `SETTLED` check runs outside the lock (route.ts:81/86 vs :103-107), contradicting design.md:101 and design.md:256.
- Lock serialization itself exists on both sides (`lockEventRow`, settlement.ts:177-182; first statement of both transactions; ordering asserted at `eventos-settlement.test.ts:1326` and `eventos-quote-api.test.ts:706`) — the ordering guarantee is real; the missing piece is the post-lock status re-check.

#### PRG-7 — Quote data-model isolation — **PASS**

- Scenario *Zero foreign keys to recurring entities* → model blocks read in full (schema.prisma:915-945): relations only to `Event`/`EventQuote`; grep `Member|Plan|Fee|Payment` in both blocks = 0; test `eventos-quote-schema.test.ts:83`; whole-schema `Event*` relation sweep (this report) = 0 recurring targets.
- Scenario *No float money* → `unitAmount Decimal` (schema.prisma:937); `Float` in the schema diff = 0; test `eventos-quote-schema.test.ts` + sweep above.
- Cascade delete on `EventQuoteLine.quote` (schema.prisma:942, migration `ON DELETE CASCADE`); `EventContract` untouched (schema diff insertions-only; test `eventos-quote-schema.test.ts:99`).

### event-settlement (SET)

#### SET-4 — Contract fee computed for all three fee modes (MODIFIED) — **PASS**

- Scenario *Percentage fee unchanged with flag OFF* → `eventos-settlement.test.ts:801` (10% of 1,000,000 = exactly 100,000) plus FIXED :791 and MIXED :811.
- Scenario *Absent flag row is OFF (fail-closed)* → :1251 (absent row → contract path, quote never read) and :1281 (non-`'true'` row → contract path).
- Scenario *Flag ON ignores the contract* → :1163 (`eventContract.findUnique` never called; fee `85518.5` from lines although a FIXED 50,000 contract exists).
- Byte-for-byte rollback path: `computePlatformFee` **1241 bytes, case-sensitive identical** between `4be9eed` and HEAD (this report's blob comparison); contract route diff vs base **empty**; flag-OFF ternary in the settlement route untouched by the diff (only QUOTE_* interception added before it).
- All computations in `Decimal` (settlement.ts:214-254); no global pricing policy introduced (no new policy code anywhere in the diff).

#### SET-7 — Quote-based platform fee when the pricing flag is ON — **PASS** (W-1)

- Formula `Σ quantity × unitAmount` in exact `Decimal`, no division/percentage/float: settlement.ts:307-332.
- Scenario *Four-kind sum is exact* → `eventos-settlement.test.ts:1021` asserts `'170518.5'`/`toFixed(2) === '170518.50'`/`eq()` — Decimal strings only.
- Scenario *Derived quantity replaces the stored placeholder* → :1048 (`0` placeholder overridden by `ticketsIssued`); the stored `0` is never read for that kind (settlement.ts:324-325).
- Scenario *Revenue is informational only* → partial: revenue stored (:1197) + structurally no revenue input to the fee function; no two-run comparative test — **W-1**.
- Scenario *Zero-fee quote is legal* → :1085 (all-zero lines → 0, no throw); route has no check that would block a 0 fee (settlement/route.ts:106-123).
- `EventSettlement` insert and `CLOSED → SETTLED` transition unchanged (settlement route diff: only lock + import + QUOTE_* mapping added).

#### SET-8 — Missing or invalid quote blocks settlement — **PASS**

- Scenario *Missing quote leaves no partial state* → `eventos-settlement.test.ts:1205`: 409, body `Presupuesto faltante` / `El evento no tiene presupuesto para calcular la comisión` / `QUOTE_MISSING` (verbatim vs spec), `create` never called, `updateMany` never called, event still `CLOSED`.
- Scenario *Invalid quote rolled back* → :1228 with the verbatim `QUOTE_INVALID` texts; nothing written.
- All four invalidity conditions individually rejected: empty set :1100, unknown kind :1106, negative `unitAmount` :1114, `quantity < 1` on non-per-ticket :1122; D8 texts pinned :1135.
- Flag OFF: `CONTRACT_MISSING`/`CONTRACT_INVALID` mapping untouched by the route diff (settlement/route.ts:163-175 identical to base context) — byte-for-byte; pre-existing contract tests green (`eventos-settlement.test.ts:650,843`).
- `QUOTE_MISSING` thrown at the call site when no row exists (settlement.ts:482-491); `QUOTE_INVALID` propagates from validation (:493). Route maps both with 409 through `QUOTE_ERROR_TEXT` (settlement/route.ts:159-162) — never falls through to the contract text.

#### SET-9 — Settlement snapshot serialized against quote edits — **FAIL (F-1)**

- Scenario *Settlement locks before reading the quote* → PASS: `lockEventRow` is the first statement inside the settlement transaction (settlement/route.ts:103) before `computeSettlementTotals` (:104); ordering asserted against every read/write including the flag read (`eventos-settlement.test.ts:1326-1363`); SQL pinned as `SELECT id FROM "Event" WHERE id = … FOR UPDATE` (settlement.ts:181).
- Scenario *Snapshot survives later edits and flag toggles* → PASS: `eventos-settlement.test.ts:1375` — settle ON at `85518.5`, flip flag OFF, rewrite quote lines; second settle → 409 `EVENT_NOT_CLOSED`, third → `SETTLEMENT_ALREADY_EXISTS`, create/transaction counts frozen, stored fee untouched.
- Requirement-body race clause ("settlement-first … rejects the later edit with `QUOTE_LOCKED`") → **FAIL (F-1)**: the racing `PUT` is not rejected when it acquires the lock after settlement commits (no post-lock status re-read; quote/route.ts:86-93 vs :103-107; design.md:256 requires it). "Already-created `EventSettlement` rows never change" → PASS (snapshot test above).

#### SET-10 — Quote fees respect the recurring-money boundary — **PASS**

- Scenario *Reporting unchanged under quote pricing* → this report's re-executed sweep: added `src`/`prisma` lines matching `MonthlyClosing|Commission|morosidad|kpis` = **0 hits**; zero FKs to `Member|Plan|Fee|Payment` on the quote models; pre-existing `tests/unit/eventos-settlement-isolation.test.ts` green in the full run; no recurring-model delegate appears in `settlement.ts` (read client is event-scoped, settlement.ts:119-152).

### event-management (EMG)

#### EMG-4 — One-off contract with configurable fee mode (MODIFIED) — **PASS**

- Scenario *Contract row survives the flag flip* → additive-only migration (no DROP/ALTER — migration.sql read in full), schema diff insertions-only, `EventContract` present and untouched (schema.prisma:627-639; `eventos-quote-schema.test.ts:99`).
- Scenario *Contract API works in both flag states* → contract route **byte-identical to base** (empty diff) and contains no reference to `event_quote_pricing_enabled`/`isEventQuotePricingEnabled` (grep: 0); pre-existing contract-route tests (`eventos-management.test.ts`) green in the full run; the page still fetches the contract unconditionally (page.tsx:51-57).
- Scenario *Fee mode still drives settlement only while OFF* → flag OFF path unchanged (SET-4 evidence); no fee computed before settlement (pre-existing guards, `eventos-settlement.test.ts:372` — ON_SALE rejected).

#### EMG-9 — Quote endpoint mirrors the contract endpoint — **PASS** (S-1)

- Guard parity: `requireOwnedEvent` + `authError()` 401/403/plain-404 mapper (quote/route.ts:19-27); tests :407 (401 both verbs), :424 (403), :437/:450 (foreign → plain 404, no disclosure).
- Scenario *Absent quote reads as null* → route.ts:50 `apiSuccess({ data: quote ?? null })`; test :467.
- Scenario *Foreign event is a plain 404* → tests :437/:450.
- Scenario *Quote pre-entry while the flag is OFF* → test :688 (200; zero reads of the pricing key; only the `events_enabled` gate read).
- Scenario *Validation failure carries Spanish detail* → test :529 (400 `VALIDATION_ERROR` + Spanish detail, nothing written); `validationDetail` at route.ts:98.
- GET deterministic order: `orderBy [{createdAt asc},{id asc}]` (route.ts:30-32), test :481.
- PUT replace-all in ONE transaction (route.ts:103-134); `EventSettlement` never touched (test :513); live in both flag states — the route never reads the flag (grep + test :688); only `GET`/`PUT` are exported (no `POST`/`DELETE` verbs, route.ts:40/78).

#### EMG-10 — Event quote panel supersedes the contract panel's pricing role — **PASS**

- Server-side flag read once per render (page.tsx:62); ON → heading "Presupuesto por evento" + `EventQuotePanel`, quote fetched only then (page.tsx:64-72, 110-119); OFF → heading "Contrato" + untouched `EventContractPanel` (page.tsx:120-130). Diff proves the OFF branch content is identical to base (only wrapped in the ternary).
- Scenario *Flag ON renders the quote panel* → `eventos-admin-ui.test.tsx:383` (heading, panel mounted, contract panel absent, quote URL fetched).
- Scenario *Flag OFF renders the contract panel unchanged* → :414 (heading, contract panel mounted, quote panel absent, quote URL never fetched).
- Scenario *Panel cannot post a total or a connectivity kind* → :285 (payload keys exactly `['lines']`, no `total`/`lineTotal` on any line, base qty `1`, per-ticket qty `0`, PUT with `?organizerId=`) and :209 (four kind rows, zero `option` roles).
- Panel requirements: base quantity disabled at 1 and per-ticket disabled with hint "Se calcula al liquidar según los tiques emitidos" (:235; EventQuotePanel.tsx:207,237-241); "Agregar equipo" (:258; :262-264); "Guardar presupuesto" (:275); Spanish voseo copy verbatim — "Ingresá el precio unitario de cada servicio." (:202), "La conectividad está incluida en el alquiler de equipamiento." (:267), "Guardá el presupuesto antes de cerrar el evento." (:271), toasts "Presupuesto guardado" / "Los importes quedan registrados para la liquidación" (:181-183); `EventContractPanel` kept, not deleted (import unchanged, file untouched by the diff).

#### EMG-11 — Platform pricing flag manageable from the platform settings UI — **PASS** (S-2 wording note)

- Registered in all three required places: `CONFIG_KEYS` (site-config/route.ts:76), `PLATFORM_ONLY_KEYS` (:129), description map (:504) with the exact spec text "Habilita el presupuesto por evento como fuente de la comisión de plataforma". The PR6 registration bug (key in `INSTITUTION_ONLY_KEYS` instead of `CONFIG_KEYS`) is confirmed fixed: `event_quote_pricing_enabled` is absent from `INSTITUTION_ONLY_KEYS` (lines 80-113) and present in both other lists; scope gates at :316 and :330.
- Fail-closed read: `gate.ts:50-58` (absent row/`''`/non-`'true'` = OFF, `clubId: null`, deterministic ordering) — identical predicate inlined in settlement (settlement.ts:464-472).
- GET auto-creates with `''` = OFF (site-config/route.ts:213-219); seed creates `'false'` OFF through the shared helper (gate-row.ts:63-65; seed.ts:123); both OFF representations fail closed.
- Scenario *Toggle flips only the next settlement's fee source* → toggle-OFF write test `site-config-pricing-flag.test.ts:283` + flag-OFF contract path (`eventos-settlement.test.ts:1251,1281`) + snapshot immutability (:1375).
- Scenario *Toggle mutates no data* → `site-config-pricing-flag.test.ts:251`: every write delegate of `event`/`eventQuote`/`eventQuoteLine`/`eventContract`/`eventSettlement` asserted never called; only that one `SiteConfig` row written at `clubId: null`.
- Scenario *Re-seed preserves the operator's choice* → `eventos-gate.test.ts:247` (flag helper) and :111 (generic helper); `ensurePlatformFlagRow` never overwrites and collapses duplicates (gate-row.ts:42-67).
- `events_enabled` stays out of the UI: absent from `CONFIG_KEYS` (lines 27-77); institution-scope toggle rejected 400 (`site-config-pricing-flag.test.ts:313`).

---

## Traceability spot-check (tasks.md ↔ specs)

tasks.md maps all 16 requirements (PRG-1…7, SET-4/7/8/9/10, EMG-4/9/10/11) with no gaps, and every task is checked `[x]`. Final-state facts from the brief were re-verified against the repository: chain merged at `110cb71` (git log), task 2.3's snapshot test present in the final tree (`eventos-settlement.test.ts:1374-1385`, landed with PR6), flag present in both `CONFIG_KEYS` and `PLATFORM_ONLY_KEYS`, `EventContract` deprecated-but-intact, flag OFF as rollback (byte-identical `computePlatformFee` proven above), rollout steps recorded in `apply-progress.md` §6.3.

## Recommendation

Do not archive until F-1 is fixed (a post-lock `status` re-check in the quote `PUT` transaction) and this verify is re-run; the fix is small and localized to `src/app/api/eventos/[id]/quote/route.ts`. W-1 and S-1…S-3 may be addressed in the same pass or tracked separately — they do not block archive.

## Recheck after correction (F-1 only)

- Fix merged as PR #56 (97c3271, issue #55): the quote PUT transaction now re-reads the event status UNDER lockEventRow and aborts with the existing 409 QUOTE_LOCKED payload, writing nothing.
- Regression test on merged master fa36626: npx vitest run tests/unit/eventos-quote-api.test.ts -> 26 passed (includes the TOCTOU case: guard sees CLOSED, post-lock re-read sees SETTLED, lock issued first, zero writes).
- Full suite at correction: 939 passed / 5 skipped; tsc --noEmit and eslint clean.
- F-1 -> RESOLVED: PRG-6 and SET-9 now hold, including the concurrent-scenario intent. Overall verdict upgrades from BLOCKED to PASS with tracked follow-ups (W-1, S-1, S-3 - non-blocking, recorded in apply-progress.md).
