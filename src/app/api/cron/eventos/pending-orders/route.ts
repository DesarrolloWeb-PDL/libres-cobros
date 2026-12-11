import { NextRequest } from 'next/server';
import { authorizeCron } from '@/lib/cron-auth';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { sweepExpiredPendingOrders } from '@/lib/eventos/order-sweep';

export const dynamic = 'force-dynamic';

/**
 * Lazy TTL sweep for abandoned `PENDING` event orders (task 4.8).
 *
 * Protected by `authorizeCron` (Vercel `CRON_SECRET`, fails closed) exactly
 * like the existing `/api/cron/*` routes. Suggested schedule: every 5–10
 * minutes — the TTL itself comes from `EVENTS_PENDING_ORDER_TTL_MINUTES`
 * (default 30 minutes, documented in `src/lib/eventos/order-sweep.ts`;
 * the exact value is an open design question).
 *
 * NO `events_enabled` GATE HERE on purpose: the gate hides the subsystem
 * from buyers and staff (404), while this route is operator-triggered
 * maintenance whose job is to KEEP draining holds — including holds left
 * behind before the flag was switched off. Auth is the cron secret.
 */
export async function GET(request: NextRequest) {
  try {
    if (!authorizeCron(request)) {
      return apiError('No autorizado', 401);
    }

    const sweep = await sweepExpiredPendingOrders();
    return apiSuccess({ sweep });
  } catch (error) {
    return apiDbError(error, 'Error al barrer órdenes pendientes de eventos');
  }
}
