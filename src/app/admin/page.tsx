import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { authOptions } from '@/lib/auth';
import { adminFetch } from '@/lib/admin-fetch';
import { getPlatformSiteConfigValue } from '@/lib/site-config';
import { getInstitutionSubscriptionAlert } from '@/lib/saas-subscription-alert';
import type { SubscriptionAlertState } from '@/lib/saas-subscription-alert';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import { StatsCards } from '@/components/admin/StatsCards';
import { KpiStrip } from '@/components/admin/KpiStrip';
import { DashboardPanels } from '@/components/admin/DashboardPanels';
import { RecentActivity } from '@/components/admin/RecentActivity';
import { OnboardingChecklist } from '@/components/admin/OnboardingChecklist';
import { SubscriptionAlertBanner } from '@/components/admin/SubscriptionAlertBanner';
import { LayoutDashboard, Users, CreditCard, FileText, ArrowRight } from 'lucide-react';
import Link from 'next/link';
import type { DashboardData } from '@/types/dashboard';

async function getDashboardData(): Promise<DashboardData> {
  const response = await adminFetch(
    '/api/admin/dashboard',
    'Failed to load dashboard metrics'
  );

  return response.json();
}

export default async function AdminDashboardPage() {
  const session = await getServerSession(authOptions);

  if (!session?.user?.role || (session.user.role !== 'ADMIN' && session.user.role !== 'SUPER_ADMIN')) {
    redirect('/login');
  }

  // Organizer account: an ADMIN session with no institution of its own. Every
  // panel on the club dashboard needs an institution (they would 403), so its
  // home is the events area, never here. Keyed on the account identity
  // (`session.user.id` — the owner scope the events area uses): a session
  // without an identity is not a signed-in organizer account.
  if (session.user.role === 'ADMIN' && !session.user.institutionId && session.user.id) {
    redirect('/admin/eventos');
  }

  const data = await getDashboardData();

  // The onboarding checklist requires an institution context: without one,
  // GET /api/admin/onboarding answers 400 (INSTITUTION_REQUIRED) for a
  // SUPER_ADMIN with no `active_institution_id` selection — and 403 for an
  // ADMIN with no institution assigned.
  const cookieStore = await cookies();
  const activeInstitutionId = cookieStore.get('active_institution_id')?.value ?? null;
  const showOnboarding = Boolean(session.user.institutionId || activeInstitutionId);

  let subscriptionAlert: SubscriptionAlertState = { status: 'ok', invoice: null };
  if (session.user.role === 'ADMIN' && session.user.institutionId) {
    const saasBillingEnabled =
      (await getPlatformSiteConfigValue('saas_billing_enabled', 'false')) === 'true';
    if (saasBillingEnabled) {
      subscriptionAlert = await getInstitutionSubscriptionAlert(
        session.user.institutionId
      );
    }
  }

  const quickActions = [
    { href: '/admin/socios', label: 'Socios', description: 'Gestionar socios de la institución', icon: Users, color: 'bg-blue-500/10 text-blue-600', roles: ['ADMIN'] as const },
    { href: '/admin/pagos', label: 'Pagos', description: 'Historial de pagos recibidos', icon: CreditCard, color: 'bg-emerald-500/10 text-emerald-600', roles: ['ADMIN'] as const },
    { href: '/admin/reportes', label: 'Reportes', description: 'Estadísticas y exportaciones', icon: FileText, color: 'bg-primary/10 text-primary', roles: ['ADMIN'] as const },
    { href: '/admin/instituciones', label: 'Instituciones', description: 'Administrar instituciones', icon: Users, color: 'bg-blue-500/10 text-blue-600', roles: ['SUPER_ADMIN'] as const },
    { href: '/admin/usuarios', label: 'Usuarios', description: 'Gestión de usuarios del sistema', icon: Users, color: 'bg-emerald-500/10 text-emerald-600', roles: ['SUPER_ADMIN'] as const },
  ];

  const filteredQuickActions = quickActions.filter(action =>
    action.roles.some(r => r === session.user.role)
  );

  return (
    <div className="space-y-8">
      {subscriptionAlert.status !== 'ok' && (
        <SubscriptionAlertBanner alert={subscriptionAlert} />
      )}

      {/* Header */}
      <AdminPageHeader
        icon={LayoutDashboard}
        title="Panel de Control"
        description="Resumen de la institución y métricas del mes en curso."
      />

      {/* Metrics: KPI strip + stats cards grouped as one section */}
      <KpiStrip>
        <StatsCards data={data} />
      </KpiStrip>

      {/* Onboarding checklist for new institutions (needs an active institution) */}
      {showOnboarding && <OnboardingChecklist />}

      {/* Middle panels */}
      <DashboardPanels data={data} />

      {/* Bottom row: recent activity */}
      <RecentActivity payments={data.recentPayments} />

      {/* Quick Actions */}
      <div className="space-y-5">
        <div className="flex items-center gap-2">
          <div className="h-px flex-1 bg-border" />
          <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Accesos Rápidos</h2>
          <div className="h-px flex-1 bg-border" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredQuickActions.map((action) => {
            const Icon = action.icon;
            return (
              <Link
                key={action.href}
                href={action.href}
                className="group flex items-center gap-4 rounded-2xl border bg-card p-5 shadow-sm hover:shadow-lg hover:scale-[1.02] hover:border-primary/20 transition-all duration-300 ease-out"
              >
                <div className={`flex size-11 shrink-0 items-center justify-center rounded-xl ${action.color} shadow-sm group-hover:scale-110 transition-transform duration-300`}>
                  <Icon className="size-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="font-semibold text-sm group-hover:text-primary transition-colors truncate">
                    {action.label}
                  </h3>
                  <p className="text-xs text-muted-foreground truncate">{action.description}</p>
                </div>
                <ArrowRight className="size-4 text-muted-foreground/50 group-hover:text-primary group-hover:translate-x-1 transition-all duration-300 shrink-0" />
              </Link>
            );
          })}
        </div>
      </div>
    </div>
  );
}
