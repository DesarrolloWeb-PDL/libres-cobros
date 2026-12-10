# Design: One-Off Events Service (parallel domain)

## Technical Approach

Additive Prisma models prefixed `Event*` under a new `EventOrganizer` tenant root, isolated by foreign keys from every recurring-money entity. Public sale reuses the existing `stripe.ts` / `mercadopago.ts` libraries through new event-owned orders and webhooks; redemption integrity rests on the database constraint `@@unique([token, kind])`, stock and capacity move only through conditional `updateMany` with `gte` guards, and the whole subsystem sits behind a platform-level `events_enabled` flag in `SiteConfig` (`clubId = null`). `src/lib/access.ts`, `src/lib/auth.ts`, member checkout, webhooks, closings, and KPIs remain untouched; a new event-scoped guard mirrors their shape without inheriting institution semantics.

## Context / Constraints

Two commercial regimes coexist in this codebase and must never mix:

| Regime | Entities | Cycle | Reporting |
|--------|----------|-------|-----------|
| Recurring SaaS/fees | `SaasInvoice` (institution → platform), `Fee` (`@@unique([memberId, month, year])`), `Payment`, `Commission`, `MonthlyClosing` | monthly | morosidad, KPIs, ARCA emission |
| One-off events | new `Event*` models under `EventOrganizer` | single instance, own dates/closing | `EventSettlement` only |

**The boundary that must hold:** event money and event totals never enter `MonthlyClosing`, `Commission`, `reports/morosidad`, or `kpis.ts`, and event models carry **zero foreign keys** to `Member`, `Plan`, `Fee`, or `Payment` (proposal decision 1; `event-management` requirement *Isolation from the recurring-money domain*; `event-settlement` requirement *Event totals excluded from recurring-money reporting*). The only relation to the recurring side is one additive optional `clubId → Club` on `EventOrganizer`: event routes never query `Club` or inherit institution-login semantics from that link — the organizer's own `clubId` value is read only as ownership scope (`event-management` requirement *Organizer root with optional club link*).

Other hard constraints carried from the specs:

- Online-only: no offline queue, no PWA, no reconciliation path (`event-management`, `event-ticketing`, `event-sectors`, `event-cantina` online-only requirements).
- Money in all new models is `Decimal`, never `Float` (proposal decision 8; `event-ticketing` *Money uses Decimal*; `event-cantina` catalog requirement).
- The `AdminRole` enum and `src/lib/auth.ts` login gating stay byte-identical (`event-staff-access` *Temporary event-scoped roles*).
- Platform revenue is agreed per contract (`FIXED | PERCENTAGE | MIXED`); no global pricing policy (proposal decision 4; `event-management` *One-off contract with configurable fee mode*).

## Architecture Decisions

### D1 — Tenant root: new `EventOrganizer`, not `Club`

**Decision:** Introduce `EventOrganizer` as the tenant root. `Event.organizerId` is mandatory (exactly one FK, no XOR check). An organizer MAY carry an optional `clubId → Club`, additive — event routes never query `Club`, and the organizer's own `clubId` value is read only as ownership scope. `Club` gains only one optional reverse relation; no column, index, or constraint on `Club` is altered.

**Alternatives considered:**
1. Reuse `Club` as the root for events (`Event.clubId` mandatory) — rejected.
2. `Event` with two nullable roots (`organizerId?` XOR `clubId?`) with an application-level XOR check — rejected.

**Rationale:** `Club` is a recurring-domain entity with semantics that do not apply to events:
- Login gating in `src/lib/auth.ts` (PENDING/INACTIVE club status blocks `ADMIN` login, lines 63–85) would inherit event operation — an organizer of a standalone or PENDING club must not be locked out of selling tickets.
- `/admin/clubes` (`src/app/admin/clubes/**`) is the platform's institution listing; organizers are not institutions and must not appear there.
- `commissionType` / `commissionValue` (`prisma/schema.prisma`, `Club.commissionType`) model the recurring member-fee commission and `landingEnabled` gates the member landing feature — neither describes an event's per-contract fee mode (`FIXED | PERCENTAGE | MIXED` on `EventContract`).

Two nullable roots would push the XOR rule into application code where it can rot; one mandatory FK makes the invariant structural (`event-management`: "Exactly one `EventOrganizer` through a mandatory `Event.organizerId`").

**Consequences:** A standalone organizer needs no `Club`. The `clubId` link is additive: `src/lib/eventos/*` never queries `Club`, never reads `Club.status`, and never inherits institution-login semantics from it — yet `requireEventOrganizer` DOES read `EventOrganizer.clubId` (the organizer's OWN foreign key, no `Club` join) as the ownership ACL compared against `session.user.institutionId`, so an institution session can manage only its own organizers (verified in review: no `club` query in `src/lib/eventos/*`). Super-admin tooling for organizers is separate from `/admin/clubes`.

### D2 — Isolation from recurring money: separate `Event*` models, zero FKs, zero feeds

**Decision:** All event entities are new `Event*` (plus `EventOrganizer`) models in the same `schema.prisma`, with zero foreign keys to `Member`, `Plan`, `Fee`, or `Payment`. Event payment records (`EventOrder`) never create `Payment` rows; event totals never feed `MonthlyClosing`, `Commission`, morosidad, or KPIs.

**Alternatives considered:**
1. Reuse `Payment` with a nullable `eventId` discriminator — rejected: creates the exact `Payment → Fee → Commission → MonthlyClosing` contamination path the proposal rates as the highest-likelihood risk.
2. Extend `Comprobante` for event buyers — rejected: `Comprobante` requires `memberId`; event buyers are not members (proposal out-of-scope; ARCA for events deferred).

**Rationale:** The specs make this checkable, not aspirational: `event-management` requires that inspecting the model definitions reveals no such foreign key, and `event-settlement` repeats the same scenario for settlement models. The existing member checkout (`/api/checkout`) and its webhooks stay unmodified; event sales create their own orders and their own handlers (`event-ticketing` *Public checkout reusing existing payment providers*).

**Consequences:** Review has a mechanical gate — grep the event models for `Member|Plan|Fee|Payment` relations; expect zero. Regression risk to member flows is structurally zero because no existing file changes. Event revenue reporting lives only in `EventSettlement`.

### D3 — Redemption integrity: the database constraint is the defense

**Decision:** Every redemption is an `EventRedemption` row inserted inside a transaction, guarded by `@@unique([token, kind])`. The constraint — not application logic — is the sole arbiter against double use, including two doors or two POS stations acting simultaneously.

**Alternatives considered:**
1. Application-level "check then insert" (read a redeemed flag on the ticket, then write) — rejected: the read and the write are not atomic across instances; both doors can pass the pre-check.
2. Redis/central lock or shared rate limiter as the arbiter — rejected: not available in this deployment, and `src/lib/rate-limit.ts` is an in-memory `Map` per serverless instance (its own header comment states memory is not shared across instances/deploys). It is a UX throttle only, **never** a fraud control.
3. Row lock (`SELECT ... FOR UPDATE`) on the ticket — rejected as the *defense*: it still serializes correctly only if every path uses it; the unique constraint holds even if a code path forgets.

**Rationale:** `event-ticketing` and `event-cantina` both state verbatim that no application-level pre-check shall be relied upon as the defense. A constraint violation surfaces as a known Prisma error (`P2002`), which the route maps to a clean 409; a rolled-back transaction leaves no row, so a later retry of the same token succeeds (spec scenario *Retry after failed transaction is safe*).

**Consequences:** Application pre-checks exist only to return friendlier errors earlier; they are explicitly documented as non-authoritative. The `rateLimit()` helper may be applied to public checkout for UX, with a comment stating it is not a fraud control.

### D4 — Concurrency: conditional `updateMany` with `gte`, never read-modify-write

**Decision:** Stock, ticket-type caps, and seat occupancy move exclusively through conditional `updateMany` operations carrying a `gte` guard (`stock >= qty`), applying `decrement`/`increment` in the same statement. Application code never reads a value, adds/subtracts in TypeScript, and writes it back.

**Alternatives considered:**
1. Read → compute → write in app code — rejected: classic lost-update under concurrency; `event-cantina` explicitly forbids it ("none SHALL exist").
2. Serializable transactions everywhere — rejected: heavier and still hides the invariant in isolation settings instead of the query shape.

**Rationale:** Specs require the outcome semantics directly: exactly one of two concurrent purchases succeeds (`event-ticketing` cap scenario), exactly one of two concurrent reservations wins the last seat (`event-sectors`), exactly one of two concurrent sales matches a row (`event-cantina`). A conditional update that matches zero rows *is* the rejection path — no exception handling around races is needed.

**Consequences:** Every guarded column (`EventTicketType.remaining`, `EventProduct.stock`, `EventProduct.pendingDelivery`, `EventSector.occupied`) has exactly one write path: a helper in `src/lib/eventos/stock.ts`. Review rejects any other write to these columns. A zero-row match maps to a 409 with a domain-specific message.

### D5 — Online-only: no offline queue by design

**Decision:** Every event operation requires connectivity. No offline mode, no PWA queue, no local hold, no conflict reconciliation. Failure to reach the server fails the operation.

**Alternatives considered:** Service-worker queue with deferred submission and a reconciliation pass — rejected outright; it is named in the proposal's out-of-scope list (decision 3) and forbidden by four specs (management, ticketing, sectors, cantina online-only requirements).

**Rationale:** Reconciliation logic would become a second, weaker consistency layer competing with the DB constraints that are the actual defense (D3). Removing it removes an entire bug class.

**Consequences:** Door scanners and POS stations need connectivity; the failure mode is an explicit error to staff, never a locally-mutated queue. QR validation has no offline fallback (`event-ticketing` *Online-only ticketing*).

### D6 — QR token: signed HMAC, no PII

**Decision:** On confirmed purchase the system issues a QR carrying an HMAC-signed payload of `ticketId`, `eventId`, and a nonce, plus the signature. Verified with constant-time comparison against a server-side secret (env-provided; listed as a dependency in the proposal).

**Alternatives considered:**
1. Opaque random token looked up server-side — rejected: proposal decision 7 fixes the signed-HMAC shape; signing also lets the door reject forged or altered tokens before any DB write.
2. JWT with claims — rejected: heavier, invites claim creep (PII leaking in over time); HMAC over a fixed three-field payload keeps the no-PII guarantee checkable by decoding one token.
3. Embed buyer name/email in the payload — rejected: `event-ticketing` forbids any buyer name, email, document, or phone in the payload.

**Rationale:** Tampering must fail verification with no redemption write (spec scenario *Tampered token rejected*). The nonce prevents signature reuse analysis across events and ties each issuance to one ticket event.

**Consequences:** The signer/verifier lives in `src/lib/eventos/qr.ts`; a unit test decodes a generated token and asserts the exact field set `{ticketId, eventId, nonce}` plus signature — a mechanical no-PII check. Secret rotation invalidates outstanding QRs; documented as an operational caveat.

### D7 — Money: `Decimal` everywhere in new models

**Decision:** Every monetary column in `Event*` models is Prisma `Decimal` (prices, order totals, contract fee amounts/percentages, cash opening/counted amounts, settlement revenue and fee). `Float` is banned from the event domain.

**Alternatives considered:** Follow the existing `Float` debt for consistency — rejected: proposal decision 8; reproducing known debt doubles the cleanup surface later.

**Rationale:** `event-ticketing` requires an exact stored price of `1500.50` and an exact sum; `event-settlement` requires fee math (e.g. 10% of 1,000,000 = 100,000) with no precision loss. Percentage points are also `Decimal`.

**Consequences:** Arithmetic happens in `Decimal` (Prisma/decimal.js) or in SQL; JS number math on money is a review rejection. Cash arqueo differences are exact.

### D8 — Guard: new event-scoped guard mirroring `access.ts` shape

**Decision:** A new guard module (`src/lib/eventos/guard.ts`) mirrors the *shape* of `src/lib/access.ts` — an `AuthError` class carrying an HTTP status, and a context object returned to callers — but has its own context types: an organizer/admin context and an event-staff context (`staffId`, `eventId`, `role`). It never consults institution membership status, `AdminRole`, `active_institution_id`, or `?institutionId=`.

**Alternatives considered:**
1. Reuse `requireInstitution()` as-is — rejected by the proposal ("Do **not** reuse `requireInstitution()` as-is"): it resolves `institutionId` from the session/cookie and applies institution semantics that `event-staff-access` forbids (*Event guard does not inherit institution semantics*).
2. No central guard, ad-hoc checks per route — rejected: the proposal's risk table notes there is no `middleware.ts` in this repo, so guards must be explicit and uniform; a phase-0 central guard applied to every event route is the mitigation.

**Rationale:** The shape (throw `AuthError`, caller maps to `apiError` 401/403) is proven and keeps error handling consistent for reviewers; the semantics must be event-scoped so that a `PUERTA` session cannot reach member, fee, or closing data through any event route (`event-staff-access` *Hard isolation*).

**Consequences:** `src/lib/access.ts` and `src/lib/auth.ts` remain untouched (proposal affected-areas table). The gate check (D9) is composed inside this guard so every event route gets both checks in one call. Review checklist: no import of `requireInstitution` inside `src/lib/eventos/*` or `/api/eventos/**`, `/api/event-staff/**`.

### D9 — Feature gate: `events_enabled` in `SiteConfig` with `clubId = null`

**Decision:** The whole subsystem is gated by a platform-level `events_enabled` key stored in `SiteConfig` with `clubId = null` (the existing per-tenant key pattern, `@@unique([clubId, key])`). While off: event navigation is hidden, event routes respond **404 not found**, and event staff login is rejected. Toggling changes nothing outside the event subsystem.

**Alternatives considered:**
1. Env var flag (`EVENTS_ENABLED`) — rejected: not operator-tunable without redeploy; the proposal's rollback plan fixes the `SiteConfig` key.
2. Per-club gate — rejected: the gate must also cover standalone organizers (no `clubId`), and rollback must be one switch.

**Rationale:** `event-management` *Platform feature gate* specifies the key name, storage, and all three off-behaviors verbatim; the proposal's rollback plan depends on it: schema changes are additive-only, so flipping the flag restores current behavior with no data migration.

**Consequences:** 404 (not 403) on gate-off avoids leaking subsystem existence, matching the spec's "respond as not found". Because Postgres treats NULLs as distinct in unique indexes, the reader resolves the row by `clubId = null AND key = 'events_enabled'` and the seed/migration creates exactly one row. Nav hiding is a render-time read of the same helper.

## Sequence Diagrams

### 1. Pre-purchase → QR issuance

```mermaid
sequenceDiagram
    participant B as Buyer (public)
    participant C as POST /api/eventos/checkout
    participant DB as PostgreSQL
    participant G as Stripe / Mercado Pago (existing libs)
    participant W as POST /api/eventos/webhooks/[provider]
    participant M as Resend email

    B->>C: {ticketTypeId, qty, sectorId?}
    C->>DB: read Event (status ON_SALE) + EventTicketType + per-order limit
    C->>DB: updateMany(EventTicketType, remaining >= qty, decrement qty)
    alt guard matched 0 rows
        C-->>B: 409 cap or per-order limit exceeded (no order)
    else guard matched 1 row
        C->>DB: insert EventOrder(PENDING, idempotencyKey @unique, total Decimal)
        C->>G: create session / preference (reuses stripe.ts / mercadopago.ts)
        C-->>B: payment redirect
    end
    B->>G: pays at gateway
    G->>W: payment notification (signed)
    W->>G: verify signature / query status
    W->>DB: transaction { EventOrder PENDING to PAID (idempotent) + insert EventTicket (qrToken @unique) }
    W->>M: email QR (payload: ticketId, eventId, nonce + HMAC signature, no PII)
    Note over C,DB: abandoned PENDING orders release their cap hold after TTL (lazy sweep); no offline queue exists (D5)
```

Traces to: `event-ticketing` *Ticket types with caps*, *Public checkout*, *QR issuance as signed HMAC*; `event-management` *Online-only operation*.

### 2. Door redemption

```mermaid
sequenceDiagram
    participant S as Door staff (PUERTA)
    participant A as POST /api/event-staff/redemptions
    participant G as Event guard (D8)
    participant DB as PostgreSQL

    S->>A: scan result: qrToken
    A->>G: requireEventStaff(eventScope) — staff valid, event matches, gate on
    alt HMAC signature invalid
        A-->>S: 400 invalid token (no write)
    end
    A->>DB: read EventTicket + Event (state, redemption window)
    alt event not redeemable or outside window
        A-->>S: 409 state/window error (no redemption row written)
    else valid
        A->>DB: BEGIN; INSERT EventRedemption(token, kind = ENTRY)
        alt concurrent second scan at another door
            DB-->>A: violation of @@unique([token, kind])
            A-->>A: transaction rolls back (no rows)
            A-->>S: 409 already redeemed
        else first to commit
            DB->>DB: INSERT EventRedemption (the only redemption record)
            DB-->>A: COMMIT
            A-->>S: 200 redeemed
        end
    end
    Note over A,DB: any earlier app-level pre-check is UX only; the constraint is the arbiter (D3)
```

Traces to: `event-ticketing` *Redemption idempotency enforced by the database*, *QR redemption validates event state and window*.

### 3. Cantina sale with atomic stock (two concurrent POS writes)

```mermaid
sequenceDiagram
    participant P1 as POS station 1
    participant P2 as POS station 2
    participant DB as PostgreSQL

    P1->>DB: BEGIN; insert EventOrder(PENDING/PAID, cash session id)
    P1->>DB: updateMany(EventProduct, id AND stock >= 1, stock = stock - 1, pendingDelivery = pendingDelivery + 1)
    P2->>DB: BEGIN; insert EventOrder(...)
    P2->>DB: updateMany(EventProduct, id AND stock >= 1, stock = stock - 1, pendingDelivery = pendingDelivery + 1)
    DB-->>P1: 1 row matched (stock 1 to 0) — sale commits
    DB-->>P2: 0 rows matched (stock already 0) — sale fails
    P2->>DB: ROLLBACK (order insert undone)
    P2-->>P2: 409 insufficient stock, stock unchanged
    Note over P1,DB: zero-row match IS the rejection; no read-modify-write arithmetic exists in app code (D4)
```

Traces to: `event-cantina` *Atomic stock via conditional updateMany* (scenarios: decrement applies, guard rejects, concurrency, no arithmetic in application code).

### 4. DELIVERY redemption

```mermaid
sequenceDiagram
    participant S as Cantina staff (CANTINA)
    participant A as /api/event-staff/deliveries
    participant DB as PostgreSQL

    S->>A: GET order by token (screen)
    A->>DB: read EventOrder + EventOrderItem + EventProduct
    A-->>S: screen shows EACH item and exact quantity to hand over
    S->>A: POST confirm {token}
    A->>G: requireEventStaff(eventScope, role CANTINA or CAJA)
    A->>DB: BEGIN; INSERT EventRedemption(token, kind = DELIVERY)
    alt token already delivered
        DB-->>A: violation of @@unique([token, kind])
        A-->>A: ROLLBACK
        A-->>S: 409 already delivered
    else first delivery of this kind
        loop per component product of the combo / order
            A->>DB: updateMany(EventProduct, stock/pendingDelivery >= qty, decrement qty)
            alt guard matched 0 rows
                DB-->>A: 0 rows — whole transaction ROLLBACK (redemption not recorded)
                A-->>S: 409 stock inconsistency
            end
        end
        DB-->>A: COMMIT
        A-->>S: 200 delivered (recorded against the token; pendingDelivery decremented atomically)
    end
    Note over A,DB: ENTRY and DELIVERY are distinct kinds, so one token may hold one redemption of each
```

Traces to: `event-cantina` *DELIVERY redemption shows exactly what to hand over*, *Redemption idempotency* (same token, different kinds both allowed).

### 5. Cash session + settlement

```mermaid
sequenceDiagram
    participant Z as CAJA staff
    participant A as /api/event-staff/cash
    participant ST as POST /api/eventos/[id]/settlement
    participant DB as PostgreSQL

    Z->>A: POST open {openingCash Decimal}
    A->>G: requireEventStaff(eventScope, role CAJA)
    A->>DB: insert EventCashSession(OPEN, eventId, staffId, openingCash)
    Note over A,DB: POS sales are recorded against the open session
    Z->>A: POST close {countedAmount Decimal}
    A->>DB: update session to CLOSED + closingCount + closedAt
    A-->>Z: session closed; further sales against it are rejected
    Z->>ST: POST settle (event must be CLOSED)
    ST->>G: requireEvent organizer/admin + gate on
    ST->>DB: count EventCashSession WHERE status = OPEN AND eventId = ?
    alt any open session exists
        ST-->>Z: 409 settlement blocked until every session is closed
    else all sessions closed (or none)
        ST->>DB: compute from THIS event only: tickets issued vs redeemed (unredeemed listed), stock sold vs delivered, counted cash vs recorded POS sales (difference reported), contract fee per feeMode (Decimal)
        ST->>DB: insert EventSettlement(eventId @unique); Event.status CLOSED to SETTLED
        ST-->>Z: settlement report (totals exist only here — never MonthlyClosing / Commission / morosidad / KPIs)
    end
```

Traces to: `event-settlement` all requirements (per-closed-event, issued vs redeemed, sold vs delivered, three fee modes, exclusion, cash arqueo, open session blocks settlement); `event-cantina` *Shift and cash session lifecycle* (CAJA only, closing records count).

### 6. Feature gate off

```mermaid
sequenceDiagram
    participant U as Any requester
    participant R as Event route (page or API)
    participant N as Event staff login
    participant C as SiteConfig (clubId = null, key = events_enabled)

    U->>R: GET /eventos/... or /admin/eventos/... or /api/eventos/...
    R->>C: read events_enabled
    C-->>R: off
    R-->>U: 404 not found (and no event navigation rendered)
    U->>N: POST /api/event-staff/login {eventId, pin}
    N->>C: read events_enabled
    C-->>N: off
    N-->>U: authentication rejected
    Note over R,C: gate ON — routes proceed through the event guard per role; toggling changes nothing outside the event subsystem
```

Traces to: `event-management` *Platform feature gate* (all four scenarios); proposal rollback plan.

## Data Model Sketch

All models are additive; enums are new. `Decimal` marks every money field (D7).

| Entity | Key fields | Constraints / relations |
|--------|-----------|-------------------------|
| `EventOrganizer` | `name`, `clubId?` | PK; `clubId → Club` optional, **additive** (never queried against `Club`; the organizer's own value is read only as ownership scope). Root for all events. |
| `Event` | `organizerId` **mandatory**, `name`, `status` (`DRAFT→PUBLISHED→ON_SALE→CLOSED→SETTLED`), `startsAt`, `endsAt`, sale/redemption window fields | `organizerId → EventOrganizer`; forward-only lifecycle enforced by transition helper; per-instance state (no shared state across events) |
| `EventContract` | `feeMode` (`FIXED\|PERCENTAGE\|MIXED`), `fixedAmount? Decimal`, `percentage? Decimal` | `eventId @unique` (**load-bearing**: exactly one contract per event); fee applied only at settlement |
| `EventTicketType` | `kind` (`GENERAL\|ANTICIPADA\|CORTESIA`), `price Decimal`, `cap?`, `perOrderLimit?`, `remaining?` | `remaining` is the conditional-guard column (**load-bearing** write path: `updateMany ... remaining >= qty`); `@@unique([eventId, name])` |
| `EventSector` | `kind` (`SECTOR\|TABLE\|LOCATION`), `capacity`, `occupied` | `eventId → Event` (layout never shared across events); `occupied` guarded by `updateMany ... occupied >= n` (**load-bearing**); supporting `EventSeatHold` (`expiresAt`, TTL) for hold release |
| `EventProduct` | `name`, `price Decimal`, `stock?`, `pendingDelivery?` | `eventId → Event`; `stock` and `pendingDelivery` both guarded by `gte` conditional updates (**load-bearing**); supporting `EventProductComponent` for combos (each component decremented from the same event's stock) |
| `EventOrder` | `status` (`PENDING\|PAID\|CANCELLED`), `total Decimal`, `gateway` (`STRIPE\|MERCADOPAGO\|POS`), `gatewayRef`, signed POS order token (HMAC over order id, **no column**) | `idempotencyKey @unique` (**load-bearing**: webhook re-delivery cannot double-confirm); `eventId → Event`; own orders — no `Payment` row |
| `EventOrderItem` | `qty`, `unitPrice Decimal`, `ticketTypeId?`, `productId?` | `orderId → EventOrder`; sums stay `Decimal` |
| `EventTicket` | `ticketTypeId`, `orderId`, `qrToken` | `qrToken @unique` (**load-bearing**: one QR per ticket); payload = signed HMAC(`ticketId`, `eventId`, nonce), no PII. **No redemption field** — `EventRedemption` is the single source of truth, so a second copy of the same fact cannot drift from the constraint |
| `EventRedemption` | `token`, `kind` (`ENTRY\|DELIVERY`), `eventId`, `staffId?`, `orderId?`, `createdAt` | `@@unique([token, kind])` (**load-bearing**: THE anti-double-redemption defense; inserted in a transaction; `ENTRY` does not satisfy `DELIVERY`) |
| `EventStaff` | `role` (`PUERTA\|CAJA\|CANTINA`), `pinHash` (SHA-256), `pinExpiresAt`, `attempts`, `validFrom/validTo` | `eventId → Event`; `AdminRole` enum untouched; sessions are short-lived signed cookies revalidated against this row per request (revocation = row change) |
| `EventCashSession` | `status` (`OPEN\|CLOSED`), `openingCash Decimal`, `closingCount? Decimal`, `closedAt?`, `openedBy/staff` | `eventId → Event` (never spans events); CAJA-only open/close/count; closed session rejects sales; **any** open session blocks settlement |
| `EventSettlement` | `ticketsIssued/Redeemed/Unredeemed`, `soldQty/deliveredQty`, `countedCash/recordedPosSales/cashDiff Decimal`, `revenue Decimal`, `platformFee Decimal`, `computedAt` | `eventId @unique` (**load-bearing**: settlement is idempotent); reads only its own event's records; zero FKs to `Member\|Plan\|Fee\|Payment` |

**Load-bearing constraint summary** (each is a review item):

1. `EventRedemption.@@unique([token, kind])` — sole anti-double-redemption defense (D3).
2. `EventTicket.qrToken @unique` — one QR per ticket.
3. `EventOrder.idempotencyKey @unique` — webhook/retry idempotency.
4. Conditional `updateMany` + `gte` on `EventTicketType.remaining`, `EventProduct.stock`, `EventProduct.pendingDelivery`, `EventSector.occupied` — the only write paths to those columns (D4).
5. `EventContract.eventId @unique` and `EventSettlement.eventId @unique` — one contract and one settlement per event instance.
6. Zero FKs from any `Event*` model to `Member` / `Plan` / `Fee` / `Payment` — the regime boundary (D2).

## Route and Permission Surface

| Namespace | Audience | Guard | Reach |
|-----------|----------|-------|-------|
| `/eventos/*` | Anonymous buyers | none (public); gate checked | Catalog, event page, checkout screens |
| `/api/eventos/checkout`, `/api/eventos/webhooks/[provider]` | Buyers / gateways | public + gateway signature verification; gate checked | Create own `EventOrder`, confirm via signed notification |
| `/api/eventos/*` (management) | Organizer admins, platform admins | event guard (organizer context) + gate | Event ABM, lifecycle transitions, contract, ticket types, sectors, cantina catalog |
| `/admin/eventos/*` | Organizer admins, platform admins | event guard (organizer context) + gate | Management screens (mirrors `/admin/clubes` separation: organizers never appear in `/admin/clubes`) |
| `/api/event-staff/*` | `EventStaff` only (PIN login, short-lived session) | event guard (staff context: `staffId`, `eventId`, `role`) + gate | `PUERTA`: ENTRY redemptions for **its event only**; `CAJA`: cash sessions + POS sales; `CANTINA`: POS sales + DELIVERY redemptions |

Role → data rules:

- `PUERTA` reaches redemption and event-entry screens for its own event; no member, fee, payment, or closing endpoint is reachable.
- `CAJA` operates cash sessions (open/close/count) for its own event only; `PUERTA` attempting a cash-session operation is denied (`event-cantina` scenario *Only CAJA operates a session*).
- `CANTINA` sees the DELIVERY handover screen and POS for its own event; fee/closing data is unreachable.
- A staff session for event A requesting event B screens is denied — the guard compares the session's `eventId` to the route's event on every request.

**Explicit isolation statement:** no event route hangs off `/api/admin/members` or `/api/member/*`. No endpoint under `/api/eventos/*`, `/api/event-staff/*`, `/admin/eventos/*`, or `/eventos/*` reads `Member`, `Fee`, `Payment`, or `MonthlyClosing` data, and no event handler is added to the existing member checkout or webhook files (`src/app/api/checkout`, `src/app/api/webhooks/*` remain unmodified).

## Sequencing / Delivery Boundaries

The proposal references a "phase 0" guard in its risk table but does not enumerate phases; the slices below are derived from its capability list, ordered so each is independently verifiable (lint + `npx tsc --noEmit` + `npm run build` + the capability's own spec scenarios as manual checks).

| Slice | Contents | Independent verification |
|-------|----------|--------------------------|
| S0 | Additive schema skeleton (`Event*` models, enums, one `Club` relation) + `events_enabled` gate helper + event guard (`src/lib/eventos/guard.ts`) | Clean-tree migration applies; gate-off → 404 on a probe route + staff login rejected; guard unit tests |
| S1 | `event-management`: organizer ABM, event CRUD, lifecycle transitions, `EventContract` | Forward-only transition tests; organizer scoping test (two organizers see only their events); create with no member data |
| S2 | `event-staff-access`: `EventStaff` ABM, PIN login (SHA-256 + expiry + attempts), short-lived scoped sessions | Lock/expiry/revocation scenarios; staff cannot reach member endpoints |
| S3 | `event-ticketing`: ticket types, checkout with own orders, gateway webhooks, QR issuance | Cap/per-order/concurrency scenarios; decoded-token no-PII assertion; existing checkout files unmodified (diff check) |
| S4 | `event-sectors`: layout ABM, capacity accounting, TTL holds | Last-seat concurrency scenario; expired-hold release scenario |
| S5 | `event-cantina`: catalog/combos, atomic stock, ENTRY/DELIVERY redemption, cash sessions | Zero-row guard scenarios; double-delivery constraint scenario; CAJA-only session scenarios |
| S6 | `event-settlement`: issued vs redeemed, sold vs delivered, arqueo reconciliation, three fee modes, open-session block | Fee-mode arithmetic tests (Decimal); MonthlyClosing/Commission/morosidad/KPI diff stays clean |

Ordering rationale: S0's guard and gate are prerequisites for every route (proposal risk: no `middleware.ts`, guards must be centralized first). S2 precedes S3/S5 because redemption flows need staff context. S6 is last because it reads every other slice's records. Each slice ships behind the same gate; the feature flag flips only after S6.

## File Changes

| File | Action | Description |
|------|--------|-------------|
| `prisma/schema.prisma`, migrations | Modify (additive only) | `Event*` models + `EventOrganizer`; one optional relation on `Club`; no existing column/index/enum altered |
| `src/lib/eventos/guard.ts`, `qr.ts`, `stock.ts`, `settlement.ts`, `gate.ts` | Create | Event guard (D8), HMAC signing (D6), conditional-update helpers (D4), settlement math, gate reader (D9) |
| `src/app/api/eventos/**`, `src/app/api/event-staff/**` | Create | Public checkout/webhooks, management endpoints, staff auth + redemption/POS/cash endpoints |
| `src/app/eventos/**`, `src/app/admin/eventos/**` | Create | Public and management screens |
| `src/lib/access.ts`, `src/lib/auth.ts`, `src/app/api/checkout/**`, existing files under `src/app/api/webhooks/**`, `src/lib/reports.ts`, `src/lib/kpis.ts` | Untouched | Existing recurring files verified unmodified by diff; the ONLY webhooks additions are the new event handlers `src/app/api/webhooks/eventos/{mercadopago,stripe}/route.ts` (added, nothing existing changed) |
| `src/lib/mercadopago.ts` | Modify (additive) | Optional `items` parameter so the event checkout can pass order lines (task 4.x, W4 of the verify report): +37/−10, the default request body is byte-identical when `items` is omitted and is pinned by `tests/unit/mercadopago-preference.test.ts:48`; the member checkout/webhook handlers themselves stay untouched |
| `prisma/seed.ts` | Modify | Seed the single platform `events_enabled` row (`clubId = null`) |

## Testing Strategy

| Layer | What | Approach |
|-------|------|----------|
| Unit (pure) | HMAC sign/verify + no-PII payload assertion, lifecycle transition table, fee-mode math (Decimal), TTL expiry evaluation | `arca.test.ts` / `fees.test.ts` style |
| Unit (mocked Prisma) | Conditional-update zero-row paths, webhook idempotency via `idempotencyKey`, settlement open-session block | existing unit style |
| Integration (DB, where available) | `@@unique([token, kind])` double-insert rejection, concurrent cap/stock/seat scenarios | real constraint behavior is the point — test against Postgres |
| Manual / spec scenarios | Gate-off 404 + login rejection, DELIVERY handover screen, arqueo difference report | walk the spec scenarios per capability |

## Migration / Rollout

One additive `prisma migrate dev` on a **clean git tree** (proposal risk: dirty `schema.prisma` / untracked migration must not pollute the first `Event*` migration). Ship flag-off. Rollback = set `events_enabled` off: routes 404, nav hides, staff login rejects; no data migration, no destructive revert, existing behavior byte-identical.

## Open Questions

- [ ] Exact `SiteConfig` key names beyond `events_enabled` (e.g., per-event payment provider overrides) — only `events_enabled` is fixed by the specs; others follow the existing `saas_*` naming convention but are not yet specified.
- [ ] ARCA emission for events — explicitly out of scope (proposal; `Comprobante` requires `memberId`); revisit when fiscal requirements are confirmed.
- [x] Gateway credentials for standalone organizers with no `clubId` — RESOLVED: **option B** (proposal) — payments are collected in the ORGANIZER's own gateway account; each organizer stores their own credentials in `EventGatewayCredential` (`prisma/schema.prisma:914`, AES-256-GCM encrypted at rest via `src/lib/eventos/gateway-credentials.ts`), so no platform-level credential source is needed. SiteConfig gateway keys belong to the fee domain and are deliberately NOT read by the events checkout.
- [x] Organizer authentication for `/admin/eventos` — RESOLVED: the existing platform NextAuth session (`getServerSession(authOptions)` in `requireEventAdmin`, `src/lib/eventos/guard.ts:84`) with an ownership ACL in `requireOwnedEvent` (`guard.ts:103+`): no organizer-specific credential system was built; foreign events are reported as 404 (no disclosure).
- [x] Token provenance for direct cantina POS sales — RESOLVED: a **signed token** (HMAC over the POS order id reusing the `src/lib/eventos/qr.ts` infrastructure, payload discriminated from ticket tokens) identifies the order for the `DELIVERY` flow; no `redemptionToken` column is added (data-model row amended accordingly).
- [ ] TTL values and release mechanism for sector holds and abandoned PENDING ticket-type holds (lazy sweep vs. cron) — specs mandate release, not the duration or scheduler.

## Checklist

- [ ] Every design decision above cites the requirement it satisfies; no behavior invented beyond the specs.
- [ ] All six sequence diagrams present and consistent with the data model's load-bearing constraints.
- [ ] Zero FKs from `Event*` to `Member`/`Plan`/`Fee`/`Payment`; zero diffs in recurring-money files.
- [ ] Gate-off behavior matches the proposal rollback plan (404 + nav hidden + login rejected).
- [ ] Slices S0–S6 each independently verifiable behind the same flag.

## Next step

Proceed to the OpenSpec tasks phase (`tasks.md`), grouping tasks by slices S0–S6 with hierarchical numbering.
