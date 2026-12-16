import { notFound } from 'next/navigation';
import { adminFetch } from '@/lib/admin-fetch';
import { EventOrganizerDetail } from '@/components/admin/eventos/EventOrganizerDetail';
import type { OrganizerListItem } from '@/components/admin/eventos/types';
import type { GatewayGateStatus } from '@/types/eventos';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/**
 * Organizer detail (standalone surface): name/email edit form plus the
 * reused collection-credentials panel. The organizers list is the only
 * organizer read — an id that is unknown OR outside the caller's scope is
 * absent from it, so both map to `notFound()` without disclosing anything.
 * The gateway flags are fetched server-side through `adminFetch`, exactly
 * like the event detail page does.
 */
export default async function OrganizadorDetailPage({ params }: Params) {
  const { id } = await params;

  const listResponse = await adminFetch('/api/eventos/organizers');
  const listJson = listResponse.ok
    ? ((await listResponse.json()) as { data?: OrganizerListItem[] })
    : null;
  const organizer = listJson?.data?.find((candidate) => candidate.id === id);
  if (!organizer) {
    notFound();
  }

  const gatesResponse = await adminFetch(
    `/api/eventos/gateway-credentials?organizerId=${id}`
  );
  const gatesJson = gatesResponse.ok
    ? ((await gatesResponse.json()) as { data?: GatewayGateStatus[] })
    : null;
  const gates = Array.isArray(gatesJson?.data) ? gatesJson.data : [];

  return <EventOrganizerDetail organizer={organizer} gates={gates} />;
}
