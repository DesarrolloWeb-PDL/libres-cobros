import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const { mockPrisma, mockGetServerSession, mockCookies } = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: { findFirst: vi.fn() },
    event: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    eventOrganizer: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn() },
    eventContract: { findUnique: vi.fn(), upsert: vi.fn() },
    eventSettlement: { findUnique: vi.fn(), upsert: vi.fn(), create: vi.fn() },
    eventOrder: { count: vi.fn() },
    member: { findMany: vi.fn() },
    fee: { findMany: vi.fn() },
    payment: { findMany: vi.fn() },
  },
  mockGetServerSession: vi.fn(),
  mockCookies: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next-auth', () => ({ getServerSession: mockGetServerSession }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));

import { GET as listOrganizers, POST as createOrganizer } from '@/app/api/eventos/organizers/route';
import { GET as listEvents, POST as createEvent } from '@/app/api/eventos/route';
import { GET as readEvent, PATCH as updateEvent, DELETE as deleteEvent } from '@/app/api/eventos/[id]/route';
import { PUT as putContract } from '@/app/api/eventos/[id]/contract/route';
import { POST as transition } from '@/app/api/eventos/[id]/transition/route';
import { EventCreateSchema } from '@/types/eventos';

function request(opts: { query?: Record<string, string>; body?: unknown } = {}): NextRequest {
  const url = new URL('http://localhost/api/eventos');
  // Default to an organizer selection: every event route resolves its organizer
  // context first, so tests that do not care about scoping still get past it.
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

function session(institutionId: string | null): void {
  mockGetServerSession.mockResolvedValue({ user: { id: 'admin-1', institutionId } });
}

function gateOn(): void {
  mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });
}

function owns(id: string, organizerId: string, extra: Record<string, unknown> = {}): void {
  mockPrisma.event.findUnique.mockResolvedValue({ id, organizerId, ...extra });
}

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  mockGetServerSession.mockReset();
  mockCookies.mockReset();
  mockCookies.mockResolvedValue({ get: () => undefined });
  gateOn();
  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
});

describe('2.1 organizer ABM and scoping', () => {
  it('lists only organizers linked to the session institution', async () => {
    session('club-1');
    mockPrisma.eventOrganizer.findMany.mockResolvedValue([]);

    await listOrganizers();

    expect(mockPrisma.eventOrganizer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { clubId: 'club-1' } })
    );
  });

  it('lists every organizer for a platform session (no institution)', async () => {
    session(null);
    mockPrisma.eventOrganizer.findMany.mockResolvedValue([]);

    await listOrganizers();

    expect(mockPrisma.eventOrganizer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: {} })
    );
  });

  it('creates a STANDALONE organizer with no Club link', async () => {
    session(null);
    mockPrisma.eventOrganizer.create.mockResolvedValue({ id: 'org-1', name: 'PeÃ±a', clubId: null });

    const response = await createOrganizer(
      request({ body: { name: 'PeÃ±a', email: 'pena@example.com' } })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mockPrisma.eventOrganizer.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: 'PeÃ±a', clubId: null }),
      })
    );
    expect(body.data.clubId).toBeNull();
  });

  it('does not let an institution session adopt a foreign clubId', async () => {
    session('club-1');

    const response = await createOrganizer(
      request({ body: { name: 'X', clubId: 'club-2' } })
    );

    expect(response.status).toBe(400);
    expect(mockPrisma.eventOrganizer.create).not.toHaveBeenCalled();
  });

  it('rejects a payload without a name', async () => {
    session(null);

    const response = await createOrganizer(request({ body: { email: 'a@b.com' } }));

    expect(response.status).toBe(400);
    expect(mockPrisma.eventOrganizer.create).not.toHaveBeenCalled();
  });
});

describe('2.2 event CRUD, organizer-scoped', () => {
  it('scopes the event list to the selected organizer', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    mockPrisma.event.findMany.mockResolvedValue([]);

    await listEvents(request({ query: { organizerId: 'org-1' } }));

    expect(mockPrisma.event.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizerId: 'org-1' } })
    );
  });

  it('two organizers receive disjoint lists', async () => {
    session(null);
    mockPrisma.event.findMany.mockResolvedValue([]);

    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    await listEvents(request({ query: { organizerId: 'org-1' } }));
    const firstWhere = mockPrisma.event.findMany.mock.calls[0][0].where;

    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-2', clubId: null });
    await listEvents(request({ query: { organizerId: 'org-2' } }));
    const secondWhere = mockPrisma.event.findMany.mock.calls[1][0].where;

    expect(firstWhere).not.toEqual(secondWhere);
    expect(firstWhere.organizerId).toBe('org-1');
    expect(secondWhere.organizerId).toBe('org-2');
  });

  it('creates an event with ZERO member, fee, or payment data', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    mockPrisma.event.create.mockResolvedValue({ id: 'e1' });

    const payload = {
      name: 'Festival',
      slug: 'festival-2026',
      startsAt: '2026-03-01T20:00:00.000Z',
      endsAt: '2026-03-02T04:00:00.000Z',
    };
    const response = await createEvent(request({ body: payload }));

    expect(response.status).toBe(200);

    const written = mockPrisma.event.create.mock.calls[0][0].data;
    expect(written.organizerId).toBe('org-1');
    expect(written.status).toBe('DRAFT');
    for (const forbidden of ['memberId', 'feeId', 'paymentId', 'dni', 'planId']) {
      expect(written).not.toHaveProperty(forbidden);
    }
    expect(mockPrisma.member.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.fee.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
  });

  it('answers 409 SLUG_TAKEN when the identifier URL is already in use', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    mockPrisma.event.create.mockRejectedValue(
      Object.assign(new Error('Unique constraint failed on the constraint: `Event_slug_key`'), {
        code: 'P2002',
      })
    );

    const response = await createEvent(
      request({
        body: {
          name: 'Festival',
          slug: 'festival-2026',
          startsAt: '2026-03-01T20:00:00.000Z',
          endsAt: '2026-03-02T04:00:00.000Z',
        },
      })
    );
    const body = await response.json();

    // The maintainer hit this in production as a raw 500: a duplicate slug
    // must read as an actionable 409, never a server error.
    expect(response.status).toBe(409);
    expect(body.code).toBe('SLUG_TAKEN');
    expect(body.error).toBe('Identificador URL en uso');
    expect(body.details).toBe('Ya existe un evento con ese identificador URL. Probá con otro.');
  });

  it('never accepts a status in the create payload (always DRAFT)', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    mockPrisma.event.create.mockResolvedValue({ id: 'e1' });

    await createEvent(
      request({
        body: {
          name: 'Festival',
          slug: 'festival-2026',
          startsAt: '2026-03-01T20:00:00.000Z',
          endsAt: '2026-03-02T04:00:00.000Z',
          status: 'SETTLED',
        },
      })
    );

    expect(mockPrisma.event.create.mock.calls[0][0].data.status).toBe('DRAFT');
  });

  it('rejects an event whose payload carries member fields', () => {
    const parsed = EventCreateSchema.safeParse({
      name: 'X',
      slug: 'x',
      startsAt: '2026-03-01T20:00:00.000Z',
      endsAt: '2026-03-02T04:00:00.000Z',
      memberId: 'should-not-be-here',
    });

    // Unknown keys are dropped, never stored: the schema has no member field.
    expect(parsed.success).toBe(true);
    expect(Object.keys(parsed.success ? parsed.data : {})).not.toContain('memberId');
  });

  it('refuses a foreign event with 404 rather than disclosing it', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    owns('e-other', 'org-2');

    const response = await updateEvent(
      request({ body: { name: 'hacked' } }),
      withParams('e-other')
    );

    expect(response.status).toBe(404);
    expect(mockPrisma.event.update).not.toHaveBeenCalled();
  });

  it('PATCH cannot change status (it is not in the update schema)', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    owns('e1', 'org-1');
    mockPrisma.event.update.mockResolvedValue({ id: 'e1' });

    const response = await updateEvent(request({ body: { status: 'SETTLED' } }), withParams('e1'));

    expect(response.status).toBe(400); // nothing valid to update
    expect(mockPrisma.event.update).not.toHaveBeenCalled();
  });

  it('keys every update to its own event id (per-instance writes)', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    owns('e1', 'org-1');
    mockPrisma.event.update.mockResolvedValue({ id: 'e1' });

    await updateEvent(request({ body: { name: 'Renombrado' } }), withParams('e1'));

    expect(mockPrisma.event.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'e1' } })
    );
  });
});

describe('2.4 event contract', () => {
  it('stores PERCENTAGE verbatim with no default fee mode', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    owns('e1', 'org-1');
    mockPrisma.eventContract.upsert.mockResolvedValue({ id: 'c1', feeMode: 'PERCENTAGE' });

    const response = await putContract(
      request({ body: { feeMode: 'PERCENTAGE', percentage: 12.5 } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    const args = mockPrisma.eventContract.upsert.mock.calls[0][0];
    expect(args.where).toEqual({ eventId: 'e1' });
    expect(args.create.feeMode).toBe('PERCENTAGE');
    expect(args.create.percentage).toBe(12.5);
    expect(args.create.fixedAmount).toBeNull();
  });

  it('rejects a contract without feeMode (no default is ever applied)', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    owns('e1', 'org-1');

    const response = await putContract(request({ body: { percentage: 10 } }), withParams('e1'));

    expect(response.status).toBe(400);
    expect(mockPrisma.eventContract.upsert).not.toHaveBeenCalled();
  });

  it('rejects FIXED without an amount', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    owns('e1', 'org-1');

    const response = await putContract(request({ body: { feeMode: 'FIXED' } }), withParams('e1'));

    expect(response.status).toBe(400);
    expect(mockPrisma.eventContract.upsert).not.toHaveBeenCalled();
  });

  it('computes NO fee while storing the contract (settlement untouched)', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    owns('e1', 'org-1', { status: 'ON_SALE' });
    mockPrisma.eventContract.upsert.mockResolvedValue({ id: 'c1' });

    await putContract(
      request({ body: { feeMode: 'FIXED', fixedAmount: 50000 } }),
      withParams('e1')
    );

    expect(mockPrisma.eventSettlement.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.eventSettlement.create).not.toHaveBeenCalled();
    expect(mockPrisma.eventSettlement.findUnique).not.toHaveBeenCalled();
  });
});

describe('2.3 lifecycle route integration', () => {
  it('accepts a legal forward transition', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    owns('e1', 'org-1');
    mockPrisma.event.findUnique
      .mockResolvedValueOnce({ id: 'e1', organizerId: 'org-1', status: 'DRAFT' })
      .mockResolvedValueOnce({ id: 'e1', status: 'DRAFT' });
    mockPrisma.event.updateMany.mockResolvedValue({ count: 1 });

    const response = await transition(request({ body: { status: 'PUBLISHED' } }), withParams('e1'));

    expect(response.status).toBe(200);
    expect(mockPrisma.event.updateMany).toHaveBeenCalledWith({
      where: { id: 'e1', status: 'DRAFT' },
      data: { status: 'PUBLISHED' },
    });
  });

  it('answers 409 for a backward transition without writing', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    mockPrisma.event.findUnique
      .mockResolvedValueOnce({ id: 'e1', organizerId: 'org-1', status: 'CLOSED' })
      .mockResolvedValueOnce({ id: 'e1', status: 'CLOSED' });

    const response = await transition(request({ body: { status: 'ON_SALE' } }), withParams('e1'));

    expect(response.status).toBe(409);
    expect(mockPrisma.event.updateMany).not.toHaveBeenCalled();
  });

  it('refuses SETTLED on the generic transition route (settlement belongs to Phase 7)', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    mockPrisma.event.findUnique.mockResolvedValue({ id: 'e1', organizerId: 'org-1', status: 'CLOSED' });

    const response = await transition(request({ body: { status: 'SETTLED' } }), withParams('e1'));
    const body = await response.json();

    // `TransitionSchema` no longer accepts SETTLED: the CLOSED -> SETTLED move
    // is exclusive to the Phase 7 settlement endpoint (spec SET-1).
    expect(response.status).toBe(400);
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(mockPrisma.event.updateMany).not.toHaveBeenCalled();
    // ...and no settlement row is ever written by this route.
    expect(mockPrisma.eventSettlement.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.eventSettlement.create).not.toHaveBeenCalled();
  });
});

describe('2.5 per-instance isolation', () => {
  it('reads are always keyed by the organizer, never shared', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    mockPrisma.event.findUnique.mockResolvedValue({
      id: 'e1',
      organizerId: 'org-1',
      name: 'A',
      status: 'DRAFT',
    });

    await readEvent(request(), withParams('e1'));

    expect(mockPrisma.event.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'e1' } })
    );
  });

  it('never touches sibling events when writing one', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    owns('e1', 'org-1');
    mockPrisma.event.update.mockResolvedValue({ id: 'e1' });

    await updateEvent(request({ body: { name: 'Solo A' } }), withParams('e1'));

    const call = mockPrisma.event.update.mock.calls[0][0];
    // A write that could reach a sibling would need a filter without `id`.
    expect(call.where).toHaveProperty('id', 'e1');
    expect(Object.keys(call.where)).toEqual(['id']);
  });
});

describe('guard 403 mapping (design D8 contract, finding C)', () => {
  it('answers 403 FORBIDDEN when no organizer is selected', async () => {
    session(null);

    const response = await listEvents(request({ query: { organizerId: '' } }));
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.code).toBe('FORBIDDEN');
    expect(mockPrisma.event.findMany).not.toHaveBeenCalled();
  });

  it('answers 403 FORBIDDEN for a foreign organizer selection', async () => {
    session('club-1');
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: 'club-2' });

    const response = await listEvents(request());
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.code).toBe('FORBIDDEN');
    expect(mockPrisma.event.findMany).not.toHaveBeenCalled();
  });

  it('answers 403 FORBIDDEN on an event route while an unknown event stays 404', async () => {
    session(null);

    const missingOrganizer = await readEvent(request({ query: { organizerId: '' } }), withParams('e1'));
    expect(missingOrganizer.status).toBe(403);
    expect((await missingOrganizer.json()).code).toBe('FORBIDDEN');
    expect(mockPrisma.event.findUnique).not.toHaveBeenCalled();

    // Unknown/foreign EVENT: still a plain 404 (requireOwnedEvent), never a 403.
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    mockPrisma.event.findUnique.mockResolvedValue(null);

    const unknownEvent = await readEvent(request(), withParams('ghost'));
    expect(unknownEvent.status).toBe(404);
    expect((await unknownEvent.json()).code).toBe('NOT_FOUND');
  });
});

describe('2.2 event deletion (EMG-2 CRUD)', () => {
  /** Puts the guard past gate + session + ownership for event `id`. */
  function ownerScope(id: string, organizerId = 'org-1'): void {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    mockPrisma.event.findUnique.mockResolvedValue({ id, organizerId });
  }

  it('deletes an event with no orders (200, row gone)', async () => {
    ownerScope('e1');
    mockPrisma.eventOrder.count.mockResolvedValue(0);
    mockPrisma.event.delete.mockResolvedValue({ id: 'e1' });

    const response = await deleteEvent(request(), withParams('e1'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ deleted: true });
    expect(mockPrisma.eventOrder.count).toHaveBeenCalledWith({ where: { eventId: 'e1' } });
    expect(mockPrisma.event.delete).toHaveBeenCalledWith({ where: { id: 'e1' } });
  });

  it('refuses an event that sold tickets with 409 EVENT_HAS_ORDERS and deletes nothing', async () => {
    ownerScope('e1');
    mockPrisma.eventOrder.count.mockResolvedValue(3);

    const response = await deleteEvent(request(), withParams('e1'));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('EVENT_HAS_ORDERS');
    expect(body.details).toMatch(/vendieron entradas/i);
    expect(mockPrisma.event.delete).not.toHaveBeenCalled();
    expect(mockPrisma.event.deleteMany).not.toHaveBeenCalled();
  });

  it('maps a foreign-key block to a clear 409 without leaking the raw Prisma error', async () => {
    ownerScope('e1');
    mockPrisma.eventOrder.count.mockResolvedValue(0);
    mockPrisma.event.delete.mockRejectedValue(
      Object.assign(
        new Error(
          'Failed to delete the record because it is referenced by a foreign key constraint on "EventStaff"'
        ),
        { code: 'P2003' }
      )
    );

    const response = await deleteEvent(request(), withParams('e1'));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('EVENT_HAS_DEPENDENCIES');
    expect(body.details).toMatch(/dependientes/i);
    // No raw constraint/implementation detail reaches the operator.
    expect(JSON.stringify(body)).not.toMatch(/foreign key|P2003|EventStaff|prisma/i);
  });

  it('answers 404 for a foreign event and deletes nothing', async () => {
    ownerScope('e1', 'org-2');

    const response = await deleteEvent(request(), withParams('e1'));

    expect(response.status).toBe(404);
    expect(mockPrisma.eventOrder.count).not.toHaveBeenCalled();
    expect(mockPrisma.event.delete).not.toHaveBeenCalled();
  });

  it('answers a plain 404 while the gate is off, before touching anything', async () => {
    ownerScope('e1');
    mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'false' });

    const response = await deleteEvent(request(), withParams('e1'));
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body.code).toBe('NOT_FOUND');
    expect(mockPrisma.eventOrder.count).not.toHaveBeenCalled();
    expect(mockPrisma.event.delete).not.toHaveBeenCalled();
  });
});
