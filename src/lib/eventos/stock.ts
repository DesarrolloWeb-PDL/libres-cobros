/**
 * Guarded quantity moves — the ONLY write path for `EventTicketType.remaining`,
 * `EventProduct.stock`, `EventProduct.pendingDelivery` and
 * `EventSector.occupied` (design D4; specs "Atomic stock via conditional
 * updateMany", TIC-1 and SEC-2).
 *
 * WHY THE GUARD EXISTS
 *
 * - A NULL quantity would never satisfy `column >= qty`: in SQL the predicate
 *   evaluates to NULL (not TRUE), so the update matches zero rows and the row
 *   becomes silently unsellable. Every guarded column is therefore NON-NULL in
 *   `prisma/schema.prisma`, and creation must initialise it explicitly.
 * - Two concurrent writers must not both pass. Read-modify-write in
 *   application code is the classic lost update: both requests read `1`, both
 *   compute `0`, both write `0`, and two tickets were sold from one unit. The
 *   `gte` predicate and the `decrement` run inside ONE UPDATE statement, so the
 *   database serialises the writers on the row lock: exactly one matches when
 *   the pool holds its last unit. A zero-row match IS the rejection — no
 *   exception handling around races is needed.
 *
 * INVARIANTS
 *
 * 1. Application code never reads a guarded value, never adds or subtracts in
 *    TypeScript and never writes it back: the arithmetic happens in the
 *    database via `decrement` / `increment`.
 * 2. `reserve` guards with `gte` (spend only what is there). `release` does
 *    NOT guard with `gte`: `remaining >= qty` would make it impossible to
 *    refill an exhausted pool (0 >= 1 is false), the exact opposite of a
 *    release. It still requires the row to exist (`count === 1`).
 * 3. `qty <= 0` (or a non-integer) is a programming error, not a business
 *    rejection: it throws `RangeError` BEFORE touching the database, so it can
 *    never be confused with "insufficient stock".
 *
 * WHEN `cap` IS ABSENT
 *
 * Spec TIC-1 makes the cap optional, but the `remaining` column is NOT NULL
 * and the specs define no "unlimited" concept. Decision: an uncapped type is
 * initialised with `UNCAPPED_REMAINING` (PostgreSQL INT4 max), a stand-in for
 * "no ceiling". The alternatives are worse: a pool of `0` would make every
 * uncapped type silently unsellable — the exact failure mode the schema
 * comment warns about — and a nullable pool would make `>= qty` never match.
 * Consumers must treat `cap === null` as "uncapped" and ignore `remaining`.
 *
 * INSERT-TIME INITIALISATION cannot be a guarded update (the row does not
 * exist yet, so no `gte` could ever match), which is why it lives in
 * `initialRemainingData` here: the column name and the cap-absent semantics
 * stay in this one file.
 *
 * THE SECTOR TWIST (`occupied` vs `capacity`, spec SEC-2)
 *
 * Seat occupancy carries an invariant across TWO columns:
 * `occupied + qty <= capacity`. No WHERE clause can compare two columns, so
 * the helpers below receive the `capacity` the caller just read and build ONE
 * statement carrying BOTH predicates — a compare-and-set
 * (`capacity: <read>`) and the upper bound (`occupied: { lte: <read> - qty }`).
 * The CAS makes a stale read FAIL CLOSED: if the capacity changed between the
 * read and the update, the statement matches zero rows and the move is
 * rejected. A wrong capacity can therefore only cause a false rejection,
 * never an oversell, and the only arithmetic on the way lives here — the
 * write itself is still `{ increment: qty }` produced by the database.
 */

/**
 * PostgreSQL INT4 maximum: the largest value the guarded `Int` columns can
 * hold. Used as the "unlimited" stand-in for types without a `cap`.
 */
export const UNCAPPED_REMAINING = 2147483647;

/** Minimal shape of a Prisma delegate as used by the guarded moves. */
export interface GuardedUpdateArgs {
  where: Record<string, unknown>;
  data: Record<string, unknown>;
}

export interface GuardedDelegate {
  updateMany(args: GuardedUpdateArgs): Promise<{ count: number }>;
}

/** Identifies one row and one guarded column; the table stays generic. */
export interface GuardedMove {
  /** Column identifying the row, e.g. `'id'`. */
  idColumn: string;
  id: string;
  /** Units to move. Positive integer; anything else throws `RangeError`. */
  qty: number;
  /** Guarded quantity column, e.g. `'remaining'` or `'stock'`. */
  guardColumn: string;
}

function assertPositiveInteger(qty: number): void {
  if (!Number.isInteger(qty) || qty <= 0) {
    throw new RangeError(`qty must be a positive integer, received ${qty}`);
  }
}

/**
 * Spend `qty` from a guarded pool (design D4).
 *
 * `updateMany({ where: { id, column: { gte: qty } }, data: { column:
 * { decrement: qty } } })` — one statement, no read-modify-write. Resolves
 * `true` only when exactly one row matched; a zero-row match (insufficient
 * pool, missing row) resolves `false` and leaves the value untouched.
 */
export async function reserve(
  delegate: GuardedDelegate,
  move: GuardedMove
): Promise<boolean> {
  return applyMove(delegate, move, 'decrement');
}

/**
 * Return `qty` to a guarded pool (cap hold release, stock restock).
 *
 * Same single-statement discipline as `reserve`, without the `gte` guard —
 * see invariant 2 in the file header. Resolves `false` when the row does not
 * exist, so a caller can distinguish "nothing to return to" from success.
 */
export async function release(
  delegate: GuardedDelegate,
  move: GuardedMove
): Promise<boolean> {
  return applyMove(delegate, move, 'increment');
}

async function applyMove(
  delegate: GuardedDelegate,
  move: GuardedMove,
  direction: 'decrement' | 'increment'
): Promise<boolean> {
  const { idColumn, id, qty, guardColumn } = move;
  assertPositiveInteger(qty);

  const data: Record<string, unknown> = {
    [guardColumn]: direction === 'decrement' ? { decrement: qty } : { increment: qty },
  };
  const where: Record<string, unknown> =
    direction === 'decrement'
      ? { [idColumn]: id, [guardColumn]: { gte: qty } }
      : { [idColumn]: id };

  const { count } = await delegate.updateMany({ where, data });
  return count === 1;
}

/**
 * INSERT-time value for a guarded pool: `cap` when the type has one, the
 * uncapped stand-in otherwise (see the file header).
 *
 * Returned as an object so callers spread it into `create({ data })`: the
 * `remaining` key is then written in exactly one file — this one. This is the
 * single exception to the guarded-move rule, because an INSERT has no existing
 * row for a `gte` predicate to match.
 */
export function initialRemainingData(
  cap: number | null | undefined
): { remaining: number } {
  return { remaining: cap ?? UNCAPPED_REMAINING };
}

// ---------------------------------------------------------------------------
// Sector occupancy (task 5.2 / spec SEC-2 / design D4)
// ---------------------------------------------------------------------------

/** Identifies one sector of one event; `qty` is a positive integer. */
export interface SectorMove {
  /** `EventSector.id`. */
  id: string;
  /** Owning event: every statement is scoped so a payload cannot cross events. */
  eventId: string;
  /** Seats to occupy or release. Positive integer; anything else throws `RangeError`. */
  qty: number;
}

/** A move that TAKES capacity: needs the `capacity` the caller just read. */
export interface SectorOccupyMove extends SectorMove {
  /**
   * The sector's `capacity` as read by the caller (in the same transaction).
   *
   * The WHERE clause carries it as a compare-and-set, so this value is only
   * ever safe when it equals the row's current capacity — see the file header
   * ("THE SECTOR TWIST"). Passing a stale or wrong value can only make the
   * update match zero rows (a false rejection), never admit an oversell.
   */
  capacity: number;
}

/**
 * Take `qty` seats of a sector's capacity (spec SEC-2 "Placement within
 * capacity").
 *
 * ONE statement: `WHERE id = ... AND eventId = ... AND capacity = <read> AND
 * occupied <= <read> - qty` with `SET occupied = occupied + qty`. Resolves
 * `true` only when exactly one row matched; a zero-row match (no free seats,
 * a capacity edited concurrently, missing row) resolves `false` and leaves
 * occupancy untouched — the caller maps that to a 409.
 */
export async function occupySector(
  delegate: GuardedDelegate,
  move: SectorOccupyMove
): Promise<boolean> {
  const { id, eventId, qty, capacity } = move;
  assertPositiveInteger(qty);

  const { count } = await delegate.updateMany({
    where: { id, eventId, capacity, occupied: { lte: capacity - qty } },
    data: { occupied: { increment: qty } },
  });
  return count === 1;
}

/**
 * Return `qty` seats to a sector (expired-hold release).
 *
 * Unlike the pools' `release`, this one IS guarded by `gte`: occupancy below
 * zero is nonsense (there is no "exhausted" state to refill from), so
 * `occupied >= qty` refuses a release the row cannot cover. Resolves `false`
 * when nothing matches, so a caller can distinguish "nothing to return" from
 * success — the claim logic in `seat-holds.ts` relies on that.
 */
export async function releaseSectorOccupancy(
  delegate: GuardedDelegate,
  move: SectorMove
): Promise<boolean> {
  const { id, eventId, qty } = move;
  assertPositiveInteger(qty);

  const { count } = await delegate.updateMany({
    where: { id, eventId, occupied: { gte: qty } },
    data: { occupied: { decrement: qty } },
  });
  return count === 1;
}

/**
 * Lower (or raise) a sector's declared capacity while keeping the invariant
 * `occupied <= capacity`.
 *
 * The write is a conditional scalar update guarded by `occupied <= <new
 * capacity>`: a zero-row match IS the rejection (409), so a capacity below the
 * current occupancy never lands and no arithmetic touches `occupied` at all.
 * Concurrent placements serialize on the row: either the edit sees the new
 * occupancy and is refused, or the placement sees the new capacity and its CAS
 * fails — both outcomes keep the invariant.
 */
export async function updateSectorCapacity(
  delegate: GuardedDelegate,
  change: { id: string; eventId: string; capacity: number }
): Promise<boolean> {
  assertPositiveInteger(change.capacity);

  const { count } = await delegate.updateMany({
    where: { id: change.id, eventId: change.eventId, occupied: { lte: change.capacity } },
    data: { capacity: change.capacity },
  });
  return count === 1;
}

/**
 * INSERT-time value for `EventSector.occupied`: always `0`.
 *
 * Same single exception to the guarded-move rule as `initialRemainingData`:
 * an INSERT has no existing row for a `gte` predicate to match. Returned as an
 * object so callers spread it into `create({ data })` and the column name
 * stays in this one file.
 */
export function initialOccupiedData(): { occupied: number } {
  return { occupied: 0 };
}

/**
 * Per-order purchase limit (spec TIC-1 "Per-order limit enforced").
 *
 * The pool guard caps TOTAL sales; this caps ONE buyer's order, so it is a
 * pure predicate the checkout path (task 4.3) evaluates before reserving and
 * answers 400 instead of a confusing 409. A `null`/`undefined` limit means
 * the type has no per-order limit. It deliberately answers ONLY the
 * per-order question — qty validation and pool guards are other concerns.
 */
export function isWithinPerOrderLimit(
  perOrderLimit: number | null | undefined,
  qty: number
): boolean {
  if (perOrderLimit === null || perOrderLimit === undefined) return true;
  return qty <= perOrderLimit;
}
