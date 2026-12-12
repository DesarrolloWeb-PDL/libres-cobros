import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const { mockPrisma, mockRequireEventGate, MockEventAuthError } = vi.hoisted(() => {
  class MockEventAuthError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  }
  return {
    mockPrisma: { eventOrder: { findUnique: vi.fn() } },
    mockRequireEventGate: vi.fn(),
    MockEventAuthError,
  };
});

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('@/lib/eventos/guard', () => ({
  EventAuthError: MockEventAuthError,
  requireEventGate: mockRequireEventGate,
}));

import { GET } from '@/app/api/eventos/public/orders/[orderId]/route';

function get(orderId: string): Promise<Response> {
  const request = {
    cookies: { get: () => undefined },
    nextUrl: new URL(`http://localhost/api/eventos/public/orders/${orderId}`),
    headers: { get: () => null },
  } as unknown as NextRequest;
  return GET(request, { params: Promise.resolve({ orderId }) });
}

const PAID_ORDER = {
  status: 'PAID',
  event: { name: 'Festival', slug: 'festival' },
  tickets: [
    { qrToken: 'tok-1', ticketType: { name: 'General' } },
    { qrToken: 'tok-2', ticketType: { name: 'VIP' } },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireEventGate.mockResolvedValue(undefined);
});

/**
 * Public order status endpoint: powers the on-screen QR panel after the
 * gateway return (`?checkout=...&order=<id>`). Security contract: plain 404
 * while the gate is off or for unknown ids (no existence disclosure), and
 * tickets are served ONLY for a PAID order.
 */
describe('GET /api/eventos/public/orders/[orderId]', () => {
  it('answers a plain 404 while the events gate is off, touching nothing else', async () => {
    mockRequireEventGate.mockRejectedValue(new MockEventAuthError(404, 'Not found'));

    const response = await get('ord-1');

    expect(response.status).toBe(404);
    expect(mockPrisma.eventOrder.findUnique).not.toHaveBeenCalled();
  });

  it('answers a plain 404 for an unknown order (no existence disclosure)', async () => {
    mockPrisma.eventOrder.findUnique.mockResolvedValue(null);

    const response = await get('nope');
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body.error).toBe('Not found');
  });

  it('returns PENDING with no tickets while the gateway has not confirmed', async () => {
    mockPrisma.eventOrder.findUnique.mockResolvedValue({
      status: 'PENDING',
      event: { name: 'Festival', slug: 'festival' },
      tickets: [],
    });

    const response = await get('ord-1');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.status).toBe('PENDING');
    expect(body.data.eventName).toBe('Festival');
    expect(body.data.tickets).toEqual([]);
  });

  it('never serves tickets for a non-PAID order', async () => {
    mockPrisma.eventOrder.findUnique.mockResolvedValue({
      status: 'CANCELLED',
      event: { name: 'Festival', slug: 'festival' },
      tickets: [{ qrToken: 'tok-x', ticketType: { name: 'General' } }],
    });

    const response = await get('ord-1');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.status).toBe('CANCELLED');
    expect(body.data.tickets).toEqual([]);
  });

  it('serves PAID tickets with a renderable QR data URL, in order', async () => {
    mockPrisma.eventOrder.findUnique.mockResolvedValue(PAID_ORDER);

    const response = await get('ord-1');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.status).toBe('PAID');
    expect(body.data.tickets).toHaveLength(2);
    expect(body.data.tickets[0]).toEqual({
      qrToken: 'tok-1',
      ticketTypeName: 'General',
      qrDataUrl: expect.stringMatching(/^data:image\/png;base64,/),
    });
    expect(body.data.tickets[1].ticketTypeName).toBe('VIP');
    expect(mockPrisma.eventOrder.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'ord-1' } })
    );
  });
});
