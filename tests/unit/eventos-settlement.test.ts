import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';

/**
 * Phase 7 (tasks 7.1–7.5, spec `event-settlement`) — settlement math and the
 * `POST /api/eventos/[id]/settlement` endpoint, unit layer (mocked Prisma).
 *
 * | Task | What this file pins down                                          |
 * |------|-------------------------------------------------------------------|
 * | 7.1  | guard order (404 / 409 not CLOSED / 409 open session / 409 second), ONE transaction (insert + CLOSED → SETTLED), rollback |
 * | 7.2  | issued vs redeemed vs unredeemed, `@@unique([token, kind])` proof  |
 * | 7.3  | stock sold vs delivered incl. the combo shared-row hazard          |
 * | 7.4  | platform fee for FIXED / PERCENTAGE / MIXED in exact `Decimal`     |
 * | 7.5  | cash arqueo: summed `closingCount` vs recorded POS sales           |
 *
 * The mocks behave like the database: every read honors its `where` clause
 * (eventId, status, kind), and the DEFAULT fixture always carries a second
 * event's rows, so a missing scope filter would visibly leak into totals.
 */
const { mockPrisma, mockGetServerSession, mockCookies } = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: { findFirst: vi.fn() },
    eventOrganizer: { findUnique: vi.fn() },
    event: { findUnique: vi.fn(), updateMany: vi.fn() },
    eventTicket: { count: vi.fn() },
    eventRedemption: { count: vi.fn() },
    eventOrder: { findMany: vi.fn() },
    eventCashSession: { findFirst: vi.fn(), findMany: vi.fn() },
    eventOrderItem: { findMany: vi.fn() },
    eventProductComponent: { findMany: vi.fn() },
    eventProduct: { findMany: vi.fn() },
    eventContract: { findUnique: vi.fn() },
    eventSettlement: { findUnique: vi.fn(), create: vi.fn() },
    $transaction: vi.fn(),
  },
  mockGetServerSession: vi.fn(),
  mockCookies: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next-auth', () => ({ getServerSession: mockGetServerSession }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));

import { POST as settle } from '@/app/api/eventos/[id]/settlement/route';
import {
  SettlementError,
  computePlatformFee,
  computeQuotePlatformFee,
  computeSettlementTotals,
  QUOTE_ERROR_TEXT,
  type QuoteLineRow,
} from '@/lib/eventos/settlement';

const EVENT_ID = 'e1';
const OTHER_EVENT_ID = 'e2';
const ORGANIZER_ID = 'org-1';

// ---------------------------------------------------------------------------
// In-memory stand-in for the event's rows. Every `installX` mock filters the
// backing array the way PostgreSQL would, so a code path that forgets an
// `eventId` in its WHERE clause reads the foreign rows and the totals drift.
// ---------------------------------------------------------------------------
interface Db {
  tickets: Array<{ eventId: string }>;
  redemptions: Array<{ eventId: string; token: string; kind: string }>;
  orders: Array<{
    id: string;
    eventId: string;
    status: string;
    gateway: string | null;
    total: Prisma.Decimal;
  }>;
  sessions: Array<{
    eventId: string;
    status: string;
    closingCount: Prisma.Decimal | null;
  }>;
  items: Array<{
    eventId: string;
    orderId: string;
    productId: string | null;
    qty: number;
  }>;
  components: Array<{
    eventId: string;
    comboId: string;
    componentId: string;
    qty: number;
  }>;
  products: Array<{ eventId: string; pendingDelivery: number }>;
  contract: {
    eventId: string;
    feeMode: 'FIXED' | 'PERCENTAGE' | 'MIXED';
    fixedAmount: Prisma.Decimal | null;
    percentage: Prisma.Decimal | null;
  } | null;
}

/** Foreign noise present in EVERY test: only an unscoped read would see it. */
function foreignNoise(): Db {
  return {
    tickets: [{ eventId: OTHER_EVENT_ID }, { eventId: OTHER_EVENT_ID }],
    redemptions: [{ eventId: OTHER_EVENT_ID, token: 'foreign', kind: 'ENTRY' }],
    orders: [
      {
        id: 'ob-1',
        eventId: OTHER_EVENT_ID,
        status: 'PAID',
        gateway: 'POS',
        total: new Prisma.Decimal('999999'),
      },
      {
        id: 'ob-2',
        eventId: OTHER_EVENT_ID,
        status: 'PENDING',
        gateway: 'STRIPE',
        total: new Prisma.Decimal('888888'),
      },
    ],
    sessions: [
      {
        eventId: OTHER_EVENT_ID,
        status: 'CLOSED',
        closingCount: new Prisma.Decimal('777777'),
      },
    ],
    items: [
      { eventId: OTHER_EVENT_ID, orderId: 'ob-1', productId: 'pb', qty: 40 },
    ],
    components: [
      {
        eventId: OTHER_EVENT_ID,
        comboId: 'cb',
        componentId: 'pb2',
        qty: 2,
      },
    ],
    products: [{ eventId: OTHER_EVENT_ID, pendingDelivery: 66 }],
    contract: null,
  };
}

let db: Db = foreignNoise();

/** The settlement row the (mocked) transaction committed, or null after rollback. */
let settlementRow: Record<string, unknown> | null = null;

function dec(value: string): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

/**
 * DB-like reads: each mock applies the same filters the real query would
 * (eventId always, plus status / kind / the PAID-order relation where the
 * code asks for them).
 */
function installTotalsReads(): void {
  mockPrisma.eventTicket.count.mockImplementation(
    async (args: { where: { eventId: string } }) =>
      db.tickets.filter((row) => row.eventId === args.where.eventId).length
  );

  mockPrisma.eventRedemption.count.mockImplementation(
    async (args: { where: { eventId: string; kind: string } }) =>
      db.redemptions.filter(
        (row) => row.eventId === args.where.eventId && row.kind === args.where.kind
      ).length
  );

  mockPrisma.eventOrder.findMany.mockImplementation(
    async (args: { where: { eventId: string; status: string } }) =>
      db.orders.filter(
        (row) => row.eventId === args.where.eventId && row.status === args.where.status
      )
  );

  mockPrisma.eventCashSession.findMany.mockImplementation(
    async (args: { where: { eventId: string; status: string } }) =>
      db.sessions.filter(
        (row) => row.eventId === args.where.eventId && row.status === args.where.status
      )
  );

  mockPrisma.eventOrderItem.findMany.mockImplementation(
    async (args: {
      where: {
        eventId: string;
        productId?: { not: null };
        order?: { status: string };
      };
    }) =>
      db.items.filter(
        (item) =>
          item.eventId === args.where.eventId &&
          item.productId !== null &&
          db.orders.some(
            (order) =>
              order.id === item.orderId &&
              order.eventId === item.eventId &&
              order.status === args.where.order?.status
          )
      )
  );

  mockPrisma.eventProductComponent.findMany.mockImplementation(
    async (args: { where: { eventId: string } }) =>
      db.components.filter((row) => row.eventId === args.where.eventId)
  );

  mockPrisma.eventProduct.findMany.mockImplementation(
    async (args: { where: { eventId: string } }) =>
      db.products.filter((row) => row.eventId === args.where.eventId)
  );

  mockPrisma.eventContract.findUnique.mockImplementation(
    async (args: { where: { eventId: string } }) =>
      db.contract && db.contract.eventId === args.where.eventId
        ? { ...db.contract }
        : null
  );
}

// ---------------------------------------------------------------------------
// Request / guard harness (same shape as the sibling organizer routes)
// ---------------------------------------------------------------------------
function request(opts: { query?: Record<string, string> } = {}): NextRequest {
  const url = new URL(`http://localhost/api/eventos/${EVENT_ID}/settlement`);
  for (const [k, v] of Object.entries({
    organizerId: ORGANIZER_ID,
    ...(opts.query ?? {}),
  })) {
    url.searchParams.set(k, v);
  }
  return {
    cookies: { get: () => undefined },
    nextUrl: url,
    json: async () => ({}),
  } as unknown as NextRequest;
}

function withParams(id: string) {
  return { params: Promise.resolve({ id }) };
}

function gateOn(): void {
  mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });
}

/** The event row `requireOwnedEvent` and `transitionEvent` both read. */
function eventRow(status: string, organizerId = ORGANIZER_ID): void {
  mockPrisma.eventOrganizer.findUnique.mockResolvedValue({
    id: ORGANIZER_ID,
    clubId: null,
  });
  mockPrisma.event.findUnique.mockResolvedValue({
    id: EVENT_ID,
    organizerId,
    status,
  });
  mockPrisma.event.updateMany.mockResolvedValue({ count: 1 });
}

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    // `$transaction` is a bare `vi.fn()`, not a delegate object (same guard
    // as `eventos-ticket-types.test.ts`).
    if (typeof model !== 'object' || model === null) continue;
    for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  (mockPrisma.$transaction as ReturnType<typeof vi.fn>).mockReset();
  mockGetServerSession.mockReset();
  mockCookies.mockReset();
  mockCookies.mockResolvedValue({ get: () => undefined });
  mockGetServerSession.mockResolvedValue({
    user: { id: 'admin-1', institutionId: null },
  });

  db = foreignNoise();
  // Every event in these tests is CLOSED with its own contract unless a test
  // overrides it; the foreign contract stays absent (null) by construction.
  db.contract = {
    eventId: EVENT_ID,
    feeMode: 'FIXED',
    fixedAmount: dec('0'),
    percentage: null,
  };
  settlementRow = null;

  gateOn();
  installTotalsReads();
  mockPrisma.eventCashSession.findFirst.mockResolvedValue(null);
  mockPrisma.eventSettlement.findUnique.mockResolvedValue(null);
  mockPrisma.eventSettlement.create.mockImplementation(
    async (args: { data: Record<string, unknown> }) => {
      settlementRow = {
        id: 'set-1',
        computedAt: new Date('2026-12-09T12:00:00.000Z'),
        ...args.data,
      };
      return settlementRow;
    }
  );
  // Interactive transaction that COMMITS on a normal return and restores the
  // settlement row when the callback throws — the rollback contract task 7.1
  // requires (no settlement row without the SETTLED status, and vice versa).
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) => {
      const snapshot = settlementRow;
      try {
        return await fn(mockPrisma);
      } catch (error) {
        settlementRow = snapshot;
        throw error;
      }
    }
  );

  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
});

// ---------------------------------------------------------------------------
// 7.1 — endpoint guards and the settlement transaction
// ---------------------------------------------------------------------------
describe('7.1 settlement runs per closed event (spec "Settlement runs per closed event")', () => {
  it('rejects settlement in ON_SALE with 409 and writes nothing', async () => {
    eventRow('ON_SALE');

    const response = await settle(request(), withParams(EVENT_ID));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('EVENT_NOT_CLOSED');
    expect(body.error).toBe('Evento no cerrado');
    expect(body.details).toContain('evento cerrado');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventSettlement.create).not.toHaveBeenCalled();
    expect(mockPrisma.event.updateMany).not.toHaveBeenCalled();
  });

  it('blocks settlement while any cash session of the event is OPEN, then proceeds once closed', async () => {
    eventRow('CLOSED');
    mockPrisma.eventCashSession.findFirst.mockResolvedValue({ id: 'cs-open' });

    const blocked = await settle(request(), withParams(EVENT_ID));
    const blockedBody = await blocked.json();

    expect(blocked.status).toBe(409);
    expect(blockedBody.code).toBe('OPEN_CASH_SESSION');
    expect(blockedBody.details).toContain('hasta cerrar todas las sesiones de caja');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventSettlement.create).not.toHaveBeenCalled();

    // Every session closed (no OPEN row) → the same request now settles.
    mockPrisma.eventCashSession.findFirst.mockResolvedValue(null);
    const allowed = await settle(request(), withParams(EVENT_ID));
    expect(allowed.status).toBe(200);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('rejects a second settlement attempt via the existing eventId @unique row', async () => {
    // Race shape: this request read the event as CLOSED before a concurrent
    // settlement committed, then finds its row — guard (3) must refuse.
    eventRow('CLOSED');
    mockPrisma.eventSettlement.findUnique.mockResolvedValue({ id: 'set-1' });

    const response = await settle(request(), withParams(EVENT_ID));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('SETTLEMENT_ALREADY_EXISTS');
    expect(body.error).toBe('Evento ya liquidado');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventSettlement.create).not.toHaveBeenCalled();
  });

  it('maps the eventId @unique violation (P2002) to the same 409 idempotency answer', async () => {
    eventRow('CLOSED');
    // The read races a concurrent settlement: findUnique still sees nothing,
    // the INSERT loses on `eventId @unique` — the constraint is the arbiter.
    mockPrisma.eventSettlement.create.mockRejectedValue(
      Object.assign(
        new Error('Unique constraint failed on the constraint: `EventSettlement_eventId_key`'),
        { code: 'P2002' }
      )
    );

    const response = await settle(request(), withParams(EVENT_ID));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('SETTLEMENT_ALREADY_EXISTS');
    expect(JSON.stringify(body)).not.toMatch(/P2002|unique constraint/i);
    expect(settlementRow).toBeNull();
  });

  it('answers plain 404 for an unknown or foreign event (no disclosure)', async () => {
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({
      id: ORGANIZER_ID,
      clubId: null,
    });

    mockPrisma.event.findUnique.mockResolvedValue(null);
    const unknown = await settle(request(), withParams('missing'));
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({
      error: 'Not found',
      details: 'Not found',
      code: 'NOT_FOUND',
    });

    // Belongs to ANOTHER organizer: reported as absent, never as forbidden.
    mockPrisma.event.findUnique.mockResolvedValue({
      id: EVENT_ID,
      organizerId: 'org-other',
      status: 'CLOSED',
    });
    const foreign = await settle(request(), withParams(EVENT_ID));
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual({
      error: 'Not found',
      details: 'Not found',
      code: 'NOT_FOUND',
    });

    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventSettlement.create).not.toHaveBeenCalled();
  });

  it('answers 401 without a session, 403 without an organizer selection, plain 404 with the gate off', async () => {
    eventRow('CLOSED');

    mockGetServerSession.mockResolvedValue(null);
    const unauthenticated = await settle(request(), withParams(EVENT_ID));
    expect(unauthenticated.status).toBe(401);
    expect((await unauthenticated.json()).code).toBe('UNAUTHORIZED');

    mockGetServerSession.mockResolvedValue({
      user: { id: 'admin-1', institutionId: null },
    });
    const noOrganizer = await settle(request({ query: { organizerId: '' } }), withParams(EVENT_ID));
    expect(noOrganizer.status).toBe(403);
    expect((await noOrganizer.json()).code).toBe('FORBIDDEN');

    gateOn();
    mockPrisma.siteConfig.findFirst.mockResolvedValue(null);
    const gated = await settle(request(), withParams(EVENT_ID));
    expect(gated.status).toBe(404);
    expect(await gated.json()).toEqual({
      error: 'Not found',
      details: 'Not found',
      code: 'NOT_FOUND',
    });

    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventSettlement.create).not.toHaveBeenCalled();
    expect(mockPrisma.event.updateMany).not.toHaveBeenCalled();
  });
});

describe('7.1 settlement transaction (insert + CLOSED → SETTLED, atomic)', () => {
  function seedHappyPath(): void {
    db.tickets = Array.from({ length: 100 }, () => ({ eventId: EVENT_ID }));
    db.redemptions = [
      ...Array.from({ length: 92 }, (_, i) => ({
        eventId: EVENT_ID,
        token: `t${i}`,
        kind: 'ENTRY',
      })),
      // DELIVERY rows live on the same table but are a different kind: they
      // must never inflate the redeemed-ticket count (7.2).
      ...Array.from({ length: 5 }, (_, i) => ({
        eventId: EVENT_ID,
        token: `d${i}`,
        kind: 'DELIVERY',
      })),
    ];
    db.orders = [
      {
        id: 'oa-1',
        eventId: EVENT_ID,
        status: 'PAID',
        gateway: 'POS',
        total: dec('7000'),
      },
      {
        id: 'oa-2',
        eventId: EVENT_ID,
        status: 'PAID',
        gateway: 'STRIPE',
        total: dec('93000'),
      },
      {
        id: 'oa-3',
        eventId: EVENT_ID,
        status: 'PENDING',
        gateway: 'MERCADOPAGO',
        total: dec('555'),
      },
      {
        id: 'oa-4',
        eventId: EVENT_ID,
        status: 'CANCELLED',
        gateway: 'STRIPE',
        total: dec('666'),
      },
    ];
    db.sessions = [
      { eventId: EVENT_ID, status: 'CLOSED', closingCount: dec('7000') },
    ];
    db.items = [
      { eventId: EVENT_ID, orderId: 'oa-1', productId: 'p1', qty: 50 },
    ];
    db.products = [{ eventId: EVENT_ID, pendingDelivery: 3 }];
    db.contract = {
      eventId: EVENT_ID,
      feeMode: 'FIXED',
      fixedAmount: dec('50000'),
      percentage: null,
    };
  }

  it('computes the full report, inserts it and transitions in ONE transaction', async () => {
    eventRow('CLOSED');
    seedHappyPath();

    const response = await settle(request(), withParams(EVENT_ID));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({
      id: 'set-1',
      eventId: EVENT_ID,
      ticketsIssued: 100,
      ticketsRedeemed: 92,
      ticketsUnredeemed: 8,
      soldQty: 50,
      deliveredQty: 47,
      stockDiff: 3, // the explicit 3-unit difference (50 sold, 47 delivered)
      // Decimal columns serialize as exact strings (design D7), never floats.
      countedCash: '7000',
      recordedPosSales: '7000',
      cashDiff: '0',
      revenue: '100000',
      platformFee: '50000',
    });
    expect(body.data.computedAt).toBe('2026-12-09T12:00:00.000Z');

    // Insert carries the computed totals verbatim.
    const created = mockPrisma.eventSettlement.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(created.data).toMatchObject({
      eventId: EVENT_ID,
      ticketsIssued: 100,
      ticketsRedeemed: 92,
      ticketsUnredeemed: 8,
      soldQty: 50,
      deliveredQty: 47,
    });
    expect((created.data.revenue as Prisma.Decimal).toString()).toBe('100000');
    expect((created.data.platformFee as Prisma.Decimal).toString()).toBe('50000');

    // The ONLY path to CLOSED → SETTLED is this endpoint's transitionEvent
    // (TransitionSchema excludes SETTLED), applied inside the same tx.
    expect(mockPrisma.event.updateMany).toHaveBeenCalledWith({
      where: { id: EVENT_ID, status: 'CLOSED' },
      data: { status: 'SETTLED' },
    });

    // Ordering: the transaction opened BEFORE the insert, and the transition
    // ran after it — all three inside one $transaction call.
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    const txOrder = mockPrisma.$transaction.mock.invocationCallOrder[0];
    const insertOrder = mockPrisma.eventSettlement.create.mock.invocationCallOrder[0];
    const transitionOrder = mockPrisma.event.updateMany.mock.invocationCallOrder[0];
    expect(txOrder).toBeLessThan(insertOrder);
    expect(insertOrder).toBeLessThan(transitionOrder);
    expect(settlementRow).not.toBeNull();
  });

  it('rolls the settlement row back when the SETTLED transition fails', async () => {
    eventRow('CLOSED');
    seedHappyPath();
    // The conditional update matches zero rows: the status changed between
    // the guard read and the write (concurrent writer) — transitionEvent
    // throws CONCURRENT_UPDATE, which must undo the insert above it.
    mockPrisma.event.updateMany.mockResolvedValue({ count: 0 });

    const response = await settle(request(), withParams(EVENT_ID));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('CONCURRENT_UPDATE');
    // No settlement row without the SETTLED status (and none was written).
    expect(mockPrisma.eventSettlement.create).toHaveBeenCalledTimes(1);
    expect(settlementRow).toBeNull();
    // The event never left CLOSED: the write matched zero rows.
    expect(mockPrisma.event.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: EVENT_ID } })
    );
  });

  it('fails with 409 CONTRACT_MISSING and writes nothing when the event has no contract', async () => {
    eventRow('CLOSED');
    db.contract = null;

    const response = await settle(request(), withParams(EVENT_ID));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('CONTRACT_MISSING');
    expect(body.error).toBe('Contrato faltante');
    expect(body.details).toContain('contrato de plataforma');
    expect(settlementRow).toBeNull();
    expect(mockPrisma.eventSettlement.create).not.toHaveBeenCalled();
    expect(mockPrisma.event.updateMany).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 7.2 — issued vs redeemed vs unredeemed
// ---------------------------------------------------------------------------
describe('7.2 issued versus redeemed tickets (spec "Issued versus redeemed tickets")', () => {
  it('reports 100 issued, 92 redeemed and 8 unredeemed', async () => {
    db.tickets = Array.from({ length: 100 }, () => ({ eventId: EVENT_ID }));
    db.redemptions = Array.from({ length: 92 }, (_, i) => ({
      eventId: EVENT_ID,
      token: `t${i}`,
      kind: 'ENTRY',
    }));

    const totals = await computeSettlementTotals(mockPrisma, EVENT_ID);

    expect(totals.ticketsIssued).toBe(100);
    expect(totals.ticketsRedeemed).toBe(92);
    expect(totals.ticketsUnredeemed).toBe(8);
    // The kind filter is what keeps DELIVERY rows out of the ticket count.
    expect(mockPrisma.eventRedemption.count).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID, kind: 'ENTRY' },
    });
  });

  it('counts a token holding ENTRY and DELIVERY once for the ENTRY total (unique key proof)', async () => {
    db.tickets = [{ eventId: EVENT_ID }];
    // `@@unique([token, kind])` allows exactly one row of each kind per
    // token: tok-1 holds BOTH kinds, tok-2 only DELIVERY. Only the ENTRY row
    // may count as a redeemed ticket — otherwise one scan would report two
    // redemptions for a single ticket.
    db.redemptions = [
      { eventId: EVENT_ID, token: 'tok-1', kind: 'ENTRY' },
      { eventId: EVENT_ID, token: 'tok-1', kind: 'DELIVERY' },
      { eventId: EVENT_ID, token: 'tok-2', kind: 'DELIVERY' },
    ];

    const totals = await computeSettlementTotals(mockPrisma, EVENT_ID);

    expect(totals.ticketsRedeemed).toBe(1);
    expect(totals.ticketsUnredeemed).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 7.3 — cantina reconciliation: sold vs delivered
// ---------------------------------------------------------------------------
describe('7.3 stock sold versus delivered (spec "Stock sold versus delivered")', () => {
  function seedItems(items: Db['items']): void {
    db.orders = [
      {
        id: 'oa-1',
        eventId: EVENT_ID,
        status: 'PAID',
        gateway: 'POS',
        total: dec('0'),
      },
    ];
    db.items = items;
  }

  it('reports matching quantities when every sold unit was delivered', async () => {
    seedItems([
      { eventId: EVENT_ID, orderId: 'oa-1', productId: 'p1', qty: 30 },
      { eventId: EVENT_ID, orderId: 'oa-1', productId: 'p2', qty: 20 },
    ]);
    db.products = [
      { eventId: EVENT_ID, pendingDelivery: 0 },
      { eventId: EVENT_ID, pendingDelivery: 0 },
    ];

    const totals = await computeSettlementTotals(mockPrisma, EVENT_ID);

    expect(totals.soldQty).toBe(50);
    expect(totals.deliveredQty).toBe(50);
    expect(totals.soldQty - totals.deliveredQty).toBe(0);
  });

  it('reports the 3-unit difference for 50 sold and 47 delivered', async () => {
    seedItems([{ eventId: EVENT_ID, orderId: 'oa-1', productId: 'p1', qty: 50 }]);
    // 3 units still sitting in the awaiting-handover pool.
    db.products = [{ eventId: EVENT_ID, pendingDelivery: 3 }];

    const totals = await computeSettlementTotals(mockPrisma, EVENT_ID);

    expect(totals.soldQty).toBe(50);
    expect(totals.deliveredQty).toBe(47);
    expect(totals.soldQty - totals.deliveredQty).toBe(3);
  });

  it('counts combo rows and a shared component exactly (decision A accounting)', async () => {
    // pA is sold BOTH standalone (3 units) and as a component of c1 (2 per
    // combo × 2 combos = 4 units): both sale paths increment the ONE
    // pendingDelivery row of pA, so the replay must add them, never dedupe.
    db.components = [
      { eventId: EVENT_ID, comboId: 'c1', componentId: 'pA', qty: 2 },
    ];
    seedItems([
      { eventId: EVENT_ID, orderId: 'oa-1', productId: 'c1', qty: 2 },
      { eventId: EVENT_ID, orderId: 'oa-1', productId: 'pA', qty: 3 },
    ]);
    db.products = [
      { eventId: EVENT_ID, pendingDelivery: 7 }, // pA: 3 standalone + 4 component
      { eventId: EVENT_ID, pendingDelivery: 2 }, // the combo row itself
    ];

    const pending = await computeSettlementTotals(mockPrisma, EVENT_ID);
    // Sold: 2 combo rows + 4 component units + 3 standalone = 9 units.
    expect(pending.soldQty).toBe(9);
    expect(pending.deliveredQty).toBe(0); // all 9 still awaiting handover
    expect(pending.soldQty - pending.deliveredQty).toBe(9);

    db.products = [
      { eventId: EVENT_ID, pendingDelivery: 0 },
      { eventId: EVENT_ID, pendingDelivery: 0 },
    ];
    const delivered = await computeSettlementTotals(mockPrisma, EVENT_ID);
    expect(delivered.soldQty).toBe(9);
    expect(delivered.deliveredQty).toBe(9); // exact — the shared row cannot double count
  });
});

// ---------------------------------------------------------------------------
// 7.4 — platform fee for all three contract modes (design D7, Decimal only)
// ---------------------------------------------------------------------------
describe('7.4 contract fee computed for all three fee modes (spec SET-4)', () => {
  it('FIXED pays exactly the agreed amount of 50,000', () => {
    const fee = computePlatformFee(
      { feeMode: 'FIXED', fixedAmount: dec('50000'), percentage: null },
      dec('1000000')
    );

    expect(fee.toString()).toBe('50000');
    expect(fee.eq(dec('50000'))).toBe(true);
  });

  it('PERCENTAGE pays 10% of 1,000,000 = 100,000 with no precision loss', () => {
    const fee = computePlatformFee(
      { feeMode: 'PERCENTAGE', fixedAmount: null, percentage: dec('10') },
      dec('1000000')
    );

    expect(fee.toString()).toBe('100000');
    expect(fee.eq(dec('100000'))).toBe(true);
  });

  it('MIXED pays 20,000 + 5% of 400,000 = 40,000', () => {
    const fee = computePlatformFee(
      { feeMode: 'MIXED', fixedAmount: dec('20000'), percentage: dec('5') },
      dec('400000')
    );

    expect(fee.toString()).toBe('40000');
    expect(fee.eq(dec('40000'))).toBe(true);
  });

  it('defines revenue as this event’s PAID orders across all gateways only', async () => {
    db.contract = {
      eventId: EVENT_ID,
      feeMode: 'PERCENTAGE',
      fixedAmount: null,
      percentage: dec('10'),
    };
    db.orders = [
      { id: 'oa-1', eventId: EVENT_ID, status: 'PAID', gateway: 'POS', total: dec('100000') },
      { id: 'oa-2', eventId: EVENT_ID, status: 'PAID', gateway: 'STRIPE', total: dec('900000') },
      { id: 'oa-3', eventId: EVENT_ID, status: 'PENDING', gateway: 'MERCADOPAGO', total: dec('555555') },
      { id: 'oa-4', eventId: EVENT_ID, status: 'CANCELLED', gateway: 'STRIPE', total: dec('666666') },
    ];

    const totals = await computeSettlementTotals(mockPrisma, EVENT_ID);

    expect(totals.revenue.toString()).toBe('1000000');
    expect(totals.platformFee.toString()).toBe('100000');
    // POS sales count as revenue AND as recorded cash (7.5 reads the subset).
    expect(totals.recordedPosSales.toString()).toBe('100000');
  });

  it('fails with CONTRACT_MISSING when the event has no contract row', async () => {
    db.contract = null;

    await expect(computeSettlementTotals(mockPrisma, EVENT_ID)).rejects.toMatchObject({
      code: 'CONTRACT_MISSING',
    });
    await expect(
      computeSettlementTotals(mockPrisma, EVENT_ID)
    ).rejects.toBeInstanceOf(SettlementError);
  });

  it('fails with CONTRACT_INVALID when the mode lacks its agreed amount', async () => {
    db.contract = {
      eventId: EVENT_ID,
      feeMode: 'FIXED',
      fixedAmount: null,
      percentage: null,
    };

    await expect(computeSettlementTotals(mockPrisma, EVENT_ID)).rejects.toMatchObject({
      code: 'CONTRACT_INVALID',
    });
  });
});

// ---------------------------------------------------------------------------
// 7.5 — cash arqueo reconciliation
// ---------------------------------------------------------------------------
describe('7.5 cash arqueo reconciled at settlement (spec SET-6)', () => {
  it('reports no difference when counted cash equals recorded POS sales', async () => {
    db.sessions = [
      { eventId: EVENT_ID, status: 'CLOSED', closingCount: dec('4000') },
      { eventId: EVENT_ID, status: 'CLOSED', closingCount: dec('3000') },
      // An OPEN session would have blocked settlement upstream (7.1).
      { eventId: EVENT_ID, status: 'OPEN', closingCount: null },
    ];
    db.orders = [
      { id: 'oa-1', eventId: EVENT_ID, status: 'PAID', gateway: 'POS', total: dec('7000') },
      // Online revenue is NOT cash: it must not enter the arqueo.
      { id: 'oa-2', eventId: EVENT_ID, status: 'PAID', gateway: 'STRIPE', total: dec('90000') },
    ];

    const totals = await computeSettlementTotals(mockPrisma, EVENT_ID);

    expect(totals.countedCash.toString()).toBe('7000');
    expect(totals.recordedPosSales.toString()).toBe('7000');
    expect(totals.cashDiff.toString()).toBe('0');
    expect(totals.revenue.toString()).toBe('97000');
  });

  it('reports the 3,000 difference when the drawer counted 3,000 short', async () => {
    db.sessions = [
      { eventId: EVENT_ID, status: 'CLOSED', closingCount: dec('4000') },
    ];
    db.orders = [
      { id: 'oa-1', eventId: EVENT_ID, status: 'PAID', gateway: 'POS', total: dec('7000') },
    ];

    const totals = await computeSettlementTotals(mockPrisma, EVENT_ID);

    expect(totals.countedCash.toString()).toBe('4000');
    expect(totals.recordedPosSales.toString()).toBe('7000');
    // Signed convention: counted − recorded; the reported difference is 3,000.
    expect(totals.cashDiff.toString()).toBe('-3000');
    expect(totals.cashDiff.abs().toString()).toBe('3000');
  });
});

// ---------------------------------------------------------------------------
// 7.1 / 7.6 — totals come from THIS event's records only
// ---------------------------------------------------------------------------
describe('7.1 totals are derived solely from that event’s records', () => {
  it('excludes a second event’s tickets, orders, sessions and stock from every total', async () => {
    eventRow('CLOSED');
    // The default fixture already seeds foreign rows (tickets, a PAID POS
    // order of 999,999, a CLOSED session of 777,777, stock, a contract-less
    // second event). Only event e1's own rows may surface:
    db.tickets = [...db.tickets, { eventId: EVENT_ID }, { eventId: EVENT_ID }];
    db.redemptions = [
      ...db.redemptions,
      { eventId: EVENT_ID, token: 'a', kind: 'ENTRY' },
      { eventId: EVENT_ID, token: 'a', kind: 'DELIVERY' },
    ];
    db.orders = [
      ...db.orders,
      { id: 'oa-1', eventId: EVENT_ID, status: 'PAID', gateway: 'POS', total: dec('5000') },
    ];
    db.sessions = [
      ...db.sessions,
      { eventId: EVENT_ID, status: 'CLOSED', closingCount: dec('5000') },
    ];
    db.items = [
      ...db.items,
      { eventId: EVENT_ID, orderId: 'oa-1', productId: 'p1', qty: 5 },
    ];
    db.products = [...db.products, { eventId: EVENT_ID, pendingDelivery: 1 }];
    db.contract = {
      eventId: EVENT_ID,
      feeMode: 'PERCENTAGE',
      fixedAmount: null,
      percentage: dec('10'),
    };

    const response = await settle(request(), withParams(EVENT_ID));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({
      ticketsIssued: 2, // not 3 (the foreign ticket is excluded)
      ticketsRedeemed: 1, // the foreign ENTRY redemption is excluded
      ticketsUnredeemed: 1,
      soldQty: 5, // not 45
      deliveredQty: 4, // 5 sold − 1 pending (the foreign pool of 66 excluded)
      countedCash: '5000', // not 782,777
      recordedPosSales: '5000', // not 1,004,999
      cashDiff: '0',
      revenue: '5000', // not 1,009,999
      platformFee: '500',
    });

    // Every read carried the event scope in its WHERE clause.
    expect(mockPrisma.eventTicket.count).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID },
    });
    expect(mockPrisma.eventRedemption.count).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID, kind: 'ENTRY' },
    });
    expect(mockPrisma.eventOrder.findMany).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID, status: 'PAID' },
    });
    expect(mockPrisma.eventCashSession.findMany).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID, status: 'CLOSED' },
    });
    expect(mockPrisma.eventOrderItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ eventId: EVENT_ID }),
      })
    );
    expect(mockPrisma.eventProductComponent.findMany).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID },
    });
    expect(mockPrisma.eventProduct.findMany).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID },
    });
    expect(mockPrisma.eventContract.findUnique).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID },
    });
    expect(mockPrisma.eventCashSession.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: EVENT_ID, status: 'OPEN' } })
    );
    expect(mockPrisma.eventSettlement.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: EVENT_ID } })
    );
  });
});

// ---------------------------------------------------------------------------
// 2.1 (PR2) — quote-based platform fee: pure Decimal line math (design D3),
// spec SET-7 / SET-8. No DB, no mocks: these cases drive the helper alone.
// Every amount assertion goes through `Decimal.toString()`/`toFixed(2)`/`eq`
// — never `toBeCloseTo` (floating-point comparison would hide drift).
// ---------------------------------------------------------------------------
describe('2.1 quote platform fee from line items (spec SET-7, design D3)', () => {
  function line(kind: string, quantity: number, unitAmount: string): QuoteLineRow {
    return { kind, quantity, unitAmount: dec(unitAmount) };
  }

  /** Returns the caught SettlementError, or fails the test if nothing threw. */
  function captureQuoteError(fn: () => unknown): SettlementError {
    try {
      fn();
    } catch (error) {
      expect(error).toBeInstanceOf(SettlementError);
      return error as SettlementError;
    }
    throw new Error('expected computeQuotePlatformFee to throw QUOTE_INVALID');
  }

  it('sums the four kinds exactly: 1×30000 + 37×1500.50 + 2×20000 + 3×15000 = 170,518.50', () => {
    const lines = [
      line('TICKETING_BASE', 1, '30000'),
      line('TICKETING_PER_TICKET', 0, '1500.50'), // stored 0 placeholder
      line('POS_USER', 2, '20000'),
      line('EQUIPMENT', 3, '15000'),
    ];

    const fee = computeQuotePlatformFee(lines, 37);

    // Decimal string first (the spec's exact 170,518.50), never a float compare.
    expect(fee.toString()).toBe('170518.5');
    expect(fee.toFixed(2)).toBe('170518.50');
    expect(fee.eq(dec('170518.50'))).toBe(true);
  });

  it('bills 1500.50 × 37 = 55518.50 exactly (Decimal string, never toBeCloseTo)', () => {
    const fee = computeQuotePlatformFee(
      [line('TICKETING_PER_TICKET', 0, '1500.50')],
      37
    );

    expect(fee.toString()).toBe('55518.5');
    expect(fee.toFixed(2)).toBe('55518.50');
    expect(fee.eq(dec('55518.50'))).toBe(true);
  });

  it('overrides the stored 0 placeholder on TICKETING_PER_TICKET with ticketsIssued', () => {
    // The stored quantity of the per-ticket kind is a load-bearing 0
    // placeholder (D2): reading it would bill zero instead of the 5 tickets.
    const fee = computeQuotePlatformFee(
      [line('TICKETING_PER_TICKET', 0, '10')],
      5
    );

    expect(fee.toString()).toBe('50');
  });

  it('sums multiple lines of the same kind in exact Decimal without drift', () => {
    // Float arithmetic would give 2592.3599999999997 (1234.56 + 678.90 × 2).
    const fee = computeQuotePlatformFee(
      [line('EQUIPMENT', 1, '1234.56'), line('EQUIPMENT', 2, '678.90')],
      0
    );

    expect(fee.toString()).toBe('2592.36');
    expect(fee.eq(dec('2592.36'))).toBe(true);
  });

  it('keeps 0.1-style amounts exact where binary floating point drifts', () => {
    // Float: 0.1 × 3 = 0.30000000000000004 and 0.1 + 0.2 = 0.30000000000000004.
    const multiplied = computeQuotePlatformFee(
      [line('EQUIPMENT', 3, '0.1')],
      0
    );
    const summed = computeQuotePlatformFee(
      [line('POS_USER', 1, '0.1'), line('EQUIPMENT', 1, '0.2')],
      0
    );

    expect(multiplied.toString()).toBe('0.3');
    expect(summed.toString()).toBe('0.3');
  });

  it('accepts a zero-fee quote: all-zero lines contribute 0 and never block', () => {
    const fee = computeQuotePlatformFee(
      [
        line('TICKETING_BASE', 1, '0'),
        line('TICKETING_PER_TICKET', 0, '0'),
        line('POS_USER', 1, '0'),
        line('EQUIPMENT', 2, '0'),
      ],
      37
    );

    expect(fee.toString()).toBe('0');
    expect(fee.isZero()).toBe(true);
  });

  it('rejects an empty line set with QUOTE_INVALID', () => {
    const error = captureQuoteError(() => computeQuotePlatformFee([], 37));

    expect(error.code).toBe('QUOTE_INVALID');
  });

  it('rejects an unknown kind with QUOTE_INVALID (connectivity is never priced)', () => {
    const error = captureQuoteError(() =>
      computeQuotePlatformFee([line('CONNECTIVITY', 1, '100')], 0)
    );

    expect(error.code).toBe('QUOTE_INVALID');
  });

  it('rejects a negative unitAmount with QUOTE_INVALID', () => {
    const error = captureQuoteError(() =>
      computeQuotePlatformFee([line('POS_USER', 1, '-50')], 0)
    );

    expect(error.code).toBe('QUOTE_INVALID');
  });

  it('rejects quantity < 1 on any non-per-ticket kind with QUOTE_INVALID', () => {
    expect(captureQuoteError(() => computeQuotePlatformFee([line('POS_USER', 0, '100')], 0)).code)
      .toBe('QUOTE_INVALID');
    expect(
      captureQuoteError(() => computeQuotePlatformFee([line('EQUIPMENT', -1, '100')], 0)).code
    ).toBe('QUOTE_INVALID');
    // quantity 0 is LEGAL on the per-ticket kind (the placeholder) — only
    // non-per-ticket kinds enforce `quantity >= 1`.
    expect(computeQuotePlatformFee([line('TICKETING_PER_TICKET', 0, '100')], 0).isZero()).toBe(
      true
    );
  });

  it('carries the D8 Spanish domain messages and titles for both quote codes', () => {
    const error = captureQuoteError(() => computeQuotePlatformFee([], 0));
    expect(error.message).toBe(
      'El presupuesto no define importes válidos para calcular la comisión'
    );

    // QUOTE_MISSING has no thrower until the settlement call site (PR3);
    // its D8 text ships now so the route mapping shares one source.
    expect(QUOTE_ERROR_TEXT.QUOTE_MISSING).toEqual({
      title: 'Presupuesto faltante',
      message: 'El evento no tiene presupuesto para calcular la comisión',
    });
    expect(QUOTE_ERROR_TEXT.QUOTE_INVALID).toEqual({
      title: 'Presupuesto inválido',
      message: 'El presupuesto no define importes válidos para calcular la comisión',
    });
  });
});
