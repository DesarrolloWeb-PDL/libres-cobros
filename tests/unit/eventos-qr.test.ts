import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  QR_TOKEN_FORMAT,
  TICKET_TOKEN_FIELDS,
  signTicketToken,
  verifyTicketToken,
} from '@/lib/eventos/qr';

const SECRET = 'qr-secret-unit-test';
const PAYLOAD = { ticketId: 'tick-1', eventId: 'evt-1', nonce: 'nonce-abc123' } as const;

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

describe('4.5 token format', () => {
  it('issues base64url(payload).base64url(signature)', () => {
    const token = signTicketToken(PAYLOAD);

    expect(QR_TOKEN_FORMAT).toBe('base64url(payload).base64url(signature)');
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(token.split('.')).toHaveLength(2);
  });

  it('encodes exactly the fields ticketId, eventId, nonce', () => {
    const decoded = decodeBody(signTicketToken(PAYLOAD));

    expect(Object.keys(decoded).sort()).toEqual(['eventId', 'nonce', 'ticketId']);
    expect(decoded).toEqual(PAYLOAD);
    expect(TICKET_TOKEN_FIELDS).toEqual(['ticketId', 'eventId', 'nonce']);
  });

  it('carries no buyer-ish key or value anywhere in the token string', () => {
    const token = signTicketToken(PAYLOAD);
    const lower = token.toLowerCase();

    for (const needle of ['name', 'email', 'phone', 'document', 'dni', 'buyer', 'price', 'seat']) {
      expect(lower, `token must not contain "${needle}"`).not.toContain(needle);
    }
    for (const key of Object.keys(decodeBody(token))) {
      expect(key).not.toMatch(/name|email|phone|document|dni|buyer|price|seat/i);
    }
  });

  it('drops extra caller properties so claims cannot creep in', () => {
    const greedy = signTicketToken({
      ...PAYLOAD,
      buyerName: 'Ana',
      buyerEmail: 'ana@example.com',
    } as unknown as typeof PAYLOAD);

    expect(greedy).not.toContain('ana@example.com');
    expect(Object.keys(decodeBody(greedy)).sort()).toEqual(['eventId', 'nonce', 'ticketId']);
  });

  it('refuses to sign an incomplete payload', () => {
    expect(() =>
      signTicketToken({ ...PAYLOAD, nonce: '' } as unknown as typeof PAYLOAD)
    ).toThrow(TypeError);
    expect(() => signTicketToken({ ticketId: 'tick-1' } as unknown as typeof PAYLOAD)).toThrow(
      TypeError
    );
  });
});

describe('4.5 verification', () => {
  it('round-trips an issued token', () => {
    expect(verifyTicketToken(signTicketToken(PAYLOAD))).toEqual(PAYLOAD);
  });

  it('rejects an altered payload', () => {
    const token = signTicketToken(PAYLOAD);
    const [body, signature] = token.split('.');
    const tampered = Buffer.from(
      JSON.stringify({ ...PAYLOAD, ticketId: 'tick-2' }),
      'utf8'
    ).toString('base64url');

    expect(verifyTicketToken(`${tampered}.${signature}`)).toBeNull();
    expect(tampered).not.toBe(body);
  });

  it('rejects a bad signature', () => {
    const token = signTicketToken(PAYLOAD);
    const [body, signature] = token.split('.');

    expect(hmac(body, 'a-different-secret')).not.toBe(signature);
    expect(verifyTicketToken(`${body}.${hmac(body, 'a-different-secret')}`)).toBeNull();

    // Same length as a real signature but wrong bytes: exercises the
    // constant-time comparison itself, not only the length check.
    const wrongBytes = signature.replace(/.$/, signature.endsWith('A') ? 'B' : 'A');
    expect(wrongBytes).toHaveLength(signature.length);
    expect(verifyTicketToken(`${body}.${wrongBytes}`)).toBeNull();

    // Truncated / overlong signature: rejected before comparison.
    expect(verifyTicketToken(`${body}.abc`)).toBeNull();
    expect(verifyTicketToken(`${body}.${signature}xyz`)).toBeNull();
  });

  it('returns null for malformed tokens instead of throwing', () => {
    for (const malformed of ['', 'abc', 'a.b.c', '.sig', 'body.', 'a..b', ' ', '.', '..']) {
      expect(verifyTicketToken(malformed), `malformed: "${malformed}"`).toBeNull();
    }
    expect(verifyTicketToken(null)).toBeNull();
    expect(verifyTicketToken(undefined)).toBeNull();
    expect(verifyTicketToken(42 as unknown as string)).toBeNull();
  });

  it('rejects a payload with a missing field', () => {
    const body = Buffer.from(
      JSON.stringify({ ticketId: 'tick-1', eventId: 'evt-1' }),
      'utf8'
    ).toString('base64url');

    expect(verifyTicketToken(`${body}.${hmac(body, SECRET)}`)).toBeNull();
  });

  it('rejects a payload with an extra field', () => {
    const body = Buffer.from(
      JSON.stringify({ ...PAYLOAD, buyerName: 'Ana' }),
      'utf8'
    ).toString('base64url');

    expect(verifyTicketToken(`${body}.${hmac(body, SECRET)}`)).toBeNull();
  });

  it('rejects a token signed with a rotated secret', () => {
    process.env.EVENTS_QR_SECRET = 'rotated-secret';
    const foreign = signTicketToken(PAYLOAD);
    process.env.EVENTS_QR_SECRET = SECRET;

    expect(verifyTicketToken(foreign)).toBeNull();
  });

  it('falls back to NEXTAUTH_SECRET when EVENTS_QR_SECRET is absent', () => {
    delete process.env.EVENTS_QR_SECRET;
    process.env.NEXTAUTH_SECRET = 'fallback-secret';

    const token = signTicketToken(PAYLOAD);
    expect(verifyTicketToken(token)).toEqual(PAYLOAD);
  });

  it('fails closed when no secret is configured', () => {
    const token = signTicketToken(PAYLOAD); // signed while the secret existed
    delete process.env.EVENTS_QR_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    expect(verifyTicketToken(token)).toBeNull(); // never throws, never accepts
    expect(() => signTicketToken(PAYLOAD)).toThrow(); // and never issues unsigned
  });
});
