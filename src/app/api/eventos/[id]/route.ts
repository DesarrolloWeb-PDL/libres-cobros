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

function notFound(error: EventAuthError) {
  // 401 is the only non-404 this route produces; keep the body generic.
  return error.status === 401
    ? apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED')
    : apiError('Not found', 404, 'Not found', 'NOT_FOUND');
}

export async function GET(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, EVENT_SELECT);
    return apiSuccess({ data: event });
  } catch (error) {
    if (error instanceof EventAuthError) return notFound(error);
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
    if (error instanceof EventAuthError) return notFound(error);
    return apiDbError(error, 'Event update failed');
  }
}
