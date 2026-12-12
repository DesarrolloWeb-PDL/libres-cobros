import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireOwnedEvent } from '@/lib/eventos/guard';
import { LifecycleError, transitionEvent } from '@/lib/eventos/lifecycle';
import {
  QUOTE_ERROR_TEXT,
  SettlementError,
  computeSettlementTotals,
  lockEventRow,
} from '@/lib/eventos/settlement';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/**
 * Event settlement — `POST /api/eventos/[id]/settlement`
 * (task 7.1 / spec `event-settlement` "Settlement runs per closed event" /
 * design sequence diagram 5).
 *
 * | Question                          | Decided by                                  |
 * |-----------------------------------|---------------------------------------------|
 * | Subsystem enabled / who / which event | `requireOwnedEvent` — the SAME guard as every sibling `/api/eventos/[id]` route: gate off or unknown/foreign event => PLAIN 404, no session => 401, missing/foreign organizer => 403 |
 * | May the event settle?             | its status MUST be `CLOSED` (409, nothing written); `transitionEvent` is the ONLY path to `SETTLED` and it accepts `CLOSED → SETTLED` from no other state |
 * | Any open till?                    | ANY `EventCashSession` with `status = 'OPEN'` for this event blocks settlement (409) until every session is closed |
 * | Already settled?                  | the existing `EventSettlement` read plus, under a race, the `eventId @unique` constraint (P2002 => the same 409): settlement is idempotent |
 * | What is written?                  | ONE `prisma.$transaction`: compute the totals from THIS event's records only → insert `EventSettlement` → `transitionEvent(eventId, 'SETTLED', tx)` |
 *
 * A failed transition (concurrent status change) rolls the insert back, so
 * there is never a settlement row without the `SETTLED` status nor a
 * `SETTLED` status without the row. The response is the settlement report —
 * totals exist only here, never in the recurring reporting surfaces — and
 * carries no buyer PII (design D6).
 */

/** Prisma unique-constraint violation: `eventId @unique` is the arbiter. */
function isUniqueConstraintViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return (error as { code?: string }).code === 'P2002';
}

export async function POST(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { status: true });
    const eventId = event.id as string;

    // (1) Only a CLOSED event may settle (spec "Settlement before closing
    //     rejected"). Every rejection below answers BEFORE any write.
    if (event.status !== 'CLOSED') {
      return apiError(
        'Evento no cerrado',
        409,
        'La liquidación solo puede ejecutarse sobre un evento cerrado',
        'EVENT_NOT_CLOSED'
      );
    }

    // (2) Any OPEN cash session blocks settlement until it is closed
    //     (spec "Open session blocks settlement").
    const openSession = await prisma.eventCashSession.findFirst({
      where: { eventId, status: 'OPEN' },
      select: { id: true },
    });
    if (openSession) {
      return apiError(
        'Liquidación bloqueada',
        409,
        'La liquidación está bloqueada hasta cerrar todas las sesiones de caja',
        'OPEN_CASH_SESSION'
      );
    }

    // (3) One settlement per event (`eventId @unique`, design load-bearing
    //     constraint 5). The read is the fast path for a repeated request;
    //     the INSERT inside the transaction is the arbiter under a race —
    //     P2002 maps to the very same 409 below.
    const existing = await prisma.eventSettlement.findUnique({
      where: { eventId },
      select: { id: true },
    });
    if (existing) {
      return apiError(
        'Evento ya liquidado',
        409,
        'Este evento ya tiene una liquidación registrada',
        'SETTLEMENT_ALREADY_EXISTS'
      );
    }

    // (4) ONE transaction (design sequence diagram 5): compute every total
    //     from this event's records, insert the report, then the conditional
    //     CLOSED → SETTLED transition. A throw anywhere — including the
    //     transition racing a concurrent status change — rolls the whole
    //     thing back.
    const settlement = await prisma.$transaction(async (tx) => {
      // D5 event-row lock — the FIRST statement of the transaction, before
      // any flag, quote, or total read: settlement serializes against
      // concurrent quote `PUT`s on the event row (design sequence diagrams
      // 2–3). Nothing in `computeSettlementTotals` reads the quote before
      // this lock is held.
      await lockEventRow(tx, eventId);
      const totals = await computeSettlementTotals(tx, eventId);

      const created = await tx.eventSettlement.create({
        data: { eventId, ...totals },
        select: {
          id: true,
          eventId: true,
          ticketsIssued: true,
          ticketsRedeemed: true,
          ticketsUnredeemed: true,
          soldQty: true,
          deliveredQty: true,
          countedCash: true,
          recordedPosSales: true,
          cashDiff: true,
          revenue: true,
          platformFee: true,
          computedAt: true,
        },
      });

      // The generic TransitionSchema deliberately EXCLUDES `SETTLED`, so this
      // endpoint owns CLOSED → SETTLED: reuse the lifecycle helper (its
      // conditional updateMany is the concurrency guard), never a hand-rolled
      // status write. The transaction client satisfies every member the
      // helper reads (`event.findUnique` / `event.updateMany`).
      await transitionEvent(eventId, 'SETTLED', tx as unknown as typeof prisma);

      return created;
    });

    return apiSuccess({
      data: {
        ...settlement,
        // Explicit sold-vs-delivered difference (spec "Stock sold versus
        // delivered"): `EventSettlement` stores both quantities side by side
        // — no schema column for the delta — so the report states it.
        stockDiff: settlement.soldQty - settlement.deliveredQty,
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
      // 404 — gate off or unknown/foreign event: PLAIN body, never
      // `error.message` and never a gate-specific code (design D9).
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }
    if (error instanceof SettlementError) {
      // Quote errors (design D8) carry their own 409s — they must never fall
      // through to the CONTRACT_INVALID text (the PR2 leftover this fixes).
      if (error.code === 'QUOTE_MISSING' || error.code === 'QUOTE_INVALID') {
        const text = QUOTE_ERROR_TEXT[error.code];
        return apiError(text.title, 409, text.message, error.code);
      }
      return error.code === 'CONTRACT_MISSING'
        ? apiError(
            'Contrato faltante',
            409,
            'El evento no tiene contrato de plataforma para calcular la comisión',
            'CONTRACT_MISSING'
          )
        : apiError(
            'Contrato inválido',
            409,
            'El contrato no define los importes requeridos para su modo de comisión',
            'CONTRACT_INVALID'
          );
    }
    if (error instanceof LifecycleError) {
      return error.code === 'EVENT_NOT_FOUND'
        ? apiError('Not found', 404, 'Not found', 'NOT_FOUND')
        : apiError('Transición no válida', 409, error.message, error.code);
    }
    if (isUniqueConstraintViolation(error)) {
      // Lost the race on `eventId @unique`: a concurrent settlement landed
      // first — exactly the answer the pre-read in guard (3) gives.
      return apiError(
        'Evento ya liquidado',
        409,
        'Este evento ya tiene una liquidación registrada',
        'SETTLEMENT_ALREADY_EXISTS'
      );
    }
    return apiDbError(error, 'Settlement failed');
  }
}
