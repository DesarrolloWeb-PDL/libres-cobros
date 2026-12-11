import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { signTicketToken, verifyTicketToken } from '@/lib/eventos/qr';
import {
  ORDER_TOKEN_FIELDS,
  ORDER_TOKEN_KIND,
  signOrderToken,
  verifyOrderToken,
} from '@/lib/eventos/order-token';

/**
 * Task 6.4 part A — signed POS order tokens (design open question 406:
 * HMAC over the order id reusing the `qr.ts` infrastructure, payload
 * DISCRIMINATED from ticket tokens, no `redemptionToken` column).
 *
 * The payload is `{kind, orderId, eventId}`: the explicit `kind` discriminator
 * makes a ticket token fail order verification and vice versa even though
 * both share the same secret and the same `base64url.body.signature` layout.
 */

const SECRET = 'order-secret-unit-test';
const ORDER_ID = 'ord-1';
const EVENT_ID = 'evt-1';

const SAVED_ENV = {
  EVENTS_QR_SECRET: process.env.EVENTS_QR_SECRET,
  NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
};

function decodeBody(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));
}

function hmac(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url');
}

/** Signs an arbitrary payload body with the shared secret, bypassing `signOrderToken`. */
function forge(payload: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${hmac(body, SECRET)}`;
}

beforeEach(() => {
  process.env.EVENTS_QR_SECRET = SECRET;
  delete process.env.NEXTAUTH_SECRET;
});

afterEach(() => {
  for (const [key, value] of Object.entries(SAVED_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('6.4 order token format', () => {
  it('round-trips an issued token to orderId + eventId', () => {
    const payload = verifyOrderToken(signOrderToken(ORDER_ID, EVENT_ID));

    expect(payload).toEqual({
      kind: ORDER_TOKEN_KIND,
      orderId: ORDER_ID,
      eventId: EVENT_ID,
    });
  });

  it('encodes exactly the discriminated fields kind, orderId, eventId', () => {
    const decoded = decodeBody(signOrderToken(ORDER_ID, EVENT_ID));

    expect(Object.keys(decoded).sort()).toEqual(['eventId', 'kind', 'orderId']);
    expect(decoded).toEqual({ kind: 'event_order', orderId: ORDER_ID, eventId: EVENT_ID });
    expect(ORDER_TOKEN_FIELDS).toEqual(['kind', 'orderId', 'eventId']);
    expect(ORDER_TOKEN_KIND).toBe('event_order');
  });

  it('issues base64url(payload).base64url(signature) like the ticket token', () => {
    const token = signOrderToken(ORDER_ID, EVENT_ID);

    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(token.split('.')).toHaveLength(2);
  });

  it('carries no buyer-ish key or value anywhere in the token string', () => {
    const token = signOrderToken(ORDER_ID, EVENT_ID);
    const lower = token.toLowerCase();

    for (const needle of ['name', 'email', 'phone', 'document', 'dni', 'buyer', 'price', 'seat']) {
      expect(lower, `token must not contain "${needle}"`).not.toContain(needle);
    }
  });

  it('refuses to sign an empty orderId or eventId', () => {
    expect(() => signOrderToken('', EVENT_ID)).toThrow(TypeError);
    expect(() => signOrderToken(ORDER_ID, '')).toThrow(TypeError);
  });
});

describe('6.4 order token verification', () => {
  it('rejects a tampered payload even when the signature is untouched', () => {
    const token = signOrderToken(ORDER_ID, EVENT_ID);
    const [body, signature] = token.split('.');
    const tampered = Buffer.from(
      JSON.stringify({ kind: 'event_order', orderId: 'ord-2', eventId: EVENT_ID }),
      'utf8'
    ).toString('base64url');

    expect(verifyOrderToken(`${tampered}.${signature}`)).toBeNull();
    expect(tampered).not.toBe(body);
  });

  it('rejects an eventId swapped in the payload (wrong event fails)', () => {
    const token = signOrderToken(ORDER_ID, EVENT_ID);
    const [, signature] = token.split('.');
    const swapped = Buffer.from(
      JSON.stringify({ kind: 'event_order', orderId: ORDER_ID, eventId: 'evt-other' }),
      'utf8'
    ).toString('base64url');

    expect(verifyOrderToken(`${swapped}.${signature}`)).toBeNull();
  });

  it('rejects a correct signature produced with a different secret', () => {
    const token = signOrderToken(ORDER_ID, EVENT_ID);
    const [body] = token.split('.');

    expect(hmac(body, 'another-secret')).not.toBe(token.split('.')[1]);
    expect(verifyOrderToken(`${body}.${hmac(body, 'another-secret')}`)).toBeNull();
  });

  it('rejects a well-signed payload with the WRONG discriminator', () => {
    const forged = forge({ kind: 'ticket', orderId: ORDER_ID, eventId: EVENT_ID });

    expect(verifyOrderToken(forged)).toBeNull();
  });

  it('rejects a well-signed payload with an extra field', () => {
    const forged = forge({
      kind: 'event_order',
      orderId: ORDER_ID,
      eventId: EVENT_ID,
      buyerName: 'Ana',
    });

    expect(verifyOrderToken(forged)).toBeNull();
  });

  it('returns null for malformed tokens instead of throwing', () => {
    for (const malformed of ['', 'abc', 'a.b.c', '.sig', 'body.', ' ', '.', '..']) {
      expect(verifyOrderToken(malformed), `malformed: "${malformed}"`).toBeNull();
    }
    expect(verifyOrderToken(null)).toBeNull();
    expect(verifyOrderToken(undefined)).toBeNull();
    expect(verifyOrderToken(42 as unknown as string)).toBeNull();
  });

  it('fails closed without a secret: verify rejects, sign throws', () => {
    const token = signOrderToken(ORDER_ID, EVENT_ID);
    delete process.env.EVENTS_QR_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    expect(verifyOrderToken(token)).toBeNull();
    expect(() => signOrderToken(ORDER_ID, EVENT_ID)).toThrow();
  });
});

describe('6.4 ticket tokens and order tokens never cross-verify', () => {
  it('a TICKET token does NOT verify as an order token', () => {
    const ticket = signTicketToken({ ticketId: 'tick-1', eventId: EVENT_ID, nonce: 'n-1' });

    expect(verifyOrderToken(ticket)).toBeNull();
  });

  it('an ORDER token does NOT verify as a ticket token', () => {
    const order = signOrderToken(ORDER_ID, EVENT_ID);

    expect(verifyTicketToken(order)).toBeNull();
  });

  it('both directions hold for a forged cross-shaped payload with a valid signature', () => {
    // Same secret, valid signature, ticket-shaped keys: the discriminator and
    // the exact-key-set checks reject it on both sides.
    const ticketShaped = forge({ ticketId: 'tick-1', eventId: EVENT_ID, nonce: 'n-1' });
    expect(verifyOrderToken(ticketShaped)).toBeNull();

    const orderShaped = forge({ kind: 'event_order', orderId: ORDER_ID, eventId: EVENT_ID });
    expect(verifyTicketToken(orderShaped)).toBeNull();
  });
});
