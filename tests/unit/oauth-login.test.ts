/**
 * OAuth login (Google / Facebook) through the auth-api bridge.
 *
 * Covers the three seams of the feature: the accessToken path inside the
 * NextAuth `authorize`, the bridge-gated OAuth buttons on the login page,
 * and the /oauth/callback client page (fragment read + scrub + one-shot
 * signIn). Fully fictitious tokens, emails, and test-only secrets.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { createHmac } from 'node:crypto';

/**
 * vitest's jsdom environment shadows the global `Uint8Array` with jsdom's
 * realm copy while `TextEncoder` stays Node's, so jose's
 * `instanceof Uint8Array` checks reject every byte array it produces.
 * Restore Node's constructor (Buffer's prototype chain) so jose verifies
 * tokens here exactly as it does under the node environment.
 */
const NodeUint8Array = Object.getPrototypeOf(Buffer.prototype)
  .constructor as Uint8ArrayConstructor;
globalThis.Uint8Array = NodeUint8Array;

const { mockPrisma, mockCompare, mockFetch, mockSignIn, mockRouter } = vi.hoisted(() => ({
  mockPrisma: {
    adminUser: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
    },
    club: {
      findUnique: vi.fn(),
    },
  },
  mockCompare: vi.fn(),
  mockFetch: vi.fn(),
  mockSignIn: vi.fn(),
  mockRouter: {
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
  },
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('bcryptjs', () => ({ compare: mockCompare, hash: vi.fn() }));
vi.mock('next-auth/react', () => ({ signIn: mockSignIn }));
vi.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
}));

import { authOptions } from '@/lib/auth';
import AdminLoginPage from '@/app/(auth)/login/page';
import OAuthCallbackPage from '@/app/oauth/callback/page';

const AUTH_API_URL = 'http://auth-api.test:4000';
const TEST_JWT_SECRET = 'test-only-auth-jwt-secret-0123456789';
const EMAIL = 'ana.ejemplo@correo.test';
const ACCESS_TOKEN = 'fictitious-oauth-access-token';

const LOCAL_USER = {
  id: 'local-user-1',
  email: EMAIL,
  name: 'Ana Ejemplo',
  passwordHash: '$2b$12$fakeLocalHashForTestsOnly0000000000000000000000000',
  role: 'ADMIN' as const,
  clubId: null as string | null,
  mustChangePassword: false,
};

// next-auth v4's CredentialsProvider stubs `authorize` with `() => null`;
// the real implementation lives on the nested `options` object.
type Authorize = (credentials: Record<string, string>) => Promise<Record<string, unknown> | null>;
const provider = authOptions.providers.find((p) => p.id === 'credentials') as
  | { options?: { authorize?: Authorize } }
  | undefined;

if (!provider?.options?.authorize) {
  throw new Error('credentials authorize not found');
}

const authorize = provider.options.authorize;

function signAccessToken(
  claims: { sub: string; email: string; role: string },
  options: { secret?: string; expiresAt?: number } = {}
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      sub: claims.sub,
      email: claims.email,
      role: claims.role,
      iss: 'auth-api',
      aud: 'api-clients',
      iat: now,
      exp: options.expiresAt ?? now + 15 * 60,
    })
  ).toString('base64url');
  const signature = createHmac('sha256', options.secret ?? TEST_JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.AUTH_API_URL = AUTH_API_URL;
  process.env.AUTH_JWT_SECRET = TEST_JWT_SECRET;
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as Response);
  mockCompare.mockResolvedValue(true);
  mockPrisma.adminUser.findUnique.mockResolvedValue(LOCAL_USER);
  mockPrisma.adminUser.findMany.mockResolvedValue([LOCAL_USER]);
  mockPrisma.club.findUnique.mockResolvedValue({ status: 'ACTIVE' });
  mockSignIn.mockResolvedValue({ ok: true, error: null, status: 200, url: '/admin/eventos' });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
  delete process.env.AUTH_API_URL;
  delete process.env.AUTH_JWT_SECRET;
});

describe('authorize with an OAuth accessToken (bridge active)', () => {
  it('verifies the token locally and returns the local session shape', async () => {
    const accessToken = signAccessToken({
      sub: 'auth-api-user-9',
      email: EMAIL,
      role: 'ADMIN',
    });

    const result = await authorize({ accessToken });

    // Identity comes from the local AdminUser matched BY EMAIL.
    expect(mockPrisma.adminUser.findMany).toHaveBeenCalledWith({
      where: { email: { equals: EMAIL, mode: 'insensitive' } },
    });
    expect(result).toEqual({
      id: LOCAL_USER.id,
      email: LOCAL_USER.email,
      name: LOCAL_USER.name,
      role: LOCAL_USER.role,
      institutionId: null,
      mustChangePassword: false,
    });

    // Local verification only: no auth-api round-trip, no bcrypt, no
    // auto-provisioning.
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockCompare).not.toHaveBeenCalled();
    expect(mockPrisma.adminUser.create).not.toHaveBeenCalled();
  });

  it('rejects a token signed with a different secret (local verification)', async () => {
    const accessToken = signAccessToken(
      { sub: 'auth-api-user-9', email: EMAIL, role: 'ADMIN' },
      { secret: 'some-other-secret-not-shared-with-auth-api' }
    );

    const result = await authorize({ accessToken });

    expect(result).toBeNull();
    expect(mockPrisma.adminUser.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.adminUser.create).not.toHaveBeenCalled();
  });

  it('rejects an expired token', async () => {
    const accessToken = signAccessToken(
      { sub: 'auth-api-user-9', email: EMAIL, role: 'ADMIN' },
      { expiresAt: Math.floor(Date.now() / 1000) - 60 }
    );

    const result = await authorize({ accessToken });

    expect(result).toBeNull();
    expect(mockPrisma.adminUser.findMany).not.toHaveBeenCalled();
  });

  it('rejects a valid token whose email matches no local account (no auto-provisioning)', async () => {
    const accessToken = signAccessToken({
      sub: 'auth-api-user-9',
      email: 'persona.desconocida@correo.test',
      role: 'ADMIN',
    });
    mockPrisma.adminUser.findMany.mockResolvedValue([]);

    const result = await authorize({ accessToken });

    // Same generic error as a wrong password: no account-existence oracle.
    expect(result).toBeNull();
    expect(mockPrisma.adminUser.create).not.toHaveBeenCalled();
    expect(mockCompare).not.toHaveBeenCalled();
  });

  it('rejects the token when the bridge is dormant (AUTH_API_URL unset)', async () => {
    delete process.env.AUTH_API_URL;
    const accessToken = signAccessToken({
      sub: 'auth-api-user-9',
      email: EMAIL,
      role: 'ADMIN',
    });

    const result = await authorize({ accessToken });

    expect(result).toBeNull();
    expect(mockPrisma.adminUser.findMany).not.toHaveBeenCalled();
    expect(mockCompare).not.toHaveBeenCalled();
  });

  it('never logs the access token', async () => {
    const accessToken = signAccessToken({
      sub: 'auth-api-user-9',
      email: EMAIL,
      role: 'ADMIN',
    });

    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {})
    );

    await authorize({ accessToken });

    for (const spy of spies) {
      for (const call of spy.mock.calls) {
        for (const arg of call) {
          expect(String(arg)).not.toContain(accessToken);
        }
      }
    }
  });

  it('keeps the club status gate after the OAuth check', async () => {
    const accessToken = signAccessToken({
      sub: 'auth-api-user-9',
      email: EMAIL,
      role: 'ADMIN',
    });
    mockPrisma.adminUser.findMany.mockResolvedValue([{ ...LOCAL_USER, clubId: 'club-1' }]);
    mockPrisma.club.findUnique.mockResolvedValue({ status: 'PENDING' });

    await expect(authorize({ accessToken })).rejects.toThrow(
      'Tu institución está pendiente de aprobación'
    );
  });

  // Security regressions (independent verifier): the email lookup compiles to
  // ILIKE, so `_` (legal in emails) must be escaped; and case-variant twin
  // accounts must be refused deterministically, never picked at random.
  it('escapes LIKE wildcards so an underscore email cannot match another account', async () => {
    const accessToken = signAccessToken({
      sub: 'auth-api-user-9',
      email: 'a_b@correo.test',
      role: 'ADMIN',
    });
    mockPrisma.adminUser.findMany.mockResolvedValue([]);

    const result = await authorize({ accessToken });

    expect(result).toBeNull();
    expect(mockPrisma.adminUser.findMany).toHaveBeenCalledWith({
      where: { email: { equals: 'a\\_b@correo.test', mode: 'insensitive' } },
    });
  });

  it('refuses an ambiguous identity when two accounts differ only by case', async () => {
    const accessToken = signAccessToken({
      sub: 'auth-api-user-9',
      email: EMAIL,
      role: 'ADMIN',
    });
    mockPrisma.adminUser.findMany.mockResolvedValue([
      LOCAL_USER,
      { ...LOCAL_USER, id: 'admin-twin', email: EMAIL.toUpperCase() },
    ]);

    const result = await authorize({ accessToken });

    expect(result).toBeNull();
    expect(mockPrisma.adminUser.create).not.toHaveBeenCalled();
  });
});

describe('login page OAuth buttons', () => {
  it('renders Google and Facebook entry points with the bridge URLs when active', () => {
    process.env.AUTH_API_URL = `${AUTH_API_URL}/`;

    render(createElement(AdminLoginPage));

    const google = screen.getByRole('link', { name: 'Continuar con Google' });
    const facebook = screen.getByRole('link', { name: 'Continuar con Facebook' });
    expect(google).toHaveAttribute('href', `${AUTH_API_URL}/auth/google`);
    expect(facebook).toHaveAttribute('href', `${AUTH_API_URL}/auth/facebook`);
  });

  it('renders nothing new when the bridge is dormant', () => {
    delete process.env.AUTH_API_URL;

    render(createElement(AdminLoginPage));

    expect(screen.queryByRole('link', { name: /continuar con google/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /continuar con facebook/i })).toBeNull();
    // The password form stays untouched.
    expect(screen.getByRole('button', { name: /ingresar/i })).toBeInTheDocument();
  });
});

describe('/oauth/callback page', () => {
  it('reads the fragment, scrubs it, signs in exactly once and lands on the organizer home', async () => {
    window.history.replaceState(
      null,
      '',
      `/oauth/callback#access_token=${ACCESS_TOKEN}&refresh_token=fictitious-refresh`
    );

    render(createElement(OAuthCallbackPage));

    await waitFor(() =>
      expect(mockSignIn).toHaveBeenCalledWith('credentials', {
        accessToken: ACCESS_TOKEN,
        redirect: false,
      })
    );
    expect(mockSignIn).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/admin/eventos'));

    // The tokens are gone from the URL (and therefore from history/screenshots).
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/oauth/callback');
    for (const call of mockSignIn.mock.calls) {
      expect(String(call)).not.toContain('fictitious-refresh');
    }
  });

  it('shows a plain error with a way back to /login when the fragment has no token', () => {
    window.history.replaceState(null, '', '/oauth/callback');

    render(createElement(OAuthCallbackPage));

    expect(screen.getByText(/no pudimos iniciar sesión/i)).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /volver a iniciar sesión/i })
    ).toHaveAttribute('href', '/login');
    expect(mockSignIn).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('');
  });

  it('shows the same generic error when verification fails, with the fragment scrubbed', async () => {
    mockSignIn.mockResolvedValue({ ok: false, error: 'CredentialsSignin', status: 401, url: '/login' });
    window.history.replaceState(null, '', `/oauth/callback#access_token=${ACCESS_TOKEN}`);

    render(createElement(OAuthCallbackPage));

    await waitFor(() => expect(mockSignIn).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByText(/no pudimos iniciar sesión/i)).toBeInTheDocument()
    );
    expect(
      screen.getByRole('link', { name: /volver a iniciar sesión/i })
    ).toHaveAttribute('href', '/login');
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('');
  });
});
