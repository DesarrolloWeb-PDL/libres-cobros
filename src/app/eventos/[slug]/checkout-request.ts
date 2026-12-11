import type { z } from 'zod';
import type { CheckoutCreateSchema } from '@/types/eventos';

/**
 * Buy-flow logic for the public event page (task 4.10 / spec TIC-3).
 *
 * Client-safe and PURE: no Prisma, no gate, no server imports — the
 * `buy-flow.tsx` client component bundles this module, and the unit tests
 * exercise it directly (the `public-page.ts` loader pattern).
 *
 * THE CONTRACT this module mirrors is
 * `src/app/api/eventos/public/checkout/route.ts` (its `CheckoutCreateSchema`):
 *
 *   { event, items: [{ ticketTypeId, qty }], buyer?: { name, email, phone? },
 *     gateway?, idempotencyKey? }
 *
 * Money NEVER travels through this UI: the body carries integer quantities
 * only and the server reads prices from the column in Decimal (design D7).
 * The client-side bounds are UX only — the server stays the authority and
 * its 409/406 answers are surfaced verbatim in Spanish instead of crashing.
 *
 * Online-only (spec *Online-only ticketing*): a failed request fails the
 * purchase. There is no offline queue, no local hold and no deferred
 * submission anywhere in this module.
 */

/** The exact wire input type of the checkout API schema (zod v4 `z.input`). */
export type CheckoutRequestBody = z.input<typeof CheckoutCreateSchema>;

export interface CheckoutTicketType {
  id: string;
  name: string;
  /** Loader-computed bound; `null` means unbounded. UX only — server rules. */
  maxQuantity: number | null;
}

export interface CheckoutRequestInput {
  eventSlug: string;
  ticketTypes: readonly CheckoutTicketType[];
  quantities: Readonly<Record<string, number>>;
  buyer: { name: string; email: string };
  /** Optional client-generated key: retries of the SAME payload revive the SAME order. */
  idempotencyKey?: string;
}

/**
 * Builds the checkout request body from the current form state.
 *
 * Bounds are applied defensively (belt and suspenders with the quantity
 * input's `min`/`max`): a stale or hostile value above `maxQuantity` is
 * CLAMPED down and never sent, unselected/zero/negative/sold-out lines are
 * dropped, and `null` means nothing selectable remains — the caller must
 * NOT post an empty order (the schema requires at least one item).
 */
export function buildCheckoutRequest(input: CheckoutRequestInput): CheckoutRequestBody | null {
  const items: Array<{ ticketTypeId: string; qty: number }> = [];

  for (const type of input.ticketTypes) {
    const requested = input.quantities[type.id] ?? 0;
    if (!Number.isFinite(requested) || requested < 1) continue;
    const bounded = type.maxQuantity === null ? requested : Math.min(requested, type.maxQuantity);
    if (bounded < 1) continue; // sold out: nothing selectable.
    items.push({ ticketTypeId: type.id, qty: Math.floor(bounded) });
  }

  if (items.length === 0) return null;

  const body: CheckoutRequestBody = {
    event: input.eventSlug,
    items,
    buyer: { name: input.buyer.name.trim(), email: input.buyer.email.trim() },
  };
  if (input.idempotencyKey !== undefined) body.idempotencyKey = input.idempotencyKey;
  return body;
}

/**
 * Spanish, buyer-facing copy for the checkout API's error codes.
 *
 * The values mirror the route's own Spanish `error`/`details` strings; only
 * two are replaced with neutral buyer copy:
 *
 * - `NOT_FOUND`: the route answers the English "Not found" for gate-off,
 *   unknown events and unknown slugs.
 * - `IDEMPOTENCY_KEY_CONFLICT`: the route's copy is operator-facing.
 */
const CHECKOUT_ERROR_COPY: Record<string, string> = {
  VALIDATION_ERROR: 'Datos inválidos. Revisa los campos e inténtalo de nuevo.',
  EVENT_NOT_ON_SALE: 'El evento no está en venta.',
  EVENT_SALE_CLOSED: 'La venta de entradas no está abierta.',
  TICKET_TYPE_NOT_FOUND: 'Tipo de entrada inválido.',
  PER_ORDER_LIMIT: 'Límite por compra excedido.',
  GATEWAY_NOT_CONFIGURED:
    'El organizador no tiene credenciales de este medio de pago configuradas.',
  IDEMPOTENCY_KEY_CONFLICT: 'No se pudo iniciar la compra. Intenta nuevamente.',
  ORDER_ALREADY_PAID: 'La orden ya está paga.',
  TICKETS_UNAVAILABLE: 'Entradas no disponibles.',
  GATEWAY_ERROR: 'No se pudo iniciar el pago.',
  NOT_FOUND: 'El evento ya no está disponible.',
};

const NETWORK_ERROR_COPY =
  'No se pudo conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.';
const NO_SELECTION_COPY = 'Selecciona al menos una entrada.';
const NO_GATEWAY_URL_COPY = 'No se pudo iniciar el pago. Intenta nuevamente.';

/**
 * Maps any checkout API answer (or a malformed body) to Spanish copy —
 * a stale UI surfaces the server's 409/406 condition instead of crashing.
 *
 * Fallback order for codes outside the map: 5xx prefers `details` (the
 * route's Spanish fallback — its `error` can be raw English driver text),
 * then the API's own `error`, then `details`, then a status-based generic.
 */
export function resolveCheckoutErrorMessage(status: number, body: unknown): string {
  const record =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null;
  const code = typeof record?.code === 'string' ? record.code : undefined;
  const error = typeof record?.error === 'string' ? record.error.trim() : '';
  const details = typeof record?.details === 'string' ? record.details.trim() : '';

  if (code !== undefined && Object.hasOwn(CHECKOUT_ERROR_COPY, code)) {
    return CHECKOUT_ERROR_COPY[code];
  }
  if (status >= 500) {
    return details || 'Error al procesar la compra. Intenta nuevamente.';
  }
  if (error) return error;
  if (details) return details;
  if (status === 400) return 'Datos inválidos. Revisa los campos e inténtalo de nuevo.';
  if (status === 404) return 'El evento ya no está disponible.';
  if (status === 409) return 'No se pudo completar la compra. Intenta nuevamente.';
  return 'No se pudo procesar la compra. Intenta nuevamente.';
}

export type CheckoutOutcome =
  | { kind: 'redirect'; url: string }
  | { kind: 'error'; message: string };

/**
 * Builds the body, POSTs it to the public checkout API and resolves to a
 * gateway redirect URL or Spanish error copy. The caller redirects the
 * browser on success; on failure every form value stays untouched.
 */
export async function submitCheckout(
  input: CheckoutRequestInput,
  fetchImpl: typeof fetch = fetch
): Promise<CheckoutOutcome> {
  const body = buildCheckoutRequest(input);
  if (!body) return { kind: 'error', message: NO_SELECTION_COPY };

  let response: Response;
  try {
    response = await fetchImpl('/api/eventos/public/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    // Online-only: a failed request fails the purchase. No queue, no hold.
    return { kind: 'error', message: NETWORK_ERROR_COPY };
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    return { kind: 'error', message: resolveCheckoutErrorMessage(response.status, payload) };
  }

  const checkoutUrl = (payload as { data?: { checkoutUrl?: unknown } } | null)?.data?.checkoutUrl;
  if (typeof checkoutUrl !== 'string' || checkoutUrl.length === 0) {
    return { kind: 'error', message: NO_GATEWAY_URL_COPY };
  }
  return { kind: 'redirect', url: checkoutUrl };
}

export type SubmitRunResult = CheckoutOutcome | { kind: 'skipped' };

export interface CheckoutSubmitter {
  /** Whether a checkout attempt currently owns the flight. */
  readonly inFlight: boolean;
  /**
   * Runs `task` unless another attempt is already in flight — the
   * double-submit guard behind the disabled "Procesando…" button (state
   * updates are async, so two rapid clicks can both observe `busy === false`).
   */
  run(task: () => Promise<CheckoutOutcome>): Promise<SubmitRunResult>;
}

export function createCheckoutSubmitter(): CheckoutSubmitter {
  let inFlight = false;
  return {
    get inFlight(): boolean {
      return inFlight;
    },
    async run(task): Promise<SubmitRunResult> {
      if (inFlight) return { kind: 'skipped' };
      inFlight = true;
      try {
        return await task();
      } finally {
        inFlight = false;
      }
    },
  };
}

export interface IdempotencyKeyStore {
  /** Stable key for one payload signature; a changed payload rotates the key. */
  keyFor(payloadSignature: string): string;
}

/**
 * Keeps the client-generated `idempotencyKey` stable across retries of the
 * SAME checkout payload (the route revives the same `EventOrder` instead of
 * holding the cap twice) while rotating it whenever the payload changes
 * (the route rejects a reused key with a different payload).
 */
export function createIdempotencyKeyStore(
  generate: () => string = () => crypto.randomUUID()
): IdempotencyKeyStore {
  let last: { signature: string; key: string } | null = null;
  return {
    keyFor(payloadSignature: string): string {
      if (last === null || last.signature !== payloadSignature) {
        last = { signature: payloadSignature, key: generate() };
      }
      return last.key;
    },
  };
}

const arsFormatter = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });

/**
 * Display-only formatting of the exact `toFixed(2)` price string the server
 * serialized. Parsing it to a number never affects what is sent: the
 * checkout request body carries quantities only (design D7).
 */
export function formatPriceForDisplay(priceLabel: string): string {
  return arsFormatter.format(Number(priceLabel));
}
