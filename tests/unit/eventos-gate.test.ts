import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: {
      findFirst: vi.fn(),
    },
  },
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));

import { isEventsEnabled, isEventsEnabledValue, EVENTS_ENABLED_KEY } from '@/lib/eventos/gate';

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
      expect.objectContaining({ orderBy: { updatedAt: 'desc' } })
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
