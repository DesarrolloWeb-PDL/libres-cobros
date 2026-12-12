import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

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
