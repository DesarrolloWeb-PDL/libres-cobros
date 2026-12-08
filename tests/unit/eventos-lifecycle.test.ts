import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    event: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));

import {
  EVENT_LIFECYCLE,
  LifecycleError,
  assertTransition,
  canTransition,
  isEventStatus,
  nextEventStatus,
  transitionEvent,
} from '@/lib/eventos/lifecycle';

describe('lifecycle chain', () => {
  it('exposes the five states in order', () => {
    expect(EVENT_LIFECYCLE).toEqual(['DRAFT', 'PUBLISHED', 'ON_SALE', 'CLOSED', 'SETTLED']);
  });

  it('allows each adjacent forward step', () => {
    for (let i = 0; i < EVENT_LIFECYCLE.length - 1; i++) {
      expect(canTransition(EVENT_LIFECYCLE[i], EVENT_LIFECYCLE[i + 1])).toBe(true);
    }
  });

  it('rejects every backward step', () => {
    expect(canTransition('CLOSED', 'ON_SALE')).toBe(false);
    expect(canTransition('SETTLED', 'CLOSED')).toBe(false);
    expect(canTransition('ON_SALE', 'PUBLISHED')).toBe(false);
    expect(canTransition('PUBLISHED', 'DRAFT')).toBe(false);
  });

  it('rejects skipping a state forward', () => {
    expect(canTransition('DRAFT', 'ON_SALE')).toBe(false);
    expect(canTransition('DRAFT', 'SETTLED')).toBe(false);
    expect(canTransition('PUBLISHED', 'CLOSED')).toBe(false);
  });

  it('rejects settling before CLOSED', () => {
    expect(canTransition('DRAFT', 'SETTLED')).toBe(false);
    expect(canTransition('PUBLISHED', 'SETTLED')).toBe(false);
    expect(canTransition('ON_SALE', 'SETTLED')).toBe(false);
    expect(canTransition('CLOSED', 'SETTLED')).toBe(true);
  });

  it('has no successor at SETTLED', () => {
    expect(nextEventStatus('SETTLED')).toBeNull();
    expect(canTransition('SETTLED', 'SETTLED')).toBe(false);
  });

  it('is idempotent (a state does not transition to itself)', () => {
    for (const state of EVENT_LIFECYCLE) {
      expect(canTransition(state, state)).toBe(false);
    }
  });
});

describe('assertTransition', () => {
  it('passes for a legal step', () => {
    expect(() => assertTransition('DRAFT', 'PUBLISHED')).not.toThrow();
  });

  it('throws LifecycleError INVALID_TRANSITION for a backward step', () => {
    try {
      assertTransition('CLOSED', 'ON_SALE');
      throw new Error('expected assertTransition to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(LifecycleError);
      expect((err as LifecycleError).code).toBe('INVALID_TRANSITION');
      expect((err as LifecycleError).message).toContain('CLOSED');
      expect((err as LifecycleError).message).toContain('ON_SALE');
    }
  });
});

describe('isEventStatus', () => {
  it('accepts the five known states', () => {
    for (const state of EVENT_LIFECYCLE) {
      expect(isEventStatus(state)).toBe(true);
    }
  });

  it('rejects unknown or non-string values', () => {
    expect(isEventStatus('INACTIVE')).toBe(false);
    expect(isEventStatus('draft')).toBe(false);
    expect(isEventStatus(null)).toBe(false);
    expect(isEventStatus(undefined)).toBe(false);
    expect(isEventStatus(42)).toBe(false);
  });
});

describe('transitionEvent', () => {
  beforeEach(() => {
    mockPrisma.event.findUnique.mockReset();
    mockPrisma.event.updateMany.mockReset();
  });

  it('applies a legal forward transition', async () => {
    mockPrisma.event.findUnique.mockResolvedValue({ id: 'e1', status: 'DRAFT' });
    mockPrisma.event.updateMany.mockResolvedValue({ count: 1 });

    await expect(transitionEvent('e1', 'PUBLISHED')).resolves.toEqual({
      eventId: 'e1',
      from: 'DRAFT',
      to: 'PUBLISHED',
    });

    expect(mockPrisma.event.updateMany).toHaveBeenCalledWith({
      where: { id: 'e1', status: 'DRAFT' },
      data: { status: 'PUBLISHED' },
    });
  });

  it('rejects a backward transition WITHOUT writing (state unchanged)', async () => {
    mockPrisma.event.findUnique.mockResolvedValue({ id: 'e1', status: 'CLOSED' });

    await expect(transitionEvent('e1', 'ON_SALE')).rejects.toMatchObject({
      code: 'INVALID_TRANSITION',
    });

    expect(mockPrisma.event.updateMany).not.toHaveBeenCalled();
  });

  it('rejects settling an event that is not CLOSED', async () => {
    mockPrisma.event.findUnique.mockResolvedValue({ id: 'e1', status: 'ON_SALE' });

    await expect(transitionEvent('e1', 'SETTLED')).rejects.toMatchObject({
      code: 'INVALID_TRANSITION',
    });
    expect(mockPrisma.event.updateMany).not.toHaveBeenCalled();
  });

  it('throws EVENT_NOT_FOUND for an unknown event', async () => {
    mockPrisma.event.findUnique.mockResolvedValue(null);

    await expect(transitionEvent('missing', 'PUBLISHED')).rejects.toMatchObject({
      code: 'EVENT_NOT_FOUND',
    });
    expect(mockPrisma.event.updateMany).not.toHaveBeenCalled();
  });

  it('detects a concurrent change when the conditional write matches nothing', async () => {
    mockPrisma.event.findUnique.mockResolvedValue({ id: 'e1', status: 'DRAFT' });
    mockPrisma.event.updateMany.mockResolvedValue({ count: 0 });

    await expect(transitionEvent('e1', 'PUBLISHED')).rejects.toMatchObject({
      code: 'CONCURRENT_UPDATE',
    });
  });

  it('keys the write on the status it read, so the check and write are atomic', async () => {
    mockPrisma.event.findUnique.mockResolvedValue({ id: 'e1', status: 'PUBLISHED' });
    mockPrisma.event.updateMany.mockResolvedValue({ count: 1 });

    await transitionEvent('e1', 'ON_SALE');

    const call = mockPrisma.event.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: 'e1', status: 'PUBLISHED' });
  });
});
