import { prisma } from '@/lib/db';

/**
 * Forward-only event lifecycle (design slice S1, task 2.3 / spec EMG-3).
 *
 * The chain is strictly adjacent and forward:
 *   DRAFT -> PUBLISHED -> ON_SALE -> CLOSED -> SETTLED
 *
 * Adjacent-only (rather than "any later state") is deliberate: the spec says
 * settlement is rejected *until CLOSED*, and a permissive forward jump would
 * otherwise allow DRAFT -> SETTLED in one step.
 */

export const EVENT_LIFECYCLE = ['DRAFT', 'PUBLISHED', 'ON_SALE', 'CLOSED', 'SETTLED'] as const;

export type EventStatusValue = (typeof EVENT_LIFECYCLE)[number];

export type LifecycleErrorCode = 'INVALID_TRANSITION' | 'EVENT_NOT_FOUND' | 'CONCURRENT_UPDATE';

export class LifecycleError extends Error {
  constructor(
    public readonly code: LifecycleErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'LifecycleError';
  }
}

export function isEventStatus(value: unknown): value is EventStatusValue {
  return typeof value === 'string' && (EVENT_LIFECYCLE as readonly string[]).includes(value);
}

/** The single state reachable from `from`, or null at the end of the chain. */
export function nextEventStatus(from: EventStatusValue): EventStatusValue | null {
  const index = EVENT_LIFECYCLE.indexOf(from);
  if (index < 0 || index >= EVENT_LIFECYCLE.length - 1) return null;
  return EVENT_LIFECYCLE[index + 1];
}

/** Forward-only and adjacent-only. Backward and skipping are both rejected. */
export function canTransition(from: EventStatusValue, to: EventStatusValue): boolean {
  return nextEventStatus(from) === to;
}

export function assertTransition(from: EventStatusValue, to: EventStatusValue): void {
  if (!canTransition(from, to)) {
    throw new LifecycleError(
      'INVALID_TRANSITION',
      `Event cannot move from ${from} to ${to}`
    );
  }
}

export interface TransitionResult {
  eventId: string;
  from: EventStatusValue;
  to: EventStatusValue;
}

/**
 * Applies a transition atomically: the write is a conditional `updateMany`
 * keyed on the status that was read, so a concurrent writer cannot slip a
 * different state in between the check and the write (design D4).
 *
 * Returns the applied transition, or throws `LifecycleError`.
 */
export async function transitionEvent(
  eventId: string,
  to: EventStatusValue,
  client: typeof prisma = prisma
): Promise<TransitionResult> {
  const event = await client.event.findUnique({
    where: { id: eventId },
    select: { id: true, status: true },
  });

  if (!event) {
    throw new LifecycleError('EVENT_NOT_FOUND', `Event ${eventId} not found`);
  }

  const from = event.status;
  assertTransition(from, to);

  const updated = await client.event.updateMany({
    where: { id: eventId, status: from },
    data: { status: to },
  });

  if (updated.count !== 1) {
    throw new LifecycleError(
      'CONCURRENT_UPDATE',
      `Event ${eventId} changed while transitioning from ${from}`
    );
  }

  return { eventId, from, to };
}
