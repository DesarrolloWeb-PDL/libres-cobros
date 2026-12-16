import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { sessionRef, serverSessionRef, pushMock, refreshMock, signInMock, adminFetchMock } =
  vi.hoisted(() => ({
    sessionRef: {
      current: {
        user: { id: 'admin-1', role: 'ADMIN', institutionId: null as string | null },
      },
    },
    serverSessionRef: { current: null as unknown },
    pushMock: vi.fn(),
    refreshMock: vi.fn(),
    signInMock: vi.fn(),
    adminFetchMock: vi.fn(),
  }));

vi.mock('next-auth/react', () => ({
  useSession: () => ({ data: sessionRef.current }),
  signIn: (...args: unknown[]) => signInMock(...args),
  signOut: vi.fn(),
}));

vi.mock('next-auth', () => ({ getServerSession: vi.fn(() => serverSessionRef.current) }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('next/headers', () => ({ cookies: vi.fn(async () => ({ get: () => undefined })) }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin',
  useRouter: () => ({ push: pushMock, refresh: refreshMock, back: vi.fn() }),
  redirect: (href: string) => {
    throw new Error(`NEXT_REDIRECT:${href}`);
  },
  notFound: () => {
    throw new Error('unexpected notFound() in this test');
  },
}));

vi.mock('@/lib/admin-fetch', () => ({ adminFetch: adminFetchMock }));
vi.mock('@/lib/site-config', () => ({ getPlatformSiteConfigValue: vi.fn() }));
vi.mock('@/lib/saas-subscription-alert', () => ({
  getInstitutionSubscriptionAlert: vi.fn(),
}));

// Heavy dashboard children are stubbed (same as the house dashboard test):
// these cases pin the redirect gate, not the panels' data requirements.
vi.mock('@/components/admin/StatsCards', () => ({ StatsCards: () => <div data-testid="stats" /> }));
vi.mock('@/components/admin/KpiStrip', () => ({
  KpiStrip: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/admin/DashboardPanels', () => ({
  DashboardPanels: () => <div data-testid="panels" />,
}));
vi.mock('@/components/admin/RecentActivity', () => ({
  RecentActivity: () => <div data-testid="activity" />,
}));
vi.mock('@/components/admin/OnboardingChecklist', () => ({
  OnboardingChecklist: () => <div data-testid="onboarding" />,
}));

import AdminLoginPage from '@/app/(auth)/login/page';
import { RegistroForms } from '@/app/registro/RegistroForms';
import { AdminSidebarClient } from '@/components/admin/AdminSidebarClient';
import AdminDashboardPage from '@/app/admin/page';

beforeEach(() => {
  vi.clearAllMocks();
  sessionRef.current = { user: { id: 'admin-1', role: 'ADMIN', institutionId: null } };
  serverSessionRef.current = null;
  delete (globalThis as { fetch?: unknown }).fetch;
});

afterEach(() => {
  delete (globalThis as { fetch?: unknown }).fetch;
});

describe('login — both entry doors, equal weight', () => {
  it('offers club registration and organizer registration side by side', () => {
    render(<AdminLoginPage />);

    const club = screen.getByRole('link', { name: /registrar mi club/i });
    expect(club).toHaveAttribute('href', '/registro');

    const organizer = screen.getByRole('link', { name: /organizás eventos/i });
    expect(organizer).toHaveAttribute('href', '/registro');
    expect(organizer).toHaveTextContent('Creá tu cuenta de organizador');

    // The rest of the exit paths stay untouched.
    expect(screen.getByRole('link', { name: /portal de socios/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /soporte/i })).toBeInTheDocument();
  });
});

describe('/registro — dual mode (club unchanged, organizer with zero club fields)', () => {
  it('starts in club mode with the untouched club form', () => {
    render(<RegistroForms />);

    expect(screen.getByLabelText(/nombre del club/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/identificador url/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^contraseña$/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /registrar club/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Organizador de eventos' })).toBeInTheDocument();
  });

  it('switches to the organizer form: its title and exactly three fields', () => {
    render(<RegistroForms />);

    fireEvent.click(screen.getByRole('button', { name: 'Organizador de eventos' }));

    expect(screen.getByText('Crear cuenta de organizador')).toBeInTheDocument();
    expect(screen.getByLabelText(/nombre del grupo u organización/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^contraseña$/i)).toBeInTheDocument();

    // ZERO club fields in organizer mode.
    expect(screen.queryByLabelText(/nombre del club/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/identificador url/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/siglas/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/color principal/i)).not.toBeInTheDocument();
  });

  it('posts kind:organizer with the three fields and shows the success state', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true }),
    });
    global.fetch = fetchMock as unknown as typeof global.fetch;

    render(<RegistroForms />);
    fireEvent.click(screen.getByRole('button', { name: 'Organizador de eventos' }));

    fireEvent.change(screen.getByLabelText(/nombre del grupo u organización/i), {
      target: { value: 'Pena Vecinal' },
    });
    fireEvent.change(screen.getByLabelText(/^email$/i), {
      target: { value: 'pena@ejemplo.com' },
    });
    fireEvent.change(screen.getByLabelText(/^contraseña$/i), {
      target: { value: 'fake-pass-12345' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Crear cuenta' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, { method: string; body: string }];
    expect(url).toBe('/api/register');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      kind: 'organizer',
      name: 'Pena Vecinal',
      email: 'pena@ejemplo.com',
      password: 'fake-pass-12345',
    });

    await waitFor(() => expect(screen.getByText('Cuenta creada')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Iniciar sesión' })).toHaveAttribute('href', '/login');
  });

  it('surfaces the server error and never echoes the password back', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: 'Ya existe una cuenta con ese email' }),
    });
    global.fetch = fetchMock as unknown as typeof global.fetch;

    render(<RegistroForms />);
    fireEvent.click(screen.getByRole('button', { name: 'Organizador de eventos' }));

    fireEvent.change(screen.getByLabelText(/nombre del grupo u organización/i), {
      target: { value: 'Pena Vecinal' },
    });
    fireEvent.change(screen.getByLabelText(/^email$/i), {
      target: { value: 'pena@ejemplo.com' },
    });
    fireEvent.change(screen.getByLabelText(/^contraseña$/i), {
      target: { value: 'fake-pass-12345' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Crear cuenta' }));

    await waitFor(() =>
      expect(screen.getByText('Ya existe una cuenta con ese email')).toBeInTheDocument()
    );
    expect(screen.queryByText(/fake-pass-12345/)).not.toBeInTheDocument();
  });
});

describe('admin sidebar — organizer account sees only the events world', () => {
  it('shows the events group plus the manual, and nothing else', () => {
    sessionRef.current = { user: { id: 'admin-1', role: 'ADMIN', institutionId: null } };
    render(<AdminSidebarClient eventsEnabled />);

    expect(screen.getByRole('link', { name: /^eventos$/i })).toHaveAttribute(
      'href',
      '/admin/eventos'
    );
    expect(screen.getByRole('link', { name: /organizadores/i })).toHaveAttribute(
      'href',
      '/admin/eventos/organizadores'
    );
    expect(screen.getByRole('link', { name: /manual/i })).toBeInTheDocument();
    expect(screen.getByText('Eventos puntuales')).toBeInTheDocument();

    // No club items, no platform items, no institution settings.
    expect(screen.queryByRole('link', { name: /^panel$/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /socios/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /cuotas/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /configuración/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /instituciones/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /suscripción/i })).toBeNull();
    expect(screen.queryByText('Gestión del club')).toBeNull();
    expect(screen.queryByText('Ajustes')).toBeNull();
    expect(screen.queryByText('Plataforma')).toBeNull();
  });

  it('keeps the full navigation for an institution admin', () => {
    sessionRef.current = { user: { id: 'admin-1', role: 'ADMIN', institutionId: 'club-1' } };
    render(<AdminSidebarClient eventsEnabled />);

    expect(screen.getByRole('link', { name: /^panel$/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /socios/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /configuración/i })).toBeInTheDocument();
    expect(screen.getByText('Gestión del club')).toBeInTheDocument();
    expect(screen.getByText('Ajustes')).toBeInTheDocument();
  });
});

describe('/admin — organizer account home', () => {
  it('redirects an ADMIN without institution to /admin/eventos before any dashboard fetch', async () => {
    serverSessionRef.current = {
      user: {
        id: 'admin-1',
        role: 'ADMIN',
        institutionId: null,
        mustChangePassword: false,
        name: null,
        email: null,
      },
    };

    await expect(AdminDashboardPage()).rejects.toThrow('/admin/eventos');
    expect(adminFetchMock).not.toHaveBeenCalled();
  });

  it('does not redirect when the ADMIN has an institution (dashboard renders)', async () => {
    serverSessionRef.current = {
      user: {
        id: 'admin-1',
        role: 'ADMIN',
        institutionId: 'club-1',
        mustChangePassword: false,
        name: null,
        email: null,
      },
    };
    adminFetchMock.mockResolvedValue({ json: async () => ({ recentPayments: [] }) });

    render(await AdminDashboardPage());

    expect(adminFetchMock).toHaveBeenCalled();
    expect(screen.getByText('Panel de Control')).toBeInTheDocument();
  });
});
