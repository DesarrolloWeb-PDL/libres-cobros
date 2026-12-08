import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireEventGate } from '@/lib/eventos/guard';
import { getOrganizerGatewaySecrets } from '@/lib/eventos/gateway-credentials';
import { confirmEventOrderPaid, emailEventTicketQr } from '@/lib/eventos/ticketing';
import { getMercadoPagoPayment, verifyMercadoPagoWebhook } from '@/lib/mercadopago';

export const dynamic = 'force-dynamic';

/**
 * Event-owned Mercado Pago webhook (task 4.4 / spec TIC-3, load-bearing #3).
 *
 * NEW NAMESPACE (`/api/webhooks/eventos/*`): the member webhook at
 * `/api/webhooks/mercadopago` belongs to the fee domain and MUST stay
 * untouched. This handler differs from it in one load-bearing way — the
 * signature is verified against the ORGANIZER's own client secret from
 * `EventGatewayCredential`, never against a `SiteConfig` key.
 *
 * RESOLUTION: checkout registers `notification_url` with `?event_slug=`, so
 * the event (and therefore the organizer credential) is known BEFORE the
 * payload can be parsed — the same chicken-and-egg pattern the member
 * webhook solves with `?club_slug=`.
 *
 * IDEMPOTENCY: `confirmEventOrderPaid` claims `PENDING -> PAID` with a
 * conditional update inside one transaction; a gateway re-delivery of the
 * same notification finds no row to claim, issues no ticket and sends no
 * second email (spec TIC-4 scenario "Confirmed purchase issues a QR" +
 * task 4.4's re-delivery requirement).
 */
export async function POST(request: NextRequest) {
  try {
    // Gate off -> the subsystem looks absent, even to a gateway (design D9).
    await requireEventGate();

    const eventSlug = request.nextUrl.searchParams.get('event_slug');
    if (!eventSlug) {
      return apiError('Evento no identificado', 401, 'Falta el parámetro event_slug', 'UNKNOWN_EVENT');
    }

    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, slug: true, organizerId: true },
    });
    if (!event) {
      return apiError('Evento no identificado', 401, 'event_slug desconocido', 'UNKNOWN_EVENT');
    }

    // The ORGANIZER's credentials — the whole point of this namespace.
    const credentials = await getOrganizerGatewaySecrets(event.organizerId, 'MERCADOPAGO');
    if (!credentials?.secret || !credentials.webhookSecret) {
      return apiError(
        'MercadoPago no configurado para este organizador',
        401,
        'Faltan credenciales de MercadoPago del organizador',
        'MERCADOPAGO_NOT_CONFIGURED'
      );
    }

    const xSignature = request.headers.get('x-signature');
    const xRequestId = request.headers.get('x-request-id');
    const { searchParams } = request.nextUrl;
    const dataId = searchParams.get('data.id') ?? searchParams.get('id');

    // Signature FIRST, against the organizer's client secret, before any
    // payment lookup (same discipline as the member webhook).
    try {
      verifyMercadoPagoWebhook({ xSignature, xRequestId, dataId }, credentials.webhookSecret);
    } catch (error) {
      return apiError(
        'Firma inválida',
        401,
        error instanceof Error ? error.message : undefined,
        'INVALID_SIGNATURE'
      );
    }

    if (!dataId) {
      return apiError('ID de pago no recibido', 400, 'data.id is required', 'MISSING_PAYMENT_ID');
    }

    const mpPayment = await getMercadoPagoPayment(dataId, credentials.secret);

    if (mpPayment.status !== 'approved') {
      // Rejected / pending / in-process: nothing to confirm. The cap hold is
      // NOT released here — reclaiming holds of failed or expired orders is
      // the lazy TTL sweep's job (task 4.8, `sweepExpiredPendingOrders`).
      return apiSuccess({ received: true, status: mpPayment.status, action: 'ignored' });
    }

    // `external_reference` carries the `EventOrder` id (checkout sets it).
    const orderId = mpPayment.externalReference;
    if (!orderId) {
      return apiError('Orden no encontrada', 404, 'Pago sin referencia de orden', 'ORDER_NOT_FOUND');
    }

    const result = await confirmEventOrderPaid(orderId, { expectedEventId: event.id });

    if (result.outcome === 'not_found' || result.outcome === 'wrong_event') {
      return apiError('Orden no encontrada', 404, 'Orden de evento desconocida', 'ORDER_NOT_FOUND');
    }
    if (result.outcome === 'invalid_state') {
      return apiError(
        'Orden no confirmable',
        409,
        'The order is not PENDING (already cancelled)',
        'ORDER_NOT_CONFIRMABLE'
      );
    }

    // Email ONLY after a fresh confirmation: a re-delivery answers
    // `already_paid`, issues nothing and must not send a second QR email.
    const emailSent = result.outcome === 'confirmed' ? await emailEventTicketQr(result) : false;

    return apiSuccess({
      received: true,
      action: result.outcome,
      tickets: result.ticketCount,
      emailSent,
    });
  } catch (error) {
    if (error instanceof EventAuthError) {
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }
    return apiDbError(error, 'Error al procesar el webhook de eventos');
  }
}
