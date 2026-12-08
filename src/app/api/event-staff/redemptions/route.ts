import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireEventGate, requireEventStaff } from '@/lib/eventos/guard';
import { verifyTicketToken } from '@/lib/eventos/qr';
import { RedemptionCreateSchema, validationDetail } from '@/types/eventos';

export const dynamic = 'force-dynamic';

/**
 * Door redemption — `POST /api/event-staff/redemptions`
 * (tasks 4.6 + 4.7 / specs TIC-5 + TIC-6 / design D3 + diagram 2).
 *
 * WHAT DECIDES WHAT
 *
 * | Question                          | Decided by                                  |
 * |-----------------------------------|---------------------------------------------|
 * | Subsystem enabled?                | `requireEventGate` FIRST; off => plain 404 (D9) |
 * | Who is scanning?                  | `requireEventStaff(..., 'PUERTA')` — the door role only |
 * | Is the QR genuine?                | `verifyTicketToken` HMAC (D6); no write on failure |
 * | May this event redeem right now?  | status + `redeemOpensAt`/`redeemClosesAt` read (task 4.7) |
 * | Was this token already redeemed?  | ONLY the `@@unique([token, kind])` constraint (D3) |
 *
 * REDEEMABLE STATUS = `ON_SALE` ONLY
 *
 * | Status    | Redeemable | Why                                                        |
 * |-----------|-----------|-------------------------------------------------------------|
 * | DRAFT     | no        | pre-publication; no sale can exist, nothing to scan         |
 * | PUBLISHED | no        | published but not selling yet — checkout requires ON_SALE   |
 * | ON_SALE   | yes       | the only state where tickets exist AND the event is live    |
 * | CLOSED    | no        | TIC-6 "scan after event closed" must be rejected            |
 * | SETTLED   | no        | terminal state; the audit trail is frozen                   |
 *
 * Justification from the specs: checkout issues tickets only while the event
 * is `ON_SALE` (`public/checkout` rejects any other state), so `ON_SALE` is
 * the only state in which a legitimate scan can exist; TIC-6 requires an
 * event "in a state where redemption is no longer allowed" to reject, which
 * pins `CLOSED` (and `SETTLED`) out. `DRAFT`/`PUBLISHED` predate any sale.
 * Time-of-day control lives entirely in the window below, not in the status.
 *
 * WINDOW SEMANTICS (inclusive bounds, nullable sides)
 *
 * - `redeemOpensAt` set and `now < redeemOpensAt`  -> reject (not open yet).
 * - `redeemClosesAt` set and `now > redeemClosesAt` -> reject (closed).
 * - `null` on either side means that bound does not exist.
 *
 * NON-AUTHORITATIVE READS (design D3 — read this before adding a pre-check)
 *
 * The eligibility reads above (event state, window, ticket existence) happen
 * BEFORE the insert and are UX/spec validations only. They are NOT the
 * defense against double use: this file deliberately contains NO
 * "already redeemed?" check. Correctness rests solely on the insert hitting
 * `@@unique([token, kind])`:
 *
 *   - a duplicate insert raises Prisma `P2002`;
 *   - the transaction rolls back, so a failed scan leaves NO row;
 *   - the route maps it to 409 `ALREADY_REDEEMED`.
 *
 * If anyone ever adds an existence/already-redeemed read here, it MUST be
 * documented as non-authoritative UX: it may produce a friendlier message
 * earlier, but it may never be relied upon for correctness — two doors
 * scanning at the same instant both pass any application-level read.
 *
 * RESPONSE CARRIES NO BUYER PII: only `eventId`, `ticketId`, `kind` and
 * `redeemedAt` (design D6/TIC-4: no name, email, document or phone anywhere
 * in the redemption flow).
 */

/** Event states in which a door may redeem (decision table above). */
const REDEEMABLE_STATUSES: readonly string[] = ['ON_SALE'];

/** Plain 404: never echo `error.message` or a gate-specific code (design D9). */
function notFound() {
  return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
}

/** Prisma unique-constraint violation — the arbiter reporting back (D3). */
function isUniqueConstraintViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return (error as { code?: string }).code === 'P2002';
}

/**
 * Record an `ENTRY` redemption for a scanned ticket.
 *
 * Order is fixed by the tasks: gate first (404 when off), then staff auth,
 * then token verification, then the task-4.7 state/window validation, and
 * only then the task-4.6 transactional insert that the database arbitrates.
 * Every rejection above the insert answers with NO `EventRedemption` write.
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Gate FIRST: with `events_enabled` off the endpoint answers 404,
    //    indistinguishable from a missing route (design D9).
    await requireEventGate();

    const body = await request.json().catch(() => null);
    const parsed = RedemptionCreateSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }
    const { eventId, token } = parsed.data;

    // 2. Door role only. The guard re-checks the gate, matches the session's
    //    event to this request, and revalidates the assignment row on every
    //    request (specs STA-3 / STA-4).
    const staff = await requireEventStaff(request, eventId, 'PUERTA');

    // 3. Genuine token or NO write at all (TIC-4 "Tampered token rejected").
    //    A validly signed token minted for ANOTHER event is equally invalid
    //    at this door.
    const payload = verifyTicketToken(token);
    if (!payload || payload.eventId !== eventId) {
      return apiError('Token inválido', 400, 'Token inválido o de otro evento', 'INVALID_TOKEN');
    }

    // 4. Task 4.7 — validate event state and window BEFORE inserting; every
    //    rejection below leaves no redemption row (TIC-6).
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { status: true, redeemOpensAt: true, redeemClosesAt: true },
    });
    if (!event) return notFound();

    if (!REDEEMABLE_STATUSES.includes(event.status)) {
      return apiError(
        'Evento no habilitado para canje',
        409,
        `Estado actual: ${event.status}`,
        'EVENT_NOT_REDEEMABLE'
      );
    }

    const now = Date.now();
    if (event.redeemOpensAt && now < event.redeemOpensAt.getTime()) {
      return apiError(
        'Canje aún no habilitado',
        409,
        'La ventana de canje todavía no abrió',
        'REDEMPTION_WINDOW_NOT_OPEN'
      );
    }
    if (event.redeemClosesAt && now > event.redeemClosesAt.getTime()) {
      return apiError(
        'Canje fuera de ventana',
        409,
        'La ventana de canje cerró',
        'REDEMPTION_WINDOW_CLOSED'
      );
    }

    // Ticket existence — NON-AUTHORITATIVE UX (header): it turns a
    // signed-but-unknown token into a clear 400 before any write, but it
    // decides nothing about double use. Design diagram 2 reads
    // `EventTicket` + `Event` before the insert.
    const ticket = await prisma.eventTicket.findUnique({
      where: { qrToken: token },
      select: { id: true },
    });
    if (!ticket || ticket.id !== payload.ticketId) {
      return apiError(
        'Token inválido',
        400,
        'El código no corresponde a una entrada emitida',
        'INVALID_TOKEN'
      );
    }

    // 5. Task 4.6 — the INSERT is the arbiter (design D3): one transaction,
    //    `@@unique([token, kind])` decides. A duplicate raises P2002, the
    //    transaction rolls back (no row survives) and the catch below
    //    answers 409.
    const redemption = await prisma.$transaction((tx) =>
      tx.eventRedemption.create({
        data: { token, kind: 'ENTRY', eventId, staffId: staff.staffId },
        select: { id: true, createdAt: true },
      })
    );

    // Enough for the operator to confirm the scan; no buyer data (D6).
    return apiSuccess({
      data: {
        eventId,
        ticketId: payload.ticketId,
        kind: 'ENTRY' as const,
        redeemedAt: redemption.createdAt,
      },
    });
  } catch (error) {
    if (error instanceof EventAuthError) {
      if (error.status === 401) {
        return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
      }
      if (error.status === 403) {
        return apiError('Forbidden', 403, 'Forbidden for this event or role', 'FORBIDDEN');
      }
      // 404 — gate off or unknown event: PLAIN body, never `error.message`
      // and never a gate-specific code (design D9).
      return notFound();
    }
    if (isUniqueConstraintViolation(error)) {
      // The constraint failed AFTER the rollback: no row was written, and
      // this is the only path to "already redeemed" in this file.
      return apiError(
        'Entrada ya canjeada',
        409,
        'Este código ya tiene un canje ENTRY registrado',
        'ALREADY_REDEEMED'
      );
    }
    return apiDbError(error, 'Redemption failed');
  }
}
