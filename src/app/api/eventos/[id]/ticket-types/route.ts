import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireOwnedEvent } from '@/lib/eventos/guard';
import { initialRemainingData, release, reserve, UNCAPPED_REMAINING } from '@/lib/eventos/stock';
import { TicketTypeCreateSchema, TicketTypeUpdateSchema, validationDetail } from '@/types/eventos';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

const TICKET_TYPE_SELECT = {
  id: true,
  eventId: true,
  name: true,
  kind: true,
  price: true,
  cap: true,
  perOrderLimit: true,
  remaining: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Maps the guard's error contract (design D8/D9) onto the HTTP response:
 * 401 -> `UNAUTHORIZED`, 403 -> `FORBIDDEN`, anything else (gate off or an
 * unknown/foreign event) -> a PLAIN 404 that never echoes `error.message`.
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

/** `@@unique([eventId, name])` surfaces as P2002; map it before `apiDbError`. */
function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: string; message?: string };
  return candidate.code === 'P2002' || /unique constraint/i.test(candidate.message ?? '');
}

/**
 * `EventTicket.ticketTypeId` is RESTRICT: an issued ticket keeps its type.
 * The explicit count below answers with a clear code before the database ever
 * fires; this mapping covers the race where a ticket lands between the count
 * and the delete.
 */
function isForeignKeyViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: string; message?: string };
  return (
    candidate.code === 'P2003' ||
    candidate.code === 'P2014' ||
    /foreign key/i.test(candidate.message ?? '')
  );
}

/**
 * Thrown INSIDE the transaction so a stale cap transition rolls back the
 * pool move together with the cap change (never a half-applied transition).
 */
class StaleCapChangeError extends Error {
  constructor() {
    super('Ticket type cap changed concurrently');
    this.name = 'StaleCapChangeError';
  }
}

export async function GET(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const ticketTypes = await prisma.eventTicketType.findMany({
      where: { eventId: event.id as string },
      orderBy: { createdAt: 'asc' },
      select: TICKET_TYPE_SELECT,
    });

    return apiSuccess({ data: ticketTypes });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    return apiDbError(error, 'Ticket type list failed');
  }
}

/**
 * Create a ticket type (task 4.1 / spec TIC-1).
 *
 * `remaining` is initialised HERE, at INSERT time: a guarded `updateMany`
 * cannot touch a row that does not exist yet, so this is the one moment the
 * column is written without a guard. The value semantics (cap vs. uncapped)
 * live in `initialRemainingData`, so the column itself is only ever named in
 * `src/lib/eventos/stock.ts`.
 *
 * The `eventId` comes from the route, never from the body: a payload cannot
 * attach the type to a second event.
 */
export async function POST(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const body = await request.json().catch(() => null);
    const parsed = TicketTypeCreateSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const { name, kind, price, cap, perOrderLimit } = parsed.data;

    const ticketType = await prisma.eventTicketType.create({
      data: {
        eventId: event.id as string,
        name,
        kind,
        price,
        cap: cap ?? null,
        perOrderLimit: perOrderLimit ?? null,
        ...initialRemainingData(cap),
      },
      select: TICKET_TYPE_SELECT,
    });

    return apiSuccess({ data: ticketType });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    if (isUniqueViolation(error)) {
      return apiError(
        'Nombre duplicado',
        409,
        'Ya existe un tipo de entrada con ese nombre en este evento',
        'TICKET_TYPE_EXISTS'
      );
    }
    return apiDbError(error, 'Ticket type creation failed');
  }
}

/**
 * Partial update (task 4.1 / spec TIC-1): name, price, cap, per-order limit.
 *
 * A `cap` change moves the pool by the cap DELTA — computed from the two cap
 * values only, never by reading the current pool (design D4: no
 * read-modify-write). The move runs through the stock helper inside ONE
 * transaction with the cap write, so:
 *
 *   - a rejected move (guard matched zero rows) leaves BOTH the pool and the
 *     cap untouched — e.g. a cap below what is already committed answers 409
 *     instead of producing a negative pool;
 *   - the scalar write carries the previous cap as a compare-and-set, so two
 *     concurrent edits cannot both apply their delta from the same base; the
 *     loser rolls the pool move back and answers 409.
 *
 * `cap: null` removes the cap: the pool returns to the uncapped stand-in.
 * Adding a cap to an uncapped type reserves down to `cap − already held`,
 * which the `gte` guard rejects (409) when the new cap cannot cover it.
 */
export async function PATCH(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const ticketTypeId = request.nextUrl.searchParams.get('ticketTypeId');
    if (!ticketTypeId) {
      return apiError('Datos inválidos', 400, 'Se requiere ticketTypeId', 'VALIDATION_ERROR');
    }

    const body = await request.json().catch(() => null);
    const parsed = TicketTypeUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const { name, price, cap, perOrderLimit } = parsed.data;
    if (
      name === undefined &&
      price === undefined &&
      cap === undefined &&
      perOrderLimit === undefined
    ) {
      return apiError('Datos inválidos', 400, 'Nada para actualizar', 'VALIDATION_ERROR');
    }

    const current = await prisma.eventTicketType.findFirst({
      where: { id: ticketTypeId, eventId: event.id as string },
      select: { id: true, cap: true },
    });
    if (!current) {
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }

    // Delta from CAP metadata only; the pool value itself is never read here.
    const previousCap = current.cap ?? UNCAPPED_REMAINING;
    const nextCap = cap === undefined ? previousCap : cap ?? UNCAPPED_REMAINING;
    const delta = nextCap - previousCap;

    const scalarData = {
      ...(name === undefined ? {} : { name }),
      ...(price === undefined ? {} : { price }),
      ...(cap === undefined ? {} : { cap: cap ?? null }),
      ...(perOrderLimit === undefined ? {} : { perOrderLimit: perOrderLimit ?? null }),
    };

    const outcome = await prisma.$transaction(async (tx) => {
      if (delta !== 0) {
        const move = {
          idColumn: 'id',
          id: ticketTypeId,
          qty: Math.abs(delta),
          guardColumn: 'remaining',
        };
        // Positive delta: return units to the pool. Negative: spend them back.
        const moved =
          delta > 0 ? await release(tx.eventTicketType, move) : await reserve(tx.eventTicketType, move);

        // A zero-row match IS the rejection: nothing has been written yet, so
        // returning here commits a no-op and the cap column stays untouched.
        if (!moved) return 'conflict' as const;
      }

      const updated = await tx.eventTicketType.updateMany({
        where: {
          id: ticketTypeId,
          eventId: event.id as string,
          // Compare-and-set: only while the cap is still the one we diffed from.
          ...(delta !== 0 ? { cap: current.cap } : {}),
        },
        data: scalarData,
      });

      if (updated.count !== 1) {
        // Thrown (not returned) so the pool move above rolls back with it.
        if (delta !== 0) throw new StaleCapChangeError();
        throw new EventAuthError(404, 'Not found');
      }

      return 'ok' as const;
    });

    if (outcome === 'conflict') {
      return apiError(
        'No se puede cambiar el cap',
        409,
        'El nuevo cap no puede ser menor que las entradas ya emitidas o reservadas',
        'CAP_ADJUSTMENT_REJECTED'
      );
    }

    const ticketType = await prisma.eventTicketType.findFirst({
      where: { id: ticketTypeId, eventId: event.id as string },
      select: TICKET_TYPE_SELECT,
    });

    return apiSuccess({ data: ticketType });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    if (error instanceof StaleCapChangeError) {
      return apiError(
        'Cap modificado',
        409,
        'El cap cambió mientras se procesaba; volvé a intentar',
        'TICKET_TYPE_MODIFIED'
      );
    }
    if (isUniqueViolation(error)) {
      return apiError(
        'Nombre duplicado',
        409,
        'Ya existe un tipo de entrada con ese nombre en este evento',
        'TICKET_TYPE_EXISTS'
      );
    }
    return apiDbError(error, 'Ticket type update failed');
  }
}

/**
 * Delete a ticket type — only while nothing live still references it
 * (task 4.1).
 *
 * Two 409 checks run BEFORE any delete, in this order:
 *
 *   1. Issued tickets are an audit trail, so they are counted FIRST and
 *      answered with a clear 409 code; the foreign-key mapping below is the
 *      backstop for a ticket issued between the count and the delete.
 *   2. `EventOrderItem.ticketTypeId` is `SET NULL`, so deleting a type that a
 *      live order still references would silently null the item: a PENDING
 *      order that later confirms (or a CANCELLED one revived by a late
 *      gateway capture) would issue FEWER tickets than paid for, and a PAID
 *      order with zero tickets would vanish from
 *      `findPaidOrdersWithoutTickets()` (its filter needs `ticketTypeId !=
 *      null`). Any order that could still issue tickets refuses the delete.
 */
export async function DELETE(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const ticketTypeId = request.nextUrl.searchParams.get('ticketTypeId');
    if (!ticketTypeId) {
      return apiError('Datos inválidos', 400, 'Se requiere ticketTypeId', 'VALIDATION_ERROR');
    }

    const tickets = await prisma.eventTicket.count({
      where: { ticketTypeId, eventId: event.id as string },
    });
    if (tickets > 0) {
      return apiError(
        'No se puede eliminar',
        409,
        'Este tipo de entrada ya tiene entradas emitidas; no se puede eliminar.',
        'TICKET_TYPE_HAS_TICKETS'
      );
    }

    const liveOrders = await prisma.eventOrder.count({
      where: {
        eventId: event.id as string,
        items: { some: { ticketTypeId } },
        // CANCELLED is NOT terminal (a late capture revives it), and a PAID
        // order with zero tickets still belongs to the manual issue queue.
        OR: [
          { status: { in: ['PENDING', 'CANCELLED'] } },
          { status: 'PAID', tickets: { none: {} } },
        ],
      },
    });
    if (liveOrders > 0) {
      return apiError(
        'No se puede eliminar',
        409,
        'Este tipo de entrada está referenciado por órdenes que aún pueden emitir entradas; no se puede eliminar.',
        'TICKET_TYPE_HAS_ORDERS'
      );
    }

    const deleted = await prisma.eventTicketType.deleteMany({
      where: { id: ticketTypeId, eventId: event.id as string },
    });
    if (deleted.count !== 1) {
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }

    return apiSuccess({ data: { deleted: true } });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    if (isForeignKeyViolation(error)) {
      return apiError(
        'No se puede eliminar',
        409,
        'Este tipo de entrada ya tiene entradas emitidas; no se puede eliminar.',
        'TICKET_TYPE_HAS_TICKETS'
      );
    }
    return apiDbError(error, 'Ticket type deletion failed');
  }
}
