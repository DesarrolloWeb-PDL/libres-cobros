import { NextRequest } from 'next/server';
import type Stripe from 'stripe';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireEventGate } from '@/lib/eventos/guard';
import { getOrganizerGatewaySecrets } from '@/lib/eventos/gateway-credentials';
import { confirmEventOrderPaid, emailEventTicketQr } from '@/lib/eventos/ticketing';
import { verifyStripeWebhook } from '@/lib/stripe';

export const dynamic = 'force-dynamic';

/**
 * The currency `createStripeCheckoutSession` pins for every checkout session
 * (`currency: 'ars'` in src/lib/stripe.ts) — the very function the event
 * checkout calls to create this session, so it is the expected currency of
 * the payment reported here. Stripe sends lowercase ISO 4217 codes.
 */
const EXPECTED_CURRENCY = 'ars';

/**
 * Event-owned Stripe webhook (task 4.4 / spec TIC-3).
 *
 * NEW NAMESPACE (`/api/webhooks/eventos/*`): the member Stripe webhook at
 * `/api/webhooks/stripe` belongs to the fee domain and MUST stay untouched.
 * Signature verification uses the ORGANIZER's own webhook signing secret from
 * `EventGatewayCredential` — never a `SiteConfig` key.
 *
 * RESOLUTION: `constructEvent` needs the secret BEFORE the payload can be
 * parsed, so the endpoint URL must carry `?event_slug=` (the same pattern the
 * member endpoint documents with `?club_slug=`). The event slug in the
 * session metadata is then cross-checked after verification, so a signature
 * from another organizer's endpoint cannot confirm this event's orders.
 *
 * IDEMPOTENCY: identical to the Mercado Pago handler — one conditional
 * `PENDING -> PAID` claim inside one transaction; re-deliveries issue no
 * tickets and send no second email.
 *
 * LATE PAYMENTS (approach B): a Stripe checkout session stays valid 24 h —
 * far beyond the sweep's TTL — so `checkout.session.completed` can arrive
 * for an already-`CANCELLED` order. `confirmEventOrderPaid` accepts that
 * (re-reserving stock through `stock.ts`); a confirmation that cannot
 * re-stock answers `paid_without_tickets`: the money IS acknowledged
 * (`PAID`, zero tickets) and logged here for the manual-handling queue —
 * never a 409 the gateway would retry forever, never a silent drop.
 *
 * EXPIRY: `checkout.session.expired` is acknowledged WITHOUT touching the
 * order. Releasing the cap hold of a failed or expired checkout is the lazy
 * TTL sweep's job (task 4.8), which keeps release in exactly one place.
 */
interface SessionLike {
  id?: string;
  metadata?: { clubSlug?: string; feeId?: string; memberId?: string; paymentId?: string };
  client_reference_id?: string | null;
  payment_status?: string;
  /** Total charged, in MINOR units (cents) — Stripe never sends major units. */
  amount_total?: number | null;
  /** Lowercase ISO 4217 code as Stripe reports it (e.g. `ars`). */
  currency?: string | null;
}

export async function POST(request: NextRequest) {
  try {
    // Gate off -> the subsystem looks absent, even to a gateway (design D9).
    await requireEventGate();

    const signature = request.headers.get('stripe-signature');
    const payload = await request.text();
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

    const credentials = await getOrganizerGatewaySecrets(event.organizerId, 'STRIPE');
    if (!credentials?.secret || !credentials.webhookSecret) {
      return apiError(
        'Stripe no configurado para este organizador',
        401,
        'Faltan credenciales de Stripe del organizador',
        'STRIPE_NOT_CONFIGURED'
      );
    }

    let stripeEvent: Stripe.Event;
    try {
      stripeEvent = await verifyStripeWebhook(payload, signature, credentials.webhookSecret);
    } catch (error) {
      return apiError(
        'Firma inválida',
        401,
        error instanceof Error ? error.message : undefined,
        'INVALID_SIGNATURE'
      );
    }

    const session = stripeEvent.data.object as SessionLike;

    // Cross-check: checkout stamped the event slug into the session metadata.
    if (session.metadata?.clubSlug && session.metadata.clubSlug !== event.slug) {
      return apiError('Firma inválida', 401, 'La sesión pertenece a otro evento', 'INVALID_SIGNATURE');
    }

    if (stripeEvent.type === 'checkout.session.expired') {
      // Acknowledged, not applied: the order stays PENDING and the TTL sweep
      // (task 4.8) releases its hold — one release path for every failure.
      return apiSuccess({ received: true, type: stripeEvent.type, action: 'ignored' });
    }

    if (stripeEvent.type !== 'checkout.session.completed') {
      return apiSuccess({ received: true, type: stripeEvent.type, action: 'ignored' });
    }

    if (session.payment_status === 'unpaid') {
      return apiSuccess({ received: true, type: stripeEvent.type, action: 'ignored' });
    }

    // Checkout passes the `EventOrder` id through `feeId`/`memberId`/
    // `paymentId` metadata (fee-shaped library fields carrying event values).
    const orderId = session.metadata?.feeId ?? session.client_reference_id;
    if (!orderId) {
      return apiError('Orden no encontrada', 404, 'Sesión sin referencia de orden', 'ORDER_NOT_FOUND');
    }

    // MONEY CHECK BEFORE ANY CONFIRMATION: a completed session whose amount
    // or currency does not match the order must never confirm it (no claim,
    // no tickets, no email) — and must keep answering 409 on re-delivery.
    // Scoped by `eventId` too, mirroring `confirmEventOrderPaid`'s
    // `expectedEventId`: a foreign reference is a 404, never an amount leak.
    const order = await prisma.eventOrder.findUnique({
      where: { id: orderId, eventId: event.id },
      select: { total: true },
    });
    if (!order) {
      // Same 404 `confirmEventOrderPaid` would answer for an unknown or
      // foreign reference — answered here because without a row there is no
      // total to verify (confirmation would change nothing anyway).
      return apiError('Orden no encontrada', 404, 'Orden de evento desconocida', 'ORDER_NOT_FOUND');
    }

    // Stripe reports `amount_total` in MINOR units (cents); the checkout
    // created the session from the Decimal total with
    // `Math.round(amount * 100)` (src/lib/stripe.ts), so the order side is
    // normalized with the exact same conversion — integer cents compared to
    // integer cents, never float equality on major units. `Number` handles
    // both Prisma's Decimal and plain-number mocks. Fail closed: a missing
    // amount or currency is unverifiable money and is never confirmed.
    const expectedCents = Math.round(Number(order.total) * 100);
    const paidCents = session.amount_total;
    if (
      paidCents == null ||
      paidCents !== expectedCents ||
      session.currency?.toLowerCase() !== EXPECTED_CURRENCY
    ) {
      return apiError(
        'Monto no coincide',
        409,
        'El monto o la moneda del pago no coincide con la orden',
        'AMOUNT_MISMATCH'
      );
    }

    const result = await confirmEventOrderPaid(orderId, { expectedEventId: event.id });

    if (result.outcome === 'not_found' || result.outcome === 'wrong_event') {
      return apiError('Orden no encontrada', 404, 'Orden de evento desconocida', 'ORDER_NOT_FOUND');
    }
    if (result.outcome === 'invalid_state') {
      // Unreachable in practice: PENDING and CANCELLED both confirm, PAID
      // answers `already_paid`. Kept as the defensive 409 for any status a
      // future schema adds without extending this handler.
      return apiError(
        'Orden no confirmable',
        409,
        'The order is not in a confirmable state',
        'ORDER_NOT_CONFIRMABLE'
      );
    }

    if (result.outcome === 'paid_without_tickets') {
      // EXPLICIT, never swallowed: captured money acknowledged (order is
      // PAID) but stock could not be re-reserved — zero tickets, no email.
      // This row is the manual-handling queue
      // (`findPaidOrdersWithoutTickets` in src/lib/eventos/ticketing.ts).
      console.warn('event order PAID without tickets — manual handling required', {
        orderId: result.orderId,
        eventId: event.id,
      });
    }

    // Email ONLY after a fresh confirmation (re-delivery => already_paid).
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
    return apiDbError(error, 'Error al procesar el webhook de Stripe de eventos');
  }
}
