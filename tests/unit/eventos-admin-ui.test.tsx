import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const { gateMock, refreshMock, adminFetchMock, cookiesMock, quotePanelSpy, contractPanelSpy } =
  vi.hoisted(() => ({
    gateMock: { isEventsEnabled: vi.fn(), isEventQuotePricingEnabled: vi.fn() },
    refreshMock: vi.fn(),
    adminFetchMock: vi.fn(),
    cookiesMock: vi.fn(),
    quotePanelSpy: vi.fn(),
    contractPanelSpy: vi.fn(),
  }));

vi.mock('@/lib/eventos/gate', () => ({
  isEventsEnabled: gateMock.isEventsEnabled,
  isEventQuotePricingEnabled: gateMock.isEventQuotePricingEnabled,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/eventos',
  useRouter: () => ({ push: vi.fn(), refresh: refreshMock, back: vi.fn() }),
  // The detail page only reaches these on error paths; fail loudly instead of
  // silently swallowing a regression in the flag-OFF/ON wiring.
  notFound: () => {
    throw new Error('unexpected notFound() in the detail-page test');
  },
  redirect: (href: string) => {
    throw new Error(`unexpected redirect(${href}) in the detail-page test`);
  },
}));

vi.mock('next/headers', () => ({ cookies: cookiesMock }));
vi.mock('@/lib/admin-fetch', () => ({ adminFetch: adminFetchMock }));

// Heavy form stub: the page describe pins the pricing-panel swap, not the
// edit form (EventForm is not exercised anywhere else in this file).
vi.mock('@/components/admin/eventos/EventForm', () => ({
  EventForm: () => <div data-testid="event-form" />,
}));

// Spy wrappers record every render (the assertions below) while delegating to
// the real components: the PR5 panel tests keep rendering the actual
// EventQuotePanel, and the flag-OFF branch still mounts the real contract
// panel (rollback parity), only observed through the spy.
vi.mock('@/components/admin/eventos/EventQuotePanel', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/components/admin/eventos/EventQuotePanel')>();
  return {
    ...actual,
    EventQuotePanel: (props: Parameters<typeof actual.EventQuotePanel>[0]) => {
      quotePanelSpy(props);
      return <actual.EventQuotePanel {...props} />;
    },
  };
});

vi.mock('@/components/admin/eventos/EventContractPanel', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/components/admin/eventos/EventContractPanel')>();
  return {
    ...actual,
    EventContractPanel: (props: Parameters<typeof actual.EventContractPanel>[0]) => {
      contractPanelSpy(props);
      return <actual.EventContractPanel {...props} />;
    },
  };
});

vi.mock('next-auth/react', () => ({
  // Institution admin: an ADMIN session WITH an institution. Organizer
  // accounts (ADMIN, no institution) are covered in organizer-signup-ui.
  useSession: () => ({ data: { user: { role: 'ADMIN', institutionId: 'club-1' } } }),
  signOut: vi.fn(),
}));

import { AdminSidebar } from '@/components/admin/AdminSidebar';
import { EventLifecycleControl } from '@/components/admin/eventos/EventLifecycleControl';
import { EventList } from '@/components/admin/eventos/EventList';
import { EventQuotePanel } from '@/components/admin/eventos/EventQuotePanel';
import { ORGANIZER_COOKIE } from '@/components/admin/eventos/constants';
import EventoDetailPage from '@/app/admin/eventos/[id]/page';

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
    expect(screen.queryByRole('link', { name: /organizadores/i })).toBeNull();
  });

  it('renders the events navigation when the gate is on', async () => {
    gateMock.isEventsEnabled.mockResolvedValue(true);

    render(await AdminSidebar({}));

    const eventsLink = screen.getByRole('link', { name: /^eventos$/i });
    expect(eventsLink).toHaveAttribute('href', '/admin/eventos');

    // The standalone organizers surface lives in the same gated group.
    const organizersLink = screen.getByRole('link', { name: /organizadores/i });
    expect(organizersLink).toHaveAttribute('href', '/admin/eventos/organizadores');
  });

  // The nav groups follow the domain's own structure: club management,
  // the separate events service, platform admin and settings. Empty groups
  // (visibility filtered by role/flag) render no label at all.
  it('grupos the navigation by domain, hiding empty groups', async () => {
    gateMock.isEventsEnabled.mockResolvedValue(true);

    render(await AdminSidebar({}));

    expect(screen.getByText('Gestión del club')).toBeInTheDocument();
    expect(screen.getByText('Eventos puntuales')).toBeInTheDocument();
    expect(screen.getByText('Ajustes')).toBeInTheDocument();
    // Platform administration is SUPER_ADMIN-only: no items, no label.
    expect(screen.queryByText('Plataforma')).toBeNull();
  });

  it('renders no events group label while the gate is off', async () => {
    gateMock.isEventsEnabled.mockResolvedValue(false);

    render(await AdminSidebar({}));

    expect(screen.queryByText('Eventos puntuales')).toBeNull();
    expect(screen.getByText('Gestión del club')).toBeInTheDocument();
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

// ---------------------------------------------------------------------------
// 4.2 (PR6, design D7 / spec EMG-10) — the detail page reads
// `isEventQuotePricingEnabled()` server-side: ON renders the quote panel under
// "Presupuesto por evento" and never fetches or mounts the contract panel;
// OFF keeps today's "Contrato" section with the contract panel (rollback).
// ---------------------------------------------------------------------------
describe('event detail page pricing flag swap (EMG-10, D7)', () => {
  const eventFixture = {
    id: 'evt-1',
    organizerId: 'org-1',
    name: 'Festival de prueba',
    slug: 'festival-de-prueba',
    status: 'CLOSED' as const,
    location: 'Salón ficticio',
    startsAt: '2026-03-01T12:00:00.000Z',
    endsAt: '2026-03-02T12:00:00.000Z',
  };

  /** Dispatches adminFetch by URL: event, contract, quote, then ticket types. */
  function installAdminFetch(quote: unknown): void {
    adminFetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/quote')) {
        return { ok: true, status: 200, json: async () => ({ data: quote }) };
      }
      if (url.includes('/contract')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { feeMode: 'FIXED', fixedAmount: '50000' } }),
        };
      }
      if (url.includes('/ticket-types')) {
        return { ok: true, status: 200, json: async () => ({ data: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({ data: eventFixture }) };
    });
  }

  async function renderDetailPage(): Promise<void> {
    render(await EventoDetailPage({ params: Promise.resolve({ id: 'evt-1' }) }));
  }

  beforeEach(() => {
    gateMock.isEventQuotePricingEnabled.mockReset();
    adminFetchMock.mockReset();
    cookiesMock.mockReset();
    quotePanelSpy.mockReset();
    contractPanelSpy.mockReset();
    cookiesMock.mockReturnValue({
      get: (name: string) =>
        name === ORGANIZER_COOKIE ? { value: 'org-1' } : undefined,
    });
  });

  it('flag ON renders the quote panel under "Presupuesto por evento" and hides the contract panel', async () => {
    gateMock.isEventQuotePricingEnabled.mockResolvedValue(true);
    installAdminFetch({
      id: 'quote-1',
      eventId: 'evt-1',
      updatedAt: '2026-12-01T00:00:00.000Z',
      // No stored lines yet: the panel still renders its four fixed rows.
      lines: [],
    });

    await renderDetailPage();

    // Exactly one server-side flag read, then the quote fetch that only the
    // ON path may issue.
    expect(gateMock.isEventQuotePricingEnabled).toHaveBeenCalledTimes(1);
    expect(adminFetchMock).toHaveBeenCalledWith(
      '/api/eventos/evt-1/quote?organizerId=org-1'
    );

    expect(
      screen.getByRole('heading', { level: 2, name: 'Presupuesto por evento' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'Contrato' })).toBeNull();

    expect(quotePanelSpy).toHaveBeenCalledTimes(1);
    expect(quotePanelSpy).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'evt-1', organizerId: 'org-1' })
    );
    expect(contractPanelSpy).not.toHaveBeenCalled();
  });

  it('flag OFF renders "Contrato" with the contract panel and never fetches a quote', async () => {
    gateMock.isEventQuotePricingEnabled.mockResolvedValue(false);
    installAdminFetch(null);

    await renderDetailPage();

    expect(gateMock.isEventQuotePricingEnabled).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('heading', { level: 2, name: 'Contrato' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 2, name: 'Presupuesto por evento' })
    ).toBeNull();

    expect(contractPanelSpy).toHaveBeenCalledTimes(1);
    expect(contractPanelSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'evt-1',
        organizerId: 'org-1',
        contract: expect.objectContaining({ feeMode: 'FIXED' }),
      })
    );
    expect(quotePanelSpy).not.toHaveBeenCalled();

    // The quote endpoint is never touched while the flag is OFF — the
    // contract path below is the untouched rollback (design D4/D7).
    expect(adminFetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/quote')
    );
  });

  it('renders "Tipos de entrada" between the event form and the pricing section', async () => {
    gateMock.isEventQuotePricingEnabled.mockResolvedValue(false);
    installAdminFetch(null);

    await renderDetailPage();

    // The ticket types are fetched server-side and passed as props.
    expect(adminFetchMock).toHaveBeenCalledWith(
      '/api/eventos/evt-1/ticket-types?organizerId=org-1'
    );

    const headings = screen
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent);
    const dataIdx = headings.indexOf('Datos del evento');
    const typesIdx = headings.indexOf('Tipos de entrada');
    const pricingIdx = headings.indexOf('Contrato');
    expect(dataIdx).toBeGreaterThanOrEqual(0);
    expect(typesIdx).toBeGreaterThan(dataIdx);
    expect(pricingIdx).toBeGreaterThan(typesIdx);
  });
});

describe('event quote panel — design pass (locked state, equipment rows)', () => {
  beforeEach(() => {
    refreshMock.mockReset();
    delete (globalThis as { fetch?: unknown }).fetch;
  });

  it('shows a locked, read-only panel once the event is settled', () => {
    render(<EventQuotePanel eventId="evt-1" organizerId="org-1" quote={null} locked />);

    expect(
      screen.getByText('El presupuesto no puede modificarse porque el evento ya está liquidado.')
    ).toBeInTheDocument();
    for (const input of screen.getAllByRole('textbox')) {
      expect(input).toBeDisabled();
    }
    for (const input of screen.getAllByRole('spinbutton')) {
      expect(input).toBeDisabled();
    }
    expect(screen.getByRole('button', { name: 'Guardar presupuesto' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Agregar equipo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Quitar' })).toBeNull();
  });

  it('lets an extra equipment row be removed before saving', () => {
    render(<EventQuotePanel eventId="evt-1" organizerId="org-1" quote={null} />);

    expect(screen.getAllByRole('group')).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'Agregar equipo' }));
    expect(screen.getAllByRole('group')).toHaveLength(5);
    expect(screen.getAllByRole('button', { name: 'Quitar' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }));
    expect(screen.getAllByRole('group')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: 'Quitar' })).toBeNull();
  });
});
