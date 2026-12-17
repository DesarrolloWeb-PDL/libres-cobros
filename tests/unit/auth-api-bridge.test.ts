/** @vitest-environment node */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SignJWT } from 'jose';

const { mockPrisma, mockCompare, mockFetch } = vi.hoisted(() => ({
  mockPrisma: {
    adminUser: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    club: {
      findUnique: vi.fn(),
    },
  },
  mockCompare: vi.fn(),
  mockFetch: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('bcryptjs', () => ({ compare: mockCompare, hash: vi.fn() }));

import { authOptions } from '@/lib/auth';

// Fully fictitious credentials — no real account, service, or secret here.
const AUTH_API_URL = 'http://auth-api.test:4000';
const TEST_JWT_SECRET = 'test-only-auth-jwt-secret-0123456789';
const EMAIL = 'ana.ejemplo@correo.test';
const PASSWORD = 'Fictitious-P@ssw0rd-2026';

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

async function signAccessToken(
  claims: { sub: string; email: string; role: string },
  options: { secret?: string; issuer?: string } = {}
) {
  return new SignJWT({ email: claims.email, role: claims.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.sub)
    .setIssuer(options.issuer ?? 'auth-api')
    .setAudience('api-clients')
    .setIssuedAt()
    .setExpirationTime('15m')
    .sign(new TextEncoder().encode(options.secret ?? TEST_JWT_SECRET));
}

function okResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body } as Response;
}

function errorResponse(status: number, body: unknown) {
  return { ok: false, status, json: async () => body } as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.AUTH_API_URL = AUTH_API_URL;
  process.env.AUTH_JWT_SECRET = TEST_JWT_SECRET;
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockResolvedValue(
    okResponse({ accessToken: 'placeholder-replaced-per-test', refreshToken: 'r', user: {} })
  );
  mockCompare.mockResolvedValue(true);
  mockPrisma.adminUser.findUnique.mockResolvedValue(LOCAL_USER);
  mockPrisma.club.findUnique.mockResolvedValue({ status: 'ACTIVE' });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.AUTH_API_URL;
  delete process.env.AUTH_JWT_SECRET;
});

describe('bridge mode (AUTH_API_URL set)', () => {
  it('proxies credentials to auth-api and returns the local session shape', async () => {
    const accessToken = await signAccessToken({
      sub: 'auth-api-user-9',
      email: EMAIL,
      role: 'ADMIN',
    });
    mockFetch.mockResolvedValue(okResponse({ accessToken }));

    const result = await authorize({ email: EMAIL, password: PASSWORD });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${AUTH_API_URL}/login`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ email: EMAIL, password: PASSWORD });
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');

    // Identity (id/role/institutionId) comes from the local AdminUser.
    expect(mockPrisma.adminUser.findUnique).toHaveBeenCalledWith({
      where: { email: EMAIL },
    });
    expect(result).toEqual({
      id: LOCAL_USER.id,
      email: LOCAL_USER.email,
      name: LOCAL_USER.name,
      role: LOCAL_USER.role,
      institutionId: null,
      mustChangePassword: false,
    });

    // The password is checked by auth-api only — never by local bcrypt.
    expect(mockCompare).not.toHaveBeenCalled();
  });

  it('never logs the password or the access token', async () => {
    const accessToken = await signAccessToken({
      sub: 'auth-api-user-9',
      email: EMAIL,
      role: 'ADMIN',
    });
    mockFetch.mockResolvedValue(okResponse({ accessToken }));

    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {})
    );

    await authorize({ email: EMAIL, password: PASSWORD });

    for (const spy of spies) {
      for (const call of spy.mock.calls) {
        for (const arg of call) {
          expect(String(arg)).not.toContain(PASSWORD);
          expect(String(arg)).not.toContain(accessToken);
        }
      }
    }
  });

  it('rejects a token signed with a different secret (local verification)', async () => {
    const accessToken = await signAccessToken(
      { sub: 'auth-api-user-9', email: EMAIL, role: 'ADMIN' },
      { secret: 'some-other-secret-not-shared-with-auth-api' }
    );
    mockFetch.mockResolvedValue(okResponse({ accessToken }));

    const result = await authorize({ email: EMAIL, password: PASSWORD });

    expect(result).toBeNull();
    // No identity resolution happens for an unverified token.
    expect(mockPrisma.adminUser.findUnique).not.toHaveBeenCalled();
    expect(mockCompare).not.toHaveBeenCalled();
  });

  it('rejects a valid token issued for a different email', async () => {
    const accessToken = await signAccessToken({
      sub: 'auth-api-user-9',
      email: 'otra.persona@correo.test',
      role: 'ADMIN',
    });
    mockFetch.mockResolvedValue(okResponse({ accessToken }));

    const result = await authorize({ email: EMAIL, password: PASSWORD });

    expect(result).toBeNull();
    expect(mockPrisma.adminUser.findUnique).not.toHaveBeenCalled();
  });

  it('rejects a valid auth-api login with no matching account (no auto-provisioning)', async () => {
    const accessToken = await signAccessToken({
      sub: 'auth-api-user-9',
      email: EMAIL,
      role: 'ADMIN',
    });
    mockFetch.mockResolvedValue(okResponse({ accessToken }));
    mockPrisma.adminUser.findUnique.mockResolvedValue(null);

    const result = await authorize({ email: EMAIL, password: PASSWORD });

    // Same generic error as a wrong password: no account-existence oracle.
    expect(result).toBeNull();
    expect(mockPrisma.adminUser.create).not.toHaveBeenCalled();
    expect(mockCompare).not.toHaveBeenCalled();
  });

  it('degrades to null when auth-api is unreachable, without bcrypt fallback', async () => {
    mockFetch.mockRejectedValue(new Error('connect ECONNREFUSED auth-api.test:4000'));

    const result = await authorize({ email: EMAIL, password: PASSWORD });

    expect(result).toBeNull();
    expect(mockCompare).not.toHaveBeenCalled();
    expect(mockPrisma.adminUser.findUnique).not.toHaveBeenCalled();
  });

  it('degrades to null on an auth-api error response (wrong password upstream)', async () => {
    mockFetch.mockResolvedValue(
      errorResponse(401, { error: 'invalid_credentials', message: 'Invalid email or password' })
    );

    const result = await authorize({ email: EMAIL, password: PASSWORD });

    expect(result).toBeNull();
    expect(mockPrisma.adminUser.findUnique).not.toHaveBeenCalled();
  });

  it('degrades to null when AUTH_JWT_SECRET is missing (never trusts the raw token)', async () => {
    const accessToken = await signAccessToken({
      sub: 'auth-api-user-9',
      email: EMAIL,
      role: 'ADMIN',
    });
    mockFetch.mockResolvedValue(okResponse({ accessToken }));
    delete process.env.AUTH_JWT_SECRET;

    const result = await authorize({ email: EMAIL, password: PASSWORD });

    expect(result).toBeNull();
    expect(mockPrisma.adminUser.findUnique).not.toHaveBeenCalled();
  });

  it('keeps the club status gate after the bridge check', async () => {
    const accessToken = await signAccessToken({
      sub: 'auth-api-user-9',
      email: EMAIL,
      role: 'ADMIN',
    });
    mockFetch.mockResolvedValue(okResponse({ accessToken }));
    mockPrisma.adminUser.findUnique.mockResolvedValue({ ...LOCAL_USER, clubId: 'club-1' });
    mockPrisma.club.findUnique.mockResolvedValue({ status: 'PENDING' });

    await expect(authorize({ email: EMAIL, password: PASSWORD })).rejects.toThrow(
      'Tu institución está pendiente de aprobación'
    );
  });
});

describe('legacy mode (AUTH_API_URL unset)', () => {
  beforeEach(() => {
    delete process.env.AUTH_API_URL;
  });

  it('checks the password locally with bcrypt and never calls auth-api', async () => {
    const result = await authorize({ email: EMAIL, password: PASSWORD });

    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockPrisma.adminUser.findUnique).toHaveBeenCalledWith({
      where: { email: EMAIL },
    });
    expect(mockCompare).toHaveBeenCalledWith(PASSWORD, LOCAL_USER.passwordHash);
    expect(result).toEqual({
      id: LOCAL_USER.id,
      email: LOCAL_USER.email,
      name: LOCAL_USER.name,
      role: LOCAL_USER.role,
      institutionId: null,
      mustChangePassword: false,
    });
  });

  it('returns null when the local password does not match', async () => {
    mockCompare.mockResolvedValue(false);

    const result = await authorize({ email: EMAIL, password: PASSWORD });

    expect(result).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns null when the local account does not exist', async () => {
    mockPrisma.adminUser.findUnique.mockResolvedValue(null);

    const result = await authorize({ email: EMAIL, password: PASSWORD });

    expect(result).toBeNull();
    expect(mockCompare).not.toHaveBeenCalled();
  });
});
