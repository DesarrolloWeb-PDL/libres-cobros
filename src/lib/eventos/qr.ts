/**
 * QR ticket tokens (task 4.5 / spec TIC-4 / design D6).
 *
 * A token is an HMAC-SHA256 signature over a compact encoded payload of
 * EXACTLY three fields — `ticketId`, `eventId`, `nonce` — plus the signature:
 *
 *     base64url(payload).base64url(signature)      (see QR_TOKEN_FORMAT)
 *
 * WHY THIS SHAPE
 *
 * - No PII: the payload is built from the three fields alone, so a buyer
 *   name, email, document, phone, price or seat can never leak into a QR —
 *   the no-PII guarantee stays checkable by decoding ONE token (design D6).
 * - No claim creep: unlike a JWT there is no open claim namespace; verification
 *   rejects any payload whose key set is not exactly those three fields.
 * - Constant-time comparison via `crypto.timingSafeEqual` (never a hand-rolled
 *   byte loop), so a forged signature cannot be discovered byte by byte.
 * - Fail closed: a missing secret makes verification return `null` (every
 *   ticket is rejected) instead of throwing. Issuing without a secret throws,
 *   because an unsigned QR must never be produced.
 *
 * The nonce ties each issuance to one ticket event and defeats signature
 * reuse analysis across events. Secret rotation invalidates outstanding QRs —
 * an operational caveat, documented in design D6.
 *
 * Redemption (task 4.6) parses the token with the exported format, verifies it
 * here, and stores the ORIGINAL token string in `EventRedemption.token`.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

export interface TicketTokenPayload {
  ticketId: string;
  eventId: string;
  nonce: string;
}

/** Token layout redemption must parse: `base64url(payload).base64url(signature)`. */
export const QR_TOKEN_FORMAT = 'base64url(payload).base64url(signature)';

/** The exact field set a payload may carry — nothing more, nothing less. */
export const TICKET_TOKEN_FIELDS = ['ticketId', 'eventId', 'nonce'] as const;

/**
 * The env secret accessor for every event token (ticket QR and POS order):
 * `EVENTS_QR_SECRET`, falling back to `NEXTAUTH_SECRET`. Exported so
 * `src/lib/eventos/order-token.ts` signs with the SAME secret source instead
 * of inventing a second env var (task 6.4 / design open question 406).
 */
export function qrSecret(): string {
  const secret = process.env.EVENTS_QR_SECRET ?? process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error('EVENTS_QR_SECRET or NEXTAUTH_SECRET is required');
  }
  return secret;
}

function encodePayload(payload: TicketTokenPayload): string {
  return Buffer.from(
    JSON.stringify({
      ticketId: payload.ticketId,
      eventId: payload.eventId,
      nonce: payload.nonce,
    }),
    'utf8'
  ).toString('base64url');
}

function signBody(body: string): string {
  return createHmac('sha256', qrSecret()).update(body).digest('base64url');
}

/**
 * Signs a ticket token. Throws when the secret is missing or a field is not
 * a non-empty string: issuing a malformed or unsigned QR is a bug that must
 * surface at issuance, never at the door.
 *
 * Extra caller properties are dropped on purpose — the encoded payload is
 * rebuilt from the three known fields, so claim creep cannot happen here.
 */
export function signTicketToken(payload: TicketTokenPayload): string {
  for (const field of TICKET_TOKEN_FIELDS) {
    const value = payload[field];
    if (typeof value !== 'string' || value.length === 0) {
      throw new TypeError(`Ticket token field "${field}" must be a non-empty string`);
    }
  }

  const body = encodePayload(payload);
  return `${body}.${signBody(body)}`;
}

/**
 * Verifies a token and returns its payload, or `null` — NEVER throws.
 *
 * `null` covers every failure mode: missing/absent token, malformed structure,
 * bad or missing signature, tampered payload, missing secret, unparseable
 * payload, and a payload whose key set is not exactly `TICKET_TOKEN_FIELDS`.
 * Event state and redemption-window checks belong to the redemption endpoint
 * (tasks 4.6 / 4.7), not here.
 */
export function verifyTicketToken(token: string | null | undefined): TicketTokenPayload | null {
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
      // No secret configured: fail closed, never throw at the door.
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
    if (keys.length !== TICKET_TOKEN_FIELDS.length) return null;

    const { ticketId, eventId, nonce } = record;
    if (typeof ticketId !== 'string' || ticketId.length === 0) return null;
    if (typeof eventId !== 'string' || eventId.length === 0) return null;
    if (typeof nonce !== 'string' || nonce.length === 0) return null;

    return { ticketId, eventId, nonce };
  } catch {
    // Belt and braces: verification answers "invalid", never an exception.
    return null;
  }
}
