import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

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
  });

  it('el header navega a la sección de eventos', async () => {
    render(await LandingPage());

    const navLink = screen.getAllByRole('link', { name: 'Eventos' });
    expect(navLink.length).toBeGreaterThan(0);
    expect(navLink[0]).toHaveAttribute('href', '#eventos');
  });
});
