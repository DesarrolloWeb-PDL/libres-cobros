import { NextRequest } from 'next/server';
import type { Prisma } from '@prisma/client';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireOwnedEvent } from '@/lib/eventos/guard';
import { lockEventRow } from '@/lib/eventos/settlement';
import { QuoteUpsertSchema, validationDetail } from '@/types/eventos';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/**
 * Maps the guard's error contract onto the HTTP response — byte-for-byte
 * the contract route's mapper (design D6/D8): 401 -> `UNAUTHORIZED`,
 * 403 -> `FORBIDDEN`, anything else (gate off or an unknown/foreign event)
 * -> a PLAIN 404 that never echoes `error.message`.
 */
function authError(error: EventAuthError) {
  if (error.status === 401) {
    return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
  }
  if (error.status === 403) {
    return apiError('Forbidden', 403, 'Forbidden for this event or role', 'FORBIDDEN');
  }
  return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
}

/** The quote with its lines in deterministic order (design D6). */
const QUOTE_INCLUDE: Prisma.EventQuoteInclude = {
  lines: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
};

/**
 * Read the ONE quote of this event (`EventQuote.eventId @unique`) with its
 * lines ordered by `createdAt` then `id`. An absent quote answers
 * `200 { data: null }` — exactly like the contract route's absent contract,
 * NOT an error (spec EMG-9), so reading before the first save is normal.
 */
export async function GET(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const quote = await prisma.eventQuote.findUnique({
      where: { eventId: event.id as string },
      include: QUOTE_INCLUDE,
    });

    return apiSuccess({ data: quote ?? null });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    return apiDbError(error, 'Quote read failed');
  }
}

/**
 * Replace the ONE quote of this event (task 3.2 / design D5/D6):
 *
 * 1. guard + lifecycle check — once the event is `SETTLED` the quote is
 *    locked: 409 `QUOTE_LOCKED` with the D8 Spanish text and NOTHING is
 *    written, so a settled `EventSettlement.platformFee` can never drift;
 * 2. `QuoteUpsertSchema.safeParse` — 400 `VALIDATION_ERROR` with Spanish
 *    `validationDetail`; any posted `total`/`lineTotal` was already stripped
 *    by the schema (design D2 — no client total is ever trusted);
 * 3. ONE transaction whose FIRST statement is `lockEventRow` — the same D5
 *    event-row lock settlement takes first on its side, so a concurrent
 *    settlement and this edit serialize on the event row;
 * 4. replace-all — upsert the quote row (`eventId @unique`), delete every
 *    existing line, create exactly the posted lines, then read the result
 *    back: the stored set is always the posted set and the response echoes
 *    stored rows only.
 *
 * `EventSettlement` is never touched, and the pricing flag is never read:
 * the endpoint is live in BOTH flag states so operators can pre-enter
 * "Presupuesto por evento" quotes before the flag is enabled (design D4).
 */
/** Shared 409 payload for quote edits once the event is `SETTLED` (design D8). */
function quoteLocked() {
  return apiError(
    'Presupuesto bloqueado',
    409,
    'El presupuesto no puede modificarse porque el evento ya está liquidado',
    'QUOTE_LOCKED'
  );
}

/**
 * Thrown inside the PUT transaction when the event turns out to be `SETTLED`
 * under the row lock (the pre-lock guard read cannot see that state).
 */
class QuoteLockedError extends Error {}

export async function PUT(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { status: true });
    const eventId = event.id as string;

    // QUOTE_LOCKED (design D8): rejected BEFORE validation and before any
    // write — a settled event's quote stays exactly as settlement read it.
    if (event.status === 'SETTLED') {
      return quoteLocked();
    }

    const body = await request.json().catch(() => null);
    const parsed = QuoteUpsertSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const lines = parsed.data.lines;

    const quote = await prisma.$transaction(async (tx) => {
      // D5 event-row lock — the FIRST statement of the transaction, before
      // the quote row is read or written: quote edits and settlement
      // contend on the SAME event row (design sequence diagram 4).
      await lockEventRow(tx, eventId);

      // PRG-6 / SET-9 (design D5): the guard read above happened BEFORE the
      // lock, so a concurrent settlement can win the race in between. Re-read
      // the lifecycle status UNDER the lock: once the event is `SETTLED` its
      // quote is locked and this transaction must write nothing.
      const fresh = await tx.event.findUnique({
        where: { id: eventId },
        select: { status: true },
      });
      if (fresh?.status === 'SETTLED') {
        throw new QuoteLockedError();
      }

      const row = await tx.eventQuote.upsert({
        where: { eventId },
        update: {},
        create: { eventId },
        select: { id: true },
      });

      // Replace-all (design D6): the stored line set equals the posted set,
      // so a removed line cannot survive a re-save; the cascade on
      // `EventQuoteLine.quote` keeps the delete from orphaning anything.
      await tx.eventQuoteLine.deleteMany({ where: { quoteId: row.id } });
      await tx.eventQuoteLine.createMany({
        data: lines.map((line) => ({
          quoteId: row.id,
          kind: line.kind,
          description: line.description ?? '',
          quantity: line.quantity,
          unitAmount: line.unitAmount,
        })),
      });

      return tx.eventQuote.findUnique({
        where: { eventId },
        include: QUOTE_INCLUDE,
      });
    });

    // The response is the stored row read back inside the transaction: no
    // client total is echoed, because none was ever persisted (design D2).
    return apiSuccess({ data: quote });
  } catch (error) {
    if (error instanceof QuoteLockedError) return quoteLocked();
    if (error instanceof EventAuthError) return authError(error);
    return apiDbError(error, 'Quote save failed');
  }
}
