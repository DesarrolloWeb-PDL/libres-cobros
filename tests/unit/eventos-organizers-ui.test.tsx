import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const { mockPrisma, mockGetServerSession, mockCookies, refreshMock, pushMock, adminFetchMock } =
  vi.hoisted(() => ({
    mockPrisma: {
      siteConfig: { findFirst: vi.fn() },
      eventOrganizer: { findUnique: vi.fn(), update: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    },
    mockGetServerSession: vi.fn(),
    mockCookies: vi.fn(),
    refreshMock: vi.fn(),
    pushMock: vi.fn(),
    adminFetchMock: vi.fn(),
  }));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next-auth', () => ({ getServerSession: mockGetServerSession }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));
vi.mock('@/lib/admin-fetch', () => ({ adminFetch: adminFetchMock }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/eventos/organizadores',
  useRouter: () => ({ push: pushMock, refresh: refreshMock, back: vi.fn() }),
  notFound: () => {
    throw new Error('unexpected notFound() in this test');
  },
  redirect: (href: string) => {
    throw new Error(`unexpected redirect(${href}) in this test`);
  },
}));

import { GET as listOrganizers, POST as createOrganizer, PATCH as updateOrganizer } from '@/app/api/eventos/organizers/route';
import { EventOrganizerList } from '@/components/admin/eventos/EventOrganizerList';
import { EventOrganizerDetail } from '@/components/admin/eventos/EventOrganizerDetail';
import OrganizadoresPage from '@/app/admin/eventos/organizadores/page';
import OrganizadorDetailPage from '@/app/admin/eventos/organizadores/[id]/page';
import { ORGANIZER_COOKIE } from '@/components/admin/eventos/constants';
import type { OrganizerListRow } from '@/components/admin/eventos/types';
import type { GatewayGateStatus } from '@/types/eventos';

/** House request stub (same shape as `eventos-management.test.ts`). */
function request(opts: { query?: Record<string, string>; body?: unknown } = {}): NextRequest {
  const url = new URL('http://localhost/api/eventos/organizers');
  for (const [k, v] of Object.entries({ organizerId: 'org-1', ...(opts.query ?? {}) })) {
    url.searchParams.set(k, v);
  }
  return {
    cookies: { get: () => undefined },
    nextUrl: url,
    json: async () => opts.body ?? {},
  } as unknown as NextRequest;
}

function session(institutionId: string | null): void {
  mockGetServerSession.mockResolvedValue({ user: { id: 'admin-1', institutionId } });
}

const ROWS: OrganizerListRow[] = [
  { id: 'org-1', name: 'Peña Vecinal', email: 'pena@example.com', cobroConfigured: true },
  { id: 'org-2', name: 'Cooperativa de Barrio', email: null, cobroConfigured: false },
];

const GATES: GatewayGateStatus[] = [
  { gateway: 'MERCADOPAGO', configured: true, hasWebhookSecret: false },
  { gateway: 'STRIPE', configured: false, hasWebhookSecret: false },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockCookies.mockResolvedValue({ get: () => undefined });
  mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });
  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
  document.cookie = `${ORGANIZER_COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
});

afterEach(() => {
  delete (globalThis as { fetch?: unknown }).fetch;
});

describe('PATCH /api/eventos/organizers (guard, validation, field scope)', () => {
  it('answers 403 FORBIDDEN for a foreign organizer selection and writes nothing', async () => {
    session('club-1');
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: 'club-2' });

    const response = await updateOrganizer(
      request({ query: { organizerId: 'org-1' }, body: { name: 'Nuevo nombre' } })
    );
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.code).toBe('FORBIDDEN');
    expect(mockPrisma.eventOrganizer.update).not.toHaveBeenCalled();
  });

  it('answers a plain 404 while the gate is off, before touching anything', async () => {
    session(null);
    mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'false' });

    const response = await updateOrganizer(request({ body: { name: 'X' } }));
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body.code).toBe('NOT_FOUND');
    expect(mockPrisma.eventOrganizer.update).not.toHaveBeenCalled();
  });

  it('rejects an invalid payload with 400 and writes nothing', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });

    const response = await updateOrganizer(request({ body: { name: '' } }));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(mockPrisma.eventOrganizer.update).not.toHaveBeenCalled();
  });

  it('answers 400 when nothing editable is present (unknown keys are dropped)', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });

    const response = await updateOrganizer(
      request({ body: { clubId: 'club-9', status: 'ACTIVE', phone: '123' } })
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.details).toBe('Nada para actualizar');
    expect(mockPrisma.eventOrganizer.update).not.toHaveBeenCalled();
  });

  it('updates only name/email — nothing else reaches the write', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    mockPrisma.eventOrganizer.update.mockResolvedValue({
      id: 'org-1',
      name: 'Renombrado',
      email: 'nuevo@example.com',
      clubId: null,
      status: 'ACTIVE',
    });

    const response = await updateOrganizer(
      request({
        body: {
          name: 'Renombrado',
          email: 'nuevo@example.com',
          clubId: 'club-9',
          status: 'ACTIVE',
          phone: '123',
          cuit: '30-00000000-0',
        },
      })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({
      id: 'org-1',
      name: 'Renombrado',
      email: 'nuevo@example.com',
      clubId: null,
      status: 'ACTIVE',
    });

    const call = mockPrisma.eventOrganizer.update.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
      select: Record<string, unknown>;
    };
    // Keyed to the GUARDED organizer, never to a caller-provided id.
    expect(call.where).toEqual({ id: 'org-1' });
    // Only the two editable columns: no club/status/phone/cuit can slip in.
    expect(Object.keys(call.data).sort()).toEqual(['email', 'name']);
    // The response shape is the non-secret select, never raw credentials.
    expect(Object.keys(call.select).sort()).toEqual([
      'clubId',
      'email',
      'id',
      'name',
      'status',
    ]);
  });

  it('stores an empty email as null to clear the contact', async () => {
    session(null);
    mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: 'org-1', clubId: null });
    mockPrisma.eventOrganizer.update.mockResolvedValue({ id: 'org-1', email: null });

    const response = await updateOrganizer(request({ body: { email: '' } }));

    expect(response.status).toBe(200);
    const call = mockPrisma.eventOrganizer.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(call.data).toEqual({ email: null });
  });
});

describe('GET/POST /api/eventos/organizers — three-branch scoping', () => {
  function sessionAs(role: string | null, institutionId: string | null, id = 'admin-1'): void {
    mockGetServerSession.mockResolvedValue({ user: { id, institutionId, role } });
  }

  it('SUPER_ADMIN lists every organizer', async () => {
    sessionAs('SUPER_ADMIN', null, 'root-1');
    mockPrisma.eventOrganizer.findMany.mockResolvedValue([]);

    await listOrganizers();

    expect(mockPrisma.eventOrganizer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: {} })
    );
  });

  it('institution ADMIN lists only the organizers of its club', async () => {
    sessionAs('ADMIN', 'club-1');
    mockPrisma.eventOrganizer.findMany.mockResolvedValue([]);

    await listOrganizers();

    expect(mockPrisma.eventOrganizer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { clubId: 'club-1' } })
    );
  });

  it('organizer account lists only the organizers it owns', async () => {
    sessionAs('ADMIN', null);
    mockPrisma.eventOrganizer.findMany.mockResolvedValue([]);

    await listOrganizers();

    expect(mockPrisma.eventOrganizer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ownerUserId: 'admin-1' } })
    );
  });

  it('organizer account creates an organizer it owns, with no club link', async () => {
    sessionAs('ADMIN', null);
    mockPrisma.eventOrganizer.create.mockResolvedValue({
      id: 'org-3',
      name: 'Pena Vecinal',
      email: 'pena@ejemplo.com',
      clubId: null,
      status: 'ACTIVE',
    });

    const response = await createOrganizer(
      request({ body: { name: 'Pena Vecinal', email: 'pena@ejemplo.com' } })
    );

    expect(response.status).toBe(200);
    const call = mockPrisma.eventOrganizer.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(call.data).toEqual(
      expect.objectContaining({ name: 'Pena Vecinal', clubId: null, ownerUserId: 'admin-1' })
    );
  });

  it('organizer account cannot attach a clubId to a new organizer (400)', async () => {
    sessionAs('ADMIN', null);

    // A VALID cuid, so the 400 comes from the ownership rule, not the schema.
    const response = await createOrganizer(
      request({ body: { name: 'X', clubId: 'clubclub99' } })
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(mockPrisma.eventOrganizer.create).not.toHaveBeenCalled();
  });

  it('institution create stays auto-scoped to its club with no owner link', async () => {
    sessionAs('ADMIN', 'club-1');
    mockPrisma.eventOrganizer.create.mockResolvedValue({
      id: 'org-4',
      name: 'X',
      clubId: 'club-1',
      status: 'ACTIVE',
    });

    const response = await createOrganizer(request({ body: { name: 'X' } }));

    expect(response.status).toBe(200);
    const call = mockPrisma.eventOrganizer.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(call.data.clubId).toBe('club-1');
    expect(call.data).not.toHaveProperty('ownerUserId');
  });

  it('platform create keeps the body clubId optional with no owner link', async () => {
    sessionAs('SUPER_ADMIN', null, 'root-1');
    mockPrisma.eventOrganizer.create.mockResolvedValue({
      id: 'org-5',
      name: 'X',
      clubId: 'clubclub99',
      status: 'ACTIVE',
    });

    const response = await createOrganizer(request({ body: { name: 'X', clubId: 'clubclub99' } }));

    expect(response.status).toBe(200);
    const call = mockPrisma.eventOrganizer.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(call.data.clubId).toBe('clubclub99');
    expect(call.data).not.toHaveProperty('ownerUserId');
  });
});

describe('organizers list page (server data flow)', () => {
  it('lists organizers and resolves the cobro chip per organizer server-side', async () => {
    adminFetchMock.mockImplementation(async (url: string) => {
      if (url.includes('gateway-credentials?organizerId=org-2')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ gateway: 'STRIPE', configured: false, hasWebhookSecret: false }] }),
        };
      }
      if (url.includes('gateway-credentials')) {
        return { ok: true, status: 200, json: async () => ({ data: GATES }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { id: 'org-1', name: 'Peña Vecinal', email: 'pena@example.com' },
            { id: 'org-2', name: 'Cooperativa de Barrio', email: null },
          ],
        }),
      };
    });

    render(await OrganizadoresPage());

    expect(adminFetchMock).toHaveBeenCalledWith(
      '/api/eventos/organizers',
      'No se pudieron cargar los organizadores'
    );
    expect(adminFetchMock).toHaveBeenCalledWith(
      '/api/eventos/gateway-credentials?organizerId=org-1'
    );
    expect(adminFetchMock).toHaveBeenCalledWith(
      '/api/eventos/gateway-credentials?organizerId=org-2'
    );

    expect(screen.getByText('Peña Vecinal')).toBeInTheDocument();
    expect(screen.getByText('Cooperativa de Barrio')).toBeInTheDocument();
    expect(screen.getByText('pena@example.com')).toBeInTheDocument();
    expect(screen.getByText('Configurado')).toBeInTheDocument();
    expect(screen.getByText('Pendiente')).toBeInTheDocument();

    const manageLinks = screen.getAllByRole('link', { name: 'Gestionar' });
    expect(manageLinks).toHaveLength(2);
    expect(manageLinks[0]).toHaveAttribute('href', '/admin/eventos/organizadores/org-1');
    expect(manageLinks[1]).toHaveAttribute('href', '/admin/eventos/organizadores/org-2');
  });
});

describe('organizer create dialog', () => {
  it('posts exactly { name, email } and refreshes the list', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { id: 'org-3' } }),
    });
    global.fetch = fetchMock as unknown as typeof global.fetch;

    render(<EventOrganizerList organizers={ROWS} />);

    fireEvent.click(screen.getByRole('button', { name: 'Crear organizador' }));
    fireEvent.change(screen.getByLabelText('Nombre'), {
      target: { value: 'Peña Vecinal' },
    });
    fireEvent.change(screen.getByLabelText('Email de contacto'), {
      target: { value: 'pena@example.com' },
    });

    const dialog = screen.getByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Crear organizador' })
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, { method: string; body: string }];
    expect(url).toBe('/api/eventos/organizers');
    expect(init.method).toBe('POST');

    const body = JSON.parse(init.body) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['email', 'name']);
    expect(body).toEqual({ name: 'Peña Vecinal', email: 'pena@example.com' });
    // The payload never carries club/institution data.
    expect(body).not.toHaveProperty('clubId');

    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
  });

  it('routes forward from the empty state with voseo copy', () => {
    render(<EventOrganizerList organizers={[]} />);

    expect(screen.getByText('Todavía no hay organizadores')).toBeInTheDocument();
    expect(
      screen.getByText('Creá el primer organizador para empezar a cargar sus eventos.')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Crear organizador' }));
    expect(screen.getByLabelText('Nombre')).toBeInTheDocument();
    expect(screen.getByLabelText('Email de contacto')).toBeInTheDocument();
  });
});

describe('organizer detail (edit form + credentials panel + events shortcut)', () => {
  it('renders the edit form with the stored values and the reused panel', () => {
    render(
      <EventOrganizerDetail
        organizer={{ id: 'org-1', name: 'Peña Vecinal', email: 'pena@example.com' }}
        gates={GATES}
      />
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Peña Vecinal' })).toBeInTheDocument();
    expect((screen.getByLabelText('Nombre') as HTMLInputElement).value).toBe('Peña Vecinal');
    expect((screen.getByLabelText('Email de contacto') as HTMLInputElement).value).toBe(
      'pena@example.com'
    );
    expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeInTheDocument();
    // The credentials panel is reused UNCHANGED (both gateway sections).
    expect(screen.getByRole('region', { name: 'Mercado Pago' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Stripe' })).toBeInTheDocument();
  });

  it('PATCHes name/email through ?organizerId= and refreshes', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { id: 'org-1' } }),
    });
    global.fetch = fetchMock as unknown as typeof global.fetch;

    render(
      <EventOrganizerDetail
        organizer={{ id: 'org-1', name: 'Peña Vecinal', email: 'pena@example.com' }}
        gates={GATES}
      />
    );

    fireEvent.change(screen.getByLabelText('Nombre'), {
      target: { value: 'Peña Vecinal 2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, { method: string; body: string }];
    expect(url).toBe('/api/eventos/organizers?organizerId=org-1');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({
      name: 'Peña Vecinal 2',
      email: 'pena@example.com',
    });

    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
  });

  it('"Ver eventos del organizador" sets the organizer cookie and navigates', () => {
    render(
      <EventOrganizerDetail
        organizer={{ id: 'org-1', name: 'Peña Vecinal', email: null }}
        gates={GATES}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Ver eventos del organizador' }));

    expect(document.cookie).toContain(`${ORGANIZER_COOKIE}=org-1`);
    expect(pushMock).toHaveBeenCalledWith('/admin/eventos');
  });
});

describe('organizer detail page (server data flow)', () => {
  it('fetches the gates server-side and renders the detail', async () => {
    adminFetchMock.mockImplementation(async (url: string) => {
      if (url.includes('gateway-credentials')) {
        return { ok: true, status: 200, json: async () => ({ data: GATES }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: 'org-1', name: 'Peña Vecinal', email: 'pena@example.com' }],
        }),
      };
    });

    render(await OrganizadorDetailPage({ params: Promise.resolve({ id: 'org-1' }) }));

    expect(adminFetchMock).toHaveBeenCalledWith(
      '/api/eventos/gateway-credentials?organizerId=org-1'
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Peña Vecinal' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Mercado Pago' })).toBeInTheDocument();
  });

  it('answers notFound() for an unknown organizer id', async () => {
    adminFetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [] }),
    });

    await expect(
      OrganizadorDetailPage({ params: Promise.resolve({ id: 'ghost' }) })
    ).rejects.toThrow('notFound()');
  });
});
