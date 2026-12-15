import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const { refreshMock } = vi.hoisted(() => ({ refreshMock: vi.fn() }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/eventos/evt-1',
  useRouter: () => ({ push: vi.fn(), refresh: refreshMock, back: vi.fn() }),
}));

import { EventTicketTypesPanel } from '@/components/admin/eventos/EventTicketTypesPanel';
import type { EventTicketTypeData } from '@/components/admin/eventos/types';

/**
 * Panel unit tests (task 4.1 / spec TIC-1): the list renders the API rows
 * as-is (badges, `remaining` verbatim, money with no client math), create
 * posts exactly the schema fields (never `remaining`), edit PATCHes only the
 * changed fields and never `kind`, and delete confirms first then surfaces
 * the API's 409 Spanish message verbatim in the Alert. Testing is fully
 * fictional: no gateway, no money movement.
 */
function makeType(overrides: Partial<EventTicketTypeData> = {}): EventTicketTypeData {
  return {
    id: 'tt-1',
    eventId: 'evt-1',
    name: 'Entrada general',
    kind: 'GENERAL',
    price: '1500.5',
    cap: null,
    perOrderLimit: null,
    remaining: 42,
    ...overrides,
  };
}

function installFetch(response: {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn().mockResolvedValue(response);
  global.fetch = fetchMock as unknown as typeof global.fetch;
  return fetchMock;
}

describe('event ticket types panel (TIC-1)', () => {
  beforeEach(() => {
    refreshMock.mockReset();
    delete (globalThis as { fetch?: unknown }).fetch;
    delete (globalThis as { confirm?: unknown }).confirm;
  });

  afterEach(() => {
    delete (globalThis as { fetch?: unknown }).fetch;
    delete (globalThis as { confirm?: unknown }).confirm;
  });

  it('renders the list with kind badges and "Sin límite" for uncapped types', () => {
    render(
      <EventTicketTypesPanel
        eventId="evt-1"
        organizerId="org-1"
        initialTypes={[
          makeType({ id: 'tt-1', name: 'Cortesía prensa', kind: 'CORTESIA', cap: null, perOrderLimit: null }),
          makeType({ id: 'tt-2', name: 'Anticipada temprana', kind: 'ANTICIPADA', cap: 10, perOrderLimit: 2 }),
          makeType({ id: 'tt-3', name: 'Entrada general', kind: 'GENERAL', cap: null, perOrderLimit: 4 }),
        ]}
      />
    );

    const rows = screen.getAllByRole('row'); // header + one row per type
    expect(rows).toHaveLength(4);
    expect(within(rows[1]).getByText('Cortesía prensa')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Cortesía')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Anticipada')).toBeInTheDocument();
    expect(within(rows[3]).getByText('General')).toBeInTheDocument();

    // Null cap reads "Sin límite", null per-order limit reads "—", and an
    // uncapped type shows "—" for availability (never the INT4 stand-in).
    expect(screen.getAllByText('Sin límite')).toHaveLength(2);
    expect(screen.getAllByText('—')).toHaveLength(3);
    expect(screen.getByText('10')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
  });

  it('shows the money exactly as the API returned it, with no client-side math', () => {
    // `price` travels as the Decimal wire string and `remaining` verbatim.
    render(
      <EventTicketTypesPanel
        eventId="evt-1"
        organizerId="org-1"
        initialTypes={[makeType({ price: '1500.5', cap: 10, perOrderLimit: 2, remaining: 42 })]}
      />
    );

    expect(screen.getByText('$1500.5')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();
    // No formatting, no arithmetic: nothing rounds or groups the API value.
    expect(screen.queryByText(/\$1,500/)).toBeNull();
    expect(screen.queryByText('1500.50')).toBeNull();
  });

  it('shows a dash for availability on uncapped types, never the INT4 stand-in', () => {
    render(
      <EventTicketTypesPanel
        eventId="evt-1"
        organizerId="org-1"
        initialTypes={[makeType({ cap: null, remaining: 2147483647 })]}
      />
    );

    expect(screen.getByText('Sin límite')).toBeInTheDocument();
    // The server's uncapped sentinel must never reach the operator's screen.
    expect(screen.queryByText('2147483647')).toBeNull();
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1);
  });

  it('creates a type posting the schema fields and never `remaining`', async () => {
    const fetchMock = installFetch({
      ok: true,
      status: 201,
      json: async () => ({ data: makeType() }),
    });

    render(
      <EventTicketTypesPanel eventId="evt-1" organizerId="org-1" initialTypes={[]} />
    );

    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'VIP' } });
    fireEvent.change(screen.getByLabelText('Precio'), { target: { value: '2500.75' } });
    fireEvent.change(screen.getByLabelText('Cupo (opcional)'), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Límite por compra (opcional)'), {
      target: { value: '4' },
    });
    // The kind select is create-only (StyledSelect: its `for`-labelled
    // trigger carries the accessible name "Tipo", then the option buttons).
    fireEvent.click(screen.getByRole('button', { name: 'Tipo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Anticipada' }));

    fireEvent.click(screen.getByRole('button', { name: 'Agregar tipo de entrada' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, request] = fetchMock.mock.calls[0] as [string, { method: string; body: string }];
    expect(url).toBe('/api/eventos/evt-1/ticket-types?organizerId=org-1');
    expect(request.method).toBe('POST');

    const body = JSON.parse(request.body) as Record<string, unknown>;
    expect(body).toEqual({
      name: 'VIP',
      kind: 'ANTICIPADA',
      price: 2500.75,
      cap: 30,
      perOrderLimit: 4,
    });
    expect(body).not.toHaveProperty('remaining');

    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('edits with a PATCH of only the changed fields, keeping `kind` immutable', async () => {
    const fetchMock = installFetch({
      ok: true,
      status: 200,
      json: async () => ({ data: makeType() }),
    });

    render(
      <EventTicketTypesPanel
        eventId="evt-1"
        organizerId="org-1"
        initialTypes={[makeType({ name: 'Entrada general', kind: 'GENERAL', cap: 10, perOrderLimit: 2 })]}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Editar tipo Entrada general' }));
    const editRow = screen.getByTestId('tt-edit-row');

    // Prefilled from the API row; kind is disabled with the immutability hint.
    expect(within(editRow).getByLabelText('Nombre')).toHaveValue('Entrada general');
    expect(within(editRow).getByLabelText('Precio')).toHaveValue(1500.5);
    expect(within(editRow).getByLabelText('Cupo (opcional)')).toHaveValue(10);
    expect(within(editRow).getByRole('button', { name: 'General' })).toBeDisabled();
    expect(
      within(editRow).getByText('El tipo no se puede cambiar después de creado')
    ).toBeInTheDocument();

    fireEvent.change(within(editRow).getByLabelText('Precio'), { target: { value: '2000' } });
    fireEvent.click(within(editRow).getByRole('button', { name: 'Guardar' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, request] = fetchMock.mock.calls[0] as [string, { method: string; body: string }];
    expect(url).toBe('/api/eventos/evt-1/ticket-types?organizerId=org-1&ticketTypeId=tt-1');
    expect(request.method).toBe('PATCH');

    const body = JSON.parse(request.body) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(['price']);
    expect(body.price).toBe(2000);
    expect(body).not.toHaveProperty('kind');
    expect(body).not.toHaveProperty('remaining');

    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
  });

  it('confirms before deleting and surfaces the 409 message verbatim', async () => {
    const confirmMock = vi.fn(() => true);
    globalThis.confirm = confirmMock as unknown as typeof globalThis.confirm;
    const fetchMock = installFetch({
      ok: false,
      status: 409,
      json: async () => ({
        error: 'No se puede eliminar',
        details: 'Este tipo de entrada ya tiene entradas emitidas; no se puede eliminar.',
        code: 'TICKET_TYPE_HAS_TICKETS',
      }),
    });

    render(
      <EventTicketTypesPanel
        eventId="evt-1"
        organizerId="org-1"
        initialTypes={[makeType({ name: 'Entrada general' })]}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar tipo Entrada general' }));

    await waitFor(() =>
      expect(confirmMock).toHaveBeenCalledWith(
        '¿Eliminar el tipo de entrada "Entrada general"? Esta acción no se puede deshacer.'
      )
    );
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/eventos/evt-1/ticket-types?organizerId=org-1&ticketTypeId=tt-1',
        { method: 'DELETE' }
      )
    );
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Este tipo de entrada ya tiene entradas emitidas; no se puede eliminar.'
      )
    );
  });
});
