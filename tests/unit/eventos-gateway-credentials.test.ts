import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const { mockPrisma, mockGetServerSession, mockCookies, mockUpsertGatewaySecrets } = vi.hoisted(
  () => ({
    mockPrisma: {
      siteConfig: { findFirst: vi.fn() },
      eventOrganizer: { findUnique: vi.fn() },
      eventGatewayCredential: { findMany: vi.fn(), upsert: vi.fn() },
    },
    mockGetServerSession: vi.fn(),
    mockCookies: vi.fn(),
    mockUpsertGatewaySecrets: vi.fn(),
  })
);

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next-auth', () => ({ getServerSession: mockGetServerSession }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));
// The crypto helper is mocked so the tests can assert the PLAINTEXT hand-off
// exactly once; AES-GCM itself stays in src/lib/eventos/gateway-credentials
// (exercised for real by the checkout/webhook suites).
vi.mock('@/lib/eventos/gateway-credentials', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/eventos/gateway-credentials')>()),
  upsertOrganizerGatewaySecrets: mockUpsertGatewaySecrets,
}));

import { GET, PUT } from '@/app/api/eventos/gateway-credentials/route';

/** Fictional ciphertext shapes (5-part `v1:` layout) — never real keys. */
const MP_ROW = {
  gateway: 'MERCADOPAGO',
  secret: 'v1:TESTsalt:TESTiv:TESTtag:TESTcipher',
  webhookSecret: 'v1:TESTwhsalt:TESTwhiv:TESTwhtag:TESTwhcipher',
};
const STRIPE_EMPTY_ROW = { gateway: 'STRIPE', secret: '', webhookSecret: null };

function request(opts: { query?: Record<string, string>; body?: unknown } = {}): NextRequest {
  const url = new URL('http://localhost/api/eventos/gateway-credentials');
  for (const [k, v] of Object.entries({ organizerId: 'org-1', ...(opts.query ?? {}) })) {
    url.searchParams.set(k, v);
  }
  return {
    cookies: { get: () => undefined },
    nextUrl: url,
    json: async () => opts.body ?? {},
  } as unknown as NextRequest;
}

function session(institutionId: string | null): void {
  mockGetServerSession.mockResolvedValue({ user: { id: 'admin-1', institutionId } });
}

function gateOn(): void {
  mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });
}

/** Puts the guard past gate + session + organizer ownership for `org-1`. */
function ownedScope(institutionId: string | null = null, clubId: string | null = null): void {
  session(institutionId);
  mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId });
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

describe('organizer gateway credentials route (TIC-3 collection setup)', () => {
  describe('guard scoping (design D8 family contract)', () => {
    it('answers 403 FORBIDDEN for a foreign organizer selection on GET', async () => {
      session('club-1');
      mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: 'club-2' });

      const response = await GET(request());
      const body = await response.json();

      expect(response.status).toBe(403);
      expect(body.code).toBe('FORBIDDEN');
      expect(mockPrisma.eventGatewayCredential.findMany).not.toHaveBeenCalled();
    });

    it('answers 403 FORBIDDEN for a foreign organizer on PUT before writing', async () => {
      session('club-1');
      mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: 'club-2' });

      const response = await PUT(
        request({ body: { gateway: 'MERCADOPAGO', secret: 'TEST-mp-token' } })
      );

      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe('FORBIDDEN');
      expect(mockUpsertGatewaySecrets).not.toHaveBeenCalled();
    });
  });

  describe('GET', () => {
    it('returns only booleans and never any secret material', async () => {
      ownedScope();
      mockPrisma.eventGatewayCredential.findMany.mockResolvedValue([
        MP_ROW,
        { ...STRIPE_EMPTY_ROW, secret: 'v1:TESTs:TESTi:TESTa:TESTc' },
      ]);

      const response = await GET(request());
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.data).toEqual([
        { gateway: 'MERCADOPAGO', configured: true, hasWebhookSecret: true },
        { gateway: 'STRIPE', configured: true, hasWebhookSecret: false },
      ]);
      // The wire carries zero credential material — not even ciphertext.
      const raw = JSON.stringify(body);
      expect(raw).not.toContain('TEST');
      expect(raw).not.toContain('v1:');
      expect(mockPrisma.eventGatewayCredential.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { organizerId: 'org-1' } })
      );
    });

    it('reports an empty row as not configured (no false "ready")', async () => {
      ownedScope();
      mockPrisma.eventGatewayCredential.findMany.mockResolvedValue([
        { gateway: 'MERCADOPAGO', secret: '', webhookSecret: null },
        { gateway: 'STRIPE', secret: '', webhookSecret: null },
      ]);

      const body = await (await GET(request())).json();

      expect(body.data).toEqual([
        { gateway: 'MERCADOPAGO', configured: false, hasWebhookSecret: false },
        { gateway: 'STRIPE', configured: false, hasWebhookSecret: false },
      ]);
    });
  });

  describe('PUT', () => {
    it('rejects a missing secret with 400 and writes nothing', async () => {
      ownedScope();

      const response = await PUT(request({ body: { gateway: 'MERCADOPAGO' } }));
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body.code).toBe('VALIDATION_ERROR');
      // Zod 4 reports a missing key as a type error; the path still names it.
      expect(body.details).toContain('secret');
      expect(mockUpsertGatewaySecrets).not.toHaveBeenCalled();
    });

    it('rejects a whitespace-only secret (trim runs before min)', async () => {
      ownedScope();

      const response = await PUT(
        request({ body: { gateway: 'MERCADOPAGO', secret: '   ' } })
      );

      expect(response.status).toBe(400);
      expect(mockUpsertGatewaySecrets).not.toHaveBeenCalled();
    });

    it('rejects an unknown gateway value', async () => {
      ownedScope();

      const response = await PUT(
        request({ body: { gateway: 'PAYPAL', secret: 'TEST-key' } })
      );

      expect(response.status).toBe(400);
      expect(mockUpsertGatewaySecrets).not.toHaveBeenCalled();
    });

    it('hands the plaintext to the crypto helper exactly once and answers booleans only', async () => {
      ownedScope();
      mockPrisma.eventGatewayCredential.findMany.mockResolvedValue([MP_ROW, STRIPE_EMPTY_ROW]);

      const response = await PUT(
        request({
          body: {
            gateway: 'MERCADOPAGO',
            secret: 'TEST-mp-access-token',
            webhookSecret: 'TEST-mp-client-secret',
          },
        })
      );
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(mockUpsertGatewaySecrets).toHaveBeenCalledTimes(1);
      expect(mockUpsertGatewaySecrets).toHaveBeenCalledWith('org-1', 'MERCADOPAGO', {
        secret: 'TEST-mp-access-token',
        webhookSecret: 'TEST-mp-client-secret',
      });
      // Same boolean shape as GET; the values just written are never echoed.
      expect(body.data).toEqual([
        { gateway: 'MERCADOPAGO', configured: true, hasWebhookSecret: true },
        { gateway: 'STRIPE', configured: false, hasWebhookSecret: false },
      ]);
      expect(JSON.stringify(body)).not.toContain('TEST');
    });

    it('treats an omitted webhookSecret as null (optional field)', async () => {
      ownedScope();
      mockPrisma.eventGatewayCredential.findMany.mockResolvedValue([
        { gateway: 'STRIPE', secret: 'v1:TESTs:TESTi:TESTa:TESTc', webhookSecret: null },
        { gateway: 'MERCADOPAGO', secret: '', webhookSecret: null },
      ]);

      const response = await PUT(
        request({ body: { gateway: 'STRIPE', secret: 'TEST-stripe-secret' } })
      );
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(mockUpsertGatewaySecrets).toHaveBeenCalledWith('org-1', 'STRIPE', {
        secret: 'TEST-stripe-secret',
        webhookSecret: null,
      });
      expect(body.data).toEqual([
        { gateway: 'MERCADOPAGO', configured: false, hasWebhookSecret: false },
        { gateway: 'STRIPE', configured: true, hasWebhookSecret: false },
      ]);
    });

    it('accepts an explicit null webhookSecret', async () => {
      ownedScope();
      mockPrisma.eventGatewayCredential.findMany.mockResolvedValue([]);

      const response = await PUT(
        request({ body: { gateway: 'MERCADOPAGO', secret: 'TEST-key', webhookSecret: null } })
      );

      expect(response.status).toBe(200);
      expect(mockUpsertGatewaySecrets).toHaveBeenCalledWith('org-1', 'MERCADOPAGO', {
        secret: 'TEST-key',
        webhookSecret: null,
      });
    });
  });
});
