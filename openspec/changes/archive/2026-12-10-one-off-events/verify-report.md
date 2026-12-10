# Verify Report — OpenSpec change `one-off-events`

- **Change**: `openspec/changes/one-off-events`
- **Branch**: `feat/one-off-events` (working tree clean except the untracked user file `manual/comprobante de pago.pdf`, which was never touched)
- **Verifier**: independent verify-phase sub-agent (manual `sdd-verify` fallback; no project skill applied)
- **Date**: 2026-12-10

## 1. Status

`success`

## 2. Executive summary

All 35 requirements across the six specs have an implementing file and at least one test that exercises their scenarios; the full suite passes with **842 passed / 5 skipped**, the Postgres-gated redemption integration suite passes **5/5**, and `tsc --noEmit` exits **0**. The isolation boundary holds: a schema scan of every `Event*` model finds **zero** foreign keys to `Member | Plan | Fee | Payment`, no event code path reads the Club table or any recurring-money delegate, and `git diff master...HEAD` shows the schema as purely additive (428 insertions, 0 deletions, `AdminRole` untouched) with no existing checkout or webhook file modified. Findings: **0 CRITICAL, 5 WARNING, 2 SUGGESTION** — all five warnings are coverage/recording gaps rather than broken requirements (mock-only concurrency proofs for cap/seat/stock races, no scenario test for three online-only requirements, three diff-verified scenarios without an automated test, the additive-but-recorded-nowhere edit of `src/lib/mercadopago.ts`, and two design open questions whose implementations were never written back into `design.md`). No spec requirement is unmet, no spec scenario passes on a weaker assertion of outcome (the weaker part is the *fixture* — mocked vs. real DB — noted below), and no invented requirement was found in the specs.

## 3. Artifacts

- `openspec/changes/one-off-events/verify-report.md` (this file — the only file written by this verification)

## 4. Per-spec coverage (35 requirements, 90 scenarios)

Verdicts: **PASS** = requirement and its scenarios are implemented and tested; **PASS\*** = implemented and verified, but the scenario evidence is partial (see findings).

### 4.1 `event-management` (8 requirements / 19 scenarios)

| # | Requirement | Implementation evidence | Test evidence | Verdict |
|---|-------------|------------------------|---------------|---------|
| 1 | Organizer root with optional club link | `prisma/schema.prisma:566` (`EventOrganizer.clubId?`), `:588/605` (mandatory `Event.organizerId`); `src/lib/eventos/guard.ts:220-253` (reads organizer's own `clubId` only, no `Club` query) | `tests/unit/eventos-management.test.ts:104` (standalone organizer), `:122` (foreign clubId rejected); `tests/unit/eventos-guard.test.ts:146,157,176,184` (institution scope + "never queries the Club table") | PASS |
| 2 | Event CRUD | `src/app/api/eventos/route.ts:34,61`; `src/app/api/eventos/[id]/route.ts:61,77,129` (GET/PATCH/DELETE, organizer-scoped) | `eventos-management.test.ts:143,156` (disjoint lists), `:173` (create with zero member data), `:459` (delete) | PASS |
| 3 | Event lifecycle transitions | `src/lib/eventos/lifecycle.ts:42-98` (forward-only, conditional `updateMany`); `src/app/api/eventos/[id]/transition/route.ts:18` | `tests/unit/eventos-lifecycle.test.ts:24-160` (forward, backward rejected, settle-before-CLOSED); `eventos-management.test.ts:332-364` | PASS |
| 4 | One-off contract with configurable fee mode | `prisma/schema.prisma:626-638` (`EventContract.eventId @unique`, `feeMode`, Decimal amounts); `src/app/api/eventos/[id]/contract/route.ts:41,66` | `eventos-management.test.ts:273-331` (PERCENTAGE verbatim, no default, no fee computed at store time) | PASS |
| 5 | Independent event instances | per-`eventId` FKs on every child model (`schema.prisma:588-623`); all writes keyed by `eventId` (`[id]/route.ts:93`, `[id]/ticket-types/route.ts:77`) | `eventos-management.test.ts:383-415`; `eventos-settlement.test.ts:866` (sibling event excluded from every total) | PASS |
| 6 | Isolation from the recurring-money domain | zero FKs to `Member\|Plan\|Fee\|Payment` in all 17 `Event*` models (verified by schema scan, this run); `src/lib/eventos/settlement.ts:7-12` | `tests/unit/eventos-settlement-isolation.test.ts:97` (FK check covers **`EventSettlement` only**); no test asserts the all-models claim or the "Club altered additively" claim (diff-verified this run) | PASS\* (finding W3) |
| 7 | Online-only operation | no offline/PWA/queue artifact anywhere under `src/lib/eventos/**`, `src/app/{eventos,admin/eventos,api/eventos,api/event-staff}/**` (grep this run: 0 matches for serviceWorker/workbox/indexedDB) | `tests/unit/eventos-buy-flow.test.ts:263` (checkout fails fast with no queue); the "no reconciliation path" half is a static sweep only (task 8.1) | PASS\* (finding W2) |
| 8 | Platform feature gate | `src/lib/eventos/gate.ts:33-43` (`clubId: null` + fail-closed); `src/lib/eventos/guard.ts:200-204` (404); `src/app/admin/eventos/layout.tsx:18`; `src/components/admin/AdminSidebar.tsx:19`; `src/lib/eventos/public-page.ts:193`; `src/app/api/event-staff/login/route.ts:41` | `eventos-gate.test.ts:15-153`; `eventos-guard.test.ts:80-104`; `eventos-probe.test.ts:37,49`; `eventos-admin-ui.test.tsx:32,42`; `eventos-public-page.test.ts:64,75` | PASS |

### 4.2 `event-ticketing` (7 requirements / 17 scenarios)

| # | Requirement | Implementation evidence | Test evidence | Verdict |
|---|-------------|------------------------|---------------|---------|
| 1 | Ticket types with caps and per-order limits | `src/lib/eventos/stock.ts:104-158` (guarded `remaining >= qty`), `:279` (per-order predicate); `src/app/api/eventos/[id]/ticket-types/route.ts` | `eventos-stock.test.ts:74` (cap 1 rejects qty 2), `:87` (concurrency — **mocked**), `:147` (per-order 4 rejects 5); `eventos-ticket-types.test.ts:219-520`; TTL sweep `eventos-order-sweep.test.ts:141-247` | PASS\* (finding W1) |
| 2 | Money uses Decimal | `schema.prisma:645` (`price Decimal`), `:747` (`total Decimal`); Decimal arithmetic in `public/checkout/route.ts:323-326` | `eventos-ticket-types.test.ts:160` (1500.50 exact), `:188` (exact sum), `:200` (no `Float` column in any `Event*` model) | PASS |
| 3 | Public checkout reusing existing payment providers | `src/app/api/eventos/public/checkout/route.ts:161,146` (calls `createMercadoPagoPreference` / `createStripeCheckoutSession`); new handlers `src/app/api/webhooks/eventos/{mercadopago,stripe}/route.ts` | `eventos-checkout.test.ts:175` (PENDING order, **no `Payment` row**), `:486`; `eventos-webhooks.test.ts:256,310` (re-delivery idempotent); `git diff master...HEAD -- src/app/api/checkout src/app/api/webhooks` shows only the two NEW `eventos/` handlers (0 modified existing files) | PASS\* (finding W4 — `src/lib/mercadopago.ts` itself was extended) |
| 4 | QR issuance as signed HMAC token | `src/lib/eventos/qr.ts:81-145` (fixed `{ticketId,eventId,nonce}` + `timingSafeEqual`); `src/lib/eventos/ticketing.ts:239` (sign on confirm), `:398` (QR data URL) | `eventos-qr.test.ts:38-166` (exact field set, no PII, tampered fails); `eventos-webhooks.test.ts:257` (confirmed purchase issues + emails QR) | PASS |
| 5 | Redemption idempotency enforced by the database | `schema.prisma:826` (`@@unique([token, kind])`); `src/app/api/event-staff/redemptions/route.ts:186-191` (transactional insert), `:214-222` (P2002 → 409, no app pre-check as defense) | **`tests/integration/eventos-redemption.test.ts:180,195,217,229,250` — 5/5 against real Postgres (PGlite + repo migrations)**; unit `eventos-redemption.test.ts:127-160` | PASS |
| 6 | QR redemption validates event state and window | `redemptions/route.ts:83` (`ON_SALE`/`CLOSED` redeemable), `:138-163` (status + window rejections write no row) | `eventos-redemption.test.ts:241-330` (window not open, window closed, DRAFT/PUBLISHED/SETTLED rejected, CLOSED still redeemable) | PASS |
| 7 | Online-only ticketing | no offline QR validation path (grep this run: 0 matches) | **no scenario test** — covered only by task 8.1 static sweep | PASS\* (finding W2) |

### 4.3 `event-sectors` (4 requirements / 9 scenarios)

| # | Requirement | Implementation evidence | Test evidence | Verdict |
|---|-------------|------------------------|---------------|---------|
| 1 | Sectors, tables, and locations | `schema.prisma:666-682` (`EventSector.eventId`, composite FKs); `src/app/api/eventos/[id]/sectors/route.ts:94,118,159,250` | `eventos-sectors.test.ts:291` (stored against route event only), `:310` (event B layout unaffected) | PASS |
| 2 | Capacity accounting | `src/lib/eventos/stock.ts:197-256` (`occupied <= capacity - qty` CAS + `gte` release) | `eventos-stock.test.ts:225` (7→8), `:242` (beyond capacity rejected), `:255` (last-seat concurrency — **mocked**) | PASS\* (finding W1) |
| 3 | TTL-bound reservations release expired holds | `schema.prisma:685-698` (`EventSeatHold.expiresAt`); `src/lib/eventos/seat-holds.ts` | `eventos-sectors.test.ts:622` (expired hold released beforehand), `:661` (hold confirmed within TTL survives), `:720` (double-sweep race returns capacity once) | PASS |
| 4 | Online-only seat operations | no offline hold queue / reconciliation path (grep this run: 0 matches) | **no scenario test** — task 8.1 static sweep only | PASS\* (finding W2) |

### 4.4 `event-cantina` (6 requirements / 16 scenarios)

| # | Requirement | Implementation evidence | Test evidence | Verdict |
|---|-------------|------------------------|---------------|---------|
| 1 | Product and combo catalog | `schema.prisma:700-742` (Decimal price, same-event composite component FKs); `src/app/api/eventos/[id]/products/route.ts:104,140,199,281` | `eventos-cantina.test.ts:161,270` (Decimal exact), `:297` (foreign-event component rejected), `:701-759` (combo fan-out) | PASS |
| 2 | Atomic stock via conditional updateMany | `src/lib/eventos/stock.ts:374-399` (`stock >= qty` + `pendingDelivery` increment in ONE statement), `:414-426` (delivery guard) | `eventos-cantina.test.ts:625` (5−2=3), `:645` (zero-row rejection), `:661` (concurrency — **mocked**), `:914` (no app-side arithmetic) | PASS\* (finding W1) |
| 3 | DELIVERY redemption shows exactly what to hand over | `src/app/api/event-staff/deliveries/route.ts:92-130` (GET preview), `deliveries/preview.ts` (combo expansion), `:141-209` (confirm) | `eventos-delivery.test.ts:513-569` (each item + exact quantity), `:576` (preview), `:668` (drain fan-out) | PASS |
| 4 | Redemption idempotency enforced by the database | `schema.prisma:826`; `deliveries/route.ts:168-197` (insert first, P2002 → 409 `ALREADY_DELIVERED`, guard rollback) | `eventos-delivery.test.ts:771` (double delivery → 409, one row), `:793` (ENTRY ≠ DELIVERY), `:806` (ENTRY + one DELIVERY allowed) | PASS |
| 5 | Cantina requires connectivity | no offline POS queue (grep this run: 0 matches); `pos/route.ts:34-36` | **no scenario test** — task 8.1 static sweep only | PASS\* (finding W2) |
| 6 | Shift and cash session lifecycle | `src/app/api/event-staff/cash-sessions/route.ts:79-121` (open, CAJA-only), `:135-192` (close with count, guarded `status: 'OPEN'`); partial unique index `prisma/migrations/20261207190100_one_open_cash_session_per_staff_event/migration.sql`; `pos/route.ts:137-141` (closed session rejects sales) | `eventos-cash-sessions.test.ts:177` (CAJA opens), `:273,294` (count recorded, closed rejects sales), `:196,308` (PUERTA denied), `:354` (event A session rejected on event B); `eventos-pos.test.ts:304` | PASS |

### 4.5 `event-staff-access` (4 requirements / 13 scenarios)

| # | Requirement | Implementation evidence | Test evidence | Verdict |
|---|-------------|------------------------|---------------|---------|
| 1 | Temporary event-scoped roles | `schema.prisma:830-851` (`EventStaff` roles, `validFrom/validTo`); `src/app/api/eventos/[id]/staff/route.ts:59-207` | `eventos-staff.test.ts:104-214` (route-event binding, validity window rejected at login `:286`); `AdminRole` untouched verified by `git diff master...HEAD -- prisma/schema.prisma` (no `AdminRole` hunk) — **no automated test** | PASS\* (finding W3) |
| 2 | PIN authentication with hash, expiry, attempt counter | `src/lib/eventos/pin.ts:16-59` (SHA-256 + pepper, `PIN_ATTEMPT_LIMIT = 5`); `src/app/api/event-staff/login/route.ts:39-132` (lock at limit, reset on success, counter cap) | `eventos-staff.test.ts:222` (correct PIN), `:254` (lock), `:275` (expired), `:347` (no plaintext stored) | PASS |
| 3 | Short-lived sessions | `guard.ts:140-190` (HMAC token + absolute `exp`), `:267-331` (per-request row revalidation, `validTo`/PIN/event-end bounds); `login/route.ts:97-112` (cookie capped by `validTo`) | `eventos-staff.test.ts:392-420`; `eventos-guard.test.ts:247-341` (revocation, expiry, role/event change) | PASS |
| 4 | Hard isolation from member, fee, institution data | `src/lib/eventos/roles.ts:26-30` (no member/fee/closing capability exists); `guard.ts:14-19` (never reads `AdminRole`, `Club.status`, `active_institution_id`); no event route hangs off member/admin-member endpoints | `eventos-staff.test.ts:452` (no capability for member/fee/payment/closing), `eventos-guard.test.ts:184` (no `Club` query); denial is proven **structurally**, not by an end-to-end member-endpoint request | PASS\* (finding S1) |

### 4.6 `event-settlement` (6 requirements / 16 scenarios)

| # | Requirement | Implementation evidence | Test evidence | Verdict |
|---|-------------|------------------------|---------------|---------|
| 1 | Settlement runs per closed event | `src/app/api/eventos/[id]/settlement/route.ts:46` (status must be `CLOSED`), `:57` (open session blocks), `:92-122` (one transaction: compute → insert → `CLOSED→SETTLED`) | `eventos-settlement.test.ts:323` (ON_SALE rejected), `:339` (open session blocks), `:359,375` (idempotent), `:459` (atomic), `:866` (own-event totals only) | PASS |
| 2 | Issued versus redeemed tickets | `src/lib/eventos/settlement.ts:249-253` (ENTRY rows only, `@@unique` ⇒ at most one per token) | `eventos-settlement.test.ts:623` (100/92/8), `:642` (ENTRY+DELIVERY counted once) | PASS |
| 3 | Stock sold versus delivered | `settlement.ts:283-313` (PAID lines + component expansion; delivered = sold − pending pool) | `eventos-settlement.test.ts:678` (match), `:695` (50/47 → 3), `:707` (combo/shared component accounting) | PASS |
| 4 | Contract fee computed for all three fee modes | `settlement.ts:150-190` (FIXED / PERCENTAGE / MIXED in `Prisma.Decimal`) | `eventos-settlement.test.ts:743` (50,000), `:753` (100,000 exact), `:763` (40,000), `:806` (CONTRACT_INVALID) | PASS |
| 5 | Event totals excluded from recurring-money reporting | `settlement.ts:7-12` (event-owned delegates only); no reference to `MonthlyClosing`/`Commission`/`morosidad`/`kpis` (grep this run) | `eventos-settlement-isolation.test.ts:65,77,89,97` (source + schema assertions) | PASS |
| 6 | Cash arqueo reconciled at settlement | `settlement.ts:270-279` (summed `closingCount` of CLOSED sessions vs PAID `gateway='POS'` totals, `cashDiff`) | `eventos-settlement.test.ts:824` (no difference), `:845` (3,000 short reported), `:339` (open session blocks) | PASS |

**Coverage total**: 35/35 requirements have implementation evidence; 35/35 have at least one test; 3 requirements (TIC-7, SEC-4, CAN-5) and 3 individual scenarios are evidence-by-static-sweep or diff only (findings W2, W3).

## 5. Findings

### CRITICAL

None.

### WARNING

**W1 — Concurrency scenarios for cap/seat/stock are proven against a mock, not a database.**
Spec lines: `event-ticketing` "Concurrency cannot oversell … exactly one SHALL succeed"; `event-sectors` "Concurrency cannot oversell seats"; `event-cantina` "Concurrent sales cannot oversell".
Evidence: `tests/unit/eventos-stock.test.ts:87-104`, `:255`, `tests/unit/eventos-cantina.test.ts:661` run both operations against a mocked `updateMany` whose behavior *assumes* the database's arbitration ("the second `updateMany` returns count 0 because the first already moved the value — which is how the database arbitrates the race"). `design.md:393` (Testing Strategy) specifies "Integration (DB …) concurrent cap/stock/seat scenarios … test against Postgres"; only redemption got that treatment (`tests/integration/eventos-redemption.test.ts`). The SQL shape (`gte` + `decrement`) is asserted, so the risk is bounded, but a wrong guard in real SQL would not fail these tests. Recommendation: extend the PGlite harness to cap/seat/stock races before archive, or record the deviation explicitly.

**W2 — Three online-only requirements have no scenario test.**
Spec lines: `event-ticketing` "Door scan requires connectivity … the ticket SHALL NOT be marked redeemed locally"; `event-sectors` "Reservation attempt offline … no local hold SHALL be recorded"; `event-cantina` "POS sale without connectivity … no stock change SHALL be recorded locally" (and `event-management` "No reconciliation path").
Evidence: no test in `tests/` mentions offline/connectivity for events (grep: 0 matches); `eventos-buy-flow.test.ts:263` covers only the checkout case. The requirement text itself is satisfied — a grep of `src/lib/eventos/**`, `src/app/api/eventos/**`, `src/app/api/event-staff/**`, `src/app/eventos/**`, `src/app/admin/eventos/**` for `serviceWorker|workbox|indexedDB|offline` returned zero matches (this run), matching task 8.1's recorded sweep. Coverage is static, not behavioral.

**W3 — Three diff/inspection-verified scenarios have no automated test.**
Spec lines: `event-management` "Club relation is additive only … no existing `Club` column, index, or constraint SHALL be altered"; `event-management` "No foreign keys to recurring entities" (all event models); `event-staff-access` "AdminRole untouched".
Evidence: verified by me this run — `git diff --stat master...HEAD -- prisma/schema.prisma` = **428 insertions(+), 0 deletions(-)**, no `AdminRole` hunk; a scripted scan of all 17 `Event*` model blocks for `Member|Plan|Fee|Payment` matched only comments/field names (`feeMode`, `platformFee`), zero relations. Automated coverage stops at `EventSettlement`: `tests/unit/eventos-settlement-isolation.test.ts:97` asserts FKs for that one model only. tasks.md 1.1/3.1 recorded these as grep/diff verifications, so this is a test-coverage gap, not a requirement failure.

**W4 — The shared fee-domain library `src/lib/mercadopago.ts` was modified although the spec only grants "reuse".**
Spec line: `event-ticketing` *Public checkout reusing existing payment providers* — "The public checkout SHALL create its own event orders and **reuse the existing `stripe.ts` and `mercadopago.ts` libraries** … The existing member checkout and webhook handlers MUST NOT be modified."
Evidence: `git diff master...HEAD -- src/lib/mercadopago.ts` = **+37/−10**: an optional `items?: PreferenceLineItem[]` parameter with a `defaultFeeLine()` that keeps the historical fee line byte-identical for existing callers. The hard MUST NOT (member checkout + webhook handlers) is honored — `git diff --name-status master...HEAD -- src/app/api/checkout src/app/api/webhooks` lists only the two NEW `webhooks/eventos/*` files. Regression guard exists: `tests/unit/mercadopago-preference.test.ts:48-130` (new file) pins the fee-domain default body, and the full suite is green. `src/lib/stripe.ts` is untouched. The gap is recording: neither `tasks.md` nor `design.md` lists `mercadopago.ts` as an edit surface, so a reviewer diffing against the declared surfaces would be surprised. Accept explicitly or revert to an unmodified library (e.g., a wrapper) before archive.

**W5 — `design.md` has drifted from the implementation: two open questions are effectively resolved but still unchecked, and the credential model is absent from the design.**
Evidence: `design.md:404` "Gateway credentials for standalone organizers with no `clubId`" is still `[ ]`, yet the implementation added `EventGatewayCredential` (`prisma/schema.prisma:914-931`, AES-256-GCM) plus `src/lib/eventos/gateway-credentials.ts` — a whole payment-credential subsystem ("option B", organizer-owned accounts) that appears in no decision D1–D9 and in none of the `design.md:378-385` File Changes rows. `design.md:405` ("Organizer authentication for `/admin/eventos`") is also `[ ]`, while the code resolves it as the platform `AdminRole` session + organizer selection (`src/lib/eventos/guard.ts:84-93,220-253`, used by `src/app/api/eventos/organizers/route.ts:24`). Behavior is sound and tested, but an archive would preserve a design document that misstates what shipped. (Related: `design.md:411-415` checklist items remain unchecked — see S2.)

### SUGGESTION

**S1 — `event-staff-access` "Hard isolation" scenarios are proven structurally rather than end-to-end.**
`tests/unit/eventos-staff.test.ts:452` asserts the role matrix offers no member/fee/payment/closing capability, and `eventos-guard.test.ts:184` asserts no `Club` query — but no test sends an actual `PUERTA` session against `/api/admin/members` or `/api/member/*` and asserts 401/403. The structural argument is valid (event staff never hold a platform session), yet one explicit request-level assertion would make the spec scenario literal.

**S2 — `design.md` checklist left unticked.**
`design.md:411-415` (five checklist items: decisions cite requirements, six diagrams, zero FKs, gate-off rollback, slices verifiable) are all `[ ]`, and `tasks.md:3` claims "89 scenarios" while the six specs actually contain **90** (`event-management` 19, `event-ticketing` 17, `event-sectors` 9, `event-cantina` 16, `event-staff-access` 13, `event-settlement` 16 — counted this run). Cosmetic, but both documents will be archived as-is.

## 6. Verification commands run and observed results

| # | Command | Observed result |
|---|---------|-----------------|
| 1 | `node_modules\.bin\vitest.cmd run` (repo root) | `Test Files 69 passed \| 1 skipped (70)` / `Tests 842 passed \| 5 skipped (847)` — matches the expected ~842/5; duration 225.17s. (PowerShell also printed a Vite `configLoader: 'native'` stderr warning; it does not affect the result.) |
| 2 | `$env:EVENTS_PG_TESTS='1'; node_modules\.bin\vitest.cmd run tests/integration/eventos-redemption.test.ts` then `$env:EVENTS_PG_TESTS=$null` | `Test Files 1 passed (1)` / `Tests 5 passed (5)` (31.98s); env var cleared afterwards (`ENV-CLEARED`). |
| 3 | `node_modules\.bin\tsc.cmd --noEmit` | `TSC-EXIT=0` (no diagnostics). |
| 4 | Schema scan: extract every `model Event*` block and match `Member\|Plan\|Fee\|Payment` | Matches only in comments and field names (`feeMode`, `platformFee`, "payments" comment) — **zero foreign keys** (event-management "No foreign keys to recurring entities", event-settlement "Zero foreign keys preserve the boundary"). |
| 5 | `git diff --stat master...HEAD -- prisma/schema.prisma` | `428 insertions(+)` only — no existing column/index/enum altered; no `AdminRole` hunk. |
| 6 | `git diff --name-status master...HEAD -- src/app/api/checkout src/app/api/webhooks` | Only `A src/app/api/webhooks/eventos/{mercadopago,stripe}/route.ts` — no existing checkout/webhook file modified. |
| 7 | `git diff --stat master...HEAD -- src/lib/stripe.ts src/lib/mercadopago.ts src/lib/access.ts src/lib/auth.ts src/lib/reports.ts src/lib/kpis.ts` | Only `src/lib/mercadopago.ts \| 37 +++++--- 10 --` (see W4); everything else clean. |
| 8 | `git diff --name-status master...HEAD -- tests/` | 27 files, all `A` (added); **zero pre-existing test files modified** (task 8.3 clause). |
| 9 | Grep event code for `requireInstitution\|active_institution_id\|prisma.club\|prisma.(member\|fee\|payment\|monthlyClosing\|commission)` | Only doc-comment matches in `src/lib/eventos/guard.ts` — no live institution/recurring access in event code. |
| 10 | Grep event code for `serviceWorker\|workbox\|indexedDB\|offline` | 0 matches (online-only static sweep, task 8.1 re-confirmed). |

`npm run build` was NOT run (already proven exit 0 in task 8.3). No file other than this report was created or edited.

## 7. next_recommended

`archive` — zero CRITICAL findings; the five WARNINGs are coverage/recording gaps that should be logged (or their tests added) but do not leave any requirement unmet.

## 8. Risks and skill resolution

**Risks open for archive:**
1. Concurrency behavior of `EventTicketType.remaining`, `EventSector.occupied` and `EventProduct.stock` under real multi-connection load is asserted only through mocks (W1); the single PGlite integration suite covers redemption only, and its own honesty note (`eventos-redemption.test.ts:26-30`) says even it serializes connections.
2. `src/lib/mercadopago.ts` is now shared mutable surface between the fee and events domains; a future edit there affects both (W4). The new regression test mitigates but does not remove the coupling.
3. `design.md` as archived will under-describe the shipped credential/organizer-auth design (W5); future readers may treat per-organizer gateway credentials as un-decided.
4. Three online-only requirements rest on static sweeps (W2); a later "helpful" offline cache added to event screens would not break any test.
5. Live gateway rehearsal (real Stripe/Mercado Pago sandbox purchase) is explicitly deferred to deploy time (tasks.md rollout checklist, recorded 2026-12-10) — deploy and payment credentials are operator-owned.

**skill_resolution**: `none` (`.atl/skill-registry.md` lists no project skill for this task; the packaged `sdd-verify` skill is not installed in this runtime — manual contract fallback used).

## Key Learnings

1. The isolation boundary is mechanically checkable: scanning every `Event*` model block for `Member|Plan|Fee|Payment` yields zero relations in this schema.
2. PGlite gives real Postgres constraint behavior inside vitest, which is what makes the `@@unique([token, kind])` double-scan proof meaningful.
3. `git diff master...HEAD` on `prisma/schema.prisma` showing insertions only is sufficient evidence that `AdminRole` and `Club` stayed untouched.
4. Spec compliance for "online-only" requirements is currently proven by absence-of-code greps, not by behavioral tests.
5. The six specs contain 90 scenarios, while `tasks.md:3` states 89 — the traceability header count is off by one.
