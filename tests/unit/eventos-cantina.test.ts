import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { StockConflictError, deliverProduct, initialProductStockData, sellProduct } from '@/lib/eventos/stock';

/**
 * Tasks 6.1 (CAN-1) + 6.2 (CAN-2 / design D4) — cantina catalog ABM and the
 * two-pool stock helpers.
 *
 * Unit layer (mocked Prisma): query scoping, error mapping, and the SHAPE of
 * every guarded statement. The mock product pool below reproduces how the
 * database arbitrates a conditional update — the `gte` predicate and the
 * move run in one statement against the stored value, so a second writer
 * sees the value the first one already moved.
 */
const { mockPrisma, mockGetServerSession, mockCookies } = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: { findFirst: vi.fn() },
    eventOrganizer: { findUnique: vi.fn() },
    event: { findUnique: vi.fn() },
    eventProduct: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    eventProductComponent: { count: vi.fn(), createMany: vi.fn() },
    eventOrderItem: { count: vi.fn() },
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
  DELETE as deleteProduct,
  GET as listProducts,
  PATCH as updateProduct,
  POST as createProduct,
} from '@/app/api/eventos/[id]/products/route';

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

function ownsEvent(organizerId = 'org-1'): void {
  mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: organizerId, clubId: null });
  // Echo the requested id: the real database answers with THAT event's row
  // (or null for an unknown one), which is what scopes the route.
  mockPrisma.event.findUnique.mockImplementation(
    async (args: { where: { id: string } }) =>
      args.where.id === 'unknown-event' ? null : { id: args.where.id, organizerId }
  );
}

/** In-memory stand-in for ONE product row, arbitrating like the database. */
interface ProductRow {
  id: string;
  eventId: string;
  name: string;
  price: number;
  stock: number;
  pendingDelivery: number;
}

let row: ProductRow | null = null;

function installRow(partial: Partial<ProductRow> = {}): ProductRow {
  row = {
    id: 'p-1',
    eventId: 'e1',
    name: 'Agua',
    price: 1500.5,
    stock: 5,
    pendingDelivery: 0,
    ...partial,
  };
  const current = row;

  mockPrisma.eventProduct.findFirst.mockImplementation(async (args: { where: Record<string, unknown> }) => {
    if (!current) return null;
    if (args.where.id !== undefined && args.where.id !== current.id) return null;
    if (args.where.eventId !== undefined && args.where.eventId !== current.eventId) return null;
    // Model the `include: { comboOf }` the route requests.
    return { ...current, comboOf: [] };
  });

  mockPrisma.eventProduct.updateMany.mockImplementation(
    async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      if (!current) return { count: 0 };
      if (args.where.id !== undefined && args.where.id !== current.id) return { count: 0 };
      if (args.where.eventId !== undefined && args.where.eventId !== current.eventId) return { count: 0 };
      Object.assign(current, args.data);
      return { count: 1 };
    }
  );

  mockPrisma.eventProduct.deleteMany.mockImplementation(
    async (args: { where: Record<string, unknown> }) => {
      if (!current) return { count: 0 };
      if (args.where.id !== current.id || args.where.eventId !== current.eventId) return { count: 0 };
      row = null;
      return { count: 1 };
    }
  );

  return current;
}

beforeEach(() => {
  for (const value of Object.values(mockPrisma)) {
    if (typeof value !== 'object' || value === null) continue;
    for (const fn of Object.values(value)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  mockPrisma.$transaction.mockReset();
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => unknown) =>
    fn(mockPrisma)
  );
  // Defaults: nothing referenced, nothing to refuse against.
  mockPrisma.eventProductComponent.count.mockResolvedValue(0);
  mockPrisma.eventProductComponent.createMany.mockResolvedValue({ count: 0 });
  mockPrisma.eventOrderItem.count.mockResolvedValue(0);
  row = null;

  mockGetServerSession.mockReset();
  mockCookies.mockReset();
  mockCookies.mockResolvedValue({ get: () => undefined });
  mockGetServerSession.mockResolvedValue({ user: { id: 'admin-1', institutionId: null } });
  gateOn();
  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
});

describe('6.1 product stored against its event only (spec "Product and combo catalog")', () => {
  it('creates the product with the ROUTE event, never the one in the body', async () => {
    ownsEvent();
    mockPrisma.eventProduct.create.mockImplementation(async ({ data }) => ({
      id: 'p-1',
      ...data,
      // Prisma returns Decimal instances for `Decimal` columns.
      price: new Prisma.Decimal(data.price),
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    }));

    const response = await createProduct(
      request({ body: { name: 'Agua', price: 1500.5, stock: 5, eventId: 'e-other' } }),
      withParams('e1')
    );

    const written = mockPrisma.eventProduct.create.mock.calls[0][0].data;
    // `eventId` comes from the ROUTE; the body's copy is stripped by zod.
    expect(written).toEqual({
      eventId: 'e1',
      name: 'Agua',
      price: 1500.5,
      // INSERT-time initialisation of the guarded pools, from stock.ts.
      stock: 5,
      pendingDelivery: 0,
    });
    expect(response.status).toBe(200);
  });

  it('lists only the route event products: event A product is invisible to event B', async () => {
    ownsEvent();
    const store: ProductRow[] = [
      { id: 'p-1', eventId: 'e1', name: 'Agua', price: 1000, stock: 5, pendingDelivery: 0 },
      { id: 'p-2', eventId: 'e2', name: 'Gaseosa', price: 900, stock: 7, pendingDelivery: 1 },
    ];
    mockPrisma.eventProduct.findMany.mockImplementation(
      async (args: { where: { eventId: string } }) =>
        store
          .filter((product) => product.eventId === args.where.eventId)
          .map((product) => ({ ...product, comboOf: [] }))
    );

    const first = await listProducts(request(), withParams('e1'));
    const firstBody = await first.json();
    expect(firstBody.data.map((product: { id: string }) => product.id)).toEqual(['p-1']);
    expect(mockPrisma.eventProduct.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: 'e1' } })
    );

    const second = await listProducts(request(), withParams('e2'));
    const secondBody = await second.json();
    expect(secondBody.data.map((product: { id: string }) => product.id)).toEqual(['p-2']);
  });

  it('answers 404 for a product that belongs to another event', async () => {
    ownsEvent();
    installRow({ id: 'p-1', eventId: 'e1' });

    const response = await updateProduct(
      request({ query: { productId: 'p-of-e2' }, body: { price: 500 } }),
      withParams('e1')
    );

    expect(response.status).toBe(404);
    expect(mockPrisma.eventProduct.updateMany).not.toHaveBeenCalled();
  });

  it('scopes PATCH and DELETE to the event in the ROUTE', async () => {
    ownsEvent();
    installRow({ id: 'p-1', eventId: 'e1' });
    mockPrisma.eventProductComponent.count.mockResolvedValue(0);
    mockPrisma.eventOrderItem.count.mockResolvedValue(0);

    await updateProduct(
      request({ query: { productId: 'p-1' }, body: { name: 'Agua 500ml', eventId: 'e-other' } }),
      withParams('e1')
    );
    expect(mockPrisma.eventProduct.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ eventId: 'e1' }) })
    );

    await deleteProduct(
      request({ query: { productId: 'p-1', eventId: 'e-other' } }),
      withParams('e1')
    );
    expect(mockPrisma.eventProduct.deleteMany).toHaveBeenCalledWith({
      where: { id: 'p-1', eventId: 'e1' },
    });
  });

  it('answers plain 404 while the gate is off and 403 without an organizer', async () => {
    gateOff();
    const gated = await listProducts(request(), withParams('e1'));
    expect(gated.status).toBe(404);
    expect(await gated.json()).toEqual({
      error: 'Not found',
      details: 'Not found',
      code: 'NOT_FOUND',
    });
    expect(mockPrisma.eventProduct.findMany).not.toHaveBeenCalled();

    gateOn();
    const forbidden = await listProducts(request({ query: { organizerId: '' } }), withParams('e1'));
    expect(forbidden.status).toBe(403);
    expect((await forbidden.json()).code).toBe('FORBIDDEN');
  });
});

describe('6.1 exact Decimal price (design D7)', () => {
  it('stores 1500.50 exactly through the wire and through JSON', async () => {
    ownsEvent();
    mockPrisma.eventProduct.create.mockImplementation(async ({ data }) => ({
      id: 'p-1',
      ...data,
      price: new Prisma.Decimal(data.price),
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    }));

    const response = await createProduct(
      request({ body: { name: 'Cerveza', price: 1500.5, stock: 3 } }),
      withParams('e1')
    );

    const written = mockPrisma.eventProduct.create.mock.calls[0][0].data;
    expect(written.price).toBe(1500.5); // the parsed number reaches Prisma unmodified

    const body = await response.json();
    expect(body.data.price).toBe('1500.5'); // exact, no float artefact
    const reloaded = new Prisma.Decimal(body.data.price);
    expect(reloaded.toFixed(2)).toBe('1500.50');
    expect(reloaded.equals('1500.50')).toBe(true);
  });
});

describe('6.1 combo components must reference the same event', () => {
  it('rejects a component of ANOTHER event with 409 before any write', async () => {
    ownsEvent();
    // The scoped lookup (`id in [...] AND eventId = route`) finds nothing:
    // a foreign or unknown component is reported the same way, so the API
    // never discloses that a product exists in a different event.
    mockPrisma.eventProduct.findMany.mockResolvedValue([]);

    const response = await createProduct(
      request({
        body: {
          name: 'Combo',
          price: 2500,
          components: [{ componentId: 'p-of-e2', qty: 1 }],
        },
      }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('INVALID_COMPONENT');
    expect(mockPrisma.eventProduct.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['p-of-e2'] }, eventId: 'e1' },
      select: { id: true },
    });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventProduct.create).not.toHaveBeenCalled();
    expect(mockPrisma.eventProductComponent.createMany).not.toHaveBeenCalled();
  });

  it('creates a combo with same-event components inside ONE transaction', async () => {
    ownsEvent();
    mockPrisma.eventProduct.findMany.mockResolvedValue([{ id: 'p-2' }]);
    mockPrisma.eventProduct.create.mockImplementation(async ({ data }) => ({
      id: 'combo-1',
      ...data,
      price: new Prisma.Decimal(data.price),
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    }));

    const response = await createProduct(
      request({
        body: {
          name: 'Combo',
          price: 2500,
          stock: 10,
          components: [{ componentId: 'p-2', qty: 2 }],
        },
      }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.eventProductComponent.createMany).toHaveBeenCalledWith({
      data: [{ eventId: 'e1', comboId: 'combo-1', componentId: 'p-2', qty: 2 }],
    });
  });

  it('rejects a duplicated component in one payload before any write', async () => {
    ownsEvent();

    const response = await createProduct(
      request({
        body: {
          name: 'Combo',
          price: 2500,
          components: [
            { componentId: 'p-2', qty: 1 },
            { componentId: 'p-2', qty: 2 },
          ],
        },
      }),
      withParams('e1')
    );

    expect(response.status).toBe(400);
    expect(mockPrisma.eventProduct.create).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('6.1 price edits never touch the guarded pools', () => {
  it('updates only the scalar fields the caller sent', async () => {
    ownsEvent();
    const current = installRow({ stock: 5, pendingDelivery: 1 });

    const response = await updateProduct(
      request({ query: { productId: 'p-1' }, body: { price: 2000 } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    expect(Object.keys(mockPrisma.eventProduct.updateMany.mock.calls[0][0].data)).toEqual(['price']);
    expect(current.price).toBe(2000);
    // The guarded columns move only through stock.ts — a price edit leaves
    // both pools exactly where they were.
    expect(current.stock).toBe(5);
    expect(current.pendingDelivery).toBe(1);
  });

  it('rejects an update without productId or with an empty body', async () => {
    ownsEvent();

    const noId = await updateProduct(request({ body: { price: 1 } }), withParams('e1'));
    const empty = await updateProduct(
      request({ query: { productId: 'p-1' }, body: {} }),
      withParams('e1')
    );

    expect(noId.status).toBe(400);
    expect(empty.status).toBe(400);
    expect(mockPrisma.eventProduct.updateMany).not.toHaveBeenCalled();
  });

  it('rejects an invalid create before touching the database', async () => {
    ownsEvent();

    const badPrice = await createProduct(
      request({ body: { name: 'X', price: -1 } }),
      withParams('e1')
    );
    const badStock = await createProduct(
      request({ body: { name: 'X', price: 100, stock: 1.5 } }),
      withParams('e1')
    );

    expect(badPrice.status).toBe(400);
    expect(badStock.status).toBe(400);
    expect(mockPrisma.eventProduct.create).not.toHaveBeenCalled();
  });
});

describe('6.1 delete is refused while a combo or an order references the product', () => {
  it('answers 409 PRODUCT_HAS_COMPONENTS when the product belongs to a combo', async () => {
    ownsEvent();
    mockPrisma.eventProductComponent.count.mockResolvedValue(2);

    const response = await deleteProduct(
      request({ query: { productId: 'p-1' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('PRODUCT_HAS_COMPONENTS');
    expect(mockPrisma.eventProductComponent.count).toHaveBeenCalledWith({
      where: {
        eventId: 'e1',
        OR: [{ comboId: 'p-1' }, { componentId: 'p-1' }],
      },
    });
    expect(mockPrisma.eventProduct.deleteMany).not.toHaveBeenCalled();
  });

  it('answers 409 PRODUCT_HAS_ORDERS when a live order references the product', async () => {
    ownsEvent();
    mockPrisma.eventProductComponent.count.mockResolvedValue(0);
    mockPrisma.eventOrderItem.count.mockResolvedValue(1);

    const response = await deleteProduct(
      request({ query: { productId: 'p-1' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('PRODUCT_HAS_ORDERS');
    // Only orders that still record a sale refuse: a PENDING order may
    // complete, a PAID one already moved stock. A CANCELLED POS order
    // records no sale.
    expect(mockPrisma.eventOrderItem.count).toHaveBeenCalledWith({
      where: {
        productId: 'p-1',
        eventId: 'e1',
        order: { status: { in: ['PENDING', 'PAID'] } },
      },
    });
    expect(mockPrisma.eventProduct.deleteMany).not.toHaveBeenCalled();
  });

  it('deletes a free product scoped to the event', async () => {
    ownsEvent();
    installRow({ id: 'p-1', eventId: 'e1' });
    mockPrisma.eventProductComponent.count.mockResolvedValue(0);
    mockPrisma.eventOrderItem.count.mockResolvedValue(0);

    const response = await deleteProduct(
      request({ query: { productId: 'p-1' } }),
      withParams('e1')
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { deleted: true } });
    expect(mockPrisma.eventProduct.deleteMany).toHaveBeenCalledWith({
      where: { id: 'p-1', eventId: 'e1' },
    });
  });

  it('answers 404 when the product does not exist', async () => {
    ownsEvent();
    mockPrisma.eventProductComponent.count.mockResolvedValue(0);
    mockPrisma.eventOrderItem.count.mockResolvedValue(0);
    mockPrisma.eventProduct.deleteMany.mockResolvedValue({ count: 0 });

    const response = await deleteProduct(
      request({ query: { productId: 'ghost' } }),
      withParams('e1')
    );

    expect(response.status).toBe(404);
  });

  it('maps the foreign-key race on delete to the same clear 409', async () => {
    ownsEvent();
    mockPrisma.eventProductComponent.count.mockResolvedValue(0);
    mockPrisma.eventOrderItem.count.mockResolvedValue(0);
    mockPrisma.eventProduct.deleteMany.mockRejectedValue(
      Object.assign(new Error('Delete denied: foreign key constraint failed'), { code: 'P2003' })
    );

    const response = await deleteProduct(
      request({ query: { productId: 'p-1' } }),
      withParams('e1')
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('PRODUCT_HAS_COMPONENTS');
    expect(JSON.stringify(body)).not.toMatch(/foreign key|P2003/i);
  });

  it('rejects a delete without productId', async () => {
    ownsEvent();

    const response = await deleteProduct(request(), withParams('e1'));

    expect(response.status).toBe(400);
    expect(mockPrisma.eventProduct.deleteMany).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 6.2 — the two-pool helpers (spec "Atomic stock via conditional updateMany")
// ---------------------------------------------------------------------------

interface PoolRow {
  id: string;
  eventId: string;
  stock: number;
  pendingDelivery: number;
}

/**
 * In-memory model of how the DATABASE arbitrates the cantina pools: the `gte`
 * predicate and the move happen in ONE statement against the stored value, so
 * a second writer sees the value the first one already moved. No application
 * side arithmetic is exercised here — only the query shape the helper builds.
 */
function cantina(
  rows: PoolRow[],
  components: { componentId: string; qty: number }[] = []
) {
  const updateMany = vi.fn(
    async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const target = rows.find(
        (candidate) =>
          (args.where.id === undefined || candidate.id === args.where.id) &&
          (args.where.eventId === undefined || candidate.eventId === args.where.eventId)
      );
      if (!target) return { count: 0 };

      const stockGuard = args.where.stock;
      if (
        typeof stockGuard === 'object' &&
        stockGuard !== null &&
        typeof (stockGuard as { gte?: unknown }).gte === 'number' &&
        target.stock < (stockGuard as { gte: number }).gte
      ) {
        return { count: 0 };
      }
      const pendingGuard = args.where.pendingDelivery;
      if (
        typeof pendingGuard === 'object' &&
        pendingGuard !== null &&
        typeof (pendingGuard as { gte?: unknown }).gte === 'number' &&
        target.pendingDelivery < (pendingGuard as { gte: number }).gte
      ) {
        return { count: 0 };
      }

      for (const column of ['stock', 'pendingDelivery'] as const) {
        const move = args.data[column];
        if (typeof move === 'object' && move !== null) {
          const { decrement, increment } = move as { decrement?: number; increment?: number };
          if (typeof decrement === 'number') target[column] -= decrement;
          if (typeof increment === 'number') target[column] += increment;
        }
      }
      return { count: 1 };
    }
  );

  const findMany = vi.fn(async () => components.map((component) => ({ ...component })));

  return { rows, client: { products: { updateMany }, components: { findMany } } };
}

function poolRow(partial: Partial<PoolRow> = {}): PoolRow {
  return { id: 'p-1', eventId: 'e1', stock: 5, pendingDelivery: 0, ...partial };
}

/**
 * Stands in for the caller's `prisma.$transaction`: any throw restores every
 * row, exactly as a rollback would.
 */
async function rollbackTx(run: () => Promise<void>, rows: PoolRow[]): Promise<void> {
  const snapshot = rows.map((entry) => ({ ...entry }));
  try {
    await run();
  } catch (error) {
    rows.splice(0, rows.length, ...snapshot);
    throw error;
  }
}

describe('6.2 sale moves both pools in ONE conditional statement (spec scenarios)', () => {
  it('stock 5 minus 2 becomes 3 with pendingDelivery +2', async () => {
    const row = poolRow({ stock: 5, pendingDelivery: 0 });
    const { client } = cantina([row]);

    await sellProduct(client, { eventId: 'e1', productId: 'p-1', qty: 2 });

    expect(row.stock).toBe(3);
    expect(row.pendingDelivery).toBe(2);
    // ONE statement: gte guard + both moves, never a computed "new value".
    expect(client.products.updateMany).toHaveBeenCalledTimes(1);
    expect(client.products.updateMany).toHaveBeenCalledWith({
      where: { id: 'p-1', eventId: 'e1', stock: { gte: 2 } },
      data: { stock: { decrement: 2 }, pendingDelivery: { increment: 2 } },
    });
    const written = client.products.updateMany.mock.calls[0][0].data as Record<string, unknown>;
    expect(Object.keys(written).sort()).toEqual(['pendingDelivery', 'stock']);
    expect(written).not.toHaveProperty('set');
  });

  it('an insufficient guard matches zero rows, throws, and leaves both pools unchanged', async () => {
    const row = poolRow({ stock: 1, pendingDelivery: 0 });
    const { client } = cantina([row]);

    await expect(
      sellProduct(client, { eventId: 'e1', productId: 'p-1', qty: 2 })
    ).rejects.toThrow(StockConflictError);

    expect(row.stock).toBe(1); // untouched: the guard matched zero rows
    expect(row.pendingDelivery).toBe(0);
    expect(client.products.updateMany).toHaveBeenCalledWith({
      where: { id: 'p-1', eventId: 'e1', stock: { gte: 2 } },
      data: { stock: { decrement: 2 }, pendingDelivery: { increment: 2 } },
    });
  });

  it('lets exactly one of two concurrent last-unit sales match', async () => {
    const row = poolRow({ stock: 1, pendingDelivery: 0 });
    const { client } = cantina([row]);

    // Both calls run against the same delegate; the second updateMany matches
    // zero rows because the first already moved the value — which is how the
    // database arbitrates the race.
    const results = await Promise.allSettled([
      sellProduct(client, { eventId: 'e1', productId: 'p-1', qty: 1 }),
      sellProduct(client, { eventId: 'e1', productId: 'p-1', qty: 1 }),
    ]);

    const winners = results.filter((result) => result.status === 'fulfilled');
    const losers = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    );
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].reason).toBeInstanceOf(StockConflictError);
    expect(row.stock).toBe(0);
    expect(row.pendingDelivery).toBe(1); // exactly one sale was recorded
    expect(client.products.updateMany).toHaveBeenCalledTimes(2);
  });

  it('rejects a non-positive or fractional quantity before any database call', async () => {
    const row = poolRow();
    const { client } = cantina([row]);

    for (const qty of [0, -1, 1.5]) {
      await expect(
        sellProduct(client, { eventId: 'e1', productId: 'p-1', qty })
      ).rejects.toThrow(RangeError);
      await expect(
        deliverProduct(client.products, { eventId: 'e1', productId: 'p-1', qty })
      ).rejects.toThrow(RangeError);
    }
    expect(client.products.updateMany).not.toHaveBeenCalled();
  });
});

describe('6.2 combo sale fans out to its components in one transaction', () => {
  it('moves the combo and every same-event component', async () => {
    const rows = [
      poolRow({ id: 'p-1', stock: 5 }),
      poolRow({ id: 'p-2', stock: 10 }),
      poolRow({ id: 'p-3', stock: 7 }),
    ];
    const { client } = cantina(rows, [
      { componentId: 'p-2', qty: 2 },
      { componentId: 'p-3', qty: 1 },
    ]);

    await sellProduct(client, { eventId: 'e1', productId: 'p-1', qty: 2 });

    // Combo itself: 5 -> 3, awaiting handover 0 -> 2.
    expect(rows[0]).toMatchObject({ stock: 3, pendingDelivery: 2 });
    // Component x2 per combo, 2 combos sold: 10 -> 6, 0 -> 4.
    expect(rows[1]).toMatchObject({ stock: 6, pendingDelivery: 4 });
    // Component x1 per combo: 7 -> 5, 0 -> 2.
    expect(rows[2]).toMatchObject({ stock: 5, pendingDelivery: 2 });

    // The component read is scoped to the SAME event — a combo can never
    // consume a component stored against another event.
    expect(client.components.findMany).toHaveBeenCalledWith({
      where: { eventId: 'e1', comboId: 'p-1' },
    });
    expect(client.products.updateMany).toHaveBeenCalledTimes(3);
    for (const [args] of client.products.updateMany.mock.calls) {
      expect(args.where).toHaveProperty('eventId', 'e1');
    }
  });

  it('rolls back EVERYTHING when any component guard matches zero rows', async () => {
    const rows = [
      poolRow({ id: 'p-1', stock: 5 }),
      poolRow({ id: 'p-2', stock: 10 }),
      poolRow({ id: 'p-3', stock: 3 }), // cannot cover 5 units
    ];
    const { client } = cantina(rows, [
      { componentId: 'p-2', qty: 1 }, // this one would succeed...
      { componentId: 'p-3', qty: 5 }, // ...and this one fails the guard
    ]);

    await expect(
      rollbackTx(
        () =>
          sellProduct(client, { eventId: 'e1', productId: 'p-1', qty: 1 }),
        rows
      )
    ).rejects.toThrow(StockConflictError);

    // The combo move and the first component move are undone with it: a
    // zero-row match on ANY component rolls back everything.
    expect(rows[0]).toEqual(poolRow({ id: 'p-1', stock: 5 }));
    expect(rows[1]).toEqual(poolRow({ id: 'p-2', stock: 10 }));
    expect(rows[2]).toEqual(poolRow({ id: 'p-3', stock: 3 }));
  });

  it('can never move a component stored against ANOTHER event', async () => {
    const rows = [
      poolRow({ id: 'p-1', eventId: 'e1', stock: 5 }),
      poolRow({ id: 'p-x', eventId: 'e2', stock: 9 }),
    ];
    // Simulate a compromised/buggy component read handing back a foreign row:
    // the WHERE clause still carries the event, so the update matches zero
    // rows and the sale is rejected.
    const { client } = cantina(rows, [{ componentId: 'p-x', qty: 1 }]);

    await expect(
      rollbackTx(
        () => sellProduct(client, { eventId: 'e1', productId: 'p-1', qty: 1 }),
        rows
      )
    ).rejects.toThrow(StockConflictError);

    expect(rows[0]).toEqual(poolRow({ id: 'p-1', eventId: 'e1', stock: 5 }));
    expect(rows[1]).toEqual(poolRow({ id: 'p-x', eventId: 'e2', stock: 9 }));
  });
});

describe('6.2 DELIVERY handover decrements pendingDelivery only (wave 2 entry point)', () => {
  it('decrements the awaiting-handover pool under a gte guard', async () => {
    const row = poolRow({ stock: 5, pendingDelivery: 3 });
    const { client } = cantina([row]);

    const moved = await deliverProduct(client.products, {
      eventId: 'e1',
      productId: 'p-1',
      qty: 2,
    });

    expect(moved).toBe(true);
    expect(row.pendingDelivery).toBe(1);
    expect(row.stock).toBe(5); // stock is NOT touched by a handover
    expect(client.products.updateMany).toHaveBeenCalledTimes(1);
    expect(client.products.updateMany).toHaveBeenCalledWith({
      where: { id: 'p-1', eventId: 'e1', pendingDelivery: { gte: 2 } },
      data: { pendingDelivery: { decrement: 2 } },
    });
    const written = client.products.updateMany.mock.calls[0][0].data as Record<string, unknown>;
    expect(Object.keys(written)).toEqual(['pendingDelivery']);
    expect(written).not.toHaveProperty('set');
  });

  it('answers false when the guard matches zero rows, with nothing moved', async () => {
    const row = poolRow({ stock: 5, pendingDelivery: 1 });
    const { client } = cantina([row]);

    const moved = await deliverProduct(client.products, {
      eventId: 'e1',
      productId: 'p-1',
      qty: 2,
    });

    expect(moved).toBe(false);
    expect(row.pendingDelivery).toBe(1);
    expect(row.stock).toBe(5);
  });

  it('is event-scoped: a foreign event matches zero rows', async () => {
    const row = poolRow({ id: 'p-1', eventId: 'e2', stock: 5, pendingDelivery: 3 });
    const { client } = cantina([row]);

    const moved = await deliverProduct(client.products, {
      eventId: 'e1',
      productId: 'p-1',
      qty: 1,
    });

    expect(moved).toBe(false);
    expect(row.pendingDelivery).toBe(3);
  });
});

describe('6.2 INSERT-time pool initialisation lives in stock.ts', () => {
  it('initialises both pools explicitly at insert', () => {
    expect(initialProductStockData(5)).toEqual({ stock: 5, pendingDelivery: 0 });
    expect(initialProductStockData(0)).toEqual({ stock: 0, pendingDelivery: 0 });
  });
});

/**
 * Grep-style guards mirroring `eventos-stock.test.ts`: the cantina pools may
 * be written ONLY from `src/lib/eventos/stock.ts`, and no application code
 * may perform arithmetic on them (spec "No arithmetic in application code",
 * design D4).
 */
describe('6.2 the cantina pools have a single write path', () => {
  const SCOPE_DIRS = ['src/lib/eventos', 'src/app/api/eventos', 'src/app/api/event-staff'];
  const SCOPE_FILES = ['src/types/eventos.ts'];

  function scopeFiles(): string[] {
    const root = process.cwd();
    const files: string[] = [];
    for (const dir of SCOPE_DIRS) {
      const entries = readdirSync(path.join(root, dir), { recursive: true }) as string[];
      for (const entry of entries) {
        if (/\.(ts|tsx)$/.test(entry)) {
          files.push(path.join(dir, entry).split(path.sep).join('/'));
        }
      }
    }
    return [...files, ...SCOPE_FILES];
  }

  // A key-shaped `stock: <value>` line is a WRITE unless it is a Prisma read
  // (`stock: true`), a TypeScript declaration (`stock: number;`), or a zod
  // validation schema (`stock: z.number()...`) — none of which touch the
  // database. The lookahead sits before `\s*` on purpose (see the rationale
  // in `eventos-stock.test.ts`); the match index locates the line so the
  // exclusions can be applied without weakening the pattern.
  const TYPE_DECLARATION_LINE = /^\s*stock\s*:\s*[^,{}]+;\s*$/;
  const ZOD_SCHEMA_LINE = /^\s*stock\s*:\s*z\./;
  const PENDING_TYPE_DECLARATION_LINE = /^\s*pendingDelivery\s*:\s*[^,{}]+;\s*$/;
  const PENDING_ZOD_SCHEMA_LINE = /^\s*pendingDelivery\s*:\s*z\./;

  function keyShapedWriters(
    column: 'stock' | 'pendingDelivery',
    typeDecl: RegExp,
    zodLine: RegExp
  ): string[] {
    const pattern = new RegExp(`(^|[^\\w])${column}\\s*:(?!\\s*true\\b)`, 'gm');
    return scopeFiles().filter((file) => {
      const content = readFileSync(path.join(process.cwd(), file), 'utf8');
      const lines = content.split('\n');
      return [...content.matchAll(pattern)].some((match) => {
        const line = lines[content.slice(0, match.index).split('\n').length - 1];
        return !typeDecl.test(line) && !zodLine.test(line);
      });
    });
  }

  it('writes `stock` only from src/lib/eventos/stock.ts', () => {
    expect(keyShapedWriters('stock', TYPE_DECLARATION_LINE, ZOD_SCHEMA_LINE)).toEqual([
      'src/lib/eventos/stock.ts',
    ]);
  });

  it('writes `pendingDelivery` only from src/lib/eventos/stock.ts', () => {
    expect(
      keyShapedWriters('pendingDelivery', PENDING_TYPE_DECLARATION_LINE, PENDING_ZOD_SCHEMA_LINE)
    ).toEqual(['src/lib/eventos/stock.ts']);
  });

  it('applies no decrement/increment to a cantina pool outside stock.ts', () => {
    const movers = scopeFiles().filter((file) => {
      const content = readFileSync(path.join(process.cwd(), file), 'utf8');
      return /(stock|pendingDelivery)\s*:\s*\{ *(decrement|increment)/.test(content);
    });

    expect(movers).toEqual(['src/lib/eventos/stock.ts']);
  });

  it('contains no read-modify-write arithmetic on the cantina pools', () => {
    // Read the column, add or subtract in TypeScript, write it back: the
    // lost-update bug decision D4 forbids — the arithmetic may only happen
    // inside the database statement built by stock.ts.
    const computed = scopeFiles().filter((file) => {
      if (file === 'src/lib/eventos/stock.ts') return false;
      const content = readFileSync(path.join(process.cwd(), file), 'utf8');
      return /(stock|pendingDelivery)\s*[-+]|[+\-]\s*(stock|pendingDelivery)/.test(content);
    });

    expect(computed).toEqual([]);
  });
});
