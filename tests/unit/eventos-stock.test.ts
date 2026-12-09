import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  UNCAPPED_REMAINING,
  initialRemainingData,
  isWithinPerOrderLimit,
  release,
  reserve,
} from '@/lib/eventos/stock';

/**
 * In-memory model of how the DATABASE arbitrates a guarded update: the `gte`
 * predicate and the `decrement` happen in one statement against the stored
 * value, so a second writer sees the value the first one already moved. The
 * mock reproduces exactly that — no application-side arithmetic is exercised
 * here, only the query shape the helper builds.
 */
function pool(initial: number) {
  const state = { value: initial };
  const updateMany = vi.fn(
    async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const guard = args.where.remaining;
      if (
        typeof guard === 'object' &&
        guard !== null &&
        typeof (guard as { gte?: unknown }).gte === 'number' &&
        state.value < (guard as { gte: number }).gte
      ) {
        return { count: 0 };
      }

      const op = args.data.remaining;
      if (typeof op === 'object' && op !== null) {
        const { decrement, increment } = op as { decrement?: number; increment?: number };
        if (typeof decrement === 'number') state.value -= decrement;
        if (typeof increment === 'number') state.value += increment;
      }
      return { count: 1 };
    }
  );
  return { state, delegate: { updateMany } };
}

function move(qty: number, id = 'tt-1') {
  return { idColumn: 'id', id, qty, guardColumn: 'remaining' };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('4.1 guarded pool moves (design D4)', () => {
  it('spends from the pool only through a conditional updateMany', async () => {
    const { state, delegate } = pool(5);

    const ok = await reserve(delegate, move(2));

    expect(ok).toBe(true);
    expect(state.value).toBe(3);
    // One statement: gte guard + decrement, never a computed "new value".
    expect(delegate.updateMany).toHaveBeenCalledWith({
      where: { id: 'tt-1', remaining: { gte: 2 } },
      data: { remaining: { decrement: 2 } },
    });
    const written = delegate.updateMany.mock.calls[0][0].data.remaining as Record<string, unknown>;
    expect(written).not.toHaveProperty('set');
  });

  it('rejects a purchase of 2 against a cap of 1 (spec TIC-1 "Cap enforced at sale")', async () => {
    const { state, delegate } = pool(1);

    const ok = await reserve(delegate, move(2));

    expect(ok).toBe(false);
    expect(state.value).toBe(1); // untouched: the guard matched zero rows
    expect(delegate.updateMany).toHaveBeenCalledWith({
      where: { id: 'tt-1', remaining: { gte: 2 } },
      data: { remaining: { decrement: 2 } },
    });
  });

  it('lets exactly one of two concurrent purchases take the last unit', async () => {
    const cap = 1;
    const { state, delegate } = pool(cap);

    // Both calls run against the same delegate; the second `updateMany`
    // returns count 0 because the first already moved the value — which is
    // how the database arbitrates the race.
    const [first, second] = await Promise.all([
      reserve(delegate, move(1)),
      reserve(delegate, move(1)),
    ]);

    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect(state.value).toBe(0);
    const issued = cap - state.value;
    expect(issued).toBeLessThanOrEqual(cap);
    expect(delegate.updateMany).toHaveBeenCalledTimes(2);
  });

  it('reports failure when the second updateMany matches zero rows', async () => {
    const updateMany = vi
      .fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const delegate = { updateMany };

    await expect(reserve(delegate, move(1))).resolves.toBe(true);
    await expect(reserve(delegate, move(1))).resolves.toBe(false);
  });

  it('returns units without a gte guard (a guard would block refilling)', async () => {
    const { state, delegate } = pool(0);

    const ok = await release(delegate, move(3));

    expect(ok).toBe(true);
    expect(state.value).toBe(3);
    expect(delegate.updateMany).toHaveBeenCalledWith({
      where: { id: 'tt-1' }, // row existence only — no `gte` on a release
      data: { remaining: { increment: 3 } },
    });
    expect(delegate.updateMany.mock.calls[0][0].where).not.toHaveProperty('remaining');
  });

  it('answers false when releasing into a row that does not exist', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    await expect(release({ updateMany }, move(1))).resolves.toBe(false);
  });

  it('rejects a non-positive or fractional quantity before any database call', async () => {
    const { delegate } = pool(5);

    for (const qty of [0, -1, 1.5]) {
      await expect(reserve(delegate, move(qty))).rejects.toThrow(RangeError);
      await expect(release(delegate, move(qty))).rejects.toThrow(RangeError);
    }
    expect(delegate.updateMany).not.toHaveBeenCalled();
  });
});

describe('4.1 per-order limit (spec TIC-1 "Per-order limit enforced")', () => {
  it('rejects 5 units when the per-order limit is 4', () => {
    expect(isWithinPerOrderLimit(4, 5)).toBe(false);
  });

  it('accepts up to the limit', () => {
    expect(isWithinPerOrderLimit(4, 4)).toBe(true);
    expect(isWithinPerOrderLimit(4, 1)).toBe(true);
  });

  it('treats a missing limit as unlimited', () => {
    expect(isWithinPerOrderLimit(null, 1000)).toBe(true);
    expect(isWithinPerOrderLimit(undefined, 1000)).toBe(true);
  });
});

describe('4.1 initial pool value', () => {
  it('initialises from cap when a cap is present', () => {
    expect(initialRemainingData(10)).toEqual({ remaining: 10 });
  });

  it('initialises the documented uncapped stand-in when cap is absent', () => {
    // Decision: spec TIC-1 makes the cap OPTIONAL and the column is NOT NULL,
    // so an uncapped type gets the INT4 ceiling — a pool of 0 would make it
    // silently unsellable, a NULL would never satisfy `>= qty`.
    expect(initialRemainingData(null)).toEqual({ remaining: UNCAPPED_REMAINING });
    expect(initialRemainingData(undefined)).toEqual({ remaining: UNCAPPED_REMAINING });
    expect(UNCAPPED_REMAINING).toBeLessThanOrEqual(2147483647); // PostgreSQL INT4 max
    expect(Number.isInteger(UNCAPPED_REMAINING)).toBe(true);
  });
});

describe('4.1 the guarded column has a single write path', () => {
  const SCOPE_DIRS = ['src/lib/eventos', 'src/app/api/eventos'];
  const SCOPE_FILES = ['src/types/eventos.ts'];

  function scopeFiles(): string[] {
    const root = process.cwd();
    const files: string[] = [];
    for (const dir of SCOPE_DIRS) {
      const entries = readdirSync(path.join(root, dir), { recursive: true }) as string[];
      for (const entry of entries) {
        if (/\.(ts|tsx)$/.test(entry)) {
          files.push(path.join(dir, entry).split(path.sep).join('/'));
        }
      }
    }
    return [...files, ...SCOPE_FILES];
  }

  it('writes `remaining` only from src/lib/eventos/stock.ts', () => {
    // Key-shaped use of the column: `remaining: <value>`. `remaining: true`
    // is a READ (Prisma select), `guardColumn: 'remaining'` only names the
    // column for the helper, and a lone `remaining: <type>;` line is a
    // TypeScript declaration (an interface/type member) — none is a write:
    // an object-literal value always ends in `,` or `}`, never in `;`.
    // The lookahead sits before `\s*` on purpose: after it, JS backtracking
    // would otherwise let the whitespace be "given back" and defeat the
    // exclusion. The match index locates its line so the type-declaration
    // exclusion can be applied without weakening the pattern itself.
    const TYPE_DECLARATION_LINE = /^\s*remaining\s*:\s*[^,{}]+;\s*$/;
    const writers = scopeFiles().filter((file) => {
      const content = readFileSync(path.join(process.cwd(), file), 'utf8');
      const lines = content.split('\n');
      return [...content.matchAll(/(^|[^\w])remaining\s*:(?!\s*true\b)/gm)].some(
        (match) => {
          const line = lines[content.slice(0, match.index).split('\n').length - 1];
          return !TYPE_DECLARATION_LINE.test(line);
        },
      );
    });

    expect(writers).toEqual(['src/lib/eventos/stock.ts']);
  });

  it('contains no decrement/increment outside the stock helper', () => {
    const movers = scopeFiles().filter((file) => {
      const content = readFileSync(path.join(process.cwd(), file), 'utf8');
      return /\{ *(decrement|increment)\b/.test(content);
    });

    expect(movers).toEqual(['src/lib/eventos/stock.ts']);
  });
});
