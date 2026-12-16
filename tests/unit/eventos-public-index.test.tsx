import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const { mockPrisma, gateMock } = vi.hoisted(() => ({
  mockPrisma: {
    event: { findMany: vi.fn() },
  },
  gateMock: { isEventsEnabled: vi.fn() },
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('@/lib/eventos/gate', () => ({ isEventsEnabled: gateMock.isEventsEnabled }));

import PublicEventsIndexPage, { generateMetadata } from '@/app/eventos/page';
import { listPublicEvents } from '@/lib/eventos/public-page';

/** One ON_SALE event, as `prisma.event.findMany({ select })` returns it. */
function eventRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'e1',
    name: 'Fiesta Anual',
    slug: 'fiesta-anual',
    status: 'ON_SALE',
    startsAt: new Date('2026-12-31T21:00:00Z'),
    endsAt: new Date('2027-01-01T05:00:00Z'),
    location: 'Club Central',
    organizer: { name: 'Los Organizadores' },
    ...overrides,
  };
}

beforeEach(() => {
  mockPrisma.event.findMany.mockReset();
  mockPrisma.event.findMany.mockResolvedValue([]);
  gateMock.isEventsEnabled.mockReset();
  gateMock.isEventsEnabled.mockResolvedValue(true);
});

describe('public events index loader (design D9 / route table /eventos/*)', () => {
  it('reads the gate first and answers an empty list while it is off', async () => {
    gateMock.isEventsEnabled.mockResolvedValue(false);

    const events = await listPublicEvents();

    expect(events).toEqual([]);
    expect(mockPrisma.event.findMany).not.toHaveBeenCalled();
  });

  it('queries only non-DRAFT events, soonest first, with public-safe fields', async () => {
    mockPrisma.event.findMany.mockResolvedValue([]);

    await listPublicEvents();

    expect(mockPrisma.event.findMany).toHaveBeenCalledWith({
      where: { status: { not: 'DRAFT' } },
      orderBy: { startsAt: 'asc' },
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        startsAt: true,
        endsAt: true,
        location: true,
        organizer: { select: { name: true } },
      },
    });

    // Money, counts and club data stay out of this public surface.
    const { select } = mockPrisma.event.findMany.mock.calls[0][0];
    expect(select).not.toHaveProperty('price');
    expect(select).not.toHaveProperty('club');
    expect(select.organizer).toEqual({ select: { name: true } });
  });

  it('maps rows to public list items and drops any DRAFT that slips through', async () => {
    mockPrisma.event.findMany.mockResolvedValue([
      eventRow(),
      eventRow({ id: 'e0', name: 'Borrador', slug: 'borrador', status: 'DRAFT' }),
    ]);

    const events = await listPublicEvents();

    expect(events).toEqual([
      {
        id: 'e1',
        name: 'Fiesta Anual',
        slug: 'fiesta-anual',
        status: 'ON_SALE',
        startsAt: new Date('2026-12-31T21:00:00Z'),
        endsAt: new Date('2027-01-01T05:00:00Z'),
        location: 'Club Central',
        organizerName: 'Los Organizadores',
      },
    ]);
    // Only the organizer's NAME crossed the loader — no nested club data.
    expect(events[0]).not.toHaveProperty('organizer');
    expect(events[0]).not.toHaveProperty('clubId');
  });
});

describe('/eventos index page', () => {
  it('serves the house metadata for the catalog', async () => {
    const metadata = await generateMetadata();

    expect(metadata.title).toBe('Eventos — Libres Cobros');
    expect(metadata.description).toBe('Mirá los próximos eventos y comprá tus entradas online.');
  });

  it('renders each event as a whole-card link with badge, dates and organizer', async () => {
    mockPrisma.event.findMany.mockResolvedValue([
      eventRow(),
      eventRow({
        id: 'e2',
        name: 'Tarde de Jazz',
        slug: 'tarde-de-jazz',
        status: 'PUBLISHED',
        location: 'Sala Verde',
        organizer: { name: 'Club Sur' },
      }),
    ]);

    render(await PublicEventsIndexPage());

    expect(screen.getByRole('heading', { level: 1, name: 'Próximos eventos' })).toBeInTheDocument();

    // First card: the Link wraps the WHOLE card — name, badge, date range,
    // location, organizer line and the "Ver evento" CTA all inside it.
    const first = screen.getByRole('link', { name: /Fiesta Anual/ });
    expect(first).toHaveAttribute('href', '/eventos/fiesta-anual');
    expect(first).toHaveTextContent('En venta');
    expect(first).toHaveTextContent('Club Central');
    expect(first).toHaveTextContent('Organiza: Los Organizadores');
    expect(first).toHaveTextContent('Ver evento');
    expect(first.querySelector('time[datetime="2026-12-31T21:00:00.000Z"]')).not.toBeNull();
    expect(first.querySelector('time[datetime="2027-01-01T05:00:00.000Z"]')).not.toBeNull();
    // Visible keyboard focus styling on the card link.
    expect(first.className).toContain('focus-visible:ring-3');

    const second = screen.getByRole('link', { name: /Tarde de Jazz/ });
    expect(second).toHaveAttribute('href', '/eventos/tarde-de-jazz');
    expect(second).toHaveTextContent('Publicado');
    expect(second).toHaveTextContent('Organiza: Club Sur');

    // Both CTAs resolve to their own event page.
    const ctas = screen.getAllByRole('link', { name: /Ver evento/ });
    expect(ctas.map((cta) => cta.getAttribute('href'))).toEqual([
      '/eventos/fiesta-anual',
      '/eventos/tarde-de-jazz',
    ]);
  });

  it('shows the empty state when the catalog has no events', async () => {
    mockPrisma.event.findMany.mockResolvedValue([]);

    render(await PublicEventsIndexPage());

    expect(screen.getByText('No hay eventos disponibles por ahora.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Ver evento/ })).toBeNull();
  });

  it('shows the same empty state while the gate is off, reading no rows', async () => {
    gateMock.isEventsEnabled.mockResolvedValue(false);

    render(await PublicEventsIndexPage());

    expect(screen.getByText('No hay eventos disponibles por ahora.')).toBeInTheDocument();
    expect(mockPrisma.event.findMany).not.toHaveBeenCalled();
  });
});
