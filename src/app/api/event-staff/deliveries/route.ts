import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireEventGate, requireEventStaff } from '@/lib/eventos/guard';
import { assertRoleCapability } from '@/lib/eventos/roles';
import { StockConflictError, deliverProduct } from '@/lib/eventos/stock';
import { loadDeliveryPreview } from './preview';

export const dynamic = 'force-dynamic';

/**
 * Cantina DELIVERY handover — `/api/event-staff/deliveries`
 * (tasks 6.4 / specs CAN-3 + CAN-4 / design D3 + sequence diagram 4).
 *
 * | Question                          | Decided by                                  |
 * |-----------------------------------|---------------------------------------------|
 * | Subsystem enabled?                | `requireEventGate` FIRST; off => plain 404 (D9) |
 * | Who is handing over?              | `requireEventStaff(request, eventId)` — the staff row is revalidated per request (STA-3) |
 * | May this role deliver?            | `assertRoleCapability(role, 'delivery')` — the matrix grants it to CANTINA ONLY (task 3.4) |
 * | Which order, what to hand over?   | `loadDeliveryPreview`: signed order token (question 406) + event scoping + combo expansion |
 * | Is the order deliverable?         | status MUST be `PAID`, same event (read before any write) |
 * | Was it already delivered?         | ONLY the `@@unique([token, kind])` constraint (D3) |
 * | Is the stock consistent?          | per-component `pendingDelivery >= qty` guards; zero rows => WHOLE transaction rolls back |
 *
 * METHOD SPLIT (design diagram 4):
 *
 * - `GET ?eventId&token` — PREVIEW: the handover screen reads it to list each
 *   item and its EXACT quantity before anything is confirmed. Read-only.
 * - `POST {eventId, token}` — CONFIRM: ONE `prisma.$transaction` that
 *   (1) inserts `EventRedemption({token, kind: 'DELIVERY', eventId, orderId,
 *   staffId})` and (2) calls `deliverProduct` per row of the DRAIN LIST —
 *   top-level `EventOrderItem` lines UNION their expanded components,
 *   deduplicated per `productId` (combos fan out with the same lookup
 *   `sellProduct` used at sale, AND the combo row itself drains because
 *   `sellProduct` incremented it). The screen keeps showing only the
 *   physical items; the combo-row drain is invisible bookkeeping. Any
 *   zero-row guard throws, the transaction rolls back EVERYTHING — no
 *   redemption row, no stock movement — and the route answers 409 with a
 *   domain message.
 *
 * FAILURE MAP: gate off / unknown or invalid token / foreign order => PLAIN
 * 404 BEFORE any write (no disclosure, design D9). Duplicate DELIVERY (P2002
 * from the constraint) => 409 `ALREADY_DELIVERED`. Zero-row guard => 409
 * `STOCK_INCONSISTENT`. Non-`PAID` order => 409 `ORDER_NOT_PAID`.
 *
 * RESPONSE CARRIES NO BUYER PII (D6): order id, status, total and the
 * expanded item lines only — never `buyerName`/`buyerEmail`/`buyerPhone`.
 *
 * The `ENTRY` kind is untouched here: `@@unique([token, kind])` is per kind,
 * so one token may hold one `ENTRY` and one `DELIVERY`, and a second
 * `DELIVERY` is the constraint's business (proven by `eventos-delivery.test.ts`).
 */

/** Plain 404: never echo `error.message` or a gate-specific code (design D9). */
function notFound() {
  return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
}

/** Prisma unique-constraint violation — the arbiter reporting back (D3). */
function isUniqueConstraintViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return (error as { code?: string }).code === 'P2002';
}

/**
 * Inline input shape (the shared zod file is outside this task's surface):
 * `eventId` + the raw signed token, length-capped so a hostile value is
 * never fed to the HMAC and the base64 decoder.
 */
function parseInput(raw: unknown): { eventId: string; token: string } | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { eventId, token } = raw as Record<string, unknown>;
  if (typeof eventId !== 'string' || eventId.length === 0) return null;
  if (typeof token !== 'string' || token.length === 0 || token.length > 4096) return null;
  return { eventId, token };
}

/** GET is read-only: auth mirrors POST so a preview never leaks past the matrix. */
async function authorize(request: NextRequest, eventId: string): Promise<void> {
  const staff = await requireEventStaff(request, eventId);
  assertRoleCapability(staff.role, 'delivery');
}

/**
 * PREVIEW — `GET /api/event-staff/deliveries?eventId=...&token=...`.
 *
 * Gate -> input validation -> staff + capability -> signed token -> order
 * scoped to the event -> EXPANDED handover list (components with exact
 * quantities). Every rejection above the read answers plain 404/403/401 with
 * no order data.
 */
export async function GET(request: NextRequest) {
  try {
    await requireEventGate();

    const input = parseInput({
      eventId: request.nextUrl.searchParams.get('eventId'),
      token: request.nextUrl.searchParams.get('token'),
    });
    if (!input) {
      return apiError('Datos inválidos', 400, 'Datos inválidos', 'VALIDATION_ERROR');
    }

    await authorize(request, input.eventId);

    const preview = await loadDeliveryPreview(input.eventId, input.token);
    if (preview.notFound) return notFound();

    return apiSuccess({
      data: {
        eventId: input.eventId,
        orderId: preview.order.orderId,
        status: preview.order.status,
        total: preview.order.total,
        items: preview.order.items,
      },
    });
  } catch (error) {
    if (error instanceof EventAuthError) {
      if (error.status === 401) {
        return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
      }
      if (error.status === 403) {
        return apiError('Forbidden', 403, 'Forbidden for this event or role', 'FORBIDDEN');
      }
      return notFound();
    }
    return apiDbError(error, 'Delivery preview failed');
  }
}

/**
 * CONFIRM — `POST /api/event-staff/deliveries` body `{eventId, token}`.
 *
 * Order of operations is fixed by the task: EVERY rejection (gate, input,
 * auth, capability, token/order scoping, order status) happens BEFORE the
 * transaction, so a failed confirm never writes. Inside the transaction the
 * insert comes first (diagram 4) and the component guards follow — a zero-row
 * match throws `StockConflictError`, which is what rolls the insert back.
 */
export async function POST(request: NextRequest) {
  try {
    await requireEventGate();

    const input = parseInput(await request.json().catch(() => null));
    if (!input) {
      return apiError('Datos inválidos', 400, 'Datos inválidos', 'VALIDATION_ERROR');
    }
    const { eventId, token } = input;

    const staff = await requireEventStaff(request, eventId);
    assertRoleCapability(staff.role, 'delivery');

    // Fresh read for THIS request: token, event scope, combo expansion.
    const preview = await loadDeliveryPreview(eventId, token);
    if (preview.notFound) return notFound();

    const { orderId, status, drainLines } = preview.order;
    if (status !== 'PAID') {
      return apiError(
        'La orden no está pagada',
        409,
        `Estado actual: ${status}`,
        'ORDER_NOT_PAID'
      );
    }

    const redemption = await prisma.$transaction(async (tx) => {
      // (1) The insert is the arbiter (D3): a duplicate DELIVERY raises
      //     P2002 here and rolls the transaction back with it.
      const created = await tx.eventRedemption.create({
        data: {
          token,
          kind: 'DELIVERY',
          eventId,
          staffId: staff.staffId,
          orderId,
        },
        select: { id: true, createdAt: true },
      });

      // (2) Per-row guards over the DRAIN LIST (top-level lines UNION
      //     expanded components, deduplicated per productId): the combo row
      //     drains silently here — the screen shows only the physical items,
      //     but `sellProduct` incremented the combo row at sale time and
      //     Phase 7's reconciliation needs it back at zero. `deliverProduct`
      //     resolves false on a zero-row match, which throws so the WHOLE
      //     transaction — including the insert above — rolls back (no
      //     redemption row, no stock change).
      for (const line of drainLines) {
        const moved = await deliverProduct(tx.eventProduct, {
          eventId,
          productId: line.productId,
          qty: line.qty,
        });
        if (!moved) throw new StockConflictError();
      }

      return created;
    });

    return apiSuccess({
      data: {
        eventId,
        orderId,
        kind: 'DELIVERY' as const,
        deliveredAt: redemption.createdAt,
      },
    });
  } catch (error) {
    if (error instanceof EventAuthError) {
      if (error.status === 401) {
        return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
      }
      if (error.status === 403) {
        return apiError('Forbidden', 403, 'Forbidden for this event or role', 'FORBIDDEN');
      }
      return notFound();
    }
    if (error instanceof StockConflictError) {
      // The transaction already rolled back: nothing was delivered.
      return apiError(
        'Inconsistencia de stock',
        409,
        'La entrega no se registró: el stock pendiente no coincide con lo vendido',
        'STOCK_INCONSISTENT'
      );
    }
    if (isUniqueConstraintViolation(error)) {
      // The constraint failed AFTER the rollback: exactly one DELIVERY row
      // exists (the first station's), and this is the only path to
      // "already delivered" in this file (D3).
      return apiError(
        'Pedido ya entregado',
        409,
        'Este pedido ya tiene una entrega registrada',
        'ALREADY_DELIVERED'
      );
    }
    return apiDbError(error, 'Delivery confirmation failed');
  }
}
