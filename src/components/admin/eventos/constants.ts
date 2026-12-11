import type { EventStatus } from './types';

/**
 * UI-side constants for the events admin area (task 2.2 / specs EMG-2, EMG-3).
 *
 * The lifecycle chain and the cookie name duplicate two server-side values on
 * purpose: both live in server-only modules (`src/lib/eventos/lifecycle.ts`
 * and `src/lib/eventos/guard.ts`) that pull in Prisma and next-auth, so a
 * client component must never import them. Keep these in sync with those files.
 */

/** Must match `EVENT_ORGANIZER_COOKIE` in `src/lib/eventos/guard.ts`. */
export const ORGANIZER_COOKIE = 'active_event_organizer_id';

/** Must match `EVENT_LIFECYCLE` in `src/lib/eventos/lifecycle.ts`. */
export const EVENT_STATUSES: readonly EventStatus[] = [
  'DRAFT',
  'PUBLISHED',
  'ON_SALE',
  'CLOSED',
  'SETTLED',
];

export const EVENT_STATUS_LABELS: Record<EventStatus, string> = {
  DRAFT: 'Borrador',
  PUBLISHED: 'Publicado',
  ON_SALE: 'En venta',
  CLOSED: 'Cerrado',
  SETTLED: 'Liquidado',
};

export const EVENT_STATUS_VARIANTS: Record<EventStatus, 'default' | 'secondary' | 'outline'> = {
  DRAFT: 'outline',
  PUBLISHED: 'secondary',
  ON_SALE: 'default',
  CLOSED: 'outline',
  SETTLED: 'default',
};

/**
 * The single legal forward step from `status`, or null at the end of the
 * chain. Forward-only and adjacent-only — the UI must never offer a backward
 * or skipped transition (spec EMG-3).
 */
export function nextEventStatus(status: EventStatus): EventStatus | null {
  const index = EVENT_STATUSES.indexOf(status);
  if (index < 0 || index >= EVENT_STATUSES.length - 1) return null;
  return EVENT_STATUSES[index + 1];
}

/** Button label for the move INTO the given status. */
export const TRANSITION_LABELS: Record<EventStatus, string> = {
  DRAFT: '',
  PUBLISHED: 'Publicar',
  ON_SALE: 'Iniciar venta',
  CLOSED: 'Cerrar venta',
  SETTLED: 'Liquidar',
};
