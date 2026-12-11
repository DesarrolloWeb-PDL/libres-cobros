import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { encryptGatewaySecret } from '@/lib/eventos/gateway-credentials';

const {
  mockPrisma,
  mockGetServerSession,
  mockCookies,
  mockCreateMercadoPagoPreference,
  mockCreateStripeCheckoutSession,
  mockGetClubSiteConfigValues,
  mockGetInstitutionSiteConfigValues,
  mockGetPlatformSiteConfigValues,
} = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: { findFirst: vi.fn(), findUnique: vi.fn() },
    event: { findFirst: vi.fn(), findUnique: vi.fn() },
    eventTicketType: { findMany: vi.fn(), updateMany: vi.fn() },
    eventOrder: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    eventOrderItem: { createMany: vi.fn() },
    eventGatewayCredential: { findUnique: vi.fn() },
    // Fee-domain delegates: present ONLY to prove this code never touches them.
    payment: { create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    fee: { create: vi.fn(), update: vi.fn() },
    commission: { create: vi.fn() },
    monthlyClosing: { create: vi.fn() },
    $transaction: vi.fn(),
  },
  mockGetServerSession: vi.fn(),
  mockCookies: vi.fn(),
  mockCreateMercadoPagoPreference: vi.fn(),
  mockCreateStripeCheckoutSession: vi.fn(),
  mockGetClubSiteConfigValues: vi.fn(),
  mockGetInstitutionSiteConfigValues: vi.fn(),
  mockGetPlatformSiteConfigValues: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next-auth', () => ({ getServerSession: mockGetServerSession }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));
// The checkout MUST NOT read SiteConfig gateway keys (those belong to the
// fee domain): every helper is a spy that fails the test when called.
vi.mock('@/lib/site-config', () => ({
  getClubSiteConfigValues: mockGetClubSiteConfigValues,
  getInstitutionSiteConfigValues: mockGetInstitutionSiteConfigValues,
  getInstitutionSiteConfigValue: vi.fn(),
  getPlatformSiteConfigValues: mockGetPlatformSiteConfigValues,
  getPlatformSiteConfigValue: vi.fn(),
}));
// No live gateway calls in unit tests: both libraries are mocked.
vi.mock('@/lib/mercadopago', () => ({
  createMercadoPagoPreference: mockCreateMercadoPagoPreference,
  getMercadoPagoPayment: vi.fn(),
  verifyMercadoPagoWebhook: vi.fn(),
}));
vi.mock('@/lib/stripe', () => ({
  createStripeCheckoutSession: mockCreateStripeCheckoutSession,
  verifyStripeWebhook: vi.fn(),
}));

import { POST as checkout } from '@/app/api/eventos/public/checkout/route';

function request(body: unknown): NextRequest {
  const url = new URL('http://localhost/api/eventos/public/checkout');
  return {
    cookies: { get: () => undefined },
    nextUrl: url,
    headers: { get: () => null },
    json: async () => body,
    text: async () => '',
  } as unknown as NextRequest;
}

function gateOn(): void {
  mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });
}

function gateOff(): void {
  mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'false' });
}

/** One ON_SALE event whose organizer has Mercado Pago credentials. */
function saleEvent(): void {
  mockPrisma.event.findFirst.mockResolvedValue({
    id: 'e1',
    slug: 'mi-fiesta',
    status: 'ON_SALE',
    organizerId: 'org-1',
    saleOpensAt: null,
    saleClosesAt: null,
  });
  mockPrisma.eventGatewayCredential.findUnique.mockResolvedValue({
    secret: encryptGatewaySecret('APP_USR-organizer-token'),
    webhookSecret: encryptGatewaySecret('mp-client-secret'),
  });
}

function ticketTypeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tt-1',
    name: 'General',
    price: new Prisma.Decimal('1500.50'),
    perOrderLimit: null,
    ...overrides,
  };
}

const BUYER_BODY = {
  event: 'mi-fiesta',
  items: [{ ticketTypeId: 'tt-1', qty: 3 }],
  buyer: { name: 'Ana Pérez', email: 'ana@example.com' },
};

beforeEach(() => {
  for (const value of Object.values(mockPrisma)) {
    if (typeof value !== 'object' || value === null) continue;
    for (const fn of Object.values(value)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  mockPrisma.$transaction.mockReset();
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn(mockPrisma)
  );

  // Gateway + SiteConfig spies live outside `mockPrisma`: reset their call
  // history too, or "not called" assertions leak across tests.
  mockCreateMercadoPagoPreference.mockReset();
  mockCreateStripeCheckoutSession.mockReset();
  mockGetClubSiteConfigValues.mockReset();
  mockGetInstitutionSiteConfigValues.mockReset();
  mockGetPlatformSiteConfigValues.mockReset();

  // Every reservation/release is a guarded updateMany; default: guard matches.
  mockPrisma.eventTicketType.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.eventOrder.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.eventOrderItem.createMany.mockResolvedValue({ count: 1 });
  mockPrisma.eventOrder.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'order-1',
    ...data,
  }));
  mockCreateMercadoPagoPreference.mockResolvedValue({
    preferenceId: 'pref-1',
    initPoint: 'https://www.mercadopago.com/checkout/pref-1',
  });
  mockCreateStripeCheckoutSession.mockResolvedValue({
    sessionId: 'cs_1',
    url: 'https://checkout.stripe.com/cs_1',
  });

  mockGetServerSession.mockResolvedValue({ user: { id: 'admin-1', institutionId: null } });
  mockCookies.mockResolvedValue({ get: () => undefined });

  gateOn();
  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
  process.env.EVENTS_GATEWAY_STORAGE_SECRET = 'unit-test-gateway-secret';
});

describe('4.3 public checkout (spec TIC-3 / design D2, D4, D7)', () => {
  it('404s while the events gate is off, touching nothing else', async () => {
    gateOff();

    const response = await checkout(request(BUYER_BODY));
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body.error).toBe('Not found');
    expect(mockPrisma.event.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.eventOrder.create).not.toHaveBeenCalled();
    expect(mockPrisma.eventTicketType.updateMany).not.toHaveBeenCalled();
  });

  it('creates a PENDING EventOrder with an exact Decimal total and no Payment row', async () => {
    saleEvent();
    mockPrisma.eventTicketType.findMany.mockResolvedValue([ticketTypeRow()]);

    const response = await checkout(request(BUYER_BODY));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.orderId).toBe('order-1');
    expect(body.data.status).toBe('PENDING');
    expect(body.data.gateway).toBe('MERCADOPAGO');
    expect(body.data.checkoutUrl).toBe('https://www.mercadopago.com/checkout/pref-1');

    const written = mockPrisma.eventOrder.create.mock.calls[0][0].data;
    expect(written.status).toBe('PENDING');
    expect(written.eventId).toBe('e1');
    expect(written.idempotencyKey).toEqual(expect.any(String));
    // Money: Decimal end to end, never a JS number (design D7).
    expect(written.total).toBeInstanceOf(Prisma.Decimal);
    expect(written.total.toFixed(2)).toBe('4501.50'); // 1500.50 x 3, exact
    expect(typeof written.total).not.toBe('number');

    const items = mockPrisma.eventOrderItem.createMany.mock.calls[0][0].data;
    expect(items).toHaveLength(1);
    expect(items[0].qty).toBe(3);
    expect(items[0].unitPrice.toFixed(2)).toBe('1500.50');

    // THE isolation assertion (spec TIC-3): no member-checkout rows anywhere.
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
    expect(mockPrisma.fee.create).not.toHaveBeenCalled();
    expect(mockPrisma.commission.create).not.toHaveBeenCalled();
    expect(mockPrisma.monthlyClosing.create).not.toHaveBeenCalled();

    // No SiteConfig gateway key was read (fee-domain keys are off limits).
    expect(mockGetClubSiteConfigValues).not.toHaveBeenCalled();
    expect(mockGetInstitutionSiteConfigValues).not.toHaveBeenCalled();
    expect(mockGetPlatformSiteConfigValues).not.toHaveBeenCalled();
    expect(mockPrisma.siteConfig.findFirst).toHaveBeenCalledTimes(1); // the gate only
  });

  it('reserves through the stock helper only — guarded decrement, no arithmetic', async () => {
    saleEvent();
    mockPrisma.eventTicketType.findMany.mockResolvedValue([ticketTypeRow()]);

    await checkout(request(BUYER_BODY));

    expect(mockPrisma.eventTicketType.updateMany).toHaveBeenCalledWith({
      where: { id: 'tt-1', remaining: { gte: 3 } },
      data: { remaining: { decrement: 3 } },
    });
    // No app-side write of a computed `remaining` value anywhere.
    const writes = mockPrisma.eventTicketType.updateMany.mock.calls;
    for (const [args] of writes) {
      expect(args.data.remaining).not.toHaveProperty('set');
    }
  });

  it('uses the ORGANIZER credential, never a platform/SiteConfig key', async () => {
    saleEvent();
    mockPrisma.eventTicketType.findMany.mockResolvedValue([ticketTypeRow()]);

    await checkout(request(BUYER_BODY));

    expect(mockPrisma.eventGatewayCredential.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizerId_gateway: { organizerId: 'org-1', gateway: 'MERCADOPAGO' } },
      })
    );
    expect(mockCreateMercadoPagoPreference).toHaveBeenCalledWith(
      expect.objectContaining({
        accessToken: 'APP_USR-organizer-token', // decrypted organizer secret
        feeId: 'order-1', // event order id carried in the fee-shaped field
        memberName: 'Ana Pérez',
        clubSlug: 'mi-fiesta',
        notificationUrl: expect.stringContaining(
          '/api/webhooks/eventos/mercadopago?event_slug=mi-fiesta'
        ),
      })
    );
    expect(mockCreateStripeCheckoutSession).not.toHaveBeenCalled();
  });

  it('rejects a per-order-limit breach BEFORE any reservation', async () => {
    saleEvent();
    mockPrisma.eventTicketType.findMany.mockResolvedValue([
      ticketTypeRow({ perOrderLimit: 4 }),
    ]);

    const response = await checkout(
      request({ ...BUYER_BODY, items: [{ ticketTypeId: 'tt-1', qty: 5 }] })
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.code).toBe('PER_ORDER_LIMIT');
    expect(mockPrisma.eventTicketType.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.eventOrder.create).not.toHaveBeenCalled();
  });

  it('answers 409 on a failed guard and hands back the units already held', async () => {
    saleEvent();
    mockPrisma.eventTicketType.findMany.mockResolvedValue([
      ticketTypeRow({ id: 'tt-1' }),
      ticketTypeRow({ id: 'tt-2', name: 'VIP', price: new Prisma.Decimal('2000') }),
    ]);
    // First item holds, second matches zero rows (insufficient pool).
    mockPrisma.eventTicketType.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 }); // the compensating release

    const response = await checkout(
      request({
        ...BUYER_BODY,
        items: [
          { ticketTypeId: 'tt-1', qty: 1 },
          { ticketTypeId: 'tt-2', qty: 1 },
        ],
      })
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('TICKETS_UNAVAILABLE');
    expect(mockPrisma.eventOrder.create).not.toHaveBeenCalled();
    // The held unit goes back through `release` (increment, no gte guard).
    expect(mockPrisma.eventTicketType.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'tt-1' },
      data: { remaining: { increment: 1 } },
    });
  });

  it('rolls the reservations back when the order insert fails (finding D)', async () => {
    saleEvent();
    mockPrisma.eventTicketType.findMany.mockResolvedValue([ticketTypeRow()]);

    // Stateful pool plus a snapshotting transaction mock: `remaining` is only
    // observable through this state, so an unchanged value proves the rollback.
    let pool = 10;
    mockPrisma.eventTicketType.updateMany.mockImplementation(
      async (args: {
        where: { remaining?: { gte?: number } };
        data: { remaining: { decrement?: number; increment?: number } };
      }) => {
        const guard = args.where.remaining?.gte;
        if (typeof guard === 'number') {
          if (pool < guard) return { count: 0 };
          pool -= args.data.remaining.decrement ?? 0;
          return { count: 1 };
        }
        pool += args.data.remaining.increment ?? 0;
        return { count: 1 };
      }
    );
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<unknown>) => {
        const snapshot = pool;
        try {
          return await fn(mockPrisma);
        } catch (error) {
          pool = snapshot; // the database restores every write on rollback
          throw error;
        }
      }
    );
    mockPrisma.eventOrder.create.mockRejectedValue(new Error('insert exploded'));

    const response = await checkout(request(BUYER_BODY));

    expect(response.status).toBe(500); // insert failures still surface as 500
    expect(pool).toBe(10); // the 3 held units came back through the rollback
    expect(mockCreateMercadoPagoPreference).not.toHaveBeenCalled(); // gateway stays outside
  });

  it('answers 404 for a ticket type that belongs to another event', async () => {
    saleEvent();
    mockPrisma.eventTicketType.findMany.mockResolvedValue([]); // no match for e1

    const response = await checkout(request(BUYER_BODY));
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body.code).toBe('TICKET_TYPE_NOT_FOUND');
    expect(mockPrisma.eventTicketType.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a misconfigured organizer BEFORE holding any stock', async () => {
    saleEvent();
    mockPrisma.eventTicketType.findMany.mockResolvedValue([ticketTypeRow()]);
    mockPrisma.eventGatewayCredential.findUnique.mockResolvedValue(null);

    const response = await checkout(request(BUYER_BODY));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('GATEWAY_NOT_CONFIGURED');
    expect(mockPrisma.eventTicketType.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.eventOrder.create).not.toHaveBeenCalled();
  });

  it('refuses an event that is not ON_SALE', async () => {
    saleEvent();
    mockPrisma.event.findFirst.mockResolvedValue({
      id: 'e1',
      slug: 'mi-fiesta',
      status: 'PUBLISHED',
      organizerId: 'org-1',
      saleOpensAt: null,
      saleClosesAt: null,
    });

    const response = await checkout(request(BUYER_BODY));

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('EVENT_NOT_ON_SALE');
    expect(mockPrisma.eventTicketType.findMany).not.toHaveBeenCalled();
  });

  it('carries the order id on the gateway return URLs (on-screen QR lookup)', async () => {
    saleEvent();
    mockPrisma.eventTicketType.findMany.mockResolvedValue([ticketTypeRow()]);

    await checkout(request(BUYER_BODY));

    expect(mockCreateMercadoPagoPreference).toHaveBeenCalledWith(
      expect.objectContaining({
        successUrl: expect.stringContaining('order=order-1'),
        failureUrl: expect.stringContaining('order=order-1'),
        pendingUrl: expect.stringContaining('order=order-1'),
      })
    );
  });

  it('leaves the order PENDING (sweep-owned release) when the gateway call fails', async () => {
    saleEvent();
    mockPrisma.eventTicketType.findMany.mockResolvedValue([ticketTypeRow()]);
    mockCreateMercadoPagoPreference.mockRejectedValue(new Error('gateway down'));

    const response = await checkout(request(BUYER_BODY));
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body.code).toBe('GATEWAY_ERROR');
    expect(mockPrisma.eventOrder.create).toHaveBeenCalled();
    // Task 4.8's hook: NO inline release and NO cancel — the lazy TTL sweep
    // reclaims the hold of this PENDING order.
    const orderWrites = mockPrisma.eventOrder.updateMany.mock.calls.filter(
      ([args]) => 'status' in args.data
    );
    expect(orderWrites).toHaveLength(0);
    const poolWrites = mockPrisma.eventTicketType.updateMany.mock.calls.filter(
      ([args]) => 'increment' in (args.data.remaining as Record<string, unknown>)
    );
    expect(poolWrites).toHaveLength(0);
  });

  it('reuses a PENDING order for a repeated idempotency key without re-reserving', async () => {
    saleEvent();
    mockPrisma.eventTicketType.findMany.mockResolvedValue([ticketTypeRow()]);
    mockPrisma.eventOrder.findUnique.mockResolvedValue({
      id: 'order-1',
      status: 'PENDING',
      eventId: 'e1',
      total: new Prisma.Decimal('4501.50'),
      buyerName: 'Ana Pérez',
      items: [{ ticketTypeId: 'tt-1', qty: 3 }],
    });

    const response = await checkout(
      request({ ...BUYER_BODY, idempotencyKey: 'checkout-key-123' })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.duplicate).toBe(true);
    expect(body.data.orderId).toBe('order-1');
    expect(mockPrisma.eventTicketType.updateMany).not.toHaveBeenCalled(); // no second hold
    expect(mockPrisma.eventOrder.create).not.toHaveBeenCalled();
    expect(mockCreateMercadoPagoPreference).toHaveBeenCalledWith(
      expect.objectContaining({ feeId: 'order-1' })
    );
  });

  it('refuses to re-charge an order that is already PAID', async () => {
    saleEvent();
    mockPrisma.eventTicketType.findMany.mockResolvedValue([ticketTypeRow()]);
    mockPrisma.eventOrder.findUnique.mockResolvedValue({
      id: 'order-1',
      status: 'PAID',
      eventId: 'e1',
      total: new Prisma.Decimal('4501.50'),
      buyerName: 'Ana Pérez',
      items: [{ ticketTypeId: 'tt-1', qty: 3 }],
    });

    const response = await checkout(
      request({ ...BUYER_BODY, idempotencyKey: 'checkout-key-123' })
    );

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('ORDER_ALREADY_PAID');
    expect(mockCreateMercadoPagoPreference).not.toHaveBeenCalled();
  });

  it('validates the payload before touching the database', async () => {
    const noItems = await checkout(request({ event: 'mi-fiesta', items: [] }));
    const badQty = await checkout(
      request({ event: 'mi-fiesta', items: [{ ticketTypeId: 'tt-1', qty: 0 }] })
    );
    const duplicate = await checkout(
      request({
        event: 'mi-fiesta',
        items: [
          { ticketTypeId: 'tt-1', qty: 1 },
          { ticketTypeId: 'tt-1', qty: 2 },
        ],
      })
    );

    expect(noItems.status).toBe(400);
    expect(badQty.status).toBe(400);
    expect(duplicate.status).toBe(400);
    expect(mockPrisma.event.findFirst).not.toHaveBeenCalled();
  });

  it('never imports the fee-domain checkout or webhook namespaces', () => {
    const source = readFileSync(
      path.join(process.cwd(), 'src', 'app', 'api', 'eventos', 'public', 'checkout', 'route.ts'),
      'utf8'
    );
    expect(source).not.toMatch(/site-config/);
    expect(source).not.toMatch(/@\/app\/api\/checkout/);
    expect(source).not.toMatch(/@\/app\/api\/webhooks\/(stripe|mercadopago|platform)/);
    expect(source).not.toMatch(/prisma\.(payment|fee|commission|monthlyClosing)/);
  });
});

describe('4.3 idempotency-key retry with a DIFFERENT payload (finding E)', () => {
  beforeEach(() => {
    saleEvent();
    mockPrisma.eventTicketType.findMany.mockResolvedValue([ticketTypeRow()]);
  });

  /** The order on file for key `checkout-key-123`. */
  function existingOrder(overrides: Record<string, unknown> = {}): void {
    mockPrisma.eventOrder.findUnique.mockResolvedValue({
      id: 'order-1',
      status: 'PENDING',
      eventId: 'e1',
      total: new Prisma.Decimal('4501.50'),
      buyerName: 'Ana Pérez',
      items: [{ ticketTypeId: 'tt-1', qty: 3 }],
      ...overrides,
    });
  }

  function replay() {
    return checkout(request({ ...BUYER_BODY, idempotencyKey: 'checkout-key-123' }));
  }

  it('returns the original order when the key AND the payload match', async () => {
    existingOrder();

    const response = await replay();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.duplicate).toBe(true);
    expect(body.data.orderId).toBe('order-1');
    // The lookup must fetch the items to be able to compare them.
    expect(mockPrisma.eventOrder.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ items: expect.anything() }),
      })
    );
    expect(mockPrisma.eventTicketType.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.eventOrder.create).not.toHaveBeenCalled();
  });

  it('answers 409 when the same key carries a DIFFERENT quantity', async () => {
    existingOrder({ items: [{ ticketTypeId: 'tt-1', qty: 2 }] }); // stored: 2, request: 3

    const response = await replay();
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(mockPrisma.eventOrder.create).not.toHaveBeenCalled();
    expect(mockPrisma.eventTicketType.updateMany).not.toHaveBeenCalled(); // nothing changed
    expect(mockCreateMercadoPagoPreference).not.toHaveBeenCalled();
  });

  it('answers 409 when the same key carries a DIFFERENT ticket type', async () => {
    existingOrder({ items: [{ ticketTypeId: 'tt-9', qty: 3 }] });

    const response = await replay();
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(mockPrisma.eventOrder.create).not.toHaveBeenCalled();
    expect(mockPrisma.eventTicketType.updateMany).not.toHaveBeenCalled();
    expect(mockCreateMercadoPagoPreference).not.toHaveBeenCalled();
  });

  it('answers 409 when the same key is replayed against a DIFFERENT event', async () => {
    existingOrder({ eventId: 'e-other' });

    const response = await replay();
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(mockPrisma.eventOrder.create).not.toHaveBeenCalled();
    expect(mockPrisma.eventTicketType.updateMany).not.toHaveBeenCalled();
    expect(mockCreateMercadoPagoPreference).not.toHaveBeenCalled();
  });
});
