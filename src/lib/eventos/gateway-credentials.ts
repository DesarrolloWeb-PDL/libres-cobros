/**
 * Organizer-owned gateway credentials (Phase 4 public checkout / webhooks).
 *
 * DECISION (option B): event payments are collected in the ORGANIZER's own
 * Mercado Pago / Stripe account — never the platform's. Credentials therefore
 * live on `EventGatewayCredential` (one row per organizer per gateway), NOT in
 * `SiteConfig`: the club-scoped `SiteConfig` gateway keys belong to the fee
 * domain and must never be read from event code (spec TIC-3 / design D2).
 *
 * ENCRYPTION AT REST
 *
 * The AES-256-GCM + HKDF-SHA256 technique is the one proven by
 * `src/lib/arca-crypto.ts`. It is re-implemented here rather than imported
 * because that module's key derivation is bound to `ARCA_STORAGE_SECRET` and
 * the `arca-storage-key-v1` HKDF info: reusing it would couple event secrets
 * to the ARCA domain (rotating one would rotate the other) and
 * `src/lib/arca-crypto.ts` is outside this change's edit surface. The format
 * is byte-compatible in shape:
 *
 *   v1:<base64(salt)>:<base64(iv)>:<base64(authTag)>:<base64(ciphertext)>
 *
 * Wrapping key: `EVENTS_GATEWAY_STORAGE_SECRET`, falling back to
 * `NEXTAUTH_SECRET` (already required to be a strong random value) — the same
 * fallback pattern `qr.ts` and `guard.ts` use. Both are server-only.
 */

import crypto from 'node:crypto';
import { prisma } from '@/lib/db';

const CIPHER = 'aes-256-gcm';
const IV_LENGTH = 16;
const SALT_LENGTH = 32;
const CURRENT_VERSION = 'v1';
// HKDF domain separator: distinct from ARCA's so the two derivations never
// produce the same key material from the same input secret.
const INFO = Buffer.from('events-gateway-storage-key-v1', 'utf8');

/** Gateways an organizer can hold credentials for (mirrors `EventGateway`). */
export type EventGatewayName = 'MERCADOPAGO' | 'STRIPE';

function resolveStorageSecret(): string {
  const secret = process.env.EVENTS_GATEWAY_STORAGE_SECRET || process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error('EVENTS_GATEWAY_STORAGE_SECRET (or NEXTAUTH_SECRET fallback) is not configured');
  }
  return secret;
}

function deriveKey(secret: string, salt: Buffer): Buffer {
  const derived = crypto.hkdfSync('sha256', Buffer.from(secret, 'utf8'), salt, INFO, 32);
  return Buffer.from(derived);
}

/**
 * Encrypt a gateway secret for storage. Returns the same compact
 * colon-delimited layout as the ARCA helper; empty values pass through
 * unchanged so callers can store "" as "not configured".
 */
export function encryptGatewaySecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';

  const secret = resolveStorageSecret();
  const salt = crypto.randomBytes(SALT_LENGTH);
  const iv = crypto.randomBytes(IV_LENGTH);
  const key = deriveKey(secret, salt);

  const cipher = crypto.createCipheriv(CIPHER, key, iv);
  const ciphertext = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const b64 = (buf: Buffer) => buf.toString('base64');
  return [CURRENT_VERSION, b64(salt), b64(iv), b64(authTag), b64(ciphertext)].join(':');
}

/**
 * Decrypt a value produced by `encryptGatewaySecret`. Returns '' for empty
 * input; throws on unsupported format, tampered ciphertext or wrong key —
 * a credential that cannot be decrypted must surface as a configuration
 * error, never as a silently empty secret that "works" as no credential.
 */
export function decryptGatewaySecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';

  const parts = trimmed.split(':');
  if (parts.length !== 5 || parts[0] !== CURRENT_VERSION) {
    throw new Error('Unsupported event gateway secret encryption format');
  }

  const [, saltB64, ivB64, authTagB64, ciphertextB64] = parts;
  const secret = resolveStorageSecret();
  const salt = Buffer.from(saltB64, 'base64');
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(authTagB64, 'base64');
  const ciphertext = Buffer.from(ciphertextB64, 'base64');
  const key = deriveKey(secret, salt);

  const decipher = crypto.createDecipheriv(CIPHER, key, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

/** True when the value carries the encrypted layout (never echo secrets to UIs). */
export function isEncryptedGatewaySecret(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  const parts = trimmed.split(':');
  return parts.length === 5 && parts[0] === CURRENT_VERSION;
}

export interface OrganizerGatewaySecrets {
  /** API credential: MP access token / Stripe secret key. */
  secret: string;
  /** Signature-verification credential: MP client secret / Stripe whsec. */
  webhookSecret: string | null;
}

/**
 * Loads and decrypts one organizer's credentials for one gateway.
 * Returns null when the organizer has no row for that gateway — callers map
 * that to "gateway not configured for this organizer" (409), never to a
 * platform fallback.
 */
export async function getOrganizerGatewaySecrets(
  organizerId: string,
  gateway: EventGatewayName
): Promise<OrganizerGatewaySecrets | null> {
  const row = await prisma.eventGatewayCredential.findUnique({
    where: { organizerId_gateway: { organizerId, gateway } },
    select: { secret: true, webhookSecret: true },
  });

  if (!row) return null;

  return {
    secret: decryptGatewaySecret(row.secret),
    webhookSecret: row.webhookSecret ? decryptGatewaySecret(row.webhookSecret) : null,
  };
}

/**
 * Stores (or rotates) an organizer's credentials for one gateway, encrypted
 * at rest. No HTTP surface exists for this yet (organizer credential ABM is
 * outside this unit's edit surface) — provisioning goes through seed/tooling
 * calling this helper, so the plaintext never lands in a migration or a log.
 */
export async function upsertOrganizerGatewaySecrets(
  organizerId: string,
  gateway: EventGatewayName,
  secrets: { secret: string; webhookSecret?: string | null }
): Promise<void> {
  const webhookSecret =
    secrets.webhookSecret && secrets.webhookSecret.trim()
      ? encryptGatewaySecret(secrets.webhookSecret)
      : null;

  await prisma.eventGatewayCredential.upsert({
    where: { organizerId_gateway: { organizerId, gateway } },
    create: {
      organizerId,
      gateway,
      secret: encryptGatewaySecret(secrets.secret),
      webhookSecret,
    },
    update: {
      secret: encryptGatewaySecret(secrets.secret),
      webhookSecret,
    },
  });
}
