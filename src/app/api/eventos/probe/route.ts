import { NextRequest } from 'next/server';
import { apiError, apiSuccess } from '@/lib/api-response';
import {
  EventAuthError,
  EVENT_STAFF_SESSION_COOKIE,
  requireEventGate,
  verifyEventStaffSession,
} from '@/lib/eventos/guard';

export const dynamic = 'force-dynamic';

/**
 * Phase 1 probe (task 1.5).
 *
 * Exercises the feature gate end-to-end without touching any event data:
 *   - gate OFF -> 404 (subsystem looks absent, not unauthenticated)
 *   - gate ON  -> 200, plus the caller's staff context when a valid signed
 *     session cookie is present, so role/event resolution can be observed.
 *
 * It deliberately performs no writes and reads nothing outside `SiteConfig`.
 */
export async function GET(request: NextRequest) {
  try {
    await requireEventGate();

    const token = request.cookies.get(EVENT_STAFF_SESSION_COOKIE)?.value;
    const staff = verifyEventStaffSession(token);

    return apiSuccess({
      data: {
        gate: 'on',
        staff: staff
          ? { staffId: staff.staffId, eventId: staff.eventId, role: staff.role }
          : null,
      },
    });
  } catch (error) {
    if (error instanceof EventAuthError) {
      return apiError(
        'Not found',
        error.status,
        error.status === 404 ? 'Event subsystem is disabled' : error.message,
        error.status === 404 ? 'EVENT_GATE_OFF' : 'EVENT_UNAUTHORIZED'
      );
    }

    console.error('eventos probe failed', error);
    return apiError('Error interno', 500, 'Probe failed', 'INTERNAL_ERROR');
  }
}
