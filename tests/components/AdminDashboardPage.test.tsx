import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

const { sessionMock, cookiesMock, adminFetchMock } = vi.hoisted(() => ({
  sessionMock: { user: { role: 'SUPER_ADMIN', institutionId: null as string | null } },
  cookiesMock: vi.fn(),
  adminFetchMock: vi.fn(),
}));

vi.mock('next-auth/react', () => ({ useSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn(() => sessionMock) }));
vi.mock('next/headers', () => ({ cookies: cookiesMock }));
vi.mock('@/lib/admin-fetch', () => ({ adminFetch: adminFetchMock }));
vi.mock('@/lib/site-config', () => ({ getPlatformSiteConfigValue: vi.fn(async () => 'false') }));
vi.mock('@/lib/saas-subscription-alert', () => ({
  getInstitutionSubscriptionAlert: vi.fn(),
}));

// Children with heavy data requirements are stubbed: this test only pins the
// onboarding mount gate, not the dashboard panels.
vi.mock('@/components/admin/StatsCards', () => ({ StatsCards: () => <div data-testid="stats" /> }));
vi.mock('@/components/admin/KpiStrip', () => ({
  KpiStrip: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/admin/DashboardPanels', () => ({
  DashboardPanels: () => <div data-testid="panels" />,
}));
vi.mock('@/components/admin/RecentActivity', () => ({
  RecentActivity: () => <div data-testid="activity" />,
}));
vi.mock('@/components/admin/SubscriptionAlertBanner', () => ({
  SubscriptionAlertBanner: () => <div data-testid="alert" />,
}));
vi.mock('@/components/admin/OnboardingChecklist', () => ({
  OnboardingChecklist: () => <div data-testid="onboarding" />,
}));

import AdminDashboardPage from '@/app/admin/page';

async function renderDashboard() {
  render(await AdminDashboardPage());
}

describe('dashboard onboarding mount gate', () => {
  beforeEach(() => {
    sessionMock.user = { role: 'SUPER_ADMIN', institutionId: null };
    cookiesMock.mockReset();
    adminFetchMock.mockReset();
    adminFetchMock.mockResolvedValue({ json: async () => ({ recentPayments: [] }) });
  });

  // A SUPER_ADMIN with no `active_institution_id` cookie makes
  // GET /api/admin/onboarding answer 400 INSTITUTION_REQUIRED — the widget
  // must not mount in that state (mounting is what triggers the request).
  it('does not mount the onboarding checklist without an active institution', async () => {
    cookiesMock.mockReturnValue({ get: () => undefined });

    await renderDashboard();

    expect(screen.queryByTestId('onboarding')).toBeNull();
  });

  it('mounts the onboarding checklist when an institution is active', async () => {
    cookiesMock.mockReturnValue({ get: () => ({ value: 'inst-1' }) });

    await renderDashboard();

    expect(screen.getByTestId('onboarding')).toBeInTheDocument();
  });

  it('mounts the checklist for an ADMIN with an institution in the session', async () => {
    sessionMock.user = { role: 'ADMIN', institutionId: 'inst-2' };
    cookiesMock.mockReturnValue({ get: () => undefined });

    await renderDashboard();

    expect(screen.getByTestId('onboarding')).toBeInTheDocument();
  });

  // An ADMIN with no institution gets 403 from the endpoint: same gate.
  it('does not mount the checklist for an ADMIN without an institution', async () => {
    sessionMock.user = { role: 'ADMIN', institutionId: null };
    cookiesMock.mockReturnValue({ get: () => undefined });

    await renderDashboard();

    expect(screen.queryByTestId('onboarding')).toBeNull();
  });
});
