import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireEventGate, requireEventStaff } from '@/lib/eventos/guard';
import { validationDetail } from '@/types/eventos';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

/**
 * Cash session lifecycle (task 6.5 / spec "Shift and cash session lifecycle"
 * / design diagram 5).
 *
 * | Question                          | Decided by                                  |
 * |-----------------------------------|---------------------------------------------|
 * | Subsystem enabled?                | `requireEventGate` FIRST; off => plain 404 (D9) |
 * | Who is operating?                 | `requireEventStaff(..., 'CAJA')` — CAJA only; `PUERTA` and `CANTINA` answer 403 |
 * | Which event / staff member?       | the STAFF SESSION (`staff.eventId`, `staff.staffId`) — never the payload |
 * | Only one open session per pair?   | the partial unique index `EventCashSession_one_open_per_staff_event` (raw SQL) |
 * | Is this session still open?       | the `status: 'OPEN'` guard in the update WHERE |
 *
 * SESSIONS NEVER SPAN EVENTS
 *
 * The guard already requires the session's event to equal the request's
 * event on every call (the redemptions route's mismatch => 403), and every
 * row query below additionally carries `eventId + staffId` from that same
 * session — so a session opened for event A can neither be read nor mutated
 * through an event B request, and event A's staff can never reach event B's
 * rows. A foreign session is reported as ABSENT (plain 404), matching the
 * guard's convention of not disclosing that something exists elsewhere.
 */

/**
 * Prisma unique-constraint violation — here the arbiter is the partial
 * unique index (raw SQL migration; `prisma migrate dev` proposes to drop it:
 * never accept that drop). PostgreSQL reports 23505, Prisma surfaces P2002.
 */
function isUniqueConstraintViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return (error as { code?: string }).code === 'P2002';
}

/** Plain 404: never echo `error.message` or a gate-specific code (design D9). */
function notFound() {
  return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
}

/** Maps the guard's contract: 401 / 403 / everything else => plain 404. */
function authError(error: EventAuthError) {
  if (error.status === 401) {
    return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
  }
  if (error.status === 403) {
    return apiError('Forbidden', 403, 'Forbidden for this event or role', 'FORBIDDEN');
  }
  return notFound();
}

const CashSessionOpenSchema = z.object({
  eventId: z.string().min(1, 'Evento requerido'),
  openingCash: z.number().min(0, 'Efectivo inicial inválido'),
});

const CashSessionCloseSchema = z.object({
  eventId: z.string().min(1, 'Evento requerido'),
  closingCount: z.number().min(0, 'Efectivo contado inválido'),
});

/**
 * Open a cash session: `POST /api/event-staff/cash-sessions`.
 *
 * Order is fixed by the tasks: gate first (404 when off), then validation,
 * then the CAJA-only staff guard. The insert binds `eventId` and `staffId`
 * from the SESSION context — a `staffId` smuggled into the body is stripped
 * by zod and never reaches the row. A second open for the same staff/event
 * fails on the partial unique index and maps to a clean 409: the index, not
 * an application pre-check, is the arbiter.
 */
export async function POST(request: NextRequest) {
  try {
    await requireEventGate();

    const body = await request.json().catch(() => null);
    const parsed = CashSessionOpenSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const staff = await requireEventStaff(request, parsed.data.eventId, 'CAJA');

    const session = await prisma.eventCashSession.create({
      data: {
        eventId: staff.eventId,
        staffId: staff.staffId,
        openingCash: parsed.data.openingCash,
      },
    });

    return apiSuccess({
      data: {
        id: session.id,
        eventId: session.eventId,
        staffId: session.staffId,
        status: session.status,
        openingCash: session.openingCash,
        openedAt: session.openedAt,
      },
    });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    if (isUniqueConstraintViolation(error)) {
      return apiError(
        'Caja ya abierta',
        409,
        'Ya existe una sesión de caja abierta para este evento',
        'CASH_SESSION_ALREADY_OPEN'
      );
    }
    return apiDbError(error, 'Cash session open failed');
  }
}

/**
 * Close a session with its counted amount: `PATCH /api/event-staff/cash-sessions`.
 *
 * This is the operation the spec calls "count": the closing count and the
 * `closedAt` timestamp land in ONE guarded update —
 * `WHERE id AND eventId AND staffId AND status = 'OPEN'` — so a second close
 * (concurrent or repeated) matches zero rows and answers 409 instead of
 * overwriting the first count. The state read before it only CLASSIFIES the
 * failure (absent => plain 404, already closed => 409); the guarded update
 * remains the arbiter. A closed session rejects every further operation —
 * wave 2's POS reads `status` and refuses sales against it.
 */
export async function PATCH(request: NextRequest) {
  try {
    await requireEventGate();

    const body = await request.json().catch(() => null);
    const parsed = CashSessionCloseSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const staff = await requireEventStaff(request, parsed.data.eventId, 'CAJA');
    const eventId = staff.eventId;
    const staffId = staff.staffId;

    const current = await prisma.eventCashSession.findFirst({
      where: { eventId, staffId },
      orderBy: { openedAt: 'desc' },
    });
    if (!current) return notFound();
    if (current.status !== 'OPEN') {
      return apiError(
        'Sesión cerrada',
        409,
        'La sesión de caja ya fue cerrada',
        'CASH_SESSION_ALREADY_CLOSED'
      );
    }

    const closedAt = new Date();
    const updated = await prisma.eventCashSession.updateMany({
      where: { id: current.id, eventId, staffId, status: 'OPEN' },
      data: { status: 'CLOSED', closingCount: parsed.data.closingCount, closedAt },
    });
    if (updated.count !== 1) {
      // Won the read but lost the race: another close landed first.
      return apiError(
        'Sesión cerrada',
        409,
        'La sesión de caja ya fue cerrada',
        'CASH_SESSION_ALREADY_CLOSED'
      );
    }

    return apiSuccess({
      data: {
        id: current.id,
        eventId,
        staffId,
        status: 'CLOSED' as const,
        closingCount: parsed.data.closingCount,
        closedAt,
      },
    });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    return apiDbError(error, 'Cash session close failed');
  }
}
