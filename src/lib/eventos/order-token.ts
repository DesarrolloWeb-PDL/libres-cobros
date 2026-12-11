/**
 * Signed POS order tokens (task 6.4 / design open question 406, resolved).
 *
 * The DELIVERY handover flow identifies an `EventOrder` by an HMAC-signed
 * token — HMAC-SHA256 over a compact encoded payload of EXACTLY three fields
 * — reusing the `qr.ts` infrastructure (`base64url(payload).base64url(signature)`
 * and the same `qrSecret()` env source). NO `redemptionToken` column is added:
 * the token identifies the order, `EventRedemption` stays the single record.
 *
 * WHY THE `kind` DISCRIMINATOR
 *
 * Ticket QRs and order tokens share one secret and one token layout, so shape
 * alone could let a ticket token reach the deliveries endpoint (and vice
 * versa). The payload therefore carries `kind: 'event_order'` explicitly, and
 * BOTH verifiers reject on it:
 *
 *   - `verifyOrderToken` requires `kind === 'event_order'` plus exactly
 *     `ORDER_TOKEN_FIELDS` — a ticket payload `{ticketId, eventId, nonce}`
 *     fails the discriminator and the key set;
 *   - `verifyTicketToken` requires exactly `TICKET_TOKEN_FIELDS`, so an order
 *     payload fails on its missing `ticketId`/`nonce`.
 *
 * Same guarantees as the ticket token (design D6): no PII in the payload
 * (order id + event id only), extra fields are dropped at signing and refused
 * at verification, constant-time signature comparison, and fail-closed
 * verification (`null` when the secret is missing) while issuing without a
 * secret throws.
 *
 * The route that consumes this token (`/api/event-staff/deliveries`) re-checks
 * `payload.eventId` against its own event scope: a genuine token minted for
 * ANOTHER event is equally invalid here and answers plain 404, no disclosure.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { qrSecret } from '@/lib/eventos/qr';

/** Discriminator value carried in every order-token payload. */
export const ORDER_TOKEN_KIND = 'event_order';

/** The exact field set an order payload may carry — nothing more, nothing less. */
export const ORDER_TOKEN_FIELDS = ['kind', 'orderId', 'eventId'] as const;

export interface OrderTokenPayload {
  kind: typeof ORDER_TOKEN_KIND;
  orderId: string;
  eventId: string;
}

function encodePayload(payload: OrderTokenPayload): string {
  return Buffer.from(
    JSON.stringify({
      kind: payload.kind,
      orderId: payload.orderId,
      eventId: payload.eventId,
    }),
    'utf8'
  ).toString('base64url');
}

function signBody(body: string): string {
  return createHmac('sha256', qrSecret()).update(body).digest('base64url');
}

/**
 * Signs a POS order token. Throws when the secret is missing or an id is not
 * a non-empty string: issuing an unsigned token is a bug that must surface at
 * issuance, never at the handover counter.
 */
export function signOrderToken(orderId: string, eventId: string): string {
  for (const [field, value] of [
    ['orderId', orderId],
    ['eventId', eventId],
  ] as const) {
    if (typeof value !== 'string' || value.length === 0) {
      throw new TypeError(`Order token field "${field}" must be a non-empty string`);
    }
  }

  const body = encodePayload({ kind: ORDER_TOKEN_KIND, orderId, eventId });
  return `${body}.${signBody(body)}`;
}

/**
 * Verifies an order token and returns its payload, or `null` — NEVER throws.
 *
 * `null` covers every failure mode: missing/malformed token, bad or missing
 * signature, tampered payload, missing secret, unparseable payload, a payload
 * whose key set is not exactly `ORDER_TOKEN_FIELDS`, a wrong or absent `kind`
 * discriminator, and any TICKET token (`qr.ts`) — cross-shape rejection is
 * proven in both directions by `tests/unit/eventos-order-token.test.ts`.
 */
export function verifyOrderToken(token: string | null | undefined): OrderTokenPayload | null {
  try {
    if (typeof token !== 'string' || token.length === 0) return null;

    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, provided] = parts;
    if (!body || !provided) return null;

    let expected: string;
    try {
      expected = signBody(body);
    } catch {
      // No secret configured: fail closed, never throw at the counter.
      return null;
    }

    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

    const record = parsed as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length !== ORDER_TOKEN_FIELDS.length) return null;
    if (record.kind !== ORDER_TOKEN_KIND) return null;

    const { orderId, eventId } = record;
    if (typeof orderId !== 'string' || orderId.length === 0) return null;
    if (typeof eventId !== 'string' || eventId.length === 0) return null;

    return { kind: ORDER_TOKEN_KIND, orderId, eventId };
  } catch {
    // Belt and braces: verification answers "invalid", never an exception.
    return null;
  }
}
