import { cookies } from 'next/headers';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { authOptions } from '@/lib/auth';
import { adminFetch } from '@/lib/admin-fetch';
import { LandingEditor } from '@/components/admin/LandingEditor';

export const dynamic = 'force-dynamic';

async function resolveClub(): Promise<{ slug: string; landingEnabled: boolean; id: string } | null> {
  const session = await getServerSession(authOptions);
  if (!session?.user?.role) return null;

  if (session.user.role !== 'SUPER_ADMIN') {
    try {
      const response = await adminFetch('/api/admin/clubs/current');
      if (response.ok) {
        const json = await response.json();
        const club = json.data ?? json;
        return { slug: club.slug, landingEnabled: club.landingEnabled === true, id: club.id };
      }
    } catch {
      // fall through
    }
    return null;
  }

  // Super admin: the landing is managed for the institution selected in the sidebar.
  const cookieStore = await cookies();
  const activeId = cookieStore.get('active_institution_id')?.value;
  if (!activeId) return null;
  try {
    const response = await adminFetch(`/api/admin/institutions/${activeId}`);
    if (response.ok) {
      const json = await response.json();
      const club = json.data ?? json;
      return { slug: club.slug, landingEnabled: club.landingEnabled === true, id: club.id };
    }
  } catch {
    // fall through
  }
  return null;
}

export default async function LandingPage() {
  const session = await getServerSession(authOptions);

  if (!session?.user?.role || (session.user.role !== 'ADMIN' && session.user.role !== 'SUPER_ADMIN')) {
    redirect('/login');
  }

  const club = await resolveClub();

  // Feature gate: institution admins only reach this page when the super
  // admin enabled the landing for their club.
  if (session.user.role === 'ADMIN' && !club?.landingEnabled) {
    redirect('/admin');
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight">Landing</h1>
        <p className="text-muted-foreground">
          Contenido de la landing pública de tu institución: portada publicitaria,
          eventos, autoridades, contactos, historia y apariencia.
        </p>
      </div>
      <LandingEditor
        slug={club?.slug ?? null}
        institutionId={club?.id ?? null}
        isSuperAdmin={session.user.role === 'SUPER_ADMIN'}
      />
    </div>
  );
}
