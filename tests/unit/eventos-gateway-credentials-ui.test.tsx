import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const { refreshMock } = vi.hoisted(() => ({ refreshMock: vi.fn() }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/eventos/evt-1',
  useRouter: () => ({ push: vi.fn(), refresh: refreshMock, back: vi.fn() }),
}));

import { EventGatewayCredentialsPanel } from '@/components/admin/eventos/EventGatewayCredentialsPanel';
import type { GatewayGateStatus } from '@/types/eventos';

/**
 * Panel unit tests (spec TIC-3 collection setup): password inputs that are
 * never prefilled, the configured chip vs the unconfigured warning, a save
 * that posts ONLY the non-empty fields, and API errors surfaced verbatim in
 * the Alert. Testing is fully fictional: `TEST-…` keys only, no real-looking
 * credentials, no gateway calls.
 */
const GATES: GatewayGateStatus[] = [
  { gateway: 'MERCADOPAGO', configured: true, hasWebhookSecret: true },
  { gateway: 'STRIPE', configured: false, hasWebhookSecret: false },
];

function installFetch(response: {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn().mockResolvedValue(response);
  global.fetch = fetchMock as unknown as typeof global.fetch;
  return fetchMock;
}

function renderPanel(gates: GatewayGateStatus[] = GATES) {
  return render(<EventGatewayCredentialsPanel organizerId="org-1" gates={gates} />);
}

describe('organizer gateway credentials panel (TIC-3 collection setup)', () => {
  beforeEach(() => {
    refreshMock.mockReset();
    delete (globalThis as { fetch?: unknown }).fetch;
  });

  afterEach(() => {
    delete (globalThis as { fetch?: unknown }).fetch;
  });

  it('renders both secret inputs as password fields, never prefilled', () => {
    renderPanel();

    const secrets = screen.getAllByLabelText('Clave secreta');
    const webhooks = screen.getAllByLabelText('Clave de webhook (opcional)');
    expect(secrets).toHaveLength(2);
    expect(webhooks).toHaveLength(2);
    for (const input of [...secrets, ...webhooks]) {
      expect(input).toHaveAttribute('type', 'password');
      expect(input).toHaveValue('');
    }
    // The API only returns booleans, so no stored value can leak into the form.
    expect(screen.queryByDisplayValue(/TEST-/)).toBeNull();
  });

  it('shows the configured chip for a configured gateway and the warning for the rest', () => {
    renderPanel();

    expect(screen.getByText('Configurado')).toBeInTheDocument();
    expect(
      screen.getByText('Sin configurar — el checkout no puede cobrar hasta cargarlas')
    ).toBeInTheDocument();
    expect(screen.getByText('Webhook configurado')).toBeInTheDocument();
    // Mercado Pago is configured: it must NOT carry the warning badge.
    const mpRegion = screen.getByRole('region', { name: 'Mercado Pago' });
    expect(within(mpRegion).queryByText(/Sin configurar/)).toBeNull();
  });

  it('sends only { gateway, secret } when the webhook field is left empty', async () => {
    const fetchMock = installFetch({ ok: true, status: 200, json: async () => ({ data: [] }) });
    renderPanel();

    const mpRegion = screen.getByRole('region', { name: 'Mercado Pago' });
    fireEvent.change(within(mpRegion).getByLabelText('Clave secreta'), {
      target: { value: 'TEST-mp-access-token' },
    });
    fireEvent.click(within(mpRegion).getByRole('button', { name: 'Guardar credenciales' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, { method: string; body: string }];
    expect(url).toBe('/api/eventos/gateway-credentials?organizerId=org-1');
    expect(init.method).toBe('PUT');

    const body = JSON.parse(init.body) as Record<string, unknown>;
    expect(body).toEqual({ gateway: 'MERCADOPAGO', secret: 'TEST-mp-access-token' });
    expect(body).not.toHaveProperty('webhookSecret');

    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
    // The draft is cleared after the save: plaintext does not linger in state.
    expect(within(mpRegion).getByLabelText('Clave secreta')).toHaveValue('');
  });

  it('includes webhookSecret only when it was filled in', async () => {
    const fetchMock = installFetch({ ok: true, status: 200, json: async () => ({ data: [] }) });
    renderPanel();

    const stripeRegion = screen.getByRole('region', { name: 'Stripe' });
    fireEvent.change(within(stripeRegion).getByLabelText('Clave secreta'), {
      target: { value: 'TEST-stripe-secret' },
    });
    fireEvent.change(within(stripeRegion).getByLabelText('Clave de webhook (opcional)'), {
      target: { value: 'TEST-stripe-whsec' },
    });
    fireEvent.click(within(stripeRegion).getByRole('button', { name: 'Guardar credenciales' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(JSON.parse(init.body)).toEqual({
      gateway: 'STRIPE',
      secret: 'TEST-stripe-secret',
      webhookSecret: 'TEST-stripe-whsec',
    });
  });

  it('surfaces the API error details in the Alert and refreshes nothing', async () => {
    installFetch({
      ok: false,
      status: 400,
      json: async () => ({
        error: 'Datos inválidos',
        details: 'secret: Clave secreta requerida',
        code: 'VALIDATION_ERROR',
      }),
    });
    renderPanel();

    const mpRegion = screen.getByRole('region', { name: 'Mercado Pago' });
    fireEvent.change(within(mpRegion).getByLabelText('Clave secreta'), {
      target: { value: 'TEST-mp-access-token' },
    });
    fireEvent.click(within(mpRegion).getByRole('button', { name: 'Guardar credenciales' }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('secret: Clave secreta requerida')
    );
    // The Alert echoes the API message, never the payload that was typed in.
    expect(screen.getByRole('alert')).not.toHaveTextContent('TEST-');
    expect(refreshMock).not.toHaveBeenCalled();
  });
});
