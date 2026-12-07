import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const { mockPrisma, mockGetServerSession, mockCookies } = vi.hoisted(() => ({
  mockPrisma: { siteConfig: { findFirst: vi.fn() } },
  mockGetServerSession: vi.fn(),
  mockCookies: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next-auth', () => ({ getServerSession: mockGetServerSession }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));

import { GET } from '@/app/api/eventos/probe/route';
import { createEventStaffSession, EVENT_STAFF_SESSION_COOKIE } from '@/lib/eventos/guard';

function request(cookieValue?: string): NextRequest {
  return {
    cookies: {
      get: (name: string) =>
        name === EVENT_STAFF_SESSION_COOKIE && cookieValue ? { value: cookieValue } : undefined,
    },
    nextUrl: { searchParams: new URLSearchParams() },
  } as unknown as NextRequest;
}

beforeEach(() => {
  mockPrisma.siteConfig.findFirst.mockReset();
  mockGetServerSession.mockReset();
  mockCookies.mockReset();
  mockCookies.mockResolvedValue({ get: () => undefined });
  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
});

describe('GET /api/eventos/probe', () => {
  it('responds 404 while the gate is off', async () => {
    mockPrisma.siteConfig.findFirst.mockResolvedValue(null);

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(404);
    // Plain not-found body: it must not name the gated subsystem (design D9).
    expect(body.error?.code ?? body.code).toBe('NOT_FOUND');
    expect(JSON.stringify(body)).not.toMatch(/event|gate|subsystem/i);
  });

  it('responds 200 with the gate on and no staff session', async () => {
    mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.gate).toBe('on');
    expect(body.data.staff).toBeNull();
  });

  it('echoes the caller staff context when a valid session cookie is present', async () => {
    mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });
    const token = createEventStaffSession({
      kind: 'staff',
      staffId: 'staff-7',
      eventId: 'event-z',
      role: 'CANTINA',
    });

    const response = await GET(request(token));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.staff).toEqual({
      staffId: 'staff-7',
      eventId: 'event-z',
      role: 'CANTINA',
    });
  });

  it('ignores a tampered staff cookie but stays 200', async () => {
    mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });
    const forged = 'eyJmYWtlIjp0cnVlfQ.not-a-signature';

    const response = await GET(request(forged));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.staff).toBeNull();
  });

  it('maps an unexpected failure to 500 without leaking internals', async () => {
    mockPrisma.siteConfig.findFirst.mockRejectedValue(new Error('connection refused'));

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(JSON.stringify(body)).not.toMatch(/connection refused/);
  });
});
