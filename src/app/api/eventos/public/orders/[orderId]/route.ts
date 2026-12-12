import { NextRequest } from 'next/server';
import { apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireEventGate } from '@/lib/eventos/guard';
import QRCode from 'qrcode';

/**
 * Public order status (Path A — on-screen QR after purchase).
 *
 * Powers the ticket panel the buyer lands on when a gateway return URL
 * carries `?checkout=...&order=<id>`: the panel polls this endpoint until the
 * async webhook flips the order to PAID, then renders each ticket's QR for
 * on-screen scanning and browser printing.
 *
 * Security contract (mirrors the public checkout route):
 * - gate off -> plain 404, nothing else runs;
 * - unknown order id -> plain 404 (no existence disclosure);
 * - tickets are served ONLY for a PAID order (they exist only then anyway —
 *   issuance is webhook-owned, ticketing.ts — and a CANCELLED order must
 *   never leak a token);
 * - no buyer PII is returned (data minimization): status + event label +
 *   per-ticket type name + QR.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ orderId: string }> }
): Promise<Response> {
  try {
    await requireEventGate();
  } catch (error) {
    if (error instanceof EventAuthError) {
      return apiError(error.message, error.status);
    }
    throw error;
  }

  const { orderId } = await params;

  try {
    const order = await prisma.eventOrder.findUnique({
      where: { id: orderId },
      select: {
        status: true,
        event: { select: { name: true, slug: true } },
        tickets: {
          select: { qrToken: true, ticketType: { select: { name: true } } },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!order) return apiError('Not found', 404);

    const tickets =
      order.status === 'PAID'
        ? await Promise.all(
            order.tickets.map(async (ticket) => ({
              qrToken: ticket.qrToken,
              ticketTypeName: ticket.ticketType.name,
              // Same render options as the ticket email (ticketing.ts) so the
              // on-screen and emailed QR are visually identical.
              qrDataUrl: await QRCode.toDataURL(ticket.qrToken, { margin: 1, width: 240 }),
            }))
          )
        : [];

    return apiSuccess({
      data: {
        status: order.status,
        eventName: order.event.name,
        eventSlug: order.event.slug,
        tickets,
      },
    });
  } catch (error) {
    console.error('event order status failed', error);
    return apiError('Error interno del servidor', 500);
  }
}
