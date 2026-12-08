import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireEventAdmin } from '@/lib/eventos/guard';
import { OrganizerCreateSchema, validationDetail } from '@/types/eventos';

export const dynamic = 'force-dynamic';

/**
 * Organizer ABM (task 2.1 / spec EMG-1).
 *
 * Scoping: a session carrying an institution sees only organizers linked to
 * that institution; a platform-level session (no institution) sees all. The
 * filter runs on `EventOrganizer.clubId` â€” the organizer's OWN foreign key â€”
 * and never issues a `prisma.club` query, so `clubId` stays a passive link
 * (design D1) and task 2.1's "no club query" still holds.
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
      return error.status === 401
        ? apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED')
        : apiError('Not found', 404, 'Not found', 'NOT_FOUND');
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
      return error.status === 401
        ? apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED')
        : apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }
    return apiDbError(error, 'Organizer creation failed');
  }
}
