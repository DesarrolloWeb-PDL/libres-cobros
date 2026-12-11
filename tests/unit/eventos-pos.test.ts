import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';
import { initialProductStockData } from '@/lib/eventos/stock';

/**
 * Task 6.3 (CAN-2 + CAN-6) — POS sale endpoint for `CAJA`/`CANTINA` staff.
 *
 * Unit layer (mocked Prisma): role-matrix authorization, the OPEN cash
 * session precondition, the ONE-transaction contract (order + items +
 * conditional stock move commit or roll back together) and the exact
 * `Decimal` total. The mocked `eventProduct.updateMany` reproduces how the
 * database arbitrates the guarded move — the `gte` predicate and the
 * decrement/increment happen in ONE statement against the stored value,
 * exactly the way `eventos-cantina.test.ts` exercises `sellProduct`.
 */
const { mockPrisma, mockCookies } = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: { findFirst: vi.fn() },
    eventStaff: { findUnique: vi.fn() },
    eventCashSession: { findFirst: vi.fn() },
    eventProduct: { findMany: vi.fn(), updateMany: vi.fn() },
    eventProductComponent: { findMany: vi.fn() },
    eventOrder: { create: vi.fn() },
    eventOrderItem: { createMany: vi.fn() },
    $transaction: vi.fn(),
  },
  mockCookies: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));

import { POST as posSale } from '@/app/api/event-staff/pos/route';
import { createEventStaffSession, EVENT_STAFF_SESSION_COOKIE } from '@/lib/eventos/guard';
import {
  EVENT_CAPABILITIES,
  EVENT_ROLE_CAPABILITIES,
  assertRoleCapability,
  roleAllows,
} from '@/lib/eventos/roles';

// Must be set at module scope: the staff-session HMAC reads it when called
// inside tests, before any beforeEach would run if placement drifted.
process.env.NEXTAUTH_SECRET = 'unit-test-secret';

const EVENT_ID = 'e1';
const STAFF_ID = 'staff-1';

type StaffRole = 'PUERTA' | 'CAJA' | 'CANTINA';

function request(
  opts: { body?: unknown; role?: StaffRole; noSession?: boolean } = {}
): NextRequest {
  const session = createEventStaffSession({
    kind: 'staff',
    staffId: STAFF_ID,
    eventId: EVENT_ID,
    role: opts.role ?? 'CAJA',
  });
  return {
    cookies: {
      get: (name: string) =>
        !opts.noSession && name === EVENT_STAFF_SESSION_COOKIE ? { value: session } : undefined,
    },
    nextUrl: new URL('http://localhost/api/event-staff/pos'),
    json: async () => opts.body ?? { eventId: EVENT_ID, items: [{ productId: 'p-1', qty: 1 }] },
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
 * The row role must MATCH the session role, so only the route's own checks
 * can deny a well-formed request.
 */
function staffRow(role: StaffRole = 'CAJA', overrides: Record<string, unknown> = {}): void {
  mockPrisma.eventStaff.findUnique.mockResolvedValue({
    id: STAFF_ID,
    eventId: EVENT_ID,
    role,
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
  openedAt: Date;
}

function cashSession(partial: Partial<SessionRow> = {}): SessionRow {
  return {
    id: 'cs-1',
    eventId: EVENT_ID,
    staffId: STAFF_ID,
    status: 'OPEN',
    openedAt: new Date('2026-06-01T18:00:00.000Z'),
    ...partial,
  };
}

/** In-memory stand-in for ONE product row, arbitrating like the database. */
interface ProductRow {
  id: string;
  eventId: string;
  price: number;
  stock: number;
  pendingDelivery: number;
}

function productRow(partial: Partial<ProductRow> = {}): ProductRow {
  return {
    id: 'p-1',
    eventId: EVENT_ID,
    price: 1500.5,
    // INSERT-time pool initialisation comes from stock.ts, as in production.
    ...initialProductStockData(5),
    ...partial,
  };
}

let sessions: SessionRow[] = [];
let products: ProductRow[] = [];
let orders: Record<string, unknown>[] = [];
let items: Record<string, unknown>[] = [];

function installStore(): void {
  // OPEN session lookup: scoped exactly like the route's WHERE clause.
  mockPrisma.eventCashSession.findFirst.mockImplementation(
    async (args: { where: Record<string, unknown> }) => {
      const matching = sessions.find(
        (candidate) =>
          (args.where.eventId === undefined || candidate.eventId === args.where.eventId) &&
          (args.where.staffId === undefined || candidate.staffId === args.where.staffId) &&
          (args.where.status === undefined || candidate.status === args.where.status)
      );
      return matching ? { ...matching } : null;
    }
  );

  // Product rows scoped to the requesting event: a foreign id is invisible.
  mockPrisma.eventProduct.findMany.mockImplementation(
    async (args: { where: { eventId: string; id?: { in: string[] } } }) =>
      products
        .filter(
          (candidate) =>
            candidate.eventId === args.where.eventId &&
            (args.where.id?.in === undefined || args.where.id.in.includes(candidate.id))
        )
        .map((candidate) => ({ id: candidate.id, price: candidate.price }))
  );

  // The conditional move, arbitrated like the UPDATE statement itself: the
  // `gte` guards are evaluated BEFORE any column moves, so an insufficient
  // guard matches zero rows and leaves both pools untouched.
  mockPrisma.eventProduct.updateMany.mockImplementation(
    async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const target = products.find(
        (candidate) => candidate.id === args.where.id && candidate.eventId === args.where.eventId
      );
      if (!target) return { count: 0 };

      for (const column of ['stock', 'pendingDelivery'] as const) {
        const guard = args.where[column] as { gte?: number } | undefined;
        if (
          guard !== undefined &&
          typeof guard.gte === 'number' &&
          target[column] < guard.gte
        ) {
          return { count: 0 };
        }
      }
      for (const column of ['stock', 'pendingDelivery'] as const) {
        const move = args.data[column] as { decrement?: number; increment?: number } | undefined;
        if (move?.decrement !== undefined) target[column] -= move.decrement;
        if (move?.increment !== undefined) target[column] += move.increment;
      }
      return { count: 1 };
    }
  );

  mockPrisma.eventOrder.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      const order = { id: `o-${orders.length + 1}`, gatewayRef: null, ...data };
      orders.push(order);
      return order;
    }
  );

  mockPrisma.eventOrderItem.createMany.mockImplementation(
    async ({ data }: { data: Record<string, unknown>[] }) => {
      for (const entry of data) items.push({ id: `oi-${items.length + 1}`, ...entry });
      return { count: data.length };
    }
  );
}

/**
 * Stands in for `prisma.$transaction`: any throw restores every row, exactly
 * as a rollback would — which is how "nothing persisted" is asserted below.
 */
function installTransaction(): void {
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => unknown) => {
    const snapshot = {
      sessions: sessions.map((row) => ({ ...row })),
      products: products.map((row) => ({ ...row })),
      orders: orders.map((row) => ({ ...row })),
      items: items.map((row) => ({ ...row })),
    };
    try {
      return await fn(mockPrisma);
    } catch (error) {
      sessions.splice(0, sessions.length, ...snapshot.sessions);
      products.splice(0, products.length, ...snapshot.products);
      orders.splice(0, orders.length, ...snapshot.orders);
      items.splice(0, items.length, ...snapshot.items);
      throw error;
    }
  });
}

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    if (typeof model !== 'object' || model === null) continue;
    for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  // `$transaction` is a function, not a model object: reset it explicitly.
  mockPrisma.$transaction.mockReset();
  mockCookies.mockReset();
  mockCookies.mockResolvedValue({ get: () => undefined });

  sessions = [cashSession()];
  products = [productRow()];
  orders = [];
  items = [];

  installStore();
  installTransaction();
  mockPrisma.eventProductComponent.findMany.mockResolvedValue([]);

  staffRow();
  gateOn();
  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
});

describe('6.3 sale against an OPEN cash session commits (task verify)', () => {
  it('writes a PAID POS order with its item and moves stock 5 -> 4, pendingDelivery +1', async () => {
    const response = await posSale(
      request({ body: { eventId: EVENT_ID, items: [{ productId: 'p-1', qty: 1 }] } })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.gatewayRef).toBeNull();

    // Order: PAID (cash received) and marked POS for the Phase 7 arqueo.
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({
      eventId: EVENT_ID,
      status: 'PAID',
      gateway: 'POS',
    });
    // The idempotency key is minted by the SERVER, never taken from the body.
    expect(String(orders[0].idempotencyKey)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ productId: 'p-1', qty: 1 });
    expect(String(items[0].unitPrice)).toBe('1500.5');

    // The conditional move, asserted through the mocked update: one
    // statement carrying BOTH pool moves under the `gte` guard.
    expect(mockPrisma.eventProduct.updateMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.eventProduct.updateMany).toHaveBeenCalledWith({
      where: { id: 'p-1', eventId: EVENT_ID, stock: { gte: 1 } },
      data: { stock: { decrement: 1 }, pendingDelivery: { increment: 1 } },
    });
    expect(products[0]).toMatchObject({ stock: 4, pendingDelivery: 1 });

    expect(body.data.total).toBe('1500.5');
    expect(String(orders[0].total)).toBe('1500.5');
  });
});

describe('6.3 a session that is closed (or never opened) rejects the sale', () => {
  it('answers 409 CASH_SESSION_CLOSED with zero writes against a CLOSED session', async () => {
    sessions = [cashSession({ status: 'CLOSED' })];

    const response = await posSale(
      request({ body: { eventId: EVENT_ID, items: [{ productId: 'p-1', qty: 1 }] } })
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('CASH_SESSION_CLOSED');
    // NOTHING was written: no order, no items, no stock movement.
    expect(mockPrisma.eventOrder.create).not.toHaveBeenCalled();
    expect(mockPrisma.eventOrderItem.createMany).not.toHaveBeenCalled();
    expect(mockPrisma.eventProduct.updateMany).not.toHaveBeenCalled();
    expect(orders).toHaveLength(0);
    expect(items).toHaveLength(0);
    expect(products[0]).toMatchObject({ stock: 5, pendingDelivery: 0 });
  });

  it('answers the same 409 when the staff member never opened a session', async () => {
    sessions = [];

    const response = await posSale(
      request({ body: { eventId: EVENT_ID, items: [{ productId: 'p-1', qty: 1 }] } })
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('CASH_SESSION_CLOSED');
    expect(mockPrisma.eventOrder.create).not.toHaveBeenCalled();
    expect(mockPrisma.eventProduct.updateMany).not.toHaveBeenCalled();
    expect(products[0]).toMatchObject({ stock: 5, pendingDelivery: 0 });
  });
});

describe('6.3 insufficient stock rolls the whole transaction back', () => {
  it('answers 409 STOCK_INSUFFICIENT and persists neither order nor items', async () => {
    products = [productRow({ stock: 1 })];

    const response = await posSale(
      request({ body: { eventId: EVENT_ID, items: [{ productId: 'p-1', qty: 2 }] } })
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('STOCK_INSUFFICIENT');
    // The guard matched zero rows: the throw rolled back the order insert
    // and the item insert that ran before it.
    expect(mockPrisma.eventProduct.updateMany).toHaveBeenCalledWith({
      where: { id: 'p-1', eventId: EVENT_ID, stock: { gte: 2 } },
      data: { stock: { decrement: 2 }, pendingDelivery: { increment: 2 } },
    });
    expect(orders).toHaveLength(0);
    expect(items).toHaveLength(0);
    expect(products[0]).toMatchObject({ stock: 1, pendingDelivery: 0 });
  });
});

describe('6.3 role matrix gates the POS (design line 349)', () => {
  it('denies PUERTA with 403 before anything is written', async () => {
    staffRow('PUERTA');

    const response = await posSale(
      request({ role: 'PUERTA', body: { eventId: EVENT_ID, items: [{ productId: 'p-1', qty: 1 }] } })
    );
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.code).toBe('FORBIDDEN');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventOrder.create).not.toHaveBeenCalled();
  });

  it('lets CAJA sell', async () => {
    const response = await posSale(
      request({ role: 'CAJA', body: { eventId: EVENT_ID, items: [{ productId: 'p-1', qty: 1 }] } })
    );

    expect(response.status).toBe(200);
    expect(orders).toHaveLength(1);
    expect(products[0]).toMatchObject({ stock: 4, pendingDelivery: 1 });
  });

  it('lets CANTINA sell', async () => {
    staffRow('CANTINA');

    const response = await posSale(
      request({ role: 'CANTINA', body: { eventId: EVENT_ID, items: [{ productId: 'p-1', qty: 1 }] } })
    );

    expect(response.status).toBe(200);
    expect(orders).toHaveLength(1);
    expect(products[0]).toMatchObject({ stock: 4, pendingDelivery: 1 });
  });
});

describe('6.3 the total comes from the product rows, never from the client', () => {
  it('computes 3 x 1500.50 as the exact Decimal 4501.50 and strips smuggled money fields', async () => {
    const response = await posSale(
      request({
        body: {
          eventId: EVENT_ID,
          // Smuggled at the top level: none of these reach the row.
          staffId: 'evil',
          status: 'PENDING',
          total: 999999,
          idempotencyKey: 'client-supplied-key',
          items: [
            // ...and again inside the line: the schema keeps productId + qty only.
            { productId: 'p-1', qty: 3, eventId: 'e-other', staffId: 'evil', unitPrice: 0.01 },
          ],
        },
      })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    // Exact: no float artefact between the column and the response (D7).
    expect(String(orders[0].total)).toBe('4501.5');
    expect(new Prisma.Decimal(String(orders[0].total)).toFixed(2)).toBe('4501.50');
    expect(body.data.total).toBe('4501.5');
    expect(new Prisma.Decimal(body.data.total).equals('4501.50')).toBe(true);

    // Client-sent money/status/idempotency are ignored: server values win.
    expect(orders[0].status).toBe('PAID');
    expect(orders[0].total).not.toBe(999999);
    expect(String(orders[0].idempotencyKey)).not.toBe('client-supplied-key');
    expect(items[0]).toMatchObject({ productId: 'p-1', qty: 3 });
    expect(new Prisma.Decimal(String(items[0].unitPrice)).equals('1500.50')).toBe(true);
    expect(items[0]).not.toHaveProperty('staffId');
    // The line-level `eventId: 'e-other'` was stripped: the item binds to
    // the REQUEST event validated against the staff session.
    expect(items[0].eventId).toBe(EVENT_ID);
  });
});

describe('6.3 a product of another event is a plain 404 with no write', () => {
  it('answers plain 404 and never reaches the order or the stock move', async () => {
    // The catalog row exists — but against event `e2`, so the scoped read
    // inside the transaction finds nothing and discloses nothing.
    products = [productRow({ id: 'p-foreign', eventId: 'e2', price: 500 })];

    const response = await posSale(
      request({ body: { eventId: EVENT_ID, items: [{ productId: 'p-foreign', qty: 1 }] } })
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: 'Not found',
      details: 'Not found',
      code: 'NOT_FOUND',
    });
    expect(mockPrisma.eventOrder.create).not.toHaveBeenCalled();
    expect(mockPrisma.eventProduct.updateMany).not.toHaveBeenCalled();
    expect(orders).toHaveLength(0);
    expect(items).toHaveLength(0);
  });
});

describe('6.3 a combo stays ONE order line while sellProduct fans the stock out', () => {
  it('records the combo at its own price and moves both pools for combo and component', async () => {
    products = [
      productRow({ id: 'combo-1', price: 2500 }),
      productRow({ id: 'p-2', price: 900, ...initialProductStockData(10) }),
    ];
    mockPrisma.eventProductComponent.findMany.mockResolvedValue([
      { componentId: 'p-2', qty: 2 },
    ]);

    const response = await posSale(
      request({ body: { eventId: EVENT_ID, items: [{ productId: 'combo-1', qty: 1 }] } })
    );

    expect(response.status).toBe(200);
    // The component is NOT expanded into an order item: task 6.4's DELIVERY
    // handover expands combos at handover time, not here.
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ productId: 'combo-1', qty: 1 });
    expect(String(items[0].unitPrice)).toBe('2500');
    expect(String(orders[0].total)).toBe('2500');

    expect(mockPrisma.eventProductComponent.findMany).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID, comboId: 'combo-1' },
    });
    // Combo statement + one statement per component.
    expect(mockPrisma.eventProduct.updateMany).toHaveBeenCalledTimes(2);
    expect(products.find((row) => row.id === 'combo-1')).toMatchObject({
      stock: 4,
      pendingDelivery: 1,
    });
    expect(products.find((row) => row.id === 'p-2')).toMatchObject({
      stock: 8,
      pendingDelivery: 2,
    });
  });
});

describe('6.3 auth mapping mirrors the redemptions route', () => {
  it('answers 401 without a staff session and plain 404 while the gate is off (D9)', async () => {
    const unauthenticated = await posSale(
      request({
        noSession: true,
        body: { eventId: EVENT_ID, items: [{ productId: 'p-1', qty: 1 }] },
      })
    );
    expect(unauthenticated.status).toBe(401);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();

    gateOff();
    const gated = await posSale(
      request({ body: { eventId: EVENT_ID, items: [{ productId: 'p-1', qty: 1 }] } })
    );
    expect(gated.status).toBe(404);
    expect(await gated.json()).toEqual({
      error: 'Not found',
      details: 'Not found',
      code: 'NOT_FOUND',
    });
    expect(mockPrisma.eventStaff.findUnique).not.toHaveBeenCalled();
  });

  it('rejects a bad line (qty below 1) with 400 before any database call', async () => {
    const zeroQty = await posSale(
      request({ body: { eventId: EVENT_ID, items: [{ productId: 'p-1', qty: 0 }] } })
    );
    const noLines = await posSale(request({ body: { eventId: EVENT_ID, items: [] } }));

    expect(zeroQty.status).toBe(400);
    expect(noLines.status).toBe(400);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventStaff.findUnique).not.toHaveBeenCalled();
  });
});

/**
 * The role matrix itself (design line 349): `CAJA` = cash sessions + POS
 * sales, `CANTINA` = POS sales + delivery, `PUERTA` = door only — and every
 * capability decision that existed BEFORE task 6.3 stays byte-identical.
 */
describe('6.3 role matrix extension keeps the old decisions intact', () => {
  it('grants POS sales to CAJA and CANTINA, never to PUERTA', () => {
    expect(EVENT_ROLE_CAPABILITIES.PUERTA).toEqual(['entry']);
    expect(EVENT_ROLE_CAPABILITIES.CAJA).toEqual(['cash', 'sale']);
    expect(EVENT_ROLE_CAPABILITIES.CANTINA).toEqual(['sale', 'delivery']);
    expect(EVENT_CAPABILITIES).toContain('entry');
    expect(EVENT_CAPABILITIES).toContain('cash');
    expect(EVENT_CAPABILITIES).toContain('sale');
    expect(EVENT_CAPABILITIES).toContain('delivery');
  });

  it('mirrors the pre-existing behavior assertions of the 3.4 matrix tests', () => {
    expect(roleAllows('CAJA', 'entry')).toBe(false);
    expect(roleAllows('CAJA', 'delivery')).toBe(false);
    expect(roleAllows('CAJA', 'cash')).toBe(true);
    expect(roleAllows('PUERTA', 'cash')).toBe(false);
    expect(() => assertRoleCapability('PUERTA', 'cash')).toThrowError(
      expect.objectContaining({ status: 403 })
    );
    expect(roleAllows('CANTINA', 'cash')).toBe(false);
    expect(() => assertRoleCapability('CANTINA', 'cash')).toThrowError(
      expect.objectContaining({ status: 403 })
    );
    // New decision, same deny-by-default shape: the door never sells.
    expect(roleAllows('PUERTA', 'sale')).toBe(false);
    expect(() => assertRoleCapability('PUERTA', 'sale')).toThrowError(
      expect.objectContaining({ status: 403 })
    );
  });
});
