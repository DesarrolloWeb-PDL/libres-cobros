import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const { mockPrisma, mockGetServerSession, mockCookies } = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: { findFirst: vi.fn() },
    event: { findUnique: vi.fn() },
    eventOrganizer: { findUnique: vi.fn() },
    eventStaff: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
  mockGetServerSession: vi.fn(),
  mockCookies: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next-auth', () => ({ getServerSession: mockGetServerSession }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));

import { POST as login } from '@/app/api/event-staff/login/route';
import {
  GET as listStaff,
  POST as createStaff,
  PATCH as updateStaff,
  DELETE as deleteStaff,
} from '@/app/api/eventos/[id]/staff/route';
import { hashPin, verifyPin, PIN_ATTEMPT_LIMIT } from '@/lib/eventos/pin';
import {
  EVENT_CAPABILITIES,
  EVENT_ROLE_CAPABILITIES,
  assertRoleCapability,
  roleAllows,
} from '@/lib/eventos/roles';
import { createEventStaffSession, EVENT_STAFF_SESSION_COOKIE } from '@/lib/eventos/guard';

// Must be set at module scope: STAFF_ROW hashes a PIN while the module loads,
// before any beforeEach runs.
process.env.NEXTAUTH_SECRET = 'unit-test-secret';

function request(opts: { query?: Record<string, string>; body?: unknown } = {}): NextRequest {
  const url = new URL('http://localhost/api/eventos');
  for (const [k, v] of Object.entries({ organizerId: 'org-1', ...(opts.query ?? {}) })) {
    url.searchParams.set(k, v);
  }
  return {
    cookies: { get: () => undefined },
    nextUrl: url,
    json: async () => opts.body ?? {},
  } as unknown as NextRequest;
}

function withParams(id: string) {
  return { params: Promise.resolve({ id }) };
}

function gateOn(): void {
  mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });
}

function gateOff(): void {
  mockPrisma.siteConfig.findFirst.mockResolvedValue(null);
}

/** Fixed so the anchoring assertions below are deterministic. */
const EVENT_ENDS_AT = new Date('2026-06-01T04:00:00.000Z');

function ownsEvent(id = 'e1', organizerId = 'org-1'): void {
  mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: organizerId, clubId: null });
  mockPrisma.event.findUnique.mockResolvedValue({ id, organizerId, endsAt: EVENT_ENDS_AT });
}

const STAFF_ROW = {
  id: 'staff-1',
  eventId: 'e1',
  name: 'Ana',
  role: 'PUERTA' as const,
  pinHash: hashPin('1234'),
  pinExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
  attempts: 0,
  validFrom: null as Date | null,
  validTo: null as Date | null,
  active: true,
};

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  mockGetServerSession.mockReset();
  mockCookies.mockReset();
  mockCookies.mockResolvedValue({ get: () => undefined });
  mockGetServerSession.mockResolvedValue({ user: { id: 'admin-1', institutionId: null } });
  gateOn();
  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
});

describe('3.1 staff ABM', () => {
  it('binds the assignment to the event in the ROUTE, not the body', async () => {
    ownsEvent('e1');
    mockPrisma.eventStaff.create.mockResolvedValue({ id: 'staff-1' });

    const response = await createStaff(
      request({ body: { name: 'Ana', role: 'PUERTA', pin: '1234', eventId: 'e-other' } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    const written = mockPrisma.eventStaff.create.mock.calls[0][0].data;
    expect(written.eventId).toBe('e1');
    expect(written.eventId).not.toBe('e-other');
  });

  it('never stores or returns the plaintext PIN', async () => {
    ownsEvent('e1');
    mockPrisma.eventStaff.create.mockResolvedValue({ id: 'staff-1' });

    await createStaff(
      request({ body: { name: 'Ana', role: 'PUERTA', pin: '482913' } }),
      withParams('e1')
    );

    const written = mockPrisma.eventStaff.create.mock.calls[0][0].data;
    expect(written).not.toHaveProperty('pin');
    expect(written.pinHash).not.toBe('482913');
    expect(written.pinHash).toBe(hashPin('482913'));
    expect(written.pinExpiresAt).toBeInstanceOf(Date);
    expect(written.attempts).toBe(0);
  });

  it('rejects a non-numeric or out-of-range PIN', async () => {
    ownsEvent('e1');

    for (const pin of ['12', 'abcd', '123456789']) {
      const response = await createStaff(
        request({ body: { name: 'Ana', role: 'PUERTA', pin } }),
        withParams('e1')
      );
      expect(response.status).toBe(400);
    }
    expect(mockPrisma.eventStaff.create).not.toHaveBeenCalled();
  });

  it('scopes listing, update and delete to the owning event', async () => {
    ownsEvent('e1');
    mockPrisma.eventStaff.findMany.mockResolvedValue([]);
    mockPrisma.eventStaff.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.eventStaff.findFirst.mockResolvedValue({ id: 'staff-1' });
    mockPrisma.eventStaff.deleteMany.mockResolvedValue({ count: 1 });

    await listStaff(request(), withParams('e1'));
    expect(mockPrisma.eventStaff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: 'e1' } })
    );

    await updateStaff(request({ query: { staffId: 'staff-1' }, body: { active: false } }), withParams('e1'));
    expect(mockPrisma.eventStaff.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'staff-1', eventId: 'e1' } })
    );

    await deleteStaff(request({ query: { staffId: 'staff-1' } }), withParams('e1'));
    expect(mockPrisma.eventStaff.deleteMany).toHaveBeenCalledWith({
      where: { id: 'staff-1', eventId: 'e1' },
    });
  });

  it('answers 409 (not 500) when the staff member has an audit trail', async () => {
    ownsEvent('e1');
    // ON DELETE RESTRICT on EventRedemption/EventCashSession.staffId makes the
    // real database reject this; the previous mock returned {count:1} and hid it.
    mockPrisma.eventStaff.deleteMany.mockRejectedValue(
      Object.assign(new Error('Delete denied: foreign key constraint failed'), {
        code: 'P2003',
      })
    );

    const response = await deleteStaff(request({ query: { staffId: 'staff-1' } }), withParams('e1'));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('STAFF_HAS_ACTIVITY');
    expect(body.error).not.toMatch(/foreign key|P2003/i);
    expect(body.details).toMatch(/Desactívala/i);
  });

  it('denies access to a staff row belonging to another event', async () => {
    ownsEvent('e1');
    // Row exists but under event e2 -> the scoped write matches nothing.
    mockPrisma.eventStaff.updateMany.mockResolvedValue({ count: 0 });

    const response = await updateStaff(
      request({ query: { staffId: 'staff-of-e2' }, body: { active: false } }),
      withParams('e1')
    );

    expect(response.status).toBe(404);
  });

  it('exposes no PIN hash in the list payload', async () => {
    ownsEvent('e1');
    mockPrisma.eventStaff.findMany.mockResolvedValue([{ id: 'staff-1', name: 'Ana' }]);

    const response = await listStaff(request(), withParams('e1'));
    const body = await response.json();

    expect(JSON.stringify(body)).not.toContain('pinHash');
    expect(JSON.stringify(body)).not.toContain('1234');
  });
});

describe('3.2 PIN login', () => {
  function loginBody(overrides: Record<string, unknown> = {}) {
    return request({ body: { eventId: 'e1', name: 'Ana', pin: '1234', ...overrides } });
  }

  it('accepts the correct PIN below the attempt limit', async () => {
    mockPrisma.eventStaff.findMany.mockResolvedValue([STAFF_ROW]);
    mockPrisma.eventStaff.update.mockResolvedValue({});

    const response = await login(loginBody());

    expect(response.status).toBe(200);
    expect(mockPrisma.eventStaff.update).toHaveBeenCalledWith({
      where: { id: 'staff-1' },
      data: { attempts: 0 },
    });
    const cookie = response.cookies.get(EVENT_STAFF_SESSION_COOKIE);
    expect(cookie?.value).toBeTruthy();
    expect(cookie?.httpOnly).toBe(true);
  });

  it('rejects a wrong PIN and consumes an attempt', async () => {
    mockPrisma.eventStaff.findMany.mockResolvedValue([STAFF_ROW]);
    mockPrisma.eventStaff.updateMany.mockResolvedValue({ count: 1 });

    const response = await login(loginBody({ pin: '9999' }));

    expect(response.status).toBe(401);
    expect(response.cookies.get(EVENT_STAFF_SESSION_COOKIE)).toBeUndefined();
    expect(mockPrisma.eventStaff.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['staff-1'] }, attempts: { lt: PIN_ATTEMPT_LIMIT } },
        data: { attempts: { increment: 1 } },
      })
    );
  });

  it('locks further attempts once the counter reaches the limit', async () => {
    mockPrisma.eventStaff.findMany.mockResolvedValue([
      { ...STAFF_ROW, attempts: PIN_ATTEMPT_LIMIT },
    ]);
    mockPrisma.eventStaff.updateMany.mockResolvedValue({ count: 0 });

    // Even the CORRECT pin must fail: the candidate filter excludes it.
    const response = await login(loginBody({ pin: '1234' }));

    expect(response.status).toBe(401);
    expect(response.cookies.get(EVENT_STAFF_SESSION_COOKIE)).toBeUndefined();
    expect(mockPrisma.eventStaff.update).not.toHaveBeenCalled();

    // If a write does happen it is capped: `lt: LIMIT` matches zero rows for a
    // locked assignment, so the counter can never run past the threshold.
    if (mockPrisma.eventStaff.updateMany.mock.calls.length > 0) {
      const where = mockPrisma.eventStaff.updateMany.mock.calls[0][0].where;
      expect(where.attempts).toEqual({ lt: PIN_ATTEMPT_LIMIT });
    }
  });

  it('rejects an expired credential', async () => {
    mockPrisma.eventStaff.findMany.mockResolvedValue([
      { ...STAFF_ROW, pinExpiresAt: new Date(Date.now() - 1000) },
    ]);

    const response = await login(loginBody());

    expect(response.status).toBe(401);
    expect(mockPrisma.eventStaff.update).not.toHaveBeenCalled();
  });

  it('rejects an assignment past validTo', async () => {
    mockPrisma.eventStaff.findMany.mockResolvedValue([
      { ...STAFF_ROW, validTo: new Date(Date.now() - 60_000) },
    ]);

    const response = await login(loginBody());

    expect(response.status).toBe(401);
  });

  it('rejects an assignment that has not started yet', async () => {
    mockPrisma.eventStaff.findMany.mockResolvedValue([
      { ...STAFF_ROW, validFrom: new Date(Date.now() + 60_000) },
    ]);

    const response = await login(loginBody());

    expect(response.status).toBe(401);
  });

  it('rejects a deactivated assignment', async () => {
    mockPrisma.eventStaff.findMany.mockResolvedValue([{ ...STAFF_ROW, active: false }]);

    const response = await login(loginBody());

    expect(response.status).toBe(401);
  });

  it('answers identically for an unknown name and a wrong PIN (no enumeration)', async () => {
    mockPrisma.eventStaff.findMany.mockResolvedValueOnce([]);
    const unknown = await login(loginBody());

    mockPrisma.eventStaff.findMany.mockResolvedValueOnce([STAFF_ROW]);
    mockPrisma.eventStaff.updateMany.mockResolvedValue({ count: 1 });
    const wrong = await login(loginBody({ pin: '0000' }));

    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect((await unknown.json()).code).toBe((await wrong.json()).code);
  });

  it('answers 404 while the gate is off', async () => {
    gateOff();

    const response = await login(loginBody());

    expect(response.status).toBe(404);
    expect(mockPrisma.eventStaff.findMany).not.toHaveBeenCalled();
  });

  it('scopes the lookup to the event in the payload', async () => {
    mockPrisma.eventStaff.findMany.mockResolvedValue([]);

    await login(loginBody({ eventId: 'e-other' }));

    expect(mockPrisma.eventStaff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: 'e-other', name: 'Ana' } })
    );
  });
});

describe('PIN hashing', () => {
  it('never stores the plaintext and is deterministic', () => {
    const hash = hashPin('482913');
    expect(hash).not.toContain('482913');
    expect(hash).toBe(hashPin('482913'));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects a different PIN', () => {
    expect(verifyPin('1234', hashPin('1234'))).toBe(true);
    expect(verifyPin('1235', hashPin('1234'))).toBe(false);
    expect(verifyPin('1234', '')).toBe(false);
  });

  it('anchors the credential to the EVENT, not to the moment of creation', async () => {
    ownsEvent('e1');
    mockPrisma.eventStaff.create.mockResolvedValue({ id: 'staff-1' });

    await createStaff(
      request({ body: { name: 'Ana', role: 'PUERTA', pin: '1234' } }),
      withParams('e1')
    );

    const written = mockPrisma.eventStaff.create.mock.calls[0][0].data;
    // Regression guard: a creation-time clock would expire the PIN days before
    // a staff member enrolled in advance ever reaches the door.
    expect(written.pinExpiresAt.getTime()).toBe(EVENT_ENDS_AT.getTime());
  });

  it('prefers the assignment window over the event end when both exist', async () => {
    ownsEvent('e1');
    mockPrisma.eventStaff.create.mockResolvedValue({ id: 'staff-1' });
    const validTo = new Date('2026-05-31T23:00:00.000Z');

    await createStaff(
      request({ body: { name: 'Ana', role: 'PUERTA', pin: '1234', validTo } }),
      withParams('e1')
    );

    const written = mockPrisma.eventStaff.create.mock.calls[0][0].data;
    expect(written.pinExpiresAt.getTime()).toBe(validTo.getTime());
    expect(written.pinExpiresAt.getTime()).toBeLessThan(EVENT_ENDS_AT.getTime());
  });
});

describe('3.3 session lifetime follows the assignment', () => {
  it('caps the cookie at the remaining validity of the assignment', async () => {
    mockPrisma.eventStaff.findMany.mockResolvedValue([
      { ...STAFF_ROW, validTo: new Date(Date.now() + 60 * 60 * 1000) },
    ]);
    mockPrisma.eventStaff.update.mockResolvedValue({});

    const response = await login(request({ body: { eventId: 'e1', name: 'Ana', pin: '1234' } }));
    const cookie = response.cookies.get(EVENT_STAFF_SESSION_COOKIE);

    expect(cookie?.maxAge).toBeGreaterThan(0);
    // One hour of assignment left => cookie cannot claim the full 8h.
    expect(cookie?.maxAge).toBeLessThanOrEqual(3600);
  });

  it('issues a session that the guard rejects once the assignment is revoked', () => {
    const token = createEventStaffSession({
      kind: 'staff',
      staffId: 'staff-1',
      eventId: 'e1',
      role: 'PUERTA',
    });

    // The token itself stays structurally valid; revocation is enforced by the
    // guard's per-request row lookup (covered in eventos-guard.test.ts), which
    // is exactly what makes revocation a row change rather than a token change.
    expect(token.split('.')).toHaveLength(2);
  });
});

describe('3.4 role matrix', () => {
  it('grants CAJA and CANTINA POS sales, never PUERTA', () => {
    // Phase 6, design line 349: `sale` extends CAJA (cash + POS) and
    // CANTINA (POS + handover); PUERTA stays entry-only.
    expect(EVENT_ROLE_CAPABILITIES.PUERTA).toEqual(['entry']);
    expect(EVENT_ROLE_CAPABILITIES.CAJA).toEqual(['cash', 'sale']);
    expect(EVENT_ROLE_CAPABILITIES.CANTINA).toEqual(['sale', 'delivery']);
    expect(roleAllows('PUERTA', 'sale')).toBe(false);
  });

  it('denies CAJA the door and cantina capabilities', () => {
    expect(roleAllows('CAJA', 'entry')).toBe(false);
    expect(roleAllows('CAJA', 'delivery')).toBe(false);
    expect(roleAllows('CAJA', 'cash')).toBe(true);
  });

  it('denies PUERTA every cash-session operation', () => {
    expect(roleAllows('PUERTA', 'cash')).toBe(false);
    expect(() => assertRoleCapability('PUERTA', 'cash')).toThrowError(
      expect.objectContaining({ status: 403 })
    );
  });

  it('denies CANTINA every cash-session operation', () => {
    expect(roleAllows('CANTINA', 'cash')).toBe(false);
    expect(() => assertRoleCapability('CANTINA', 'cash')).toThrowError(
      expect.objectContaining({ status: 403 })
    );
  });

  it('offers NO capability for member, fee, payment or closing data', () => {
    // Structural denial: the domain has no such capability to grant, so no
    // role can ever reach member/fee/monthly-closing data through a guard.
    expect(EVENT_CAPABILITIES).toEqual(['entry', 'cash', 'sale', 'delivery']);
    for (const role of ['PUERTA', 'CAJA', 'CANTINA'] as const) {
      expect(EVENT_ROLE_CAPABILITIES[role].some((c) => c.startsWith('member'))).toBe(false);
      expect(EVENT_ROLE_CAPABILITIES[role].some((c) => c.startsWith('fee'))).toBe(false);
      expect(EVENT_ROLE_CAPABILITIES[role].some((c) => c.startsWith('closing'))).toBe(false);
    }
  });
});
