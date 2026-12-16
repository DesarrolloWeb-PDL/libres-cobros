import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireEventAdmin, requireEventOrganizer } from '@/lib/eventos/guard';
import { OrganizerCreateSchema, OrganizerUpdateSchema, validationDetail } from '@/types/eventos';

export const dynamic = 'force-dynamic';

/**
 * Organizer ABM (task 2.1 / spec EMG-1).
 *
 * Scoping follows the requireEventAdmin precedence: a SUPER_ADMIN session
 * sees every organizer; a session carrying an institution sees only
 * organizers linked to that institution (`EventOrganizer.clubId`); an
 * organizer account (ADMIN with no institution) sees only the organizers it
 * owns (`EventOrganizer.ownerUserId`). The filters run on the organizer's OWN
 * foreign keys — event routes never query `Club`, so task 2.1's "no club
 * query" still holds (design D1).
 *
 * Creating an organizer does NOT require a pre-selected organizer: that would
 * be circular, since selecting one is what this endpoint is for.
 */
export async function GET() {
  try {
    const admin = await requireEventAdmin();

    const organizers = await prisma.eventOrganizer.findMany({
      where:
        admin.role === 'SUPER_ADMIN'
          ? {}
          : admin.institutionId
            ? { clubId: admin.institutionId }
            : admin.role === 'ADMIN'
              ? { ownerUserId: admin.userId }
              : {},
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
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    // An institution session may only create organizers linked to itself; it
    // cannot adopt an arbitrary clubId (and a platform session may link any).
    // An organizer account (ADMIN with no institution) never links a club:
    // it OWNS the new organizer through `ownerUserId` instead.
    const clubId = parsed.data.clubId ?? null;
    if (admin.institutionId && clubId && clubId !== admin.institutionId) {
      return apiError('Datos inválidos', 400, 'clubId inválido', 'VALIDATION_ERROR');
    }
    const isOrganizerAccount = admin.role === 'ADMIN' && !admin.institutionId;
    if (isOrganizerAccount && clubId) {
      return apiError('Datos inválidos', 400, 'clubId inválido', 'VALIDATION_ERROR');
    }
    // Fail closed: an organizer account with no user id must never create an
    // organizer nobody owns (the owner ACL could never open it again).
    if (isOrganizerAccount && !admin.userId) {
      return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
    }

    const organizer = await prisma.eventOrganizer.create({
      data: {
        name: parsed.data.name,
        email: parsed.data.email || null,
        phone: parsed.data.phone,
        cuit: parsed.data.cuit,
        clubId: admin.institutionId ?? clubId,
        ...(isOrganizerAccount ? { ownerUserId: admin.userId } : {}),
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
