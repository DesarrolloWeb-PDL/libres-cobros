import { cookies } from 'next/headers';
import { isEventsEnabled } from '@/lib/eventos/gate';
import {
  EVENT_STAFF_SESSION_COOKIE,
  verifyEventStaffSession,
  type EventStaffContext,
} from '@/lib/eventos/guard';

/**
 * Loaders for the FIRST staff screens in the repo (`/event-staff/*`,
 * task 6.4), mirroring `public-page.ts`: exported functions the unit tests
 * assert directly — no DOM rendering, one shape of absence, gate re-read per
 * request (design D9).
 */

/** Login screen result: gate off collapses into the SAME plain 404 as a page miss. */
export type StaffLoginResult = { notFound: true } | { notFound: false };

/**
 * Gate check for the PIN login screen.
 *
 * Takes NO event id on purpose: the screen must not disclose whether an event
 * exists, so the loader never looks one up — an unknown event and a real one
 * render the same form, and only the login API's generic 401 can answer
 * afterwards (spec STA-2, no enumeration).
 */
export async function loadStaffLogin(): Promise<StaffLoginResult> {
  if (!(await isEventsEnabled())) return { notFound: true };
  return { notFound: false };
}

export type HandoverPageResult =
  | { notFound: true }
  | { notFound: false; redirectToLogin: true }
  | { notFound: false; redirectToLogin: false; session: EventStaffContext };

/**
 * Gate + session check for the handover screen.
 *
 * - Gate off -> `{ notFound: true }`: the page turns it into a PLAIN 404,
 *   indistinguishable from an unknown event (design D9).
 * - No session, a forged cookie or a session minted for ANOTHER event ->
 *   `{ redirectToLogin: true }`: the page redirects to this event's login.
 *
 * This check verifies the SIGNED session only — enough to decide what to
 * RENDER. Authorization stays authoritative in the API: `requireEventStaff`
 * revalidates the `EventStaff` row on every request (STA-3), and the screen
 * sends the operator back to login on any 401 it receives.
 */
export async function loadHandoverPage(eventId: string): Promise<HandoverPageResult> {
  if (!(await isEventsEnabled())) return { notFound: true };

  const store = await cookies();
  const session = verifyEventStaffSession(store.get(EVENT_STAFF_SESSION_COOKIE)?.value);
  if (!session || session.eventId !== eventId) {
    return { notFound: false, redirectToLogin: true };
  }

  return { notFound: false, redirectToLogin: false, session };
}
