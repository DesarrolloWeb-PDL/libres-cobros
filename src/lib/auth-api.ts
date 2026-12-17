import { jwtVerify } from 'jose';
import { z } from 'zod';

/**
 * Login bridge client for the standalone auth-api service.
 *
 * Passwords are sent ONLY to AUTH_API_URL and are never stored, hashed,
 * logged, or echoed by this project. The access token returned by auth-api
 * is verified LOCALLY with jose against AUTH_JWT_SECRET (same JWT_SECRET as
 * auth-api) — claims from an unverified token are never trusted.
 *
 * Everything fails to null so the NextAuth authorize flow keeps a single
 * generic error path: auth-api down, HTTP error, malformed body, missing
 * secret, and bad/expired tokens are indistinguishable to the caller.
 */

/** Response contract of `POST ${AUTH_API_URL}/login` on success. */
const LoginResponseSchema = z.object({
  accessToken: z.string().min(1),
});

/** Verified access-token claims (auth-api issues sub/email/role, HS256). */
export type AuthApiClaims = {
  sub: string;
  email: string;
  role: string;
};

const REQUEST_TIMEOUT_MS = 5000;

/**
 * Verify an auth-api access token LOCALLY (jose, shared AUTH_JWT_SECRET,
 * fixed issuer/audience) and return its claims, or null on any failure:
 * missing secret, bad signature, wrong issuer/audience, expired token, or
 * malformed claims. Used by both the password bridge and the OAuth login
 * path. Never logs the token.
 */
export async function verifyAccessToken(
  accessToken: string
): Promise<AuthApiClaims | null> {
  const secret = process.env.AUTH_JWT_SECRET;

  if (!secret || !accessToken) {
    return null;
  }

  try {
    const { payload } = await jwtVerify(
      accessToken,
      new TextEncoder().encode(secret),
      { issuer: 'auth-api', audience: 'api-clients' }
    );

    if (!payload.sub || typeof payload.email !== 'string' || payload.email.trim() === '') {
      return null;
    }

    return {
      sub: payload.sub,
      email: payload.email,
      role: typeof payload.role === 'string' ? payload.role : '',
    };
  } catch {
    // Invalid or expired token.
    return null;
  }
}

/**
 * Proxy credentials to auth-api and return the verified claims, or null on
 * any failure. Never logs the password or the token.
 */
export async function loginThroughAuthApi(
  email: string,
  password: string
): Promise<AuthApiClaims | null> {
  const baseUrl = process.env.AUTH_API_URL;

  if (!baseUrl) {
    return null;
  }

  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      return null;
    }

    const parsed = LoginResponseSchema.safeParse(await response.json());

    if (!parsed.success) {
      return null;
    }

    return verifyAccessToken(parsed.data.accessToken);
  } catch {
    // Network error, timeout, invalid JSON, or failed JWT verification.
    return null;
  }
}
