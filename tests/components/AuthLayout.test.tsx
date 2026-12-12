import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import AuthLayout from '@/app/(auth)/layout';

/**
 * The auth shell presents the café photo as the login's visual panel
 * (banner on mobile, full-height half on desktop).
 */
describe('AuthLayout — foto del login', () => {
  it('muestra la foto del café como panel del login', () => {
    render(
      <AuthLayout>
        <p>formulario</p>
      </AuthLayout>
    );

    const photo = screen.getByRole('img', { name: /ingresa a libres cobros/i });
    // next/image serves an optimized /_next/image?url=... src; decode to compare.
    const src = decodeURIComponent(photo.getAttribute('src') ?? '');
    expect(src).toContain('/img/login-cafe.jpg');
    expect(screen.getByText('formulario')).toBeInTheDocument();
  });

  it('la foto del login existe en public/img', () => {
    expect(existsSync(resolve(process.cwd(), 'public/img/login-cafe.jpg'))).toBe(true);
  });
});
