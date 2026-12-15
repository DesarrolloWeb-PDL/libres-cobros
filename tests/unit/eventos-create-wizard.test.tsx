import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { refreshMock, pushMock, adminFetchMock, cookiesMock } = vi.hoisted(() => ({
  refreshMock: vi.fn(),
  pushMock: vi.fn(),
  adminFetchMock: vi.fn(),
  cookiesMock: vi.fn(),
}));

// The create page must never redirect: any redirect() call fails loudly,
// which is exactly the dead-end this wizard removes.
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/eventos/nuevo',
  useRouter: () => ({ push: pushMock, refresh: refreshMock, back: vi.fn() }),
  redirect: (href: string) => {
    throw new Error(`unexpected redirect(${href}) in the create-wizard test`);
  },
}));

vi.mock('next/headers', () => ({ cookies: cookiesMock }));
vi.mock('@/lib/admin-fetch', () => ({ adminFetch: adminFetchMock }));

import { EventCreateWizard } from '@/components/admin/eventos/EventCreateWizard';
import { OrganizerSelector } from '@/components/admin/eventos/OrganizerSelector';
import NuevoEventoPage from '@/app/admin/eventos/nuevo/page';

const organizers = [
  { id: 'org-1', name: 'Los Organizadores', email: 'org1@example.com' },
  { id: 'org-2', name: 'Sin Email Colectivo', email: null },
];

/** Fills every field `EventForm` requires in create mode. */
function fillEventForm(): void {
  fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Festival de prueba' } });
  fireEvent.change(screen.getByLabelText('Identificador URL'), {
    target: { value: 'festival-de-prueba' },
  });
  fireEvent.change(screen.getByLabelText('Inicio del evento'), {
    target: { value: '2026-03-01T10:00' },
  });
  fireEvent.change(screen.getByLabelText('Fin del evento'), {
    target: { value: '2026-03-01T18:00' },
  });
}

describe('event create wizard — step 1', () => {
  beforeEach(() => {
    refreshMock.mockReset();
    pushMock.mockReset();
    delete (globalThis as { fetch?: unknown }).fetch;
  });

  it('lists the existing organizers and the create option', () => {
    render(<EventCreateWizard organizers={organizers} />);

    expect(screen.getByRole('heading', { level: 2, name: '¿Quién organiza?' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Los Organizadores/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /org1@example\.com/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Sin Email Colectivo/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Crear un organizador nuevo' })).toBeInTheDocument();
    // Nothing was chosen yet: step 2 must not exist.
    expect(screen.queryByRole('heading', { name: 'Datos del evento' })).toBeNull();
  });

  it('reaches step 2 with the selected organizer and saves the event with its organizerId', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ data: { id: 'evt-1' } }),
    });
    global.fetch = fetchMock as unknown as typeof global.fetch;

    render(<EventCreateWizard organizers={organizers} />);

    fireEvent.click(screen.getByRole('radio', { name: /Los Organizadores/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));

    expect(screen.getByRole('heading', { name: 'Datos del evento' })).toBeInTheDocument();
    expect(screen.getByText(/Organizador:/)).toHaveTextContent('Los Organizadores');
    expect(screen.getByRole('button', { name: 'Volver' })).toBeInTheDocument();

    fillEventForm();
    fireEvent.click(screen.getByRole('button', { name: 'Crear evento' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/eventos?organizerId=org-1',
        expect.objectContaining({ method: 'POST' })
      );
    });
  });

  it('creates the organizer first, then reaches step 2 with the returned id', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === '/api/eventos/organizers') {
        return {
          ok: true,
          status: 201,
          json: async () => ({ data: { id: 'org-new', name: 'Grupo Nuevo' } }),
        };
      }
      return { ok: true, status: 201, json: async () => ({ data: { id: 'evt-1' } }) };
    });
    global.fetch = fetchMock as unknown as typeof global.fetch;

    render(<EventCreateWizard organizers={organizers} />);

    fireEvent.click(screen.getByRole('radio', { name: 'Crear un organizador nuevo' }));
    fireEvent.change(screen.getByLabelText('Nombre del grupo u organización'), {
      target: { value: 'Grupo Nuevo' },
    });
    fireEvent.change(screen.getByLabelText('Email de contacto'), {
      target: { value: 'contacto@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Datos del evento' })).toBeInTheDocument();
    });

    const createCall = fetchMock.mock.calls.find(([url]) => url === '/api/eventos/organizers');
    expect(createCall).toBeDefined();
    const [, request] = createCall as [string, { method: string; body: string }];
    expect(request.method).toBe('POST');
    expect(JSON.parse(request.body)).toEqual({
      name: 'Grupo Nuevo',
      email: 'contacto@example.com',
    });

    // The summary shows the organizer the API returned, and the event POST
    // below proves step 2 carries THAT id, not a client-side guess.
    expect(screen.getByText(/Organizador:/)).toHaveTextContent('Grupo Nuevo');

    fillEventForm();
    fireEvent.click(screen.getByRole('button', { name: 'Crear evento' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/eventos?organizerId=org-new',
        expect.objectContaining({ method: 'POST' })
      );
    });
  });

  it('"Volver" goes back to step 1 with the choice still visible', () => {
    render(<EventCreateWizard organizers={organizers} />);

    fireEvent.click(screen.getByRole('radio', { name: /Sin Email Colectivo/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(screen.getByRole('heading', { name: 'Datos del evento' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Volver' }));

    expect(screen.getByRole('heading', { level: 2, name: '¿Quién organiza?' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Sin Email Colectivo/ })).toBeChecked();
    expect(screen.queryByRole('heading', { name: 'Datos del evento' })).toBeNull();
  });

  it('preselects the initial organizer when it matches a real one', () => {
    render(<EventCreateWizard organizers={organizers} initialOrganizerId="org-2" />);

    expect(screen.getByRole('radio', { name: /Sin Email Colectivo/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Los Organizadores/ })).not.toBeChecked();
  });

  it('preselects nothing when the initial organizer id is stale', () => {
    render(<EventCreateWizard organizers={organizers} initialOrganizerId="org-gone" />);

    expect(screen.getByRole('radio', { name: /Los Organizadores/ })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: /Sin Email Colectivo/ })).not.toBeChecked();
  });
});

describe('event create wizard — create page (no organizer cookie)', () => {
  beforeEach(() => {
    adminFetchMock.mockReset();
    cookiesMock.mockReset();
    // No organizer cookie at all: the old page redirected here to the list.
    cookiesMock.mockReturnValue({ get: () => undefined });
    adminFetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: organizers }),
    });
  });

  it('renders the wizard server-side instead of redirecting', async () => {
    // redirect() throws in this file's next/navigation mock, so reaching the
    // assertions below IS the proof that the dead-end is gone.
    render(await NuevoEventoPage());

    expect(adminFetchMock).toHaveBeenCalledWith(
      '/api/eventos/organizers',
      'No se pudieron cargar los organizadores'
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Nuevo evento' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '¿Quién organiza?' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Los Organizadores/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Crear un organizador nuevo' })).toBeInTheDocument();
  });

  it('preselects the cookie organizer when it is still in the list', async () => {
    cookiesMock.mockReturnValue({
      get: (name: string) => (name === 'active_event_organizer_id' ? { value: 'org-1' } : undefined),
    });

    render(await NuevoEventoPage());

    expect(screen.getByRole('radio', { name: /Los Organizadores/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Sin Email Colectivo/ })).not.toBeChecked();
  });
});

describe('organizer selector empty state', () => {
  it('routes forward to the wizard instead of dead-ending', () => {
    render(<OrganizerSelector organizers={[]} selectedId={null} />);

    expect(
      screen.getByText('Todavía no hay organizadores. Creá tu primer evento para dar de alta uno.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/Creá un organizador antes de administrar eventos/)).toBeNull();
  });
});
