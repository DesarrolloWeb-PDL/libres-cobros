# Design: Itemized Per-Service Pricing for One-Off Events ("Presupuesto por evento")

## Technical Approach

Two additive Prisma models — `EventQuote` (`eventId @unique`) and `EventQuoteLine` — replace the revenue commission as the settlement fee source while `EventContract` stays in the schema, deprecated and untouched. The quote route (`GET/PUT /api/eventos/[id]/quote`) clones the proven contract route shape (`requireOwnedEvent`, zod schema in `src/types/eventos.ts`, `apiSuccess/apiError`); the admin panel (`EventQuotePanel`) renders the four fixed line kinds with operator-entered unit prices. `src/lib/eventos/settlement.ts` gains a second fee path selected by a platform `SiteConfig` flag `event_quote_pricing_enabled` (`clubId = null`): ON sums the quote lines with the `TICKETING_PER_TICKET` quantity derived from `ticketsIssued`, OFF keeps `computePlatformFee(contract, revenue)` byte-for-byte. Every money value is `Decimal`; no client-supplied total is ever accepted or stored; collection stays off-platform.

## Context / Constraints

The two-regime boundary inherited from the archived `one-off-events` change still holds and this change must not weaken it:

| Regime | Fee mechanism today | After this change (flag ON) |
|--------|---------------------|------------------------------|
| Recurring SaaS/fees | `Fee`, `Payment`, `Commission`, `MonthlyClosing` | untouched — zero reads, zero writes |
| One-off events | `EventContract` (`FIXED\|PERCENTAGE\|MIXED`) × `revenue` | `EventQuote` line items; `revenue` informational only |

Binding constraints carried from the proposal's Locked Decisions:

- **One quote per event** — `EventQuote.eventId @unique`; the quote is the single "Presupuesto por evento" bundling ticketing + POS + equipment.
- **Four line kinds, no fifth** — `TICKETING_BASE`, `TICKETING_PER_TICKET`, `POS_USER`, `EQUIPMENT`. Connectivity is **never** a priced kind; it may only appear inside `EQUIPMENT` description text ("tiqueadoras" rental includes connectivity).
- **Operator-entered prices** — no hardcoded price table, no global pricing policy (one-off-events decision 4).
- **Derived per-ticket quantity** — `TICKETING_PER_TICKET` quantity comes from `ticketsIssued` at settlement; it cannot be known at quote time.
- **Fee = Σ (quantity × unitAmount)** in `Decimal`; `revenue` no longer multiplies into the fee.
- **Off-platform collection** — no gateway call, no invoice, no ARCA emission anywhere in this change.
- **Additive schema only** — `EventContract` remains readable; rollback needs no destructive migration.
- **Isolation** — zero foreign keys `Event*` → `Member | Plan | Fee | Payment`; no event amount reaches `MonthlyClosing`, `Commission`, morosidad, or KPIs.
- **Testing fully fictional** — no real credentials, gateway calls, or money movement in any test.

## Architecture Decisions

### D1 — Data model: `EventQuote` + `EventQuoteLine`, additive, one row per event

**Decision:** New enum `EventQuoteLineKind { TICKETING_BASE TICKETING_PER_TICKET POS_USER EQUIPMENT }` and two models (exact fields in the Data Model Sketch below). `EventQuote.eventId @unique` is load-bearing: exactly one "Presupuesto por evento" per event, mirroring `EventContract.eventId @unique`. `Event` gains only one optional reverse relation (`quote EventQuote?`); no existing column, index, or enum is altered. `EventQuoteLine` deletes cascade from its quote so the replace-all write in D6 cannot orphan rows. No unique constraint on `kind`: the schema permits several `EQUIPMENT` lines (POS PC and "tiqueadoras" priced separately); the panel defaults to one row per kind and offers "Agregar equipo" for extra equipment rows.

**Alternatives considered:**
1. One row per kind enforced by `@@unique([quoteId, kind])` — rejected: forces a single unit price for PC and printers, and the proposal constrains *kinds*, not line cardinality.
2. Storing a `lineTotal` column (or a `total` on the quote) — rejected: a stored total is a second source of truth that a tampered POST could influence; totals are derived at settlement only (D2).
3. Reusing/extending `EventContract` with JSON line items — rejected: breaks additive-only rollback, hides rows from SQL, and keeps the deprecated contract load-bearing.

**Consequences:** Review has a mechanical gate — grep the two new models for `Member|Plan|Fee|Payment` relations (expect zero) and for `Float` (expect zero). `EventContract` and `EventContractFeeMode` remain in `schema.prisma`, untouched, until a later change drops them (proposal decision 9).

### D2 — Server-authoritative line math: no client totals, forced base quantity, ignored per-ticket quantity

**Decision:** The zod schema (`QuoteUpsertSchema`, `src/types/eventos.ts`) accepts ONLY `{ lines: [{ kind, description?, quantity?, unitAmount }] }`. Unknown keys are stripped by zod, so a posted `total`/`lineTotal` is silently discarded — nothing on the client can influence a stored amount. Rules enforced by `superRefine` (Spanish messages, mirroring `ContractUpsertSchema`):

| Kind | `quantity` rule | `unitAmount` rule |
|------|-----------------|-------------------|
| `TICKETING_BASE` | must be `1` (or omitted → stored as `1`) | required, `≥ 0` |
| `TICKETING_PER_TICKET` | **not accepted** — stored as `0` placeholder | required, `≥ 0` |
| `POS_USER` | required, integer `≥ 1` | required, `≥ 0` |
| `EQUIPMENT` | required, integer `≥ 1` | required, `≥ 0` |

At least one line is required. The server stores `quantity` and `unitAmount` only — line totals are computed in `Decimal` at settlement (D3), never persisted.

**Alternatives considered:**
1. Trust the client's line total and only re-validate it — rejected: re-computation is strictly simpler than verification and the proposal fixes it ("the server recomputes every line total … never trusting a posted total").
2. Store the derived per-ticket quantity as `null` instead of `0` — rejected: `quantity Int` stays non-NULL for the same reason `EventTicketType.remaining` is non-NULL (one-off-events D4): a NULL invites accidental arithmetic; `0` is an explicit, documented placeholder.

**Consequences:** The `TICKETING_PER_TICKET.quantity = 0` row is a load-bearing placeholder: any code that ever multiplied the *stored* quantity of that kind would bill zero. The fee function (D3) is the ONLY reader of quote quantities, and it overrides that kind — enforced by a unit test.

### D3 — Fee algorithm: derived per-ticket quantity, exact `Decimal` summation

**Decision:** `computeQuotePlatformFee(lines, ticketsIssued)` in `src/lib/eventos/settlement.ts`:

```
effectiveQty(line) = line.kind === 'TICKETING_PER_TICKET' ? ticketsIssued : line.quantity
platformFee       = Σ over lines of  new Prisma.Decimal(effectiveQty × unitAmount)
```

- **Derived quantity:** `ticketsIssued` is the same event-scoped `EventTicket.count` already computed at the top of `computeSettlementTotals` — the per-ticket fee can never drift from the reconciled ticket count because there is exactly one count.
- **Decimal exactness:** each line total is `unitAmount.mul(effectiveQty)` (integer multiplier, decimal multiplicand — exact by construction); the sum is `.add` over lines. No division, no percentage, no `Number()` conversion on money. Example: base `1 × 30000` + per-ticket `37 × 1500.50` + POS `2 × 20000` + equipment `3 × 15000` = `170,518.50` exactly — `55518.50` is representable only because it is never routed through binary floating point.
- **Validation at settlement (`QUOTE_INVALID`):** unknown kind (defensive — enum makes it unreachable), empty line set, negative `unitAmount`, or `quantity < 1` on any non-per-ticket kind. A missing quote row throws `QUOTE_MISSING`. Both are `SettlementError`s rolled back with the transaction — settlement never invents a default fee (proposal decision 8).

**Alternatives considered:**
1. Compute the fee as SQL `SUM(quantity * unit_amount)` — rejected: the derived substitution (`ticketsIssued` into one kind) is app logic anyway, and `Decimal` methods are the established, tested pattern (`computePlatformFee`).
2. Accept a zero-fee quote (all lines `0`) silently — rejected: it is legal per validation (free items exist) but is surfaced in the settlement report; blocking it would invent a pricing policy the operator did not ask for.

**Consequences:** `computePlatformFee(contract, revenue)` stays byte-for-byte untouched as the flag-OFF path — it is the rollback. The quote path never reads `revenue` for the fee; `revenue` is still computed and stored on `EventSettlement` as an informational total.

### D4 — Flag semantics: one read point inside `computeSettlementTotals`, fail-closed both ways

**Decision:** New platform key `event_quote_pricing_enabled` follows the `events_enabled` pattern exactly: constant + ensure-helper in `src/lib/eventos/gate-row.ts`, reader `isEventQuotePricingEnabled()` in `src/lib/eventos/gate.ts` (explicit `clubId: null AND key = …`, ordered `updatedAt desc, id desc`, absent row or any non-`'true'` value = OFF). The generic ensure logic is factored into an internal `ensurePlatformFlagRow(client, key)`; `ensureEventsGateRow` becomes a thin wrapper so `eventos-gate.test.ts` keeps passing unchanged, and `ensureEventQuotePricingGateRow` is the new sibling. `prisma/seed.ts` ensures the new row **OFF by default**; an existing value is never overwritten on re-seed.

The flag is read at exactly ONE point — inside `computeSettlementTotals`, through the injected `SettlementReadClient` (a new `siteConfig.findFirst` member), not through `gate.ts`'s module-level `prisma` — so the existing mocked-Prisma settlement tests can drive both paths and a single-read assertion is possible.

| Flag | Settlement fee source | Quote panel | Quote API | Contract API |
|------|----------------------|-------------|-----------|--------------|
| **ON** | quote lines (D3) | rendered | GET/PUT live | live (deprecated, not read by settlement) |
| **OFF / absent row** | `computePlatformFee(contract, revenue)` byte-for-byte | hidden | live — operators pre-enter quotes *before* enabling the flag (proposal risk mitigation) | live, still the fee source |

**Alternatives considered:**
1. Read the flag via `isEventQuotePricingEnabled()` from `gate.ts` inside `settlement.ts` — rejected: bypasses the injected-client pattern, so unit tests could not swap the flag per case without module mocking of `@/lib/db` inside an already-mocked suite.
2. Gate the quote *API* behind the flag too — rejected: the proposal's rollout explicitly requires entering quotes while the flag is still OFF.
3. Per-club flag — rejected: pricing policy is a platform-level rollback switch, same rationale as one-off-events D9.

**Consequences:** Toggling the flag changes ONLY the settlement fee source and the panel rendered on the event detail page; routes, guards, lifecycle, and every other settlement total are identical in both states. To make the rollback switch operable without raw SQL, `event_quote_pricing_enabled` is additionally registered in `CONFIG_KEYS` + `PLATFORM_ONLY_KEYS` + the description map of `src/app/api/admin/site-config/route.ts` (the GET auto-creates it with `''` = OFF, which is fail-closed by the same reader). `events_enabled` itself stays out of that UI — untouched, out of scope.

### D5 — Concurrency: serialize quote edits against settlement with an event-row lock

**Decision:** Both the settlement transaction and the quote `PUT` transaction start by taking a row lock on the event (`SELECT id FROM "Event" WHERE id = $1 FOR UPDATE` via `$queryRaw` inside the existing `prisma.$transaction`). Then:

- Settlement locks first → a concurrent `PUT` blocks until settlement commits, then reads `status = SETTLED` and rejects with `QUOTE_LOCKED`.
- `PUT` locks first → it commits its line replacement, settlement then reads the committed lines (the fee is computed from the quote the operator last saved).

**Alternatives considered:**
1. Accept the race (settlement reads lines, `PUT` commits before the final `transitionEvent`, fee reflects pre-edit lines while the panel shows post-edit lines) — rejected: the drift is money-facing and silent; the repo's established discipline (one-off-events D4: structural guards, not app-level optimism) applies here.
2. Reject quote edits while `status = CLOSED` — rejected: decision 7 says the quote is editable *until it settles*; `CLOSED` is precisely when the operator finalizes the "Presupuesto por evento" before running settlement.
3. `SELECT … FOR UPDATE` on `EventQuote` instead — rejected: the quote row may not exist yet (first `PUT` creates it); the event row always exists and is the same row the lifecycle transition guards.

**Consequences:** Settlement's existing guards (`EVENT_NOT_CLOSED`, open cash session, `SETTLEMENT_ALREADY_EXISTS`, `eventId @unique` P2002) are unchanged; the lock is an additional first statement inside the existing transaction, not a new transaction shape. Unit tests mock `$queryRaw` alongside the existing delegate mocks.

### D6 — API surface: `GET/PUT /api/eventos/[id]/quote` mirroring the contract route

**Decision:** `src/app/api/eventos/[id]/quote/route.ts` — `export const dynamic = 'force-dynamic'`, same `authError()` mapper (401 `UNAUTHORIZED` / 403 `FORBIDDEN` / plain 404 `NOT_FOUND`), same `?organizerId=` scoping through `requireOwnedEvent`.

- **GET** → `requireOwnedEvent(request, id, { id: true })` → `eventQuote.findUnique({ where: { eventId }, include: { lines: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } } })` → `apiSuccess({ data: quote ?? null })`. Absent quote is `200 { data: null }` — mirrors the contract route, NOT an error.
- **PUT** → `requireOwnedEvent(..., { status: true })` → reject `status === 'SETTLED'` with `QUOTE_LOCKED` (409, Spanish message) → `QuoteUpsertSchema.safeParse` (400 `VALIDATION_ERROR`, `validationDetail`) → D5 lock → **replace-all**: `eventQuoteLine.deleteMany({ where: { quoteId } })` + `createMany` for the posted lines inside the same transaction (upsert the quote row first for `eventId @unique`) → `apiSuccess({ data: quote })`.

**Alternatives considered:**
1. PATCH-style per-line updates — rejected: the panel edits the whole "Presupuesto por evento"; replace-all in one transaction keeps the stored set exactly equal to the posted set and cannot leave deleted lines behind.
2. Reject PUT when the flag is OFF — rejected, see D4 row 2.

**Consequences:** No `POST`/`DELETE` resource verbs exist, matching the contract route's GET/PUT-only surface. `EventSettlement` rows are never touched by this route.

### D7 — Admin panel: `EventQuotePanel` supersedes the contract panel's pricing role

**Decision:** New `src/components/admin/eventos/EventQuotePanel.tsx` (client component, same primitives as `EventContractPanel`: `Button`, `Input`, `Label`, `Textarea`, `Alert`, `toast`, `router.refresh()`, `fetch(...?organizerId=)`). It renders exactly the four kinds as rows — kind label, editable `description`, `quantity` (base locked at `1` and disabled; per-ticket shown disabled with the hint *"Se calcula al liquidar según los tiques emitidos"*; POS/equipment editable integers), editable `unitAmount` — plus "Agregar equipo" for extra `EQUIPMENT` rows and "Guardar presupuesto". The section heading on `src/app/admin/eventos/[id]/page.tsx` becomes **"Presupuesto por evento"**; the page reads `isEventQuotePricingEnabled()` server-side and renders `EventQuotePanel` when ON, the existing `EventContractPanel` (heading "Contrato", unchanged) when OFF.

Copy is Spanish with voseo, e.g.: *"Ingresá el precio unitario de cada servicio."*, *"La conectividad está incluida en el alquiler de equipamiento."*, *"Guardá el presupuesto antes de cerrar el evento."*, toast *"Presupuesto guardado" / "Los importes quedan registrados para la liquidación"*.

**Alternatives considered:**
1. Editable `TICKETING_PER_TICKET` quantity field — rejected: decision 4 derives it at settlement; showing it editable would invite the operator to believe it bills.
2. Client-side fee preview posted to the server — rejected: D2 forbids trusting client totals; a purely cosmetic preview may be added later but is not part of this change.

**Conquences:** `EventContractPanel` is kept (deprecated, not deleted) so flag-OFF rollback renders today's screen byte-for-byte.

### D8 — Error taxonomy: quote errors mirror the contract errors

**Decision:** `SettlementErrorCode` gains `'QUOTE_MISSING' | 'QUOTE_INVALID'`; the settlement route maps them to 409 with Spanish domain messages exactly parallel to the existing contract mapping, and `QUOTE_LOCKED` (409) is the new edit-after-settlement code owned by the quote route:

| Code | HTTP | Thrown where | Spanish message (verbatim) |
|------|------|--------------|----------------------------|
| `QUOTE_MISSING` | 409 | settlement (flag ON), no `EventQuote` row | *"El evento no tiene presupuesto para calcular la comisión"* (title *"Presupuesto faltante"*) |
| `QUOTE_INVALID` | 409 | settlement (flag ON), quote unusable (D3 validation) | *"El presupuesto no define importes válidos para calcular la comisión"* (title *"Presupuesto inválido"*) |
| `QUOTE_LOCKED` | 409 | quote `PUT`, event `SETTLED` | *"El presupuesto no puede modificarse porque el evento ya está liquidado"* (title *"Presupuesto bloqueado"*) |
| `CONTRACT_MISSING` / `CONTRACT_INVALID` | 409 | settlement (flag OFF) | unchanged, byte-for-byte |
| `VALIDATION_ERROR` | 400 | quote `PUT`, zod failure | existing `validationDetail` (Spanish) |
| `UNAUTHORIZED` / `FORBIDDEN` / `NOT_FOUND` | 401/403/404 | guard, both routes | existing plain mappings, never echoing `error.message` on 404 |

Unchanged settlement errors (`EVENT_NOT_CLOSED`, `OPEN_CASH_SESSION`, `SETTLEMENT_ALREADY_EXISTS`) keep their current codes and messages.

## Sequence Diagrams

### 1. Quote write (`PUT /api/eventos/[id]/quote`)

```mermaid
sequenceDiagram
    participant O as Operator (admin)
    participant R as PUT /api/eventos/[id]/quote
    participant G as requireOwnedEvent (guard)
    participant DB as PostgreSQL

    O->>R: { lines: [{kind, description?, quantity?, unitAmount}] }
    R->>G: gate on? session? organizer owns event?
    alt gate off / unknown / foreign event
        G-->>O: 404 plain (no disclosure)
    end
    alt event.status = SETTLED
        R-->>O: 409 QUOTE_LOCKED (nothing written)
    end
    R->>R: QuoteUpsertSchema.safeParse (kinds, base qty = 1, per-ticket qty NOT accepted, unitAmount >= 0; posted totals stripped)
    alt invalid
        R-->>O: 400 VALIDATION_ERROR (Spanish detail)
    end
    R->>DB: BEGIN; SELECT id FROM "Event" WHERE id = ? FOR UPDATE (D5)
    R->>DB: upsert EventQuote (eventId @unique) + deleteMany lines + createMany lines
    DB-->>R: committed (stored set == posted set)
    R-->>O: 200 quote with lines
    Note over R,DB: line totals are NEVER stored or echoed as authoritative — settlement recomputes quantity x unitAmount in Decimal (D2/D3)
```

Traces to: proposal decisions 1–3, 7; capability `event-pricing` (*edit-until-settlement*, *operator-entered unit prices*).

### 2. Settlement with the flag ON (quote fee path)

```mermaid
sequenceDiagram
    participant O as Organizer admin
    participant S as POST /api/eventos/[id]/settlement
    participant DB as PostgreSQL
    participant F as SiteConfig (clubId = null, key = event_quote_pricing_enabled)

    O->>S: settle
    S->>S: guards unchanged: status CLOSED, no OPEN cash session, no EventSettlement yet
    S->>DB: BEGIN; SELECT ... FOR UPDATE on Event (D5)
    S->>DB: computeSettlementTotals(tx, eventId)
    S->>F: read flag (single read point, fail-closed)
    F-->>S: ON
    S->>DB: eventQuote.findUnique({ eventId }) with lines
    alt quote row absent
        S-->>O: 409 QUOTE_MISSING (transaction rolled back, nothing written)
    else quote invalid (empty/unknown kind/negative amount)
        S-->>O: 409 QUOTE_INVALID (rolled back)
    else valid
        S->>DB: ticketsIssued (existing event-scoped count)
        S->>S: platformFee = sum(unitAmount x (kind = TICKETING_PER_TICKET ? ticketsIssued : quantity)) in Decimal
        S->>DB: INSERT EventSettlement (eventId @unique; revenue stored informational; platformFee from quote)
        S->>DB: transitionEvent CLOSED -> SETTLED (conditional updateMany)
        DB-->>S: COMMIT
        S-->>O: settlement report (fee = quote lines; contract NOT read)
    end
    Note over S,F: flag OFF -> same transaction, computePlatformFee(contract, revenue) byte-for-byte (rollback path, diagram 3)
```

Traces to: proposal decisions 4, 5, 7, 8; capabilities `event-pricing` (derived quantity) and `event-settlement` (fee from quote lines, `QUOTE_MISSING` blocks).

### 3. Flag OFF — rollback path and panel switch

```mermaid
sequenceDiagram
    participant O as Operator
    participant P as /admin/eventos/[id] (server page)
    participant S as POST /api/eventos/[id]/settlement
    participant F as SiteConfig (event_quote_pricing_enabled)

    O->>P: open event detail
    P->>F: read flag
    F-->>P: OFF (or row absent)
    P-->>O: EventContractPanel ("Contrato") — quote panel hidden
    O->>S: settle
    S->>F: read flag (single read point)
    F-->>S: OFF
    S->>S: computePlatformFee(contract, revenue) — existing code path, byte-for-byte
    S-->>O: settlement report (every other total identical to the ON path)
    Note over F,O: toggle ON -> panel swaps to "Presupuesto por evento" and the NEXT settlement reads the quote; already-created EventSettlement rows never change (snapshot)
```

Traces to: proposal rollback plan (flag OFF restores current behavior with no data migration); capability `event-management` (contract panel superseded, contract row kept).

### 4. Edit attempted after settlement

```mermaid
sequenceDiagram
    participant O as Operator
    participant R as PUT /api/eventos/[id]/quote
    participant DB as PostgreSQL

    alt event already SETTLED
        O->>R: save quote
        R->>R: event.status = SETTLED (from requireOwnedEvent select)
        R-->>O: 409 QUOTE_LOCKED (no write) — EventSettlement.platformFee cannot drift
    else race: settlement in flight
        O->>R: save quote
        R->>DB: BEGIN; SELECT ... FOR UPDATE on Event — blocks
        DB->>DB: settlement tx (diagram 2) commits fee + SETTLED
        DB-->>R: lock granted
        R->>R: re-read status = SETTLED
        R-->>O: 409 QUOTE_LOCKED (no write)
    end
```

Traces to: proposal decisions 7–8 (quote edits rejected once `SETTLED`; snapshot cannot drift).

## Data Model Sketch

All models additive; `Decimal` marks every money field; zero FKs to `Member`/`Plan`/`Fee`/`Payment`.

| Entity | Key fields | Constraints / relations |
|--------|-----------|-------------------------|
| `EventQuoteLineKind` (enum) | `TICKETING_BASE`, `TICKETING_PER_TICKET`, `POS_USER`, `EQUIPMENT` | New enum — exactly four values, no fifth; connectivity is not representable as a kind (decision 2) |
| `EventQuote` | `eventId` | PK `id`; `eventId @unique` (**load-bearing**: one "Presupuesto por evento" per event); `event Event @relation` (one optional reverse relation on `Event`, additive); `lines EventQuoteLine[]`; `createdAt`/`updatedAt` |
| `EventQuoteLine` | `kind EventQuoteLineKind`, `description String @default("")`, `quantity Int`, `unitAmount Decimal` | `quote EventQuote @relation(fields: [quoteId], references: [id], onDelete: Cascade)` (**load-bearing**: replace-all cannot orphan rows); `@@index([quoteId])`; `quantity = 0` on `TICKETING_PER_TICKET` is a documented placeholder overridden at settlement (D2); no unique on `kind` |

**Load-bearing constraint summary** (each is a review item):

1. `EventQuote.eventId @unique` — exactly one quote per event (proposal decision 1).
2. Zero FKs from `EventQuote`/`EventQuoteLine` to `Member` / `Plan` / `Fee` / `Payment` — regime boundary; grep must return zero.
3. No `lineTotal`/`total` column anywhere — tampered totals are structurally unstorable (D2).
4. Every new money column is `Decimal`; no `Float`, no app-side float arithmetic on quote amounts (D3).
5. `TICKETING_PER_TICKET` stored `quantity` is never read by the fee — only `ticketsIssued` substitutes (D2/D3).
6. Event-row lock at the start of both the settlement and quote-`PUT` transactions — the edit/settle serializer (D5).

## API Surface

| Method + path | Audience | Guard | Behavior |
|---------------|----------|-------|----------|
| `GET /api/eventos/[id]/quote` | organizer admins, platform admins | `requireOwnedEvent` (+ gate) | quote with lines, or `200 { data: null }` when absent |
| `PUT /api/eventos/[id]/quote` | organizer admins, platform admins | `requireOwnedEvent` (+ gate) | validate → `QUOTE_LOCKED` if `SETTLED` → D5 lock → replace-all lines → 200 quote |
| `POST /api/eventos/[id]/settlement` | organizer admins, platform admins | unchanged | + flag read inside `computeSettlementTotals`; + `QUOTE_MISSING`/`QUOTE_INVALID` mapping; everything else byte-for-byte |
| `GET/PUT /api/eventos/[id]/contract` | organizer admins, platform admins | unchanged | untouched — works in both flag states (deprecated while ON) |

No new namespaces, no public/buyer surface, no `/api/event-staff` surface: quotes are money-adjacent admin data and stay behind the organizer guard.

## Flag Semantics (both ways)

- **Storage:** `SiteConfig` row `key = 'event_quote_pricing_enabled'`, `clubId = null`; reader pins the explicit NULL filter and orders `updatedAt desc, id desc` (Postgres NULL-unique semantics — same lesson as `events_enabled`); absent row, `''`, or any non-`'true'` value = **OFF** (fail-closed).
- **Seed:** `ensureEventQuotePricingGateRow` creates it OFF and never overwrites an existing value (re-seed safe), via the shared `ensurePlatformFlagRow` helper.
- **Operator control:** registered in the platform scope of `/api/admin/site-config` (`CONFIG_KEYS` + `PLATFORM_ONLY_KEYS` + description *"Habilita el presupuesto por evento como fuente de la comisión de plataforma"*), so a SUPER_ADMIN flips the rollback switch from the settings UI instead of SQL.
- **ON:** settlement fees from quote lines; `EventQuotePanel` rendered; contract panel hidden; contract row untouched and unread by settlement.
- **OFF:** settlement fees from the contract, byte-for-byte (regression-pinned by the existing untouched `eventos-settlement*.test.ts` contract cases); contract panel rendered; quote API still accepts pre-entry.
- **Toggling never mutates data:** no row is written or deleted by the flag itself; already-created `EventSettlement` snapshots are immutable in both directions.

## Error Taxonomy

See D8 for the full table. Principles: 409 for every domain rejection (mirroring the contract/settlement precedent), 400 only for zod validation with Spanish detail, plain 404s from the guard that never echo `error.message` or the gate name, and every rejection happening **before** any write (or inside the rolled-back transaction).

## File Changes

| File | Action | Description |
|------|--------|-------------|
| `prisma/schema.prisma` | Modify (additive only) | `EventQuoteLineKind`, `EventQuote`, `EventQuoteLine`; one optional `quote` relation on `Event`; no existing column/index/enum altered |
| `prisma/seed.ts` | Modify | ensure `event_quote_pricing_enabled` row (`clubId = null`), OFF by default, value never overwritten |
| `src/lib/eventos/gate-row.ts` | Modify (additive) | shared `ensurePlatformFlagRow` helper + `ensureEventQuotePricingGateRow`; `ensureEventsGateRow` becomes a thin wrapper (behavior unchanged) |
| `src/lib/eventos/gate.ts` | Modify (additive) | `EVENT_QUOTE_PRICING_KEY` export + `isEventQuotePricingEnabled()` (fail-closed, NULL-pinned) |
| `src/lib/eventos/settlement.ts` | Modify | `QUOTE_MISSING`/`QUOTE_INVALID` codes; `SettlementReadClient` += `siteConfig.findFirst`, `eventQuote.findUnique`; single flag read; `computeQuotePlatformFee(lines, ticketsIssued)`; D5 lock statement |
| `src/app/api/eventos/[id]/settlement/route.ts` | Modify | map the two new `SettlementError` codes to 409 Spanish messages; guards/transaction shape unchanged |
| `src/app/api/eventos/[id]/quote/route.ts` | Create | GET/PUT mirroring `contract/route.ts` (D6) |
| `src/types/eventos.ts` | Modify (additive) | `QuoteLineSchema` + `QuoteUpsertSchema` with the D2 `superRefine` rules |
| `src/components/admin/eventos/EventQuotePanel.tsx` | Create | four-kind line editor, Spanish voseo copy (D7) |
| `src/components/admin/eventos/types.ts` | Modify (additive) | `EventQuoteData`, `EventQuoteLineData`, `EventQuoteLineKind` types |
| `src/app/admin/eventos/[id]/page.tsx` | Modify | server-side flag read; renders `EventQuotePanel` ("Presupuesto por evento") when ON, `EventContractPanel` ("Contrato") when OFF |
| `src/app/api/admin/site-config/route.ts` | Modify (additive) | register `event_quote_pricing_enabled` in `CONFIG_KEYS`, `PLATFORM_ONLY_KEYS`, description map |
| `tests/unit/eventos-settlement*.test.ts`, `eventos-gate.test.ts`, `eventos-admin-ui.test.tsx` | Modify/new | see Testing Strategy |
| `openspec/changes/eventos-pricing-services/specs/*` | Create (next phase) | deltas for `event-pricing`, `event-settlement`, `event-management` |

## Testing Strategy

All fictional: mocked Prisma, in-memory fixtures, zero credentials/gateways/money movement.

| Layer | What | Approach |
|-------|------|----------|
| Unit (pure) | `computeQuotePlatformFee` — four-kind sum; derived `ticketsIssued` substitution overriding the stored `0`; exactness cases (`1500.50 × 37 = 55518.50`, `0.1`-style traps, multi-line Decimal sum, zero-fee legal quote); `QUOTE_INVALID` for empty/unknown/negative/`quantity < 1` | extend `eventos-settlement.test.ts` style; assert via `Decimal.toString()`, never `toBeCloseTo` |
| Unit (mocked Prisma) | flag ON → quote path + `QUOTE_MISSING` 409 with nothing written (create not called); flag OFF → contract path byte-for-byte (existing cases stay green unchanged); flag absent row → OFF; single flag read per settlement; foreign event's quote lines never leak (fixture carries a second event's quote, mirroring `foreignNoise()`); D5 `$queryRaw` lock invoked before reads | in-memory `Db` fixture pattern with `where`-honoring mocks |
| Unit (route) | `PUT /quote`: base qty ≠ 1 rejected; per-ticket qty stripped; posted `total` ignored (response/DB carry no client total); `SETTLED` → `QUOTE_LOCKED`; guard 401/403/404 order | NextRequest + mocked guard, contract-route test style |
| Unit (gate) | new reader pins `clubId: null`, absent = OFF, ignores club-scoped row; seed helper idempotent and value-preserving; `ensureEventsGateRow` behavior unchanged after the refactor | extend `eventos-gate.test.ts` |
| Component | `EventQuotePanel` renders exactly four kinds, no connectivity kind option, base quantity disabled at 1, per-ticket shows "Se calcula al liquidar…", save payload has no total field; detail page swaps panels on the flag | Testing Library in `eventos-admin-ui.test.tsx` |
| Regression | `git diff` shows `computePlatformFee` and the contract route byte-identical; `grep` of new models for `Member\|Plan\|Fee\|Payment` returns zero; `grep` for `Float` in the diff returns zero | review checklist + verification script |

## Migration / Rollout

One additive `prisma migrate dev` on a **clean git tree** (same discipline as the archived change: a dirty `schema.prisma` must not pollute the first quote migration). Ship with `event_quote_pricing_enabled` OFF: behavior is byte-identical to today. Rollout order: (1) schema + gate + seed, (2) quote API + panel behind the flag, (3) settlement dual path, (4) operators enter "Presupuesto por evento" for open events, (5) flip the flag in the platform settings UI, (6) verify one settlement end-to-end. **Rollback:** set the flag OFF — settlement reverts to `computePlatformFee(contract, revenue)`, the contract panel reappears, and no data migration is needed because every schema change is additive and `EventContract` was never dropped.

## Open Questions

- [ ] Should a `QUOTE_MISSING` pre-check surface earlier (e.g., a warning badge on the event detail page while the flag is ON and the event is `CLOSED`)? Not required by the proposal; deferred.
- [ ] Display format for `unitAmount` (thousands separator / decimals) — follow whatever `EventContractPanel` does today (`step="0.1"` numeric input) unless the maintainer specifies ARS formatting.
- [ ] Whether extra `EQUIPMENT` rows are needed at launch or one row per kind suffices — schema supports both (D1); the panel ships "Agregar equipo" but this can be cut without schema change.

## Checklist

- [ ] Every decision cites the proposal decision or archived spec requirement it satisfies; no behavior invented beyond them.
- [ ] Four sequence diagrams consistent with the data model's load-bearing constraints and the D5 lock ordering.
- [ ] Zero FKs from `EventQuote*` to `Member`/`Plan`/`Fee`/`Payment`; `EventContract` untouched; `computePlatformFee` byte-identical.
- [ ] Flag OFF reproduces today's settlement exactly (existing tests unmodified and green).
- [ ] All money in `Decimal`; no client-supplied total accepted anywhere; testing fully fictional.
- [ ] User-facing copy Spanish (voseo), quoting "Presupuesto por evento" and "tiqueadoras"; this artifact in English.

## Next step

Proceed to the OpenSpec specs phase (deltas for `event-pricing`, `event-settlement`, `event-management`), then `tasks.md` grouped by the file-change order above.
