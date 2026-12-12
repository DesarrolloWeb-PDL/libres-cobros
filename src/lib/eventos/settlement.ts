import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';
import { EVENT_QUOTE_PRICING_KEY } from '@/lib/eventos/gate-row';

/**
 * Settlement math for ONE event instance (design slice S6; tasks 7.2–7.5;
 * spec `event-settlement`).
 *
 * ISOLATION (task 7.6 / design D2): every read below carries `eventId` and
 * touches only event-owned records — `EventTicket`, `EventRedemption`,
 * `EventOrder`, `EventOrderItem`, `EventProduct`, `EventProductComponent`,
 * `EventCashSession`, `EventContract`. The recurring regime is never read:
 * no monthly closing records, no recurring fee ledger, no arrears reports,
 * no key-performance-indicator modules, and no recurring model delegate.
 *
 * MONEY (design D7): every amount is `Prisma.Decimal`; sums and the fee use
 * Decimal methods only — never `Float`, never app-side float arithmetic.
 * Integer quantities (tickets, units) are plain integers, matching the
 * input-arithmetic precedent of `stock.ts`.
 *
 * READ CLIENT: the functions take a client so the route can run them inside
 * `prisma.$transaction` (compute → insert → transition, atomically) and the
 * unit tests can pass a mocked one. The interface follows the same minimal
 * structural pattern as `stock.ts`'s `ComboComponentLookup`: one method per
 * delegate, `where`-only arguments, row-shaped returns.
 */

export type SettlementErrorCode =
  | 'CONTRACT_MISSING'
  | 'CONTRACT_INVALID'
  | 'QUOTE_MISSING'
  | 'QUOTE_INVALID';

/**
 * Domain failure raised while computing the fee. The spec defines the fee as
 * computed FROM the contract for every mode, so a missing contract row or a
 * mode without its agreed amount has no defined amount to pay: settlement
 * fails loudly instead of inventing a default (proposal decision 4 — no
 * global pricing policy). The endpoint maps it to a 409 with a Spanish
 * domain message; nothing is written because the throw rolls the
 * transaction back.
 */
export class SettlementError extends Error {
  constructor(
    public readonly code: SettlementErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'SettlementError';
  }
}

/**
 * Spanish domain texts for the two quote fee errors, verbatim from design
 * D8's error-taxonomy table. The settlement route maps the thrown code to
 * these title/message pairs with a 409 (exactly parallel to the existing
 * contract mapping). `QUOTE_MISSING` is thrown by `computeSettlementTotals`
 * when the pricing flag is ON and no quote row exists (task 2.2), while
 * `computeQuotePlatformFee` receives the lines of an already-found quote
 * row and raises `QUOTE_INVALID`.
 */
export const QUOTE_ERROR_TEXT = {
  QUOTE_MISSING: {
    title: 'Presupuesto faltante',
    message: 'El evento no tiene presupuesto para calcular la comisión',
  },
  QUOTE_INVALID: {
    title: 'Presupuesto inválido',
    message: 'El presupuesto no define importes válidos para calcular la comisión',
  },
} as const;

/** The event's one contract row (`EventContract.eventId @unique`). */
export interface ContractTerms {
  feeMode: 'FIXED' | 'PERCENTAGE' | 'MIXED';
  fixedAmount: Prisma.Decimal | null;
  percentage: Prisma.Decimal | null;
}

/** Everything the endpoint writes into `EventSettlement` and reports back. */
export interface SettlementTotals {
  ticketsIssued: number;
  ticketsRedeemed: number;
  ticketsUnredeemed: number;
  soldQty: number;
  deliveredQty: number;
  countedCash: Prisma.Decimal;
  recordedPosSales: Prisma.Decimal;
  cashDiff: Prisma.Decimal;
  revenue: Prisma.Decimal;
  platformFee: Prisma.Decimal;
}

/** Row shapes consumed from the minimal read methods below. */
export interface PaidOrderRow {
  total: Prisma.Decimal;
  gateway: string | null;
}

export interface ClosedSessionRow {
  closingCount: Prisma.Decimal | null;
}

export interface SoldItemRow {
  productId: string | null;
  qty: number;
}

export interface ComponentTermsRow {
  comboId: string;
  qty: number;
}

export interface ProductPoolRow {
  pendingDelivery: number;
}

/** The event-scoped delegates `computeSettlementTotals` reads. */
export interface SettlementReadClient {
  // The two pricing-flag members are derived from the REAL client types
  // (the `gate-row.ts` precedent) rather than hand-written: `findFirst`/
  // `findUnique` carry Prisma's generic `SelectSubset`/`AtLeast` argument
  // types, which a structural `{ where: Record<string, unknown> }` copy does
  // not relate to. The route's transaction client stays assignable, and the
  // test mocks are plain `vi.fn()` doubles.
  siteConfig: Pick<PrismaClient['siteConfig'], 'findFirst'>;
  eventQuote: Pick<PrismaClient['eventQuote'], 'findUnique'>;
  eventTicket: {
    count(args: { where: Record<string, unknown> }): Promise<number>;
  };
  eventRedemption: {
    count(args: { where: Record<string, unknown> }): Promise<number>;
  };
  eventOrder: {
    findMany(args: { where: Record<string, unknown> }): Promise<readonly PaidOrderRow[]>;
  };
  eventCashSession: {
    findMany(args: { where: Record<string, unknown> }): Promise<readonly ClosedSessionRow[]>;
  };
  eventOrderItem: {
    findMany(args: { where: Record<string, unknown> }): Promise<readonly SoldItemRow[]>;
  };
  eventProductComponent: {
    findMany(args: { where: Record<string, unknown> }): Promise<readonly ComponentTermsRow[]>;
  };
  eventProduct: {
    findMany(args: { where: Record<string, unknown> }): Promise<readonly ProductPoolRow[]>;
  };
  eventContract: {
    findUnique(args: { where: Record<string, unknown> }): Promise<ContractTerms | null>;
  };
}

/**
 * The subset of the transaction client the D5 event-row lock needs: the
 * tagged-template `$queryRaw` of an interactive `prisma.$transaction`.
 */
export interface SettlementLockClient {
  $queryRaw<T = unknown>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T>;
}

/**
 * D5 event-row lock — `SELECT id FROM "Event" WHERE id = $1 FOR UPDATE`.
 *
 * The FIRST statement of the settlement transaction (this file's call site:
 * `lockEventRow(tx, eventId)` before `computeSettlementTotals`); the quote
 * `PUT` transaction (PR4) takes the same lock first on its side, so quote
 * edits and settlement serialize on the event row instead of racing:
 * whichever transaction gets the lock first commits its view of the quote,
 * and the other one reads it afterwards. The event row always exists (unlike
 * a not-yet-created quote row), so the lock cannot miss. Throws nothing; a
 * failed lock rolls the transaction back.
 */
export async function lockEventRow(
  client: SettlementLockClient,
  eventId: string
): Promise<void> {
  await client.$queryRaw`SELECT id FROM "Event" WHERE id = ${eventId} FOR UPDATE`;
}

/** Prisma returns `Decimal` for `Decimal` columns; mocks may hand back numbers. */
function toDecimal(value: Prisma.Decimal | number | string): Prisma.Decimal {
  return value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);
}

/**
 * Platform fee for the event's contract mode (task 7.4 / spec "Contract fee
 * computed for all three fee modes" / design D7):
 *
 * | Mode        | Formula                                              |
 * |-------------|------------------------------------------------------|
 * | `FIXED`     | `fixedAmount` (the agreed amount, verbatim)          |
 * | `PERCENTAGE`| `revenue × percentage ÷ 100`                         |
 * | `MIXED`     | `fixedAmount + revenue × percentage ÷ 100`           |
 *
 * `percentage` is stored as a percentage number (`10` means 10 %, the same
 * semantics as the contract upsert schema). Division by 100 only shifts the
 * decimal point, so every result is exact in `Decimal` — no precision loss.
 * REVENUE is computed by the caller (see `computeSettlementTotals`): the sum
 * of this event's `PAID` order totals across EVERY gateway — `POS`,
 * `STRIPE`, `MERCADOPAGO` — because a PAID order is money the organizer
 * actually received. `PENDING` (awaiting gateway confirmation) and
 * `CANCELLED` (abandoned or refunded) carry no revenue and are excluded.
 * POS sales count as revenue too; they are ALSO the recorded-cash side of
 * the arqueo, which reads only that gateway subset.
 *
 * Throws `SettlementError` instead of assuming an amount when the contract
 * row is absent (`CONTRACT_MISSING`) or the mode lacks its agreed value
 * (`CONTRACT_INVALID`).
 */
export function computePlatformFee(
  contract: ContractTerms,
  revenue: Prisma.Decimal
): Prisma.Decimal {
  switch (contract.feeMode) {
    case 'FIXED': {
      if (contract.fixedAmount === null) {
        throw new SettlementError(
          'CONTRACT_INVALID',
          'FIXED fee mode requires the agreed fixedAmount'
        );
      }
      return toDecimal(contract.fixedAmount);
    }
    case 'PERCENTAGE': {
      if (contract.percentage === null) {
        throw new SettlementError(
          'CONTRACT_INVALID',
          'PERCENTAGE fee mode requires the agreed percentage'
        );
      }
      return revenue.mul(toDecimal(contract.percentage)).div(100);
    }
    case 'MIXED': {
      if (contract.fixedAmount === null || contract.percentage === null) {
        throw new SettlementError(
          'CONTRACT_INVALID',
          'MIXED fee mode requires both fixedAmount and percentage'
        );
      }
      return toDecimal(contract.fixedAmount).add(
        revenue.mul(toDecimal(contract.percentage)).div(100)
      );
    }
    default:
      throw new SettlementError(
        'CONTRACT_INVALID',
        `Unknown fee mode: ${String(contract.feeMode)}`
      );
  }
}

/** Exactly four legal line kinds, no fifth (design D1). */
const QUOTE_LINE_KINDS = new Set<string>([
  'TICKETING_BASE',
  'TICKETING_PER_TICKET',
  'POS_USER',
  'EQUIPMENT',
]);

/**
 * Row shape `computeQuotePlatformFee` reads — exactly what Prisma returns
 * for `EventQuoteLine` (`kind` typed as `string` on purpose: the unknown-kind
 * check below is defensive, the enum makes it unreachable).
 */
export interface QuoteLineRow {
  kind: string;
  quantity: number;
  unitAmount: Prisma.Decimal | number | string;
}

/**
 * Quote-based platform fee (task 2.1 / spec "Quote-based platform fee when
 * the pricing flag is ON" / design D3) — the flag-ON counterpart of
 * `computePlatformFee`, which stays byte-for-byte untouched as the flag-OFF
 * rollback path.
 *
 * ```
 * effectiveQty(line) = line.kind === 'TICKETING_PER_TICKET' ? ticketsIssued : line.quantity
 * platformFee        = Σ over lines of unitAmount × effectiveQty
 * ```
 *
 * EXACTNESS (D3): every line total is `unitAmount.mul(effectiveQty)` — an
 * integer multiplier over a `Decimal` — summed with `.add`. No division, no
 * percentage, no `Number()` conversion on money: `1500.50 × 37` is exactly
 * `55518.50`, never a binary-float approximation.
 *
 * DERIVED QUANTITY (D2): `TICKETING_PER_TICKET` rows store `quantity = 0` as
 * a documented placeholder; this function is the ONLY reader of quote
 * quantities and never reads that kind's stored value — `ticketsIssued`
 * (the single event-scoped count `computeSettlementTotals` already
 * computes) substitutes for it, so the per-ticket fee cannot drift from the
 * reconciled ticket count.
 *
 * VALIDATION (D3 / spec "Missing or invalid quote blocks settlement"): an
 * empty line set, an unknown kind, a negative `unitAmount`, or
 * `quantity < 1` on any non-per-ticket kind throws
 * `SettlementError('QUOTE_INVALID')` with the D8 Spanish domain message.
 * The helper receives the lines of a quote row that EXISTS — an absent row
 * is `QUOTE_MISSING`, checked by the settlement call site (task 2.2), not
 * here. Settlement never invents a default fee (proposal decision 8), and a
 * zero-fee quote is legal: all-zero lines sum to `0` and settle normally.
 */
export function computeQuotePlatformFee(
  lines: readonly QuoteLineRow[],
  ticketsIssued: number
): Prisma.Decimal {
  if (lines.length === 0) {
    throw new SettlementError('QUOTE_INVALID', QUOTE_ERROR_TEXT.QUOTE_INVALID.message);
  }

  let fee = new Prisma.Decimal(0);
  for (const line of lines) {
    if (!QUOTE_LINE_KINDS.has(line.kind)) {
      throw new SettlementError('QUOTE_INVALID', QUOTE_ERROR_TEXT.QUOTE_INVALID.message);
    }
    const unitAmount = toDecimal(line.unitAmount);
    if (unitAmount.isNegative()) {
      throw new SettlementError('QUOTE_INVALID', QUOTE_ERROR_TEXT.QUOTE_INVALID.message);
    }
    const isPerTicket = line.kind === 'TICKETING_PER_TICKET';
    const effectiveQty = isPerTicket ? ticketsIssued : line.quantity;
    if (!isPerTicket && effectiveQty < 1) {
      throw new SettlementError('QUOTE_INVALID', QUOTE_ERROR_TEXT.QUOTE_INVALID.message);
    }
    fee = fee.add(unitAmount.mul(effectiveQty));
  }
  return fee;
}

/**
 * Computes every settlement total for ONE event from that event's records
 * only (spec "Settlement runs per closed event"): nothing here reads another
 * event's rows, and nothing here reads the recurring regime.
 *
 * TICKETS (task 7.2):
 * - `ticketsIssued` = this event's `EventTicket` rows (issued only on
 *   payment confirmation, so every ticket belongs to a PAID order).
 * - `ticketsRedeemed` = this event's `EventRedemption` rows of kind
 *   `ENTRY`. `@@unique([token, kind])` guarantees at most ONE row per
 *   (token, kind), and an ENTRY row exists at most once per ticket token —
 *   so counting ENTRY rows counts redeemed tickets exactly once each. A
 *   `DELIVERY` row on the same token (product handover, one per order) is a
 *   different kind and never enters this count: a token holding both kinds
 *   contributes ONE redemption to the ENTRY total, not two.
 * - `ticketsUnredeemed` = issued − redeemed; an ENTRY redemption always
 *   belongs to a ticket of the same event, so the subtraction cannot go
 *   negative under the schema's constraints.
 *
 * CANTINA RECONCILIATION (task 7.3) — sold vs delivered, exact for combos:
 * - `soldQty` replays the SALE side from the order records with the SAME
 *   component lookup `sellProduct` uses: every PAID order line contributes
 *   its own qty (the sold row — for a combo, the combo row itself) plus
 *   `component.qty × line.qty` for each component. This mirrors exactly the
 *   awaiting-handover increments `sellProduct` performed at sale time
 *   (combo row AND component rows, design decision A).
 * - `deliveredQty` = `soldQty` − the sum of this event's products'
 *   awaiting-handover pool. The pool is written by exactly two paths —
 *   increased once per sold unit by `sellProduct`, decreased once per
 *   handed-over unit by `deliverProduct` (the handover drains the union of
 *   top-level lines and expanded components, decision A) — starting from
 *   zero at product creation. So pool = sold − delivered, and solving for
 *   `deliveredQty` is exact.
 * - WHY THE SHARED ROW CANNOT CORRUPT THE TOTALS: a product sold BOTH
 *   standalone and as a combo component shares ONE pool row. Both sale
 *   paths INCREASE that same row, and the sold-side replay iterates every
 *   order line — the sums are additive, so the shared row can neither
 *   double count nor lose units. Per-product deduplication exists only in
 *   the handover's per-row guards, not in these totals.
 * - The explicit difference is `soldQty − deliveredQty` (the units still
 *   awaiting handover), reported by the two columns side by side.
 *
 * CASH ARQUEO (task 7.5 / spec "Cash arqueo reconciled at settlement"):
 * - `countedCash` = summed `closingCount` of this event's CLOSED cash
 *   sessions (an OPEN session blocked settlement before this ran).
 * - `recordedPosSales` = this event's `PAID` orders taken with
 *   `gateway = 'POS'` — the till's own recorded sales.
 * - `cashDiff = countedCash − recordedPosSales`: zero means the arqueo
 *   matches; a NEGATIVE value means the drawer counted less than the till
 *   recorded (a shortage of that magnitude).
 *
 * All reads carry `eventId`; the fee comes from the event's quote lines when
 * the pricing flag is ON, otherwise from the contract row (design D4).
 */
export async function computeSettlementTotals(
  client: SettlementReadClient,
  eventId: string
): Promise<SettlementTotals> {
  const ticketsIssued = await client.eventTicket.count({ where: { eventId } });
  const ticketsRedeemed = await client.eventRedemption.count({
    where: { eventId, kind: 'ENTRY' },
  });
  const ticketsUnredeemed = ticketsIssued - ticketsRedeemed;

  // REVENUE + recorded POS cash: this event's PAID orders only (see the fee
  // doc above for the gateway rule). Decimal sums, never floats (D7).
  const paidOrders = await client.eventOrder.findMany({
    where: { eventId, status: 'PAID' },
  });
  let revenue = new Prisma.Decimal(0);
  let recordedPosSales = new Prisma.Decimal(0);
  for (const order of paidOrders) {
    const total = toDecimal(order.total);
    revenue = revenue.add(total);
    if (order.gateway === 'POS') {
      recordedPosSales = recordedPosSales.add(total);
    }
  }

  const closedSessions = await client.eventCashSession.findMany({
    where: { eventId, status: 'CLOSED' },
  });
  let countedCash = new Prisma.Decimal(0);
  for (const session of closedSessions) {
    if (session.closingCount !== null) {
      countedCash = countedCash.add(toDecimal(session.closingCount));
    }
  }
  const cashDiff = countedCash.sub(recordedPosSales);

  // Sold: PAID order lines with a product, expanded by the same component
  // lookup `sellProduct` used at sale (see the doc comment above).
  const soldItems = await client.eventOrderItem.findMany({
    where: { eventId, productId: { not: null }, order: { status: 'PAID' } },
  });
  const components = await client.eventProductComponent.findMany({
    where: { eventId },
  });
  const componentsByCombo = new Map<string, Array<{ qty: number }>>();
  for (const component of components) {
    const list = componentsByCombo.get(component.comboId) ?? [];
    list.push({ qty: component.qty });
    componentsByCombo.set(component.comboId, list);
  }

  let soldQty = 0;
  for (const item of soldItems) {
    if (item.productId === null) continue; // guarded by the WHERE clause
    soldQty += item.qty;
    for (const component of componentsByCombo.get(item.productId) ?? []) {
      soldQty += component.qty * item.qty;
    }
  }

  // Delivered: sold minus whatever still sits in the awaiting-handover pool
  // of this event's products (the pool's only writers are the sale and the
  // handover described above, so the subtraction is exact).
  const pools = await client.eventProduct.findMany({ where: { eventId } });
  let awaitingHandover = 0;
  for (const pool of pools) {
    awaitingHandover += pool.pendingDelivery;
  }
  const deliveredQty = soldQty - awaitingHandover;

  // SINGLE FLAG READ POINT (design D4): the pricing flag is read exactly
  // once per settlement, through the injected client — never `gate.ts`'s
  // module-level `prisma` — so tests can drive both paths and pin the
  // single read. Fail-closed BOTH ways: only an explicit `'true'` (trimmed,
  // case-insensitive, same predicate as `gate.ts`) selects the quote path;
  // an absent row, `''`, or any other value keeps the contract path.
  const flagRow = await client.siteConfig.findFirst({
    where: { clubId: null, key: EVENT_QUOTE_PRICING_KEY },
    select: { value: true },
    // Full ordering (not just updatedAt) so a duplicate platform row can
    // never flip the fee source run-to-run — mirrors `gate.ts`.
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
  });
  const quotePricingEnabled =
    flagRow !== null && flagRow.value.trim().toLowerCase() === 'true';

  let platformFee: Prisma.Decimal;
  if (quotePricingEnabled) {
    // QUOTE PATH (design D3 / spec SET-7): the contract is NOT read for the
    // fee — `revenue` above is still computed and stored, but informationally.
    const quote = await client.eventQuote.findUnique({
      where: { eventId },
      include: { lines: true },
    });
    if (!quote) {
      // QUOTE_MISSING at the settlement call site (spec SET-8): a quoteless
      // event cannot settle while the flag is ON — no default fee is ever
      // invented (proposal decision 8). The throw rolls the transaction
      // back, so nothing is written.
      throw new SettlementError(
        'QUOTE_MISSING',
        QUOTE_ERROR_TEXT.QUOTE_MISSING.message
      );
    }
    // QUOTE_INVALID propagates from `computeQuotePlatformFee`'s validation.
    platformFee = computeQuotePlatformFee(quote.lines, ticketsIssued);
  } else {
    // CONTRACT PATH (flag OFF / absent row): byte-for-byte the PR2 behavior —
    // the rollback switch restores exactly this code path.
    const contract = await client.eventContract.findUnique({ where: { eventId } });
    if (!contract) {
      throw new SettlementError(
        'CONTRACT_MISSING',
        'The event has no platform contract to compute the fee from'
      );
    }
    platformFee = computePlatformFee(contract, revenue);
  }

  return {
    ticketsIssued,
    ticketsRedeemed,
    ticketsUnredeemed,
    soldQty,
    deliveredQty,
    countedCash,
    recordedPosSales,
    cashDiff,
    revenue,
    platformFee,
  };
}
