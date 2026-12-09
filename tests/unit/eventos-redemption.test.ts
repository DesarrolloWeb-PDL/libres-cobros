import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Tasks 4.6 + 4.7 — door redemption route.
 *
 * Unit layer (mocked Prisma): validation and mapping only — the claim that
 * a REAL unique constraint rejects a duplicate is proven against real
 * Postgres in `tests/integration/eventos-redemption.test.ts`, because a mock
 * cannot prove a constraint (design D3).
 */
const { mockPrisma, mockCookies } = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: { findFirst: vi.fn() },
    eventStaff: { findUnique: vi.fn() },
    event: { findUnique: vi.fn() },
    eventTicket: { findUnique: vi.fn() },
    eventRedemption: { create: vi.fn() },
    $transaction: vi.fn(),
  },
  mockCookies: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));

import { POST as redeem } from '@/app/api/event-staff/redemptions/route';
import { createEventStaffSession, EVENT_STAFF_SESSION_COOKIE } from '@/lib/eventos/guard';
import { signTicketToken } from '@/lib/eventos/qr';

// Must be set at module scope: the session/token HMAC reads it when called
// inside tests, before any beforeEach would run if placement drifted.
process.env.NEXTAUTH_SECRET = 'unit-test-secret';

const EVENT_ID = 'e1';
const TICKET_ID = 'ticket-1';
const STAFF_ID = 'staff-1';

function validToken(): string {
  return signTicketToken({ ticketId: TICKET_ID, eventId: EVENT_ID, nonce: 'nonce-1' });
}

function request(opts: { body?: unknown; role?: 'PUERTA' | 'CAJA' } = {}): NextRequest {
  const session = createEventStaffSession({
    kind: 'staff',
    staffId: STAFF_ID,
    eventId: EVENT_ID,
    role: opts.role ?? 'PUERTA',
  });
  return {
    cookies: {
      get: (name: string) =>
        name === EVENT_STAFF_SESSION_COOKIE ? { value: session } : undefined,
    },
    json: async () => opts.body ?? { eventId: EVENT_ID, token: validToken() },
  } as unknown as NextRequest;
}

function gateOn(): void {
  mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });
}

function gateOff(): void {
  mockPrisma.siteConfig.findFirst.mockResolvedValue(null);
}

function staffRow(overrides: Record<string, unknown> = {}): void {
  // `pinExpiresAt` and `event.endsAt` are part of the guard's select: with no
  // explicit `validTo` they are the fallback bound, so both stay in the future
  // here to keep the session valid unless a test overrides them.
  mockPrisma.eventStaff.findUnique.mockResolvedValue({
    id: STAFF_ID,
    eventId: EVENT_ID,
    role: 'PUERTA',
    active: true,
    validFrom: null,
    validTo: null,
    pinExpiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000),
    event: { endsAt: new Date(Date.now() + 6 * 60 * 60 * 1000) },
    ...overrides,
  });
}

function openEvent(overrides: Record<string, unknown> = {}): void {
  mockPrisma.event.findUnique.mockResolvedValue({
    status: 'ON_SALE',
    redeemOpensAt: null,
    redeemClosesAt: null,
    ...overrides,
  });
}

function ticketExists(id = TICKET_ID): void {
  mockPrisma.eventTicket.findUnique.mockResolvedValue(id ? { id } : null);
}

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    if (typeof model === 'function') {
      // `$transaction` is a top-level mock, not a nested model delegate.
      (model as ReturnType<typeof vi.fn>).mockReset();
      continue;
    }
    for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  mockCookies.mockReset();
  mockCookies.mockResolvedValue({ get: () => undefined });

  gateOn();
  staffRow();
  openEvent();
  ticketExists();
  mockPrisma.eventRedemption.create.mockResolvedValue({
    id: 'red-1',
    createdAt: new Date('2026-06-01T20:00:00.000Z'),
  });
  // The route wraps the insert in `prisma.$transaction`; the mock runs the
  // callback against the same mock client so create() participates.
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma)
  );
  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
});

describe('4.6 door redemption — the insert is the arbiter', () => {
  it('records an ENTRY redemption scoped to the staff event', async () => {
    const token = validToken();
    const response = await redeem(request({ body: { eventId: EVENT_ID, token } }));

    expect(response.status).toBe(200);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.eventRedemption.create).toHaveBeenCalledWith({
      data: { token, kind: 'ENTRY', eventId: EVENT_ID, staffId: STAFF_ID },
      select: { id: true, createdAt: true },
    });

    const body = await response.json();
    // Operator gets ticket + outcome, nothing else: no buyer PII (D6/TIC-4).
    expect(Object.keys(body.data).sort()).toEqual([
      'eventId',
      'kind',
      'redeemedAt',
      'ticketId',
    ]);
    expect(body.data.ticketId).toBe(TICKET_ID);
    expect(body.data.kind).toBe('ENTRY');
  });

  it('maps a unique-constraint violation (P2002) to 409 without leaking it', async () => {
    mockPrisma.eventRedemption.create.mockRejectedValue(
      Object.assign(new Error('Unique constraint failed on the fields: (`token`,`kind`)'), {
        code: 'P2002',
      })
    );

    const response = await redeem(request());

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe('ALREADY_REDEEMED');
    expect(JSON.stringify(body)).not.toMatch(/P2002|unique constraint/i);
  });

  it('rejects a forged token with NO write', async () => {
    const token = validToken();
    const forged = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;

    const response = await redeem(request({ body: { eventId: EVENT_ID, token: forged } }));

    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('INVALID_TOKEN');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventRedemption.create).not.toHaveBeenCalled();
  });

  it('rejects a malformed token with NO write', async () => {
    const response = await redeem(
      request({ body: { eventId: EVENT_ID, token: 'not-a-token' } })
    );

    expect(response.status).toBe(400);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a valid token minted for ANOTHER event', async () => {
    const foreign = signTicketToken({
      ticketId: TICKET_ID,
      eventId: 'other-event',
      nonce: 'nonce-2',
    });

    const response = await redeem(request({ body: { eventId: EVENT_ID, token: foreign } }));

    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('INVALID_TOKEN');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a signed token whose ticket was never issued', async () => {
    mockPrisma.eventTicket.findUnique.mockResolvedValue(null);

    const response = await redeem(request());

    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('INVALID_TOKEN');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('denies a staff member who is not PUERTA', async () => {
    const response = await redeem(request({ role: 'CAJA' }));

    expect(response.status).toBe(403);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 404 with a PLAIN body while the gate is off (D9)', async () => {
    gateOff();

    const response = await redeem(request());

    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body).toEqual({ error: 'Not found', details: 'Not found', code: 'NOT_FOUND' });
    // No gate leak, no message echo, and nothing downstream ran.
    expect(JSON.stringify(body)).not.toMatch(/events_enabled|gate/i);
    expect(mockPrisma.eventStaff.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a body without a token before touching the guard', async () => {
    const response = await redeem(request({ body: { eventId: EVENT_ID } }));

    expect(response.status).toBe(400);
    expect(mockPrisma.eventStaff.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('4.7 event state and window — rejection writes no row', () => {
  it('rejects a scan BEFORE the redemption window opens', async () => {
    openEvent({ redeemOpensAt: new Date(Date.now() + 60 * 60 * 1000) });

    const response = await redeem(request());

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('REDEMPTION_WINDOW_NOT_OPEN');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventRedemption.create).not.toHaveBeenCalled();
  });

  it('rejects a scan AFTER the redemption window closed', async () => {
    openEvent({ redeemClosesAt: new Date(Date.now() - 60 * 60 * 1000) });

    const response = await redeem(request());

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('REDEMPTION_WINDOW_CLOSED');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventRedemption.create).not.toHaveBeenCalled();
  });

  it('accepts a scan strictly inside an open window', async () => {
    openEvent({
      redeemOpensAt: new Date(Date.now() - 60 * 60 * 1000),
      redeemClosesAt: new Date(Date.now() + 60 * 60 * 1000),
    });

    const response = await redeem(request());

    expect(response.status).toBe(200);
    expect(mockPrisma.eventRedemption.create).toHaveBeenCalledTimes(1);
  });

  it.each(['DRAFT', 'PUBLISHED', 'SETTLED'])(
    'rejects an event in status %s with NO row written',
    async (status) => {
      openEvent({ status });

      const response = await redeem(request());

      expect(response.status).toBe(409);
      expect((await response.json()).code).toBe('EVENT_NOT_REDEEMABLE');
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
      expect(mockPrisma.eventRedemption.create).not.toHaveBeenCalled();
    }
  );

  it('keeps redemption available while sales are CLOSED', async () => {
    // Regression guard for the semantic decision: `CLOSED` ends SALES, not the
    // door. Tickets are bought before and scanned during, and the event carries
    // separate windows for each. Gating on ON_SALE alone would make an
    // organizer who closes sales early silently break check-in on event day.
    openEvent({
      status: 'CLOSED',
      redeemOpensAt: new Date(Date.now() - 60_000),
      redeemClosesAt: new Date(Date.now() + 60 * 60 * 1000),
    });

    const response = await redeem(request());

    expect(response.status).toBe(200);
    expect(mockPrisma.eventRedemption.create).toHaveBeenCalledTimes(1);
  });

  it('still rejects CLOSED once the redemption window has shut', async () => {
    openEvent({
      status: 'CLOSED',
      redeemOpensAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      redeemClosesAt: new Date(Date.now() - 60_000),
    });

    const response = await redeem(request());

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('REDEMPTION_WINDOW_CLOSED');
    expect(mockPrisma.eventRedemption.create).not.toHaveBeenCalled();
  });

  it('rejects a scan when the event row is gone', async () => {
    mockPrisma.event.findUnique.mockResolvedValue(null);

    const response = await redeem(request());

    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe('NOT_FOUND');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});
