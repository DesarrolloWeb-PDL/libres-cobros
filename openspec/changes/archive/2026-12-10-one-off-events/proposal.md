# Proposal: One-Off Events Service (parallel domain)

## Intent

The platform only knows recurring money: `SaasInvoice` (institution → platform, `month/year`) and `Fee` (`@@unique([memberId, month, year])`, member → institution). There is no entity for a single, non-recurring contract. Add a **parallel, isolated** domain for one-off events (festivals, dinners, tournaments, peñas, carnivals) covering ticket sales, sector/table reservation, cantina stock, QR-based redemption at door/POS, and event-scoped temporary roles — **without touching Socios, Cuotas, morosidad, or monthly closings**.

## Locked Decisions

| # | Decision |
|---|----------|
| 1 | **The two services never mix.** Events use their own `Event*` models with zero foreign keys to `Member`, `Plan`, `Fee`, or `Payment`. Event money never feeds `MonthlyClosing`, `Commission`, `reports/morosidad`, or KPIs. |
| 2 | **Tenant root is new `EventOrganizer`** with optional `clubId → Club`. Serves both existing SaaS institutions and standalone organizers; `Event.organizerId` is mandatory, so exactly one FK and no XOR check. `Club` gains only an additive optional relation. |
| 3 | **Online-only.** No offline mode, no PWA queue, no conflict reconciliation. The database unique constraint is the sole anti-double-redemption defense. |
| 4 | **Platform revenue is defined per contract with the contractor**: `FIXED \| PERCENTAGE \| MIXED`, stored on the event contract and computed in `EventSettlement`. No global pricing policy in this change. |
| 5 | **Each event is an independent instance** with its own dates, config, capacity, and closing. Contracts may repeat, but instances never share state. |
| 6 | **Event roles are a separate model** (`EventStaff`: `PUERTA \| CAJA \| CANTINA`), event-scoped and temporary. The `AdminRole` enum is untouched, and event staff never see member or institution-administration data. |
| 7 | **QR is a signed HMAC token** carrying `ticketId`, `eventId`, and a nonce. No PII in the QR payload. |
| 8 | **Money in new models uses `Decimal`**, not `Float`. The existing `Float` debt is not reproduced. |

## Scope

### In Scope

- Event catalog with organizer ABM and lifecycle `DRAFT → PUBLISHED → ON_SALE → CLOSED → SETTLED`.
- One-off contract per event with configurable fee mode (fixed / percentage / mixed).
- Ticket types (`GENERAL`, `ANTICIPADA`, `CORTESIA`) with caps and per-order limits.
- Sectors / tables / locations with capacity control and TTL-bound reservations.
- Public sale flow reusing Stripe and Mercado Pago libraries.
- QR generation on confirmed purchase; door redemption with idempotent, double-use-safe validation.
- Cantina product/combo catalog with atomic stock; separate `ENTRY` and `DELIVERY` redemption kinds.
- Event staff PIN login, short-lived sessions, strict event scope.
- Cash/shift sessions for in-event POS with opening/closing arqueo.
- Per-event settlement: issued vs. redeemed tickets, stock sold vs. delivered, contract fee.

### Out of Scope

- Offline operation, PWA queues, and conflict reconciliation (decision 3).
- ARCA emission for events — `Comprobante` requires `memberId`, and event buyers are not members. Deferred to a later change.
- Any integration with `MonthlyClosing`, `Commission`, `reports/morosidad`, `kpis.ts`, or `MassMessageCampaign`.
- Member/socios data access from event screens.
- A global platform pricing policy (decision 4).
- Stripe marketplace splits, refunds automation, and self-serve organizer signup.

## Capabilities

### New Capabilities

- `event-management`: organizer root, event CRUD, lifecycle transitions, one-off contract with fee mode.
- `event-ticketing`: ticket types, caps, public checkout, QR issuance.
- `event-sectors`: sectors/tables/locations, capacity accounting, TTL reservations.
- `event-cantina`: product and combo catalog, atomic stock, delivery redemption.
- `event-staff-access`: temporary event roles, PIN authentication, scoped sessions.
- `event-settlement`: per-event closing, sold-vs-delivered reconciliation, contract fee computation.

### Modified Capabilities

- None. No spec-level change to any existing capability; member fees, payments, closings, and emission remain byte-identical.

## Approach

Additive Prisma models prefixed `Event*` plus the `EventOrganizer` root, in the same `schema.prisma` but isolated by foreign keys. New namespaces `/eventos` (public), `/admin/eventos` (management), `/api/eventos/*`, and `/api/event-staff/*`; nothing hangs off `/api/admin/members` or `/api/member/*`.

Reuse as infrastructure only: `qrcode` for generation, `stripe.ts` / `mercadopago.ts` for session and preference creation, the `SiteConfig` per-tenant key pattern, Resend for email, `api-response.ts`, `zod`, and the SHA-256 hash + expiry + attempts pattern proven by `MemberLoginCode`.

Do **not** reuse `requireInstitution()` as-is; write an event-scoped guard that mirrors its shape (`AuthError`, context object) without inheriting institution semantics. Redemption integrity comes from `@@unique([token, kind])` inside a transaction, not from application logic. Stock moves use conditional `updateMany` with `gte` so concurrent sales cannot oversell.

## Affected Areas

| Area | Impact |
|------|--------|
| `prisma/schema.prisma` | New — `Event*` models + `EventOrganizer`; one additive optional relation on `Club` |
| `src/lib/eventos/*` | New — guard, QR signing, stock, settlement |
| `src/app/api/eventos/*`, `src/app/api/event-staff/*` | New — event endpoints |
| `src/app/eventos/*`, `src/app/admin/eventos/*` | New — public and management screens |
| `src/app/api/checkout`, `src/app/api/webhooks/*` | Untouched — event sales create their own orders and handlers |
| `src/lib/access.ts`, `src/lib/auth.ts` | Untouched — event guard lives alongside, not inside |
| `src/lib/reports.ts`, `kpis.ts`, `MonthlyClosing` | Untouched — explicitly excluded |

## Risks

| Risk | Likelihood | Mitigation |
|------|------------|------------|
| Event payments contaminating `Payment → Fee → Commission → MonthlyClosing` | High | Separate models; enforced by zero FKs and verified in review |
| Concurrent sale overselling stock or seats | High | Conditional `updateMany` with `gte`; never arithmetic in app code |
| Double QR redemption across two doors at once | High | `@@unique([token, kind])` in a transaction; constraint is the defense |
| In-memory `rate-limit.ts` mistaken for fraud control | Med | Serverless instances do not share it; documented as UX throttle only |
| No `middleware.ts` in this repo → inconsistent guards | Med | Central event guard written in phase 0, applied to every event route |
| Linking an organizer to a `Club` exposes it to `PENDING/INACTIVE` login gating (`auth.ts:66-78`) and `/admin/clubes` | Med | `EventOrganizer` is the root; `clubId` is an additive link — event routes never query `Club`, and the organizer's own value is read only as ownership scope |
| `Float` money reused from existing schema | Med | `Decimal` on all new models |
| Dirty working tree (`schema.prisma` modified, untracked migration) polluting the first `Event*` migration | Med | Start on a clean tree before the first migration |
| ARCA receipts expected by event buyers | Med | Explicitly out of scope; revisit when fiscal requirements are confirmed |

## Rollback Plan

Gate the entire feature behind a platform-level `events_enabled` key in `SiteConfig` (`clubId = null`): off hides the navigation, rejects event routes with 404, and disables event staff login. Schema changes are additive-only — no existing table, column, index, or enum is altered, so rolling back the flag restores current behavior with no data migration.

## Dependencies

- Existing Stripe and Mercado Pago credentials (already configurable per institution).
- An HMAC signing secret for QR tokens.
- Confirmation of whether event sales require ARCA receipts (drives a later change).
- A clean git tree before the first `Event*` migration.
- Definition of the contract fee mode with the contractor, per event (decision 4).

## Success Criteria

- [ ] An organizer (standalone or linked SaaS institution) creates an event and sells tickets end-to-end.
- [ ] A pre-purchase yields a QR that the door scans exactly once; a second scan is rejected by the database constraint.
- [ ] Cantina stock cannot be oversold under concurrent POS writes.
- [ ] `DELIVERY` redemption shows staff exactly what to hand over and records it.
- [ ] Event staff can only reach their event's screens — no member, fee, or institution data is reachable.
- [ ] Event totals reconcile in `EventSettlement` without appearing in `MonthlyClosing`, morosidad, or KPIs.
- [ ] Existing member Recibo C, fee, and closing flows are regression-free.
