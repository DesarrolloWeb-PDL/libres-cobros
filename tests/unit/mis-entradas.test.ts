import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { createHash, createHmac } from 'node:crypto';

/**
 * "Mis entradas" buyer portal — API + security contract:
 * enumeration-safe generic message, code hashed at rest and never echoed,
 * expiry/attempt behaviour, rate limiting engaged, and the signed-session
 * boundary (buyer A never sees buyer B's orders). Fictitious fixtures only.
 */

const {
  mockPrisma,
  mockRateLimit,
  mockSendEmail,
  mockGetPlatformSiteConfigValue,
  mockRequireEventGate,
  mockAfter,
  afterWork,
  MockEventAuthError,
} = vi.hoisted(() => ({
  mockPrisma: {
    eventOrder: { findFirst: vi.fn(), findMany: vi.fn() },
    eventBuyerOtp: { create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() },
  },
  mockRateLimit: vi.fn(),
  mockSendEmail: vi.fn(),
  mockGetPlatformSiteConfigValue: vi.fn(),
  mockRequireEventGate: vi.fn(),
  mockAfter: vi.fn(),
  afterWork: [] as Promise<unknown>[],
  MockEventAuthError: class MockEventAuthError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = 'EventAuthError';
      this.status = status;
    }
  },
}));

// `after()` runs post-response work; the mock records it and schedules it on
// a queue (`afterWork`) so existing assertions can await it deterministically
// — the timing test proves the RESPONSE never awaits that work.
vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>();
  return {
    ...actual,
    after: (fn: () => void | Promise<void>) => {
      mockAfter(fn);
      afterWork.push(Promise.resolve().then(fn));
    },
  };
});

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mockRateLimit }));
vi.mock('@/lib/email', () => ({ sendEmail: mockSendEmail }));
vi.mock('@/lib/site-config', () => ({
  getPlatformSiteConfigValue: mockGetPlatformSiteConfigValue,
}));
vi.mock('@/lib/eventos/guard', () => ({
  EventAuthError: MockEventAuthError,
  requireEventGate: mockRequireEventGate,
}));

import { POST as requestCode } from '@/app/api/eventos/public/my-tickets/request-code/route';
import { POST as verifyCode } from '@/app/api/eventos/public/my-tickets/verify-code/route';
import { GET as listOrders } from '@/app/api/eventos/public/my-tickets/route';
import { POST as logout } from '@/app/api/eventos/public/my-tickets/logout/route';
import { createBuyerCode, generateBuyerCode, hashBuyerCode, normalizeBuyerEmail } from '@/lib/eventos/buyer-otp';
import {
  EVENT_BUYER_SESSION_COOKIE,
  createEventBuyerSession,
  verifyEventBuyerSession,
  getEventBuyerSessionFromRequest,
} from '@/lib/eventos/buyer-session';

const GENERIC_MESSAGE = 'Si ese email tiene entradas, te mandamos el código.';
const VERIFY_FAILURE = {
  error: 'El código es incorrecto o expiró. Pedí uno nuevo.',
  code: 'INVALID_CODE',
};
/** Obviously fake fixture emails/codes. */
const BUYER_EMAIL = 'comprador@ejemplo.test';
const OTHER_EMAIL = 'otro-comprador@ejemplo.test';
const CODE_URL = '/api/eventos/public/my-tickets/request-code';
const VERIFY_URL = '/api/eventos/public/my-tickets/verify-code';
const LIST_URL = '/api/eventos/public/my-tickets';

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Awaits the work scheduled through the mocked `after()` (deterministic). */
async function flushAfterWork(): Promise<void> {
  await Promise.all(afterWork.splice(0));
}

function jsonRequest(url: string, body: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function listRequest(token?: string) {
  return new NextRequest(`http://localhost${LIST_URL}`, {
    headers: token ? { cookie: `${EVENT_BUYER_SESSION_COOKIE}=${token}` } : {},
  });
}

function pendingOtpRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'otp-1',
    email: BUYER_EMAIL,
    codeHash: hashBuyerCode('123456'),
    expiresAt: new Date(Date.now() + 9 * 60_000),
    attempts: 0,
    consumedAt: null,
    createdAt: new Date(),
    ...overrides,
  };
}

function orderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ord-1',
    status: 'PAID',
    event: {
      name: 'Festival de la Costa',
      slug: 'festival-de-la-costa',
      startsAt: new Date('2026-12-31T21:00:00Z'),
    },
    items: [],
    tickets: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.EVENTS_SESSION_SECRET = 'test-secret-do-not-ship';
  mockRateLimit.mockReturnValue({
    success: true,
    limit: 5,
    remaining: 4,
    resetAt: Date.now() + 60_000,
  });
  mockRequireEventGate.mockResolvedValue(undefined);
  mockGetPlatformSiteConfigValue.mockResolvedValue('');
  mockSendEmail.mockResolvedValue({ externalId: 'em_test_1' });
  mockPrisma.eventOrder.findFirst.mockResolvedValue(null);
  mockPrisma.eventOrder.findMany.mockResolvedValue([]);
  mockPrisma.eventBuyerOtp.create.mockResolvedValue({});
  mockPrisma.eventBuyerOtp.update.mockResolvedValue({});
  mockPrisma.eventBuyerOtp.updateMany.mockResolvedValue({ count: 0 });
  mockPrisma.eventBuyerOtp.findFirst.mockResolvedValue(null);
});

describe('POST /api/eventos/public/my-tickets/request-code', () => {
  it('rate limits the public endpoint (5 requests per minute)', async () => {
    mockRateLimit.mockReturnValue({ success: false, limit: 5, remaining: 0, resetAt: Date.now() });

    const res = await requestCode(jsonRequest(CODE_URL, { email: BUYER_EMAIL }));
    const body = await res.json();

    expect(res.status).toBe(429);
    expect(body.code).toBe('RATE_LIMITED');
    expect(mockRateLimit).toHaveBeenCalledWith(expect.anything(), {
      windowMs: 60_000,
      maxRequests: 5,
    });
    expect(mockPrisma.eventOrder.findFirst).not.toHaveBeenCalled();
  });

  it('answers a plain 404 while the events gate is off, touching nothing else', async () => {
    mockRequireEventGate.mockRejectedValue(new MockEventAuthError(404, 'Not found'));

    const res = await requestCode(jsonRequest(CODE_URL, { email: BUYER_EMAIL }));

    expect(res.status).toBe(404);
    expect(mockRateLimit).not.toHaveBeenCalled();
    expect(mockPrisma.eventOrder.findFirst).not.toHaveBeenCalled();
  });

  it('rejects a malformed email with 400', async () => {
    const res = await requestCode(jsonRequest(CODE_URL, { email: 'no-es-un-email' }));

    expect(res.status).toBe(400);
    expect(mockPrisma.eventOrder.findFirst).not.toHaveBeenCalled();
  });

  it('answers the SAME generic message with and without orders (anti-enumeration)', async () => {
    mockPrisma.eventOrder.findFirst.mockResolvedValueOnce({ id: 'ord-1' });
    const knownRes = await requestCode(jsonRequest(CODE_URL, { email: BUYER_EMAIL }));
    const knownBody = await knownRes.json();

    mockPrisma.eventOrder.findFirst.mockResolvedValueOnce(null);
    const unknownRes = await requestCode(jsonRequest(CODE_URL, { email: OTHER_EMAIL }));
    const unknownBody = await unknownRes.json();

    expect(knownRes.status).toBe(200);
    expect(unknownRes.status).toBe(200);
    expect(unknownBody).toEqual(knownBody);
    expect(knownBody.message).toBe(GENERIC_MESSAGE);
    // The unknown email never generates a code; the known one does (the
    // issuance runs in the after() queue — await it deterministically).
    await flushAfterWork();
    expect(mockPrisma.eventBuyerOtp.create).toHaveBeenCalledTimes(1);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it('stores the code HASHED and emails it with the platform resend config', async () => {
    mockPrisma.eventOrder.findFirst.mockResolvedValue({ id: 'ord-1' });
    mockGetPlatformSiteConfigValue.mockImplementation((key: string) =>
      Promise.resolve(key === 'resend_api_key' ? 're_test_key' : 'entradas@libres.test')
    );

    const res = await requestCode(jsonRequest(CODE_URL, { email: ' Comprador@Ejemplo.TEST ' }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.message).toBe(GENERIC_MESSAGE);

    // Issuance + delivery run in the after() queue.
    await flushAfterWork();

    const created = mockPrisma.eventBuyerOtp.create.mock.calls[0][0].data;
    expect(created.email).toBe(BUYER_EMAIL); // normalized

    const [apiKey, from, to, subject, html] = mockSendEmail.mock.calls[0];
    expect(apiKey).toBe('re_test_key');
    expect(from).toBe('entradas@libres.test');
    expect(to).toBe(BUYER_EMAIL);
    expect(subject).toBe('Tu código para ver tus entradas');
    expect(html).toContain('Vence en 10 minutos');

    // The code inside the email is what got hashed at rest — never stored,
    // never echoed in the response.
    const code = html.match(/font-family: monospace;[^>]*>(\d{6})</)?.[1];
    expect(code).toMatch(/^\d{6}$/);
    expect(created.codeHash).toBe(sha256(code!));
    expect(created.codeHash).not.toBe(code);
    expect(created.codeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(body)).not.toContain(code!);
  });

  it('keeps the generic answer when the send fails (no 502 oracle)', async () => {
    mockPrisma.eventOrder.findFirst.mockResolvedValue({ id: 'ord-1' });
    mockGetPlatformSiteConfigValue.mockResolvedValue('cfg');
    mockSendEmail.mockRejectedValue(new Error('resend caído'));

    const res = await requestCode(jsonRequest(CODE_URL, { email: BUYER_EMAIL }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.message).toBe(GENERIC_MESSAGE);
  });

  it('keeps the generic answer when code issuance itself fails', async () => {
    mockPrisma.eventOrder.findFirst.mockResolvedValue({ id: 'ord-1' });
    mockPrisma.eventBuyerOtp.create.mockRejectedValue(new Error('db llena'));

    const res = await requestCode(jsonRequest(CODE_URL, { email: BUYER_EMAIL }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.message).toBe(GENERIC_MESSAGE);
  });
});

describe('POST /api/eventos/public/my-tickets/verify-code', () => {
  it('rate limits verification harder (10 requests per minute)', async () => {
    mockRateLimit.mockReturnValue({ success: false, limit: 10, remaining: 0, resetAt: Date.now() });

    const res = await verifyCode(jsonRequest(VERIFY_URL, { email: BUYER_EMAIL, code: '123456' }));

    expect(res.status).toBe(429);
    expect(mockRateLimit).toHaveBeenCalledWith(expect.anything(), {
      windowMs: 60_000,
      maxRequests: 10,
    });
    expect(mockPrisma.eventBuyerOtp.findFirst).not.toHaveBeenCalled();
  });

  it('answers a plain 404 while the events gate is off', async () => {
    mockRequireEventGate.mockRejectedValue(new MockEventAuthError(404, 'Not found'));

    const res = await verifyCode(jsonRequest(VERIFY_URL, { email: BUYER_EMAIL, code: '123456' }));

    expect(res.status).toBe(404);
    expect(mockPrisma.eventBuyerOtp.findFirst).not.toHaveBeenCalled();
  });

  it('rejects payloads that are not an email plus a 6-digit code', async () => {
    const badEmail = await verifyCode(jsonRequest(VERIFY_URL, { email: 'x', code: '123456' }));
    const shortCode = await verifyCode(jsonRequest(VERIFY_URL, { email: BUYER_EMAIL, code: '1234' }));

    expect(badEmail.status).toBe(400);
    expect(shortCode.status).toBe(400);
    expect(mockPrisma.eventBuyerOtp.findFirst).not.toHaveBeenCalled();
  });

  it('answers ONE indistinguishable 401 for every failure mode', async () => {
    const fresh = pendingOtpRow();
    const cases: Array<{ label: string; row: unknown; code: string }> = [
      { label: 'no pending code', row: null, code: '123456' },
      { label: 'wrong code', row: fresh, code: '654321' },
      { label: 'expired', row: pendingOtpRow({ expiresAt: new Date(Date.now() - 1000) }), code: '123456' },
      { label: 'attempts exhausted', row: pendingOtpRow({ attempts: 5 }), code: '123456' },
      { label: 'already consumed', row: pendingOtpRow({ consumedAt: new Date() }), code: '123456' },
    ];

    const bodies: unknown[] = [];
    for (const testCase of cases) {
      mockPrisma.eventBuyerOtp.findFirst.mockResolvedValue(testCase.row);
      const res = await verifyCode(
        jsonRequest(VERIFY_URL, { email: BUYER_EMAIL, code: testCase.code })
      );
      expect(res.status, testCase.label).toBe(401);
      expect(res.headers.get('set-cookie'), testCase.label).toBeNull();
      bodies.push(await res.json());
    }

    for (const body of bodies) expect(body).toEqual(bodies[0]);
    expect(bodies[0]).toEqual(VERIFY_FAILURE);
    // The failure reason never leaks in `details`.
    expect(JSON.stringify(bodies[0])).not.toMatch(/expired|attempts|pending/i);
  });

  it('accepts the correct code, consumes it and sets the signed httpOnly session', async () => {
    mockPrisma.eventBuyerOtp.findFirst.mockResolvedValue(pendingOtpRow());

    const res = await verifyCode(
      jsonRequest(VERIFY_URL, { email: ' COMPRADOR@Ejemplo.TEST ', code: '123456' })
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: true, message: 'Acceso verificado.' });
    expect(mockPrisma.eventBuyerOtp.update).toHaveBeenCalledWith({
      where: { id: 'otp-1' },
      data: { consumedAt: expect.any(Date) },
    });

    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`${EVENT_BUYER_SESSION_COOKIE}=`);
    expect(setCookie.toLowerCase()).toContain('httponly');
    expect(setCookie.toLowerCase()).toContain('secure');
    expect(setCookie.toLowerCase()).toContain('samesite=lax');

    const token = setCookie.split(';')[0].slice(EVENT_BUYER_SESSION_COOKIE.length + 1);
    const session = verifyEventBuyerSession(token);
    expect(session).not.toBeNull();
    expect(session!.kind).toBe('buyer');
    expect(session!.email).toBe(BUYER_EMAIL); // scoped to the NORMALIZED email
  });

  it('counts a failed attempt against the 5-attempt lock', async () => {
    mockPrisma.eventBuyerOtp.findFirst.mockResolvedValue(pendingOtpRow());

    const res = await verifyCode(jsonRequest(VERIFY_URL, { email: BUYER_EMAIL, code: '654321' }));

    expect(res.status).toBe(401);
    expect(mockPrisma.eventBuyerOtp.update).toHaveBeenCalledWith({
      where: { id: 'otp-1' },
      data: { attempts: { increment: 1 } },
    });
  });
});

describe('GET /api/eventos/public/my-tickets (order list)', () => {
  it('answers a plain 404 while the events gate is off', async () => {
    mockRequireEventGate.mockRejectedValue(new MockEventAuthError(404, 'Not found'));

    const res = await listOrders(listRequest(createEventBuyerSession(BUYER_EMAIL)));

    expect(res.status).toBe(404);
    expect(mockPrisma.eventOrder.findMany).not.toHaveBeenCalled();
  });

  it('requires a session: missing, tampered or expired tokens get 401', async () => {
    const valid = createEventBuyerSession(BUYER_EMAIL);
    const last = valid.endsWith('A') ? 'B' : 'A';
    const tampered = `${valid.slice(0, -1)}${last}`;

    for (const token of [undefined, 'firma.invalida', tampered, createEventBuyerSession(BUYER_EMAIL, -60)]) {
      const res = await listOrders(listRequest(token));
      const body = await res.json();
      expect(res.status).toBe(401);
      expect(body.code).toBe('SESSION_REQUIRED');
    }
    expect(mockPrisma.eventOrder.findMany).not.toHaveBeenCalled();
  });

  it('scopes every query to the session email (buyer A never sees buyer B)', async () => {
    mockPrisma.eventOrder.findMany
      .mockResolvedValueOnce([orderRow({ id: 'ord-ana' })])
      .mockResolvedValueOnce([orderRow({ id: 'ord-bruno' })]);

    const anaBody = await (
      await listOrders(listRequest(createEventBuyerSession('ana@ejemplo.test')))
    ).json();
    const brunoBody = await (
      await listOrders(listRequest(createEventBuyerSession('bruno@ejemplo.test')))
    ).json();

    const calls = mockPrisma.eventOrder.findMany.mock.calls;
    expect(calls[0][0].where).toEqual({
      buyerEmail: { equals: 'ana@ejemplo.test', mode: 'insensitive' },
    });
    expect(calls[1][0].where).toEqual({
      buyerEmail: { equals: 'bruno@ejemplo.test', mode: 'insensitive' },
    });
    // Each response carries only the orders Prisma returned for ITS scope.
    expect(anaBody.data.orders.map((order: { id: string }) => order.id)).toEqual(['ord-ana']);
    expect(brunoBody.data.orders.map((order: { id: string }) => order.id)).toEqual(['ord-bruno']);
  });

  it('serves a display-only payload: statuses, ticket counts, zero money', async () => {
    mockPrisma.eventOrder.findMany.mockResolvedValue([
      orderRow({
        id: 'ord-pagada',
        status: 'PAID',
        tickets: [{ id: 't1' }, { id: 't2' }],
        items: [{ qty: 2, ticketTypeId: 'tt1' }],
      }),
      orderRow({
        id: 'ord-pendiente',
        status: 'PENDING',
        items: [{ qty: 3, ticketTypeId: 'tt1' }, { qty: 1, ticketTypeId: null }],
      }),
      orderRow({
        id: 'ord-cancelada',
        status: 'CANCELLED',
        items: [{ qty: 1, ticketTypeId: 'tt1' }],
      }),
      orderRow({
        id: 'ord-productos',
        status: 'PAID',
        items: [{ qty: 4, ticketTypeId: null }],
      }),
    ]);

    const res = await listOrders(listRequest(createEventBuyerSession(BUYER_EMAIL)));
    const body = await res.json();
    const orders = body.data.orders;

    expect(orders.map((order: { id: string }) => order.id)).toEqual([
      'ord-pagada',
      'ord-pendiente',
      'ord-cancelada',
      'ord-productos',
    ]);
    expect(orders.map((order: { status: string }) => order.status)).toEqual([
      'PAID',
      'PENDING',
      'CANCELLED',
      'PAID',
    ]);
    // Issued tickets win; pending orders count ordered ticket items.
    expect(orders.map((order: { ticketCount: number }) => order.ticketCount)).toEqual([2, 3, 1, 0]);
    expect(orders[0]).toEqual({
      id: 'ord-pagada',
      eventName: 'Festival de la Costa',
      eventSlug: 'festival-de-la-costa',
      startsAt: '2026-12-31T21:00:00.000Z',
      status: 'PAID',
      ticketCount: 2,
    });
    // Display-only: no money field ever leaves the endpoint.
    expect(JSON.stringify(body)).not.toMatch(/total|amount|price/i);
  });
});

describe('buyer session + OTP helpers', () => {
  it('signs and verifies a buyer session round-trip', () => {
    const token = createEventBuyerSession(BUYER_EMAIL);

    expect(verifyEventBuyerSession(token)).toEqual({
      kind: 'buyer',
      email: BUYER_EMAIL,
      exp: expect.any(Number),
    });
    expect(verifyEventBuyerSession(`${token.slice(0, -1)}x`)).toBeNull();
    expect(verifyEventBuyerSession(createEventBuyerSession(BUYER_EMAIL, -1))).toBeNull();
    expect(verifyEventBuyerSession(null)).toBeNull();
  });

  it('never accepts a staff-shaped payload as a buyer session', () => {
    const body = Buffer.from(
      JSON.stringify({
        kind: 'staff',
        staffId: 's1',
        eventId: 'e1',
        role: 'PUERTA',
        exp: Math.floor(Date.now() / 1000) + 600,
      })
    ).toString('base64url');
    const signature = createHmac('sha256', 'test-secret-do-not-ship')
      .update(body)
      .digest('base64url');

    expect(verifyEventBuyerSession(`${body}.${signature}`)).toBeNull();
  });

  it('generates 6-digit codes, hashes them, and expires them in 10 minutes', async () => {
    expect(generateBuyerCode()).toMatch(/^\d{6}$/);
    expect(hashBuyerCode('123456')).toBe(sha256('123456'));
    expect(normalizeBuyerEmail('  Ana@Ejemplo.TEST ')).toBe('ana@ejemplo.test');

    const before = Date.now();
    const { code, ttlMinutes } = await createBuyerCode(BUYER_EMAIL);
    const created = mockPrisma.eventBuyerOtp.create.mock.calls[0][0].data;

    expect(ttlMinutes).toBe(10);
    expect(created.codeHash).toBe(sha256(code));
    expect(created.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 10 * 60_000 - 5_000);
    expect(created.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 10 * 60_000 + 5_000);
    // One active code per email: previous pending rows are invalidated.
    expect(mockPrisma.eventBuyerOtp.updateMany).toHaveBeenCalledWith({
      where: { email: BUYER_EMAIL, consumedAt: null },
      data: { consumedAt: expect.any(Date) },
    });
  });
});

describe('POST /api/eventos/public/my-tickets/logout', () => {
  it('clears the buyer session cookie with Max-Age=0', async () => {
    const res = await logout();
    const setCookie = (res.headers.get('set-cookie') ?? '').toLowerCase();

    expect(res.status).toBe(200);
    expect(setCookie).toContain(`${EVENT_BUYER_SESSION_COOKIE}=;`);
    expect(setCookie).toContain('max-age=0');
    expect(setCookie).toContain('httponly');
  });
});

// Regression tests for the independent security review's blockers: an
// unescaped ILIKE wildcard in the identity comparison, and a latency
// enumeration oracle from the awaited email send.
describe('security regressions (independent verifier blockers)', () => {
  it('escapes LIKE wildcards so an underscore email cannot pattern-match others', async () => {
    mockRequireEventGate.mockResolvedValue(undefined);
    mockRateLimit.mockReturnValue({ success: true, limit: 5, remaining: 4, resetAt: Date.now() });
    mockPrisma.eventOrder.findFirst.mockResolvedValue(null);

    await requestCode(jsonRequest(CODE_URL, { email: 'a_b@x.test' }));

    // `equals ... mode: 'insensitive'` compiles to ILIKE: `_` (legal in
    // emails) must be escaped or `a_b@x.test` matches `axb@x.test`.
    const where = mockPrisma.eventOrder.findFirst.mock.calls[0][0].where as {
      buyerEmail: { equals: string };
    };
    expect(where.buyerEmail.equals).toBe('a\\_b@x.test');
    expect(where.buyerEmail.equals).not.toBe('a_b@x.test');

    const token = createEventBuyerSession('a_b@x.test');
    mockPrisma.eventOrder.findMany.mockResolvedValue([]);
    await listOrders(listRequest(token));
    const listWhere = mockPrisma.eventOrder.findMany.mock.calls[0][0].where as {
      buyerEmail: { equals: string };
    };
    expect(listWhere.buyerEmail.equals).toBe('a\\_b@x.test');
  });

  it('responds without awaiting the email send (no latency oracle)', async () => {
    mockRequireEventGate.mockResolvedValue(undefined);
    mockRateLimit.mockReturnValue({ success: true, limit: 5, remaining: 4, resetAt: Date.now() });
    mockPrisma.eventOrder.findFirst.mockResolvedValue({ id: 'ord-1' });
    mockGetPlatformSiteConfigValue.mockImplementation(async (key: string) =>
      key === 'resend_api_key' ? 'TEST-key' : 'ventas@ejemplo.test'
    );
    // The send NEVER resolves: if the response awaited it, this test would hang.
    mockSendEmail.mockReturnValue(new Promise(() => {}));

    const res = await requestCode(jsonRequest(CODE_URL, { email: BUYER_EMAIL }));

    expect(res.status).toBe(200);
    expect(mockAfter).toHaveBeenCalledTimes(1);
    // The send hangs forever; the RESPONSE resolved anyway. Wait only for the
    // send to be ATTEMPTED, then drop the hanging work from the queue.
    await vi.waitFor(() => {
      expect(mockSendEmail).toHaveBeenCalled();
    });
    afterWork.splice(0);
  });

  it('schedules no follow-up work for an email without orders', async () => {
    mockRequireEventGate.mockResolvedValue(undefined);
    mockRateLimit.mockReturnValue({ success: true, limit: 5, remaining: 4, resetAt: Date.now() });
    mockPrisma.eventOrder.findFirst.mockResolvedValue(null);

    const res = await requestCode(jsonRequest(CODE_URL, { email: OTHER_EMAIL }));

    expect(res.status).toBe(200);
    expect(mockAfter).not.toHaveBeenCalled();
    expect(mockPrisma.eventBuyerOtp.create).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it('treats a malformed session cookie as no session, never a throw', () => {
    const request = {
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'cookie' ? `${EVENT_BUYER_SESSION_COOKIE}=%zz` : null,
      },
    } as unknown as Request;

    expect(() => getEventBuyerSessionFromRequest(request)).not.toThrow();
    expect(getEventBuyerSessionFromRequest(request)).toBeNull();
  });
});
