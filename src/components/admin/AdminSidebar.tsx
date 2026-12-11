import { isEventsEnabled } from '@/lib/eventos/gate';
import {
  AdminSidebarClient,
  type AdminSidebarProps,
} from '@/components/admin/AdminSidebarClient';

/**
 * Server entry point for the admin sidebar.
 *
 * The `events_enabled` platform gate (design D9 / spec EMG-8) is resolved
 * HERE, server-side: `isEventsEnabled()` is async and reads Prisma, so it can
 * never be imported by the client shell. When the flag is off the shell
 * receives `eventsEnabled: false` and renders no events navigation at all —
 * the navigation is hidden, not merely broken.
 */
export async function AdminSidebar(props: AdminSidebarProps) {
  // The gate always wins over anything a caller passes: spread first, then
  // overwrite with the server-resolved value.
  const eventsEnabled = await isEventsEnabled();

  return <AdminSidebarClient {...props} eventsEnabled={eventsEnabled} />;
}
