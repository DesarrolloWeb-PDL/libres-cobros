import { NextRequest } from 'next/server';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireEventGate } from '@/lib/eventos/guard';
import { getOrganizerGatewaySecrets } from '@/lib/eventos/gateway-credentials';
import { isWithinPerOrderLimit, release, reserve, type GuardedDelegate } from '@/lib/eventos/stock';
import { createMercadoPagoPreference, type PreferenceLineItem } from '@/lib/mercadopago';
import { createStripeCheckoutSession } from '@/lib/stripe';
import { CheckoutCreateSchema, validationDetail } from '@/types/eventos';

export const dynamic = 'force-dynamic';

/**
 * Public event checkout (task 4.3 / spec TIC-3 / design D2, D4, D7,
 * diagram 1). Namespaced under `/api/eventos/public/` on purpose: the member
 * checkout (`/api/checkout`) and the member webhooks belong to the fee domain
 * and MUST stay byte-identical — nothing in this file touches `Payment`,
 * `Fee`, `Commission` or `MonthlyClosing`, and no `SiteConfig` gateway key is
 * read (event payments are collected in the ORGANIZER's own account through
 * `EventGatewayCredential`).
 *
 * FLOW (design diagram 1: pre-purchase -> reservation -> order -> gateway)
 *
 *   gate (404 when off) -> validate event/type/per-order limits/credentials
 *   -> reserve `remaining` through stock.ts ONLY (no arithmetic here)
 *   -> insert `EventOrder` (PENDING, idempotencyKey @unique, total Decimal)
 *   -> create the gateway session with the ORGANIZER's credential
 *   -> return the payment redirect.
 *
 * RELEASE HOOKS (task 4.8 owns the sweep)
 *
 * - No order row yet (validation passed but the guard failed): the holds
 *   are released HERE, inline on the SAME transaction client, because there
 *   is no order for a sweep to find.
 * - Order insert failed: the reservations and the insert share ONE
 *   transaction, so the rollback hands every hold back automatically.
 * - Order row exists but the gateway session could not be created: the order
 *   stays PENDING and its hold is reclaimed by the lazy TTL sweep
 *   (`src/lib/eventos/order-sweep.ts`, task 4.8) — a buyer retrying with the
 *   same `idempotencyKey` revives the same order instead of double-holding.
 * - Order abandoned after a successful redirect: same sweep (TTL from
 *   `EVENTS_PENDING_ORDER_TTL_MINUTES`).
 */

type ReservedMove = { ticketTypeId: string; qty: number };

/** Duck-typed Prisma error check (house style: `code`, not `instanceof`). */
function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002';
}

function siteUrl(): string {
  return process.env.NEXT_PUBLIC_URL ?? 'http://localhost:3000';
}

/** Prisma returns `Decimal` for `Decimal` columns; mocks may hand back numbers. */
function toDecimal(value: Prisma.Decimal | number | string): Prisma.Decimal {
  return value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);
}

/**
 * Hands held units back. Used ONLY when no order row was committed — once an
 * `EventOrder` exists, its release belongs to the TTL sweep (task 4.8) so
 * that claim-before-release keeps concurrent paths from double-releasing.
 *
 * The client comes FIRST so the release can run on the SAME transaction
 * client that took the holds. A failed release is logged with
 * `console.error` (orderId + items) — never swallowed silently.
 */
async function releaseReservations(
  client: GuardedDelegate,
  reserved: ReservedMove[],
  context: { orderId: string | null; items: ReservedMove[] }
): Promise<void> {
  for (const move of reserved) {
    try {
      await release(client, {
        idColumn: 'id',
        id: move.ticketTypeId,
        qty: move.qty,
        guardColumn: 'remaining',
      });
    } catch (error) {
      console.error('event checkout compensating release failed', {
        orderId: context.orderId,
        items: context.items,
        move,
        error,
      });
    }
  }
}

/**
 * Canonical signature of the requested items: a sorted list of
 * `[ticketTypeId, qty]` pairs, so the line order a client happens to send
 * never changes the idempotency comparison (finding E). A stored line with
 * a NULL `ticketTypeId` (product line, or a type deleted under a live order)
 * can never match a requested ticket type, so it compares as `''`.
 */
function itemsSignature(items: Array<{ ticketTypeId: string | null; qty: number }>): string {
  return items
    .map((item) => [item.ticketTypeId ?? '', item.qty] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([ticketTypeId, qty]) => `${ticketTypeId}:${qty}`)
    .join(',');
}

interface GatewaySession {
  /** Preference / session id stored on `EventOrder.gatewayRef`. */
  ref: string;
  /** Where the buyer is redirected to pay. */
  url: string | null;
}

/**
 * Creates the checkout session with the ORGANIZER's credential.
 *
 * NOTE ON THE GATEWAY LIBRARIES: `createMercadoPagoPreference` /
 * `createStripeCheckoutSession` are the existing fee-domain libraries and are
 * reused verbatim (spec TIC-3 forbids modifying them), so their input field
 * names are fee-shaped — `feeId`/`memberId`/`clubSlug` carry EVENT values
 * here (order id, order id, event slug), which is exactly what the webhook
 * needs to resolve the order back (external_reference / metadata).
 *
 * NOTE ON `amount`: the Decimal total is converted to a JS number ONLY at
 * this call boundary because the untouched library signatures take `number`.
 * All money arithmetic up to this point is Decimal (design D7).
 */
async function createGatewaySession(input: {
  gateway: 'MERCADOPAGO' | 'STRIPE';
  orderId: string;
  eventSlug: string;
  total: Prisma.Decimal;
  buyerName: string;
  secret: string;
  /** One line per ticket type: the fee-domain default line must not appear. */
  lineItems?: PreferenceLineItem[];
}): Promise<GatewaySession> {
  const baseUrl = siteUrl();
  const eventUrl = `${baseUrl}/eventos/${input.eventSlug}`;

  if (input.gateway === 'STRIPE') {
    const session = await createStripeCheckoutSession({
      paymentId: input.orderId,
      feeId: input.orderId,
      memberId: input.orderId,
      amount: input.total.toNumber(),
      clubSlug: input.eventSlug,
      secretKey: input.secret,
      successUrl: `${eventUrl}?checkout=success&order=${input.orderId}`,
      // Must match one of the four banner values the public event page
      // accepts (tasks.md 4.9): success | cancel | failure | pending.
      cancelUrl: `${eventUrl}?checkout=cancel&order=${input.orderId}`,
    });
    return { ref: session.sessionId, url: session.url };
  }

  const preference = await createMercadoPagoPreference({
    paymentId: input.orderId,
    feeId: input.orderId,
    amount: input.total.toNumber(),
    memberName: input.buyerName,
    clubSlug: input.eventSlug,
    accessToken: input.secret,
    successUrl: `${eventUrl}?checkout=success&order=${input.orderId}`,
    failureUrl: `${eventUrl}?checkout=failure&order=${input.orderId}`,
    pendingUrl: `${eventUrl}?checkout=pending&order=${input.orderId}`,
    // The event slug identifies the organizer whose credential verifies this
    // notification — the events webhook never falls back to SiteConfig keys.
    notificationUrl: `${baseUrl}/api/webhooks/eventos/mercadopago?event_slug=${input.eventSlug}`,
    // Without this the buyer would be shown the fee-domain default line
    // ("Cuota mensual de la institución", quantity 1) on a ticket purchase.
    ...(input.lineItems === undefined ? {} : { items: input.lineItems }),
  });
  return { ref: preference.preferenceId, url: preference.initPoint ?? null };
}

export async function POST(request: NextRequest) {
  try {
    // Feature gate first: while `events_enabled` is off the subsystem looks
    // absent, so a public checkout is 404 — same as every other event route.
    await requireEventGate();

    const body = await request.json().catch(() => null);
    const parsed = CheckoutCreateSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const { event: eventRef, items, buyer, gateway, idempotencyKey } = parsed.data;

    // Resolve by id OR slug; the catalog addresses events by slug.
    const event = await prisma.event.findFirst({
      where: { OR: [{ id: eventRef }, { slug: eventRef }] },
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        organizerId: true,
        saleOpensAt: true,
        saleClosesAt: true,
      },
    });
    if (!event) {
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }

    if (event.status !== 'ON_SALE') {
      return apiError('Evento no disponible', 409, 'El evento no está en venta', 'EVENT_NOT_ON_SALE');
    }

    const now = new Date();
    if ((event.saleOpensAt && now < event.saleOpensAt) || (event.saleClosesAt && now > event.saleClosesAt)) {
      return apiError('Venta cerrada', 409, 'La venta de entradas no está abierta', 'EVENT_SALE_CLOSED');
    }

    // Every requested type must belong to THIS event: a foreign id is
    // reported as absent, never as "insufficient stock".
    const ticketTypes = await prisma.eventTicketType.findMany({
      where: { eventId: event.id, id: { in: items.map((item) => item.ticketTypeId) } },
      select: { id: true, name: true, price: true, perOrderLimit: true },
    });
    const typeById = new Map(ticketTypes.map((type) => [type.id, type]));
    if (typeById.size !== items.length) {
      return apiError('Entrada no encontrada', 404, 'Tipo de entrada inválido', 'TICKET_TYPE_NOT_FOUND');
    }

    // Per-order limit (spec TIC-1): a pure predicate answered BEFORE any
    // reservation, so the buyer gets 400 instead of a confusing 409.
    for (const item of items) {
      const type = typeById.get(item.ticketTypeId)!;
      if (!isWithinPerOrderLimit(type.perOrderLimit, item.qty)) {
        return apiError(
          'Límite por compra excedido',
          400,
          `"${type.name}" permite máximo ${type.perOrderLimit} unidades por compra`,
          'PER_ORDER_LIMIT'
        );
      }
    }

    // Organizer credentials BEFORE reserving: a misconfigured organizer must
    // never hold units. Reads `EventGatewayCredential` only — `SiteConfig`
    // gateway keys belong to the fee domain and are off limits here.
    const credentials = await getOrganizerGatewaySecrets(event.organizerId, gateway);
    if (!credentials?.secret) {
      return apiError(
        'Pago no disponible',
        409,
        'El organizador no tiene credenciales de este medio de pago configuradas',
        'GATEWAY_NOT_CONFIGURED'
      );
    }

    // Idempotent retry: a repeated checkout with the same key must not hold
    // the cap twice. A PENDING order gets a fresh gateway session for the
    // SAME row; a PAID or CANCELLED one is refused rather than re-charged.
    if (idempotencyKey) {
      const existing = await prisma.eventOrder.findUnique({
        where: { idempotencyKey },
        select: {
          id: true,
          status: true,
          eventId: true,
          total: true,
          buyerName: true,
          items: { select: { ticketTypeId: true, qty: true } },
        },
      });

      if (existing) {
        // Same key, DIFFERENT payload must never silently return the
        // original order (finding E): the event (id or slug, already
        // resolved) and the items, normalized as a sorted list of
        // `[ticketTypeId, qty]`, have to match the order on file.
        const payloadMatches =
          existing.eventId === event.id &&
          itemsSignature(existing.items) === itemsSignature(items);
        if (!payloadMatches || existing.status === 'CANCELLED') {
          return apiError(
            'Clave de idempotencia reutilizada',
            409,
            'Usá una clave nueva para iniciar otra compra',
            'IDEMPOTENCY_KEY_CONFLICT'
          );
        }
        if (existing.status === 'PAID') {
          return apiError('La orden ya está paga', 409, 'Order already paid', 'ORDER_ALREADY_PAID');
        }

        const session = await createGatewaySession({
          gateway,
          orderId: existing.id,
          eventSlug: event.slug,
          total: toDecimal(existing.total),
          buyerName: existing.buyerName ?? buyer?.name ?? 'Comprador de entradas',
          secret: credentials.secret,
        });
        await prisma.eventOrder.updateMany({
          where: { id: existing.id, status: 'PENDING' },
          data: { gatewayRef: session.ref },
        });

        return apiSuccess({
          data: {
            orderId: existing.id,
            status: 'PENDING',
            gateway,
            checkoutUrl: session.url,
            total: toDecimal(existing.total).toString(),
            duplicate: true,
          },
        });
      }
    }

    // Total computed in Decimal end to end (design D7): price comes from the
    // column as Decimal and is multiplied/summed with Decimal methods only.
    let total = new Prisma.Decimal(0);
    for (const item of items) {
      total = total.add(toDecimal(typeById.get(item.ticketTypeId)!.price).mul(item.qty));
    }

    // Reserve FIRST (design diagram 1) and insert the order in ONE
    // transaction: the guarded `updateMany ... remaining >= qty` inside
    // stock.ts IS the cap check — no arithmetic, no read-modify-write. A
    // zero-row match is the rejection (design D4).
    //
    // ONE TRANSACTION (finding D): the reservations and the `EventOrder`
    // insert commit or roll back together, so an insert failure can never
    // leave held units behind — the rollback is the compensation. The
    // gateway call below stays OUTSIDE the transaction: DB locks must never
    // be held across an HTTP call.
    let order: { id: string };
    try {
      const outcome = await prisma.$transaction(async (tx) => {
        const held: ReservedMove[] = [];
        for (const item of items) {
          const reservedOk = await reserve(tx.eventTicketType, {
            idColumn: 'id',
            id: item.ticketTypeId,
            qty: item.qty,
            guardColumn: 'remaining',
          });
          if (!reservedOk) {
            // No order row exists, so hand back what THIS attempt already
            // held and commit the net-zero result — the TTL sweep (4.8) only
            // ever sees orders, and there is none here.
            await releaseReservations(tx.eventTicketType, held, { orderId: null, items });
            return { kind: 'insufficient' as const };
          }
          held.push({ ticketTypeId: item.ticketTypeId, qty: item.qty });
        }

        // Insert `EventOrder` (PENDING, idempotencyKey @unique, total Decimal)
        // together with its items. A throw here rolls the reservations above
        // back with it — there is no order for the sweep to find.
        const created = await tx.eventOrder.create({
          data: {
            eventId: event.id,
            idempotencyKey: idempotencyKey ?? randomUUID(),
            status: 'PENDING',
            total,
            gateway,
            buyerName: buyer?.name ?? null,
            buyerEmail: buyer?.email ?? null,
            buyerPhone: buyer?.phone ?? null,
          },
        });
        await tx.eventOrderItem.createMany({
          data: items.map((item) => ({
            eventId: event.id,
            orderId: created.id,
            ticketTypeId: item.ticketTypeId,
            qty: item.qty,
            unitPrice: toDecimal(typeById.get(item.ticketTypeId)!.price),
          })),
        });
        return { kind: 'created' as const, order: created };
      });

      if (outcome.kind === 'insufficient') {
        return apiError('Entradas no disponibles', 409, 'Sin stock suficiente', 'TICKETS_UNAVAILABLE');
      }
      order = outcome.order;
    } catch (error) {
      // The transaction already rolled the reservations back automatically;
      // nothing to release here by hand.
      if (isUniqueViolation(error)) {
        return apiError(
          'Clave de idempotencia duplicada',
          409,
          'Another checkout with the same idempotency key just committed',
          'IDEMPOTENCY_KEY_CONFLICT'
        );
      }
      throw error;
    }

    // Gateway call: the ORDER ROW MUST NOT BE DELETED and its reservation is
    // NOT released here — an order that exists keeps its hold until the
    // gateway confirms it (webhook, task 4.4) or the lazy TTL sweep reclaims
    // it (task 4.8: `sweepExpiredPendingOrders`). A buyer retrying with the
    // same idempotencyKey revives this very order.
    try {
      const session = await createGatewaySession({
        gateway,
        orderId: order.id,
        eventSlug: event.slug,
        total,
        buyerName: buyer?.name ?? 'Comprador de entradas',
        secret: credentials.secret,
        lineItems: items.map((item) => {
          const type = typeById.get(item.ticketTypeId)!;
          return {
            id: item.ticketTypeId,
            title: type.name,
            description: event.name,
            quantity: item.qty,
            unitPrice: toDecimal(type.price).toNumber(),
          };
        }),
      });

      await prisma.eventOrder.updateMany({
        where: { id: order.id, status: 'PENDING' },
        data: { gatewayRef: session.ref },
      });

      return apiSuccess({
        data: {
          orderId: order.id,
          status: 'PENDING',
          gateway,
          checkoutUrl: session.url,
          total: total.toString(),
        },
      });
    } catch (error) {
      // Order stays PENDING (release owned by the 4.8 sweep, see above).
      console.error('event checkout gateway session failed', error);
      return apiError(
        'No se pudo iniciar el pago',
        502,
        'The gateway rejected the checkout session creation',
        'GATEWAY_ERROR'
      );
    }
  } catch (error) {
    // Gate-off must look like absence, not like an error (design D9).
    if (error instanceof EventAuthError) {
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }
    return apiDbError(error, 'Error al procesar la compra de entradas');
  }
}
