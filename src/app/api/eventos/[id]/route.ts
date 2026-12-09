import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireOwnedEvent } from '@/lib/eventos/guard';
import { EventUpdateSchema, validationDetail } from '@/types/eventos';

export const dynamic = 'force-dynamic';

const EVENT_SELECT = {
  id: true,
  organizerId: true,
  name: true,
  slug: true,
  status: true,
  location: true,
  startsAt: true,
  endsAt: true,
  saleOpensAt: true,
  saleClosesAt: true,
  redeemOpensAt: true,
  redeemClosesAt: true,
  config: true,
  createdAt: true,
  updatedAt: true,
} as const;

type Params = { params: Promise<{ id: string }> };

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

/**
 * `EventOrder`, `EventStaff`, `EventCashSession` and `EventRedemption` all
 * reference the event with an `ON DELETE RESTRICT` foreign key: a delete can
 * still race an order or a registration created between the pre-check and
 * the statement. Answering that with Prisma's raw error would leak an
 * implementation detail as a 500 — same discipline as the staff route.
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

export async function GET(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, EVENT_SELECT);
    return apiSuccess({ data: event });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    return apiDbError(error, 'Event read failed');
  }
}

/**
 * Partial update. `status` is deliberately NOT accepted here: lifecycle moves
 * go through the forward-only helper (`POST /api/eventos/[id]/transition`),
 * so a plain PATCH can never smuggle a backward transition past it.
 */
export async function PATCH(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const body = await request.json().catch(() => null);
    const parsed = EventUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const { config, ...data } = parsed.data;
    if (Object.keys(data).length === 0 && config === undefined) {
      return apiError('Datos inválidos', 400, 'Nada para actualizar', 'VALIDATION_ERROR');
    }

    const updated = await prisma.event.update({
      where: { id: event.id as string },
      data: {
        ...data,
        ...(config === undefined ? {} : { config: config as never }),
      },
      select: EVENT_SELECT,
    });

    return apiSuccess({ data: updated });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    return apiDbError(error, 'Event update failed');
  }
}

/**
 * Delete an event (spec EMG-2 "Event CRUD"). Gate-first and
 * organizer-scoped like every other verb on this route: gate off or a
 * foreign/unknown event answers the same plain 404 as GET/PATCH.
 *
 * CONSERVATIVE SEMANTICS — deletion is destructive and irreversible:
 *
 * 1. Any `EventOrder` at all (whatever its status) refuses with an explicit
 *    409 `EVENT_HAS_ORDERS` BEFORE attempting the delete, so the operator
 *    gets a message that says the event sold tickets instead of a generic
 *    constraint failure.
 * 2. Otherwise attempt the delete. `EventStaff`, `EventCashSession`,
 *    `EventRedemption` and the remaining children reference the event with
 *    `ON DELETE RESTRICT`, so a lingering dependency surfaces as a foreign
 *    key violation — mapped to the same clear 409 shape the staff route
 *    uses (`isForeignKeyViolation`), never a raw Prisma 500.
 * 3. The pre-check and the delete are separate statements: an order created
 *    in between is caught by the `EventOrder` FK itself and lands in the
 *    same 409 branch, so the race only ever fails closed.
 */
export async function DELETE(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });
    const eventId = event.id as string;

    const orders = await prisma.eventOrder.count({ where: { eventId } });
    if (orders > 0) {
      return apiError(
        'No se puede eliminar',
        409,
        'El evento ya tiene órdenes de venta: se vendieron entradas y su historial no puede borrarse.',
        'EVENT_HAS_ORDERS'
      );
    }

    await prisma.event.delete({ where: { id: eventId } });

    return apiSuccess({ data: { deleted: true } });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    if (isForeignKeyViolation(error)) {
      return apiError(
        'No se puede eliminar',
        409,
        'El evento tiene registros dependientes (personal, sesiones de caja o canjes). Eliminelos primero o desactive el evento.',
        'EVENT_HAS_DEPENDENCIES'
      );
    }
    return apiDbError(error, 'Event deletion failed');
  }
}
