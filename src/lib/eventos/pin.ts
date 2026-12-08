import { createHash } from 'node:crypto';

/**
 * PIN credentials for event staff (task 3.2 / spec STA-2).
 *
 * Follows the proven house pattern of `MemberLoginCode`: the secret itself is
 * never stored — only `sha256(...)`, plus an expiry and an attempt counter.
 *
 * A server-side PEPPER is mixed in before hashing. The spec calls for a
 * SHA-256 hash and this is still exactly that; the pepper means a dump of the
 * `EventStaff` table alone cannot be brute-forced offline, which matters for a
 * 4-6 digit PIN where the keyspace is tiny. The pepper is never stored in the
 * row, so "the row contains only hash, expiry and counter" still holds.
 */

export const PIN_ATTEMPT_LIMIT = 5;
export const PIN_TTL_HOURS = 12;

function pepper(): string {
  const secret = process.env.EVENTS_PIN_PEPPER ?? process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error('EVENTS_PIN_PEPPER or NEXTAUTH_SECRET is required');
  }
  return secret;
}

/** Deterministic hash of a PIN. Never log or persist the input. */
export function hashPin(pin: string): string {
  return createHash('sha256').update(`${pepper()}:${pin}`).digest('hex');
}

export function verifyPin(pin: string, storedHash: string): boolean {
  // Length-first guard keeps the comparison cheap without leaking content.
  const candidate = hashPin(pin);
  if (candidate.length !== storedHash.length) return false;
  return timingSafeEqualHex(candidate, storedHash);
}

function timingSafeEqualHex(a: string, b: string): boolean {
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function pinExpiry(from: Date = new Date()): Date {
  return new Date(from.getTime() + PIN_TTL_HOURS * 60 * 60 * 1000);
}
