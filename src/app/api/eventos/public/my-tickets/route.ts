import { NextRequest } from 'next/server';
import { apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireEventGate } from '@/lib/eventos/guard';
import { getEventBuyerSessionFromRequest } from '@/lib/eventos/buyer-session';
import { escapeInsensitivePattern } from '@/lib/eventos/buyer-otp';

/**
 * Order list for the "Mis entradas" portal.
 *
 * SECURITY BOUNDARY: the ONLY authority is the signed buyer session, and
 * every query is filtered by `session.email` (case-insensitive, matching
 * how checkout stored `EventOrder.buyerEmail`). A buyer can therefore never
 * receive another buyer's orders — knowing an order id changes nothing.
 *
 * Display-only payload: id, event label/date, status and ticket count.
 * NO money fields (no `total`, no arithmetic): the portal shows what was
 * bought, never what it cost. PENDING/PAID/CANCELLED are all returned on
 * purpose — a buyer may want to see a purchase that is still pending.
 */
export async function GET(request: NextRequest): Promise<Response> {
  try {
    await requireEventGate();
  } catch (error) {
    if (error instanceof EventAuthError) {
      return apiError(error.message, error.status);
    }
    throw error;
  }

  const session = getEventBuyerSessionFromRequest(request);
  if (!session) {
    return apiError(
      'Ingresá con el código que te mandamos por email.',
      401,
      undefined,
      'SESSION_REQUIRED'
    );
  }

  try {
    const orders = await prisma.eventOrder.findMany({
      where: {
        buyerEmail: { equals: escapeInsensitivePattern(session.email), mode: 'insensitive' },
      },
      select: {
        id: true,
        status: true,
        event: { select: { name: true, slug: true, startsAt: true } },
        items: { select: { qty: true, ticketTypeId: true } },
        tickets: { select: { id: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return apiSuccess({
      data: {
        orders: orders.map((order) => ({
          id: order.id,
          eventName: order.event.name,
          eventSlug: order.event.slug,
          startsAt: order.event.startsAt,
          status: order.status,
          // Issued tickets win (PAID); before issuance the ordered ticket
          // items say how many the buyer is buying. Product-only orders
          // (cantina POS) legitimately count 0.
          ticketCount:
            order.tickets.length > 0
              ? order.tickets.length
              : order.items
                  .filter((item) => item.ticketTypeId !== null)
                  .reduce((sum, item) => sum + item.qty, 0),
        })),
      },
    });
  } catch (error) {
    console.error('[my-tickets] list failed', error);
    return apiError('Error interno del servidor', 500);
  }
}
