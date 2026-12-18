import { describe, it, expect, vi, afterEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import TicketsPage from '@/app/tickets/page';
import { TicketsHeader } from '@/components/tickets/TicketsHeader';

const FALLBACK_URL = 'https://libres-tickets.vercel.app';

/**
 * `redirect()` throws an Error whose `digest` encodes the target as
 * `NEXT_REDIRECT;<type>;<url>;<status>;` — the URL is field index 2.
 */
function redirectTarget(run: () => unknown): string {
  let thrown: unknown;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  const digest =
    thrown instanceof Error && 'digest' in thrown ? String(thrown.digest) : undefined;
  expect(digest ?? '', 'expected redirect() to throw NEXT_REDIRECT').toMatch(/^NEXT_REDIRECT;/);
  return String(digest).split(';')[2];
}

describe('/tickets → the standalone Libres Tickets app', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('redirects to the env-driven standalone URL', () => {
    vi.stubEnv('NEXT_PUBLIC_LIBRES_TICKETS_URL', 'https://tickets.example.test');

    expect(redirectTarget(() => TicketsPage())).toBe('https://tickets.example.test');
  });

  it('falls back to the live app when the env var is unset', () => {
    vi.stubEnv('NEXT_PUBLIC_LIBRES_TICKETS_URL', undefined);

    expect(redirectTarget(() => TicketsPage())).toBe(FALLBACK_URL);
  });
});

describe('TicketsHeader', () => {
  it('links the Eventos wordmark and the two public doors', () => {
    render(<TicketsHeader />);

    expect(screen.getByRole('link', { name: 'Eventos' })).toHaveAttribute('href', '/eventos');
    expect(screen.getAllByRole('link', { name: 'Explorar eventos' })[0]).toHaveAttribute(
      'href',
      '/eventos'
    );
    expect(screen.getAllByRole('link', { name: 'Organizá tu evento' })[0]).toHaveAttribute(
      'href',
      '/registro'
    );
  });

  it('carries no "Libres Tickets" copy — that brand belongs to the standalone app', () => {
    const { container } = render(<TicketsHeader />);

    expect(container.textContent).not.toMatch(/libres tickets/i);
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
