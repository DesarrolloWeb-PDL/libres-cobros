import { notFound, redirect } from 'next/navigation';
import { loadHandoverPage } from '@/app/event-staff/staff-screens';
import { HandoverScreen } from './handover-screen';

/**
 * DELIVERY handover screen (task 6.4 / spec "DELIVERY redemption shows
 * exactly what to hand over" / design diagram 4).
 *
 * Server side decides ONLY what to render, through the loader:
 * - gate off -> plain 404 (design D9), same as an unknown event;
 * - no valid staff session for THIS event -> redirect to its PIN login.
 *
 * The interactive part (token input -> PREVIEW -> item list -> CONFIRM) lives
 * in the client component: every operation hits the deliveries API, which
 * revalidates the staff row per request (STA-3) and answers 401 when the
 * assignment died — the client then sends the operator back to login.
 */

export const dynamic = 'force-dynamic';

interface HandoverPageProps {
  params: Promise<{ eventId: string }>;
}

export default async function HandoverPage({ params }: HandoverPageProps) {
  const { eventId } = await params;

  const result = await loadHandoverPage(eventId);
  if (result.notFound) notFound();
  if (result.redirectToLogin) redirect(`/event-staff/${eventId}/login`);

  return <HandoverScreen eventId={eventId} />;
}
