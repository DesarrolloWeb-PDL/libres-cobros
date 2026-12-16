import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { compare } from 'bcryptjs';
import { Prisma } from '@prisma/client';

const { mockPrisma, mockRateLimit } = vi.hoisted(() => ({
  mockPrisma: {
    club: { findUnique: vi.fn() },
    adminUser: { findUnique: vi.fn(), create: vi.fn() },
    plan: { createMany: vi.fn() },
    siteConfig: { createMany: vi.fn() },
    eventOrganizer: { create: vi.fn() },
    $transaction: vi.fn(),
  },
  mockRateLimit: vi.fn(() => ({ success: true })),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mockRateLimit }));

import { POST } from '@/app/api/register/route';

/** Obvious fakes only — no real credentials exist in these fixtures. */
const FAKE_PASSWORD = 'fake-organizer-pass-123';
const ORGANIZER_EMAIL = 'pena@ejemplo.com';

function makeRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest('http://localhost/api/register', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** Runs the transaction callback against a recording tx double. */
function installTransaction() {
  const tx = {
    club: {
      create: vi.fn().mockResolvedValue({
        id: 'club-new',
        name: 'Club Libres',
        siglas: null,
        slug: 'club-libres',
        primaryColor: '#582694',
        createdAt: new Date('2026-12-16T00:00:00.000Z'),
      }),
    },
    adminUser: { create: vi.fn().mockResolvedValue({ id: 'user-new' }) },
    plan: { createMany: vi.fn().mockResolvedValue({ count: 3 }) },
    siteConfig: { createMany: vi.fn().mockResolvedValue({ count: 0 }) },
    eventOrganizer: { create: vi.fn().mockResolvedValue({ id: 'org-new' }) },
  };
  mockPrisma.$transaction.mockImplementation(async (fn: (t: typeof tx) => Promise<unknown>) =>
    fn(tx)
  );
  return tx;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRateLimit.mockReturnValue({ success: true });
  mockPrisma.club.findUnique.mockResolvedValue(null);
  mockPrisma.adminUser.findUnique.mockResolvedValue(null);
});

describe('POST /api/register — organizer mode', () => {
  it('creates the AdminUser and its EventOrganizer in ONE transaction', async () => {
    const tx = installTransaction();
    tx.adminUser.create.mockResolvedValue({
      id: 'user-new',
      email: ORGANIZER_EMAIL,
      name: 'Pena Vecinal',
      role: 'ADMIN',
    });
    tx.eventOrganizer.create.mockResolvedValue({ id: 'org-new', name: 'Pena Vecinal' });

    const res = await POST(
      makeRequest({
        kind: 'organizer',
        name: 'Pena Vecinal',
        email: ORGANIZER_EMAIL,
        password: FAKE_PASSWORD,
      })
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);

    // AdminUser: role ADMIN, NO institution, password already hashed.
    expect(tx.adminUser.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        email: ORGANIZER_EMAIL,
        name: 'Pena Vecinal',
        role: 'ADMIN',
        clubId: null,
        mustChangePassword: false,
      }),
    });

    // EventOrganizer: owned by that user, no club link.
    expect(tx.eventOrganizer.create).toHaveBeenCalledWith({
      data: { name: 'Pena Vecinal', email: ORGANIZER_EMAIL, ownerUserId: 'user-new' },
    });

    // No club row is ever touched in organizer mode.
    expect(tx.club.create).not.toHaveBeenCalled();
    expect(tx.plan.createMany).not.toHaveBeenCalled();
    expect(tx.siteConfig.createMany).not.toHaveBeenCalled();
    expect(mockPrisma.club.findUnique).not.toHaveBeenCalled();
  });

  it('hashes the password (stored value is not the plaintext) and never echoes it', async () => {
    const tx = installTransaction();

    const res = await POST(
      makeRequest({
        kind: 'organizer',
        name: 'Pena Vecinal',
        email: ORGANIZER_EMAIL,
        password: FAKE_PASSWORD,
      })
    );
    const body = await res.json();

    const written = tx.adminUser.create.mock.calls[0][0] as {
      data: { passwordHash: string };
    };
    const stored = written.data.passwordHash;

    // bcryptjs at the same cost as the club flow, and never the plaintext.
    expect(stored).toMatch(/^\$2b\$12\$/);
    expect(stored).not.toBe(FAKE_PASSWORD);
    expect(await compare(FAKE_PASSWORD, stored)).toBe(true);

    // The response carries no credential material at all.
    const raw = JSON.stringify(body);
    expect(raw).not.toContain(FAKE_PASSWORD);
    expect(raw).not.toContain(stored);
    expect(body).not.toHaveProperty('tempPassword');
    expect(body).not.toHaveProperty('password');
  });

  it('answers 409 DUPLICATE_EMAIL when the account already exists', async () => {
    installTransaction();
    mockPrisma.adminUser.findUnique.mockResolvedValue({ id: 'existing-user' });

    const res = await POST(
      makeRequest({
        kind: 'organizer',
        name: 'Otra Pena',
        email: ORGANIZER_EMAIL,
        password: FAKE_PASSWORD,
      })
    );
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.code).toBe('DUPLICATE_EMAIL');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('validates the organizer payload with the house error shape (400)', async () => {
    installTransaction();

    const res = await POST(
      makeRequest({ kind: 'organizer', name: '', email: 'not-an-email', password: 'corta' })
    );
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('maps a duplicate-email race inside the transaction to 409', async () => {
    installTransaction();
    mockPrisma.$transaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed on the fields: (`email`)', {
        code: 'P2002',
        clientVersion: '7.10.0',
        meta: { target: ['email'] },
      })
    );

    const res = await POST(
      makeRequest({
        kind: 'organizer',
        name: 'Pena Vecinal',
        email: ORGANIZER_EMAIL,
        password: FAKE_PASSWORD,
      })
    );
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.code).toBe('DUPLICATE_EMAIL');
  });
});

describe('POST /api/register — club mode stays byte-identical', () => {
  it('a body without `kind` runs the full club flow with a temp password', async () => {
    const tx = installTransaction();
    tx.adminUser.create.mockResolvedValue({
      id: 'admin-new',
      email: 'admin@club.com',
      name: 'Juan Perez',
      role: 'ADMIN',
    });

    const res = await POST(
      makeRequest({
        name: 'Club Libres',
        slug: 'club-libres',
        email: 'admin@club.com',
        adminName: 'Juan Perez',
      })
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(typeof body.tempPassword).toBe('string');
    expect(mockPrisma.club.findUnique).toHaveBeenCalledWith({
      where: { slug: 'club-libres' },
    });
    expect(tx.club.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: 'Club Libres', slug: 'club-libres', status: 'PENDING' }),
    });
    expect(tx.adminUser.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        role: 'ADMIN',
        mustChangePassword: true,
        clubId: 'club-new',
      }),
    });
    expect(tx.plan.createMany).toHaveBeenCalledTimes(1);
    expect(tx.siteConfig.createMany).toHaveBeenCalledTimes(1);

    // The club flow never creates an organizer.
    expect(tx.eventOrganizer.create).not.toHaveBeenCalled();
  });

  it('`kind: "club"` behaves exactly like an absent kind', async () => {
    const tx = installTransaction();
    tx.adminUser.create.mockResolvedValue({
      id: 'admin-new',
      email: 'admin@club.com',
      name: 'Juan Perez',
      role: 'ADMIN',
    });

    const res = await POST(
      makeRequest({
        kind: 'club',
        name: 'Club Libres',
        slug: 'club-libres',
        email: 'admin@club.com',
        adminName: 'Juan Perez',
      })
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(typeof body.tempPassword).toBe('string');
    expect(tx.club.create).toHaveBeenCalledTimes(1);
    expect(tx.eventOrganizer.create).not.toHaveBeenCalled();
  });
});
