import { NextRequest } from 'next/server';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireEventGate, requireEventStaff } from '@/lib/eventos/guard';
import { assertRoleCapability } from '@/lib/eventos/roles';
import { sellProduct, StockConflictError } from '@/lib/eventos/stock';
import { validationDetail } from '@/types/eventos';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

/**
 * POS sale — `POST /api/event-staff/pos`
 * (task 6.3 / specs "Atomic stock via conditional updateMany" +
 * "Shift and cash session lifecycle" / design D4 + sequence diagram 3).
 *
 * | Question                          | Decided by                                  |
 * |-----------------------------------|---------------------------------------------|
 * | Subsystem enabled?                | `requireEventGate` FIRST; off => plain 404 (D9) |
 * | Who is operating?                 | `requireEventStaff` WITHOUT a requiredRole (two roles may sell), then `assertRoleCapability(role, 'sale')` |
 * | Is a cash session open?           | the `status: 'OPEN'` read inside the transaction — none => 409, nothing written |
 * | What does a line cost?            | the `EventProduct.price` column read INSIDE the transaction — never the client |
 * | Does the stock move?              | `sellProduct` from `stock.ts` ONLY (design D4): one conditional `updateMany`, zero rows IS the rejection |
 * | Gateway?                          | none: `gateway: 'POS'`, cash already received — no HTTP call anywhere in this file |
 *
 * ONE TRANSACTION (sequence diagram 3): open-session check, product reads,
 * `EventOrder` insert, `EventOrderItem` inserts and every guarded stock move
 * commit or roll back together. A `StockConflictError` (or any throw below)
 * undoes the order and the items with the stock — the rollback IS the
 * compensation, exactly like the checkout's reservations.
 *
 * ONLINE-ONLY (spec event-cantina "Cantina requires connectivity"): there is
 * no offline queue, no deferred submission, no local stock mutation — a POS
 * station that cannot reach the server fails the sale outright (design D5).
 */

const SaleLineSchema = z.object({
  productId: z.string().min(1, 'Producto requerido'),
  qty: z.number().int('Cantidad inválida').min(1, 'Cantidad inválida'),
});

/**
 * `eventId` is the REQUEST's event and is checked against the staff session
 * by the guard (a mismatch is 403). `staffId`, `status`, `total`,
 * `idempotencyKey` and any per-line price are deliberately absent from the
 * schema: zod strips unknown keys, so a client that smuggles them gets them
 * ignored — identity comes from the session and money from the catalog.
 */
const PosSaleSchema = z.object({
  eventId: z.string().min(1, 'Evento requerido'),
  items: z.array(SaleLineSchema).min(1, 'Sin productos para la venta'),
});

/** Plain 404: never echo `error.message` or a gate-specific code (design D9). */
function notFound() {
  return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
}

/** Maps the guard's contract: 401 / 403 / everything else => plain 404. */
function authError(error: EventAuthError) {
  if (error.status === 401) {
    return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
  }
  if (error.status === 403) {
    return apiError('Forbidden', 403, 'Forbidden for this event or role', 'FORBIDDEN');
  }
  return notFound();
}

/**
 * Domain rejection raised INSIDE the transaction: the staff member has no
 * OPEN `EventCashSession` for this exact event+staff — the session was
 * closed, or was never opened. Mapped to 409 `CASH_SESSION_CLOSED` after
 * the rollback; because the check runs FIRST, nothing was ever written.
 */
class CashSessionClosedError extends Error {
  constructor() {
    super('No open cash session for this event and staff member');
    this.name = 'CashSessionClosedError';
  }
}

/**
 * Domain rejection raised INSIDE the transaction: a requested product does
 * not exist against THIS event (unknown id, or an id owned by another
 * event). Mapped to a PLAIN 404 so the API never discloses that a product
 * exists somewhere else (same convention as the redemptions route).
 */
class ProductNotFoundError extends Error {
  constructor() {
    super('Product not found for this event');
    this.name = 'ProductNotFoundError';
  }
}

/** Prisma returns `Decimal` for `Decimal` columns; mocks may hand back numbers. */
function toDecimal(value: Prisma.Decimal | number | string): Prisma.Decimal {
  return value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);
}

/**
 * Record a cash POS sale for the caller's open cash session.
 *
 * Order is fixed by the tasks: gate first (404 when off), then validation,
 * then the staff guard WITHOUT a role restriction — this endpoint accepts
 * both `CAJA` and `CANTINA`, so the role matrix (`assertRoleCapability`,
 * design line 349) is the discriminator and `PUERTA` dies here with 403.
 * Everything after that runs inside ONE `prisma.$transaction`.
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Gate FIRST: with `events_enabled` off the endpoint answers 404,
    //    indistinguishable from a missing route (design D9).
    await requireEventGate();

    const body = await request.json().catch(() => null);
    const parsed = PosSaleSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }
    const { eventId, items } = parsed.data;

    // 2. Staff session for THIS event (401/403/plain-404 like redemptions),
    //    then the matrix: only CAJA and CANTINA hold the 'sale' capability.
    const staff = await requireEventStaff(request, eventId);
    assertRoleCapability(staff.role, 'sale');

    // 3. ONE transaction (design sequence diagram 3).
    const result = await prisma.$transaction(async (tx) => {
      // (1) The caller's OPEN session for this exact event+staff. The partial
      //     unique index `EventCashSession_one_open_per_staff_event`
      //     guarantees at most one OPEN row per pair, so `findFirst` is
      //     deterministic. A closed (or never opened) session answers NO row
      //     and NOTHING below runs: no order, no items, no stock move.
      const session = await tx.eventCashSession.findFirst({
        where: { eventId, staffId: staff.staffId, status: 'OPEN' },
        select: { id: true },
      });
      if (!session) throw new CashSessionClosedError();

      // (1b) Product rows read INSIDE the transaction and scoped to this
      //      event: a foreign or unknown id finds no row => plain 404 with
      //      zero disclosure, and the prices below are the COLUMN's values —
      //      a client-sent price never reaches this code path.
      const productIds = [...new Set(items.map((line) => line.productId))];
      const rows = await tx.eventProduct.findMany({
        where: { eventId, id: { in: productIds } },
        select: { id: true, price: true },
      });
      const priceById = new Map(rows.map((row) => [row.id, toDecimal(row.price)]));
      if (priceById.size !== productIds.length) throw new ProductNotFoundError();

      // Money: exact Decimal arithmetic only (design D7) — column price x
      // qty, summed with Decimal methods. Never `Float`, never the wire.
      let total = new Prisma.Decimal(0);
      for (const line of items) {
        total = total.add(priceById.get(line.productId)!.mul(line.qty));
      }

      // (2) `status: 'PAID'` — a cash sale: the money was handed over at the
      //     counter, so there is no gateway confirmation to await (online
      //     checkout stays PENDING until its webhook). `gateway: 'POS'` is
      //     the marker that distinguishes these sales from online
      //     `STRIPE`/`MERCADOPAGO` orders: Phase 7's cash arqueo (task 7.5)
      //     sums exactly this marker per event against the counted cash.
      //     `idempotencyKey` is minted HERE with `randomUUID()` — clients
      //     never supply it, so the body field of the same name (stripped by
      //     zod) can neither collide with nor impersonate an order key.
      const created = await tx.eventOrder.create({
        data: {
          eventId,
          idempotencyKey: randomUUID(),
          status: 'PAID',
          total,
          gateway: 'POS',
        },
      });

      // (3) One `EventOrderItem` per requested line, at the column price
      //     read above. Top-level products are recorded EXACTLY as asked: a
      //     combo stays ONE line at the combo's price and its components are
      //     NOT expanded here. Wave 1's `sellProduct` already increments
      //     `pendingDelivery` per component in the same statement as its
      //     decrement, and task 6.4's DELIVERY handover expands combos with
      //     the same component lookup at handover time.
      await tx.eventOrderItem.createMany({
        data: items.map((line) => ({
          eventId,
          orderId: created.id,
          productId: line.productId,
          qty: line.qty,
          unitPrice: priceById.get(line.productId)!,
        })),
      });

      // (4) The conditional stock move — the ONLY write path for `stock` and
      //     `pendingDelivery` (design D4). `sellProduct` throws
      //     `StockConflictError` on a zero-row match; the throw leaves this
      //     transaction, which rolls back the order, the items and every
      //     earlier stock move together.
      for (const line of items) {
        await sellProduct(
          { products: tx.eventProduct, components: tx.eventProductComponent },
          { eventId, productId: line.productId, qty: line.qty }
        );
      }

      return {
        order: created,
        lines: items.map((line) => ({
          productId: line.productId,
          qty: line.qty,
          unitPrice: priceById.get(line.productId)!,
        })),
      };
    });

    // No gateway HTTP call exists in this route: a POS sale is cash, and the
    // spec forbids an offline queue — connectivity is required, nothing is
    // cached locally (event-cantina "Cantina requires connectivity").
    // The response carries no buyer PII: there is no buyer at a counter.
    return apiSuccess({
      data: {
        id: result.order.id,
        total: result.order.total,
        items: result.lines,
        gatewayRef: null,
      },
    });
  } catch (error) {
    // The transaction already rolled everything back; these mappings only
    // classify what the rollback reported.
    if (error instanceof EventAuthError) return authError(error);
    if (error instanceof StockConflictError) {
      return apiError(
        'Stock insuficiente',
        409,
        'No hay stock suficiente para los productos solicitados',
        'STOCK_INSUFFICIENT'
      );
    }
    if (error instanceof CashSessionClosedError) {
      return apiError(
        'Sesión de caja cerrada',
        409,
        'No hay una sesión de caja abierta para este evento',
        'CASH_SESSION_CLOSED'
      );
    }
    if (error instanceof ProductNotFoundError) return notFound();
    return apiDbError(error, 'POS sale failed');
  }
}
