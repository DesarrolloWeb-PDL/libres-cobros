import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { encryptGatewaySecret } from '@/lib/eventos/gateway-credentials';
import { verifyTicketToken } from '@/lib/eventos/qr';

const {
  mockPrisma,
  mockGetServerSession,
  mockCookies,
  mockVerifyMpSignature,
  mockGetMpPayment,
  mockVerifyStripeSignature,
  mockSendEmail,
  mockGetPlatformSiteConfigValue,
  mockQrToDataUrl,
} = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: { findFirst: vi.fn() },
    event: { findUnique: vi.fn() },
    eventOrder: { findUnique: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() },
    eventTicket: { createMany: vi.fn(), findMany: vi.fn() },
    eventTicketType: { updateMany: vi.fn() },
    eventGatewayCredential: { findUnique: vi.fn() },
    // Fee-domain delegates: present ONLY to prove they are never touched.
    payment: { create: vi.fn(), update: vi.fn() },
    fee: { create: vi.fn() },
    commission: { create: vi.fn() },
    monthlyClosing: { create: vi.fn() },
    $transaction: vi.fn(),
  },
  mockGetServerSession: vi.fn(),
  mockCookies: vi.fn(),
  mockVerifyMpSignature: vi.fn(),
  mockGetMpPayment: vi.fn(),
  mockVerifyStripeSignature: vi.fn(),
  mockSendEmail: vi.fn(),
  mockGetPlatformSiteConfigValue: vi.fn(),
  mockQrToDataUrl: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next-auth', () => ({ getServerSession: mockGetServerSession }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));
// Gateway libraries are MOCKED: no Mercado Pago / Stripe sandbox credentials
// exist in this environment, so signature verification and payment lookups
// are stubbed rather than live (see verification notes).
vi.mock('@/lib/mercadopago', () => ({
  createMercadoPagoPreference: vi.fn(),
  getMercadoPagoPayment: mockGetMpPayment,
  verifyMercadoPagoWebhook: mockVerifyMpSignature,
}));
vi.mock('@/lib/stripe', () => ({
  createStripeCheckoutSession: vi.fn(),
  verifyStripeWebhook: mockVerifyStripeSignature,
}));
// Email transport and QR rendering are mocked; the SIGNING (qr.ts) is real.
vi.mock('@/lib/email', () => ({ sendEmail: mockSendEmail }));
vi.mock('qrcode', () => ({ default: { toDataURL: mockQrToDataUrl } }));
// Email configuration comes from the PLATFORM-level SiteConfig keys.
vi.mock('@/lib/site-config', () => ({
  getPlatformSiteConfigValue: mockGetPlatformSiteConfigValue,
  getPlatformSiteConfigValues: vi.fn(),
  getClubSiteConfigValues: vi.fn(),
  getInstitutionSiteConfigValue: vi.fn(),
  getInstitutionSiteConfigValues: vi.fn(),
}));

import { POST as mpWebhook } from '@/app/api/webhooks/eventos/mercadopago/route';
import { POST as stripeWebhook } from '@/app/api/webhooks/eventos/stripe/route';
import { findPaidOrdersWithoutTickets } from '@/lib/eventos/ticketing';

interface OrderRow {
  id: string;
  eventId: string;
  status: 'PENDING' | 'PAID' | 'CANCELLED';
  /** Mocks hand back plain numbers where Prisma returns Decimal (house style). */
  total: number;
  buyerEmail: string | null;
  items: Array<{ ticketTypeId: string | null; qty: number }>;
  event: { name: string; slug: string };
}

interface TicketRow {
  id: string;
  eventId: string;
  orderId: string;
  ticketTypeId: string;
  qrToken: string;
}

let orders: OrderRow[] = [];
let tickets: TicketRow[] = [];
// In-memory `EventTicketType.remaining` pools, arbitrated by the same guarded
// `updateMany ... remaining >= qty` predicate stock.ts emits (design D4).
let ticketPools: Record<string, number> = {};

function seedOrder(overrides: Partial<OrderRow> = {}): OrderRow {
  const order: OrderRow = {
    id: 'order-1',
    eventId: 'e1',
    status: 'PENDING',
    // Must match the gateway fixtures below (MP `transactionAmount: 3001`,
    // Stripe `amount_total: 300100` cents): the webhook now verifies the
    // gateway-reported amount against this total BEFORE confirming.
    total: 3001,
    buyerEmail: 'ana@example.com',
    items: [{ ticketTypeId: 'tt-1', qty: 2 }],
    event: { name: 'Mi Fiesta', slug: 'mi-fiesta' },
    ...overrides,
  };
  orders.push(order);
  return order;
}

function request(options: {
  path?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: string;
}): NextRequest {
  const url = new URL(`http://localhost${options.path ?? '/api/webhooks/eventos/mercadopago'}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    url.searchParams.set(key, value);
  }
  const headers = new Map(
    Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])
  );
  return {
    cookies: { get: () => undefined },
    nextUrl: url,
    headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
    json: async () => ({}),
    text: async () => options.body ?? '',
  } as unknown as NextRequest;
}

function mpRequest(overrides: { query?: Record<string, string>; headers?: Record<string, string> } = {}) {
  return request({
    path: '/api/webhooks/eventos/mercadopago',
    query: { event_slug: 'mi-fiesta', 'data.id': '123', ...(overrides.query ?? {}) },
    headers: overrides.headers,
  });
}

function stripeRequest(
  overrides: { query?: Record<string, string>; headers?: Record<string, string>; body?: string } = {}
) {
  return request({
    path: '/api/webhooks/eventos/stripe',
    query: { event_slug: 'mi-fiesta', ...(overrides.query ?? {}) },
    headers: { 'stripe-signature': 't=1,v1=abc', ...(overrides.headers ?? {}) },
    body: overrides.body ?? JSON.stringify({ id: 'evt_1' }),
  });
}

beforeEach(() => {
  // Secrets first: credential fixtures below are encrypted with them.
  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
  process.env.EVENTS_GATEWAY_STORAGE_SECRET = 'unit-test-gateway-secret';

  for (const value of Object.values(mockPrisma)) {
    if (typeof value !== 'object' || value === null) continue;
    for (const fn of Object.values(value)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  mockVerifyMpSignature.mockReset();
  mockGetMpPayment.mockReset();
  mockVerifyStripeSignature.mockReset();
  mockSendEmail.mockReset();
  mockGetPlatformSiteConfigValue.mockReset();
  mockQrToDataUrl.mockReset();

  orders = [];
  tickets = [];
  ticketPools = { 'tt-1': 5 };

  mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });
  mockPrisma.event.findUnique.mockResolvedValue({
    id: 'e1',
    slug: 'mi-fiesta',
    organizerId: 'org-1',
  });
  mockPrisma.eventGatewayCredential.findUnique.mockResolvedValue({
    secret: encryptGatewaySecret('APP_USR-organizer-token'),
    webhookSecret: encryptGatewaySecret('mp-client-secret'),
  });

  // In-memory arbitration for the idempotent claim, like the database would.
  mockPrisma.eventOrder.findUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) => orders.find((order) => order.id === where.id) ?? null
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
  mockPrisma.eventTicket.createMany.mockImplementation(
    async ({ data }: { data: TicketRow[] }) => {
      tickets.push(...data);
      return { count: data.length };
    }
  );
  mockPrisma.eventTicket.findMany.mockImplementation(
    async ({ where }: { where: { orderId: string } }) =>
      tickets.filter((ticket) => ticket.orderId === where.orderId)
  );
  // Guarded pool for the late-payment re-reservation: honours the `gte`
  // predicate and applies the `decrement` object — a raw number written by
  // the code under test would corrupt the pool and fail the shape assertions.
  mockPrisma.eventTicketType.updateMany.mockImplementation(
    async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const pool = ticketPools[where.id as string];
      const guard = where.remaining as { gte?: number } | undefined;
      if (pool === undefined || (guard?.gte !== undefined && pool < guard.gte)) {
        return { count: 0 };
      }
      const decrement = (data.remaining as { decrement: number }).decrement;
      if (!Number.isInteger(decrement)) return { count: 0 };
      ticketPools[where.id as string] = pool - decrement;
      return { count: 1 };
    }
  );
  // The reset loop above skips functions, so `$transaction` needs its own
  // reset or call counts leak across tests.
  mockPrisma.$transaction.mockReset();
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn(mockPrisma)
  );

  mockVerifyMpSignature.mockImplementation(() => undefined);
  mockGetMpPayment.mockResolvedValue({
    id: 'pay-1',
    status: 'approved',
    externalReference: 'order-1',
    metadata: null,
    transactionAmount: 3001,
    preapprovalId: null,
  });
  mockSendEmail.mockResolvedValue({ externalId: 'email-1' });
  mockGetPlatformSiteConfigValue.mockImplementation(async (key: string) =>
    key === 'resend_api_key' ? 're_test_key' : 'Events <events@test.dev>'
  );
  mockQrToDataUrl.mockResolvedValue('data:image/png;base64,iVBORw0KGgo=');

  mockGetServerSession.mockResolvedValue({ user: { id: 'admin-1', institutionId: null } });
  mockCookies.mockResolvedValue({ get: () => undefined });
});

describe('4.4 event webhook — Mercado Pago (spec TIC-3 / load-bearing #3)', () => {
  it('confirms PENDING -> PAID in a transaction, issues signed QR tickets and emails them', async () => {
    const order = seedOrder();

    const response = await mpWebhook(mpRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      received: true,
      action: 'confirmed',
      tickets: 2,
      emailSent: true,
    });
    expect(order.status).toBe('PAID');
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.eventTicket.createMany).toHaveBeenCalledTimes(1);

    // The signature was verified against the ORGANIZER's client secret.
    expect(mockVerifyMpSignature).toHaveBeenCalledWith(
      expect.objectContaining({ dataId: '123' }),
      'mp-client-secret'
    );
    // ...and the payment was queried with the ORGANIZER's access token.
    expect(mockGetMpPayment).toHaveBeenCalledWith('123', 'APP_USR-organizer-token');

    // QR payload is EXACTLY {ticketId, eventId, nonce} — no PII (design D6).
    expect(tickets).toHaveLength(2);
    for (const ticket of tickets) {
      const payload = verifyTicketToken(ticket.qrToken);
      expect(payload).not.toBeNull();
      expect(Object.keys(payload!).sort()).toEqual(['eventId', 'nonce', 'ticketId']);
      expect(payload!.ticketId).toBe(ticket.id);
      expect(payload!.eventId).toBe('e1');
      expect(payload!.nonce).toEqual(expect.any(String));
      expect(JSON.stringify(payload)).not.toMatch(/ana@example|Ana Pérez/i);
    }

    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect(mockSendEmail).toHaveBeenCalledWith(
      're_test_key',
      'Events <events@test.dev>',
      'ana@example.com',
      expect.stringContaining('Mi Fiesta'),
      expect.stringContaining('data:image/png')
    );

    // No member-checkout row is ever created (spec TIC-3).
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
    expect(mockPrisma.fee.create).not.toHaveBeenCalled();
    expect(mockPrisma.commission.create).not.toHaveBeenCalled();
    expect(mockPrisma.monthlyClosing.create).not.toHaveBeenCalled();
  });

  it('gateway re-delivery neither double-confirms nor issues a second ticket or email', async () => {
    seedOrder();

    const first = await (await mpWebhook(mpRequest())).json();
    const second = await (await mpWebhook(mpRequest())).json();

    expect(first.action).toBe('confirmed');
    expect(second).toEqual({
      received: true,
      action: 'already_paid',
      tickets: 0,
      emailSent: false,
    });

    // One claim, one ticket set, one email — despite TWO deliveries.
    expect(mockPrisma.eventTicket.createMany).toHaveBeenCalledTimes(1);
    expect(tickets).toHaveLength(2);
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect(orders[0].status).toBe('PAID'); // confirmed once, not "twice"
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2); // second run re-checked, wrote nothing
  });

  it('404s while the events gate is off, before verifying anything', async () => {
    seedOrder();
    mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'false' });

    const response = await mpWebhook(mpRequest());
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body.error).toBe('Not found');
    expect(mockVerifyMpSignature).not.toHaveBeenCalled();
    expect(mockGetMpPayment).not.toHaveBeenCalled();
    expect(orders[0].status).toBe('PENDING');
  });

  it('rejects an invalid signature BEFORE looking up any payment', async () => {
    seedOrder();
    mockVerifyMpSignature.mockImplementation(() => {
      throw new Error('Signature is invalid');
    });

    const response = await mpWebhook(mpRequest());
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body.code).toBe('INVALID_SIGNATURE');
    expect(mockGetMpPayment).not.toHaveBeenCalled();
    expect(mockPrisma.eventOrder.updateMany).not.toHaveBeenCalled();
    expect(orders[0].status).toBe('PENDING');
  });

  it('rejects an unknown or missing event slug without disclosing anything', async () => {
    const missing = await mpWebhook(mpRequest({ query: { event_slug: '' } }));
    expect(missing.status).toBe(401);
    expect((await missing.json()).code).toBe('UNKNOWN_EVENT');

    mockPrisma.event.findUnique.mockResolvedValue(null);
    const unknown = await mpWebhook(mpRequest());
    expect(unknown.status).toBe(401);
    expect((await unknown.json()).code).toBe('UNKNOWN_EVENT');
    expect(mockVerifyMpSignature).not.toHaveBeenCalled();
  });

  it('rejects when the organizer has no Mercado Pago webhook secret', async () => {
    mockPrisma.eventGatewayCredential.findUnique.mockResolvedValue(null);

    const response = await mpWebhook(mpRequest());
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body.code).toBe('MERCADOPAGO_NOT_CONFIGURED');
    expect(mockVerifyMpSignature).not.toHaveBeenCalled();
  });

  it('ignores a payment that is not approved, leaving the order PENDING for the TTL sweep', async () => {
    const order = seedOrder();
    mockGetMpPayment.mockResolvedValue({
      id: 'pay-1',
      status: 'rejected',
      externalReference: 'order-1',
      metadata: null,
      transactionAmount: 3001,
      preapprovalId: null,
    });

    const response = await mpWebhook(mpRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.action).toBe('ignored');
    expect(order.status).toBe('PENDING'); // release belongs to task 4.8's sweep
    expect(mockPrisma.eventTicket.createMany).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it('refuses to confirm an order that belongs to ANOTHER event', async () => {
    // total matches this fixture's `transactionAmount` so the amount check
    // passes and the 404 still comes from the wrong-event guard, as before.
    const foreign = seedOrder({ id: 'order-foreign', eventId: 'e2', total: 100 });
    mockGetMpPayment.mockResolvedValue({
      id: 'pay-1',
      status: 'approved',
      externalReference: 'order-foreign',
      metadata: null,
      transactionAmount: 100,
      preapprovalId: null,
    });

    const response = await mpWebhook(mpRequest());

    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe('ORDER_NOT_FOUND');
    expect(foreign.status).toBe('PENDING');
    expect(tickets).toHaveLength(0);
    expect(mockPrisma.eventTicket.createMany).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown order reference', async () => {
    mockGetMpPayment.mockResolvedValue({
      id: 'pay-1',
      status: 'approved',
      externalReference: 'ghost-order',
      metadata: null,
      transactionAmount: 100,
      preapprovalId: null,
    });

    const response = await mpWebhook(mpRequest());

    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe('ORDER_NOT_FOUND');
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it('refuses to confirm an approved payment whose amount does not match the order total', async () => {
    const order = seedOrder(); // total 3001, gateway claims 1500
    mockGetMpPayment.mockResolvedValue({
      id: 'pay-1',
      status: 'approved',
      externalReference: 'order-1',
      metadata: null,
      transactionAmount: 1500,
      preapprovalId: null,
    });

    const response = await mpWebhook(mpRequest());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('AMOUNT_MISMATCH');
    // The order keeps its status: never claimed, never ticketed, never mailed.
    expect(order.status).toBe('PENDING');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled(); // confirm never ran
    expect(mockPrisma.eventOrder.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.eventTicket.createMany).not.toHaveBeenCalled();
    expect(tickets).toHaveLength(0);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it('keeps answering 409 AMOUNT_MISMATCH when the same mismatched payment is re-delivered', async () => {
    seedOrder();
    mockGetMpPayment.mockResolvedValue({
      id: 'pay-1',
      status: 'approved',
      externalReference: 'order-1',
      metadata: null,
      transactionAmount: 1500,
      preapprovalId: null,
    });

    const first = await mpWebhook(mpRequest());
    const second = await mpWebhook(mpRequest());

    expect(first.status).toBe(409);
    expect((await first.json()).code).toBe('AMOUNT_MISMATCH');
    expect(second.status).toBe(409);
    expect((await second.json()).code).toBe('AMOUNT_MISMATCH');

    // Idempotent refusal: never confirmed on the retry either.
    expect(orders[0].status).toBe('PENDING');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(tickets).toHaveLength(0);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });
});

describe('4.4 event webhook — Stripe', () => {
  function completedSessionEvent(overrides: Record<string, unknown> = {}) {
    return {
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_1',
          metadata: { clubSlug: 'mi-fiesta', feeId: 'order-1' },
          client_reference_id: 'order-1',
          payment_status: 'paid',
          // Amount in MINOR units matching the default order total (3001
          // ARS) plus the pinned checkout currency: the webhook verifies
          // both against the order BEFORE confirming.
          amount_total: 300100,
          currency: 'ars',
          ...overrides,
        },
      },
    };
  }

  it('confirms a completed session and is idempotent on re-delivery', async () => {
    const order = seedOrder();
    mockVerifyStripeSignature.mockResolvedValue(completedSessionEvent());

    const first = await (await stripeWebhook(stripeRequest())).json();
    const second = await (await stripeWebhook(stripeRequest())).json();

    expect(first).toEqual({ received: true, action: 'confirmed', tickets: 2, emailSent: true });
    expect(second).toEqual({
      received: true,
      action: 'already_paid',
      tickets: 0,
      emailSent: false,
    });
    expect(order.status).toBe('PAID');
    expect(tickets).toHaveLength(2);
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();

    // Signature verified with the ORGANIZER's Stripe webhook secret.
    expect(mockVerifyStripeSignature).toHaveBeenCalledWith(
      expect.any(String),
      't=1,v1=abc',
      'mp-client-secret'
    );
  });

  it('rejects an invalid signature without touching the order', async () => {
    const order = seedOrder();
    mockVerifyStripeSignature.mockRejectedValue(new Error('No signatures found'));

    const response = await stripeWebhook(stripeRequest());
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body.code).toBe('INVALID_SIGNATURE');
    expect(order.status).toBe('PENDING');
    expect(mockPrisma.eventTicket.createMany).not.toHaveBeenCalled();
  });

  it('rejects a session whose metadata points at a different event', async () => {
    const order = seedOrder();
    mockVerifyStripeSignature.mockResolvedValue(
      completedSessionEvent({ metadata: { clubSlug: 'otro-evento', feeId: 'order-1' } })
    );

    const response = await stripeWebhook(stripeRequest());

    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe('INVALID_SIGNATURE');
    expect(order.status).toBe('PENDING');
    expect(mockPrisma.eventTicket.createMany).not.toHaveBeenCalled();
  });

  it('acknowledges an expired session without touching the order (release = task 4.8)', async () => {
    const order = seedOrder();
    mockVerifyStripeSignature.mockResolvedValue({
      type: 'checkout.session.expired',
      data: { object: { id: 'cs_1', metadata: { clubSlug: 'mi-fiesta' } } },
    });

    const response = await stripeWebhook(stripeRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.action).toBe('ignored');
    expect(order.status).toBe('PENDING'); // the TTL sweep owns the release
    expect(mockPrisma.eventTicket.createMany).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it('404s while the events gate is off', async () => {
    seedOrder();
    mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'false' });

    const response = await stripeWebhook(stripeRequest());

    expect(response.status).toBe(404);
    expect(mockVerifyStripeSignature).not.toHaveBeenCalled();
  });

  it('refuses to confirm a completed session whose amount does not match the order total', async () => {
    const order = seedOrder(); // total 3001 -> 300100 cents, session claims 150000
    mockVerifyStripeSignature.mockResolvedValue(completedSessionEvent({ amount_total: 150000 }));

    const response = await stripeWebhook(stripeRequest());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('AMOUNT_MISMATCH');
    // The order keeps its status: never claimed, never ticketed, never mailed.
    expect(order.status).toBe('PENDING');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled(); // confirm never ran
    expect(mockPrisma.eventOrder.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.eventTicket.createMany).not.toHaveBeenCalled();
    expect(tickets).toHaveLength(0);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it('refuses to confirm a session charged in a currency other than the pinned one', async () => {
    // Amount matches (300100 cents) — ONLY the currency diverges from the
    // `ars` checkout pinned in createStripeCheckoutSession.
    const order = seedOrder();
    mockVerifyStripeSignature.mockResolvedValue(completedSessionEvent({ currency: 'usd' }));

    const response = await stripeWebhook(stripeRequest());
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('AMOUNT_MISMATCH');
    expect(order.status).toBe('PENDING');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it('keeps answering 409 AMOUNT_MISMATCH when the same mismatched session is re-delivered', async () => {
    seedOrder();
    mockVerifyStripeSignature.mockResolvedValue(completedSessionEvent({ amount_total: 150000 }));

    const first = await stripeWebhook(stripeRequest());
    const second = await stripeWebhook(stripeRequest());

    expect(first.status).toBe(409);
    expect((await first.json()).code).toBe('AMOUNT_MISMATCH');
    expect(second.status).toBe(409);
    expect((await second.json()).code).toBe('AMOUNT_MISMATCH');

    // Idempotent refusal: never confirmed on the retry either.
    expect(orders[0].status).toBe('PENDING');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(tickets).toHaveLength(0);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });
});

describe('late payment after the TTL sweep (blocker 1 / approach B)', () => {
  it('keeps the PENDING path untouched: confirms and issues without touching stock', async () => {
    const order = seedOrder();

    const response = await mpWebhook(mpRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ received: true, action: 'confirmed', tickets: 2, emailSent: true });
    expect(order.status).toBe('PAID');
    expect(tickets).toHaveLength(2);
    // A PENDING order still HOLDS its original reservation: the confirmation
    // must never re-reserve (or release) it. Byte-for-byte old behaviour.
    expect(mockPrisma.eventTicketType.updateMany).not.toHaveBeenCalled();
    expect(ticketPools['tt-1']).toBe(5);
  });

  it('completes a CANCELLED order when stock is available: PAID, tickets issued, QR email sent', async () => {
    const order = seedOrder({ status: 'CANCELLED' });

    const response = await mpWebhook(mpRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ received: true, action: 'confirmed', tickets: 2, emailSent: true });
    expect(order.status).toBe('PAID');
    expect(tickets).toHaveLength(2);
    // The sweep released this order's hold, so the confirmation re-reserved it.
    expect(ticketPools['tt-1']).toBe(5 - 2);
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
  });

  it('re-reserves through stock.ts: ONE guarded updateMany with gte + decrement (no arithmetic, no direct column write)', async () => {
    seedOrder({ status: 'CANCELLED' });

    const response = await mpWebhook(mpRequest());

    expect(response.status).toBe(200);
    // EXACTLY the statement stock.ts `reserve` emits. A read-modify-write or
    // a plain `remaining: <number>` write would not match this shape, and a
    // missing `gte` guard would not either.
    expect(mockPrisma.eventTicketType.updateMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.eventTicketType.updateMany).toHaveBeenCalledWith({
      where: { id: 'tt-1', remaining: { gte: 2 } },
      data: { remaining: { decrement: 2 } },
    });
  });

  it('answers PAID with ZERO tickets when stock cannot be re-reserved (manual-handling queue), explicitly', async () => {
    const order = seedOrder({ status: 'CANCELLED' });
    ticketPools['tt-1'] = 1; // `remaining >= 2` guard fails — someone took the last units
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const response = await mpWebhook(mpRequest());
      const body = await response.json();

      // The money was captured: acknowledged as PAID, never a 409, never
      // left CANCELLED, never a partial ticket set.
      expect(response.status).toBe(200);
      expect(body).toEqual({
        received: true,
        action: 'paid_without_tickets',
        tickets: 0,
        emailSent: false,
      });
      expect(order.status).toBe('PAID');
      expect(tickets).toHaveLength(0);
      expect(mockPrisma.eventTicket.createMany).not.toHaveBeenCalled();
      expect(mockSendEmail).not.toHaveBeenCalled();

      // Explicit, not swallowed: the outcome is asserted AND logged so the
      // manual queue cannot go unnoticed.
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        'event order PAID without tickets — manual handling required',
        expect.objectContaining({ orderId: 'order-1', eventId: 'e1' })
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('re-delivery of the SAME notification in the CANCELLED path: exactly one confirm, one ticket set', async () => {
    const order = seedOrder({ status: 'CANCELLED' });

    const first = await (await mpWebhook(mpRequest())).json();
    const second = await (await mpWebhook(mpRequest())).json();

    expect(first).toEqual({ received: true, action: 'confirmed', tickets: 2, emailSent: true });
    expect(second).toEqual({
      received: true,
      action: 'already_paid',
      tickets: 0,
      emailSent: false,
    });

    // One claim, one ticket set, one email, ONE re-reservation — despite
    // TWO deliveries of the same notification.
    expect(order.status).toBe('PAID');
    expect(tickets).toHaveLength(2);
    expect(mockPrisma.eventTicket.createMany).toHaveBeenCalledTimes(1);
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect(mockPrisma.eventTicketType.updateMany).toHaveBeenCalledTimes(1);
    expect(ticketPools['tt-1']).toBe(5 - 2); // stock decremented exactly once
  });
});

describe('manual-handling queue query (findPaidOrdersWithoutTickets)', () => {
  it('selects PAID orders with ticket items and zero EventTicket rows — read-only, no UI', async () => {
    const rows = [
      {
        id: 'order-1',
        eventId: 'e1',
        buyerEmail: 'ana@example.com',
        status: 'PAID',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        event: { name: 'Mi Fiesta', slug: 'mi-fiesta' },
      },
    ];
    mockPrisma.eventOrder.findMany.mockResolvedValue(rows);

    const result = await findPaidOrdersWithoutTickets();

    expect(result).toBe(rows);
    expect(mockPrisma.eventOrder.findMany).toHaveBeenCalledWith({
      where: {
        status: 'PAID',
        items: { some: { ticketTypeId: { not: null } } },
        tickets: { none: {} },
      },
      select: {
        id: true,
        eventId: true,
        buyerEmail: true,
        status: true,
        createdAt: true,
        event: { select: { name: true, slug: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    // Query only: it never mutates the queued order.
    expect(mockPrisma.eventOrder.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.eventTicket.createMany).not.toHaveBeenCalled();
  });
});
