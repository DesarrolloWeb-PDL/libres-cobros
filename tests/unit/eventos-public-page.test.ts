import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Prisma } from '@prisma/client';

const { mockPrisma, gateMock } = vi.hoisted(() => ({
  mockPrisma: {
    event: { findUnique: vi.fn() },
    eventTicketType: { findMany: vi.fn() },
  },
  gateMock: { isEventsEnabled: vi.fn() },
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('@/lib/eventos/gate', () => ({ isEventsEnabled: gateMock.isEventsEnabled }));

import { loadPublicEventPage, resolveCheckoutBanner } from '@/lib/eventos/public-page';

/** One ON_SALE event, as `prisma.event.findUnique({ select })` returns it. */
function eventRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'e1',
    name: 'Fiesta Anual',
    slug: 'fiesta-anual',
    status: 'ON_SALE',
    location: 'Club Central',
    startsAt: new Date('2026-12-31T21:00:00Z'),
    endsAt: new Date('2027-01-01T05:00:00Z'),
    saleOpensAt: new Date('2026-12-01T10:00:00Z'),
    saleClosesAt: null,
    ...overrides,
  };
}

function ticketRows() {
  return [
    {
      id: 'tt-1',
      name: 'General',
      price: new Prisma.Decimal('1500.50'),
      cap: 100,
      remaining: 42,
      perOrderLimit: 4,
    },
    {
      id: 'tt-2',
      name: 'VIP',
      price: new Prisma.Decimal('8000'),
      // cap === null => UNCAPPED: `remaining` is the INT4 stand-in (stock.ts).
      cap: null,
      remaining: 2147483647,
      perOrderLimit: null,
    },
  ];
}

beforeEach(() => {
  mockPrisma.event.findUnique.mockReset();
  mockPrisma.eventTicketType.findMany.mockReset();
  mockPrisma.eventTicketType.findMany.mockResolvedValue([]);
  gateMock.isEventsEnabled.mockReset();
  gateMock.isEventsEnabled.mockResolvedValue(true);
});

describe('4.9 public event page loader (task 4.9 / design D9)', () => {
  it('answers notFound while the gate is off, without reading any event row', async () => {
    gateMock.isEventsEnabled.mockResolvedValue(false);
    mockPrisma.event.findUnique.mockResolvedValue(eventRow());

    const result = await loadPublicEventPage('fiesta-anual', 'success');

    expect(result).toEqual({ notFound: true });
    expect(mockPrisma.event.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.eventTicketType.findMany).not.toHaveBeenCalled();
  });

  it('re-reads the gate on every call (state is per-request, never cached)', async () => {
    mockPrisma.event.findUnique.mockResolvedValue(null);

    await loadPublicEventPage('a', undefined);
    await loadPublicEventPage('b', undefined);

    expect(gateMock.isEventsEnabled).toHaveBeenCalledTimes(2);
  });

  it('answers notFound for an unknown slug', async () => {
    mockPrisma.event.findUnique.mockResolvedValue(null);

    const result = await loadPublicEventPage('no-existe', undefined);

    expect(result).toEqual({ notFound: true });
    expect(mockPrisma.event.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { slug: 'no-existe' } })
    );
    expect(mockPrisma.eventTicketType.findMany).not.toHaveBeenCalled();
  });

  it('answers notFound for a DRAFT event and never loads its ticket types', async () => {
    mockPrisma.event.findUnique.mockResolvedValue(eventRow({ status: 'DRAFT' }));

    const result = await loadPublicEventPage('fiesta-anual', undefined);

    expect(result).toEqual({ notFound: true });
    expect(mockPrisma.eventTicketType.findMany).not.toHaveBeenCalled();
  });

  it('renders an ON_SALE event with its ticket types and no banner', async () => {
    mockPrisma.event.findUnique.mockResolvedValue(eventRow());
    mockPrisma.eventTicketType.findMany.mockResolvedValue(ticketRows());

    const result = await loadPublicEventPage('fiesta-anual', undefined);
    if (result.notFound) throw new Error('expected the event to render');

    expect(result.event.status).toBe('ON_SALE');
    expect(result.event.name).toBe('Fiesta Anual');
    expect(result.event.location).toBe('Club Central');
    expect(result.ticketTypes).toHaveLength(2);
    expect(result.ticketTypes[0].name).toBe('General');
    // Money stays a Decimal on the way out (design D7) — never a JS number.
    expect(result.ticketTypes[0].price).toBeInstanceOf(Prisma.Decimal);
    expect(result.ticketTypes[0].price.toFixed(2)).toBe('1500.50');
    expect(result.ticketTypes[0].remaining).toBe(42);
    expect(result.ticketTypes[0].perOrderLimit).toBe(4);
    expect(result.banner).toBeNull();

    expect(mockPrisma.eventTicketType.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: 'e1' } })
    );
  });

  it('maps ?checkout=success to the success banner with its exact copy', async () => {
    mockPrisma.event.findUnique.mockResolvedValue(eventRow());
    mockPrisma.eventTicketType.findMany.mockResolvedValue(ticketRows());

    const result = await loadPublicEventPage('fiesta-anual', 'success');
    if (result.notFound) throw new Error('expected the event to render');

    expect(result.banner).toEqual({
      result: 'success',
      message: 'Pago aprobado. Recibirás tus entradas por email.',
    });
  });

  it('shows NO banner for an unknown ?checkout value', async () => {
    mockPrisma.event.findUnique.mockResolvedValue(eventRow());
    mockPrisma.eventTicketType.findMany.mockResolvedValue(ticketRows());

    const result = await loadPublicEventPage('fiesta-anual', 'bogus');
    if (result.notFound) throw new Error('expected the event to render');

    expect(result.banner).toBeNull();
  });

  it('still renders a CLOSED event (no 404 once the sale window is over)', async () => {
    mockPrisma.event.findUnique.mockResolvedValue(eventRow({ status: 'CLOSED' }));
    mockPrisma.eventTicketType.findMany.mockResolvedValue(ticketRows());

    const result = await loadPublicEventPage('fiesta-anual', 'cancel');
    if (result.notFound) throw new Error('expected the event to render');

    expect(result.event.status).toBe('CLOSED');
    expect(result.banner).toEqual({
      result: 'cancel',
      message: 'Pago cancelado. Puedes intentarlo de nuevo.',
    });
  });
});

describe('checkout result banner mapping (task 4.9)', () => {
  it('maps the four gateway outcomes to their exact Spanish copy', () => {
    expect(resolveCheckoutBanner('success')?.message).toBe(
      'Pago aprobado. Recibirás tus entradas por email.'
    );
    expect(resolveCheckoutBanner('pending')?.message).toBe(
      'Pago en proceso. Te avisaremos por email cuando se confirme.'
    );
    expect(resolveCheckoutBanner('cancel')?.message).toBe(
      'Pago cancelado. Puedes intentarlo de nuevo.'
    );
    expect(resolveCheckoutBanner('failure')?.message).toBe(
      'Pago rechazado. Intenta nuevamente o prueba otro medio de pago.'
    );
  });

  it('returns no banner for absent, unknown or non-string values', () => {
    expect(resolveCheckoutBanner(undefined)).toBeNull();
    expect(resolveCheckoutBanner('bogus')).toBeNull();
    expect(resolveCheckoutBanner('')).toBeNull();
    expect(resolveCheckoutBanner(['success', 'bogus'])).toEqual({
      result: 'success',
      message: 'Pago aprobado. Recibirás tus entradas por email.',
    });
  });
});

describe('buy section loader (task 4.10 / spec TIC-3)', () => {
  it('offers NO purchasable data for every status except ON_SALE', async () => {
    for (const status of ['PUBLISHED', 'CLOSED', 'SETTLED'] as const) {
      mockPrisma.event.findUnique.mockResolvedValue(eventRow({ status }));
      mockPrisma.eventTicketType.findMany.mockResolvedValue(ticketRows());

      const result = await loadPublicEventPage('fiesta-anual', undefined);
      if (result.notFound) throw new Error('expected the event to render');

      expect(result.buy).toEqual({ purchasable: false });
    }
  });

  it('exposes ON_SALE ticket types with exact prices and quantity bounds', async () => {
    mockPrisma.event.findUnique.mockResolvedValue(eventRow());
    mockPrisma.eventTicketType.findMany.mockResolvedValue(ticketRows());

    const result = await loadPublicEventPage('fiesta-anual', undefined);
    if (result.notFound) throw new Error('expected the event to render');
    expect(result.buy.purchasable).toBe(true);
    if (!result.buy.purchasable) throw new Error('unreachable');

    const [general, vip] = result.buy.ticketTypes;

    // Exact Decimal serialization for the client (no float leaves the server).
    expect(general.priceLabel).toBe('1500.50');
    expect(general.availabilityLabel).toBe('Quedan 42 disponibles');
    // Bound = min(perOrderLimit 4, remaining 42).
    expect(general.maxQuantity).toBe(4);
    expect(general.soldOut).toBe(false);

    // Uncapped type: `remaining` is the INT4 stand-in, so it is IGNORED and
    // the only bound is the (absent) per-order limit.
    expect(vip.priceLabel).toBe('8000.00');
    expect(vip.availabilityLabel).toBe('Disponible');
    expect(vip.maxQuantity).toBeNull();
    expect(vip.soldOut).toBe(false);

    // The buy rows are serialization-safe: no Decimal crosses to the client.
    expect(general).not.toHaveProperty('price');
  });

  it('marks a sold-out type unavailable with zero selectable quantity', async () => {
    mockPrisma.event.findUnique.mockResolvedValue(eventRow());
    mockPrisma.eventTicketType.findMany.mockResolvedValue([
      { id: 'tt-9', name: 'Última', price: new Prisma.Decimal('1500.50'), cap: 10, remaining: 0, perOrderLimit: 4 },
    ]);

    const result = await loadPublicEventPage('fiesta-anual', undefined);
    if (result.notFound || !result.buy.purchasable) throw new Error('expected the buy section');

    expect(result.buy.ticketTypes[0]).toEqual({
      id: 'tt-9',
      name: 'Última',
      priceLabel: '1500.50',
      availabilityLabel: 'Agotado',
      maxQuantity: 0,
      soldOut: true,
    });
  });

  it('bounds by remaining stock when stock sits below the per-order limit', async () => {
    mockPrisma.event.findUnique.mockResolvedValue(eventRow());
    mockPrisma.eventTicketType.findMany.mockResolvedValue([
      { id: 'tt-8', name: 'General', price: new Prisma.Decimal('1500.50'), cap: 100, remaining: 2, perOrderLimit: 4 },
    ]);

    const result = await loadPublicEventPage('fiesta-anual', undefined);
    if (result.notFound || !result.buy.purchasable) throw new Error('expected the buy section');

    expect(result.buy.ticketTypes[0].maxQuantity).toBe(2);
    expect(result.buy.ticketTypes[0].soldOut).toBe(false);
    expect(result.buy.ticketTypes[0].availabilityLabel).toBe('Quedan 2 disponibles');
  });

  it('stays purchasable-but-empty for an ON_SALE event with no ticket types', async () => {
    mockPrisma.event.findUnique.mockResolvedValue(eventRow());
    mockPrisma.eventTicketType.findMany.mockResolvedValue([]);

    const result = await loadPublicEventPage('fiesta-anual', undefined);
    if (result.notFound) throw new Error('expected the event to render');

    expect(result.buy).toEqual({ purchasable: true, ticketTypes: [] });
  });

  it('keeps gate-off as the single notFound shape — buy data never leaks', async () => {
    gateMock.isEventsEnabled.mockResolvedValue(false);

    const result = await loadPublicEventPage('fiesta-anual', undefined);

    expect(result).toEqual({ notFound: true });
  });
});
