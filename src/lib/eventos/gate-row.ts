/**
 * Platform `events_enabled` row helpers.
 *
 * Deliberately free of any `@/lib/db` import: `prisma/seed.ts` runs under
 * `tsx`, which does not reliably resolve the `@` path alias, while the app
 * and the vitest suite do. Keeping this module dependency-free lets both
 * consumers share ONE implementation instead of duplicating the logic.
 * (The `PrismaClient` reference below is type-only and erased at runtime.)
 */
import type { PrismaClient } from '@prisma/client';

export const EVENTS_ENABLED_KEY = 'events_enabled';

/**
 * The subset of the Prisma client `ensureEventsGateRow` needs.
 *
 * Derived from `PrismaClient['siteConfig']` rather than hand-written so the
 * real client stays assignable (a hand-written `(args: unknown) => ...`
 * signature is contravariance-incompatible with Prisma's typed delegates)
 * while the test doubles remain plain mocks.
 */
export type GateStore = {
  siteConfig: Pick<PrismaClient['siteConfig'], 'findFirst' | 'findMany' | 'create' | 'deleteMany'>;
};

export type GateRowOutcome = 'created' | 'present';

/**
 * Idempotent creation of the single platform `events_enabled` row.
 *
 * An upsert through `clubId_key` cannot be used: PostgreSQL treats NULLs as
 * distinct in `@@unique([clubId, key])`, so `findUnique({ clubId: null, ... })`
 * never matches and every seed run would insert another row. This reads with
 * an explicit `clubId: null` filter instead, creates only when absent, and
 * collapses any duplicates a previous run left behind.
 *
 * The existing value is never overwritten, so an operator who enabled the gate
 * is not silently reverted by a re-seed.
 */
export async function ensureEventsGateRow(client: GateStore): Promise<GateRowOutcome> {
  const existing = await client.siteConfig.findFirst({
    where: { clubId: null, key: EVENTS_ENABLED_KEY },
    select: { id: true },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
  });

  if (existing) {
    const extras = await client.siteConfig.findMany({
      where: { clubId: null, key: EVENTS_ENABLED_KEY, id: { not: existing.id } },
      select: { id: true },
    });
    if (extras.length > 0) {
      await client.siteConfig.deleteMany({ where: { id: { in: extras.map((r) => r.id) } } });
    }
    return 'present';
  }

  await client.siteConfig.create({
    data: { clubId: null, key: EVENTS_ENABLED_KEY, value: 'false' },
  });
  return 'created';
}
