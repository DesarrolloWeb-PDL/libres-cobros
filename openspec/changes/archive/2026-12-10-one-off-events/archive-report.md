# Archive Report — OpenSpec change `one-off-events`

| Field | Value |
|-------|-------|
| Change | `openspec/changes/one-off-events` — One-Off Events Service (parallel domain) |
| Branch | `feat/one-off-events` |
| Base | `a52bf6b` |
| Final commit | `be275d7` (24 commits, Phases 1–8) |
| Date | 2026-12-10 |
| Status | **archived** |
| Verify verdict | `success` — 0 CRITICAL, 5 WARNING, 2 SUGGESTION (`verify-report.md`) |

## 1. Executive summary

This change shipped a parallel, isolated one-off events domain alongside the recurring SaaS/fee money regime: a new `EventOrganizer` tenant root with 17 additive `Event*` Prisma models (zero foreign keys to `Member`, `Plan`, `Fee`, or `Payment`), lifecycle-managed events with per-contract fee modes, ticket types with caps and HMAC-signed PII-free QR tokens, sector/table capacity with TTL holds, a cantina catalog with atomic two-pool stock and ENTRY/DELIVERY redemption, event-scoped temporary staff roles with PIN login, cash sessions with arqueo, and per-event settlement that never feeds `MonthlyClosing`, `Commission`, `reports/morosidad`, or `kpis.ts`. The whole subsystem sits behind the platform `events_enabled` gate (`SiteConfig`, `clubId = null`); it ships flag-off, and every existing recurring-money file stays byte-identical (the single shared-library edit, `src/lib/mercadopago.ts`, is additive with a byte-identical default body pinned by test).

## 2. Scope delivered

Six new capabilities, 35 requirements / 90 scenarios, all implemented and tested (35/35 requirements have implementation evidence and at least one test — see `verify-report.md` §4). Mapping to `tasks.md` phases (traceability table in `tasks.md` maps every requirement ID to its tasks):

| Spec | Requirements / scenarios | Delivered by |
|------|--------------------------|--------------|
| `event-management` | 8 / 19 | Phase 1 (tasks 1.1–1.5, slice S0), Phase 2 (2.1–2.5, S1) |
| `event-staff-access` | 4 / 13 | Phase 3 (3.1–3.4, S2) |
| `event-ticketing` | 7 / 17 | Phase 4 (4.1–4.10, S3) — incl. public buy UI (commit `db3df57`) |
| `event-sectors` | 4 / 9 | Phase 5 (5.1–5.3, S4) |
| `event-cantina` | 6 / 16 | Phase 6 (6.1–6.5, S5) |
| `event-settlement` | 6 / 16 | Phase 7 (7.1–7.6, S6) |

Phase 8 (tasks 8.1–8.4) is the cross-cutting verification and regression phase, including the recorded rollout checklist (see §5). Modified capabilities: **none** — no existing spec changed; member fees, payments, closings, and ARCA emission remain byte-identical.

## 3. Locked decisions honored (from `proposal.md`)

Quoted faithfully from the proposal's Locked Decisions table:

1. **The two services never mix.** Events use their own `Event*` models with zero foreign keys to `Member`, `Plan`, `Fee`, or `Payment`. Event money never feeds `MonthlyClosing`, `Commission`, `reports/morosidad`, or KPIs.
2. **Tenant root is new `EventOrganizer`** with optional `clubId → Club`. Serves both existing SaaS institutions and standalone organizers; `Event.organizerId` is mandatory, so exactly one FK and no XOR check. `Club` gains only an additive optional relation.
3. **Online-only.** No offline mode, no PWA queue, no conflict reconciliation. The database unique constraint is the sole anti-double-redemption defense.
4. **Platform revenue is defined per contract with the contractor**: `FIXED | PERCENTAGE | MIXED`, stored on the event contract and computed in `EventSettlement`. No global pricing policy in this change.
5. **Each event is an independent instance** with its own dates, config, capacity, and closing. Contracts may repeat, but instances never share state.
6. **Event roles are a separate model** (`EventStaff`: `PUERTA | CAJA | CANTINA`), event-scoped and temporary. The `AdminRole` enum is untouched, and event staff never see member or institution-administration data.
7. **QR is a signed HMAC token** carrying `ticketId`, `eventId`, and a nonce. No PII in the QR payload.
8. **Money in new models uses `Decimal`**, not `Float`. The existing `Float` debt is not reproduced.

Additional proposal constraints also honored: no reuse of `requireInstitution()` as-is (new event-scoped guard, design D8); redemption integrity from `@@unique([token, kind])` in a transaction (D3); stock moves via conditional `updateMany` with `gte` (D4); out-of-scope list (offline/ARCA-for-events/cross-domain integrations/member data/global pricing/marketplace splits) untouched.

## 4. Verification evidence (final state, post-verify)

- Full suite: **842 passed / 5 skipped**; PGlite integration **5/5** with `EVENTS_PG_TESTS=1`.
- `tsc --noEmit` → exit 0; `npm run build` → exit 0; `npm run lint` → 10 problems, all pre-existing on base `a52bf6b`, **zero from this branch**.
- Assess: **medium / under_budget** — 105 paths / ~23.8k lines vs base `a52bf6b`.
- Verify verdict: `success`, **0 CRITICAL**, 5 WARNING, 2 SUGGESTION; all 35 requirements covered (`verify-report.md`).
- Post-verify closure (commit `be275d7`): **W4, W5, S2 closed** — `src/lib/mercadopago.ts` additive edit recorded in `design.md` File Changes (+37/−10, default body byte-identical, pinned by `tests/unit/mercadopago-preference.test.ts:48`); design open questions for gateway credentials (option B, organizer-owned `EventGatewayCredential`) and organizer auth (platform NextAuth session + ownership ACL in `guard.ts`) marked resolved with implementation references; `tasks.md` scenario count corrected 89 → 90.
- Rollout checklist (all 7 success criteria with named test evidence + flag-off rollback check): **`tasks.md`, Phase 8, "Rollout checklist (recorded 2026-12-10)"**.
- Commit inventory: `git log --oneline a52bf6b..HEAD` — 24 commits from `7b01682` (change docs) through `be275d7` (verify closures), covering Phases 1–8 (foundation → management → staff → ticketing + public buy UI → sectors → cantina/POS/DELIVERY → settlement → verification).

## 5. Known gaps at archive (accepted; none is an unmet requirement)

- **W1** — concurrency proofs for cap/seat/stock run against a mocked `updateMany`; only redemption has the real-PG integration suite.
- **W2** — online-only requirements (door scan, seat hold, POS sale) proven by static greps, not behavioral tests.
- **W3** — FK/AdminRole isolation verified by diff/schema inspection rather than an automated test.
- **S1** — one e2e member-endpoint assertion (staff session vs `/api/admin/members`) still open; isolation is proven structurally.
- **Live gateway rehearsal** (real Stripe/Mercado Pago sandbox purchase) deferred to deploy time — operator-owned credentials; user decision recorded 2026-12-10 (`tasks.md` rollout checklist).
- **Design open questions still open:** exact `SiteConfig` key names beyond `events_enabled`; ARCA emission for events (explicitly out of scope — `Comprobante` requires `memberId`); TTL values and release mechanism for sector holds and abandoned PENDING order holds (specs mandate release, not duration/scheduler).
- Note: `design.md`'s own Checklist section remains unticked (cosmetic; the substance it describes is covered by the verify report).

## 6. next_recommended

`none` — the change is closed (verify `success`, 0 CRITICAL, all tasks ticked).

**Delivery is user-owned:** nothing was pushed. Push, PR opening, merge, flag flip, and deploy remain the maintainer's decision.

## 7. Rollback

Per the proposal's rollback plan: the entire feature is gated by the platform-level `events_enabled` key in `SiteConfig` (`clubId = null`). Flag off → event routes respond **404**, event navigation is **hidden**, and **event staff login is rejected**. Schema changes are additive-only (no existing table, column, index, or enum altered), so flipping the flag restores current behavior with no data migration. Gate-off behavior is covered by `eventos-gate.test.ts`, `eventos-guard.test.ts`, and the probe route (task 1.5); the rollback walk is recorded in the `tasks.md` Phase 8 rollout checklist.
