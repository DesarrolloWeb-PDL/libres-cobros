/**
 * Order confirmation and QR issuance (tasks 4.3/4.4; spec TIC-3, TIC-4,
 * design D3, D6, diagram 1).
 *
 * SHARED BY BOTH GATEWAY WEBHOOKS
 *
 * `confirmEventOrderPaid` is the single place where an `EventOrder` moves
 * TO `PAID`, so Mercado Pago and Stripe cannot diverge on idempotency rules:
 *
 * 1. The primary claim is a CONDITIONAL updateMany (`status: 'PENDING'`)
 *    inside one transaction. A gateway re-delivery of the same notification
 *    finds zero rows to claim, reports `already_paid`, and issues NOTHING —
 *    the DB serialises concurrent re-deliveries on the row lock, so exactly
 *    one delivery can ever win the claim (design D3: the database is the
 *    arbiter).
 * 2. Tickets are created only in the transaction that won a claim, so a
 *    second delivery can never insert a second set of `EventTicket` rows
 *    (`qrToken @unique` would reject it anyway).
 * 3. No `Payment`, `Fee`, `Commission` or `MonthlyClosing` row is created
 *    anywhere in this module — event money is `EventOrder` money only (D2).
 *
 * LATE PAYMENTS (approach B — captured money is never silently dropped)
 *
 * Stripe checkout sessions stay valid for 24 h and Mercado Pago async
 * methods (Rapipago/Boleto) settle days later — both far beyond the sweep's
 * 30-minute TTL (`order-sweep.ts`). A gateway capture can therefore arrive
 * for an order the sweep already moved `PENDING -> CANCELLED`. Answering
 * 409 there would strand the buyer's money with no tickets and no refund
 * path anywhere in the repo, so this module accepts BOTH paths:
 *
 * - `CANCELLED` order, stock re-acquirable: the sweep already released its
 *   hold, so the confirmation RE-RESERVES every ticket item through
 *   `src/lib/eventos/stock.ts` (guarded `updateMany`, never arithmetic —
 *   design D4) before issuing. On success the order becomes `PAID`, tickets
 *   are issued and the QR email goes out — identical to the PENDING path.
 * - `CANCELLED` order, some item CANNOT be re-reserved (someone else took
 *   the last unit): all-or-nothing. The taken reservations roll back with
 *   the transaction, ZERO tickets are issued, and the order STILL becomes
 *   `PAID` — the money was captured and must be acknowledged. The outcome
 *   is the explicit `paid_without_tickets`, never a 409 and never a silent
 *   swallow.
 *
 * MANUAL-HANDLING QUEUE
 *
 * A `PAID` order with NO `EventTicket` rows (and at least one ticket-type
 * item) is money captured without goods: it needs a human to restock or
 * refund. No schema field expresses this — the state is already
 * representable — so it is surfaced by the exported query helper
 * `findPaidOrdersWithoutTickets` for Phase 7/8 reporting (no UI here).
 * Cantina POS orders are excluded: they legitimately carry no tickets.
 *
 * IDEMPOTENCY OF THE LATE PATH
 *
 * Re-running this handler on the SAME notification is safe in both paths:
 * the late confirmation claims `CANCELLED -> PAID` with a second conditional
 * updateMany before issuing, and a loser of that race rolls its
 * reservations back and re-reads `PAID` (→ `already_paid`, zero tickets,
 * zero email). Once the order is `PAID`, every later delivery short-circuits
 * to `already_paid` before any reservation is attempted.
 *
 * EMAIL
 *
 * The QR is rendered with `qrcode` (already a dependency, same helper the
 * member payment-ticket page uses) and sent through `src/lib/email.ts`
 * (Resend). Sending uses the PLATFORM-level `SiteConfig` keys
 * (`resend_api_key` / `resend_from_email`), mirroring `saas-billing.ts`:
 * event organizers are not institutions, so club-scoped keys would not exist
 * for a standalone organizer. Email is attempted AFTER the transaction
 * commits and can never fail the confirmation — a paid order stays paid.
 * `paid_without_tickets` deliberately sends nothing (there is no QR to send).
 */

import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { prisma } from '@/lib/db';
import { sendEmail } from '@/lib/email';
import { signTicketToken } from '@/lib/eventos/qr';
import { reserve } from '@/lib/eventos/stock';
import { getPlatformSiteConfigValue } from '@/lib/site-config';

export type ConfirmOrderOutcome =
  | 'confirmed'
  | 'already_paid'
  | 'not_found'
  | 'wrong_event'
  | 'invalid_state'
  | 'paid_without_tickets';

export interface ConfirmOrderResult {
  outcome: ConfirmOrderOutcome;
  orderId: string;
  /** Tickets created by THIS call; 0 for every non-`confirmed` outcome. */
  ticketCount: number;
  buyerEmail: string | null;
  eventName: string | null;
  eventSlug: string | null;
}

/**
 * Thrown INSIDE the confirmation transaction to roll it back when a late
 * (`CANCELLED`) confirmation cannot re-acquire every ticket item. The
 * rollback returns every reservation taken so far — all-or-nothing — and
 * `confirmEventOrderPaid` converts it into the explicit
 * `paid_without_tickets` outcome instead of letting it reach the webhook.
 */
class LatePaymentRollback extends Error {
  constructor() {
    super('late payment could not re-acquire all ticket items');
    this.name = 'LatePaymentRollback';
  }
}

const EMPTY_RESULT = {
  ticketCount: 0,
  buyerEmail: null,
  eventName: null,
  eventSlug: null,
} as const;

/**
 * Confirms an order as paid and issues its tickets, idempotently, inside one
 * transaction. Accepts `PENDING` and — per approach B — `CANCELLED` orders,
 * because the gateway may capture the money long after the TTL sweep.
 *
 * `expectedEventId` scopes the confirmation to the event that owns the
 * webhook: an `external_reference` pointing at another event's order is
 * reported as `wrong_event` and changes nothing.
 */
export async function confirmEventOrderPaid(
  orderId: string,
  options: { expectedEventId?: string } = {}
): Promise<ConfirmOrderResult> {
  const { expectedEventId } = options;

  try {
    return await prisma.$transaction(async (tx) => {
      const order = await tx.eventOrder.findUnique({
        where: { id: orderId },
        select: {
          id: true,
          eventId: true,
          status: true,
          buyerEmail: true,
          items: { select: { ticketTypeId: true, qty: true } },
          event: { select: { name: true, slug: true } },
        },
      });

      if (!order) {
        return {
          outcome: 'not_found' as const,
          orderId,
          ...EMPTY_RESULT,
        };
      }

      if (expectedEventId && order.eventId !== expectedEventId) {
        return {
          outcome: 'wrong_event' as const,
          orderId,
          ...EMPTY_RESULT,
        };
      }

      // THE idempotent claim (design load-bearing constraint #3): only the
      // delivery that flips PENDING -> PAID gets to issue tickets. Byte-for-
      // byte the same claim as before — the PENDING path is untouched.
      const claimed = await tx.eventOrder.updateMany({
        where: { id: orderId, status: 'PENDING' },
        data: { status: 'PAID' },
      });

      if (claimed.count !== 1) {
        // Re-read inside the transaction: a concurrent delivery may have won
        // the claim between our read and our update.
        const current = await tx.eventOrder.findUnique({
          where: { id: orderId },
          select: { status: true },
        });

        if (current?.status === 'CANCELLED') {
          // LATE PAYMENT (approach B): the sweep released this order's hold,
          // so the stock must be re-acquired before a single ticket exists.
          // ALL items or nothing: a partial re-reservation rolls back with
          // this transaction, so no partial ticket set can ever be issued.
          for (const item of order.items) {
            if (!item.ticketTypeId) continue;
            const reAcquired = await reserve(tx.eventTicketType, {
              idColumn: 'id',
              id: item.ticketTypeId,
              qty: item.qty,
              guardColumn: 'remaining',
            });
            if (!reAcquired) throw new LatePaymentRollback();
          }

          // Second conditional claim: only the winner of CANCELLED -> PAID
          // issues; a concurrent re-delivery that won first must find its own
          // tickets already committed, so this loser rolls its reservations
          // back and reports `already_paid`.
          const lateClaimed = await tx.eventOrder.updateMany({
            where: { id: orderId, status: 'CANCELLED' },
            data: { status: 'PAID' },
          });
          if (lateClaimed.count !== 1) throw new LatePaymentRollback();
          // Fall through: issuance below is IDENTICAL to the PENDING path.
        } else {
          const outcome: ConfirmOrderOutcome =
            current?.status === 'PAID' ? 'already_paid' : 'invalid_state';
          return {
            outcome,
            orderId,
            ...EMPTY_RESULT,
          };
        }
      }

      // Ticket ids are generated here because the signed payload needs the id
      // BEFORE the row exists (`qrToken` is an insert column). The nonce keeps
      // every token unique even for identical payloads.
      const ticketRows: Array<{
        id: string;
        eventId: string;
        orderId: string;
        ticketTypeId: string;
        qrToken: string;
      }> = [];

      for (const item of order.items) {
        if (!item.ticketTypeId) continue;
        for (let i = 0; i < item.qty; i++) {
          const ticketId = randomUUID();
          ticketRows.push({
            id: ticketId,
            eventId: order.eventId,
            orderId: order.id,
            ticketTypeId: item.ticketTypeId,
            // Payload is EXACTLY {ticketId, eventId, nonce} — no buyer PII (D6).
            qrToken: signTicketToken({
              ticketId,
              eventId: order.eventId,
              nonce: randomUUID(),
            }),
          });
        }
      }

      if (ticketRows.length > 0) {
        await tx.eventTicket.createMany({ data: ticketRows });
      }

      return {
        outcome: 'confirmed' as const,
        orderId,
        ticketCount: ticketRows.length,
        buyerEmail: order.buyerEmail,
        eventName: order.event.name,
        eventSlug: order.event.slug,
      };
    });
  } catch (error) {
    if (error instanceof LatePaymentRollback) {
      // The transaction rolled back: every reservation taken in it is gone
      // and the order is (still) CANCELLED. The captured money must be
      // acknowledged anyway — see the file header.
      return completeLatePaymentWithoutTickets(orderId);
    }
    throw error;
  }
}

/**
 * Moves a `CANCELLED` order to `PAID` with ZERO tickets after its
 * confirmation transaction rolled back (stock no longer re-acquirable, or a
 * concurrent delivery won while we rolled back). Runs OUTSIDE the failed
 * transaction, so it only ever flips the status — never stock, never tickets.
 */
async function completeLatePaymentWithoutTickets(
  orderId: string
): Promise<ConfirmOrderResult> {
  const order = await prisma.eventOrder.findUnique({
    where: { id: orderId },
    select: {
      status: true,
      buyerEmail: true,
      event: { select: { name: true, slug: true } },
    },
  });

  if (!order) {
    return { outcome: 'not_found', orderId, ...EMPTY_RESULT };
  }

  // A concurrent re-delivery completed the order while we rolled back: its
  // tickets and email are authoritative — report it, add nothing.
  if (order.status === 'PAID') {
    return { outcome: 'already_paid', orderId, ...EMPTY_RESULT };
  }

  const claimed = await prisma.eventOrder.updateMany({
    where: { id: orderId, status: 'CANCELLED' },
    data: { status: 'PAID' },
  });

  if (claimed.count !== 1) {
    const current = await prisma.eventOrder.findUnique({
      where: { id: orderId },
      select: { status: true },
    });
    return current?.status === 'PAID'
      ? { outcome: 'already_paid', orderId, ...EMPTY_RESULT }
      : { outcome: 'invalid_state', orderId, ...EMPTY_RESULT };
  }

  // EXPLICIT manual-handling marker: PAID, zero tickets, no email. Query it
  // with `findPaidOrdersWithoutTickets`.
  return {
    outcome: 'paid_without_tickets',
    orderId,
    ticketCount: 0,
    buyerEmail: order.buyerEmail,
    eventName: order.event.name,
    eventSlug: order.event.slug,
  };
}

/**
 * MANUAL-HANDLING QUEUE: every `PAID` order that holds at least one
 * ticket-type item but has produced no `EventTicket` rows — i.e. money
 * captured for tickets that were never issued (the late-payment stock
 * failure above). Product-only (cantina POS) orders are excluded because
 * they legitimately carry no tickets.
 *
 * Read-only by design: Phase 7/8 reporting surfaces this queue for a human
 * to restock/refund; nothing here mutates the order.
 */
export async function findPaidOrdersWithoutTickets(): Promise<
  Array<{
    id: string;
    eventId: string;
    buyerEmail: string | null;
    status: string;
    createdAt: Date;
    event: { name: string; slug: string };
  }>
> {
  return prisma.eventOrder.findMany({
    where: {
      status: 'PAID',
      items: { some: { ticketTypeId: { not: null } } },
      tickets: { none: {} },
    },
    select: {
      id: true,
      eventId: true,
      buyerEmail: true,
      status: true,
      createdAt: true,
      event: { select: { name: true, slug: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
}

/**
 * Emails the issued QR(s) to the buyer. Resolves `true` only when Resend
 * accepted the message; every failure (missing configuration, missing buyer
 * email, transport error) resolves `false` — the caller has already
 * committed the confirmation and must not turn a delivery problem into a
 * webhook error the gateway would re-deliver forever.
 *
 * Only the `confirmed` outcome has tickets to send: `paid_without_tickets`
 * returns `false` immediately (there is no QR, and the order sits in the
 * manual-handling queue).
 */
export async function emailEventTicketQr(result: ConfirmOrderResult): Promise<boolean> {
  if (result.outcome !== 'confirmed' || !result.buyerEmail) return false;

  try {
    const [apiKey, fromEmail] = await Promise.all([
      getPlatformSiteConfigValue('resend_api_key'),
      getPlatformSiteConfigValue('resend_from_email'),
    ]);

    if (!apiKey || !fromEmail) return false;

    // Re-read the issued tokens: they were generated inside the winning
    // transaction and are the authoritative rows.
    const tickets = await prisma.eventTicket.findMany({
      where: { orderId: result.orderId },
      select: { qrToken: true },
      orderBy: { createdAt: 'asc' },
    });
    if (tickets.length === 0) return false;

    const qrBlocks = await Promise.all(
      tickets.map(async (ticket) => {
        const dataUrl = await QRCode.toDataURL(ticket.qrToken, { margin: 1, width: 240 });
        return `
          <div style="text-align:center; padding:12px 0;">
            <img src="${dataUrl}" alt="QR de entrada" width="240" height="240" style="display:block; margin:0 auto;" />
            <p style="font-family:monospace; font-size:11px; color:#6b7280; word-break:break-all; margin:8px 0 0;">${ticket.qrToken}</p>
          </div>`;
      })
    );

    const eventName = result.eventName ?? 'tu evento';
    const subject = `Tus entradas para ${eventName}`;
    const html = `
      <div style="font-family: Arial, Helvetica, sans-serif; max-width: 480px; margin: 0 auto; background-color: #111827; border-radius: 12px; overflow: hidden;">
        <div style="padding: 32px;">
          <h1 style="color: #f9fafb; font-size: 20px; font-weight: 600; margin: 0 0 16px;">¡Compra confirmada!</h1>
          <p style="color: #d1d5db; font-size: 15px; margin: 0 0 8px;">Tu pago para <strong>${eventName}</strong> fue confirmado. Estas son tus entradas:</p>
          ${qrBlocks.join('')}
          <p style="color: #d1d5db; font-size: 15px; margin: 16px 0 0;">Presentá cada QR en la entrada del evento. Cada código es de un solo uso.</p>
        </div>
        <div style="padding: 0 32px 24px;">
          <p style="color: #6b7280; font-size: 12px; margin: 0;">Este es un email automático de confirmación de tu compra.</p>
        </div>
      </div>`;

    await sendEmail(apiKey, fromEmail, result.buyerEmail, subject, html);
    return true;
  } catch (error) {
    // Never let a delivery problem bubble into the webhook response: the
    // order is already PAID and tickets already exist.
    console.error('event ticket email failed', error);
    return false;
  }
}
