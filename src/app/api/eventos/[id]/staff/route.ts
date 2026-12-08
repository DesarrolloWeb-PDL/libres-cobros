import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireOwnedEvent } from '@/lib/eventos/guard';
import { hashPin, pinExpiry } from '@/lib/eventos/pin';
import { StaffCreateSchema, StaffUpdateSchema, validationDetail } from '@/types/eventos';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** Never expose the hash, and never accept one from a client. */
const STAFF_SELECT = {
  id: true,
  eventId: true,
  name: true,
  role: true,
  attempts: true,
  validFrom: true,
  validTo: true,
  active: true,
  createdAt: true,
} as const;

function notFound(error: EventAuthError) {
  return error.status === 401
    ? apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED')
    : apiError('Not found', 404, 'Not found', 'NOT_FOUND');
}

export async function GET(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const staff = await prisma.eventStaff.findMany({
      where: { eventId: event.id as string },
      orderBy: [{ role: 'asc' }, { name: 'asc' }],
      select: STAFF_SELECT,
    });

    return apiSuccess({ data: staff });
  } catch (error) {
    if (error instanceof EventAuthError) return notFound(error);
    return apiDbError(error, 'Staff list failed');
  }
}

/**
 * Create a staff assignment (task 3.1 / spec STA-1).
 *
 * The event comes from the route and is written as `eventId` — there is no
 * field in the body that could attach the person to a second event. The PIN is
 * hashed here and the plaintext is discarded; `pinExpiresAt` starts the
 * credential's own clock independently of the assignment window.
 */
export async function POST(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const body = await request.json().catch(() => null);
    const parsed = StaffCreateSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const { name, role, pin, validFrom, validTo } = parsed.data;

    const staff = await prisma.eventStaff.create({
      data: {
        eventId: event.id as string,
        name,
        role,
        pinHash: hashPin(pin),
        pinExpiresAt: pinExpiry(),
        attempts: 0,
        validFrom: validFrom ?? null,
        validTo: validTo ?? null,
        active: true,
      },
      select: STAFF_SELECT,
    });

    return apiSuccess({ data: staff });
  } catch (error) {
    if (error instanceof EventAuthError) return notFound(error);
    return apiDbError(error, 'Staff creation failed');
  }
}

/**
 * Update an assignment. `staffId` comes from the query string so the payload
 * stays pure data. `pin` is accepted so a credential can be rotated without
 * recreating the person; it is re-hashed and the attempt counter and expiry
 * reset, so a rotation also unlocks a locked account.
 */
export async function PATCH(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const staffId = request.nextUrl.searchParams.get('staffId');
    if (!staffId) {
      return apiError('Datos inválidos', 400, 'Se requiere staffId', 'VALIDATION_ERROR');
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = StaffUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const pin = typeof body?.pin === 'string' ? body.pin : null;
    if (pin !== null && !/^\d{4,8}$/.test(pin)) {
      return apiError('Datos inválidos', 400, 'PIN de 4 a 8 dígitos', 'VALIDATION_ERROR');
    }

    const { name, role, active, validFrom, validTo } = parsed.data;

    // Scoped to this event: a staff row belonging to another event is not found.
    const updated = await prisma.eventStaff.updateMany({
      where: { id: staffId, eventId: event.id as string },
      data: {
        ...(name === undefined ? {} : { name }),
        ...(role === undefined ? {} : { role }),
        ...(active === undefined ? {} : { active }),
        ...(validFrom === undefined ? {} : { validFrom }),
        ...(validTo === undefined ? {} : { validTo }),
        ...(pin === null ? {} : { pinHash: hashPin(pin), pinExpiresAt: pinExpiry(), attempts: 0 }),
      },
    });

    if (updated.count !== 1) {
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }

    const staff = await prisma.eventStaff.findFirst({
      where: { id: staffId, eventId: event.id as string },
      select: STAFF_SELECT,
    });

    return apiSuccess({ data: staff });
  } catch (error) {
    if (error instanceof EventAuthError) return notFound(error);
    return apiDbError(error, 'Staff update failed');
  }
}

/**
 * Remove an assignment. Redemptions already recorded by this person are kept:
 * `EventRedemption` is the audit trail and MUST NOT be rewritten by an ABM
 * operation. Live sessions die on the next request because the guard
 * revalidates against the row.
 */
export async function DELETE(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const staffId = request.nextUrl.searchParams.get('staffId');
    if (!staffId) {
      return apiError('Datos inválidos', 400, 'Se requiere staffId', 'VALIDATION_ERROR');
    }

    const deleted = await prisma.eventStaff.deleteMany({
      where: { id: staffId, eventId: event.id as string },
    });

    if (deleted.count !== 1) {
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }

    return apiSuccess({ data: { deleted: true } });
  } catch (error) {
    if (error instanceof EventAuthError) return notFound(error);
    return apiDbError(error, 'Staff deletion failed');
  }
}
