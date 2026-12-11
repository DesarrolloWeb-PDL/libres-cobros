import { NextRequest } from 'next/server';
import { z } from 'zod';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireOwnedEvent } from '@/lib/eventos/guard';
import { initialOccupiedData, updateSectorCapacity, UNCAPPED_REMAINING } from '@/lib/eventos/stock';
import { validationDetail } from '@/types/eventos';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

const SECTOR_SELECT = {
  id: true,
  eventId: true,
  name: true,
  kind: true,
  capacity: true,
  occupied: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Sector creation (task 5.1 / spec SEC-1).
 *
 * `kind` mirrors the `EventSectorKind` enum. `occupied` starts at 0 and is
 * written through `initialOccupiedData` so the guarded column is named in
 * exactly one file (design D4). The `eventId` comes from the ROUTE, never from
 * the body: a payload cannot attach a layout row to a second event, and
 * layouts are never shared across events.
 *
 * No unique constraint exists on `(eventId, name)` — the schema deliberately
 * allows repeated names — so there is no duplicate-name 409 to map here.
 */
const SectorCreateSchema = z.object({
  name: z.string().min(1, 'Nombre requerido'),
  kind: z.enum(['SECTOR', 'TABLE', 'LOCATION']),
  capacity: z
    .number()
    .int('La capacidad debe ser un número entero')
    .min(1, 'La capacidad debe ser al menos 1')
    .max(UNCAPPED_REMAINING, 'La capacidad supera el máximo permitido'),
});

/** Partial update; `kind` is immutable and `occupied` only moves via stock.ts. */
const SectorUpdateSchema = z.object({
  name: z.string().min(1, 'Nombre requerido').optional(),
  capacity: z
    .number()
    .int('La capacidad debe ser un número entero')
    .min(1, 'La capacidad debe ser al menos 1')
    .max(UNCAPPED_REMAINING, 'La capacidad supera el máximo permitido')
    .optional(),
});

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
 * `EventSeatHold.sectorId` is RESTRICT: an active hold keeps its sector. The
 * explicit count below answers with a clear code before the database ever
 * fires; this mapping covers the race where a hold lands between the count
 * and the delete. (`EventTicket.sectorId` is SET NULL, so the ticket count is
 * its only defence — and checkout does not write `sectorId` yet, so no ticket
 * can reference a sector in this phase.)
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

/** List the layout of exactly one event (task 5.1 / spec SEC-1). */
export async function GET(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const sectors = await prisma.eventSector.findMany({
      where: { eventId: event.id as string },
      orderBy: { createdAt: 'asc' },
      select: SECTOR_SELECT,
    });

    return apiSuccess({ data: sectors });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    return apiDbError(error, 'Sector list failed');
  }
}

/**
 * Create a sector, table or location (task 5.1 / spec SEC-1).
 *
 * The `eventId` comes from the guarded route, never from the body: the row is
 * bound to exactly one event instance and layouts are never shared.
 */
export async function POST(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const body = await request.json().catch(() => null);
    const parsed = SectorCreateSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const { name, kind, capacity } = parsed.data;

    const sector = await prisma.eventSector.create({
      data: {
        eventId: event.id as string,
        name,
        kind,
        capacity,
        ...initialOccupiedData(),
      },
      select: SECTOR_SELECT,
    });

    return apiSuccess({ data: sector });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    return apiDbError(error, 'Sector creation failed');
  }
}

/**
 * Partial update (task 5.1 / spec SEC-1): name and capacity.
 *
 * The capacity change runs through the stock helper as a conditional scalar
 * write guarded by `occupied <= new capacity` (design D4): a zero-row match
 * IS the rejection, so a capacity below the current occupancy answers 409 and
 * nothing is written. The name write follows inside the same transaction, so
 * a concurrent delete rolls the capacity change back with it (never a
 * half-applied update).
 */
export async function PATCH(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const sectorId = request.nextUrl.searchParams.get('sectorId');
    if (!sectorId) {
      return apiError('Datos inválidos', 400, 'Se requiere sectorId', 'VALIDATION_ERROR');
    }

    const body = await request.json().catch(() => null);
    const parsed = SectorUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const { name, capacity } = parsed.data;
    if (name === undefined && capacity === undefined) {
      return apiError('Datos inválidos', 400, 'Nada para actualizar', 'VALIDATION_ERROR');
    }

    const current = await prisma.eventSector.findFirst({
      where: { id: sectorId, eventId: event.id as string },
      select: { id: true },
    });
    if (!current) {
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }

    const outcome = await prisma.$transaction(async (tx) => {
      if (capacity !== undefined) {
        const moved = await updateSectorCapacity(tx.eventSector, {
          id: sectorId,
          eventId: event.id as string,
          capacity,
        });
        // A zero-row match IS the rejection: nothing has been written yet, so
        // returning here commits a no-op and the capacity stays untouched.
        if (!moved) return 'conflict' as const;
      }

      if (name !== undefined) {
        const updated = await tx.eventSector.updateMany({
          where: { id: sectorId, eventId: event.id as string },
          data: { name },
        });
        // Thrown (not returned) so a concurrent delete rolls the capacity
        // write above back with it.
        if (updated.count !== 1) throw new EventAuthError(404, 'Not found');
      }

      return 'ok' as const;
    });

    if (outcome === 'conflict') {
      return apiError(
        'No se puede reducir la capacidad',
        409,
        'La capacidad no puede ser menor que los asientos ya ocupados',
        'CAPACITY_ADJUSTMENT_REJECTED'
      );
    }

    const sector = await prisma.eventSector.findFirst({
      where: { id: sectorId, eventId: event.id as string },
      select: SECTOR_SELECT,
    });

    return apiSuccess({ data: sector });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    return apiDbError(error, 'Sector update failed');
  }
}

/**
 * Delete a sector — only while nothing live still references it
 * (task 5.1 / spec SEC-1).
 *
 * Three 409 checks run BEFORE any delete, in this order:
 *
 *   1. Active seat holds are live reservations, counted first with a clear
 *      code; the foreign-key mapping below is the backstop for a hold that
 *      lands between the count and the delete (RESTRICT).
 *   2. Issued tickets are an audit trail (`EventTicket.sectorId` is SET NULL,
 *      so the count is the only defence — checkout does not wire `sectorId`
 *      in this phase, but the check keeps the invariant explicit).
 *   3. `occupied > 0` without holds or tickets is a CONFIRMED placement: the
 *      hold row is gone by design while the seats stay taken, so deleting the
 *      row would discard a live placement.
 */
export async function DELETE(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const sectorId = request.nextUrl.searchParams.get('sectorId');
    if (!sectorId) {
      return apiError('Datos inválidos', 400, 'Se requiere sectorId', 'VALIDATION_ERROR');
    }
    const eventId = event.id as string;

    const sector = await prisma.eventSector.findFirst({
      where: { id: sectorId, eventId },
      select: { id: true, occupied: true },
    });
    if (!sector) {
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }

    const holds = await prisma.eventSeatHold.count({ where: { eventId, sectorId } });
    if (holds > 0) {
      return apiError(
        'No se puede eliminar',
        409,
        'Este sector tiene reservas activas; no se puede eliminar.',
        'SECTOR_HAS_HOLDS'
      );
    }

    const tickets = await prisma.eventTicket.count({ where: { eventId, sectorId } });
    if (tickets > 0) {
      return apiError(
        'No se puede eliminar',
        409,
        'Este sector ya tiene entradas emitidas; no se puede eliminar.',
        'SECTOR_HAS_TICKETS'
      );
    }

    if (sector.occupied > 0) {
      return apiError(
        'No se puede eliminar',
        409,
        'Este sector tiene ocupación confirmada; no se puede eliminar.',
        'SECTOR_OCCUPIED'
      );
    }

    const deleted = await prisma.eventSector.deleteMany({ where: { id: sectorId, eventId } });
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
        'Este sector tiene reservas activas; no se puede eliminar.',
        'SECTOR_HAS_HOLDS'
      );
    }
    return apiDbError(error, 'Sector deletion failed');
  }
}
