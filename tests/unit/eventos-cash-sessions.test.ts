import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';

/**
 * Task 6.5 (CAN-6) — cash session lifecycle.
 *
 * Unit layer (mocked Prisma): role restriction, session provenance, and the
 * mapping of the partial unique index `EventCashSession_one_open_per_staff_event`
 * onto a clean 409. A mock cannot prove a real constraint (design D3), so the
 * arbiter is exercised by driving the create through the same P2002 the
 * database raises on the second open.
 */
const { mockPrisma, mockCookies } = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: { findFirst: vi.fn() },
    eventStaff: { findUnique: vi.fn() },
    eventCashSession: { create: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
  },
  mockCookies: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));

import { PATCH as closeSession, POST as openSession } from '@/app/api/event-staff/cash-sessions/route';
import { createEventStaffSession, EVENT_STAFF_SESSION_COOKIE } from '@/lib/eventos/guard';

// Must be set at module scope: the staff-session HMAC reads it when called
// inside tests, before any beforeEach would run if placement drifted.
process.env.NEXTAUTH_SECRET = 'unit-test-secret';

const EVENT_ID = 'e1';
const STAFF_ID = 'staff-1';

function request(
  opts: {
    body?: unknown;
    role?: 'PUERTA' | 'CAJA' | 'CANTINA';
    eventId?: string;
    staffId?: string;
    noSession?: boolean;
  } = {}
): NextRequest {
  const session = createEventStaffSession({
    kind: 'staff',
    staffId: opts.staffId ?? STAFF_ID,
    eventId: opts.eventId ?? EVENT_ID,
    role: opts.role ?? 'CAJA',
  });
  return {
    cookies: {
      get: (name: string) =>
        !opts.noSession && name === EVENT_STAFF_SESSION_COOKIE ? { value: session } : undefined,
    },
    nextUrl: new URL('http://localhost/api/event-staff/cash-sessions'),
    json: async () => opts.body ?? { eventId: EVENT_ID, openingCash: 1500.5 },
  } as unknown as NextRequest;
}

function gateOn(): void {
  mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });
}

function gateOff(): void {
  mockPrisma.siteConfig.findFirst.mockResolvedValue(null);
}

/**
 * The guard revalidates the `EventStaff` row on every request: keep every
 * bound in the future so the session is valid unless a test overrides it.
 */
function staffRow(overrides: Record<string, unknown> = {}): void {
  mockPrisma.eventStaff.findUnique.mockResolvedValue({
    id: STAFF_ID,
    eventId: EVENT_ID,
    role: 'CAJA',
    active: true,
    validFrom: null,
    validTo: null,
    pinExpiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000),
    event: { endsAt: new Date(Date.now() + 6 * 60 * 60 * 1000) },
    ...overrides,
  });
}

interface SessionRow {
  id: string;
  eventId: string;
  staffId: string;
  status: string;
  openingCash: number;
  closingCount: number | null;
  openedAt: Date;
  closedAt: Date | null;
}

function openRow(partial: Partial<SessionRow> = {}): SessionRow {
  return {
    id: 'cs-1',
    eventId: EVENT_ID,
    staffId: STAFF_ID,
    status: 'OPEN',
    openingCash: 1500.5,
    closingCount: null,
    openedAt: new Date('2026-06-01T18:00:00.000Z'),
    closedAt: null,
    ...partial,
  };
}

/**
 * In-memory stand-in for the staff's sessions, arbitrating like the
 * database: the status guard in the WHERE clause makes a second close match
 * zero rows once the first one landed.
 */
function installSessions(rows: SessionRow[]): SessionRow[] {
  mockPrisma.eventCashSession.findFirst.mockImplementation(
    async (args: { where: Record<string, unknown>; orderBy?: Record<string, unknown> }) => {
      const matching = rows.filter(
        (candidate) =>
          (args.where.id === undefined || candidate.id === args.where.id) &&
          (args.where.eventId === undefined || candidate.eventId === args.where.eventId) &&
          (args.where.staffId === undefined || candidate.staffId === args.where.staffId)
      );
      const ordered =
        args.orderBy?.openedAt === 'desc'
          ? [...matching].sort((a, b) => b.openedAt.getTime() - a.openedAt.getTime())
          : matching;
      return ordered.length > 0 ? { ...ordered[0] } : null;
    }
  );

  mockPrisma.eventCashSession.updateMany.mockImplementation(
    async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const target = rows.find(
        (candidate) =>
          (args.where.id === undefined || candidate.id === args.where.id) &&
          (args.where.eventId === undefined || candidate.eventId === args.where.eventId) &&
          (args.where.staffId === undefined || candidate.staffId === args.where.staffId) &&
          (args.where.status === undefined || candidate.status === args.where.status)
      );
      if (!target) return { count: 0 };
      Object.assign(target, args.data);
      return { count: 1 };
    }
  );

  return rows;
}

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  mockCookies.mockReset();
  mockCookies.mockResolvedValue({ get: () => undefined });

  gateOn();
  staffRow();
  mockPrisma.eventCashSession.findFirst.mockResolvedValue(null);
  mockPrisma.eventCashSession.updateMany.mockResolvedValue({ count: 0 });
  mockPrisma.eventCashSession.create.mockImplementation(async ({ data }) => ({
    id: 'cs-1',
    status: 'OPEN',
    closingCount: null,
    closedAt: null,
    openedAt: new Date('2026-06-01T18:00:00.000Z'),
    ...data,
    openingCash: new Prisma.Decimal(data.openingCash),
  }));
  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
});

describe('6.5 opening a cash session (spec "Shift and cash session lifecycle")', () => {
  it('CAJA opens with the opening cash recorded against session event and staff', async () => {
    // The `staffId`/`id` in the body are ignored: the row binds exactly the
    // event and staff member carried by the session, never the payload.
    const response = await openSession(
      request({ body: { eventId: EVENT_ID, openingCash: 1500.5, staffId: 'evil', id: 'evil' } })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mockPrisma.eventCashSession.create).toHaveBeenCalledWith({
      data: { eventId: EVENT_ID, staffId: STAFF_ID, openingCash: 1500.5 },
    });
    expect(body.data.status).toBe('OPEN');
    // Exact Decimal round-trip of the opening cash (design D7).
    expect(body.data.openingCash).toBe('1500.5');
    expect(new Prisma.Decimal(body.data.openingCash).toFixed(2)).toBe('1500.50');
  });

  it('denies PUERTA on open', async () => {
    // Staff row role MATCHES the session role, so the only thing that can
    // deny this request is the route's CAJA-only restriction.
    staffRow({ role: 'PUERTA' });
    const response = await openSession(
      request({ role: 'PUERTA', body: { eventId: EVENT_ID, openingCash: 100 } })
    );

    expect(response.status).toBe(403);
    expect(mockPrisma.eventCashSession.create).not.toHaveBeenCalled();
  });

  it('denies CANTINA on open', async () => {
    staffRow({ role: 'CANTINA' });
    const response = await openSession(
      request({ role: 'CANTINA', body: { eventId: EVENT_ID, openingCash: 100 } })
    );

    expect(response.status).toBe(403);
    expect(mockPrisma.eventCashSession.create).not.toHaveBeenCalled();
  });

  it('maps a second open for the same staff and event to 409 via the unique index', async () => {
    // The partial unique index `EventCashSession_one_open_per_staff_event`
    // (raw SQL migration) is the arbiter: PostgreSQL reports 23505 and Prisma
    // surfaces it as P2002 — the route maps it to a clean 409.
    mockPrisma.eventCashSession.create.mockRejectedValue(
      Object.assign(
        new Error(
          'Unique constraint failed on the constraint: `EventCashSession_one_open_per_staff_event`'
        ),
        { code: 'P2002' }
      )
    );

    const response = await openSession(
      request({ body: { eventId: EVENT_ID, openingCash: 500 } })
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('CASH_SESSION_ALREADY_OPEN');
    expect(JSON.stringify(body)).not.toMatch(/P2002|unique constraint|one_open/i);
  });

  it('rejects invalid input before touching the guard', async () => {
    const missingCash = await openSession(request({ body: { eventId: EVENT_ID } }));
    const negativeCash = await openSession(
      request({ body: { eventId: EVENT_ID, openingCash: -1 } })
    );

    expect(missingCash.status).toBe(400);
    expect(negativeCash.status).toBe(400);
    expect(mockPrisma.eventStaff.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.eventCashSession.create).not.toHaveBeenCalled();
  });

  it('answers 401 without a staff session and plain 404 while the gate is off (D9)', async () => {
    const unauthenticated = await openSession(
      request({ noSession: true, body: { eventId: EVENT_ID, openingCash: 100 } })
    );
    expect(unauthenticated.status).toBe(401);
    expect(mockPrisma.eventCashSession.create).not.toHaveBeenCalled();

    gateOff();
    const gated = await openSession(request({ body: { eventId: EVENT_ID, openingCash: 100 } }));
    expect(gated.status).toBe(404);
    expect(await gated.json()).toEqual({
      error: 'Not found',
      details: 'Not found',
      code: 'NOT_FOUND',
    });
    expect(mockPrisma.eventStaff.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.eventCashSession.create).not.toHaveBeenCalled();
  });
});

describe('6.5 closing records the counted amount (spec "Closing records the counted amount")', () => {
  it('CAJA closes with the closing count and the timestamp recorded', async () => {
    const rows = installSessions([openRow()]);

    const response = await closeSession(
      request({ body: { eventId: EVENT_ID, closingCount: 3000 } })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mockPrisma.eventCashSession.updateMany).toHaveBeenCalledWith({
      where: { id: 'cs-1', eventId: EVENT_ID, staffId: STAFF_ID, status: 'OPEN' },
      data: { status: 'CLOSED', closingCount: 3000, closedAt: expect.any(Date) },
    });
    expect(rows[0].status).toBe('CLOSED');
    expect(rows[0].closingCount).toBe(3000);
    expect(rows[0].closedAt).toBeInstanceOf(Date);
    expect(body.data.status).toBe('CLOSED');
    expect(body.data.closingCount).toBe(3000);
  });

  it('a closed session rejects further operations', async () => {
    installSessions([openRow()]);

    await closeSession(request({ body: { eventId: EVENT_ID, closingCount: 3000 } }));
    const second = await closeSession(request({ body: { eventId: EVENT_ID, closingCount: 3100 } }));
    const body = await second.json();

    expect(second.status).toBe(409);
    expect(body.code).toBe('CASH_SESSION_ALREADY_CLOSED');
    // The guarded update ran exactly once: the second attempt was refused
    // on the state read, never by overwriting the first count.
    expect(mockPrisma.eventCashSession.updateMany).toHaveBeenCalledTimes(1);
  });

  it('denies PUERTA on close — the operation that records the count', async () => {
    // Row role matches the session role: the CAJA-only restriction in the
    // route is the sole discriminator (a mismatched row would deny first).
    staffRow({ role: 'PUERTA' });
    const response = await closeSession(
      request({ role: 'PUERTA', body: { eventId: EVENT_ID, closingCount: 3000 } })
    );

    expect(response.status).toBe(403);
    expect(mockPrisma.eventCashSession.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.eventCashSession.updateMany).not.toHaveBeenCalled();
  });

  it('denies CANTINA on close — the operation that records the count', async () => {
    staffRow({ role: 'CANTINA' });
    const response = await closeSession(
      request({ role: 'CANTINA', body: { eventId: EVENT_ID, closingCount: 3000 } })
    );

    expect(response.status).toBe(403);
    expect(mockPrisma.eventCashSession.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a close without a counted amount', async () => {
    const response = await closeSession(request({ body: { eventId: EVENT_ID } }));

    expect(response.status).toBe(400);
    expect(mockPrisma.eventStaff.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.eventCashSession.updateMany).not.toHaveBeenCalled();
  });

  it('answers 404 when the staff member never opened a session', async () => {
    const response = await closeSession(
      request({ body: { eventId: EVENT_ID, closingCount: 1000 } })
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: 'Not found',
      details: 'Not found',
      code: 'NOT_FOUND',
    });
    expect(mockPrisma.eventCashSession.updateMany).not.toHaveBeenCalled();
  });
});

describe('6.5 sessions never span events (spec "Session does not span events")', () => {
  it('rejects a session opened for event A when used against event B', async () => {
    // The staff session carries event A; an operation claiming event B dies
    // at the guard — mirrored from the redemptions route (403, same style).
    const response = await closeSession(
      request({ eventId: EVENT_ID, body: { eventId: 'e2', closingCount: 1000 } })
    );

    expect(response.status).toBe(403);
    expect(mockPrisma.eventCashSession.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.eventCashSession.updateMany).not.toHaveBeenCalled();
  });

  it('rejects staff from event A operating on event B\u2019s session as plain 404', async () => {
    // A valid event-B staff session reaches the row layer, where the query
    // is scoped to (event B, staff B): event A's session is reported as
    // absent rather than forbidden, so its existence is never disclosed.
    staffRow({ id: 'staff-2', eventId: 'e2' });
    installSessions([openRow({ id: 'cs-a', eventId: EVENT_ID, staffId: STAFF_ID })]);

    const response = await closeSession(
      request({
        eventId: 'e2',
        staffId: 'staff-2',
        body: { eventId: 'e2', closingCount: 900 },
      })
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: 'Not found',
      details: 'Not found',
      code: 'NOT_FOUND',
    });
    expect(mockPrisma.eventCashSession.updateMany).not.toHaveBeenCalled();
    // Nothing in event A moved.
    expect(mockPrisma.eventCashSession.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: 'e2', staffId: 'staff-2' } })
    );
  });

  it('rejects a session for event B whose payload claims event A', async () => {
    staffRow({ id: 'staff-2', eventId: 'e2' });

    const response = await openSession(
      request({
        eventId: 'e2',
        staffId: 'staff-2',
        body: { eventId: EVENT_ID, openingCash: 100 },
      })
    );

    // Session for e2, payload for e1: the guard requires them to match.
    expect(response.status).toBe(403);
    expect(mockPrisma.eventCashSession.create).not.toHaveBeenCalled();
  });
});
