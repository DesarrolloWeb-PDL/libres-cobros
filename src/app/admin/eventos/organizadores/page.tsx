import { UsersRound } from 'lucide-react';
import { adminFetch } from '@/lib/admin-fetch';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import { EventOrganizerList } from '@/components/admin/eventos/EventOrganizerList';
import type {
  OrganizerListItem,
  OrganizerListRow,
} from '@/components/admin/eventos/types';
import type { GatewayGateStatus } from '@/types/eventos';

export const dynamic = 'force-dynamic';

/**
 * Collection summary for the "Cobro" chip: the organizer-scoped gateway
 * flags, read server-side through the house `adminFetch` so the client list
 * never talks to the credentials endpoint. A failed read degrades to
 * "Pendiente" — the surface must never claim a gateway is ready unverified.
 */
async function readCobroConfigured(organizerId: string): Promise<boolean> {
  try {
    const response = await adminFetch(
      `/api/eventos/gateway-credentials?organizerId=${organizerId}`
    );
    if (!response.ok) return false;
    const json = (await response.json()) as { data?: GatewayGateStatus[] };
    if (!Array.isArray(json.data)) return false;
    return json.data.some((gate) => gate.configured);
  } catch {
    return false;
  }
}

/**
 * Standalone organizers surface (maintainer-approved): list + create, with
 * no club/institution step anywhere — an organizer is simply the tenant root
 * of the events domain. The `events_enabled` gate covers this route through
 * the `/admin/eventos` layout.
 */
export default async function OrganizadoresPage() {
  const organizersResponse = await adminFetch(
    '/api/eventos/organizers',
    'No se pudieron cargar los organizadores'
  );
  const organizersJson = (await organizersResponse.json()) as {
    data?: OrganizerListItem[];
  };
  const organizers = Array.isArray(organizersJson.data) ? organizersJson.data : [];

  const rows: OrganizerListRow[] = await Promise.all(
    organizers.map(async (organizer) => ({
      ...organizer,
      cobroConfigured: await readCobroConfigured(organizer.id),
    }))
  );

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={UsersRound}
        title="Organizadores"
        description="Los grupos que organizan eventos: sus datos de contacto y su configuración de cobro."
      />
      <EventOrganizerList organizers={rows} />
    </div>
  );
}
