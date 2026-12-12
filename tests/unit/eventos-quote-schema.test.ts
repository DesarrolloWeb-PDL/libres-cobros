import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Task 1.1 (spec event-pricing "Quote data-model isolation" / design D1) —
 * schema-shape invariants for `EventQuote` / `EventQuoteLine`, verified by
 * reading `prisma/schema.prisma` as text (the repo's grep-style precedent:
 * `eventos-settlement-isolation.test.ts`, `eventos-ticket-types.test.ts`).
 * No database is involved: every claim here is a static property of the
 * schema file.
 */

function readSchema(): string {
  return readFileSync(path.join(process.cwd(), 'prisma', 'schema.prisma'), 'utf8');
}

/** Extracts one top-level `model <name> { … }` block from the schema text. */
function modelBlock(schema: string, name: string): string {
  const match = schema.match(new RegExp(`model ${name} \\{[\\s\\S]*?\\n\\}`));
  expect(match, `model ${name} not found in schema.prisma`).not.toBeNull();
  return match![0];
}

/** Extracts one top-level `enum <name> { … }` block from the schema text. */
function enumBlock(schema: string, name: string): string {
  const match = schema.match(new RegExp(`enum ${name} \\{[\\s\\S]*?\\n\\}`));
  expect(match, `enum ${name} not found in schema.prisma`).not.toBeNull();
  return match![0];
}

/** Non-comment, non-blank value lines of an enum block, in declaration order. */
function enumValues(block: string): string[] {
  return block
    .split('\n')
    .slice(1, -1)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('//'));
}

describe('event quote schema (task 1.1; spec "Quote data-model isolation")', () => {
  it('declares exactly the four line kinds — no fifth, connectivity excluded', () => {
    const block = enumBlock(readSchema(), 'EventQuoteLineKind');
    expect(enumValues(block)).toEqual([
      'TICKETING_BASE',
      'TICKETING_PER_TICKET',
      'POS_USER',
      'EQUIPMENT',
    ]);
    expect(block, 'connectivity is never a priced kind').not.toMatch(/CONNECTIVITY/i);
  });

  it('EventQuote is unique per event with timestamps', () => {
    const block = modelBlock(readSchema(), 'EventQuote');
    expect(block).toMatch(/eventId\s+String\s+@unique/);
    expect(block).toMatch(/event\s+Event\s+@relation\(fields: \[eventId\], references: \[id\]\)/);
    expect(block).toMatch(/lines\s+EventQuoteLine\[\]/);
    expect(block).toMatch(/createdAt\s+DateTime/);
    expect(block).toMatch(/updatedAt\s+DateTime/);
    expect(block).not.toMatch(/\bFloat\b/);
  });

  it('EventQuoteLine stores only kind, description, quantity and unitAmount', () => {
    const block = modelBlock(readSchema(), 'EventQuoteLine');
    expect(block).toMatch(/kind\s+EventQuoteLineKind/);
    expect(block).toMatch(/description\s+String\s+@default\(""\)/);
    expect(block).toMatch(/quantity\s+Int/);
    expect(block).toMatch(/unitAmount\s+Decimal/);

    // No stored total anywhere: tampered totals are structurally unstorable
    // (design D1/D2 — totals are derived at settlement only).
    expect(block, 'no lineTotal column').not.toMatch(/\blineTotal\b/);
    expect(block, 'no total column').not.toMatch(/^\s*total\s/m);

    // Money is Decimal, never Float.
    expect(block).not.toMatch(/\bFloat\b/);

    // Cascade delete so the replace-all write cannot orphan rows; quoteId indexed.
    expect(block).toMatch(/onDelete:\s*Cascade/);
    expect(block).toMatch(/@@index\(\[quoteId\]\)/);
  });

  it('carries zero foreign keys to Member | Plan | Fee | Payment', () => {
    const schema = readSchema();
    for (const name of ['EventQuote', 'EventQuoteLine']) {
      const block = modelBlock(schema, name);
      // A relation field is typed with the MODEL name (`member Member @relation…`).
      expect(block, `${name} must not reference a recurring model`).not.toMatch(
        /^\s*\w+\s+(?:Member|Plan|Fee|Payment)\s/m
      );
    }
  });

  it('Event gains only the optional reverse relation', () => {
    const block = modelBlock(readSchema(), 'Event');
    expect(block).toMatch(/quote\s+EventQuote\?/);
  });

  it('EventContract remains untouched in the schema', () => {
    const schema = readSchema();
    const block = modelBlock(schema, 'EventContract');
    expect(block).toMatch(/feeMode\s+EventContractFeeMode/);
    expect(block).toMatch(/fixedAmount\s+Decimal\?/);
    expect(block).toMatch(/percentage\s+Decimal\?/);
    expect(enumBlock(schema, 'EventContractFeeMode')).toBeTruthy();
  });
});
