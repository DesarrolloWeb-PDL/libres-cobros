import type { EventOrderStatus, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { isEventsEnabled } from '@/lib/eventos/gate';
import { verifyOrderToken } from '@/lib/eventos/order-token';

/**
 * Delivery preview loader (task 6.4 / spec event-cantina "DELIVERY redemption
 * shows exactly what to hand over" / design diagram 4 line "GET order by token").
 *
 * Server-only logic shared by the `GET /api/event-staff/deliveries` handler
 * (and unit-tested directly, loader-style like `public-page.ts`):
 *
 * 1. Gate FIRST (design D9): while `events_enabled` is off nothing is read,
 *    so a disabled subsystem is indistinguishable from an absent order.
 * 2. The signed order token (design open question 406) must verify AND carry
 *    THIS event's id; an invalid, tampered or foreign token collapses into
 *    the same `{ notFound: true }` — no order data is ever produced, so the
 *    caller can answer a plain 404 with zero disclosure.
 * 3. The order row is re-checked against the event: a genuine token whose
 *    order belongs elsewhere never leaks its contents.
 * 4. Combo expansion mirrors `sellProduct`'s fan-out with the SAME component
 *    lookup (`{ eventId, comboId }`): the POS sale records TOP-LEVEL lines
 *    (one per product sold, combo = one line) and increments `pendingDelivery`
 *    on the SOLD row plus every component, so the handover list must expand
 *    to the PHYSICAL goods with exact quantities — what staff actually hands
 *    over — while `drainLines` (confirm-only) carries the full sale fan-out
 *    so every incremented row is decremented again.
 *
 * The result carries no buyer PII (design D6): order id, status, total and
 * expanded item lines only.
 */

/** One physical item to hand over: the expanded product and its exact quantity. */
export interface DeliveryLine {
  productId: string;
  name: string;
  qty: number;
}

export interface DeliveryOrderPreview {
  orderId: string;
  status: EventOrderStatus;
  /** Money stays a `Decimal` on the way out (design D7). */
  total: Prisma.Decimal;
  /** Physical handover display list: combos expanded, ticket lines skipped. */
  items: DeliveryLine[];
  /**
   * Confirm-only drain list: every row `sellProduct` moved for this order —
   * top-level `EventOrderItem` lines UNION their expanded components,
   * aggregated per `productId` (one guarded decrement per distinct row).
   *
   * NOT part of the preview response: the SCREEN shows physical items only,
   * while the combo row drains silently because `sellProduct` incremented it
   * at sale time (wave 1) — without this drain, Phase 7's sold-vs-delivered
   * reconciliation would report a phantom difference (parent decision A).
   */
  drainLines: { productId: string; qty: number }[];
}

/** ONE shape of absence: gate off, bad token, foreign token, missing order. */
export type DeliveryPreviewResult =
  | { notFound: true }
  | { notFound: false; order: DeliveryOrderPreview };

export async function loadDeliveryPreview(
  eventId: string,
  token: string | null | undefined
): Promise<DeliveryPreviewResult> {
  if (!(await isEventsEnabled())) return { notFound: true };

  const payload = verifyOrderToken(token);
  if (!payload || payload.eventId !== eventId) return { notFound: true };

  const order = await prisma.eventOrder.findUnique({
    where: { id: payload.orderId },
    select: {
      id: true,
      eventId: true,
      status: true,
      total: true,
      items: {
        where: { productId: { not: null } },
        select: { productId: true, qty: true, product: { select: { name: true } } },
      },
    },
  });
  if (!order || order.eventId !== eventId) return { notFound: true };

  const expanded = await expandOrderLines(eventId, order.items);

  return {
    notFound: false,
    order: {
      orderId: order.id,
      status: order.status,
      total: order.total,
      items: expanded.items,
      drainLines: expanded.drainLines,
    },
  };
}

/**
 * One pass over the order lines producing BOTH lists the confirm path needs:
 *
 * - `items` — the DISPLAY list: the physical goods only (combos expanded to
 *   components, ticket lines skipped, repeated products aggregated). This is
 *   what staff sees and it does NOT change with the drain bookkeeping.
 * - `drainLines` — the CONFIRM list: every row `sellProduct` moved for this
 *   order. `sellProduct` moves the SOLD row itself first (for a combo, the
 *   combo row's bookkeeping pool) and then fans out to each component, so
 *   the drain is the UNION of top-level lines and expanded components,
 *   aggregated per `productId`: the combo row drains silently (the screen
 *   never shows it) because the sale incremented it, while the components
 *   are the physical handover. A line WITHOUT components (simple product or
 *   componentless combo) is both the sold row and the physical item, so it
 *   is drained exactly once. Aggregation keeps one guarded statement per
 *   distinct row even when a product appears both standalone and inside a
 *   combo in the same order. Quantities are INPUT arithmetic only (design
 *   D4): line qty for the sold row, `component.qty x line.qty` for the fan-out.
 */
async function expandOrderLines(
  eventId: string,
  lines: {
    productId: string | null;
    qty: number;
    product: { name: string } | null;
  }[]
): Promise<{
  items: DeliveryLine[];
  drainLines: { productId: string; qty: number }[];
}> {
  const items = new Map<string, DeliveryLine>();
  const drain = new Map<string, number>();

  const addItem = (productId: string, name: string, qty: number): void => {
    const existing = items.get(productId);
    if (existing) {
      existing.qty += qty;
      return;
    }
    items.set(productId, { productId, name, qty });
  };

  const addDrain = (productId: string, qty: number): void => {
    drain.set(productId, (drain.get(productId) ?? 0) + qty);
  };

  for (const line of lines) {
    if (!line.productId) continue;

    // (1) The row `sellProduct` moved FIRST for this line: the sold product
    //     itself. For a combo this is the combo row's bookkeeping pool —
    //     invisible on screen, drained silently here.
    addDrain(line.productId, line.qty);

    // The SAME lookup `sellProduct` uses, scoped to this event + combo:
    // a combo can only ever consume components stored against the SAME event.
    const components = await prisma.eventProductComponent.findMany({
      where: { eventId, comboId: line.productId },
      include: { component: { select: { name: true } } },
    });

    if (components.length === 0) {
      // No fan-out: the line IS the physical item (simple product or a combo
      // recorded without components) — already covered by (1), so only the
      // display line is added; never a second drain of the same row.
      addItem(line.productId, line.product?.name ?? line.productId, line.qty);
      continue;
    }

    // (2) The fan-out rows: the components are the physical goods handed over.
    for (const component of components) {
      const qty = component.qty * line.qty;
      addDrain(component.componentId, qty);
      addItem(component.componentId, component.component?.name ?? component.componentId, qty);
    }
  }

  return {
    items: [...items.values()],
    drainLines: [...drain.entries()].map(([productId, qty]) => ({ productId, qty })),
  };
}
