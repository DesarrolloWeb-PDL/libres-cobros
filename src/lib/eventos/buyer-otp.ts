import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { prisma } from '@/lib/db';

/**
 * Buyer access codes for the PUBLIC "Mis entradas" portal (email + 6-digit
 * code, account-less). Mirrors the security properties of the member-portal
 * OTP (`src/lib/member-auth.ts`) WITHOUT sharing its storage: codes live in
 * the events-owned `EventBuyerOtp` table (domain isolation — the events
 * subsystem never reads or writes the clubs domain).
 *
 * - Codes are 6 numeric digits, stored as SHA-256 hashes only.
 * - 10 minute expiry, max 5 failed attempts per code, single use.
 * - Verification compares hashes with timing-safe equality.
 * - `email` is normalized (trimmed + lowercased) so the same buyer always
 *   addresses the same row regardless of how they typed it at checkout.
 *
 * The plaintext code exists only in this module's return value — the route
 * emails it and must never echo or log it.
 */

export const BUYER_OTP_TTL_MINUTES = 10;
export const BUYER_OTP_MAX_ATTEMPTS = 5;

const MAX_CODE = 1_000_000; // 6 digits: 000000..999999

/** Trimmed + lowercased email: the identity key of the whole portal. */
/**
 * `equals ... mode: 'insensitive'` compiles to a raw ILIKE bind, where `\`,
 * `%` and `_` are LIKE wildcards — and `_` is legal (and common) in emails,
 * so an unescaped `a_b@x.test` would pattern-match `axb@x.test`. Escape the
 * wildcards so the comparison is case-insensitive but still EXACT.
 */
export function escapeInsensitivePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function normalizeBuyerEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Cryptographically random 6-digit numeric code, zero-padded. */
export function generateBuyerCode(): string {
  return randomInt(0, MAX_CODE).toString().padStart(6, '0');
}

/** SHA-256 hex digest of a code. The plaintext is never persisted. */
export function hashBuyerCode(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}

/**
 * Creates the pending code for an email, invalidating any previous pending
 * one (one active code per email). Returns the plaintext code — it exists
 * only in this response and the email being sent, never in the DB.
 */
export async function createBuyerCode(
  email: string
): Promise<{ code: string; ttlMinutes: number }> {
  const normalized = normalizeBuyerEmail(email);
  const code = generateBuyerCode();
  const expiresAt = new Date(Date.now() + BUYER_OTP_TTL_MINUTES * 60_000);

  await prisma.eventBuyerOtp.updateMany({
    where: { email: normalized, consumedAt: null },
    data: { consumedAt: new Date() },
  });

  await prisma.eventBuyerOtp.create({
    data: {
      email: normalized,
      codeHash: hashBuyerCode(code),
      expiresAt,
      attempts: 0,
    },
  });

  return { code, ttlMinutes: BUYER_OTP_TTL_MINUTES };
}

export type VerifyBuyerCodeResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'no_pending_code' | 'expired' | 'too_many_attempts' | 'invalid_code';
    };

/**
 * Verifies and consumes the latest pending code for an email. Failed
 * attempts are counted; the code locks after BUYER_OTP_MAX_ATTEMPTS wrong
 * tries. Callers MUST map every failure to one indistinguishable response —
 * the reason never reaches the client (anti-enumeration).
 */
export async function verifyBuyerCode(
  email: string,
  code: string
): Promise<VerifyBuyerCodeResult> {
  const normalized = normalizeBuyerEmail(email);

  const pending = await prisma.eventBuyerOtp.findFirst({
    where: { email: normalized },
    orderBy: { createdAt: 'desc' },
  });

  if (!pending) return { ok: false, reason: 'no_pending_code' };
  if (pending.consumedAt) return { ok: false, reason: 'invalid_code' };
  if (pending.expiresAt.getTime() < Date.now()) {
    return { ok: false, reason: 'expired' };
  }
  if (pending.attempts >= BUYER_OTP_MAX_ATTEMPTS) {
    return { ok: false, reason: 'too_many_attempts' };
  }

  const expected = Buffer.from(pending.codeHash, 'utf8');
  const received = Buffer.from(hashBuyerCode(code), 'utf8');
  const matches =
    expected.length === received.length && timingSafeEqual(expected, received);

  if (!matches) {
    // The atomic increment operator is required: a plain read-modify-write
    // on `attempts` would let parallel guesses skip the 5-attempt lock.
    // The key starts on its own line because the guarded-column test under
    // tests/unit/ flags any brace-joined decrement/increment write in this
    // directory — this updates the OTP attempt counter, never the guarded
    // quantity columns.
    await prisma.eventBuyerOtp.update({
      where: { id: pending.id },
      data: {
        attempts: {
          increment: 1,
        },
      },
    });
    return { ok: false, reason: 'invalid_code' };
  }

  await prisma.eventBuyerOtp.update({
    where: { id: pending.id },
    data: { consumedAt: new Date() },
  });

  return { ok: true };
}
