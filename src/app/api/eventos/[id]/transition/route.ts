import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { EventAuthError, requireOwnedEvent } from '@/lib/eventos/guard';
import { LifecycleError, transitionEvent } from '@/lib/eventos/lifecycle';
import { TransitionSchema, validationDetail } from '@/types/eventos';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/**
 * Forward-only lifecycle transition (task 2.3 / spec EMG-3).
 *
 * Kept out of `PATCH /api/eventos/[id]` on purpose: a status change is the one
 * update that must pass the chain check, so it gets its own route rather than
 * hiding behind a generic partial update.
 */
export async function POST(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const body = await request.json().catch(() => null);
    const parsed = TransitionSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const result = await transitionEvent(event.id as string, parsed.data.status);
    return apiSuccess({ data: result });
  } catch (error) {
    if (error instanceof EventAuthError) {
      if (error.status === 401) {
        return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
      }
      if (error.status === 403) {
        return apiError('Forbidden', 403, 'Forbidden for this event or role', 'FORBIDDEN');
      }
      // 404 — gate off or unknown/foreign event: PLAIN body, never
      // `error.message` and never a gate-specific code (design D9).
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }
    if (error instanceof LifecycleError) {
      return error.code === 'EVENT_NOT_FOUND'
        ? apiError('Not found', 404, 'Not found', 'NOT_FOUND')
        : apiError('Transición no válida', 409, error.message, 'INVALID_TRANSITION');
    }
    return apiDbError(error, 'Transition failed');
  }
}
