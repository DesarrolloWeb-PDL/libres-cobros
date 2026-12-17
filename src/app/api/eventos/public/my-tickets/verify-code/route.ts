import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError } from '@/lib/api-response';
import { EventAuthError, requireEventGate } from '@/lib/eventos/guard';
import { normalizeBuyerEmail, verifyBuyerCode } from '@/lib/eventos/buyer-otp';
import { issueEventBuyerSessionCookie } from '@/lib/eventos/buyer-session';
import { rateLimit } from '@/lib/rate-limit';

/**
 * Step 2 of the public "Mis entradas" portal: verify the emailed code.
 *
 * EVERY failure — wrong code, expired, consumed, attempts exhausted, no
 * pending code at all — answers the same 401 with the same message and the
 * same code, so the endpoint cannot distinguish "this email has orders"
 * from "this email is unknown" (anti-enumeration). The IP rate limit runs
 * BEFORE any lookup and applies to every email equally, so its 429 is not
 * an oracle either.
 *
 * On success the code is consumed (single use) and the response sets the
 * HMAC-signed buyer session as an httpOnly cookie — the same delivery shape
 * as the signed staff session and the member portal.
 */

/** One indistinguishable answer for every failure mode. */
const GENERIC_FAILURE = {
  message: 'El código es incorrecto o expiró. Pedí uno nuevo.',
  code: 'INVALID_CODE',
} as const;

const VerifyCodeSchema = z.object({
  email: z.string().trim().email('Email inválido'),
  code: z.string().regex(/^\d{6}$/, 'El código tiene 6 dígitos'),
});

export async function POST(request: NextRequest): Promise<Response> {
  try {
    await requireEventGate();
  } catch (error) {
    if (error instanceof EventAuthError) {
      return apiError(error.message, error.status);
    }
    throw error;
  }

  const limited = rateLimit(request, { windowMs: 60_000, maxRequests: 10 });
  if (!limited.success) {
    return apiError(
      'Demasiados intentos. Esperá un minuto y probá de nuevo.',
      429,
      undefined,
      'RATE_LIMITED'
    );
  }

  const parsed = VerifyCodeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return apiError('Datos inválidos', 400, undefined, 'VALIDATION_ERROR');
  }

  const { email, code } = parsed.data;

  const result = await verifyBuyerCode(email, code);
  if (!result.ok) {
    // No `details`: the failure reason must never leave the server.
    return apiError(GENERIC_FAILURE.message, 401, undefined, GENERIC_FAILURE.code);
  }

  return NextResponse.json(
    { ok: true, message: 'Acceso verificado.' },
    { headers: { 'Set-Cookie': issueEventBuyerSessionCookie(normalizeBuyerEmail(email)) } }
  );
}
