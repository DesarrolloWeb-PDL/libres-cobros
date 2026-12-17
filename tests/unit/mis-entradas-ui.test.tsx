import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import MisEntradasPage from '@/app/mis-entradas/page';

/**
 * `/mis-entradas` page states: email form → 6-digit code form → orders list,
 * plus "Cambiar email", empty state, server-error surfacing and the payload
 * shape the portal renders. Fictitious fixtures only.
 */

const fetchMock = vi.fn();

interface RouteResponse {
  body?: unknown;
  status?: number;
}

interface FetchRoutes {
  session?: RouteResponse;
  requestCode?: RouteResponse;
  verifyCode?: RouteResponse;
  list?: RouteResponse;
}

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response;
}

/**
 * Routes fetch by URL. The first bare GET is the session check on mount
 * (401 by default → email step); later bare GETs are the order list.
 */
function installFetch(routes: FetchRoutes = {}) {
  let bareGets = 0;
  fetchMock.mockImplementation((url: string) => {
    if (String(url).endsWith('/request-code')) {
      return Promise.resolve(jsonResponse(routes.requestCode?.body ?? {}, routes.requestCode?.status ?? 200));
    }
    if (String(url).endsWith('/verify-code')) {
      return Promise.resolve(jsonResponse(routes.verifyCode?.body ?? {}, routes.verifyCode?.status ?? 200));
    }
    if (String(url).endsWith('/logout')) {
      return Promise.resolve(jsonResponse({ ok: true }));
    }
    bareGets += 1;
    if (bareGets === 1) {
      // Session check on mount: 401 unless the test hands us a body.
      const session = routes.session;
      const status = session?.status ?? (session?.body !== undefined ? 200 : 401);
      return Promise.resolve(
        jsonResponse(session?.body ?? { error: 'no session' }, status)
      );
    }
    return Promise.resolve(
      jsonResponse(routes.list?.body ?? { data: { orders: [] } }, routes.list?.status ?? 200)
    );
  });
}

function callBody(suffix: string): Record<string, unknown> {
  const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith(suffix));
  return JSON.parse(String(call![1].body));
}

const GENERIC_MESSAGE = 'Si ese email tiene entradas, te mandamos el código.';

const PAID_ORDER = {
  id: 'ord-1',
  eventName: 'Festival de la Costa',
  eventSlug: 'festival-de-la-costa',
  startsAt: '2026-12-31T12:00:00.000Z',
  status: 'PAID',
  ticketCount: 2,
};

const PENDING_ORDER = {
  id: 'ord-2',
  eventName: 'Tarde de Jazz',
  eventSlug: 'tarde-de-jazz',
  startsAt: '2026-11-15T12:00:00.000Z',
  status: 'PENDING',
  ticketCount: 1,
};

const CANCELLED_ORDER = {
  id: 'ord-3',
  eventName: 'Cena Benéfica',
  eventSlug: 'cena-benefica',
  startsAt: '2026-10-02T12:00:00.000Z',
  status: 'CANCELLED',
  ticketCount: 4,
};

async function requestCodeStep(email: string) {
  fireEvent.change(await screen.findByLabelText('Email'), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar código' }));
}

async function verifyStep(code: string) {
  fireEvent.change(await screen.findByLabelText('Código de 6 dígitos'), {
    target: { value: code },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Ver mis entradas' }));
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  installFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('/mis-entradas page', () => {
  it('opens on the email step under the Libres Tickets shell', async () => {
    render(<MisEntradasPage />);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Mis entradas' })
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Ingresá el email con el que compraste',
      })
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enviar código' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Libres Tickets' })).toHaveAttribute('href', '/tickets');
  });

  it('goes straight to the list when a session is already live', async () => {
    installFetch({ session: { body: { data: { orders: [PAID_ORDER] } } } });
    render(<MisEntradasPage />);

    expect(await screen.findByRole('heading', { level: 2, name: 'Tus entradas' })).toBeInTheDocument();
    expect(screen.getByText('Festival de la Costa')).toBeInTheDocument();
    expect(screen.getByText('31/12/2026')).toBeInTheDocument();
    expect(screen.getByText('Pago confirmado')).toBeInTheDocument();
    expect(screen.getByText('2 entradas')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Ver entrada/ })).toHaveAttribute(
      'href',
      '/eventos/festival-de-la-costa?order=ord-1'
    );
    expect(screen.getByRole('button', { name: 'Cambiar email' })).toBeInTheDocument();
  });

  it('moves to the code step after requesting a code', async () => {
    installFetch({ requestCode: { body: { message: GENERIC_MESSAGE } } });
    render(<MisEntradasPage />);

    await requestCodeStep('comprador@ejemplo.test');

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Te mandamos un código a tu email' })
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Código de 6 dígitos')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ver mis entradas' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cambiar email' })).toBeInTheDocument();
    expect(screen.getByText(GENERIC_MESSAGE)).toBeInTheDocument();
    expect(callBody('/request-code')).toEqual({ email: 'comprador@ejemplo.test' });
  });

  it('verifies the code and renders every order status with its link', async () => {
    installFetch({
      requestCode: { body: { message: GENERIC_MESSAGE } },
      verifyCode: { body: { ok: true, message: 'Acceso verificado.' } },
      list: { body: { data: { orders: [PAID_ORDER, PENDING_ORDER, CANCELLED_ORDER] } } },
    });
    const { container } = render(<MisEntradasPage />);

    await requestCodeStep('comprador@ejemplo.test');
    await verifyStep('123456');

    expect(await screen.findByRole('heading', { level: 2, name: 'Tus entradas' })).toBeInTheDocument();
    expect(screen.getByText('Pago confirmado')).toBeInTheDocument();
    expect(screen.getByText('Pago pendiente')).toBeInTheDocument();
    expect(screen.getByText('Cancelada')).toBeInTheDocument();

    const entryLinks = screen.getAllByRole('link', { name: /Ver entrada/ });
    expect(entryLinks).toHaveLength(3);
    expect(entryLinks[0]).toHaveAttribute('href', '/eventos/festival-de-la-costa?order=ord-1');
    expect(entryLinks[1]).toHaveAttribute('href', '/eventos/tarde-de-jazz?order=ord-2');
    expect(entryLinks[2]).toHaveAttribute('href', '/eventos/cena-benefica?order=ord-3');

    expect(callBody('/verify-code')).toEqual({
      email: 'comprador@ejemplo.test',
      code: '123456',
    });
    // Display-only: no money ever reaches the screen.
    expect(container.textContent).not.toMatch(/\$\s?\d/);
  });

  it('stays on the code step and shows the server message when verification fails', async () => {
    installFetch({
      requestCode: { body: { message: GENERIC_MESSAGE } },
      verifyCode: {
        status: 401,
        body: { error: 'El código es incorrecto o expiró. Pedí uno nuevo.', code: 'INVALID_CODE' },
      },
    });
    render(<MisEntradasPage />);

    await requestCodeStep('comprador@ejemplo.test');
    await verifyStep('000000');

    expect(
      await screen.findByText('El código es incorrecto o expiró. Pedí uno nuevo.')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Te mandamos un código a tu email' })
    ).toBeInTheDocument();
  });

  it('surfaces the rate-limit message and keeps the email step', async () => {
    installFetch({
      requestCode: {
        status: 429,
        body: { error: 'Demasiados intentos. Esperá un minuto y probá de nuevo.' },
      },
    });
    render(<MisEntradasPage />);

    await requestCodeStep('comprador@ejemplo.test');

    expect(
      await screen.findByText('Demasiados intentos. Esperá un minuto y probá de nuevo.')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Ingresá el email con el que compraste' })
    ).toBeInTheDocument();
  });

  it('returns to a clean email step through "Cambiar email"', async () => {
    installFetch({ requestCode: { body: { message: GENERIC_MESSAGE } } });
    render(<MisEntradasPage />);

    await requestCodeStep('comprador@ejemplo.test');
    fireEvent.click(await screen.findByRole('button', { name: 'Cambiar email' }));

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Ingresá el email con el que compraste' })
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveValue('');

    const logoutCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/logout'));
    expect(logoutCall).toBeDefined();
    expect(logoutCall![1].method).toBe('POST');
  });

  it('shows the empty state when the email has no purchases', async () => {
    installFetch({
      requestCode: { body: { message: GENERIC_MESSAGE } },
      verifyCode: { body: { ok: true } },
      list: { body: { data: { orders: [] } } },
    });
    render(<MisEntradasPage />);

    await requestCodeStep('comprador@ejemplo.test');
    await verifyStep('123456');

    const emptyState = await screen.findByText('Todavía no tenés entradas con este email.');
    expect(emptyState).toBeInTheDocument();
    // Scoped: the shell and footer also link to the catalog.
    const box = emptyState.closest('div')!;
    expect(within(box).getByRole('link', { name: 'Explorar eventos' })).toHaveAttribute(
      'href',
      '/eventos'
    );
  });
});

