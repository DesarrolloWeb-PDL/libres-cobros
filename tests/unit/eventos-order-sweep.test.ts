import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NextRequest } from 'next/server';

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    eventOrder: { findMany: vi.fn(), updateMany: vi.fn() },
    eventTicketType: { updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));

import {
  sweepExpiredPendingOrders,
  pendingOrderTtlMinutes,
  DEFAULT_PENDING_ORDER_TTL_MINUTES,
} from '@/lib/eventos/order-sweep';
import { GET as sweepRoute } from '@/app/api/cron/eventos/pending-orders/route';

interface OrderRow {
  id: string;
  status: 'PENDING' | 'PAID' | 'CANCELLED';
  createdAt: Date;
  items: Array<{ ticketTypeId: string | null; qty: number }>;
}

interface TypeRow {
  id: string;
  remaining: number;
}

let orders: OrderRow[] = [];
let ticketTypes: TypeRow[] = [];

const NOW = new Date('2026-12-08T12:00:00.000Z');
const MINUTE = 60 * 1000;

function seedPendingOrder(minutesOld: number, items: OrderRow['items'], id = 'order-1'): OrderRow {
  const order: OrderRow = {
    id,
    status: 'PENDING',
    createdAt: new Date(NOW.getTime() - minutesOld * MINUTE),
    items,
  };
  orders.push(order);
  return order;
}

function seedType(id: string, remaining: number): TypeRow {
  const type: TypeRow = { id, remaining };
  ticketTypes.push(type);
  return type;
}

function cronRequest(authorization?: string): NextRequest {
  const url = new URL('http://localhost/api/cron/eventos/pending-orders');
  return {
    cookies: { get: () => undefined },
    nextUrl: url,
    headers: { get: (name: string) => (name.toLowerCase() === 'authorization' ? authorization ?? null : null) },
    json: async () => ({}),
    text: async () => '',
  } as unknown as NextRequest;
}

beforeEach(() => {
  for (const value of Object.values(mockPrisma)) {
    if (typeof value !== 'object' || value === null) continue;
    for (const fn of Object.values(value)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  // The reset loop skips functions — reset `$transaction` explicitly.
  mockPrisma.$transaction.mockReset();
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn(mockPrisma)
  );

  orders = [];
  ticketTypes = [];

  // Query shape IS the "live hold untouched" guarantee: the filter only ever
  // sees PENDING rows older than the cutoff.
  mockPrisma.eventOrder.findMany.mockImplementation(
    async ({ where }: { where: { status: string; createdAt: { lt: Date } } }) =>
      orders.filter(
        (order) => order.status === where.status && order.createdAt < where.createdAt.lt
      )
  );
  mockPrisma.eventOrder.updateMany.mockImplementation(
    async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const order = orders.find(
        (candidate) =>
          candidate.id === where.id &&
          (where.status === undefined || candidate.status === where.status)
      );
      if (!order) return { count: 0 };
      Object.assign(order, data);
      return { count: 1 };
    }
  );
  // `release()` from stock.ts: row existence only (NO gte guard) + increment.
  mockPrisma.eventTicketType.updateMany.mockImplementation(
    async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const type = ticketTypes.find((candidate) => candidate.id === where.id);
      if (!type) return { count: 0 };
      const move = data.remaining as { increment?: number };
      type.remaining += move.increment ?? 0;
      return { count: 1 };
    }
  );

  process.env.CRON_SECRET = 'cron-secret-xyz';
  delete process.env.EVENTS_PENDING_ORDER_TTL_MINUTES;
});

afterEach(() => {
  delete process.env.EVENTS_PENDING_ORDER_TTL_MINUTES;
});

describe('4.8 TTL configuration (design open question, documented default)', () => {
  it('defaults to 30 minutes when unset', () => {
    delete process.env.EVENTS_PENDING_ORDER_TTL_MINUTES;
    expect(pendingOrderTtlMinutes()).toBe(DEFAULT_PENDING_ORDER_TTL_MINUTES);
    expect(DEFAULT_PENDING_ORDER_TTL_MINUTES).toBe(30);
  });

  it('honours a valid configured value', () => {
    expect(pendingOrderTtlMinutes({ EVENTS_PENDING_ORDER_TTL_MINUTES: '5' })).toBe(5);
  });

  it('falls back to the default for invalid values instead of stopping the sweep', () => {
    const env = (value: string) => ({ EVENTS_PENDING_ORDER_TTL_MINUTES: value });
    expect(pendingOrderTtlMinutes(env('abc'))).toBe(DEFAULT_PENDING_ORDER_TTL_MINUTES);
    expect(pendingOrderTtlMinutes(env('0'))).toBe(DEFAULT_PENDING_ORDER_TTL_MINUTES);
    expect(pendingOrderTtlMinutes(env('-10'))).toBe(DEFAULT_PENDING_ORDER_TTL_MINUTES);
    expect(pendingOrderTtlMinutes(env('999999'))).toBe(DEFAULT_PENDING_ORDER_TTL_MINUTES);
    expect(pendingOrderTtlMinutes(env(''))).toBe(DEFAULT_PENDING_ORDER_TTL_MINUTES);
  });
});

describe('4.8 lazy TTL sweep (task 4.8 / spec TIC-1 / design diagram 1)', () => {
  it('returns the held units of an EXPIRED pending order and cancels it', async () => {
    const expired = seedPendingOrder(60, [{ ticketTypeId: 'tt-1', qty: 2 }]);
    const type = seedType('tt-1', 8);

    const result = await sweepExpiredPendingOrders(NOW);

    expect(result).toEqual({ scanned: 1, cancelled: 1, released: 1, ttlMinutes: 30 });
    expect(expired.status).toBe('CANCELLED');
    expect(type.remaining).toBe(10); // 8 + 2, produced by the guarded increment

    // Every `remaining` write goes through the stock helper's shape: a bare
    // increment on row existence — never a `set`, never app-side arithmetic.
    expect(mockPrisma.eventTicketType.updateMany).toHaveBeenCalledWith({
      where: { id: 'tt-1' },
      data: { remaining: { increment: 2 } },
    });
    const [args] = mockPrisma.eventTicketType.updateMany.mock.calls[0];
    expect(args.data.remaining).not.toHaveProperty('set');
  });

  it('NEVER touches a live (not-yet-expired) hold', async () => {
    const live = seedPendingOrder(5, [{ ticketTypeId: 'tt-1', qty: 2 }], 'order-live');
    const type = seedType('tt-1', 8);

    const result = await sweepExpiredPendingOrders(NOW);

    expect(result.scanned).toBe(0);
    expect(result.cancelled).toBe(0);
    expect(result.released).toBe(0);
    expect(live.status).toBe('PENDING'); // untouched
    expect(type.remaining).toBe(8); // untouched
    expect(mockPrisma.eventTicketType.updateMany).not.toHaveBeenCalled();

    // The exclusion is in the QUERY, not in post-filtering.
    expect(mockPrisma.eventOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'PENDING', createdAt: { lt: new Date(NOW.getTime() - 30 * MINUTE) } },
      })
    );
  });

  it('is idempotent: a second run finds nothing and never double-releases', async () => {
    seedPendingOrder(60, [{ ticketTypeId: 'tt-1', qty: 2 }]);
    const type = seedType('tt-1', 8);

    const first = await sweepExpiredPendingOrders(NOW);
    const second = await sweepExpiredPendingOrders(NOW);

    expect(first.released).toBe(1);
    expect(second).toEqual({ scanned: 0, cancelled: 0, released: 0, ttlMinutes: 30 });
    expect(type.remaining).toBe(10); // released exactly once
  });

  it('releases nothing when a concurrent run already claimed the order', async () => {
    seedPendingOrder(60, [{ ticketTypeId: 'tt-1', qty: 2 }]);
    const type = seedType('tt-1', 8);
    // Someone else flipped the row between our read and our claim.
    mockPrisma.eventOrder.updateMany.mockResolvedValue({ count: 0 });

    const result = await sweepExpiredPendingOrders(NOW);

    expect(result.scanned).toBe(1);
    expect(result.cancelled).toBe(0);
    expect(result.released).toBe(0);
    expect(type.remaining).toBe(8); // NOT released twice
    expect(mockPrisma.eventTicketType.updateMany).not.toHaveBeenCalled();
  });

  it('ignores PAID orders and product-only items', async () => {
    orders.push({
      id: 'order-paid',
      status: 'PAID',
      createdAt: new Date(NOW.getTime() - 60 * MINUTE),
      items: [{ ticketTypeId: 'tt-1', qty: 2 }],
    });
    seedPendingOrder(60, [{ ticketTypeId: null, qty: 3 }], 'order-product');
    const type = seedType('tt-1', 8);

    const result = await sweepExpiredPendingOrders(NOW);

    // PAID is filtered out by the query; the product-only PENDING order is
    // claimed but has no ticket hold to return (its pools are cantina's).
    expect(result.scanned).toBe(1);
    expect(result.cancelled).toBe(1);
    expect(result.released).toBe(0);
    expect(type.remaining).toBe(8);
    expect(mockPrisma.eventTicketType.updateMany).not.toHaveBeenCalled();
    expect(orders.find((order) => order.id === 'order-paid')?.status).toBe('PAID');
  });

  it('honours a configured TTL when selecting expired orders', async () => {
    process.env.EVENTS_PENDING_ORDER_TTL_MINUTES = '5';
    seedPendingOrder(10, [{ ticketTypeId: 'tt-1', qty: 1 }], 'order-10min');
    seedType('tt-1', 8);

    const result = await sweepExpiredPendingOrders(NOW);

    expect(result.ttlMinutes).toBe(5);
    expect(result.scanned).toBe(1); // 10 min old > 5 min TTL
    expect(mockPrisma.eventOrder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'PENDING', createdAt: { lt: new Date(NOW.getTime() - 5 * MINUTE) } },
      })
    );
  });
});

describe('4.8 cron route protection (authorizeCron)', () => {
  it('rejects an invocation without the cron secret', async () => {
    const noSecret = await sweepRoute(cronRequest());
    const wrongSecret = await sweepRoute(cronRequest('Bearer wrong'));

    expect(noSecret.status).toBe(401);
    expect(wrongSecret.status).toBe(401);
    expect(mockPrisma.eventOrder.findMany).not.toHaveBeenCalled();
  });

  it('runs the sweep when the cron secret matches', async () => {
    seedPendingOrder(60, [{ ticketTypeId: 'tt-1', qty: 1 }]);
    seedType('tt-1', 9);

    const response = await sweepRoute(cronRequest('Bearer cron-secret-xyz'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.sweep).toEqual({ scanned: 1, cancelled: 1, released: 1, ttlMinutes: 30 });
  });

  it('fails closed when CRON_SECRET is not configured', async () => {
    delete process.env.CRON_SECRET;

    const response = await sweepRoute(cronRequest('Bearer anything'));

    expect(response.status).toBe(401);
    expect(mockPrisma.eventOrder.findMany).not.toHaveBeenCalled();
  });
});
