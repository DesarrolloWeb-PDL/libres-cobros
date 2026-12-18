import { redirect } from 'next/navigation';

/**
 * `/tickets` is only a doorway to the standalone Libres Tickets app: the
 * former landing lives there now (own repo, own deploy), so this route
 * answers with a server-side redirect instead of a duplicate landing. The
 * target is env-driven (`NEXT_PUBLIC_LIBRES_TICKETS_URL`) with the live
 * app as the fallback.
 */

export default function TicketsPage() {
  redirect(process.env.NEXT_PUBLIC_LIBRES_TICKETS_URL || 'https://libres-tickets.vercel.app');
}
