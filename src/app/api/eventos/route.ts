import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireEventOrganizer } from '@/lib/eventos/guard';
import { EventCreateSchema, validationDetail } from '@/types/eventos';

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
  createdAt: true,
} as const;

/**
 * Event CRUD, organizer-scoped (task 2.2 / spec EMG-2).
 *
 * Every read and write goes through `Event.organizerId` — never through
 * `clubId`, never through `Member`/`Fee`/`Payment`. Two organizers therefore
 * see disjoint lists even if they share an institution.
 */
export async function GET(request: NextRequest) {
  try {
    const context = await requireEventOrganizer(request);

    const events = await prisma.event.findMany({
      where: { organizerId: context.organizerId },
      orderBy: { startsAt: 'asc' },
      select: EVENT_SELECT,
    });

    return apiSuccess({ data: events });
  } catch (error) {
    if (error instanceof EventAuthError) {
      if (error.status === 401) {
        return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
      }
      if (error.status === 403) {
        return apiError('Forbidden', 403, 'Forbidden for this event or role', 'FORBIDDEN');
      }
      // 404 — gate off or unknown/foreign organizer: PLAIN body, never
      // `error.message` and never a gate-specific code (design D9).
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }
    return apiDbError(error, 'Event list failed');
  }
}

/** `Event.slug` is `@unique`; a duplicate insert raises P2002 (`Event_slug_key`). */
function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: string; message?: string };
  return candidate?.code === 'P2002' || /unique constraint/i.test(candidate?.message ?? '');
}

export async function POST(request: NextRequest) {
  try {
    const context = await requireEventOrganizer(request);

    const body = await request.json().catch(() => null);
    const parsed = EventCreateSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const { config, ...data } = parsed.data;

    // New events always start as DRAFT; status is never taken from the payload,
    // so a client cannot create an event directly in ON_SALE or SETTLED.
    const event = await prisma.event.create({
      data: {
        organizerId: context.organizerId,
        ...data,
        ...(config === undefined ? {} : { config: config as never }),
        status: 'DRAFT',
      },
      select: EVENT_SELECT,
    });

    return apiSuccess({ data: event });
  } catch (error) {
    if (error instanceof EventAuthError) {
      if (error.status === 401) {
        return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
      }
      if (error.status === 403) {
        return apiError('Forbidden', 403, 'Forbidden for this event or role', 'FORBIDDEN');
      }
      // 404 — gate off or unknown/foreign organizer: PLAIN body, never
      // `error.message` and never a gate-specific code (design D9).
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }
    // A duplicate identifier must read as a usable 409, never a raw 500.
    if (isUniqueViolation(error)) {
      return apiError(
        'Identificador URL en uso',
        409,
        'Ya existe un evento con ese identificador URL. Probá con otro.',
        'SLUG_TAKEN'
      );
    }
    return apiDbError(error, 'Event creation failed');
  }
}
