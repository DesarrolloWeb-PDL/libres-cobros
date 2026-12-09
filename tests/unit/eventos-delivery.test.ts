import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';
import { signTicketToken } from '@/lib/eventos/qr';
import { signOrderToken } from '@/lib/eventos/order-token';

/**
 * Task 6.4 (CAN-3 + CAN-4 + design D3/diagram 4) — DELIVERY redemption:
 * the handover screen loaders and the `/api/event-staff/deliveries` route.
 *
 * Unit layer (mocked Prisma): query scoping, error mapping, capability matrix
 * and the SHAPE of the confirm transaction. The store below reproduces how the
 * database arbitrates — `@@unique([token, kind])` rejects a duplicate insert
 * with P2002, the `pendingDelivery >= qty` guard matches zero rows, and the
 * `$transaction` mock restores every row on a throw, exactly as a rollback
 * would (design D3: the constraint, not application logic, is the arbiter).
 */
const { mockPrisma, mockCookies, gateMock } = vi.hoisted(() => ({
  mockPrisma: {
    eventStaff: { findUnique: vi.fn() },
    eventOrder: { findUnique: vi.fn() },
    eventProductComponent: { findMany: vi.fn() },
    eventProduct: { updateMany: vi.fn() },
    eventRedemption: { create: vi.fn() },
    $transaction: vi.fn(),
  },
  mockCookies: vi.fn(),
  gateMock: { isEventsEnabled: vi.fn() },
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));
vi.mock('@/lib/eventos/gate', () => ({ isEventsEnabled: gateMock.isEventsEnabled }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));

import { GET as previewDelivery, POST as confirmDelivery } from '@/app/api/event-staff/deliveries/route';
import { loadDeliveryPreview } from '@/app/api/event-staff/deliveries/preview';
import { loadHandoverPage, loadStaffLogin } from '@/app/event-staff/staff-screens';
import { createEventStaffSession, EVENT_STAFF_SESSION_COOKIE } from '@/lib/eventos/guard';

// Must be set at module scope: the session/order HMAC reads it when called
// inside tests, before any beforeEach would run if placement drifted.
process.env.NEXTAUTH_SECRET = 'unit-test-secret';
process.env.EVENTS_QR_SECRET = 'order-token-secret';

const EVENT_ID = 'e1';
const STAFF_ID = 'staff-1';
const ORDER_ID = 'ord-1';
const TOKEN = signOrderToken(ORDER_ID, EVENT_ID);

interface StoreProduct {
  id: string;
  eventId: string;
  name: string;
  stock: number;
  pendingDelivery: number;
}

interface StoreOrder {
  id: string;
  eventId: string;
  status: string;
  total: Prisma.Decimal;
  items: { productId: string | null; qty: number }[];
}

interface StoreComponent {
  eventId: string;
  comboId: string;
  componentId: string;
  qty: number;
}

interface StoreRedemption {
  token: string;
  kind: string;
  eventId: string;
  orderId: string | null;
}

interface Store {
  products: StoreProduct[];
  orders: StoreOrder[];
  components: StoreComponent[];
  redemptions: StoreRedemption[];
}

let store: Store;

function product(partial: Partial<StoreProduct> = {}): StoreProduct {
  return {
    id: 'p-agua',
    eventId: EVENT_ID,
    name: 'Agua',
    stock: 5,
    pendingDelivery: 2,
    ...partial,
  };
}

/**
 * Default fixture: a PAID order with one combo line (expanded at handover)
 * and one plain product line, plus a ticket line that must be skipped —
 * `EventOrderItem` rows hold TOP-LEVEL lines (task 6.3 contract), so the
 * preview expands combos with the same component lookup `sellProduct` uses.
 */
function installDefaultStore(): void {
  store = {
    products: [
      product({ id: 'p-combo', name: 'Combo', stock: 4, pendingDelivery: 1 }),
      product({ id: 'p-papas', name: 'Papas fritas', stock: 10, pendingDelivery: 4 }),
      product({ id: 'p-cerveza', name: 'Cerveza', stock: 8, pendingDelivery: 2 }),
      product({ id: 'p-agua', name: 'Agua', stock: 5, pendingDelivery: 2 }),
    ],
    orders: [
      {
        id: ORDER_ID,
        eventId: EVENT_ID,
        status: 'PAID',
        total: new Prisma.Decimal('4500.50'),
        items: [
          { productId: 'p-combo', qty: 1 },
          { productId: 'p-agua', qty: 2 },
          // Ticket lines never carry stock: the preview must skip them.
          { productId: null, qty: 3 },
        ],
      },
    ],
    components: [
      { eventId: EVENT_ID, comboId: 'p-combo', componentId: 'p-papas', qty: 2 },
      { eventId: EVENT_ID, comboId: 'p-combo', componentId: 'p-cerveza', qty: 1 },
    ],
    redemptions: [],
  };
}

function findOrder(id: string): StoreOrder | undefined {
  return store.orders.find((order) => order.id === id);
}

function findProduct(id: string): StoreProduct | undefined {
  return store.products.find((entry) => entry.id === id);
}

/**
 * The guarded drains actually executed by `deliverProduct`, in order, as the
 * database saw them: one entry per `updateMany` (id + `gte` guard + decrement).
 * Used to assert the UNION drain list (top-level lines + expanded components)
 * and that no row is drained twice.
 */
function drainedRows() {
  return mockPrisma.eventProduct.updateMany.mock.calls.map((call) => {
    const args = call[0] as {
      where: { id: string; pendingDelivery?: { gte?: number } };
      data: { pendingDelivery?: { decrement?: number } };
    };
    return {
      id: args.where.id,
      gte: args.where.pendingDelivery?.gte,
      decrement: args.data.pendingDelivery?.decrement,
    };
  });
}

function seedRedemption(partial: Partial<StoreRedemption> = {}): void {
  store.redemptions.push({
    token: TOKEN,
    kind: 'ENTRY',
    eventId: EVENT_ID,
    orderId: ORDER_ID,
    ...partial,
  });
}

function request(
  opts: {
    body?: unknown;
    query?: Record<string, string>;
    role?: 'PUERTA' | 'CAJA' | 'CANTINA';
    session?: boolean;
  } = {}
): NextRequest {
  const session = createEventStaffSession({
    kind: 'staff',
    staffId: STAFF_ID,
    eventId: EVENT_ID,
    role: opts.role ?? 'CANTINA',
  });
  const url = new URL('http://localhost/api/event-staff/deliveries');
  for (const [key, value] of Object.entries(opts.query ?? {})) {
    url.searchParams.set(key, value);
  }
  return {
    cookies: {
      get: (name: string) =>
        name === EVENT_STAFF_SESSION_COOKIE && opts.session !== false ? { value: session } : undefined,
    },
    nextUrl: url,
    json: async () => opts.body ?? {},
  } as unknown as NextRequest;
}

function gateOn(): void {
  gateMock.isEventsEnabled.mockResolvedValue(true);
}

function gateOff(): void {
  gateMock.isEventsEnabled.mockResolvedValue(false);
}

/** The `EventStaff` row the guard revalidates on every request (STA-3). */
function staffRow(overrides: Record<string, unknown> = {}): void {
  mockPrisma.eventStaff.findUnique.mockResolvedValue({
    id: STAFF_ID,
    eventId: EVENT_ID,
    role: 'CANTINA',
    active: true,
    validFrom: null,
    validTo: null,
    pinExpiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000),
    event: { endsAt: new Date(Date.now() + 6 * 60 * 60 * 1000) },
    ...overrides,
  });
}

/**
 * `prisma.$transaction` mock with REAL rollback semantics: any throw
 * restores every mutated row, exactly as PostgreSQL would — which is what the
 * "no redemption row after a failed guard" assertions rely on.
 */
function installTransactionWithRollback(): void {
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mockPrisma) => unknown) => {
      const redemptions = store.redemptions.map((row) => ({ ...row }));
      const products = store.products.map((row) => ({ ...row }));
      try {
        return await fn(mockPrisma);
      } catch (error) {
        store.redemptions.splice(0, store.redemptions.length, ...redemptions);
        store.products.splice(0, store.products.length, ...products);
        throw error;
      }
    }
  );
}

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    if (typeof model === 'function') {
      (model as ReturnType<typeof vi.fn>).mockReset();
      continue;
    }
    for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  mockCookies.mockReset();
  mockCookies.mockResolvedValue({ get: () => undefined });
  gateMock.isEventsEnabled.mockReset();

  installDefaultStore();
  gateOn();
  staffRow();
  installTransactionWithRollback();

  // Order load: scoped by primary key, then re-checked against the event in
  // code (same pattern as the redemption route's ticket read).
  mockPrisma.eventOrder.findUnique.mockImplementation(
    async (args: { where: { id: string } }) => {
      const order = findOrder(args.where.id);
      if (!order) return null;
      return {
        id: order.id,
        eventId: order.eventId,
        status: order.status,
        total: order.total,
        items: order.items
          .filter((item) => item.productId !== null)
          .map((item, index) => {
            const entry = findProduct(item.productId as string);
            return {
              id: `item-${index}`,
              eventId: order.eventId,
              orderId: order.id,
              productId: item.productId,
              qty: item.qty,
              product: entry ? { name: entry.name } : null,
            };
          }),
      };
    }
  );

  // The SAME component lookup `sellProduct` uses: `{ eventId, comboId }`.
  mockPrisma.eventProductComponent.findMany.mockImplementation(
    async (args: { where: { eventId: string; comboId: string } }) =>
      store.components
        .filter(
          (component) =>
            component.eventId === args.where.eventId && component.comboId === args.where.comboId
        )
        .map((component) => {
          const entry = findProduct(component.componentId);
          return {
            eventId: component.eventId,
            comboId: component.comboId,
            componentId: component.componentId,
            qty: component.qty,
            component: entry ? { name: entry.name } : null,
          };
        })
  );

  // Conditional `pendingDelivery >= qty` decrement, arbitrated like the DB.
  mockPrisma.eventProduct.updateMany.mockImplementation(
    async (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      const where = args.where as {
        id?: string;
        eventId?: string;
        pendingDelivery?: { gte?: number };
      };
      const data = args.data as { pendingDelivery?: { decrement?: number } };
      const target = store.products.find(
        (entry) => entry.id === where.id && entry.eventId === where.eventId
      );
      if (!target) return { count: 0 };
      if (
        typeof where.pendingDelivery?.gte === 'number' &&
        target.pendingDelivery < where.pendingDelivery.gte
      ) {
        return { count: 0 };
      }
      if (typeof data.pendingDelivery?.decrement === 'number') {
        target.pendingDelivery -= data.pendingDelivery.decrement;
      }
      return { count: 1 };
    }
  );

  // `@@unique([token, kind])` as the database enforces it: duplicate => P2002.
  mockPrisma.eventRedemption.create.mockImplementation(
    async (args: { data: Record<string, unknown> }) => {
      const duplicate = store.redemptions.some(
        (row) => row.token === args.data.token && row.kind === args.data.kind
      );
      if (duplicate) {
        throw Object.assign(
          new Error('Unique constraint failed on the fields: (`token`,`kind`)'),
          { code: 'P2002' }
        );
      }
      const row: StoreRedemption = {
        token: args.data.token as string,
        kind: args.data.kind as string,
        eventId: args.data.eventId as string,
        orderId: (args.data.orderId as string | null) ?? null,
      };
      store.redemptions.push(row);
      return { id: `red-${store.redemptions.length}`, createdAt: new Date('2026-06-01T20:00:00.000Z') };
    }
  );

  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
  process.env.EVENTS_QR_SECRET = 'order-token-secret';
});

// ---------------------------------------------------------------------------
// Staff screen loaders (mirroring `public-page.ts`: gate first, one shape of
// absence, no DOM — the repo tests loaders, not React).
// ---------------------------------------------------------------------------

describe('6.4 handover screen loader (gate + session)', () => {
  it('answers notFound while the gate is off, without reading a session', async () => {
    gateOff();

    const result = await loadHandoverPage(EVENT_ID);

    expect(result).toEqual({ notFound: true });
    expect(gateMock.isEventsEnabled).toHaveBeenCalledTimes(1);
    expect(mockCookies).not.toHaveBeenCalled();
  });

  it('redirects to login when there is no staff session', async () => {
    const result = await loadHandoverPage(EVENT_ID);

    expect(result).toEqual({ notFound: false, redirectToLogin: true });
  });

  it('redirects to login when the cookie is not a valid staff session', async () => {
    mockCookies.mockResolvedValue({ get: () => ({ value: 'forged.token' }) });

    const result = await loadHandoverPage(EVENT_ID);

    expect(result).toEqual({ notFound: false, redirectToLogin: true });
  });

  it('redirects to login when the session belongs to ANOTHER event', async () => {
    const foreign = createEventStaffSession({
      kind: 'staff',
      staffId: STAFF_ID,
      eventId: 'e-other',
      role: 'CANTINA',
    });
    mockCookies.mockResolvedValue({
      get: (name: string) => (name === EVENT_STAFF_SESSION_COOKIE ? { value: foreign } : undefined),
    });

    const result = await loadHandoverPage(EVENT_ID);

    expect(result).toEqual({ notFound: false, redirectToLogin: true });
  });

  it('renders the screen for a valid session of this event', async () => {
    const session = createEventStaffSession({
      kind: 'staff',
      staffId: STAFF_ID,
      eventId: EVENT_ID,
      role: 'CANTINA',
    });
    mockCookies.mockResolvedValue({
      get: (name: string) => (name === EVENT_STAFF_SESSION_COOKIE ? { value: session } : undefined),
    });

    const result = await loadHandoverPage(EVENT_ID);

    expect(result).toEqual({
      notFound: false,
      redirectToLogin: false,
      session: { kind: 'staff', staffId: STAFF_ID, eventId: EVENT_ID, role: 'CANTINA' },
    });
  });
});

describe('6.4 login screen loader', () => {
  it('answers notFound while the gate is off (D9: the subsystem looks absent)', async () => {
    gateOff();

    expect(await loadStaffLogin()).toEqual({ notFound: true });
    expect(gateMock.isEventsEnabled).toHaveBeenCalledTimes(1);
  });

  it('shows the form for any event id without disclosing whether it exists', async () => {
    // The loader takes NO event id: it cannot look one up, so an unknown
    // event and a real one render the same screen; only the API's generic
    // 401 can answer afterwards.
    expect(await loadStaffLogin()).toEqual({ notFound: false });
    expect(mockPrisma.eventStaff.findUnique).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Preview loader: token verification, event scoping, combo expansion.
// ---------------------------------------------------------------------------

describe('6.4 preview loader — invalid input is an error state with NO order data', () => {
  it('answers notFound while the gate is off, without reading any order', async () => {
    gateOff();

    const result = await loadDeliveryPreview(EVENT_ID, TOKEN);

    expect(result).toEqual({ notFound: true });
    expect(mockPrisma.eventOrder.findUnique).not.toHaveBeenCalled();
  });

  it('answers notFound for a tampered token with NO order data', async () => {
    const forged = `${TOKEN.slice(0, -1)}${TOKEN.endsWith('A') ? 'B' : 'A'}`;

    const result = await loadDeliveryPreview(EVENT_ID, forged);

    expect(result).toEqual({ notFound: true });
    expect(mockPrisma.eventOrder.findUnique).not.toHaveBeenCalled();
  });

  it('answers notFound for a TICKET token (wrong shape never reaches an order)', async () => {
    const ticket = signTicketToken({ ticketId: 'tick-1', eventId: EVENT_ID, nonce: 'n-1' });

    expect(await loadDeliveryPreview(EVENT_ID, ticket)).toEqual({ notFound: true });
    expect(mockPrisma.eventOrder.findUnique).not.toHaveBeenCalled();
  });

  it('answers notFound for a token minted for ANOTHER event', async () => {
    const foreign = signOrderToken(ORDER_ID, 'e-other');

    expect(await loadDeliveryPreview(EVENT_ID, foreign)).toEqual({ notFound: true });
    expect(mockPrisma.eventOrder.findUnique).not.toHaveBeenCalled();
  });

  it('answers notFound for an unknown order id', async () => {
    expect(await loadDeliveryPreview(EVENT_ID, signOrderToken('ghost', EVENT_ID))).toEqual({
      notFound: true,
    });
  });

  it('answers notFound when the order row belongs to a different event', async () => {
    // Defensive scope check: a genuine token whose order was minted elsewhere
    // (signer error, stale id) must not leak another event's contents.
    store.orders.push({
      id: 'ord-x',
      eventId: 'e-other',
      status: 'PAID',
      total: new Prisma.Decimal('100'),
      items: [{ productId: 'p-agua', qty: 1 }],
    });

    const result = await loadDeliveryPreview(EVENT_ID, signOrderToken('ord-x', EVENT_ID));

    expect(result).toEqual({ notFound: true });
  });
});

describe('6.4 preview loader — the screen shows EACH item and exact quantity', () => {
  it('expands a combo to its components with exact quantities (spec scenario)', async () => {
    const result = await loadDeliveryPreview(EVENT_ID, TOKEN);

    if (result.notFound) throw new Error('expected the order to preview');

    expect(result.order.orderId).toBe(ORDER_ID);
    expect(result.order.status).toBe('PAID');
    // Money stays a Decimal on the way out (design D7).
    expect(result.order.total).toBeInstanceOf(Prisma.Decimal);
    expect(result.order.total.toFixed(2)).toBe('4500.50');
    // Combo line (x1) -> 2 Papas + 1 Cerveza; plain line -> Agua x2; the
    // ticket line is skipped: only goods are physically handed over.
    expect(result.order.items).toEqual([
      { productId: 'p-papas', name: 'Papas fritas', qty: 2 },
      { productId: 'p-cerveza', name: 'Cerveza', qty: 1 },
      { productId: 'p-agua', name: 'Agua', qty: 2 },
    ]);
  });

  it('multiplies component quantities by the line quantity', async () => {
    const order = findOrder(ORDER_ID);
    if (!order) throw new Error('fixture order missing');
    order.items = [{ productId: 'p-combo', qty: 2 }];

    const result = await loadDeliveryPreview(EVENT_ID, TOKEN);

    if (result.notFound) throw new Error('expected the order to preview');
    expect(result.order.items).toEqual([
      { productId: 'p-papas', name: 'Papas fritas', qty: 4 },
      { productId: 'p-cerveza', name: 'Cerveza', qty: 2 },
    ]);
    // The SAME lookup `sellProduct` performs: scoped to this event + combo
    // (the response also resolves component names for the screen).
    expect(mockPrisma.eventProductComponent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: EVENT_ID, comboId: 'p-combo' } })
    );
  });

  it('aggregates repeated products into one line with the summed quantity', async () => {
    const order = findOrder(ORDER_ID);
    if (!order) throw new Error('fixture order missing');
    order.items = [
      { productId: 'p-agua', qty: 1 },
      { productId: 'p-agua', qty: 2 },
    ];

    const result = await loadDeliveryPreview(EVENT_ID, TOKEN);

    if (result.notFound) throw new Error('expected the order to preview');
    expect(result.order.items).toEqual([{ productId: 'p-agua', name: 'Agua', qty: 3 }]);
  });
});

// ---------------------------------------------------------------------------
// GET — PREVIEW endpoint.
// ---------------------------------------------------------------------------

describe('6.4 GET /api/event-staff/deliveries (PREVIEW)', () => {
  function previewQuery(): Record<string, string> {
    return { eventId: EVENT_ID, token: TOKEN };
  }

  it('lets CANTINA preview the expanded handover list with no buyer PII', async () => {
    const response = await previewDelivery(request({ query: previewQuery() }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.orderId).toBe(ORDER_ID);
    expect(body.data.status).toBe('PAID');
    expect(body.data.items).toEqual([
      { productId: 'p-papas', name: 'Papas fritas', qty: 2 },
      { productId: 'p-cerveza', name: 'Cerveza', qty: 1 },
      { productId: 'p-agua', name: 'Agua', qty: 2 },
    ]);
    // The preview response shape is unchanged by the drain bookkeeping: the
    // screen never sees the combo-row drain lines (display stays physical
    // items only).
    expect(Object.keys(body.data).sort()).toEqual([
      'eventId',
      'items',
      'orderId',
      'status',
      'total',
    ]);
    // Design D6: the handover response carries order data only, never the
    // buyer name/email/phone stored on the order row.
    expect(JSON.stringify(body)).not.toMatch(/buyer/i);
  });

  it('denies PUERTA on the delivery capability with 403 (role matrix)', async () => {
    const response = await previewDelivery(request({ query: previewQuery(), role: 'PUERTA' }));

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe('FORBIDDEN');
    expect(mockPrisma.eventOrder.findUnique).not.toHaveBeenCalled();
  });

  it('denies CAJA on the delivery capability with 403 (role matrix)', async () => {
    const response = await previewDelivery(request({ query: previewQuery(), role: 'CAJA' }));

    expect(response.status).toBe(403);
    expect(mockPrisma.eventOrder.findUnique).not.toHaveBeenCalled();
  });

  it('answers 401 without a staff session', async () => {
    const response = await previewDelivery(
      request({ query: previewQuery(), session: false })
    );

    expect(response.status).toBe(401);
    expect(mockPrisma.eventOrder.findUnique).not.toHaveBeenCalled();
  });

  it('answers a PLAIN 404 while the gate is off (D9)', async () => {
    gateOff();

    const response = await previewDelivery(request({ query: previewQuery() }));

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: 'Not found',
      details: 'Not found',
      code: 'NOT_FOUND',
    });
    expect(mockPrisma.eventOrder.findUnique).not.toHaveBeenCalled();
  });

  it('answers a plain 404 for an invalid token, with no disclosure', async () => {
    const response = await previewDelivery(
      request({ query: { eventId: EVENT_ID, token: 'not-a-token' } })
    );

    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe('NOT_FOUND');
    expect(mockPrisma.eventOrder.findUnique).not.toHaveBeenCalled();
  });

  it('rejects a query without eventId or token before touching the guard', async () => {
    const response = await previewDelivery(request({ query: { eventId: EVENT_ID } }));

    expect(response.status).toBe(400);
    expect(mockPrisma.eventStaff.findUnique).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// POST — CONFIRM: the transactional insert + per-component guards.
// ---------------------------------------------------------------------------

describe('6.4 POST /api/event-staff/deliveries (CONFIRM)', () => {
  function confirmRequest(overrides: Parameters<typeof request>[0] = {}): NextRequest {
    return request({ body: { eventId: EVENT_ID, token: TOKEN }, ...overrides });
  }

  it('drains the combo row AND every expanded component (the full sale fan-out)', async () => {
    const response = await confirmDelivery(
      confirmRequest({ body: { eventId: EVENT_ID, token: TOKEN } })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({
      eventId: EVENT_ID,
      orderId: ORDER_ID,
      kind: 'DELIVERY',
      deliveredAt: expect.anything(),
    });
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);

    // The redemption row: kind DELIVERY, scoped to event + order + staff.
    expect(store.redemptions).toEqual([
      { token: TOKEN, kind: 'DELIVERY', eventId: EVENT_ID, orderId: ORDER_ID },
    ]);

    // Union semantics (parent decision A): `sellProduct` moved the SOLD row
    // itself plus every component, so confirm drains top-level lines UNION
    // expanded components — Combo x1 -> combo -1, Papas -2, Cerveza -1;
    // Agua x2 -> -2. The screen still shows only the physical items; the
    // combo row drains silently because `sellProduct` incremented it.
    expect(findProduct('p-combo')).toMatchObject({ pendingDelivery: 0, stock: 4 });
    expect(findProduct('p-papas')).toMatchObject({ pendingDelivery: 2, stock: 10 });
    expect(findProduct('p-cerveza')).toMatchObject({ pendingDelivery: 1, stock: 8 });
    expect(findProduct('p-agua')).toMatchObject({ pendingDelivery: 0, stock: 5 });

    // Exact drain list: combo row + both components + the plain line, each
    // exactly once — the union, never a double-drain of any row. The guard is
    // `pendingDelivery >= qty` inside `deliverProduct` (stock.ts), never
    // app-side arithmetic.
    expect(drainedRows()).toEqual([
      { id: 'p-combo', gte: 1, decrement: 1 },
      { id: 'p-papas', gte: 2, decrement: 2 },
      { id: 'p-cerveza', gte: 1, decrement: 1 },
      { id: 'p-agua', gte: 2, decrement: 2 },
    ]);
  });

  it('drains a simple product line exactly once', async () => {
    const order = findOrder(ORDER_ID);
    if (!order) throw new Error('fixture order missing');
    order.items = [{ productId: 'p-agua', qty: 2 }];

    const response = await confirmDelivery(
      confirmRequest({ body: { eventId: EVENT_ID, token: TOKEN } })
    );

    expect(response.status).toBe(200);
    // Top-level line == physical item: union collapses to ONE guarded drain.
    expect(drainedRows()).toEqual([{ id: 'p-agua', gte: 2, decrement: 2 }]);
    expect(findProduct('p-agua')).toMatchObject({ pendingDelivery: 0 });
  });

  it('drains a componentless combo exactly once', async () => {
    store.products.push(
      product({ id: 'p-vacio', name: 'Combo sin componentes', pendingDelivery: 3 })
    );
    const order = findOrder(ORDER_ID);
    if (!order) throw new Error('fixture order missing');
    order.items = [{ productId: 'p-vacio', qty: 3 }];

    const response = await confirmDelivery(
      confirmRequest({ body: { eventId: EVENT_ID, token: TOKEN } })
    );

    expect(response.status).toBe(200);
    // No component rows: the line's own row is both the bookkeeping row and
    // the physical item — exactly ONE drain, never a double count.
    expect(drainedRows()).toEqual([{ id: 'p-vacio', gte: 3, decrement: 3 }]);
    expect(findProduct('p-vacio')).toMatchObject({ pendingDelivery: 0 });
  });

  it('aggregates a product reached both top-level and as a component into ONE drain', async () => {
    // Standalone Papas x2 + Combo (component Papas x2 per combo): the sale
    // incremented Papas by 4 across two lines, so the union drains it ONCE
    // with the summed quantity — one guarded statement per distinct row.
    const papas = findProduct('p-papas');
    if (!papas) throw new Error('fixture product missing');
    papas.pendingDelivery = 4;
    const order = findOrder(ORDER_ID);
    if (!order) throw new Error('fixture order missing');
    order.items = [
      { productId: 'p-papas', qty: 2 },
      { productId: 'p-combo', qty: 1 },
    ];

    const response = await confirmDelivery(
      confirmRequest({ body: { eventId: EVENT_ID, token: TOKEN } })
    );

    expect(response.status).toBe(200);
    expect(drainedRows()).toEqual([
      { id: 'p-papas', gte: 4, decrement: 4 },
      { id: 'p-combo', gte: 1, decrement: 1 },
      { id: 'p-cerveza', gte: 1, decrement: 1 },
    ]);
    expect(findProduct('p-papas')).toMatchObject({ pendingDelivery: 0 });
  });

  it('double delivery at two stations: the second hits the constraint -> 409, one row survives', async () => {
    const first = await confirmDelivery(
      confirmRequest({ body: { eventId: EVENT_ID, token: TOKEN } })
    );
    expect(first.status).toBe(200);

    const papasAfterFirst = findProduct('p-papas')?.pendingDelivery;

    const second = await confirmDelivery(
      confirmRequest({ body: { eventId: EVENT_ID, token: TOKEN } })
    );
    const body = await second.json();

    expect(second.status).toBe(409);
    expect(body.code).toBe('ALREADY_DELIVERED');
    expect(body.error).toMatch(/ya entregado/i);
    // The rollback leaves the FIRST delivery intact and the second attempt
    // moved nothing: exactly one DELIVERY row, pools unchanged.
    expect(store.redemptions.filter((row) => row.kind === 'DELIVERY')).toHaveLength(1);
    expect(findProduct('p-papas')?.pendingDelivery).toBe(papasAfterFirst);
  });

  it('an ENTRY redemption does not satisfy a DELIVERY of the same token', async () => {
    seedRedemption({ kind: 'ENTRY' }); // the door already scanned this token

    const response = await confirmDelivery(
      confirmRequest({ body: { eventId: EVENT_ID, token: TOKEN } })
    );

    expect(response.status).toBe(200);
    // One ENTRY + one DELIVERY on the SAME token: the unique key is per kind,
    // so both are allowed (spec scenario "Same token, different kinds").
    expect(store.redemptions.map((row) => row.kind).sort()).toEqual(['DELIVERY', 'ENTRY']);
  });

  it('the SAME token holding ENTRY + one DELIVERY allows no SECOND delivery', async () => {
    seedRedemption({ kind: 'ENTRY' });
    const first = await confirmDelivery(
      confirmRequest({ body: { eventId: EVENT_ID, token: TOKEN } })
    );
    expect(first.status).toBe(200);

    const second = await confirmDelivery(
      confirmRequest({ body: { eventId: EVENT_ID, token: TOKEN } })
    );

    expect(second.status).toBe(409);
    expect((await second.json()).code).toBe('ALREADY_DELIVERED');
    expect(store.redemptions.filter((row) => row.kind === 'DELIVERY')).toHaveLength(1);
    expect(store.redemptions.filter((row) => row.kind === 'ENTRY')).toHaveLength(1);
  });

  it('a zero-row pendingDelivery guard rolls back the WHOLE transaction (no redemption row)', async () => {
    // The combo row and Papas can cover their units, Cerveza cannot cover 1:
    // the third guard matches zero rows AFTER the redemption insert and the
    // first two decrements.
    const cerveza = findProduct('p-cerveza');
    if (!cerveza) throw new Error('fixture product missing');
    cerveza.pendingDelivery = 0;

    const response = await confirmDelivery(
      confirmRequest({ body: { eventId: EVENT_ID, token: TOKEN } })
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('STOCK_INCONSISTENT');
    expect(JSON.stringify(body)).not.toMatch(/pendingDelivery|P2002/i);
    // NOTHING survived: no redemption row, no partial stock movement — the
    // combo-row drain that ran first is restored together with the rest.
    expect(store.redemptions).toEqual([]);
    expect(findProduct('p-combo')?.pendingDelivery).toBe(1);
    expect(findProduct('p-papas')?.pendingDelivery).toBe(4);
    expect(findProduct('p-cerveza')?.pendingDelivery).toBe(0);
    expect(findProduct('p-agua')?.pendingDelivery).toBe(2);
  });

  it('rejects a non-PAID order with 409 and NO write', async () => {
    const order = findOrder(ORDER_ID);
    if (!order) throw new Error('fixture order missing');
    order.status = 'PENDING';

    const response = await confirmDelivery(
      confirmRequest({ body: { eventId: EVENT_ID, token: TOKEN } })
    );

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('ORDER_NOT_PAID');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(store.redemptions).toEqual([]);
  });

  it('answers a plain 404 for an invalid token BEFORE any write', async () => {
    const response = await confirmDelivery(
      confirmRequest({ body: { eventId: EVENT_ID, token: 'garbage' } })
    );

    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe('NOT_FOUND');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(store.redemptions).toEqual([]);
  });

  it('answers a PLAIN 404 while the gate is off, before any write (D9)', async () => {
    gateOff();

    const response = await confirmDelivery(
      confirmRequest({ body: { eventId: EVENT_ID, token: TOKEN } })
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: 'Not found',
      details: 'Not found',
      code: 'NOT_FOUND',
    });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('denies PUERTA on confirm with 403 and no write', async () => {
    const response = await confirmDelivery(
      confirmRequest({ body: { eventId: EVENT_ID, token: TOKEN }, role: 'PUERTA' })
    );

    expect(response.status).toBe(403);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(store.redemptions).toEqual([]);
  });

  it('rejects a body without a token before touching the guard', async () => {
    const response = await confirmDelivery(confirmRequest({ body: { eventId: EVENT_ID } }));

    expect(response.status).toBe(400);
    expect(mockPrisma.eventStaff.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});
