/**
 * Lazy TTL sweep for abandoned `PENDING` event orders (task 4.8;
 * spec TIC-1, design diagram 1).
 *
 * WHY A LAZY SWEEP
 *
 * Checkout reserves `EventTicketType.remaining` BEFORE the gateway confirms
 * the payment (design D3's checkout sequence), so every `PENDING` order holds
 * cap units that a buyer who never paid will never release by themselves.
 * The specs mandate release but leave the duration and the scheduler open
 * (design open question "TTL values and release mechanism"), so this module
 * makes both explicit and configurable:
 *
 *   EVENTS_PENDING_ORDER_TTL_MINUTES — minutes a PENDING order may hold its
 *   reservation before the sweep reclaims it. Default: 30 (documented
 *   default; see risks/open questions). Values must be positive integers;
 *   anything else falls back to the default rather than disabling the sweep.
 *
 * CLAIM BEFORE RELEASE (idempotency)
 *
 * Each expired order is first flipped `PENDING -> CANCELLED` with a
 * CONDITIONAL updateMany inside a transaction, and only the sweep that wins
 * that claim releases the holds. Two overlapping cron runs therefore can
 * never release the same units twice — releasing without the claim would
 * inflate `remaining` (an oversell), which is strictly worse than leaking a
 * hold until the next run.
 *
 * A LIVE hold is never touched: the query only ever sees rows whose
 * `createdAt` is older than the cutoff, and non-PENDING orders (PAID by the
 * webhook, CANCELLED by a previous sweep or by checkout compensation) are
 * excluded by the same filter.
 *
 * CANCELLATION IS NOT A REFUND: the sweep only gives the held units back.
 * If a gateway later captures money for a CANCELLED order (Stripe sessions
 * live 24 h, async Mercado Pago methods settle in days — both far beyond
 * this TTL), `confirmEventOrderPaid` accepts the late payment, re-acquires
 * the stock and completes it (approach B, see the ticketing.ts header).
 *
 * Every `remaining` write goes through `src/lib/eventos/stock.ts` — this
 * module never does arithmetic on the pool (design D4).
 */

import { prisma } from '@/lib/db';
import { release } from '@/lib/eventos/stock';

/** Documented default while the TTL remains an open design question. */
export const DEFAULT_PENDING_ORDER_TTL_MINUTES = 30;

const MIN_TTL_MINUTES = 1;
const MAX_TTL_MINUTES = 24 * 60;

/**
 * Resolves the sweep TTL in minutes from configuration.
 * Invalid, absent or out-of-range values fall back to the default: a
 * misconfigured cron must still drain abandoned holds, never stop sweeping.
 */
export function pendingOrderTtlMinutes(env: Record<string, string | undefined> = process.env): number {
  const raw = env.EVENTS_PENDING_ORDER_TTL_MINUTES;
  if (raw === undefined || raw.trim() === '') return DEFAULT_PENDING_ORDER_TTL_MINUTES;

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < MIN_TTL_MINUTES || parsed > MAX_TTL_MINUTES) {
    return DEFAULT_PENDING_ORDER_TTL_MINUTES;
  }
  return parsed;
}

export interface SweepResult {
  /** PENDING orders older than the TTL at the time of the run. */
  scanned: number;
  /** Orders this run won the `PENDING -> CANCELLED` claim for. */
  cancelled: number;
  /** Order-item holds returned to their `remaining` pools. */
  released: number;
  ttlMinutes: number;
}

/**
 * Cancels expired `PENDING` orders and returns their held units to the pool.
 * Safe to run concurrently and safe to run repeatedly: the conditional claim
 * arbitrates, and a second run simply finds nothing expired.
 */
export async function sweepExpiredPendingOrders(now: Date = new Date()): Promise<SweepResult> {
  const ttlMinutes = pendingOrderTtlMinutes();
  const cutoff = new Date(now.getTime() - ttlMinutes * 60 * 1000);

  const expired = await prisma.eventOrder.findMany({
    where: { status: 'PENDING', createdAt: { lt: cutoff } },
    select: {
      id: true,
      items: { select: { ticketTypeId: true, qty: true } },
    },
  });

  let cancelled = 0;
  let released = 0;

  for (const order of expired) {
    const claimed = await prisma.$transaction(async (tx) => {
      // Claim FIRST: only the winner of this conditional update releases.
      const claim = await tx.eventOrder.updateMany({
        where: { id: order.id, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      if (claim.count !== 1) return false;

      for (const item of order.items) {
        // Ticket items only: `productId` items belong to the cantina pools
        // (`stock` / `pendingDelivery`), which a PENDING checkout never holds.
        if (!item.ticketTypeId) continue;
        const returned = await release(tx.eventTicketType, {
          idColumn: 'id',
          id: item.ticketTypeId,
          qty: item.qty,
          guardColumn: 'remaining',
        });
        if (returned) released += 1;
      }
      return true;
    });

    if (claimed) cancelled += 1;
  }

  return { scanned: expired.length, cancelled, released, ttlMinutes };
}
