/**
 * Order confirmation and QR issuance (tasks 4.3/4.4; spec TIC-3, TIC-4,
 * design D3, D6, diagram 1).
 *
 * SHARED BY BOTH GATEWAY WEBHOOKS
 *
 * `confirmEventOrderPaid` is the single place where an `EventOrder` moves
 * `PENDING -> PAID`, so Mercado Pago and Stripe cannot diverge on
 * idempotency rules:
 *
 * 1. The claim is a CONDITIONAL updateMany (`status: 'PENDING'`) inside one
 *    transaction. A gateway re-delivery of the same notification finds zero
 *    rows to claim, reports `already_paid`, and issues NOTHING — the DB
 *    serialises concurrent re-deliveries on the row lock, so exactly one
 *    delivery can ever win the claim (design D3: the database is the arbiter).
 * 2. Tickets are created only in the transaction that won the claim, so a
 *    second delivery can never insert a second set of `EventTicket` rows
 *    (`qrToken @unique` would reject it anyway).
 * 3. No `Payment`, `Fee`, `Commission` or `MonthlyClosing` row is created
 *    anywhere in this module — event money is `EventOrder` money only (D2).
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
 */

import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { prisma } from '@/lib/db';
import { sendEmail } from '@/lib/email';
import { signTicketToken } from '@/lib/eventos/qr';
import { getPlatformSiteConfigValue } from '@/lib/site-config';

export type ConfirmOrderOutcome =
  | 'confirmed'
  | 'already_paid'
  | 'not_found'
  | 'wrong_event'
  | 'invalid_state';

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
 * Confirms an order as paid and issues its tickets, idempotently, inside one
 * transaction.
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

  return prisma.$transaction(async (tx) => {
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
        ticketCount: 0,
        buyerEmail: null,
        eventName: null,
        eventSlug: null,
      };
    }

    if (expectedEventId && order.eventId !== expectedEventId) {
      return {
        outcome: 'wrong_event' as const,
        orderId,
        ticketCount: 0,
        buyerEmail: null,
        eventName: null,
        eventSlug: null,
      };
    }

    // THE idempotent claim (design load-bearing constraint #3): only the
    // delivery that flips PENDING -> PAID gets to issue tickets.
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
      const outcome: ConfirmOrderOutcome =
        current?.status === 'PAID' ? 'already_paid' : 'invalid_state';
      return {
        outcome,
        orderId,
        ticketCount: 0,
        buyerEmail: null,
        eventName: null,
        eventSlug: null,
      };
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
}

/**
 * Emails the issued QR(s) to the buyer. Resolves `true` only when Resend
 * accepted the message; every failure (missing configuration, missing buyer
 * email, transport error) resolves `false` — the caller has already
 * committed the confirmation and must not turn a delivery problem into a
 * webhook error the gateway would re-deliver forever.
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
