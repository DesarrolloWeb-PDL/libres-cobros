import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

const { mockPrisma, gateMock } = vi.hoisted(() => ({
  mockPrisma: { event: { findMany: vi.fn() } },
  gateMock: { isEventsEnabled: vi.fn() },
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('@/lib/eventos/gate', () => ({ isEventsEnabled: gateMock.isEventsEnabled }));

import TicketsLandingPage, { generateMetadata } from '@/app/tickets/page';
import { TicketsHeader } from '@/components/tickets/TicketsHeader';

/** One ON_SALE event, as `prisma.event.findMany({ select })` returns it. */
function eventRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'e1',
    name: 'Festival de la Costa',
    slug: 'festival-de-la-costa',
    status: 'ON_SALE',
    startsAt: new Date('2026-12-31T21:00:00Z'),
    endsAt: new Date('2027-01-01T05:00:00Z'),
    location: 'Plaza del Pueblo',
    organizer: { name: 'Colectivo Sur' },
    ...overrides,
  };
}

beforeEach(() => {
  mockPrisma.event.findMany.mockReset();
  mockPrisma.event.findMany.mockResolvedValue([]);
  gateMock.isEventsEnabled.mockReset();
  gateMock.isEventsEnabled.mockResolvedValue(true);
});

describe('/tickets landing page', () => {
  it('serves the Libres Tickets metadata', async () => {
    const metadata = await generateMetadata();

    expect(metadata.title).toBe('Libres Tickets — Entradas para eventos');
    expect(metadata.description).toBe(
      'Festivales, cenas y torneos con entradas QR. Comprá en dos toques y entrá con tu código.'
    );
  });

  it('opens with the navy hero: eyebrow, headline, sub and both CTAs', async () => {
    render(await TicketsLandingPage());

    expect(screen.getByText('LIBRES TICKETS')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Del club a la calle.' })
    ).toBeInTheDocument();
    expect(
      screen.getByText('Festivales, cenas y torneos con entradas QR. Comprá en dos toques y entrá con tu código.')
    ).toBeInTheDocument();

    // "Explorar eventos" appears in nav, hero and footer — every instance
    // points at the public catalog.
    const explore = screen.getAllByRole('link', { name: 'Explorar eventos' });
    expect(explore.length).toBeGreaterThanOrEqual(2);
    for (const link of explore) expect(link).toHaveAttribute('href', '/eventos');
    expect(screen.getAllByRole('link', { name: 'Organizá tu evento' })[0]).toHaveAttribute(
      'href',
      '/registro'
    );
  });

  it('renders each event as a navy-poster card linking to its page', async () => {
    mockPrisma.event.findMany.mockResolvedValue([
      eventRow(),
      eventRow({
        id: 'e2',
        name: 'Tarde de Jazz',
        slug: 'tarde-de-jazz',
        status: 'PUBLISHED',
        location: 'Sala Verde',
        organizer: { name: 'Noche Abierta' },
      }),
    ]);

    render(await TicketsLandingPage());

    expect(screen.getByRole('heading', { level: 2, name: 'Próximos eventos' })).toBeInTheDocument();

    const first = screen.getByRole('link', { name: /Festival de la Costa/ });
    expect(first).toHaveAttribute('href', '/eventos/festival-de-la-costa');
    expect(first).toHaveTextContent('Comprar entradas');
    expect(first).toHaveTextContent('Organiza: Colectivo Sur');
    expect(first).toHaveTextContent('Plaza del Pueblo');
    expect(first.querySelector('time[datetime="2026-12-31T21:00:00.000Z"]')).not.toBeNull();
    expect(first.querySelector('time[datetime="2027-01-01T05:00:00.000Z"]')).not.toBeNull();
    // Visible keyboard focus on the card link, like the /eventos index.
    expect(first.className).toContain('focus-visible:ring-3');

    const second = screen.getByRole('link', { name: /Tarde de Jazz/ });
    expect(second).toHaveAttribute('href', '/eventos/tarde-de-jazz');
    expect(second).toHaveTextContent('Organiza: Noche Abierta');
  });

  it('shows the empty state while the catalog is empty or the gate is off', async () => {
    gateMock.isEventsEnabled.mockResolvedValue(false);

    render(await TicketsLandingPage());

    expect(screen.getByText('Muy pronto publicamos los primeros eventos.')).toBeInTheDocument();
    expect(mockPrisma.event.findMany).not.toHaveBeenCalled();
  });

  it('lays out the three organizer steps with the registration CTA', async () => {
    render(await TicketsLandingPage());

    expect(
      screen.getByRole('heading', { level: 2, name: 'Organizá tu evento en 3 pasos' })
    ).toBeInTheDocument();
    expect(screen.getByText('Creá tu cuenta de organizador')).toBeInTheDocument();
    expect(screen.getByText('Cargá el evento y los tipos de entrada')).toBeInTheDocument();
    expect(screen.getByText('Vendé con QR y cobrá directo')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Crear cuenta de organizador' })).toHaveAttribute(
      'href',
      '/registro'
    );
  });

  it('states the three trust facts', async () => {
    render(await TicketsLandingPage());

    expect(screen.getByText('QR verificable en la puerta')).toBeInTheDocument();
    expect(
      screen.getByText('La plata va directo a la cuenta del organizador')
    ).toBeInTheDocument();
    expect(screen.getByText('Sin app: se compra desde el navegador')).toBeInTheDocument();
  });

  it('closes with the footer links and the product line', async () => {
    render(await TicketsLandingPage());

    const footer = screen.getByRole('contentinfo');
    expect(within(footer).getByRole('link', { name: 'Explorar eventos' })).toHaveAttribute(
      'href',
      '/eventos'
    );
    expect(within(footer).getByRole('link', { name: 'Ingresar' })).toHaveAttribute(
      'href',
      '/login'
    );
    expect(within(footer).getByRole('link', { name: 'Privacidad' })).toHaveAttribute(
      'href',
      '/privacidad'
    );
    expect(within(footer).getByRole('link', { name: 'Soporte' })).toHaveAttribute(
      'href',
      '/soporte'
    );
    expect(within(footer).getByText('Un producto de Libres Cobros.')).toBeInTheDocument();
  });

  it('keeps club-billing language and prices off this page', async () => {
    mockPrisma.event.findMany.mockResolvedValue([eventRow()]);

    const { container } = render(await TicketsLandingPage());
    const text = container.textContent ?? '';

    // Standalone event language: no membership billing vocabulary, no prices.
    expect(text).not.toMatch(/socios?|cuotas?|instituci|recaudaci/i);
    expect(text).not.toMatch(/\$\s?\d/);
  });
});

describe('TicketsHeader', () => {
  it('links the wordmark and the two public doors', () => {
    render(<TicketsHeader />);

    expect(screen.getByRole('link', { name: 'Libres Tickets' })).toHaveAttribute('href', '/tickets');
    expect(screen.getAllByRole('link', { name: 'Explorar eventos' })[0]).toHaveAttribute(
      'href',
      '/eventos'
    );
    expect(screen.getAllByRole('link', { name: 'Organizá tu evento' })[0]).toHaveAttribute(
      'href',
      '/registro'
    );
  });

  it('splits the two Ingresar doors behind one menu', async () => {
    render(<TicketsHeader />);

    const trigger = screen.getByRole('button', { name: 'Ingresar' });
    fireEvent.click(trigger);

    const organizerDoor = await screen.findByText('Soy organizador');
    const buyerDoor = await screen.findByText('Mis entradas');
    expect(organizerDoor.closest('a')).toHaveAttribute('href', '/login');
    expect(buyerDoor.closest('a')).toHaveAttribute('href', '/mis-entradas');
  });

  it('opens the compact menu on the mobile toggle', () => {
    render(<TicketsHeader />);

    const toggle = screen.getByRole('button', { name: 'Abrir menú' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'tickets-mobile-menu');

    fireEvent.click(toggle);

    expect(screen.getByRole('button', { name: 'Cerrar menú' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(document.getElementById('tickets-mobile-menu')).not.toBeNull();
    // The compact menu repeats the desktop doors.
    expect(screen.getAllByRole('link', { name: 'Organizá tu evento' }).length).toBeGreaterThan(1);
  });
});
