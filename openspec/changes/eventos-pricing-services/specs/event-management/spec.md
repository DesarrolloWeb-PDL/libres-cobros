# Delta for Event Management

## MODIFIED Requirements

### Requirement: One-off contract with configurable fee mode

Each event SHALL keep carrying its one-off contract storing the platform fee mode as `FIXED | PERCENTAGE | MIXED`. The schema change SHALL be additive-only: `EventContract` and `EventContractFeeMode` remain in `schema.prisma`, untouched and readable, and the contract API stays live in both flag states. While `event_quote_pricing_enabled` is ON the contract SHALL be deprecated as a pricing artifact — settlement SHALL NOT read it — and while OFF it SHALL drive settlement exactly as before. The platform fee remains defined per contract or per quote with the contractor; this change MUST NOT introduce any global platform pricing policy.
(Previously: the contract was unconditionally the event's pricing artifact driving settlement.)
_(Traces to: proposal decision 9; design D4, D7.)_

#### Scenario: Contract row survives the flag flip

- GIVEN an event with an existing `EventContract`
- WHEN `event_quote_pricing_enabled` is turned ON
- THEN the contract row SHALL remain stored and readable
- AND no destructive migration or drop SHALL occur.

#### Scenario: Contract API works in both flag states

- GIVEN flag ON
- WHEN the operator reads or updates `GET/PUT /api/eventos/[id]/contract`
- THEN the route SHALL behave as today (deprecated while ON, but not removed).

#### Scenario: Fee mode still drives settlement only while OFF

- GIVEN an event with fee mode `MIXED` and the flag OFF
- WHEN the event is still open for sale
- THEN no fee SHALL be computed before settlement.

## ADDED Requirements

### Requirement: Quote endpoint mirrors the contract endpoint

`GET/PUT /api/eventos/[id]/quote` SHALL mirror the contract route's shape: the `requireOwnedEvent` guard with organizer scoping and the `events_enabled` gate (401 `UNAUTHORIZED`, 403 `FORBIDDEN`, plain 404 `NOT_FOUND` that never echoes `error.message` or the gate name), a zod schema (`QuoteUpsertSchema` in `src/types/eventos.ts`) rejecting failures with 400 `VALIDATION_ERROR` and Spanish `validationDetail`, and `apiSuccess`/`apiError` envelopes. GET SHALL return the quote with its lines in deterministic order, or `200 { data: null }` when no quote exists (not an error). PUT SHALL replace all lines in one transaction. The endpoint SHALL be live whether the flag is ON or OFF, so operators can pre-enter quotes before enabling it. No `POST`/`DELETE` resource verbs SHALL exist, and the route SHALL never touch `EventSettlement` rows.
_(Traces to: proposal Scope (quote CRUD); design D4, D6.)_

#### Scenario: Absent quote reads as null

- GIVEN an event with no quote
- WHEN `GET /api/eventos/[id]/quote` is requested by its organizer
- THEN the response SHALL be 200 with `{ data: null }`.

#### Scenario: Foreign event is a plain 404

- GIVEN an authenticated organizer that does not own the event
- WHEN it requests the quote route
- THEN the response SHALL be a plain 404 with no ownership or gate disclosure.

#### Scenario: Quote pre-entry while the flag is OFF

- GIVEN `event_quote_pricing_enabled` OFF
- WHEN the operator saves a quote
- THEN the PUT SHALL succeed, because quotes are entered before the flag is enabled.

#### Scenario: Validation failure carries Spanish detail

- GIVEN a PUT with a `TICKETING_BASE` quantity of 2
- WHEN validation runs
- THEN the response SHALL be 400 `VALIDATION_ERROR` with a Spanish validation detail.

### Requirement: Event quote panel supersedes the contract panel's pricing role

The event detail page SHALL read `event_quote_pricing_enabled` server-side and render `EventQuotePanel` under the section heading **"Presupuesto por evento"** while the flag is ON, and the existing `EventContractPanel` under heading "Contrato" (unchanged) while it is OFF. `EventQuotePanel` SHALL render exactly the four line kinds as rows (kind label, editable description, quantity, editable `unitAmount`), keep `TICKETING_BASE` quantity disabled at 1, show `TICKETING_PER_TICKET` quantity disabled with the hint *"Se calcula al liquidar según los tiques emitidos"*, offer "Agregar equipo" for extra `EQUIPMENT` rows, and save through "Guardar presupuesto" with no total field in the payload. Copy SHALL be Spanish with voseo (e.g. *"Ingresá el precio unitario de cada servicio."*, *"La conectividad está incluida en el alquiler de equipamiento."*, toast *"Presupuesto guardado"*); connectivity SHALL NOT appear as a selectable kind. `EventContractPanel` SHALL be kept (deprecated, not deleted) so the flag-OFF screen stays byte-for-byte identical.
_(Traces to: proposal Scope (admin panel); design D7.)_

#### Scenario: Flag ON renders the quote panel

- GIVEN flag ON and an open event
- WHEN `/admin/eventos/[id]` renders
- THEN the section heading SHALL be "Presupuesto por evento" and `EventQuotePanel` SHALL be shown instead of `EventContractPanel`.

#### Scenario: Flag OFF renders the contract panel unchanged

- GIVEN flag OFF
- WHEN `/admin/eventos/[id]` renders
- THEN the heading SHALL be "Contrato" and the existing contract panel SHALL render exactly as today.

#### Scenario: Panel cannot post a total or a connectivity kind

- GIVEN `EventQuotePanel` when the flag is ON
- WHEN its save payload is inspected
- THEN it SHALL contain no total field
- AND the kind options SHALL be exactly the four kinds, with no connectivity option.

### Requirement: Platform pricing flag manageable from the platform settings UI

`event_quote_pricing_enabled` SHALL be a platform-level `SiteConfig` key stored with `clubId = null`, seeded OFF by default with an existing value never overwritten, and read fail-closed: absent row, `''`, or any non-`'true'` value SHALL mean OFF. It SHALL be registered in `CONFIG_KEYS`, `PLATFORM_ONLY_KEYS`, and the description map of `src/app/api/admin/site-config/route.ts` (description *"Habilita el presupuesto por evento como fuente de la comisión de plataforma"*) so a SUPER_ADMIN can toggle the rollback switch from the settings UI without SQL. Toggling the flag SHALL NOT create, alter, or delete any event, quote, contract, or settlement row, and `events_enabled` SHALL remain out of that UI.
_(Traces to: proposal Rollback Plan; design D4.)_

#### Scenario: Toggle flips only the next settlement's fee source

- GIVEN a settled event whose fee came from quote lines
- WHEN a SUPER_ADMIN turns the flag OFF in the settings UI
- THEN existing `EventSettlement` rows SHALL be unchanged
- AND the next event settled SHALL use the contract path.

#### Scenario: Toggle mutates no data

- GIVEN any event with a quote and a contract
- WHEN the flag is toggled ON then OFF
- THEN no event, quote, contract, or settlement row SHALL be created, modified, or deleted by the toggle itself.

#### Scenario: Re-seed preserves the operator's choice

- GIVEN an operator who turned the flag ON
- WHEN the seed runs again
- THEN the stored value SHALL remain ON.
