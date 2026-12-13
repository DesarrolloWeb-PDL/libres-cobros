import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { GET, PUT } from '@/app/api/admin/site-config/route';

/**
 * Task 5.1 (spec EMG-11, design D4) — `event_quote_pricing_enabled` in
 * `/api/admin/site-config`:
 *
 * | Case | What this file pins down                                            |
 * |------|---------------------------------------------------------------------|
 * | A    | listed under the PLATFORM scope, readable, with its description      |
 * | B    | absent row surfaces as `''` (the fail-closed reader maps it to OFF)  |
 * | C    | a SUPER_ADMIN toggle writes ONLY that `SiteConfig` row               |
 *
 * All fictional: an in-memory `SiteConfig` store plus spy delegates for every
 * event-owned model — the toggle must never create, modify, or delete an
 * event, quote, contract, or settlement row.
 */

vi.mock('@/lib/access', () => ({
  requireInstitution: vi.fn(),
  AuthError: class AuthError extends Error {
    constructor(
      public readonly status: number,
      message: string
    ) {
      super(message);
      this.name = 'AuthError';
    }
  },
}));

vi.mock('@/lib/arca', () => ({
  encryptArcaKey: vi.fn((value: string) => `encrypted:${value}`),
}));

vi.mock('@/lib/db', () => {
  type Row = {
    id: string;
    clubId: string | null;
    key: string;
    value: string;
    updatedAt: Date;
  };

  const state: { configs: Row[] } = { configs: [] };

  const reset = () => {
    state.configs.length = 0;
  };

  const findMany = async (query: {
    where: { clubId: string | null; key: { in: string[] } };
  }) =>
    state.configs.filter(
      (c) =>
        c.clubId === query.where.clubId && query.where.key.in.includes(c.key)
    );

  const findFirst = async (where: { where: { clubId: null; key: string } }) =>
    state.configs.find(
      (c) => c.clubId === where.where.clubId && c.key === where.where.key
    ) ?? null;

  const create = async (args: { data: Record<string, unknown> }) => {
    const row = {
      id: `sc-${state.configs.length + 1}`,
      updatedAt: new Date(),
      ...args.data,
    } as Row;
    state.configs.push(row);
    return row;
  };

  const update = async (args: { where: { id: string }; data: Record<string, unknown> }) => {
    const target = state.configs.find((c) => c.id === args.where.id);
    if (target) Object.assign(target, args.data);
    return {
      id: args.where.id,
      clubId: target?.clubId ?? null,
      key: target?.key ?? '',
      ...args.data,
      updatedAt: new Date(),
    } as Row;
  };

  // Every event-owned delegate is a pure spy: any write here is a violation
  // of "Toggle mutates no data" (task 5.1) and fails the test that scans it.
  const eventWrites = () => ({
    create: vi.fn(),
    createMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    upsert: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
  });

  const client = {
    siteConfig: {
      findFirst: vi.fn(findFirst),
      findMany: vi.fn(findMany),
      create: vi.fn(create),
      update: vi.fn(update),
    },
    event: eventWrites(),
    eventQuote: eventWrites(),
    eventQuoteLine: eventWrites(),
    eventContract: eventWrites(),
    eventSettlement: eventWrites(),
    $transaction: vi.fn(async (fn: unknown) => {
      if (typeof fn === 'function') return fn(client);
      return Promise.all(fn as Promise<unknown>[]);
    }),
    $reset: reset,
  };

  return { prisma: client };
});

import * as access from '@/lib/access';
import { prisma } from '@/lib/db';

type WriteOp =
  | 'create'
  | 'createMany'
  | 'update'
  | 'updateMany'
  | 'upsert'
  | 'delete'
  | 'deleteMany';

const prismaMock = prisma as unknown as {
  siteConfig: {
    findFirst: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  event: Record<WriteOp, ReturnType<typeof vi.fn>>;
  eventQuote: Record<WriteOp, ReturnType<typeof vi.fn>>;
  eventQuoteLine: Record<WriteOp, ReturnType<typeof vi.fn>>;
  eventContract: Record<WriteOp, ReturnType<typeof vi.fn>>;
  eventSettlement: Record<WriteOp, ReturnType<typeof vi.fn>>;
  $transaction: ReturnType<typeof vi.fn>;
  $reset: () => void;
};

const FLAG_KEY = 'event_quote_pricing_enabled';
const FLAG_DESCRIPTION =
  'Habilita el presupuesto por evento como fuente de la comisión de plataforma';

/** The models the flag toggle must never touch (design D4: "Toggling never mutates data"). */
const EVENT_OWNED_MODELS = [
  'event',
  'eventQuote',
  'eventQuoteLine',
  'eventContract',
  'eventSettlement',
] as const;

function superAdminRequest(): void {
  vi.mocked(access.requireInstitution).mockResolvedValue({
    role: 'SUPER_ADMIN',
    institutionId: null,
  });
}

function institutionRequest(): void {
  vi.mocked(access.requireInstitution).mockResolvedValue({
    role: 'ADMIN',
    institutionId: 'club-a',
  });
}

function getPlatformKeys(): string[] {
  const call = prismaMock.siteConfig.findMany.mock.calls.at(-1);
  return call?.[0]?.where?.key?.in ?? [];
}

beforeEach(() => {
  prismaMock.$reset();
  vi.clearAllMocks();
});

describe('GET /api/admin/site-config — event_quote_pricing_enabled scope', () => {
  it('lists the flag under the platform scope with its description (task 5.1)', async () => {
    // An existing ON row must come back verbatim — "readable" means the
    // platform settings UI can show and flip it without raw SQL.
    prismaMock.siteConfig.findMany.mockImplementation(
      async (query: { where: { clubId: string | null; key: { in: string[] } } }) =>
        query.where.clubId === null && query.where.key.in.includes(FLAG_KEY)
          ? [
              {
                id: 'sc-flag',
                clubId: null,
                key: FLAG_KEY,
                value: 'true',
                updatedAt: new Date('2026-12-01T00:00:00.000Z'),
              },
            ]
          : []
    );

    superAdminRequest();
    const response = await GET(new NextRequest('http://localhost/api/admin/site-config'));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(getPlatformKeys()).toContain(FLAG_KEY);

    const item = body.data.find((c: { key: string }) => c.key === FLAG_KEY);
    expect(item).toBeDefined();
    expect(item.value).toBe('true');
    expect(item.description).toBe(FLAG_DESCRIPTION);

    // Platform-only: the institution view must never list or ensure the key.
    prismaMock.siteConfig.findMany.mockResolvedValue([]);
    institutionRequest();
    const clubResponse = await GET(new NextRequest('http://localhost/api/admin/site-config'));
    const clubBody = await clubResponse.json();

    expect(getPlatformKeys()).not.toContain(FLAG_KEY);
    expect(
      clubBody.data.some((c: { key: string }) => c.key === FLAG_KEY)
    ).toBe(false);
  });

  it("an absent row surfaces as '' so the fail-closed reader treats it as OFF (task 5.1)", async () => {
    // Empty database: GET auto-creates the platform row with '' — exactly the
    // value `isEventQuotePricingEnabled()` maps to OFF (design D4).
    prismaMock.siteConfig.findMany.mockResolvedValue([]);

    superAdminRequest();
    const response = await GET(new NextRequest('http://localhost/api/admin/site-config'));
    const body = await response.json();

    const item = body.data.find((c: { key: string }) => c.key === FLAG_KEY);
    expect(item).toBeDefined();
    expect(item.value).toBe('');

    const created = prismaMock.siteConfig.create.mock.calls.map(
      (c) => (c[0] as { data: { clubId: string | null; key: string; value: string } }).data
    );
    const flagRow = created.find((data) => data.key === FLAG_KEY);
    expect(flagRow).toMatchObject({ clubId: null, value: '' });
  });
});

describe('PUT /api/admin/site-config — pricing flag toggle (task 5.1)', () => {
  it('Toggle mutates no data: the SUPER_ADMIN write touches only that SiteConfig row', async () => {
    superAdminRequest();

    const response = await PUT(
      new NextRequest('http://localhost/api/admin/site-config', {
        method: 'PUT',
        body: JSON.stringify({ configs: [{ key: FLAG_KEY, value: 'true' }] }),
      })
    );
    const body = await response.json();

    expect(response.status).toBe(200);

    // Exactly one row exists afterwards, at platform scope, with the new value.
    expect(prismaMock.siteConfig.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.siteConfig.update).not.toHaveBeenCalled();
    const row = (prismaMock.siteConfig.create.mock.calls[0][0] as {
      data: { clubId: string | null; key: string; value: string };
    }).data;
    expect(row).toMatchObject({ clubId: null, key: FLAG_KEY, value: 'true' });
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({ key: FLAG_KEY, value: 'true' });

    // No event, quote, contract, or settlement row was created, modified,
    // or deleted by the flag itself (design D4: "Toggling never mutates data").
    for (const model of EVENT_OWNED_MODELS) {
      for (const op of Object.keys(prismaMock[model]) as WriteOp[]) {
        expect(prismaMock[model][op], `${model}.${op}`).not.toHaveBeenCalled();
      }
    }
  });

  it('writes OFF back through the same platform scope (rollback switch both ways)', async () => {
    // Seed an ON row so the toggle takes the update path instead of create.
    prismaMock.siteConfig.findFirst.mockResolvedValue({
      id: 'sc-flag',
      clubId: null,
      key: FLAG_KEY,
      value: 'true',
      updatedAt: new Date(),
    });

    superAdminRequest();
    const response = await PUT(
      new NextRequest('http://localhost/api/admin/site-config', {
        method: 'PUT',
        body: JSON.stringify({ configs: [{ key: FLAG_KEY, value: '' }] }),
      })
    );

    expect(response.status).toBe(200);
    expect(prismaMock.siteConfig.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { value: '' } })
    );
    expect(prismaMock.siteConfig.create).not.toHaveBeenCalled();
    for (const model of EVENT_OWNED_MODELS) {
      for (const op of Object.keys(prismaMock[model]) as WriteOp[]) {
        expect(prismaMock[model][op], `${model}.${op}`).not.toHaveBeenCalled();
      }
    }
  });

  it('rejects the toggle from institution scope (platform-only key)', async () => {
    institutionRequest();

    const response = await PUT(
      new NextRequest('http://localhost/api/admin/site-config', {
        method: 'PUT',
        body: JSON.stringify({ configs: [{ key: FLAG_KEY, value: 'true' }] }),
      })
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.error).toContain('Clave fuera de alcance');
    expect(prismaMock.siteConfig.create).not.toHaveBeenCalled();
    expect(prismaMock.siteConfig.update).not.toHaveBeenCalled();
  });
});
