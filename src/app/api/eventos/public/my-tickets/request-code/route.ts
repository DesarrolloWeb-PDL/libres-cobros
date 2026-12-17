import { NextRequest, NextResponse, after } from 'next/server';
import { z } from 'zod';
import { apiDbError, apiError } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { sendEmail } from '@/lib/email';
import { EventAuthError, requireEventGate } from '@/lib/eventos/guard';
import { createBuyerCode, escapeInsensitivePattern, normalizeBuyerEmail } from '@/lib/eventos/buyer-otp';
import { rateLimit } from '@/lib/rate-limit';
import { getPlatformSiteConfigValue } from '@/lib/site-config';

/**
 * Step 1 of the public "Mis entradas" portal: request an access code.
 *
 * ANTI-ENUMERATION (the load-bearing property of this endpoint): the
 * response is byte-for-byte the same — status, body, message — whether or
 * not the email has orders, and whether or not the send succeeded. A 502 on
 * send failure would reveal "this email has orders", so delivery problems
 * are logged and swallowed: the buyer simply retries. The code is emailed
 * only to emails that DO have orders, and is never echoed back.
 */

/** Identical response whether or not the email has orders. */
const GENERIC_MESSAGE = 'Si ese email tiene entradas, te mandamos el código.';

const RequestCodeSchema = z.object({
  // `.trim()` first so copy-pasted padding never fails validation; the
  // normalizer below lowercases the trimmed value.
  email: z.string().trim().email('Email inválido'),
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

  const limited = rateLimit(request, { windowMs: 60_000, maxRequests: 5 });
  if (!limited.success) {
    return apiError(
      'Demasiados intentos. Esperá un minuto y probá de nuevo.',
      429,
      undefined,
      'RATE_LIMITED'
    );
  }

  const parsed = RequestCodeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return apiError('Datos inválidos', 400, undefined, 'VALIDATION_ERROR');
  }

  const email = normalizeBuyerEmail(parsed.data.email);

  try {
    // The lookup runs for EVERY email, so its failures are infrastructure
    // failures (500 for everyone), not an enumeration signal. The value is
    // wildcard-escaped: `equals ... mode: 'insensitive'` compiles to ILIKE,
    // where `_` (legal in emails) would otherwise pattern-match any char.
    const order = await prisma.eventOrder.findFirst({
      where: {
        buyerEmail: { equals: escapeInsensitivePattern(email), mode: 'insensitive' },
      },
      select: { id: true },
    });

    // Anti-enumeration: every email does the SAME work before the response.
    // Issuance and delivery run AFTER it (`after()`), so neither the body nor
    // the latency can tell an email with orders from one without.
    if (order) {
      after(async () => {
        try {
          const { code } = await createBuyerCode(email);

          // Platform-level Resend config (same keys as the QR email in
          // ticketing.ts): event buyers are not institutions.
          const [apiKey, fromEmail] = await Promise.all([
            getPlatformSiteConfigValue('resend_api_key'),
            getPlatformSiteConfigValue('resend_from_email'),
          ]);

          if (apiKey && fromEmail) {
            await sendEmail(
              apiKey,
              fromEmail,
              email,
              'Tu código para ver tus entradas',
              buildCodeEmailHtml(code)
            );
          }
        } catch (error) {
          // Issuance/delivery failures are swallowed ON PURPOSE: a 5xx here
          // would happen only for emails WITH orders (enumeration oracle).
          // The buyer simply retries; the code itself is never logged.
          console.error('[my-tickets] code issuance failed', error);
        }
      });
    }

    return NextResponse.json({ message: GENERIC_MESSAGE });
  } catch (error) {
    return apiDbError(error, 'Error al solicitar el código');
  }
}

/** Voseo buyer copy; the code is the only secret in the body. */
function buildCodeEmailHtml(code: string): string {
  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 480px; margin: 0 auto; background-color: #111827; border-radius: 12px; overflow: hidden;">
      <div style="padding: 32px;">
        <h1 style="color: #f9fafb; font-size: 20px; font-weight: 600; margin: 0 0 16px;">Tu código para ver tus entradas</h1>
        <p style="color: #d1d5db; font-size: 15px; margin: 0 0 16px;">Ingresá este código en Mis entradas para ver tus compras:</p>
        <p style="font-family: monospace; font-size: 32px; font-weight: 700; letter-spacing: 8px; color: #ffffff; background: #001a40; border-radius: 8px; padding: 16px; text-align: center; margin: 0;">${code}</p>
        <p style="color: #d1d5db; font-size: 15px; margin: 16px 0 0;">Vence en 10 minutos. Si no pediste este código, ignorá este email.</p>
      </div>
      <div style="padding: 0 32px 24px;">
        <p style="color: #6b7280; font-size: 12px; margin: 0;">Este es un email automático de Libres Tickets.</p>
      </div>
    </div>`;
}
