import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Signed buyer session for the public "Mis entradas" portal. Same HMAC
 * construction as the signed STAFF session (`src/lib/eventos/guard.ts`) —
 * base64url payload + HMAC-SHA256 signature, absolute expiry, fail-closed
 * verification — but its payload scope is the buyer's EMAIL instead of a
 * staff assignment, and it carries no roles or event ids.
 *
 * The session is the ONLY thing the list endpoint trusts to decide which
 * orders a caller may see: every query is filtered by `session.email`, so a
 * buyer can never address another buyer's orders.
 */

export const EVENT_BUYER_SESSION_COOKIE = 'event_buyer_session';
/** Buyer sessions are short-lived: re-verifying by email is cheap. */
export const EVENT_BUYER_SESSION_TTL_SECONDS = 24 * 60 * 60;

export interface EventBuyerContext {
  kind: 'buyer';
  /** Normalized (trimmed + lowercased) email the session is scoped to. */
  email: string;
  /** Epoch seconds. */
  exp: number;
}

function sessionSecret(): string {
  const secret = process.env.EVENTS_SESSION_SECRET ?? process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error('EVENTS_SESSION_SECRET or NEXTAUTH_SECRET is required');
  }
  return secret;
}

function signBody(body: string): string {
  return createHmac('sha256', sessionSecret()).update(body).digest('base64url');
}

/** Builds an HMAC-signed buyer session token with an absolute expiry. */
export function createEventBuyerSession(
  email: string,
  ttlSeconds: number = EVENT_BUYER_SESSION_TTL_SECONDS
): string {
  const payload: EventBuyerContext = {
    kind: 'buyer',
    email,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${signBody(body)}`;
}

/**
 * Verifies signature, expiry, kind and shape. Returns null on any failure —
 * a tampered, expired or malformed token is simply "no session".
 */
export function verifyEventBuyerSession(
  token: string | null | undefined
): EventBuyerContext | null {
  if (!token) return null;

  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;

  const body = token.slice(0, dot);
  const provided = token.slice(dot + 1);
  const expected = signBody(body);

  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (parsed.kind !== 'buyer') return null;
  if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) {
    return null;
  }
  if (typeof parsed.email !== 'string' || parsed.email.length === 0) return null;

  return { kind: 'buyer', email: parsed.email, exp: parsed.exp };
}

/** Reads and verifies the buyer session from a request's Cookie header. */
export function getEventBuyerSessionFromRequest(request: Request): EventBuyerContext | null {
  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === EVENT_BUYER_SESSION_COOKIE) {
      // Fail closed: malformed percent-escaping is simply "no session", never
      // a thrown URIError turning the route into a 500.
      try {
        return verifyEventBuyerSession(decodeURIComponent(rest.join('=')));
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** The `Set-Cookie` value for a freshly verified buyer session. */
export function issueEventBuyerSessionCookie(email: string): string {
  const maxAge = EVENT_BUYER_SESSION_TTL_SECONDS;
  return `${EVENT_BUYER_SESSION_COOKIE}=${createEventBuyerSession(email)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

/** Clears the buyer session (used by "Cambiar email"). */
export function clearEventBuyerSessionCookie(): string {
  return `${EVENT_BUYER_SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}
