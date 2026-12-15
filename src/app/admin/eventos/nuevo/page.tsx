import Link from 'next/link';
import { cookies } from 'next/headers';
import { ArrowLeft } from 'lucide-react';
import { adminFetch } from '@/lib/admin-fetch';
import { EventCreateWizard } from '@/components/admin/eventos/EventCreateWizard';
import { ORGANIZER_COOKIE } from '@/components/admin/eventos/constants';
import type { OrganizerListItem } from '@/components/admin/eventos/types';

export const dynamic = 'force-dynamic';

/**
 * Event creation screen (task 2.2 / spec EMG-2). New events always start as
 * `DRAFT` — the API never accepts a status on create, and this form never
 * sends one.
 *
 * No organizer cookie is required anymore: the page renders the two-step
 * wizard with every organizer the session can see (same fetch as the list
 * page), so a club with zero organizers is no longer dead-ended here. The
 * cookie's organizer preselects step 1 only when it still matches one.
 */
export default async function NuevoEventoPage() {
  const organizersResponse = await adminFetch(
    '/api/eventos/organizers',
    'No se pudieron cargar los organizadores'
  );
  const organizersJson = (await organizersResponse.json()) as { data?: OrganizerListItem[] };
  const organizers = Array.isArray(organizersJson.data) ? organizersJson.data : [];

  const cookieStore = await cookies();
  const cookieOrganizerId = cookieStore.get(ORGANIZER_COOKIE)?.value;
  const initialOrganizerId =
    cookieOrganizerId && organizers.some((organizer) => organizer.id === cookieOrganizerId)
      ? cookieOrganizerId
      : null;

  return (
    <div className="space-y-6 max-w-xl">
      <div>
        <Link
          href="/admin/eventos"
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground mb-2 -ml-2"
        >
          <ArrowLeft className="size-4" />
          Volver
        </Link>
        <h1 className="text-2xl font-bold tracking-tight">Nuevo evento</h1>
        <p className="text-muted-foreground">
          Completá los datos para crear un evento. Se guarda como borrador.
        </p>
      </div>

      <EventCreateWizard organizers={organizers} initialOrganizerId={initialOrganizerId} />
    </div>
  );
}
