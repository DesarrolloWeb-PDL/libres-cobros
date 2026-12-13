import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const { gateMock, refreshMock } = vi.hoisted(() => ({
  gateMock: { isEventsEnabled: vi.fn() },
  refreshMock: vi.fn(),
}));

vi.mock('@/lib/eventos/gate', () => ({
  isEventsEnabled: gateMock.isEventsEnabled,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/eventos',
  useRouter: () => ({ push: vi.fn(), refresh: refreshMock, back: vi.fn() }),
}));

vi.mock('next-auth/react', () => ({
  useSession: () => ({ data: { user: { role: 'ADMIN' } } }),
  signOut: vi.fn(),
}));

import { AdminSidebar } from '@/components/admin/AdminSidebar';
import { EventLifecycleControl } from '@/components/admin/eventos/EventLifecycleControl';
import { EventList } from '@/components/admin/eventos/EventList';
import { EventQuotePanel } from '@/components/admin/eventos/EventQuotePanel';

describe('events admin navigation gate (EMG-8)', () => {
  beforeEach(() => {
    gateMock.isEventsEnabled.mockReset();
    refreshMock.mockReset();
  });

  it('renders no event navigation while the gate is off', async () => {
    gateMock.isEventsEnabled.mockResolvedValue(false);

    render(await AdminSidebar({}));

    // The rest of the sidebar still renders — only events stay hidden.
    expect(screen.getByRole('link', { name: /panel/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /eventos/i })).toBeNull();
  });

  it('renders the events navigation when the gate is on', async () => {
    gateMock.isEventsEnabled.mockResolvedValue(true);

    render(await AdminSidebar({}));

    const eventsLink = screen.getByRole('link', { name: /eventos/i });
    expect(eventsLink).toHaveAttribute('href', '/admin/eventos');
  });
});

describe('event lifecycle control (EMG-3)', () => {
  beforeEach(() => {
    refreshMock.mockReset();
    delete (globalThis as { fetch?: unknown }).fetch;
  });

  it('offers only the single legal next transition from DRAFT', () => {
    render(<EventLifecycleControl eventId="evt-1" organizerId="org-1" status="DRAFT" />);

    expect(screen.getByRole('button', { name: 'Publicar' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /iniciar venta/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /cerrar venta/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /liquidar/i })).toBeNull();
  });

  it('offers no transition at all once the event is SETTLED', () => {
    render(<EventLifecycleControl eventId="evt-1" organizerId="org-1" status="SETTLED" />);

    expect(
      screen.queryByRole('button', { name: /publicar|iniciar venta|cerrar venta|liquidar/i })
    ).toBeNull();
    expect(screen.getByText(/estado final/i)).toBeInTheDocument();
  });

  it('posts the legal step and shows the API message on 409', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({
        error: 'Transición no válida',
        details: 'Event cannot move from ON_SALE to DRAFT',
        code: 'INVALID_TRANSITION',
      }),
    });
    global.fetch = fetchMock as unknown as typeof global.fetch;

    render(<EventLifecycleControl eventId="evt-1" organizerId="org-1" status="ON_SALE" />);

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar venta' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/eventos/evt-1/transition?organizerId=org-1',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ status: 'CLOSED' }),
        })
      );
    });
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Event cannot move from ON_SALE to DRAFT'
      );
    });
    expect(refreshMock).toHaveBeenCalled();
  });

  it('applies the single legal step on success', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { eventId: 'evt-1', from: 'DRAFT', to: 'PUBLISHED' } }),
    });
    global.fetch = fetchMock as unknown as typeof global.fetch;

    render(<EventLifecycleControl eventId="evt-1" organizerId="org-1" status="DRAFT" />);

    fireEvent.click(screen.getByRole('button', { name: 'Publicar' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/eventos/evt-1/transition?organizerId=org-1',
        expect.objectContaining({ method: 'POST' })
      );
    });
    await waitFor(() => {
      expect(refreshMock).toHaveBeenCalled();
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('event list empty state (EMG-2)', () => {
  it('renders the empty state when the organizer has no events', () => {
    // The empty state passes a lucide icon *component reference*; rendering it
    // used to throw React error #31 (forwardRef object as a child).
    render(<EventList events={[]} />);

    expect(screen.getByText('No hay eventos')).toBeInTheDocument();
    expect(
      screen.getByText('Este organizador todavía no tiene eventos cargados.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /nuevo evento/i })).toBeInTheDocument();
  });
});

describe('event quote panel (PRG-2, PRG-3, PRG-5, EMG-10)', () => {
  beforeEach(() => {
    refreshMock.mockReset();
    delete (globalThis as { fetch?: unknown }).fetch;
  });

  it('renders exactly the four line kinds and never offers connectivity', () => {
    render(<EventQuotePanel eventId="evt-1" organizerId="org-1" quote={null} />);

    const rows = screen.getAllByRole('group');
    expect(rows).toHaveLength(4);
    expect(screen.getByRole('group', { name: 'Ticketeo base' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Ticketeo por tique' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Punto de venta' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Equipamiento' })).toBeInTheDocument();

    // Connectivity is never a selectable kind (PRG-2): there is no option
    // anywhere on the panel — only the informational copy below.
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.queryByRole('group', { name: /conectividad/i })).toBeNull();
    expect(
      screen.getByText('La conectividad está incluida en el alquiler de equipamiento.')
    ).toBeInTheDocument();

    // D7 copy, verbatim.
    expect(screen.getByText('Ingresá el precio unitario de cada servicio.')).toBeInTheDocument();
    expect(screen.getByText('Guardá el presupuesto antes de cerrar el evento.')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Guardar presupuesto' })
    ).toBeInTheDocument();
  });

  it('locks the base quantity at 1 and disables the per-ticket quantity with its hint', () => {
    render(<EventQuotePanel eventId="evt-1" organizerId="org-1" quote={null} />);

    const baseQuantity = within(
      screen.getByRole('group', { name: 'Ticketeo base' })
    ).getByLabelText('Cantidad');
    expect(baseQuantity).toBeDisabled();
    expect((baseQuantity as HTMLInputElement).value).toBe('1');

    const perTicketQuantity = within(
      screen.getByRole('group', { name: 'Ticketeo por tique' })
    ).getByLabelText('Cantidad');
    expect(perTicketQuantity).toBeDisabled();
    expect(screen.getByText('Se calcula al liquidar según los tiques emitidos')).toBeInTheDocument();

    // POS and equipment quantities stay operator-editable integers >= 1.
    const posQuantity = within(
      screen.getByRole('group', { name: 'Punto de venta' })
    ).getByLabelText('Cantidad');
    expect(posQuantity).toBeEnabled();
    expect((posQuantity as HTMLInputElement).value).toBe('1');
  });

  it('adds extra EQUIPMENT rows without touching the other kinds', () => {
    render(<EventQuotePanel eventId="evt-1" organizerId="org-1" quote={null} />);

    fireEvent.click(screen.getByRole('button', { name: 'Agregar equipo' }));

    expect(screen.getAllByRole('group')).toHaveLength(5);
    expect(screen.getAllByText('Equipamiento')).toHaveLength(2);
    expect(screen.getByRole('group', { name: 'Ticketeo base' })).toBeInTheDocument();
  });

  it('refuses to save until every unit price is entered', async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof global.fetch;

    render(<EventQuotePanel eventId="evt-1" organizerId="org-1" quote={null} />);

    fireEvent.click(screen.getByRole('button', { name: 'Guardar presupuesto' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Ingresá el precio unitario de cada servicio.'
      );
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it('saves with PUT ?organizerId= and posts lines without any total', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { id: 'quote-1', eventId: 'evt-1' } }),
    });
    global.fetch = fetchMock as unknown as typeof global.fetch;

    render(<EventQuotePanel eventId="evt-1" organizerId="org-1" quote={null} />);

    for (const amount of screen.getAllByLabelText('Precio unitario')) {
      fireEvent.change(amount, { target: { value: '150.50' } });
    }

    fireEvent.click(screen.getByRole('button', { name: 'Guardar presupuesto' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/eventos/evt-1/quote?organizerId=org-1',
        expect.objectContaining({ method: 'PUT' })
      );
    });

    const [url, request] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(url).toContain('?organizerId=org-1');
    const body = JSON.parse(request.body) as Record<string, unknown>;

    // D2: the payload is ONLY `{ lines }` — no total anywhere, per line too.
    expect(Object.keys(body)).toEqual(['lines']);
    const lines = body.lines as Record<string, unknown>[];
    expect(lines).toHaveLength(4);
    for (const line of lines) {
      expect(line).not.toHaveProperty('total');
      expect(line).not.toHaveProperty('lineTotal');
      expect(line.unitAmount).toBe(150.5);
    }
    expect(lines[0]).toMatchObject({ kind: 'TICKETING_BASE', quantity: 1 });
    expect(lines[1]).toMatchObject({ kind: 'TICKETING_PER_TICKET', quantity: 0 });
    expect(lines[3]).toMatchObject({ kind: 'EQUIPMENT', quantity: 1 });

    await waitFor(() => {
      expect(refreshMock).toHaveBeenCalled();
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
