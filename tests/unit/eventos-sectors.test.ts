import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const { mockPrisma, mockGetServerSession, mockCookies } = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: { findFirst: vi.fn() },
    eventOrganizer: { findUnique: vi.fn() },
    event: { findUnique: vi.fn() },
    eventSector: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    eventSeatHold: {
      count: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    eventTicket: { count: vi.fn() },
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
  GET as listSectors,
  POST as createSector,
  PATCH as updateSector,
  DELETE as deleteSector,
} from '@/app/api/eventos/[id]/sectors/route';
import {
  DEFAULT_SEAT_HOLD_TTL_MINUTES,
  confirmSeatHold,
  placeSeatHold,
  releaseExpiredSeatHolds,
  seatHoldTtlMinutes,
} from '@/lib/eventos/seat-holds';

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

/** In-memory stand-in for the `EventSector` rows of ALL events. */
interface SectorRow {
  id: string;
  eventId: string;
  name: string;
  kind: string;
  capacity: number;
  occupied: number;
}

/** In-memory stand-in for the `EventSeatHold` rows. */
interface HoldRow {
  id: string;
  eventId: string;
  sectorId: string;
  qty: number;
  expiresAt: Date;
  createdAt: Date;
}

let sectors: SectorRow[] = [];
let holds: HoldRow[] = [];
let sectorSeq = 0;
let holdSeq = 0;

/** Mirrors the WHERE shapes the sector helpers build (guards + scoping). */
function sectorMatches(row: SectorRow, where: Record<string, unknown>): boolean {
  if (typeof where.id === 'string' && row.id !== where.id) return false;
  if (typeof where.eventId === 'string' && row.eventId !== where.eventId) return false;
  return true;
}

function holdMatches(hold: HoldRow, where: Record<string, unknown>): boolean {
  if (typeof where.id === 'string' && hold.id !== where.id) return false;
  if (typeof where.eventId === 'string' && hold.eventId !== where.eventId) return false;
  if (typeof where.sectorId === 'string' && hold.sectorId !== where.sectorId) return false;
  const expiry = where.expiresAt as { lt?: Date; gt?: Date } | undefined;
  if (expiry?.lt && !(hold.expiresAt < expiry.lt)) return false;
  if (expiry?.gt && !(hold.expiresAt > expiry.gt)) return false;
  return true;
}

/**
 * Installs DB-like delegates for BOTH tables: the conditional guards
 * (capacity CAS, `occupied` lte/gte bounds, expiry filters) are evaluated
 * against the stored rows, exactly as the database would.
 */
function installStore(): void {
  mockPrisma.eventSector.findFirst.mockImplementation(
    async (args: { where: Record<string, unknown> }) => {
      const found = sectors.find((row) => sectorMatches(row, args.where));
      return found ? { ...found } : null;
    }
  );

  mockPrisma.eventSector.findMany.mockImplementation(
    async (args: { where: Record<string, unknown> }) =>
      sectors
        .filter((row) => sectorMatches(row, args.where))
        .map((row) => ({ ...row }))
  );

  mockPrisma.eventSector.create.mockImplementation(
    async (args: { data: Record<string, unknown> }) => {
      const row = { id: `s-${++sectorSeq}`, ...args.data } as unknown as SectorRow;
      sectors.push(row);
      return { ...row };
    }
  );

  mockPrisma.eventSector.updateMany.mockImplementation(
    async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const row = sectors.find((candidate) => sectorMatches(candidate, args.where));
      if (!row) return { count: 0 };
      // Compare-and-set on capacity (occupy path): a stale read matches nothing.
      if (args.where.capacity !== undefined && args.where.capacity !== row.capacity) {
        return { count: 0 };
      }
      const guard = args.where.occupied;
      if (typeof guard === 'object' && guard !== null) {
        const { lte, gte } = guard as { lte?: number; gte?: number };
        if (typeof lte === 'number' && row.occupied > lte) return { count: 0 };
        if (typeof gte === 'number' && row.occupied < gte) return { count: 0 };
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

  mockPrisma.eventSector.deleteMany.mockImplementation(
    async (args: { where: Record<string, unknown> }) => {
      const before = sectors.length;
      sectors = sectors.filter((row) => !sectorMatches(row, args.where));
      return { count: before - sectors.length };
    }
  );

  mockPrisma.eventSeatHold.count.mockImplementation(
    async (args: { where: Record<string, unknown> }) =>
      holds.filter((hold) => holdMatches(hold, args.where)).length
  );

  mockPrisma.eventSeatHold.findMany.mockImplementation(
    async (args: { where: Record<string, unknown> }) =>
      holds.filter((hold) => holdMatches(hold, args.where)).map((hold) => ({ ...hold }))
  );

  mockPrisma.eventSeatHold.findFirst.mockImplementation(
    async (args: { where: Record<string, unknown> }) => {
      const found = holds.find((hold) => holdMatches(hold, args.where));
      return found ? { ...found } : null;
    }
  );

  mockPrisma.eventSeatHold.create.mockImplementation(
    async (args: { data: Record<string, unknown> }) => {
      const hold = {
        id: `h-${++holdSeq}`,
        createdAt: new Date(),
        ...args.data,
      } as unknown as HoldRow;
      holds.push(hold);
      return { ...hold };
    }
  );

  mockPrisma.eventSeatHold.deleteMany.mockImplementation(
    async (args: { where: Record<string, unknown> }) => {
      const kept = holds.filter((hold) => !holdMatches(hold, args.where));
      const count = holds.length - kept.length;
      holds = kept;
      return { count };
    }
  );
}

function seedSector(partial: Partial<SectorRow> = {}): SectorRow {
  const row: SectorRow = {
    id: 's-1',
    eventId: 'e1',
    name: 'Mesa 1',
    kind: 'TABLE',
    capacity: 8,
    occupied: 0,
    ...partial,
  };
  sectors.push(row);
  return row;
}

function seedHold(partial: Partial<HoldRow> = {}): HoldRow {
  const hold: HoldRow = {
    id: `h-${++holdSeq}`,
    eventId: 'e1',
    sectorId: 's-1',
    qty: 1,
    expiresAt: new Date('2026-06-01T12:00:00.000Z'),
    createdAt: new Date('2026-06-01T11:50:00.000Z'),
    ...partial,
  };
  holds.push(hold);
  return hold;
}

/** Deterministic clock for the hold tests. */
const T0 = new Date('2026-06-01T12:00:00.000Z');

beforeEach(() => {
  for (const value of Object.values(mockPrisma)) {
    if (typeof value !== 'object' || value === null) continue;
    for (const fn of Object.values(value)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  mockPrisma.$transaction.mockReset();
  // Commits on a normal return, restores BOTH tables when the callback throws
  // — which is how the real transaction must behave for rollback tests.
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
    const sectorSnapshot = sectors.map((row) => ({ ...row }));
    const holdSnapshot = holds.map((hold) => ({ ...hold }));
    try {
      return await fn(mockPrisma);
    } catch (error) {
      sectors = sectorSnapshot;
      holds = holdSnapshot;
      throw error;
    }
  });
  // Defaults: no holds and no tickets reference a sector yet.
  mockPrisma.eventSeatHold.count.mockResolvedValue(0);
  mockPrisma.eventTicket.count.mockResolvedValue(0);
  sectors = [];
  holds = [];
  sectorSeq = 0;
  holdSeq = 0;

  mockGetServerSession.mockReset();
  mockCookies.mockReset();
  mockCookies.mockResolvedValue({ get: () => undefined });
  mockGetServerSession.mockResolvedValue({ user: { id: 'admin-1', institutionId: null } });
  gateOn();
  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
  // Deterministic TTL: the documented default must win over any shell env.
  delete process.env.EVENTS_SEAT_HOLD_TTL_MINUTES;
});

describe('5.1 sector layout ABM (spec SEC-1)', () => {
  it('stores a sector against the ROUTE event only, never the body', async () => {
    ownsEvent();
    installStore();

    const response = await createSector(
      request({ body: { name: 'Mesa 1', kind: 'TABLE', capacity: 8, eventId: 'e-other' } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    const written = mockPrisma.eventSector.create.mock.calls[0][0].data;
    expect(written.eventId).toBe('e1'); // from the ROUTE, not the body
    expect(written.kind).toBe('TABLE');
    expect(written.capacity).toBe(8);
    expect(written.occupied).toBe(0); // initialised from stock.ts at insert
    expect(sectors).toHaveLength(1);
    expect(sectors[0].eventId).toBe('e1');
  });

  it('adds a table to event A without touching the layout of event B (layouts never shared)', async () => {
    installStore();
    ownsEvent('e1');

    const created = await createSector(
      request({ body: { name: 'Mesa 1', kind: 'TABLE', capacity: 8 } }),
      withParams('e1')
    );
    expect(created.status).toBe(200);

    // Event B's layout is still empty.
    ownsEvent('e2');
    const response = await listSectors(request(), withParams('e2'));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toEqual([]);
    expect(sectors.filter((row) => row.eventId === 'e2')).toHaveLength(0);
    expect(sectors.filter((row) => row.eventId === 'e1')).toHaveLength(1);
  });

  it('lists only the sectors of the route event', async () => {
    installStore();
    seedSector({ id: 's-a', eventId: 'e1', name: 'Palco' });
    seedSector({ id: 's-b', eventId: 'e2', name: 'Otro evento' });
    ownsEvent();

    const response = await listSectors(request(), withParams('e1'));

    expect(response.status).toBe(200);
    expect(mockPrisma.eventSector.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: 'e1' } })
    );
    const body = await response.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].name).toBe('Palco');
  });

  it('validates create input before touching the database', async () => {
    ownsEvent();
    installStore();

    const badKind = await createSector(
      request({ body: { name: 'X', kind: 'VIP', capacity: 8 } }),
      withParams('e1')
    );
    const badCapacity = await createSector(
      request({ body: { name: 'X', kind: 'TABLE', capacity: 0 } }),
      withParams('e1')
    );
    const fractional = await createSector(
      request({ body: { name: 'X', kind: 'SECTOR', capacity: 8.5 } }),
      withParams('e1')
    );

    expect(badKind.status).toBe(400);
    expect(badCapacity.status).toBe(400);
    expect(fractional.status).toBe(400);
    expect(mockPrisma.eventSector.create).not.toHaveBeenCalled();
    expect(sectors).toHaveLength(0);
  });

  it('updates the name scoped to the route event', async () => {
    installStore();
    const current = seedSector({ id: 's-1', eventId: 'e1' });
    ownsEvent();

    const response = await updateSector(
      request({ query: { sectorId: 's-1' }, body: { name: 'Mesa 10' } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    expect(current.name).toBe('Mesa 10');
    expect(mockPrisma.eventSector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 's-1', eventId: 'e1' } })
    );
  });

  it('rejects a capacity edit below the current occupancy (409, capacity unchanged)', async () => {
    installStore();
    const current = seedSector({ id: 's-1', eventId: 'e1', capacity: 8, occupied: 7 });
    ownsEvent();

    const response = await updateSector(
      request({ query: { sectorId: 's-1' }, body: { capacity: 6 } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('CAPACITY_ADJUSTMENT_REJECTED');
    expect(body.error).not.toMatch(/occupied|P20/i);
    expect(current.capacity).toBe(8); // the scalar write never ran
    expect(current.occupied).toBe(7);
  });

  it('accepts a capacity edit that covers the occupancy', async () => {
    installStore();
    const current = seedSector({ id: 's-1', eventId: 'e1', capacity: 8, occupied: 7 });
    ownsEvent();

    const response = await updateSector(
      request({ query: { sectorId: 's-1' }, body: { capacity: 7 } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    expect(current.capacity).toBe(7);
    expect(current.occupied).toBe(7);
  });

  it('rejects PATCH and DELETE without sectorId and an empty update body', async () => {
    ownsEvent();
    installStore();

    const noId = await updateSector(request({ body: { name: 'X' } }), withParams('e1'));
    const empty = await updateSector(
      request({ query: { sectorId: 's-1' }, body: {} }),
      withParams('e1')
    );
    const noDeleteId = await deleteSector(request(), withParams('e1'));

    expect(noId.status).toBe(400);
    expect(empty.status).toBe(400);
    expect(noDeleteId.status).toBe(400);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventSector.deleteMany).not.toHaveBeenCalled();
  });

  it('answers 404 for a sector of another event', async () => {
    installStore();
    seedSector({ id: 's-b', eventId: 'e2' }); // belongs to event B
    ownsEvent('e1');

    const response = await updateSector(
      request({ query: { sectorId: 's-b' }, body: { name: 'Hack' } }),
      withParams('e1')
    );

    expect(response.status).toBe(404);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 403 FORBIDDEN (not 404) when no organizer is selected', async () => {
    installStore();
    const response = await listSectors(
      request({ query: { organizerId: '' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.code).toBe('FORBIDDEN');
    expect(mockPrisma.eventSector.findMany).not.toHaveBeenCalled();
  });

  it('answers a plain 404 while the feature gate is off', async () => {
    installStore();
    mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'false' });

    const response = await listSectors(request(), withParams('e1'));
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body.error).toBe('Not found');
    expect(mockPrisma.eventSector.findMany).not.toHaveBeenCalled();
  });

  it('refuses to delete a sector with active seat holds (409)', async () => {
    installStore();
    seedSector({ id: 's-1', eventId: 'e1', capacity: 8, occupied: 2 });
    seedHold({ sectorId: 's-1', qty: 2, expiresAt: new Date(T0.getTime() + 60_000) });
    ownsEvent();

    const response = await deleteSector(
      request({ query: { sectorId: 's-1' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('SECTOR_HAS_HOLDS');
    expect(mockPrisma.eventSector.deleteMany).not.toHaveBeenCalled();
    expect(sectors).toHaveLength(1);
  });

  it('refuses to delete a sector with issued tickets (409)', async () => {
    installStore();
    seedSector({ id: 's-1', eventId: 'e1' });
    mockPrisma.eventSeatHold.count.mockResolvedValue(0);
    mockPrisma.eventTicket.count.mockResolvedValue(3);
    ownsEvent();

    const response = await deleteSector(
      request({ query: { sectorId: 's-1' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('SECTOR_HAS_TICKETS');
    expect(mockPrisma.eventTicket.count).toHaveBeenCalledWith({
      where: { eventId: 'e1', sectorId: 's-1' },
    });
    expect(mockPrisma.eventSector.deleteMany).not.toHaveBeenCalled();
  });

  it('refuses to delete a sector whose occupancy comes from confirmed placements (409)', async () => {
    installStore();
    // A confirmed hold leaves `occupied` behind with no hold row and no ticket.
    seedSector({ id: 's-1', eventId: 'e1', capacity: 8, occupied: 1 });
    mockPrisma.eventSeatHold.count.mockResolvedValue(0);
    mockPrisma.eventTicket.count.mockResolvedValue(0);
    ownsEvent();

    const response = await deleteSector(
      request({ query: { sectorId: 's-1' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('SECTOR_OCCUPIED');
    expect(mockPrisma.eventSector.deleteMany).not.toHaveBeenCalled();
    expect(sectors).toHaveLength(1);
  });

  it('deletes an idle sector scoped to the route event', async () => {
    installStore();
    seedSector({ id: 's-1', eventId: 'e1' });
    seedSector({ id: 's-other', eventId: 'e2' });
    ownsEvent();

    const response = await deleteSector(
      request({ query: { sectorId: 's-1' } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toEqual({ deleted: true });
    expect(mockPrisma.eventSector.deleteMany).toHaveBeenCalledWith({
      where: { id: 's-1', eventId: 'e1' },
    });
    expect(sectors.map((row) => row.id)).toEqual(['s-other']); // B untouched
  });

  it('answers 404 when the sector does not exist', async () => {
    installStore();
    ownsEvent();

    const response = await deleteSector(
      request({ query: { sectorId: 'ghost' } }),
      withParams('e1')
    );

    expect(response.status).toBe(404);
    expect(mockPrisma.eventSector.deleteMany).not.toHaveBeenCalled();
  });

  it('maps the RESTRICT foreign-key race to the same clear 409', async () => {
    installStore();
    seedSector({ id: 's-1', eventId: 'e1' });
    // A hold landed between the count and the delete: `EventSeatHold.sectorId`
    // is RESTRICT, so the database refuses the delete.
    mockPrisma.eventSeatHold.count.mockResolvedValue(0);
    mockPrisma.eventSector.deleteMany.mockRejectedValue(
      Object.assign(new Error('Delete denied: foreign key constraint failed'), { code: 'P2003' })
    );
    ownsEvent();

    const response = await deleteSector(
      request({ query: { sectorId: 's-1' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('SECTOR_HAS_HOLDS');
    expect(body.error).not.toMatch(/foreign key|P2003/i);
  });
});

describe('5.3 seat hold lifecycle (spec SEC-3)', () => {
  it('places a hold in ONE transaction: occupies capacity and stamps expiresAt', async () => {
    installStore();
    const current = seedSector({ id: 's-1', eventId: 'e1', capacity: 8, occupied: 7 });

    const result = await placeSeatHold({ eventId: 'e1', sectorId: 's-1', qty: 1, now: T0 });

    expect(result.ok).toBe(true);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1); // occupy + insert, together
    expect(current.occupied).toBe(8); // spec: 7 -> 8
    expect(holds).toHaveLength(1);
    expect(holds[0].qty).toBe(1);
    expect(holds[0].expiresAt.getTime()).toBe(
      T0.getTime() + DEFAULT_SEAT_HOLD_TTL_MINUTES * 60_000
    );
  });

  it('rejects a placement beyond capacity: no hold row, occupancy unchanged', async () => {
    installStore();
    const current = seedSector({ id: 's-1', eventId: 'e1', capacity: 8, occupied: 8 });

    const result = await placeSeatHold({ eventId: 'e1', sectorId: 's-1', qty: 1, now: T0 });

    expect(result).toEqual({ ok: false, reason: 'capacity' });
    expect(current.occupied).toBe(8);
    expect(holds).toHaveLength(0);
  });

  it('releases an expired hold beforehand so it cannot block a new buyer', async () => {
    installStore();
    // The table's ONLY free seat is held by an expired reservation.
    const current = seedSector({ id: 's-1', eventId: 'e1', capacity: 1, occupied: 1 });
    const expired = seedHold({ sectorId: 's-1', expiresAt: new Date(T0.getTime() - 60_000) });

    const result = await placeSeatHold({ eventId: 'e1', sectorId: 's-1', qty: 1, now: T0 });

    // The new reservation succeeded BECAUSE the expired hold was released first.
    expect(result.ok).toBe(true);
    expect(holds).toHaveLength(1);
    expect(holds.some((hold) => hold.id === expired.id)).toBe(false);
    expect(current.occupied).toBe(1); // released 1 -> 0, then held 0 -> 1
  });

  it('releases an expired hold and returns its seats to the pool', async () => {
    installStore();
    const current = seedSector({ id: 's-1', eventId: 'e1', capacity: 8, occupied: 2 });
    seedHold({ sectorId: 's-1', qty: 2, expiresAt: new Date(T0.getTime() - 1) });

    const released = await releaseExpiredSeatHolds({ eventId: 'e1', now: T0 });

    expect(released).toBe(1);
    expect(holds).toHaveLength(0);
    expect(current.occupied).toBe(0);
  });

  it('leaves a live hold untouched', async () => {
    installStore();
    const current = seedSector({ id: 's-1', eventId: 'e1', capacity: 8, occupied: 1 });
    seedHold({ sectorId: 's-1', expiresAt: new Date(T0.getTime() + 60_000) });

    const released = await releaseExpiredSeatHolds({ eventId: 'e1', now: T0 });

    expect(released).toBe(0);
    expect(holds).toHaveLength(1);
    expect(current.occupied).toBe(1);
  });

  it('confirms an active hold and the placement survives TTL expiry', async () => {
    installStore();
    const current = seedSector({ id: 's-1', eventId: 'e1', capacity: 8, occupied: 1 });
    const hold = seedHold({ sectorId: 's-1', expiresAt: new Date(T0.getTime() + 60_000) });

    const outcome = await confirmSeatHold({
      holdId: hold.id,
      eventId: 'e1',
      sectorId: 's-1',
      now: T0, // inside the TTL
    });

    expect(outcome).toBe('confirmed');
    expect(holds).toHaveLength(0); // the hold row is GONE
    expect(current.occupied).toBe(1); // ...but the placement stays occupied

    // The sweep runs after the original TTL: a confirmed hold must not be
    // released by expiry.
    const released = await releaseExpiredSeatHolds({
      eventId: 'e1',
      now: new Date(T0.getTime() + DEFAULT_SEAT_HOLD_TTL_MINUTES * 60_000 + 1),
    });

    expect(released).toBe(0);
    expect(current.occupied).toBe(1);
  });

  it('refuses to confirm an expired hold', async () => {
    installStore();
    const current = seedSector({ id: 's-1', eventId: 'e1', capacity: 8, occupied: 1 });
    const hold = seedHold({ sectorId: 's-1', expiresAt: new Date(T0.getTime() - 1) });

    const outcome = await confirmSeatHold({
      holdId: hold.id,
      eventId: 'e1',
      sectorId: 's-1',
      now: T0,
    });

    expect(outcome).toBe('unavailable');
    expect(holds).toHaveLength(1); // still pending lazy release
    expect(current.occupied).toBe(1);
  });

  it('reports a hold of another event as missing', async () => {
    installStore();
    const hold = seedHold({ sectorId: 's-1', eventId: 'e2' });

    const outcome = await confirmSeatHold({
      holdId: hold.id,
      eventId: 'e1', // scoping: event A can never confirm event B's hold
      sectorId: 's-1',
      now: T0,
    });

    expect(outcome).toBe('missing');
    expect(holds).toHaveLength(1);
  });

  it('returns capacity exactly once when two sweeps race for the same expired hold', async () => {
    installStore();
    const current = seedSector({ id: 's-1', eventId: 'e1', capacity: 8, occupied: 1 });
    seedHold({ sectorId: 's-1', qty: 1, expiresAt: new Date(T0.getTime() - 1) });

    const [first, second] = await Promise.all([
      releaseExpiredSeatHolds({ eventId: 'e1', now: T0 }),
      releaseExpiredSeatHolds({ eventId: 'e1', now: T0 }),
    ]);

    expect(first + second).toBe(1); // the conditional delete claimed it once
    expect(holds).toHaveLength(0);
    expect(current.occupied).toBe(0); // never -1
  });

  it('occupies, holds and releases qty atomically (a hold of 3 moves 3 seats)', async () => {
    installStore();
    const current = seedSector({ id: 's-1', eventId: 'e1', capacity: 8, occupied: 5 });

    const placed = await placeSeatHold({ eventId: 'e1', sectorId: 's-1', qty: 3, now: T0 });

    expect(placed.ok).toBe(true);
    expect(current.occupied).toBe(8);
    expect(holds[0].qty).toBe(3);

    const released = await releaseExpiredSeatHolds({
      eventId: 'e1',
      now: new Date(T0.getTime() + DEFAULT_SEAT_HOLD_TTL_MINUTES * 60_000 + 1),
    });

    expect(released).toBe(1);
    expect(current.occupied).toBe(5); // exactly 3 back — never a partial release
  });

  it('cannot place against a sector of another event', async () => {
    installStore();
    seedSector({ id: 's-b', eventId: 'e2' }); // event B's layout row

    const result = await placeSeatHold({ eventId: 'e1', sectorId: 's-b', qty: 1, now: T0 });

    expect(result).toEqual({ ok: false, reason: 'not_found' });
    expect(holds).toHaveLength(0);
  });

  it('uses a documented 10-minute default TTL and honours the env override', () => {
    expect(DEFAULT_SEAT_HOLD_TTL_MINUTES).toBe(10);
    expect(seatHoldTtlMinutes({})).toBe(10);
    expect(seatHoldTtlMinutes({ EVENTS_SEAT_HOLD_TTL_MINUTES: '30' })).toBe(30);
    // Invalid, absent or out-of-range values fall back to the default: a
    // misconfigured deployment must still release abandoned holds.
    expect(seatHoldTtlMinutes({ EVENTS_SEAT_HOLD_TTL_MINUTES: 'abc' })).toBe(10);
    expect(seatHoldTtlMinutes({ EVENTS_SEAT_HOLD_TTL_MINUTES: '0' })).toBe(10);
    expect(seatHoldTtlMinutes({ EVENTS_SEAT_HOLD_TTL_MINUTES: '100000' })).toBe(10);
  });
});
