import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Pin the env BEFORE the landing module loads: its CTA constant reads
// NEXT_PUBLIC_LIBRES_TICKETS_URL at module scope.
vi.hoisted(() => vi.stubEnv('NEXT_PUBLIC_LIBRES_TICKETS_URL', 'https://tickets.example.test'));

const TICKETS_URL = 'https://tickets.example.test';
import { render, screen } from '@testing-library/react';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('@/lib/saas-plans', () => ({
  getActiveLandingPlans: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/lib/pricing-commitments', () => ({
  commitments: [],
}));

import LandingPage from '@/app/page';

/**
 * The one-off events domain is a headline landing feature: it must have its
 * own anchored section with the approved slogan direction ("Del club a la
 * calle"), reachable from the header nav.
 */
describe('Landing — sección de eventos', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('muestra la sección #eventos con el slogan de eventos', async () => {
    render(await LandingPage());

    const section = document.getElementById('eventos');
    expect(section).not.toBeNull();

    // Slogan direction approved by the maintainer: "Del club a la calle".
    expect(screen.getByRole('heading', { level: 2, name: /Del club a la calle/i })).toBeInTheDocument();
  });

  it('lista las funciones clave de eventos: entradas QR, sectores, cantina y liquidación', async () => {
    render(await LandingPage());

    const section = document.getElementById('eventos')!;
    const headings = Array.from(section.querySelectorAll('h3')).map((h) => h.textContent ?? '');
    expect(headings.some((t) => /entradas.*QR/i.test(t))).toBe(true);
    expect(headings.some((t) => /sectores|mesas/i.test(t))).toBe(true);
    expect(headings.some((t) => /cantina|stock/i.test(t))).toBe(true);
    expect(headings.some((t) => /liquidaci[oó]n|caja/i.test(t))).toBe(true);
    expect(headings.some((t) => /pre-venta|anticipad/i.test(t))).toBe(true);
    expect(headings.some((t) => /t[oó]tem/i.test(t))).toBe(true);
  });

  it('el header navega a la sección de eventos', async () => {
    render(await LandingPage());

    const navLink = screen.getAllByRole('link', { name: 'Eventos' });
    expect(navLink.length).toBeGreaterThan(0);
    expect(navLink[0]).toHaveAttribute('href', '#eventos');
  });

  it('muestra la banda de foto del festival detrás del encabezado de eventos', async () => {
    render(await LandingPage());

    const section = document.getElementById('eventos')!;
    const backdrop = section.querySelector('div[aria-hidden="true"]');
    expect(backdrop).not.toBeNull();
    expect(backdrop?.innerHTML).toContain('/img/landing-eventos.jpg');
  });

  it('los assets de fotos de eventos existen en public/img', () => {
    const assets = [
      'landing-eventos.jpg',
      'eventos-entradas.jpg',
      'eventos-cantina.jpg',
      'eventos-ubicaciones.jpg',
      'eventos-pre-venta.jpg',
      'eventos-totem.jpg',
      'eventos-pto-venta.jpg',
    ];
    for (const asset of assets) {
      expect(existsSync(resolve(process.cwd(), 'public/img', asset))).toBe(true);
    }
  });

  // User requirement: every card is a full-cover photo tile — the image
  // covers the card completely and the copy sits on the navy bottom scrim.
  it('las 6 cards usan su imagen como fondo a sangre completa', async () => {
    render(await LandingPage());

    const section = document.getElementById('eventos')!;
    const headings = Array.from(section.querySelectorAll('h3'));
    const cardOf = (pattern: RegExp) =>
      headings.find((h) => pattern.test(h.textContent ?? ''))?.closest('div[class*="rounded-2xl"]');

    for (const [pattern, src] of [
      [/pre-venta|anticipad/i, '/img/eventos-pre-venta.jpg'],
      [/entradas/i, '/img/eventos-entradas.jpg'],
      [/sectores|mesas/i, '/img/eventos-ubicaciones.jpg'],
      [/cantina/i, '/img/eventos-cantina.jpg'],
      [/t[oó]tem/i, '/img/eventos-totem.jpg'],
      [/caja/i, '/img/eventos-pto-venta.jpg'],
    ] as const) {
      const card = cardOf(pattern);
      expect(card).not.toBeNull();
      expect(card!.innerHTML).toContain(src);
      expect(card!.innerHTML).toContain('bg-cover');
      // The image is a background that covers the whole card, not an
      // embedded image inside it.
      expect(card!.querySelector('img')).toBeNull();
    }
  });

  // The events product is standalone (an organizer is a group of people, a
  // club is optional): the final invitation must never require club
  // registration.
  it('la invitación final no exige registrar un club', async () => {
    render(await LandingPage());

    const eventos = document.getElementById('eventos')!;
    const cta = screen.getByRole('link', { name: /creá tu evento y probalo/i });
    expect(cta).toHaveAttribute('href', '/admin/eventos');
    expect(eventos.textContent).not.toMatch(/registrá el tuyo|se activa por club/i);
  });

  // The events section is the natural doorway to the standalone Libres
  // Tickets product: an external, env-driven link (S4 — the brand and the
  // landing live in the standalone app now).
  it('la sección de eventos enlaza a Libres Tickets', async () => {
    render(await LandingPage());

    const link = screen.getByRole('link', { name: /mirá libres tickets/i });
    expect(link).toHaveAttribute('href', TICKETS_URL);
  });

  // The six services keep the event's sequence: the grid reads left to right
  // from pre-sale to closing.
  it('ordena las cards por el ciclo de vida del evento', async () => {
    render(await LandingPage());

    const section = document.getElementById('eventos')!;
    const titles = Array.from(section.querySelectorAll('h3')).map((h) => h.textContent ?? '');
    expect(titles).toEqual([
      'Pre-venta y compras anticipadas',
      'Entradas con QR',
      'Sectores, mesas y asientos',
      'Cantina y barra bajo control',
      'Tótem de autoservicio',
      'Caja cerrada, plata clara',
    ]);
  });
});
