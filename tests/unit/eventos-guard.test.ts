import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { createHmac } from 'node:crypto';

const { mockPrisma, mockGetServerSession, mockCookies } = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: { findFirst: vi.fn() },
    eventOrganizer: { findUnique: vi.fn() },
    eventStaff: { findUnique: vi.fn() },
  },
  mockGetServerSession: vi.fn(),
  mockCookies: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next-auth', () => ({ getServerSession: mockGetServerSession }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));

import {
  EventAuthError,
  requireEventGate,
  requireEventOrganizer,
  requireEventStaff,
  createEventStaffSession,
  verifyEventStaffSession,
  EVENT_STAFF_SESSION_COOKIE,
  type EventStaffContext,
} from '@/lib/eventos/guard';

const STAFF: EventStaffContext = {
  kind: 'staff',
  staffId: 'staff-1',
  eventId: 'event-a',
  role: 'PUERTA',
};

function gateOn(): void {
  mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });
}

function gateOff(): void {
  mockPrisma.siteConfig.findFirst.mockResolvedValue(null);
}

function requestWithCookie(value?: string): NextRequest {
  return {
    cookies: {
      get: (name: string) =>
        name === EVENT_STAFF_SESSION_COOKIE && value ? { value } : undefined,
    },
    nextUrl: { searchParams: new URLSearchParams() },
  } as unknown as NextRequest;
}

function expectAuthError(promise: Promise<unknown>, status: number): Promise<void> {
  return promise.then(
    () => {
      throw new Error(`expected EventAuthError ${status} but the guard resolved`);
    },
    (err: unknown) => {
      expect(err).toBeInstanceOf(EventAuthError);
      expect((err as EventAuthError).status).toBe(status);
    }
  );
}

beforeEach(() => {
  mockPrisma.siteConfig.findFirst.mockReset();
  mockGetServerSession.mockReset();
  mockCookies.mockReset();
  mockCookies.mockResolvedValue({ get: () => undefined });
  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
});

afterEach(() => {
  vi.useRealTimers();
});

describe('gate composition (404)', () => {
  it('requireEventGate throws 404 when the platform row is absent', async () => {
    gateOff();
    await expectAuthError(requireEventGate(), 404);
  });

  it('requireEventGate resolves when the flag is on', async () => {
    gateOn();
    await expect(requireEventGate()).resolves.toBeUndefined();
  });

  it('gate-off wins over an otherwise valid staff session (404, not 401/403)', async () => {
    gateOff();
    await expectAuthError(
      requireEventStaff(requestWithCookie(createEventStaffSession(STAFF)), 'event-a'),
      404
    );
  });

  it('gate-off wins over an authenticated platform session (404)', async () => {
    gateOff();
    mockGetServerSession.mockResolvedValue({ user: { id: 'admin-1' } });
    await expectAuthError(requireEventOrganizer(requestWithCookie()), 404);
  });
});

describe('requireEventOrganizer', () => {
  beforeEach(() => {
    mockPrisma.eventOrganizer.findUnique.mockReset();
  });

  function session(institutionId: string | null): void {
    mockGetServerSession.mockResolvedValue({ user: { id: 'admin-1', institutionId } });
  }

  function organizer(clubId: string | null): void {
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-9', clubId });
  }

  function withOrganizerParam(): NextRequest {
    return {
      cookies: { get: () => undefined },
      nextUrl: { searchParams: new URLSearchParams({ organizerId: 'org-9' }) },
    } as unknown as NextRequest;
  }

  it('throws 401 when there is no platform session', async () => {
    gateOn();
    mockGetServerSession.mockResolvedValue(null);
    await expectAuthError(requireEventOrganizer(requestWithCookie()), 401);
  });

  it('throws 403 when no organizer is selected', async () => {
    gateOn();
    session(null);
    await expectAuthError(requireEventOrganizer(requestWithCookie()), 403);
    expect(mockPrisma.eventOrganizer.findUnique).not.toHaveBeenCalled();
  });

  it('throws 403 when the selected organizer does not exist', async () => {
    gateOn();
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue(null);
    await expectAuthError(requireEventOrganizer(withOrganizerParam()), 403);
  });

  it('allows an institution admin over its OWN organizer', async () => {
    gateOn();
    session('club-1');
    organizer('club-1');

    await expect(requireEventOrganizer(withOrganizerParam())).resolves.toEqual({
      kind: 'organizer',
      organizerId: 'org-9',
    });
  });

  it('denies an institution admin over a FOREIGN organizer', async () => {
    gateOn();
    session('club-1');
    organizer('club-2');

    await expectAuthError(requireEventOrganizer(withOrganizerParam()), 403);
  });

  it('allows a platform session (no institution) over any organizer', async () => {
    gateOn();
    session(null);
    organizer('whatever-club');

    await expect(requireEventOrganizer(withOrganizerParam())).resolves.toEqual({
      kind: 'organizer',
      organizerId: 'org-9',
    });
  });

  it('denies an institution admin over a standalone organizer (clubId null)', async () => {
    gateOn();
    session('club-1');
    organizer(null);

    await expectAuthError(requireEventOrganizer(withOrganizerParam()), 403);
  });

  it('never queries the Club table for authorization', async () => {
    gateOn();
    session('club-1');
    organizer('club-1');

    await requireEventOrganizer(withOrganizerParam());

    expect(mockPrisma).not.toHaveProperty('club');
    expect(mockPrisma.eventOrganizer.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'org-9' } })
    );
  });
});

describe('requireEventStaff', () => {
  const HOUR = 60 * 60 * 1000;
  const activeRow = {
    id: 'staff-1',
    eventId: 'event-a',
    role: 'PUERTA',
    active: true,
    validFrom: null,
    validTo: null,
    pinExpiresAt: new Date(Date.now() + 8 * HOUR),
    event: { endsAt: new Date(Date.now() + 6 * HOUR) },
  };

  beforeEach(() => {
    mockPrisma.eventStaff.findUnique.mockReset();
    mockPrisma.eventStaff.findUnique.mockResolvedValue(activeRow);
  });

  it('throws 401 when no staff session cookie is present', async () => {
    gateOn();
    await expectAuthError(requireEventStaff(requestWithCookie(), 'event-a'), 401);
  });

  it('throws 401 when the token is tampered with', async () => {
    gateOn();
    const forged = `${createEventStaffSession(STAFF).slice(0, -3)}aaa`;
    await expectAuthError(requireEventStaff(requestWithCookie(forged), 'event-a'), 401);
  });

  it('throws 403 when the session belongs to a different event', async () => {
    gateOn();
    const token = createEventStaffSession(STAFF);
    await expectAuthError(requireEventStaff(requestWithCookie(token), 'event-b'), 403);
  });

  it('throws 403 when the role does not match the required role', async () => {
    gateOn();
    const token = createEventStaffSession(STAFF);
    await expectAuthError(requireEventStaff(requestWithCookie(token), 'event-a', 'CAJA'), 403);
  });

  it('resolves the context when event and role match', async () => {
    gateOn();
    const token = createEventStaffSession(STAFF);
    await expect(
      requireEventStaff(requestWithCookie(token), 'event-a', 'PUERTA')
    ).resolves.toEqual(STAFF);
  });

  it('rejects a session whose staff row no longer exists (revocation)', async () => {
    gateOn();
    mockPrisma.eventStaff.findUnique.mockResolvedValue(null);
    const token = createEventStaffSession(STAFF);

    await expectAuthError(requireEventStaff(requestWithCookie(token), 'event-a'), 401);
  });

  it('rejects a deactivated staff member even with a live token', async () => {
    gateOn();
    mockPrisma.eventStaff.findUnique.mockResolvedValue({ ...activeRow, active: false });
    const token = createEventStaffSession(STAFF);

    await expectAuthError(requireEventStaff(requestWithCookie(token), 'event-a'), 403);
  });

  it('rejects a session outside the assignment validity window', async () => {
    gateOn();
    const past = new Date(Date.now() - 60_000);
    mockPrisma.eventStaff.findUnique.mockResolvedValue({ ...activeRow, validTo: past });
    const token = createEventStaffSession(STAFF);

    await expectAuthError(requireEventStaff(requestWithCookie(token), 'event-a'), 403);
  });

  it('rejects a session issued before the assignment becomes valid', async () => {
    gateOn();
    const future = new Date(Date.now() + 60_000);
    mockPrisma.eventStaff.findUnique.mockResolvedValue({ ...activeRow, validFrom: future });
    const token = createEventStaffSession(STAFF);

    await expectAuthError(requireEventStaff(requestWithCookie(token), 'event-a'), 403);
  });

  it('rejects a token whose role no longer matches the row (role changed)', async () => {
    gateOn();
    mockPrisma.eventStaff.findUnique.mockResolvedValue({ ...activeRow, role: 'CANTINA' });
    const token = createEventStaffSession(STAFF);

    await expectAuthError(requireEventStaff(requestWithCookie(token), 'event-a'), 403);
  });

  it('rejects a row that was moved to another event', async () => {
    gateOn();
    mockPrisma.eventStaff.findUnique.mockResolvedValue({ ...activeRow, eventId: 'event-z' });
    const token = createEventStaffSession(STAFF);

    await expectAuthError(requireEventStaff(requestWithCookie(token), 'event-a'), 401);
  });

  it('rejects an assignment with no validTo once the PIN has expired', async () => {
    gateOn();
    mockPrisma.eventStaff.findUnique.mockResolvedValue({
      ...activeRow,
      pinExpiresAt: new Date(Date.now() - 60_000),
    });
    const token = createEventStaffSession(STAFF);

    await expectAuthError(requireEventStaff(requestWithCookie(token), 'event-a'), 403);
  });

  it('rejects an assignment with no validTo once the event has ended', async () => {
    gateOn();
    mockPrisma.eventStaff.findUnique.mockResolvedValue({
      ...activeRow,
      event: { endsAt: new Date(Date.now() - 60_000) },
    });
    const token = createEventStaffSession(STAFF);

    await expectAuthError(requireEventStaff(requestWithCookie(token), 'event-a'), 403);
  });

  it('keeps an assignment with no validTo alive while PIN and event are both in the future', async () => {
    gateOn();
    const token = createEventStaffSession(STAFF);

    await expect(
      requireEventStaff(requestWithCookie(token), 'event-a', 'PUERTA')
    ).resolves.toEqual(STAFF);
  });

  it('lets an explicit validTo window win over an expired PIN', async () => {
    gateOn();
    mockPrisma.eventStaff.findUnique.mockResolvedValue({
      ...activeRow,
      validTo: new Date(Date.now() + 60_000),
      pinExpiresAt: new Date(Date.now() - 60_000),
      event: { endsAt: new Date(Date.now() - 60_000) },
    });
    const token = createEventStaffSession(STAFF);

    await expect(
      requireEventStaff(requestWithCookie(token), 'event-a', 'PUERTA')
    ).resolves.toEqual(STAFF);
  });
});

describe('signed staff session', () => {
  it('round-trips a valid session', () => {
    expect(verifyEventStaffSession(createEventStaffSession(STAFF))).toEqual(STAFF);
  });

  it('rejects a tampered payload', () => {
    const token = createEventStaffSession(STAFF);
    const [body, sig] = [token.slice(0, token.lastIndexOf('.')), token.slice(token.lastIndexOf('.') + 1)];
    const evil = Buffer.from(
      JSON.stringify({ ...STAFF, role: 'CAJA', exp: Math.floor(Date.now() / 1000) + 60 })
    ).toString('base64url');
    expect(verifyEventStaffSession(`${evil}.${sig}`)).toBeNull();
    expect(verifyEventStaffSession(`${body}.not-a-signature`)).toBeNull();
  });

  it('rejects an expired session', () => {
    const token = createEventStaffSession(STAFF); // valid for 8h from "now"
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 9 * 60 * 60 * 1000); // jump past its expiry
    expect(verifyEventStaffSession(token)).toBeNull();
  });

  it('rejects a token with an unknown role', () => {
    const payload = { ...STAFF, role: 'ADMIN', exp: Math.floor(Date.now() / 1000) + 60 };
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', 'unit-test-secret').update(body).digest('base64url');
    expect(verifyEventStaffSession(`${body}.${sig}`)).toBeNull();
  });

  it('rejects empty and malformed tokens', () => {
    expect(verifyEventStaffSession(undefined)).toBeNull();
    expect(verifyEventStaffSession(null)).toBeNull();
    expect(verifyEventStaffSession('')).toBeNull();
    expect(verifyEventStaffSession('no-dot-here')).toBeNull();
  });
});
