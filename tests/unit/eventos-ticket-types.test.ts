import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { UNCAPPED_REMAINING } from '@/lib/eventos/stock';

const { mockPrisma, mockGetServerSession, mockCookies } = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: { findFirst: vi.fn() },
    eventOrganizer: { findUnique: vi.fn() },
    event: { findUnique: vi.fn() },
    eventTicketType: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    eventTicket: { count: vi.fn() },
    eventOrder: { count: vi.fn() },
    $transaction: vi.fn(),
  },
  mockGetServerSession: vi.fn(),
  mockCookies: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next-auth', () => ({ getServerSession: mockGetServerSession }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));

import {
  GET as listTypes,
  POST as createType,
  PATCH as updateType,
  DELETE as deleteType,
} from '@/app/api/eventos/[id]/ticket-types/route';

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

function ownsEvent(id = 'e1', organizerId = 'org-1'): void {
  mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: organizerId, clubId: null });
  mockPrisma.event.findUnique.mockResolvedValue({ id, organizerId });
}

/** In-memory stand-in for ONE ticket-type row, arbitrating like the database. */
interface TypeRow {
  id: string;
  eventId: string;
  name: string;
  kind: string;
  price: number;
  cap: number | null;
  perOrderLimit: number | null;
  remaining: number;
}

let row: TypeRow | null = null;

function installRow(partial: Partial<TypeRow> = {}): TypeRow {
  row = {
    id: 'tt-1',
    eventId: 'e1',
    name: 'General',
    kind: 'GENERAL',
    price: 1500.5,
    cap: 10,
    perOrderLimit: null,
    remaining: 10,
    ...partial,
  };
  const current = row;

  mockPrisma.eventTicketType.findFirst.mockImplementation(async () => ({ ...current }));

  mockPrisma.eventTicketType.updateMany.mockImplementation(
    async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      if (!row) return { count: 0 };
      if (args.where.id !== undefined && args.where.id !== row.id) return { count: 0 };
      if (args.where.eventId !== undefined && args.where.eventId !== row.eventId) return { count: 0 };
      // Compare-and-set on the cap: a stale base matches nothing.
      if ('cap' in args.where && (args.where.cap as number | null) !== row.cap) return { count: 0 };
      const guard = args.where.remaining;
      if (
        typeof guard === 'object' &&
        guard !== null &&
        typeof (guard as { gte?: unknown }).gte === 'number' &&
        row.remaining < (guard as { gte: number }).gte
      ) {
        return { count: 0 };
      }

      const target = row as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(args.data)) {
        if (typeof value === 'object' && value !== null) {
          const op = value as { decrement?: number; increment?: number };
          if (typeof op.decrement === 'number') target[key] = (target[key] as number) - op.decrement;
          else if (typeof op.increment === 'number')
            target[key] = (target[key] as number) + op.increment;
          else target[key] = value;
        } else {
          target[key] = value;
        }
      }
      return { count: 1 };
    }
  );

  return row;
}

beforeEach(() => {
  for (const value of Object.values(mockPrisma)) {
    if (typeof value !== 'object' || value === null) continue;
    for (const fn of Object.values(value)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  mockPrisma.$transaction.mockReset();
  // Commits on a normal return, restores the row when the callback throws —
  // which is how the real transaction must behave for the rollback tests.
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
    const snapshot = row ? { ...row } : null;
    try {
      return await fn(mockPrisma);
    } catch (error) {
      if (snapshot && row) Object.assign(row, snapshot);
      throw error;
    }
  });
  // Default: no live order references the type (finding A's second check).
  mockPrisma.eventOrder.count.mockResolvedValue(0);
  row = null;

  mockGetServerSession.mockReset();
  mockCookies.mockReset();
  mockCookies.mockResolvedValue({ get: () => undefined });
  mockGetServerSession.mockResolvedValue({ user: { id: 'admin-1', institutionId: null } });
  gateOn();
  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
});

describe('4.2 Decimal money in ticketing (spec TIC-2 / design D7)', () => {
  it('stores a price of 1500.50 exactly, through the wire and through JSON', async () => {
    ownsEvent();
    mockPrisma.eventTicketType.create.mockImplementation(async ({ data }) => ({
      id: 'tt-1',
      ...data,
      // Prisma returns Decimal instances for `Decimal` columns.
      price: new Prisma.Decimal(data.price),
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    }));

    const response = await createType(
      request({ body: { name: 'General', kind: 'GENERAL', price: 1500.5, cap: 10 } }),
      withParams('e1')
    );

    const written = mockPrisma.eventTicketType.create.mock.calls[0][0].data;
    expect(written.price).toBe(1500.5); // the parsed number reaches Prisma unmodified

    // Round-trip: stored Decimal -> served JSON -> reloaded Decimal.
    const body = await response.json();
    expect(body.data.price).toBe('1500.5'); // exact, no `1500.5000000000001` artefact
    const reloaded = new Prisma.Decimal(body.data.price);
    expect(reloaded.toFixed(2)).toBe('1500.50');
    expect(reloaded.equals('1500.50')).toBe(true);
  });

  it('sums three tickets exactly with no float drift', () => {
    const unit = new Prisma.Decimal('1500.50');
    const total = unit.add(unit).add(unit);

    expect(total.toFixed(2)).toBe('4501.50');
    expect(total.equals('4501.50')).toBe(true);

    // Why Decimal exists: binary floats drift on prices that are not dyadic.
    expect(new Prisma.Decimal('0.10').mul(3).toFixed(2)).toBe('0.30');
    expect(0.1 * 3).not.toBe(0.3); // 0.30000000000000004
  });

  it('declares no Float column anywhere in the Event* models', () => {
    const schema = readFileSync(path.join(process.cwd(), 'prisma', 'schema.prisma'), 'utf8');
    const models = [...schema.matchAll(/model\s+(Event\w*)\s*\{([^}]*)\}/g)];

    expect(models.length).toBeGreaterThanOrEqual(14);
    for (const [, name, body] of models) {
      expect(body, `model ${name} must not declare a Float column`).not.toMatch(/\bFloat\b/);
    }

    // ...and the ticketing money columns are Decimal.
    const ticketType = models.find(([, name]) => name === 'EventTicketType');
    expect(ticketType?.[2]).toMatch(/\bprice\s+Decimal\b/);
    const order = models.find(([, name]) => name === 'EventOrder');
    expect(order?.[2]).toMatch(/\btotal\s+Decimal\b/);
    const orderItem = models.find(([, name]) => name === 'EventOrderItem');
    expect(orderItem?.[2]).toMatch(/\bunitPrice\s+Decimal\b/);
  });
});

describe('4.1 ticket type ABM', () => {
  it('lists only the event types from the route', async () => {
    ownsEvent();
    mockPrisma.eventTicketType.findMany.mockResolvedValue([{ id: 'tt-1', name: 'General' }]);

    const response = await listTypes(request(), withParams('e1'));

    expect(response.status).toBe(200);
    expect(mockPrisma.eventTicketType.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: 'e1' } })
    );
    const body = await response.json();
    expect(body.data).toHaveLength(1);
  });

  it('initialises the pool from cap at insert', async () => {
    ownsEvent();
    mockPrisma.eventTicketType.create.mockResolvedValue({ id: 'tt-1' });

    const response = await createType(
      request({ body: { name: 'General', kind: 'GENERAL', price: 1000, cap: 10 } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    const written = mockPrisma.eventTicketType.create.mock.calls[0][0].data;
    expect(written.remaining).toBe(10);
    expect(written.cap).toBe(10);
    expect(written.eventId).toBe('e1'); // from the ROUTE, not the body
  });

  it('initialises the uncapped stand-in when cap is absent', async () => {
    ownsEvent();
    mockPrisma.eventTicketType.create.mockResolvedValue({ id: 'tt-1' });

    await createType(
      request({ body: { name: 'Libre', kind: 'GENERAL', price: 1000 } }),
      withParams('e1')
    );

    // Decision: TIC-1 makes the cap optional, the column is NOT NULL and the
    // specs have no "unlimited" concept — so an uncapped type gets the INT4
    // ceiling instead of 0 (which would make it silently unsellable).
    const written = mockPrisma.eventTicketType.create.mock.calls[0][0].data;
    expect(written.remaining).toBe(UNCAPPED_REMAINING);
    expect(written.cap).toBeNull();
  });

  it('rejects invalid input before touching the database', async () => {
    ownsEvent();

    const badKind = await createType(
      request({ body: { name: 'X', kind: 'VIP', price: 1000 } }),
      withParams('e1')
    );
    const badPrice = await createType(
      request({ body: { name: 'X', kind: 'GENERAL', price: -1 } }),
      withParams('e1')
    );
    const badCap = await createType(
      request({ body: { name: 'X', kind: 'GENERAL', price: 1000, cap: 0 } }),
      withParams('e1')
    );

    expect(badKind.status).toBe(400);
    expect(badPrice.status).toBe(400);
    expect(badCap.status).toBe(400);
    expect(mockPrisma.eventTicketType.create).not.toHaveBeenCalled();
  });

  it('maps the unique name violation to 409 TICKET_TYPE_EXISTS', async () => {
    ownsEvent();
    mockPrisma.eventTicketType.create.mockRejectedValue(
      Object.assign(new Error('Unique constraint failed on the fields: (`eventId`,`name`)'), {
        code: 'P2002',
      })
    );

    const response = await createType(
      request({ body: { name: 'General', kind: 'GENERAL', price: 1000, cap: 10 } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('TICKET_TYPE_EXISTS');
    expect(body.error).not.toMatch(/unique constraint|P2002/i);
  });

  it('scopes PATCH and DELETE to the event in the ROUTE', async () => {
    ownsEvent();
    installRow({ cap: 10, remaining: 10 });
    mockPrisma.eventTicket.count.mockResolvedValue(0);
    mockPrisma.eventTicketType.deleteMany.mockResolvedValue({ count: 1 });

    await updateType(
      request({ query: { ticketTypeId: 'tt-1' }, body: { price: 500, eventId: 'e-other' } }),
      withParams('e1')
    );
    expect(mockPrisma.eventTicketType.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ eventId: 'e1' }) })
    );

    await deleteType(
      request({ query: { ticketTypeId: 'tt-1', eventId: 'e-other' } }),
      withParams('e1')
    );
    expect(mockPrisma.eventTicket.count).toHaveBeenCalledWith({
      where: { ticketTypeId: 'tt-1', eventId: 'e1' },
    });
    expect(mockPrisma.eventTicketType.deleteMany).toHaveBeenCalledWith({
      where: { id: 'tt-1', eventId: 'e1' },
    });
  });

  it('rejects a PATCH without ticketTypeId and one with an empty body', async () => {
    ownsEvent();

    const noId = await updateType(request({ body: { price: 1 } }), withParams('e1'));
    expect(noId.status).toBe(400);

    const empty = await updateType(
      request({ query: { ticketTypeId: 'tt-1' }, body: {} }),
      withParams('e1')
    );
    expect(empty.status).toBe(400);
    expect(mockPrisma.eventTicketType.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 404 for a ticket type of another event', async () => {
    ownsEvent();
    mockPrisma.eventTicketType.findFirst.mockResolvedValue(null);

    const response = await updateType(
      request({ query: { ticketTypeId: 'tt-of-e2' }, body: { price: 1 } }),
      withParams('e1')
    );

    expect(response.status).toBe(404);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 403 FORBIDDEN (not 404) when no organizer is selected', async () => {
    // Guard contract (finding C): a missing organizer is a 403, while an
    // unknown/foreign EVENT stays a plain 404.
    const response = await listTypes(
      request({ query: { organizerId: '' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.code).toBe('FORBIDDEN');
    expect(mockPrisma.eventTicketType.findMany).not.toHaveBeenCalled();
  });
});

describe('4.1 cap changes move the pool through the stock helper', () => {
  it('reduces remaining by the cap delta, never by arithmetic on the value', async () => {
    ownsEvent();
    const current = installRow({ cap: 10, remaining: 10 });

    const response = await updateType(
      request({ query: { ticketTypeId: 'tt-1' }, body: { cap: 4 } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    expect(current.cap).toBe(4);
    expect(current.remaining).toBe(4);

    // The pool move is a guarded decrement, not a computed "new value".
    const adjust = mockPrisma.eventTicketType.updateMany.mock.calls.find(
      ([args]) => 'remaining' in args.data
    );
    expect(adjust?.[0]).toEqual({
      where: { id: 'tt-1', remaining: { gte: 6 } },
      data: { remaining: { decrement: 6 } },
    });
    const written = adjust?.[0].data.remaining as Record<string, unknown>;
    expect(written).not.toHaveProperty('set');
  });

  it('returns units through release when the cap grows (no gte on a release)', async () => {
    ownsEvent();
    const current = installRow({ cap: 4, remaining: 4 });

    const response = await updateType(
      request({ query: { ticketTypeId: 'tt-1' }, body: { cap: 9 } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    expect(current.cap).toBe(9);
    expect(current.remaining).toBe(9);

    const adjust = mockPrisma.eventTicketType.updateMany.mock.calls.find(
      ([args]) => 'remaining' in args.data
    );
    expect(adjust?.[0].where).toEqual({ id: 'tt-1' }); // row existence only
    expect(adjust?.[0].data).toEqual({ remaining: { increment: 5 } });
  });

  it('rejects a cap below what is already committed (409, cap untouched)', async () => {
    ownsEvent();
    const current = installRow({ cap: 5, remaining: 3 }); // 2 units already held

    const response = await updateType(
      request({ query: { ticketTypeId: 'tt-1' }, body: { cap: 1 } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('CAP_ADJUSTMENT_REJECTED');
    expect(current.cap).toBe(5); // the scalar write never ran
    expect(current.remaining).toBe(3); // and the guard moved nothing
  });

  it('restores the uncapped stand-in when the cap is removed', async () => {
    ownsEvent();
    const current = installRow({ cap: 5, remaining: 5 });

    const response = await updateType(
      request({ query: { ticketTypeId: 'tt-1' }, body: { cap: null } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    expect(current.cap).toBeNull();
    expect(current.remaining).toBe(UNCAPPED_REMAINING);
  });

  it('reserves down to cap minus held when a cap is added to an uncapped type', async () => {
    ownsEvent();
    // 7 units already sold from the uncapped pool.
    const current = installRow({ cap: null, remaining: UNCAPPED_REMAINING - 7 });

    const response = await updateType(
      request({ query: { ticketTypeId: 'tt-1' }, body: { cap: 10 } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    expect(current.cap).toBe(10);
    expect(current.remaining).toBe(3); // 10 - 7, produced by the guarded decrement
  });

  it('rejects a new cap that cannot cover the units already held', async () => {
    ownsEvent();
    const current = installRow({ cap: null, remaining: UNCAPPED_REMAINING - 12 });

    const response = await updateType(
      request({ query: { ticketTypeId: 'tt-1' }, body: { cap: 10 } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('CAP_ADJUSTMENT_REJECTED');
    expect(current.cap).toBeNull();
    expect(current.remaining).toBe(UNCAPPED_REMAINING - 12);
  });

  it('never touches the pool for a name-only update', async () => {
    ownsEvent();
    const current = installRow({ cap: 10, remaining: 10 });

    const response = await updateType(
      request({ query: { ticketTypeId: 'tt-1' }, body: { name: 'VIP' } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    expect(current.name).toBe('VIP');
    expect(current.remaining).toBe(10);
    const poolWrites = mockPrisma.eventTicketType.updateMany.mock.calls.filter(
      ([args]) => 'remaining' in args.data
    );
    expect(poolWrites).toHaveLength(0);
  });

  it('rolls the pool move back when a concurrent edit changes the cap first', async () => {
    ownsEvent();
    const current = installRow({ cap: 7, remaining: 7 });
    // The row changed between our read and our write: we diffed from cap 10.
    mockPrisma.eventTicketType.findFirst.mockResolvedValueOnce({ id: 'tt-1', cap: 10 });

    const response = await updateType(
      request({ query: { ticketTypeId: 'tt-1' }, body: { cap: 4 } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('TICKET_TYPE_MODIFIED');
    expect(current.cap).toBe(7); // never the half-applied transition
    expect(current.remaining).toBe(7); // the decrement was rolled back
  });
});

describe('4.1 delete is refused while tickets exist', () => {
  it('answers 409 TICKET_TYPE_HAS_TICKETS without deleting', async () => {
    ownsEvent();
    mockPrisma.eventTicket.count.mockResolvedValue(3);

    const response = await deleteType(
      request({ query: { ticketTypeId: 'tt-1' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('TICKET_TYPE_HAS_TICKETS');
    expect(mockPrisma.eventTicketType.deleteMany).not.toHaveBeenCalled();
  });

  it('answers 409 TICKET_TYPE_HAS_ORDERS for a PENDING order that could still issue', async () => {
    ownsEvent();
    mockPrisma.eventTicket.count.mockResolvedValue(0);
    mockPrisma.eventOrder.count.mockResolvedValue(1);

    const response = await deleteType(
      request({ query: { ticketTypeId: 'tt-1' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('TICKET_TYPE_HAS_ORDERS');
    expect(body.details).toMatch(/órdenes/i);
    // ONE count, scoped to this event, matching only orders that could still
    // issue tickets: PENDING/CANCELLED, or PAID with zero issued tickets.
    expect(mockPrisma.eventOrder.count).toHaveBeenCalledWith({
      where: {
        eventId: 'e1',
        items: { some: { ticketTypeId: 'tt-1' } },
        OR: [
          { status: { in: ['PENDING', 'CANCELLED'] } },
          { status: 'PAID', tickets: { none: {} } },
        ],
      },
    });
    expect(mockPrisma.eventTicketType.deleteMany).not.toHaveBeenCalled();
  });

  it('answers 409 TICKET_TYPE_HAS_ORDERS for a CANCELLED order (a late capture can revive it)', async () => {
    ownsEvent();
    mockPrisma.eventTicket.count.mockResolvedValue(0);
    mockPrisma.eventOrder.count.mockResolvedValue(1);

    const response = await deleteType(
      request({ query: { ticketTypeId: 'tt-1' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('TICKET_TYPE_HAS_ORDERS');
    expect(mockPrisma.eventTicketType.deleteMany).not.toHaveBeenCalled();
  });

  it('keeps the issued-ticket check FIRST: a PAID order with tickets never reaches the order count', async () => {
    ownsEvent();
    mockPrisma.eventTicket.count.mockResolvedValue(2);

    const response = await deleteType(
      request({ query: { ticketTypeId: 'tt-1' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('TICKET_TYPE_HAS_TICKETS');
    expect(mockPrisma.eventOrder.count).not.toHaveBeenCalled();
    expect(mockPrisma.eventTicketType.deleteMany).not.toHaveBeenCalled();
  });

  it('answers 409 TICKET_TYPE_HAS_ORDERS for a PAID order with ZERO tickets (manual queue)', async () => {
    ownsEvent();
    mockPrisma.eventTicket.count.mockResolvedValue(0);
    mockPrisma.eventOrder.count.mockResolvedValue(1);

    const response = await deleteType(
      request({ query: { ticketTypeId: 'tt-1' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('TICKET_TYPE_HAS_ORDERS');
    expect(mockPrisma.eventTicketType.deleteMany).not.toHaveBeenCalled();
  });

  it('deletes a type that has no tickets', async () => {
    ownsEvent();
    mockPrisma.eventTicket.count.mockResolvedValue(0);
    mockPrisma.eventTicketType.deleteMany.mockResolvedValue({ count: 1 });

    const response = await deleteType(
      request({ query: { ticketTypeId: 'tt-1' } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toEqual({ deleted: true });
    expect(mockPrisma.eventTicketType.deleteMany).toHaveBeenCalledWith({
      where: { id: 'tt-1', eventId: 'e1' },
    });
  });

  it('answers 404 when the type does not exist', async () => {
    ownsEvent();
    mockPrisma.eventTicket.count.mockResolvedValue(0);
    mockPrisma.eventTicketType.deleteMany.mockResolvedValue({ count: 0 });

    const response = await deleteType(
      request({ query: { ticketTypeId: 'ghost' } }),
      withParams('e1')
    );

    expect(response.status).toBe(404);
  });

  it('maps the foreign-key race to the same clear 409', async () => {
    ownsEvent();
    mockPrisma.eventTicket.count.mockResolvedValue(0);
    mockPrisma.eventTicketType.deleteMany.mockRejectedValue(
      Object.assign(new Error('Delete denied: foreign key constraint failed'), { code: 'P2003' })
    );

    const response = await deleteType(
      request({ query: { ticketTypeId: 'tt-1' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('TICKET_TYPE_HAS_TICKETS');
    expect(body.error).not.toMatch(/foreign key|P2003/i);
  });

  it('rejects a delete without ticketTypeId', async () => {
    ownsEvent();

    const response = await deleteType(request(), withParams('e1'));

    expect(response.status).toBe(400);
    expect(mockPrisma.eventTicket.count).not.toHaveBeenCalled();
  });
});
