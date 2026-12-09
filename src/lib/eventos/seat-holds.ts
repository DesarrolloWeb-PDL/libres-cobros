/**
 * TTL-bound seat holds (task 5.3 / spec SEC-3).
 *
 * A hold is the promise that `qty` seats stay free while a buyer completes
 * their reservation. The lifecycle has exactly three moves, and every one of
 * them keeps `EventSector.occupied` consistent with the hold rows:
 *
 *   PLACE  — inside ONE transaction: occupy `qty` seats (the guarded helper
 *            from `stock.ts`) and insert the `EventSeatHold` row with its
 *            `expiresAt`. A rejected placement inserts no hold; a failed
 *            insert rolls the occupancy back — the two can never disagree.
 *   RELEASE — lazy: an expired hold (`expiresAt < now`) is claimed by a
 *            CONDITIONAL delete and only the claim winner returns the seats
 *            (`occupied >= qty` guard in `stock.ts`). Capacity can therefore
 *            never be returned twice for one hold, and a hold that was
 *            confirmed (row gone) between the scan and the claim is simply
 *            not there to release — a confirmed placement survives expiry.
 *   CONFIRM — converting an ACTIVE hold deletes the hold row and LEAVES
 *            `occupied` incremented: the placement becomes permanent and no
 *            later sweep can find it. Confirming an expired hold is refused
 *            (`expiresAt > now` is part of the claim's WHERE clause).
 *
 * QTY SEMANTICS (decided): a hold of `qty` occupies `qty` seats atomically at
 * placement, its row carries `qty`, and both release and confirm move exactly
 * `qty`. There is no partial hold — occupying 3 and releasing 1 would leak the
 * other 2 forever.
 *
 * TTL (design open question "TTL values and release mechanism"): the specs
 * mandate release but not the duration, so this module names it —
 * `DEFAULT_SEAT_HOLD_TTL_MINUTES = 10`, overridable with
 * `EVENTS_SEAT_HOLD_TTL_MINUTES`. Ten minutes is deliberately shorter than
 * the 30-minute pending-order TTL (`order-sweep.ts`): a seat hold only guards
 * a checkout that is already in progress, so abandoned seats should return to
 * the pool quickly. Invalid, absent or out-of-range values fall back to the
 * default — a misconfigured deployment must still release abandoned holds.
 *
 * RELEASE IS LAZY, NOT SCHEDULED: expired holds are reclaimed when the next
 * reservation touches the sector (`placeSeatHold` runs the release first) or
 * when `releaseExpiredSeatHolds` is called explicitly. There is no cron, no
 * queue, no offline path: per spec SEC-4 the operation either happens on
 * request or the request fails — nothing is deferred.
 */

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { occupySector, releaseSectorOccupancy } from '@/lib/eventos/stock';

/** Documented default while the TTL remains an open design question. */
export const DEFAULT_SEAT_HOLD_TTL_MINUTES = 10;

const MIN_TTL_MINUTES = 1;
const MAX_TTL_MINUTES = 24 * 60;

/**
 * Resolves the hold TTL in minutes from configuration.
 * Invalid, absent or out-of-range values fall back to the default: a
 * misconfigured deployment must still release abandoned holds.
 */
export function seatHoldTtlMinutes(env: Record<string, string | undefined> = process.env): number {
  const raw = env.EVENTS_SEAT_HOLD_TTL_MINUTES;
  if (raw === undefined || raw.trim() === '') return DEFAULT_SEAT_HOLD_TTL_MINUTES;

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < MIN_TTL_MINUTES || parsed > MAX_TTL_MINUTES) {
    return DEFAULT_SEAT_HOLD_TTL_MINUTES;
  }
  return parsed;
}

export interface SeatHoldView {
  id: string;
  eventId: string;
  sectorId: string;
  qty: number;
  expiresAt: Date;
}

export interface PlaceSeatHoldRequest {
  eventId: string;
  sectorId: string;
  /** Seats to hold atomically: occupy qty, hold qty, release/confirm qty. */
  qty: number;
  /** Injection point for deterministic tests; defaults to the wall clock. */
  now?: Date;
}

export type PlaceSeatHoldResult =
  | { ok: true; hold: SeatHoldView }
  | { ok: false; reason: 'capacity' | 'not_found' };

/**
 * Reserve `qty` seats of a sector for one buyer (spec SEC-3).
 *
 * ONE transaction covers the lazy release, the occupancy move and the hold
 * insert. When the placement is REJECTED the transaction still commits the
 * lazy release performed along the way: freeing an expired hold is always
 * correct, and an expired hold must never block a new buyer whatever the
 * outcome of their own reservation.
 */
export async function placeSeatHold(request: PlaceSeatHoldRequest): Promise<PlaceSeatHoldResult> {
  const { eventId, sectorId, qty } = request;
  const now = request.now ?? new Date();
  const expiresAt = new Date(now.getTime() + seatHoldTtlMinutes() * 60_000);

  return prisma.$transaction(async (tx): Promise<PlaceSeatHoldResult> => {
    // (b) Lazy release BEFORE reserving: the expired hold's seats are back in
    // the pool before the new placement is evaluated.
    await releaseExpiredHolds(tx, { eventId, sectorId, now });

    const sector = await tx.eventSector.findFirst({
      where: { id: sectorId, eventId },
      select: { capacity: true },
    });
    if (!sector) return { ok: false, reason: 'not_found' };

    // (a) Occupy first: a zero-row match IS the rejection (409 upstream).
    const placed = await occupySector(tx.eventSector, {
      id: sectorId,
      eventId,
      qty,
      capacity: sector.capacity,
    });
    if (!placed) return { ok: false, reason: 'capacity' };

    const hold = await tx.eventSeatHold.create({
      data: { eventId, sectorId, qty, expiresAt },
    });
    return { ok: true, hold };
  });
}

/**
 * Reclaim every expired hold of a scope (an event, optionally one sector).
 *
 * Safe to run concurrently and repeatedly: the conditional delete is the
 * claim, so overlapping calls (or a call racing a confirmation) release each
 * hold at most once. Returns the number of holds this call won.
 */
export async function releaseExpiredSeatHolds(scope: {
  eventId: string;
  sectorId?: string;
  now?: Date;
}): Promise<number> {
  const now = scope.now ?? new Date();
  return prisma.$transaction((tx) => releaseExpiredHolds(tx, { ...scope, now }));
}

/**
 * Runs the lazy release inside an EXISTING transaction — `placeSeatHold`
 * needs the release and its own placement to be atomic together.
 */
async function releaseExpiredHolds(
  tx: Prisma.TransactionClient,
  scope: { eventId: string; sectorId?: string; now: Date }
): Promise<number> {
  const expired = await tx.eventSeatHold.findMany({
    where: {
      eventId: scope.eventId,
      expiresAt: { lt: scope.now },
      ...(scope.sectorId ? { sectorId: scope.sectorId } : {}),
    },
  });

  let released = 0;
  for (const hold of expired) {
    // Claim FIRST: the conditional delete arbitrates concurrent releases and
    // concurrent confirmations. Losing it means "someone else owns this hold's
    // fate" — return nothing, release nothing.
    const claimed = await tx.eventSeatHold.deleteMany({
      where: { id: hold.id, expiresAt: { lt: scope.now } },
    });
    if (claimed.count !== 1) continue;

    // The hold row is gone; its seats go back through the guarded helper.
    const returned = await releaseSectorOccupancy(tx.eventSector, {
      id: hold.sectorId,
      eventId: hold.eventId,
      qty: hold.qty,
    });
    if (!returned) {
      // Cannot happen while the sector exists (the hold's FK keeps it alive).
      // Throwing rolls the claim back, so the hold reappears for the next
      // sweep instead of leaking occupancy.
      throw new Error('Failed to return seats for an expired seat hold');
    }
    released += 1;
  }
  return released;
}

export type ConfirmSeatHoldResult = 'confirmed' | 'missing' | 'unavailable';

/**
 * Convert an ACTIVE hold into a confirmed placement (spec SEC-3 "Hold redeemed
 * before expiry"): the hold row is deleted and `occupied` STAYS incremented —
 * the placement is permanent, so TTL expiry can never release it afterwards.
 *
 * `expiresAt > now` is part of the claim, so an expired hold (even one not
 * yet swept) answers `unavailable` rather than silently confirming a lapsed
 * reservation. The conditional delete doubles as the arbiter: a concurrent
 * confirmation or release loses the row and the caller gets `unavailable`.
 */
export async function confirmSeatHold(request: {
  holdId: string;
  eventId: string;
  sectorId: string;
  now?: Date;
}): Promise<ConfirmSeatHoldResult> {
  const now = request.now ?? new Date();

  const hold = await prisma.eventSeatHold.findFirst({
    where: { id: request.holdId, eventId: request.eventId, sectorId: request.sectorId },
  });
  if (!hold) return 'missing';

  const claimed = await prisma.eventSeatHold.deleteMany({
    where: {
      id: request.holdId,
      eventId: request.eventId,
      sectorId: request.sectorId,
      expiresAt: { gt: now },
    },
  });
  return claimed.count === 1 ? 'confirmed' : 'unavailable';
}
