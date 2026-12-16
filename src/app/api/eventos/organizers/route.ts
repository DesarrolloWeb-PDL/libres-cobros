import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireEventAdmin, requireEventOrganizer } from '@/lib/eventos/guard';
import { OrganizerCreateSchema, OrganizerUpdateSchema, validationDetail } from '@/types/eventos';

export const dynamic = 'force-dynamic';

/**
 * Organizer ABM (task 2.1 / spec EMG-1).
 *
 * Scoping: a session carrying an institution sees only organizers linked to
 * that institution; a platform-level session (no institution) sees all. The
 * filter runs on `EventOrganizer.clubId` - the organizer's OWN foreign key -
 * and event routes never query `Club`: the organizer's own `clubId` value is
 * read only as ownership scope (design D1), so task 2.1's "no club query"
 * still holds.
 *
 * Creating an organizer does NOT require a pre-selected organizer: that would
 * be circular, since selecting one is what this endpoint is for.
 */
export async function GET() {
  try {
    const admin = await requireEventAdmin();

    const organizers = await prisma.eventOrganizer.findMany({
      where: admin.institutionId ? { clubId: admin.institutionId } : {},
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        cuit: true,
        clubId: true,
        status: true,
      },
    });

    return apiSuccess({ data: organizers });
  } catch (error) {
    if (error instanceof EventAuthError) {
      if (error.status === 401) {
        return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
      }
      if (error.status === 403) {
        return apiError('Forbidden', 403, 'Forbidden for this event or role', 'FORBIDDEN');
      }
      // 404 — gate off (design D9): PLAIN body, never `error.message` and
      // never a gate-specific code.
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }
    return apiDbError(error, 'Organizer list failed');
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireEventAdmin();

    const body = await request.json().catch(() => null);
    const parsed = OrganizerCreateSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos invÃ¡lidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    // An institution session may only create organizers linked to itself; it
    // cannot adopt an arbitrary clubId (and a platform session may link any).
    const clubId = parsed.data.clubId ?? null;
    if (admin.institutionId && clubId && clubId !== admin.institutionId) {
      return apiError('Datos invÃ¡lidos', 400, 'clubId invÃ¡lido', 'VALIDATION_ERROR');
    }

    const organizer = await prisma.eventOrganizer.create({
      data: {
        name: parsed.data.name,
        email: parsed.data.email || null,
        phone: parsed.data.phone,
        cuit: parsed.data.cuit,
        clubId: admin.institutionId ?? clubId,
      },
      select: { id: true, name: true, email: true, clubId: true, status: true },
    });

    return apiSuccess({ data: organizer });
  } catch (error) {
    if (error instanceof EventAuthError) {
      if (error.status === 401) {
        return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
      }
      if (error.status === 403) {
        return apiError('Forbidden', 403, 'Forbidden for this event or role', 'FORBIDDEN');
      }
      // 404 — gate off (design D9): PLAIN body, never `error.message` and
      // never a gate-specific code.
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }
    return apiDbError(error, 'Organizer creation failed');
  }
}

/**
 * Organizer edit (standalone surface): `name` / `email` only, addressed by
 * `?organizerId=` like the whole management family. `requireEventOrganizer`
 * owns the authorization (404 gate off / 401 no session / 403 missing or
 * foreign organizer), so this handler only validates and writes. The select
 * never exposes secrets — just as the list/create verbs above.
 */
export async function PATCH(request: NextRequest) {
  try {
    const { organizerId } = await requireEventOrganizer(request);

    const body = await request.json().catch(() => null);
    const parsed = OrganizerUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const { name, email } = parsed.data;
    if (name === undefined && email === undefined) {
      return apiError('Datos inválidos', 400, 'Nada para actualizar', 'VALIDATION_ERROR');
    }

    const organizer = await prisma.eventOrganizer.update({
      where: { id: organizerId },
      data: {
        ...(name === undefined ? {} : { name }),
        ...(email === undefined ? {} : { email: email || null }),
      },
      select: { id: true, name: true, email: true, clubId: true, status: true },
    });

    return apiSuccess({ data: organizer });
  } catch (error) {
    if (error instanceof EventAuthError) {
      if (error.status === 401) {
        return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
      }
      if (error.status === 403) {
        return apiError('Forbidden', 403, 'Forbidden for this event or role', 'FORBIDDEN');
      }
      // 404 — gate off (design D9): PLAIN body, never `error.message`.
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }
    return apiDbError(error, 'Organizer update failed');
  }
}
