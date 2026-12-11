import { notFound } from 'next/navigation';
import { loadStaffLogin } from '@/app/event-staff/staff-screens';
import { StaffLoginScreen } from './login-screen';

/**
 * Staff PIN login screen (task 6.4 / spec STA-2 flow entry).
 *
 * URL carries the event id (`/event-staff/[eventId]/login`): staff reach it
 * from a link handed out per event. The gate (design D9) is re-read per
 * request — hence `force-dynamic` — and a gate-off request is a PLAIN 404.
 * The loader deliberately never looks the event up, so an unknown event id
 * renders the same form (no existence disclosure); the API answers its
 * generic 401 on submit. On success the API sets the session cookie and the
 * client form navigates to the handover screen.
 */

export const dynamic = 'force-dynamic';

interface StaffLoginPageProps {
  params: Promise<{ eventId: string }>;
}

export default async function StaffLoginPage({ params }: StaffLoginPageProps) {
  const { eventId } = await params;

  const result = await loadStaffLogin();
  if (result.notFound) notFound();

  return <StaffLoginScreen eventId={eventId} />;
}
