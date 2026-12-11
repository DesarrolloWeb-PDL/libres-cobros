import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import {
  EVENT_STAFF_SESSION_COOKIE,
  EventAuthError,
  createEventStaffSession,
  requireEventGate,
} from '@/lib/eventos/guard';
import { PIN_ATTEMPT_LIMIT, verifyPin } from '@/lib/eventos/pin';
import { StaffLoginSchema, validationDetail } from '@/types/eventos';

export const dynamic = 'force-dynamic';

/** One generic answer for "no such person" and "wrong PIN": no enumeration. */
const GENERIC_401 = 'Credenciales inválidas';

/** 8h — matches the session TTL the guard enforces. */
const SESSION_MAX_AGE = 8 * 60 * 60;

function secondsUntil(date: Date): number {
  return Math.max(0, Math.floor((date.getTime() - Date.now()) / 1000));
}

/**
 * Staff PIN login (task 3.2 / spec STA-2, issues the session of task 3.3).
 *
 * Gate first: with `events_enabled` off the endpoint answers 404, so a disabled
 * subsystem is indistinguishable from a missing route (design D9).
 *
 * Attempt accounting: a wrong PIN consumes an attempt on every assignment with
 * that name in that event, and the counter is capped, so guessing cannot run
 * forever. A successful login resets it. The PIN is compared through
 * `verifyPin` (hashed, length-guarded) and is never logged or echoed.
 *
 * The cookie's lifetime is capped by the assignment's own `validTo`, so a
 * session cannot outlive the person it belongs to (spec STA-3).
 */
export async function POST(request: NextRequest) {
  try {
    await requireEventGate();

    const body = await request.json().catch(() => null);
    const parsed = StaffLoginSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const { eventId, name, pin } = parsed.data;

    const candidates = await prisma.eventStaff.findMany({
      where: { eventId, name },
      select: {
        id: true,
        eventId: true,
        name: true,
        role: true,
        pinHash: true,
        pinExpiresAt: true,
        attempts: true,
        validFrom: true,
        validTo: true,
        active: true,
      },
    });

    if (candidates.length === 0) {
      return apiError(GENERIC_401, 401, GENERIC_401, 'INVALID_CREDENTIALS');
    }

    const now = new Date();

    const winner = candidates.find(
      (c) =>
        c.active &&
        c.pinExpiresAt > now &&
        (!c.validFrom || now >= c.validFrom) &&
        (!c.validTo || now <= c.validTo) &&
        c.attempts < PIN_ATTEMPT_LIMIT &&
        verifyPin(pin, c.pinHash)
    );

    if (winner) {
      // Reset the counter so a legitimate user is never locked out by a typo.
      await prisma.eventStaff.update({
        where: { id: winner.id },
        data: { attempts: 0 },
      });

      const token = createEventStaffSession({
        kind: 'staff',
        staffId: winner.id,
        eventId: winner.eventId,
        role: winner.role,
      });

      const maxAge =
        winner.validTo !== null
          ? Math.min(SESSION_MAX_AGE, secondsUntil(winner.validTo))
          : SESSION_MAX_AGE;

      const response = apiSuccess({
        data: { staffId: winner.id, eventId: winner.eventId, role: winner.role, name: winner.name },
      });

      response.cookies.set(EVENT_STAFF_SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        path: '/',
        maxAge,
      });

      return response;
    }

    // Failure: consume an attempt from every assignment answering to this name,
    // but never let the counter run past the lock threshold.
    await prisma.eventStaff.updateMany({
      where: { id: { in: candidates.map((c) => c.id) }, attempts: { lt: PIN_ATTEMPT_LIMIT } },
      data: { attempts: { increment: 1 } },
    });

    return apiError(GENERIC_401, 401, GENERIC_401, 'INVALID_CREDENTIALS');
  } catch (error) {
    if (error instanceof EventAuthError) {
      // Gate off => indistinguishable from a missing route (design D9).
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }
    return apiDbError(error, 'Staff login failed');
  }
}
