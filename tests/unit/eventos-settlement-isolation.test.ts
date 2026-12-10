import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Task 7.6 (spec SET-5 / design D2 + line 16) — settlement exclusion from the
 * recurring-money regime, verified by reading the settlement sources as text
 * (the repo's grep-style precedent: `eventos-stock.test.ts`,
 * `eventos-cantina.test.ts`, `eventos-checkout.test.ts`).
 *
 * Two claims are checked:
 *   1. the settlement CODE never references `MonthlyClosing`, `Commission`,
 *      `reports/morosidad`, `kpis.ts`, nor any recurring Prisma delegate
 *      (`prisma.member`, `prisma.fee`, `prisma.payment`, …);
 *   2. the `EventSettlement` MODEL declares zero foreign keys to
 *      `Member | Plan | Fee | Payment` — its only relation is its own event.
 *
 * Careful distinction (per the task): `EventContract.feeMode` and
 * `platformFee` are EVENT-owned and allowed, so the recurring-model checks
 * target model symbols (`prisma.fee`, the `Fee` TYPE), never the substring
 * "fee" itself.
 */
function settlementSources(): string[] {
  const root = process.cwd();
  const files = ['src/lib/eventos/settlement.ts'];
  const routeDir = path.join(root, 'src', 'app', 'api', 'eventos', '[id]', 'settlement');
  const entries = readdirSync(routeDir, { recursive: true }) as string[];
  for (const entry of entries) {
    if (/\.(ts|tsx)$/.test(entry)) {
      files.push(
        path
          .join('src/app/api/eventos/[id]/settlement', entry)
          .split(path.sep)
          .join('/')
      );
    }
  }
  return files;
}

function readSource(file: string): string {
  return readFileSync(path.join(process.cwd(), file), 'utf8');
}

/** Recurring-money reporting modules / models (design line 16). */
const FORBIDDEN_SYMBOLS: Array<[string, RegExp]> = [
  ['MonthlyClosing', /monthlyclosing/i],
  ['Commission', /\bcommission\b/i],
  ['reports/morosidad', /morosidad/i],
  ['kpis.ts', /\bkpis\b/i],
];

/**
 * Recurring Prisma delegates: `prisma.member`, `tx.fee`, `client.payment`, …
 * Case-insensitive on the model name, but the accessor must be a dot access
 * so prose like "platform fee" never matches.
 */
const RECURRING_DELEGATE =
  /\b(?:prisma|tx|client|db)\s*\.\s*(?:member|plan|fee|payment|monthlyClosing|commission|saasInvoice|saasSubscription)\b/i;

/** Recurring MODEL types (`Member`, `Plan`, `Fee`, `Payment`) as type names. */
const RECURRING_TYPE = /\b(?:Member|Plan|Fee|Payment)\b/;

describe('7.6 settlement exclusion (spec "Event totals excluded from recurring-money reporting")', () => {
  it('never references MonthlyClosing, Commission, morosidad or kpis in the settlement code', () => {
    const files = settlementSources();
    expect(files.length).toBeGreaterThanOrEqual(2); // module + route

    for (const file of files) {
      const source = readSource(file);
      for (const [name, pattern] of FORBIDDEN_SYMBOLS) {
        expect(source, `${file} must not reference ${name}`).not.toMatch(pattern);
      }
    }
  });

  it('never touches a recurring Prisma model delegate or type', () => {
    for (const file of settlementSources()) {
      const source = readSource(file);
      expect(source, `${file} must not access a recurring delegate`).not.toMatch(
        RECURRING_DELEGATE
      );
      expect(source, `${file} must not name a recurring model type`).not.toMatch(
        RECURRING_TYPE
      );
    }
  });

  it('reads/writes only event-owned delegates', () => {
    // Positive control: the settlement code does touch event-owned models —
    // including `platformFee`/`feeMode`, which are NOT the recurring `Fee`.
    const moduleSource = readSource('src/lib/eventos/settlement.ts');
    expect(moduleSource).toMatch(/eventSettlement|eventContract/);
    expect(moduleSource).toMatch(/platformFee/);
  });

  it('EventSettlement carries zero FKs to Member | Plan | Fee | Payment', () => {
    const schema = readFileSync(
      path.join(process.cwd(), 'prisma', 'schema.prisma'),
      'utf8'
    );
    const match = schema.match(/model EventSettlement \{[\s\S]*?\n\}/);
    expect(match, 'EventSettlement model not found').not.toBeNull();
    const block = match![0];

    // A relation field is typed with the MODEL name (`member Member @relation…`).
    expect(block).not.toMatch(/^\s*\w+\s+(?:Member|Plan|Fee|Payment)\s/m);

    // The only relation the model declares is its own event.
    const relations = block.match(/@relation\([^)]*\)/g) ?? [];
    expect(relations).toHaveLength(1);
    expect(relations[0]).toContain('fields: [eventId], references: [id]');
    expect(block).toMatch(/event\s+Event\s+@relation/);

    // Idempotency arbiter for the endpoint (design load-bearing constraint 5).
    expect(block).toMatch(/eventId\s+String\s+@unique/);
  });
});
