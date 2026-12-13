import { describe, it, expect, vi, beforeEach } from 'vitest';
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

  it('las cards de fotos usan la imagen de fondo con scrim', async () => {
    render(await LandingPage());

    const section = document.getElementById('eventos')!;
    const headings = Array.from(section.querySelectorAll('h3'));
    const cardOf = (pattern: RegExp) =>
      headings.find((h) => pattern.test(h.textContent ?? ''))?.closest('div[class*="rounded-xl"]');

    for (const [pattern, src] of [
      [/entradas/i, '/img/eventos-entradas.jpg'],
      [/cantina/i, '/img/eventos-cantina.jpg'],
      [/t[oó]tem/i, '/img/eventos-totem.jpg'],
      [/caja/i, '/img/eventos-pto-venta.jpg'],
    ] as const) {
      const card = cardOf(pattern);
      expect(card).not.toBeNull();
      expect(card!.innerHTML).toContain(src);
      expect(card!.innerHTML).toContain('bg-cover');
    }
  });

  // Flow triptychs must stay fully readable: rendered as a contained <img>,
  // never as a cropped background.
  it('las cards de sectores y pre-venta muestran el flujo como imagen completa', async () => {
    render(await LandingPage());

    const section = document.getElementById('eventos')!;
    const headings = Array.from(section.querySelectorAll('h3'));
    const cardOf = (pattern: RegExp) =>
      headings.find((h) => pattern.test(h.textContent ?? ''))?.closest('div[class*="rounded-xl"]');

    for (const [pattern, src] of [
      [/sectores|mesas/i, '/img/eventos-ubicaciones.jpg'],
      [/pre-venta|anticipad/i, '/img/eventos-pre-venta.jpg'],
    ] as const) {
      const card = cardOf(pattern);
      expect(card).not.toBeNull();
      const img = card!.querySelector('img');
      expect(img).not.toBeNull();
      // next/image may route the src through its optimizer; match the asset.
      expect(decodeURIComponent(img!.getAttribute('src') ?? '')).toContain(src);
      expect(card!.innerHTML).not.toContain('bg-cover');
    }
  });

  // The six services are phases of an event's life — the section's one
  // organizing structure. Card order follows the real-world sequence.
  it('ordena las cards por fase del evento (antes / durante / cierre)', async () => {
    render(await LandingPage());

    const eventos = document.getElementById('eventos')!;
    const phases = Array.from(eventos.querySelectorAll('section[aria-label]'));
    expect(phases.map((p) => p.getAttribute('aria-label'))).toEqual([
      'Antes del evento',
      'Durante el evento',
      'Al cerrar el evento',
    ]);

    const titles = (el: Element) =>
      Array.from(el.querySelectorAll('h3'))
        .map((h) => h.textContent ?? '')
        .join(' | ');
    expect(titles(phases[0])).toMatch(/pre-venta/i);
    expect(titles(phases[0])).toMatch(/entradas/i);
    expect(titles(phases[0])).toMatch(/sectores/i);
    expect(titles(phases[1])).toMatch(/cantina/i);
    expect(titles(phases[1])).toMatch(/tótem/i);
    expect(titles(phases[2])).toMatch(/caja/i);
  });
});
