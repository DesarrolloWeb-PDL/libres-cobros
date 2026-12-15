import Link from 'next/link';
import { cookies } from 'next/headers';
import { Plus, Ticket } from 'lucide-react';
import { adminFetch } from '@/lib/admin-fetch';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import { EventList } from '@/components/admin/eventos/EventList';
import { OrganizerSelector } from '@/components/admin/eventos/OrganizerSelector';
import { ORGANIZER_COOKIE } from '@/components/admin/eventos/constants';
import type { EventListItem, OrganizerListItem } from '@/components/admin/eventos/types';

export const dynamic = 'force-dynamic';

/**
 * Event list for the selected organizer (task 2.2 / spec EMG-2).
 *
 * The organizer comes from the same cookie the API guard reads
 * (`active_event_organizer_id`); initial data is fetched server-side through
 * the house `adminFetch` helper so cookies and session travel with it.
 */
export default async function EventosPage() {
  const organizersResponse = await adminFetch(
    '/api/eventos/organizers',
    'No se pudieron cargar los organizadores'
  );
  const organizersJson = (await organizersResponse.json()) as { data?: OrganizerListItem[] };
  const organizers = Array.isArray(organizersJson.data) ? organizersJson.data : [];

  const cookieStore = await cookies();
  const selectedId = cookieStore.get(ORGANIZER_COOKIE)?.value ?? null;
  const activeOrganizer = organizers.find((organizer) => organizer.id === selectedId) ?? null;

  let events: EventListItem[] = [];
  let loadError: string | null = null;

  if (activeOrganizer) {
    const eventsResponse = await adminFetch(`/api/eventos?organizerId=${activeOrganizer.id}`);
    if (eventsResponse.ok) {
      const eventsJson = (await eventsResponse.json()) as { data?: EventListItem[] };
      events = Array.isArray(eventsJson.data) ? eventsJson.data : [];
    } else {
      loadError = 'No se pudieron cargar los eventos.';
    }
  }

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={Ticket}
        title="Eventos"
        description="Gestión de eventos puntuales del organizador seleccionado."
        actions={
          <Link href="/admin/eventos/nuevo" className={cn(buttonVariants())}>
            <Plus className="mr-2 size-4" />
            Crear evento
          </Link>
        }
      />

      <OrganizerSelector organizers={organizers} selectedId={activeOrganizer?.id ?? null} />

      {!activeOrganizer ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          Seleccioná un organizador para ver y crear sus eventos.
        </div>
      ) : loadError ? (
        <p className="text-sm text-destructive" role="alert">
          {loadError}
        </p>
      ) : (
        <EventList events={events} />
      )}
    </div>
  );
}
