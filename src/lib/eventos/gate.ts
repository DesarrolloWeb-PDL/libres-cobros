import { prisma } from '@/lib/db';
import { EVENTS_ENABLED_KEY } from '@/lib/eventos/gate-row';

export { EVENTS_ENABLED_KEY, ensureEventsGateRow } from '@/lib/eventos/gate-row';
export type { GateStore, GateRowOutcome } from '@/lib/eventos/gate-row';

/**
 * Platform feature gate for the one-off events subsystem (design D9).
 *
 * The flag lives in `SiteConfig` with `clubId = null` (platform scope).
 *
 * WHY THE FILTER IS EXPLICIT
 * `SiteConfig` has `@@unique([clubId, key])`, and PostgreSQL treats NULLs as
 * distinct for uniqueness. Two consequences:
 *   - a plain `key` lookup would also match a club-scoped row of the same
 *     name, returning a value that belongs to an institution, not the platform;
 *   - duplicate platform rows are physically possible, so the read must be
 *     deterministic rather than "whichever row the planner returns first".
 * Both are handled here: the query always pins `clubId: null` and orders by
 * `updatedAt` then `id` descending. The seed collapses duplicates on re-run.
 *
 * FAIL-CLOSED
 * An absent row means the subsystem is OFF. The gate never defaults to on.
 */

/** True only for an explicit `true` (case-insensitive, trimmed). */
export function isEventsEnabledValue(value: string | null | undefined): boolean {
  if (value === null || value === undefined) return false;
  return value.trim().toLowerCase() === 'true';
}

/** Reads the platform-level `events_enabled` flag. Absent row => OFF. */
export async function isEventsEnabled(): Promise<boolean> {
  const row = await prisma.siteConfig.findFirst({
    where: { clubId: null, key: EVENTS_ENABLED_KEY },
    select: { value: true },
    // Full ordering (not just updatedAt) so a duplicate platform row can never
    // produce a run-to-run flip: same rows always yield the same winner.
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
  });

  return isEventsEnabledValue(row?.value);
}
