# Tasks: One-Off Events Service (parallel domain)

Source of truth: `proposal.md` (locked decisions, scope, rollback, success criteria), the six specs under `specs/` (`event-management`, `event-ticketing`, `event-sectors`, `event-cantina`, `event-staff-access`, `event-settlement` — 35 requirements, 90 scenarios), and `design.md` (decisions D1–D9, sequence diagrams 1–6, data model, delivery slices S0–S6). This file only sequences the work; it adds, removes, or rewords no requirement.

Conventions: one line per task — ID, linked requirement IDs / design decision IDs, concrete deliverable, verification. Phases 1–7 mirror design slices S0–S6; phase 8 is cross-cutting verification. Every task is sized to complete in one session. Default verification for each phase: `npx tsc --noEmit`, `npm run lint`, `npm run build`, plus the task's own check.

## Phase 1: Foundation (design slice S0)

- [x] 1.1 **[EMG-6, D1, D2, D7]** Additive `prisma/schema.prisma`: `EventOrganizer` (optional additive `clubId → Club`), `Event`, `EventContract`, `EventTicketType`, `EventSector`, `EventSeatHold`, `EventProduct`, `EventProductComponent`, `EventOrder`, `EventOrderItem`, `EventTicket`, `EventRedemption`, `EventStaff`, `EventCashSession`, `EventSettlement` plus new enums; all money `Decimal`; load-bearing uniques (`EventRedemption.@@unique([token, kind])`, `EventTicket.qrToken`, `EventOrder.idempotencyKey`, `EventContract.eventId`, `EventSettlement.eventId`); only `Club` change is one optional reverse relation. — Verify: `npx prisma validate`; grep of `Event*` models for relations to `Member|Plan|Fee|Payment` returns zero; `git diff` shows no existing column, index, or enum altered.
- [x] 1.2 **[EMG-8, D9]** `src/lib/eventos/gate.ts` reader for the platform `events_enabled` key with an explicit `clubId = null AND key = 'events_enabled'` filter (Postgres treats NULLs as distinct in `@@unique([clubId, key])`, so a plain `key` lookup is wrong) and fail-closed default when the row is absent. — Verify: unit test resolves the single platform row, returns off when absent, and ignores any club-scoped key of the same name.
- [x] 1.3 **[EMG-8, D9]** Single additive `prisma migrate dev` on a clean git tree + `prisma/seed.ts` creates exactly one `events_enabled` row with `clubId = null`, guarded against duplicate rows on re-seed. — Verify: migration applies on a clean tree and is additive only; seed run twice leaves exactly one row; rollback = flag off, no data migration.
- [x] 1.4 **[D8, STA-4, EMG-8]** `src/lib/eventos/guard.ts` mirroring the *shape* of `src/lib/access.ts` (`AuthError` with HTTP status + returned context) with an organizer context and a staff context (`staffId`, `eventId`, `role`), composing the D9 gate check so gate-off maps to 404; never reads `AdminRole`, institution membership status, or `active_institution_id`. — Verify: guard unit tests (gate off → 404, no session → 401, wrong role/event → 403); grep shows no `requireInstitution` import under `src/lib/eventos/*`.
- [x] 1.5 **[EMG-8, design diagram 6]** Probe route/page exercising gate-off and gate-on behavior: off → event route responds 404, no event navigation rendered, event staff login rejected; on → access granted by role; nothing outside the event subsystem changes. — Verify: manual check in both states plus a request to an existing member route confirming unchanged behavior.

## Phase 2: Event management (design slice S1)

- [x] 2.1 **[EMG-1, D1]** Organizer ABM endpoints and organizer context wiring: standalone organizer (no `clubId`) and institution-linked organizer both create events through `Event.organizerId` only; the guard never queries `Club` and reads `EventOrganizer.clubId` only as ownership scope. — Verify: tests — standalone organizer creates an event with no `Club` link; two organizers list only their own events; grep confirms no `club` query in the event guard.
- [x] 2.2 **[EMG-2]** Event CRUD under `/api/eventos/*` (management) with organizer scoping, plus `/admin/eventos` management screens; create/update requests validate without any `Member`, `Fee`, or `Payment` reference. — Verify: scoping test (organizer sees only its own events) and a create request with zero member data succeeding.
- [x] 2.3 **[EMG-3]** Forward-only lifecycle transition helper for `DRAFT → PUBLISHED → ON_SALE → CLOSED → SETTLED`. — Verify: unit tests — forward transition succeeds; backward transition (e.g. `CLOSED → ON_SALE`) rejected with state unchanged; settlement rejected until `CLOSED`.
- [x] 2.4 **[EMG-4]** `EventContract` ABM with `eventId @unique` (exactly one contract per event) storing `feeMode FIXED|PERCENTAGE|MIXED` plus `fixedAmount?`/`percentage?` as `Decimal`; no global or default fee mode applied. — Verify: test stores `PERCENTAGE` verbatim with no default; no fee computed while the event is still on sale.
- [x] 2.5 **[EMG-5]** Per-instance isolation: all dates, config, capacity, and closing state read and written through the event's own `eventId`; no shared state between instances of the same contract. — Verify: tests — changing one event's dates/capacity leaves a sibling event untouched; settling one event leaves the other's state and totals unaffected.

## Phase 3: Event staff access (design slice S2)

- [x] 3.1 **[STA-1]** `EventStaff` ABM: roles `PUERTA|CAJA|CANTINA`, exactly one `eventId`, `validFrom/validTo` validity window; `AdminRole` enum untouched. — Verify: test — staff record references exactly one event and grants no access to another; `git diff` of the `AdminRole` enum is empty; assignment past `validTo` rejected at login.
- [x] 3.2 **[STA-2]** PIN login built on the proven SHA-256 hash + expiry + attempt-counter pattern (`pinHash`, `pinExpiresAt`, `attempts`), no plaintext stored, lock at attempt limit. — Verify: tests — correct PIN succeeds below the limit; counter at limit locks further attempts; expired credential rejected; inspected row contains only hash, expiry, and counter.
- [x] 3.3 **[STA-3]** Short-lived signed session cookie for staff, revalidated against the `EventStaff` row on every request (revocation = row change); session never outlives its assignment. — Verify: tests — session past TTL rejected with re-auth required; assignment revoked before TTL makes the live session fail.
- [x] 3.4 **[STA-4, D8]** Scope enforcement in the event guard: session `eventId` must equal the route's event on every request, and the role matrix denies `PUERTA` from member/fee/closing endpoints and cash-session operations. — Verify: tests — staff session for event A denied on event B screens; `PUERTA` and `CANTINA` requests for member/fee/monthly-closing data denied.

## Phase 4: Event ticketing (design slice S3)

- [x] 4.1 **[TIC-1, D4]** Ticket type ABM (`GENERAL|ANTICIPADA|CORTESIA`, `price Decimal`, `cap?`, `perOrderLimit?`, `remaining`, `@@unique([eventId, name])`) with every `remaining` write going through `src/lib/eventos/stock.ts` as `updateMany ... remaining >= qty` with decrement. — Verify: tests — cap of 1 rejects qty 2; per-order limit of 4 rejects 5 units; two concurrent purchases of the last unit → exactly one succeeds and issued tickets stay within cap.
- [x] 4.2 **[TIC-2, D7]** Decimal money in ticketing: stored price `1500.50` exact and order totals summed in `Decimal`; no `Float` in ticketing models or computations. — Verify: unit tests — stored value exact with no rounding; 3-ticket total is an exact `Decimal` sum; grep shows no `Float` money column in ticketing models.
- [x] 4.3 **[TIC-3, D2]** Public checkout creating its own `EventOrder` (`status PENDING`, `idempotencyKey @unique`, `total Decimal`) reusing the existing `stripe.ts` / `mercadopago.ts` libraries for session/preference creation; no `Payment` row created. — Verify: Mercado Pago sandbox preference created for an event order; `git diff` shows `src/app/api/checkout/**` and `src/app/api/webhooks/**` unmodified.
- [x] 4.4 **[TIC-3, load-bearing #3]** Event-owned webhook handler confirming `PENDING → PAID` idempotently inside a transaction, issuing `EventTicket` (`qrToken @unique`), and emailing the QR via Resend. — Verify: test — gateway re-delivery of the same notification neither double-confirms the order nor issues a second ticket.
- [x] 4.5 **[TIC-4, D6]** `src/lib/eventos/qr.ts`: HMAC sign/verify over the fixed payload `{ticketId, eventId, nonce}` + signature, constant-time comparison, env-provided secret; QR generated only on confirmed purchase. — Verify: unit test decodes an issued token and asserts the exact field set with no buyer name/email/document/phone, and that an altered payload fails verification with no redemption write.
- [x] 4.6 **[TIC-5, D3]** Door redemption endpoint (`POST /api/event-staff/redemptions`): transactional insert of `EventRedemption(token, kind = ENTRY)` guarded solely by `@@unique([token, kind])`; constraint violation (`P2002`) mapped to 409; any app-level pre-check documented as non-authoritative UX only. — Verify: integration tests against Postgres — first scan commits; simultaneous second scan fails on the constraint with rollback leaving no row; retry after a rolled-back transaction succeeds.
- [x] 4.7 **[TIC-6]** Redemption validates event state and the sale/redemption window before inserting; rejection writes no redemption row. — Verify: tests — scan before the window opens rejected with no row; scan after the event is no longer redeemable rejected.
- [x] 4.8 **[TIC-1, design diagram 1]** Lazy TTL sweep releasing the `remaining` cap hold of abandoned `PENDING` orders (TTL value from configuration; open question in design). — Verify: test — expired pending hold returns `remaining` to the pool; a live hold is untouched.
- [x] 4.9 **[TIC-3, design route table]** Public event page `src/app/eventos/[slug]` rendering event detail, its ticket types, and the `?checkout=success|cancel|failure|pending` result states carried by the gateway redirects; plain 404 under gate-off (D9). — Verify: tests — gate-off renders 404; unknown or `DRAFT` slug renders 404; a published event renders with its checkout result banner.
- [x] 4.10 **[TIC-3]** Public buy flow UI (quantity selection + buyer form posting to `/api/eventos/public/checkout`). Gap recorded during the Phase 1–4 review: the checkout API exists but no screen reaches it, so this task must land before a real buyer can purchase.

## Phase 5: Event sectors (design slice S4)

- [x] 5.1 **[SEC-1]** Layout ABM: `EventSector` with kind `SECTOR|TABLE|LOCATION`, `capacity`, bound to exactly one `eventId`; layouts never shared across events. — Verify: tests — sector created for one event is stored against that event only; adding a table to event A leaves event B's layout unchanged.
- [x] 5.2 **[SEC-2, D4]** Capacity accounting through `src/lib/eventos/stock.ts` only: `occupied` moves exclusively via `updateMany ... occupied >= n` increment/decrement; zero-row match is the rejection. — Verify: tests — placement within capacity succeeds (7→8); placement beyond capacity rejected with occupancy unchanged; two concurrent reservations for the last seat → exactly one succeeds.
- [x] 5.3 **[SEC-3]** `EventSeatHold` with `expiresAt`, lazy release of expired holds returning capacity, and confirmation converting an active hold into a confirmed placement. — Verify: tests — expired hold released and the seat reservable by a new buyer; hold confirmed within TTL survives expiry; expired hold cannot block a new buyer.

## Phase 6: Event cantina (design slice S5)

- [x] 6.1 **[CAN-1]** Cantina catalog ABM: `EventProduct` with `Decimal` price scoped to the event, plus `EventProductComponent` for combos. — Verify: tests — product stored against its event only with exact `Decimal` price; a combo sale decrements its components from the same event's stock.
- [x] 6.2 **[CAN-2, D4]** Two-pool stock model in `src/lib/eventos/stock.ts`: a sale decrements `stock` (`updateMany ... stock >= qty`) and increments `pendingDelivery` in the same statement; a `DELIVERY` handover decrements `pendingDelivery` (`pendingDelivery >= qty`); a zero-row match is the rejection and there is no read-modify-write arithmetic in application code. — Verify: tests — stock 5 minus 2 → 3 with `pendingDelivery` +2; insufficient guard → 0 rows and stock unchanged; two concurrent sales of the last unit → exactly one matches; grep confirms no app-side stock arithmetic.
- [x] 6.3 **[CAN-2, CAN-6]** POS sale endpoint for `CAJA`/`CANTINA` staff: creates an `EventOrder` against the open cash session and applies the conditional stock update in one transaction; a closed session rejects further sales. — Verify: tests — sale commits (stock 5→4, `pendingDelivery` +1); sale against a closed session rejected with no stock change.
- [x] 6.4 **[CAN-3, CAN-4, D3]** `DELIVERY` redemption: handover screen listing each item and exact quantity to confirm, then a transactional insert of `EventRedemption(token, kind = DELIVERY)` with per-component `pendingDelivery` guards that roll back the whole transaction on a zero-row match. — Verify: tests — double delivery at two stations → 409 via the constraint; an `ENTRY` redemption does not satisfy a `DELIVERY` of the same token; the same token holding one `ENTRY` and one `DELIVERY` is allowed; stock inconsistency rolls back with no redemption row.
- [x] 6.5 **[CAN-6]** Cash session lifecycle: open/close/count restricted to role `CAJA`, bound to exactly one event and staff member, recording `openingCash`, `closingCount`, and `closedAt`; sessions never span events. — Verify: tests — `CAJA` opens and closes with counted amount recorded; `PUERTA` denied on open/close/count; a session opened for event A rejected when used against event B.

## Phase 7: Event settlement (design slice S6)

- [x] 7.1 **[SET-1, EMG-3]** Settlement endpoint running only for an event in `CLOSED`, computing from that event's own records only, rejecting with 409 while any `EventCashSession` is `OPEN`, inserting `EventSettlement` (`eventId @unique`, idempotent) and transitioning `CLOSED → SETTLED`. — Verify: tests — settlement requested in `ON_SALE` rejected; open session blocks settlement until closed; a second settlement attempt is rejected; totals derived solely from that event's records.
- [x] 7.2 **[SET-2]** Issued vs redeemed vs unredeemed ticket counts, with redemptions counted at most once per `(token, kind)`. — Verify: test — 100 issued / 92 redeemed / 8 unredeemed; a token protected by the unique key contributes one redemption per kind only.
- [x] 7.3 **[SET-3]** Cantina reconciliation of stock sold vs stock delivered with an explicit difference report. — Verify: tests — all delivered → quantities match; 50 sold / 47 delivered → reports the 3-unit difference.
- [x] 7.4 **[SET-4, D7]** Platform fee computed from the event contract in `Decimal` for all three modes: `FIXED` = agreed amount, `PERCENTAGE` = percentage of event revenue, `MIXED` = both combined; no global pricing policy. — Verify: tests — FIXED 50,000 → 50,000; PERCENTAGE 10% of 1,000,000 → 100,000 exact; MIXED 20,000 + 5% of 400,000 → 40,000.
- [x] 7.5 **[SET-6]** Cash arqueo reconciliation: summed `closingCount` of the event's closed cash sessions vs its recorded POS sales, reporting any difference. — Verify: tests — counted cash equals recorded sales → no difference; counted cash 3,000 short → reports the 3,000 difference.
- [x] 7.6 **[SET-5, D2]** Settlement exclusion: settlement code reads/writes only event-owned records and never touches `MonthlyClosing`, `Commission`, `reports/morosidad`, or `kpis.ts`; settlement models carry zero FKs to `Member|Plan|Fee|Payment`. — Verify: grep of settlement code and models for those symbols/relations returns zero; inspection of `EventSettlement` shows no recurring-money relation.

## Phase 8: Verification and regression

- [x] 8.1 **[EMG-7, TIC-7, SEC-4, CAN-5, D5]** Online-only static sweep: no offline mode, PWA/service-worker queue, local hold, offline QR validation, or conflict-reconciliation path anywhere in event code. — Verify: grep for service-worker/queue/local-hold/offline-validation patterns under `src/lib/eventos/*`, `src/app/api/eventos/**`, `src/app/api/event-staff/**`, `src/app/eventos/**` returns none; code review confirms a failed request fails the operation with no deferred submission.
- [x] 8.2 **[EMG-6, SET-5, D2]** Regime-boundary gate: zero FKs from any `Event*` model to `Member|Plan|Fee|Payment`, and zero diff in the recurring-money files (`src/lib/access.ts`, `src/lib/auth.ts`, `src/app/api/checkout/**`, `src/app/api/webhooks/**`, `src/lib/reports.ts`, `src/lib/kpis.ts`, `MonthlyClosing` paths). — Verify: scripted grep over `schema.prisma` event models plus `git diff --stat` on the listed paths showing no changes.
- [x] 8.3 **[regression, success criteria 7]** Existing fee, payment, closing, and ARCA flows untouched: run the full pre-existing test suite (including `arca.test.ts`, fee, and closing tests) against the branch, plus `npx tsc --noEmit`, `npm run lint`, `npm run build`, with no edits to any pre-existing test file; confirm no ARCA/`Comprobante` emission path was added for events (explicitly out of scope). — Verify: all pre-existing tests green without modification; no event emission code exists; failure of any pre-existing test blocks the change.
- [x] 8.4 **[success criteria, rollback plan]** Rollout rehearsal: ship with `events_enabled` off, walk the proposal's success criteria end-to-end (organizer sells a QR ticket; second scan rejected by the constraint; concurrent stock safe; `DELIVERY` handover exact; staff isolated from member data; settlement excluded from `MonthlyClosing`/morosidad/KPIs), then confirm flag-off rollback (404 + nav hidden + staff login rejected). — Verify: recorded checklist of all 7 success criteria plus the rollback check.

### Rollout checklist (recorded 2026-12-10)

Flag-off rollback proven fail-closed; each success criterion is backed by the named test evidence. A live gateway rehearsal (real Stripe/Mercado Pago sandbox purchase) is deferred to deploy time — deploy and payment credentials are operator-owned.

| # | Success criterion | Evidence |
|---|-------------------|----------|
| 1 | Organizer sells a QR ticket | `tests/unit/eventos-qr.test.ts` (signed HMAC issuance) + `eventos-checkout.test.ts` (checkout) + `eventos-webhooks.test.ts` (payment confirms order) |
| 2 | Second scan rejected by the constraint | `tests/integration/eventos-redemption.test.ts:195` — real `P2002` → `ALREADY_REDEEMED`, no second row |
| 3 | Concurrent stock safe | `tests/unit/eventos-stock.test.ts:87,255` — exactly one of two concurrent buyers takes the last unit/seat |
| 4 | `DELIVERY` handover exact | `tests/unit/eventos-delivery.test.ts:513` — preview shows each item and exact quantity; confirm drains union, double delivery 409 |
| 5 | Staff isolated from member data | `tests/unit/eventos-staff.test.ts:452` — no role grants any member/fee/payment/closing capability |
| 6 | Settlement excluded from recurring reporting | `tests/unit/eventos-settlement-isolation.test.ts` — settlement sources contain zero `MonthlyClosing`/`Commission`/`morosidad`/`kpis` references; `EventSettlement` has no recurring FK |
| 7 | Flag-off rollback | `eventos-gate.test.ts` (fail-closed when platform row absent), `src/app/api/event-staff/login/route.ts:41` (`requireEventGate` → 404), `src/components/admin/AdminSidebar.tsx:19` (nav resolved server-side; `tests/unit/eventos-admin-ui.test.tsx`) |

## Traceability

Every requirement from the six specs maps to at least one task. Requirement IDs are defined here (specs use titles, not IDs): `EMG` = event-management, `TIC` = event-ticketing, `SEC` = event-sectors, `CAN` = event-cantina, `STA` = event-staff-access, `SET` = event-settlement.

| ID | Requirement | Tasks |
|----|-------------|-------|
| EMG-1 | Organizer root with optional club link | 1.1, 2.1 |
| EMG-2 | Event CRUD | 2.2 |
| EMG-3 | Event lifecycle transitions | 2.3, 7.1 |
| EMG-4 | One-off contract with configurable fee mode | 2.4 |
| EMG-5 | Independent event instances | 2.5 |
| EMG-6 | Isolation from the recurring-money domain | 1.1, 8.2 |
| EMG-7 | Online-only operation | 8.1 |
| EMG-8 | Platform feature gate | 1.2, 1.3, 1.4, 1.5 |
| TIC-1 | Ticket types with caps and per-order limits | 4.1, 4.8 |
| TIC-2 | Money uses Decimal | 4.2 |
| TIC-3 | Public checkout reusing existing payment providers | 4.3, 4.4 |
| TIC-4 | QR issuance as signed HMAC token | 4.5 |
| TIC-5 | Redemption idempotency enforced by the database | 4.6 |
| TIC-6 | QR redemption validates event state and window | 4.7 |
| TIC-7 | Online-only ticketing | 8.1 |
| SEC-1 | Sectors, tables, and locations | 5.1 |
| SEC-2 | Capacity accounting | 5.2 |
| SEC-3 | TTL-bound reservations release expired holds | 5.3 |
| SEC-4 | Online-only seat operations | 8.1 |
| CAN-1 | Product and combo catalog | 6.1 |
| CAN-2 | Atomic stock via conditional updateMany | 6.2, 6.3 |
| CAN-3 | DELIVERY redemption shows exactly what to hand over | 6.4 |
| CAN-4 | Redemption idempotency enforced by the database | 6.4 |
| CAN-5 | Cantina requires connectivity | 8.1 |
| CAN-6 | Shift and cash session lifecycle | 6.3, 6.5 |
| STA-1 | Temporary event-scoped roles | 3.1 |
| STA-2 | PIN authentication with hash, expiry, and attempt counter | 3.2 |
| STA-3 | Short-lived sessions | 3.3 |
| STA-4 | Hard isolation from member, fee, and institution data | 1.4, 3.4 |
| SET-1 | Settlement runs per closed event | 7.1 |
| SET-2 | Issued versus redeemed tickets | 7.2 |
| SET-3 | Stock sold versus delivered | 7.3 |
| SET-4 | Contract fee computed for all three fee modes | 7.4 |
| SET-5 | Event totals excluded from recurring-money reporting | 7.6, 8.2 |
| SET-6 | Cash arqueo reconciled at settlement | 7.5 |

Coverage: 35 of 35 requirements mapped; gaps: none.

Design decisions: D1 → 1.1, 2.1; D2 → 1.1, 4.3, 7.6, 8.2; D3 → 4.6, 6.4; D4 → 4.1, 5.2, 6.2; D5 → 8.1; D6 → 4.5; D7 → 1.1, 4.2, 7.4; D8 → 1.4, 3.4; D9 → 1.2, 1.3, 1.4, 1.5. All nine covered.

## Review Workload Forecast

| Field | Value |
|-------|-------|
| estimated_changed_lines | ~4,700 (range 4,300–5,200) |
| chained_prs_recommended | Yes |
| budget_400_risk | High |
| decision_needed_before_apply | Yes |

**Basis for `estimated_changed_lines`:** 13 new Prisma models + 7 enums ≈ 350; `src/lib/eventos/*` (gate, guard, qr, stock, settlement, sweep) ≈ 700; ~30 API route handlers (checkout, webhooks, management, staff, redemption, POS, cash, settlement) ≈ 1,400; ~15 public/management/staff screens ≈ 1,200; unit/integration tests for the named scenarios ≈ 900; seed, config, and small wiring ≈ 150. Excludes generated migration files, lockfiles, and build output. Authored lines only (additions + deletions).

**decision_needed_before_apply: Yes** — the delivery strategy is `ask-on-risk` with a 400-line budget; this 6-capability change is roughly 12× the budget, so a chain strategy (and any size exceptions) must be approved before implementation starts.

**recommended_slices** (stacked PRs to main — each slice ships behind the off-by-default `events_enabled` gate, so no feature-branch integration is required; every slice is independently verifiable):

1. **PR 1 — Foundation (Phase 1, tasks 1.1–1.5, S0):** schema, migration, seed, gate helper with the NULL-unique filter, event guard, gate probe. Prerequisite for every later PR.
2. **PR 2 — Event management (Phase 2, tasks 2.1–2.5, S1).**
3. **PR 3 — Staff access (Phase 3, tasks 3.1–3.4, S2).** Before ticketing/cantina, which need staff context.
4. **PR 4a — Ticketing sale (Phase 4, tasks 4.1–4.5, S3):** ticket types, Decimal money, checkout, webhooks, QR.
5. **PR 4b — Ticketing redemption (Phase 4, tasks 4.6–4.8, S3):** door redemption, window checks, TTL sweep. Split from 4a because together they exceed the budget.
6. **PR 5 — Sectors (Phase 5, tasks 5.1–5.3, S4).**
7. **PR 6a — Cantina catalog/stock/POS (Phase 6, tasks 6.1–6.3, S5).**
8. **PR 6b — Cantina delivery + cash sessions (Phase 6, tasks 6.4–6.5, S5).** Split from 6a for review size.
9. **PR 7 — Settlement (Phase 7, tasks 7.1–7.6, S6).** Lands last; reads every earlier slice.
10. **PR 8 — Verification & regression (Phase 8, tasks 8.1–8.4).** Online-only sweep, isolation gate, regression suite, rollout rehearsal; flag flip happens here or after merge.

No slice is expected to fit under 400 lines alone except PR 5, PR 6b, and PR 8; if the maintainer prefers fewer PRs, the alternative is requesting a `size:exception` on PR 4 and PR 6 rather than splitting.
