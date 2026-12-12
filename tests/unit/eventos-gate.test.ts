import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: {
      findFirst: vi.fn(),
    },
  },
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));

import { isEventsEnabled, isEventsEnabledValue, EVENTS_ENABLED_KEY, ensureEventsGateRow } from '@/lib/eventos/gate';
// The quote-pricing flag helpers live in `gate-row` (seed-compatible, no
// `@/lib/db` import); `gate.ts` does not re-export them yet (reader lands
// with the settlement flag read point).
import {
  EVENT_QUOTE_PRICING_KEY,
  ensurePlatformFlagRow,
  ensureEventQuotePricingGateRow,
} from '@/lib/eventos/gate-row';

describe('isEventsEnabled (DB read)', () => {
  beforeEach(() => {
    mockPrisma.siteConfig.findFirst.mockReset();
  });

  it('resolves the single platform row to on', async () => {
    mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });

    await expect(isEventsEnabled()).resolves.toBe(true);
  });

  it('returns off when the platform row is absent (fail-closed)', async () => {
    mockPrisma.siteConfig.findFirst.mockResolvedValue(null);

    await expect(isEventsEnabled()).resolves.toBe(false);
  });

  it('pins the lookup to platform scope with clubId = null', async () => {
    mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'true' });

    await isEventsEnabled();

    expect(mockPrisma.siteConfig.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { clubId: null, key: EVENTS_ENABLED_KEY },
      })
    );
  });

  it('ignores a club-scoped key of the same name', async () => {
    // findFirst is only ever called with clubId: null, so a row belonging to
    // an institution can never satisfy the lookup even if the key matches.
    mockPrisma.siteConfig.findFirst.mockResolvedValue(null);

    await expect(isEventsEnabled()).resolves.toBe(false);

    const call = mockPrisma.siteConfig.findFirst.mock.calls[0][0];
    expect(call.where.clubId).toBeNull();
    expect(call.where.key).toBe(EVENTS_ENABLED_KEY);
  });

  it('orders platform rows deterministically', async () => {
    mockPrisma.siteConfig.findFirst.mockResolvedValue({ value: 'false' });

    await isEventsEnabled();

    expect(mockPrisma.siteConfig.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      })
    );
  });
});

describe('ensureEventsGateRow (seed idempotency)', () => {
  function store(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      siteConfig: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({}),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        ...overrides,
      },
    };
  }

  it('creates exactly one row when none exists', async () => {
    const client = store();

    await expect(ensureEventsGateRow(client)).resolves.toBe('created');

    expect(client.siteConfig.create).toHaveBeenCalledTimes(1);
    expect(client.siteConfig.create).toHaveBeenCalledWith({
      data: { clubId: null, key: EVENTS_ENABLED_KEY, value: 'false' },
    });
    expect(client.siteConfig.deleteMany).not.toHaveBeenCalled();
  });

  it('does not create a second row when one already exists', async () => {
    const client = store({ findFirst: vi.fn().mockResolvedValue({ id: 'row-1' }) });

    await expect(ensureEventsGateRow(client)).resolves.toBe('present');

    expect(client.siteConfig.create).not.toHaveBeenCalled();
    expect(client.siteConfig.deleteMany).not.toHaveBeenCalled();
  });

  it('never overwrites an operator-enabled value on re-seed', async () => {
    const client = store({ findFirst: vi.fn().mockResolvedValue({ id: 'row-1' }) });

    await ensureEventsGateRow(client);

    // Only findFirst/findMany/deleteMany are reachable; no update/create path
    // exists that could flip 'true' back to 'false'.
    expect(client.siteConfig.create).not.toHaveBeenCalled();
  });

  it('collapses duplicate platform rows', async () => {
    const client = store({
      findFirst: vi.fn().mockResolvedValue({ id: 'row-1' }),
      findMany: vi.fn().mockResolvedValue([{ id: 'row-2' }, { id: 'row-3' }]),
    });

    await expect(ensureEventsGateRow(client)).resolves.toBe('present');

    expect(client.siteConfig.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['row-2', 'row-3'] } },
    });
    expect(client.siteConfig.create).not.toHaveBeenCalled();
  });

  it('scopes every read and write to the platform row', async () => {
    const client = store({ findFirst: vi.fn().mockResolvedValue({ id: 'row-1' }) });

    await ensureEventsGateRow(client);

    expect(client.siteConfig.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { clubId: null, key: EVENTS_ENABLED_KEY } })
    );
    expect(client.siteConfig.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ clubId: null }) })
    );
  });
});

describe('ensurePlatformFlagRow (generic platform flag ensure)', () => {
  function store(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      siteConfig: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({}),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        ...overrides,
      },
    };
  }

  const KEY = 'some_platform_flag';

  it('creates exactly one row for the given key when none exists', async () => {
    const client = store();

    await expect(ensurePlatformFlagRow(client, KEY)).resolves.toBe('created');

    expect(client.siteConfig.create).toHaveBeenCalledTimes(1);
    expect(client.siteConfig.create).toHaveBeenCalledWith({
      data: { clubId: null, key: KEY, value: 'false' },
    });
    expect(client.siteConfig.deleteMany).not.toHaveBeenCalled();
  });

  it('scopes every read and write to the platform row of that key', async () => {
    const client = store({ findFirst: vi.fn().mockResolvedValue({ id: 'row-1' }) });

    await ensurePlatformFlagRow(client, KEY);

    expect(client.siteConfig.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { clubId: null, key: KEY } })
    );
    expect(client.siteConfig.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ clubId: null, key: KEY }),
      })
    );
    expect(client.siteConfig.findFirst.mock.calls[0][0].orderBy).toEqual([
      { updatedAt: 'desc' },
      { id: 'desc' },
    ]);
  });

  it('is idempotent and never overwrites an existing value', async () => {
    const client = store({ findFirst: vi.fn().mockResolvedValue({ id: 'row-1' }) });

    await expect(ensurePlatformFlagRow(client, KEY)).resolves.toBe('present');

    // Only findFirst/findMany/deleteMany are reachable; no update path exists
    // that could flip an operator's 'true' back to 'false'.
    expect(client.siteConfig.create).not.toHaveBeenCalled();
  });

  it('collapses duplicate platform rows', async () => {
    const client = store({
      findFirst: vi.fn().mockResolvedValue({ id: 'row-1' }),
      findMany: vi.fn().mockResolvedValue([{ id: 'row-2' }]),
    });

    await expect(ensurePlatformFlagRow(client, KEY)).resolves.toBe('present');

    expect(client.siteConfig.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['row-2'] } },
    });
    expect(client.siteConfig.create).not.toHaveBeenCalled();
  });
});

describe('ensureEventQuotePricingGateRow (task 1.3 seed helper)', () => {
  function store(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      siteConfig: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({}),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        ...overrides,
      },
    };
  }

  it('targets the event_quote_pricing_enabled platform key', () => {
    expect(EVENT_QUOTE_PRICING_KEY).toBe('event_quote_pricing_enabled');
  });

  it('creates the row OFF by default when absent', async () => {
    const client = store();

    await expect(ensureEventQuotePricingGateRow(client)).resolves.toBe('created');

    expect(client.siteConfig.create).toHaveBeenCalledWith({
      data: { clubId: null, key: 'event_quote_pricing_enabled', value: 'false' },
    });
  });

  it('leaves an existing operator choice untouched on re-seed', async () => {
    const client = store({ findFirst: vi.fn().mockResolvedValue({ id: 'row-1' }) });

    await expect(ensureEventQuotePricingGateRow(client)).resolves.toBe('present');

    expect(client.siteConfig.create).not.toHaveBeenCalled();
    expect(client.siteConfig.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { clubId: null, key: 'event_quote_pricing_enabled' },
      })
    );
  });
});

describe('isEventsEnabledValue', () => {
  it('treats a missing value as off', () => {
    expect(isEventsEnabledValue(null)).toBe(false);
    expect(isEventsEnabledValue(undefined)).toBe(false);
    expect(isEventsEnabledValue('')).toBe(false);
  });

  it('accepts true case-insensitively and trimmed', () => {
    expect(isEventsEnabledValue('true')).toBe(true);
    expect(isEventsEnabledValue(' TRUE ')).toBe(true);
  });

  it('rejects every other value', () => {
    expect(isEventsEnabledValue('false')).toBe(false);
    expect(isEventsEnabledValue('1')).toBe(false);
    expect(isEventsEnabledValue('yes')).toBe(false);
    expect(isEventsEnabledValue('on')).toBe(false);
  });
});
