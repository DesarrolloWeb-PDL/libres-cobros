import { cookies } from 'next/headers';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { authOptions } from '@/lib/auth';
import { adminFetch } from '@/lib/admin-fetch';
import { AdminThemeCard } from '@/components/admin/AdminThemeCard';
import { ClubCustomization } from '@/components/admin/ClubCustomization';
import type { ClubListItem } from '@/types/club';

export const dynamic = 'force-dynamic';

async function getCurrentClub(): Promise<ClubListItem | undefined> {
  try {
    const clubResponse = await adminFetch('/api/admin/clubs/current');
    if (clubResponse.ok) {
      const clubData = await clubResponse.json();
      return clubData.data ?? clubData;
    }
  } catch {
    // Club fetch failed
  }
  return undefined;
}

async function getSelectedClub(id: string): Promise<ClubListItem | undefined> {
  try {
    const response = await adminFetch(`/api/admin/institutions/${id}`);
    if (response.ok) {
      const json = await response.json();
      return json.data ?? json;
    }
  } catch {
    // Selected institution fetch failed
  }
  return undefined;
}

export default async function AppearancePage() {
  const session = await getServerSession(authOptions);

  if (!session?.user?.role || (session.user.role !== 'ADMIN' && session.user.role !== 'SUPER_ADMIN')) {
    redirect('/login');
  }

  const isSuperAdmin = session.user.role === 'SUPER_ADMIN';

  let club: ClubListItem | undefined;
  if (!isSuperAdmin) {
    club = await getCurrentClub();
  }

  // Super admin: the appearance card follows the institution selected in the
  // sidebar selector, so each institution's logo/colors are editable from here.
  let selectedClub: ClubListItem | undefined;
  if (isSuperAdmin) {
    const cookieStore = await cookies();
    const activeId = cookieStore.get('active_institution_id')?.value;
    if (activeId) {
      selectedClub = await getSelectedClub(activeId);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight">Apariencia</h1>
        <p className="text-sm sm:text-base text-muted-foreground">
          {isSuperAdmin
            ? selectedClub
              ? `Logo y colores de ${selectedClub.name}.`
              : 'Personaliza los colores del panel de administración.'
            : 'Subí el logo y personalizá los colores de tu institución.'}
        </p>
      </div>

      {isSuperAdmin ? (
        <>
          <AdminThemeCard />
          {selectedClub ? (
            <ClubCustomization club={selectedClub} />
          ) : (
            <p className="text-sm text-muted-foreground">
              Seleccioná una institución desde el selector del panel para editar su logo y sus colores.
            </p>
          )}
        </>
      ) : club ? (
        <ClubCustomization club={club} />
      ) : (
        <p className="text-sm text-muted-foreground">
          No se pudo cargar la información de tu institución.
        </p>
      )}
    </div>
  );
}
