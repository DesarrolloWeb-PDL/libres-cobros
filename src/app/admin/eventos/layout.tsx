import { notFound } from 'next/navigation';
import { isEventsEnabled } from '@/lib/eventos/gate';

export const dynamic = 'force-dynamic';

/**
 * Gate for every `/admin/eventos/*` screen (task 2.2 / spec EMG-8).
 *
 * `isEventsEnabled()` is async and server-only, so the check lives here in a
 * server layout: with the platform flag off the whole events area responds as
 * not found and no event screen is rendered at all.
 */
export default async function EventosAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (!(await isEventsEnabled())) {
    notFound();
  }

  return <>{children}</>;
}
