import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireOwnedEvent } from '@/lib/eventos/guard';
import { initialProductStockData } from '@/lib/eventos/stock';
import { validationDetail } from '@/types/eventos';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/**
 * Cantina catalog ABM (task 6.1 / spec "Product and combo catalog" / design D7).
 *
 * `eventId` comes from the ROUTE, never from the body: a payload cannot
 * attach a product to a second event. Prices travel as non-negative JS
 * numbers and are stored by Prisma as `Decimal` — this file performs no
 * money arithmetic, so no float can drift between the wire and the column.
 *
 * The guarded pools (`stock`, `pendingDelivery`) are initialised through
 * `initialProductStockData` from `stock.ts` at INSERT time — the one moment
 * a guarded column may be written without a guard — and NEVER appear in an
 * update here: pool movement is exclusively the helpers' job (design D4).
 */
const ComponentSchema = z.object({
  componentId: z.string().min(1, 'Componente requerido'),
  qty: z.number().int('Cantidad inválida').min(1, 'Cantidad inválida'),
});

const ProductCreateSchema = z
  .object({
    name: z.string().min(1, 'Nombre requerido'),
    price: z.number().min(0, 'Precio inválido'),
    stock: z.number().int('Stock inválido').min(0, 'Stock inválido').optional(),
    components: z
      .array(ComponentSchema)
      .min(1, 'Sin componentes para el combo')
      .optional(),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.components?.forEach((component, index) => {
      if (seen.has(component.componentId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['components', index, 'componentId'],
          message: 'Componente duplicado',
        });
      }
      seen.add(component.componentId);
    });
  });

/** Partial update; `stock` is deliberately absent — pools move only via stock.ts. */
const ProductUpdateSchema = z.object({
  name: z.string().min(1, 'Nombre requerido').optional(),
  price: z.number().min(0, 'Precio inválido').optional(),
});

/**
 * Maps the guard's error contract (design D8/D9) onto the HTTP response:
 * 401 -> `UNAUTHORIZED`, 403 -> `FORBIDDEN`, anything else (gate off or an
 * unknown/foreign event) -> a PLAIN 404 that never echoes `error.message`.
 */
function authError(error: EventAuthError) {
  if (error.status === 401) {
    return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
  }
  if (error.status === 403) {
    return apiError('Forbidden', 403, 'Forbidden for this event or role', 'FORBIDDEN');
  }
  return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
}

/**
 * `EventProductComponent` binds both ends of a combo to one event through its
 * composite FK, so a component row referencing a foreign product cannot be
 * inserted. The explicit same-event count below answers with a clear code
 * BEFORE any write; this mapping covers the race where the component row
 * lands (or the product disappears) between the count and the insert.
 */
function isForeignKeyViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: string; message?: string };
  return (
    candidate.code === 'P2003' ||
    candidate.code === 'P2014' ||
    /foreign key/i.test(candidate.message ?? '')
  );
}

const invalidComponent = () =>
  apiError(
    'Componente inválido',
    409,
    'Los componentes deben ser productos de este mismo evento',
    'INVALID_COMPONENT'
  );

export async function GET(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const products = await prisma.eventProduct.findMany({
      where: { eventId: event.id as string },
      orderBy: { createdAt: 'asc' },
      include: { comboOf: { select: { componentId: true, qty: true } } },
    });

    return apiSuccess({
      data: products.map(({ comboOf, ...product }) => ({
        ...product,
        components: comboOf.map((component) => ({
          componentId: component.componentId,
          qty: component.qty,
        })),
      })),
    });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    return apiDbError(error, 'Product list failed');
  }
}

/**
 * Create a product or combo (task 6.1 / spec "Product and combo catalog").
 *
 * Combo components are validated against THIS event first (non-authoritative
 * UX — the composite FK is the backstop): a component stored against another
 * event, or an id that does not exist here, answers the same 409 so the API
 * never discloses that a product exists in a different event. Product and
 * component rows are written in ONE transaction — a combo is never half
 * registered.
 */
export async function POST(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });
    const eventId = event.id as string;

    const body = await request.json().catch(() => null);
    const parsed = ProductCreateSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }
    const { name, price, stock, components } = parsed.data;

    if (components) {
      const found = await prisma.eventProduct.findMany({
        where: { id: { in: components.map((component) => component.componentId) }, eventId },
        select: { id: true },
      });
      if (found.length !== components.length) return invalidComponent();
    }

    const product = await prisma.$transaction(async (tx) => {
      const created = await tx.eventProduct.create({
        data: {
          eventId,
          name,
          price,
          ...initialProductStockData(stock ?? 0),
        },
      });
      if (components) {
        await tx.eventProductComponent.createMany({
          data: components.map((component) => ({
            eventId,
            comboId: created.id,
            componentId: component.componentId,
            qty: component.qty,
          })),
        });
      }
      return created;
    });

    return apiSuccess({ data: product });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    if (isForeignKeyViolation(error)) return invalidComponent();
    return apiDbError(error, 'Product creation failed');
  }
}

/**
 * Partial update (task 6.1): name and price ONLY.
 *
 * The body cannot carry pool values — `ProductUpdateSchema` has no pool
 * field, and the write below spreads only the scalars the caller sent, so a
 * price edit can never touch `stock`/`pendingDelivery` (design D4: those
 * columns move exclusively through `stock.ts`).
 */
export async function PATCH(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });
    const eventId = event.id as string;

    const productId = request.nextUrl.searchParams.get('productId');
    if (!productId) {
      return apiError('Datos inválidos', 400, 'Se requiere productId', 'VALIDATION_ERROR');
    }

    const body = await request.json().catch(() => null);
    const parsed = ProductUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }
    const { name, price } = parsed.data;
    if (name === undefined && price === undefined) {
      return apiError('Datos inválidos', 400, 'Nada para actualizar', 'VALIDATION_ERROR');
    }

    // Read first: a product of another event is reported as absent (plain
    // 404) before any write is attempted.
    const current = await prisma.eventProduct.findFirst({
      where: { id: productId, eventId },
      select: { id: true },
    });
    if (!current) {
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }

    const updated = await prisma.eventProduct.updateMany({
      where: { id: productId, eventId },
      data: {
        ...(name === undefined ? {} : { name }),
        ...(price === undefined ? {} : { price }),
      },
    });
    if (updated.count !== 1) {
      // Deleted between the read and the write — same plain 404.
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }

    const product = await prisma.eventProduct.findFirst({
      where: { id: productId, eventId },
      include: { comboOf: { select: { componentId: true, qty: true } } },
    });
    if (!product) {
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }
    const { comboOf, ...rest } = product;

    return apiSuccess({
      data: {
        ...rest,
        components: comboOf.map((component) => ({
          componentId: component.componentId,
          qty: component.qty,
        })),
      },
    });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    return apiDbError(error, 'Product update failed');
  }
}

/**
 * Delete a product — only while nothing live still references it
 * (task 6.1). Two 409 checks run BEFORE any delete, in this order:
 *
 *   1. `EventProductComponent` rows (the product is a combo's component OR
 *      a combo itself): deleting either side would leave the other dangling,
 *      and the required relations are RESTRICT — the foreign-key mapping
 *      below is the backstop for a row landing between the count and the
 *      delete.
 *   2. Live order items: `EventOrderItem.productId` is SET NULL, so deleting
 *      under a PENDING order (which may still complete) or a PAID one (whose
 *      stock already moved) would silently drop the product reference the
 *      cantina reconciliation reads. A CANCELLED POS order records no sale
 *      and does not block.
 */
export async function DELETE(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });
    const eventId = event.id as string;

    const productId = request.nextUrl.searchParams.get('productId');
    if (!productId) {
      return apiError('Datos inválidos', 400, 'Se requiere productId', 'VALIDATION_ERROR');
    }

    const usedInCombo = await prisma.eventProductComponent.count({
      where: { eventId, OR: [{ comboId: productId }, { componentId: productId }] },
    });
    if (usedInCombo > 0) {
      return apiError(
        'No se puede eliminar',
        409,
        'Este producto forma parte de un combo; no se puede eliminar.',
        'PRODUCT_HAS_COMPONENTS'
      );
    }

    const liveOrders = await prisma.eventOrderItem.count({
      where: {
        productId,
        eventId,
        order: { status: { in: ['PENDING', 'PAID'] } },
      },
    });
    if (liveOrders > 0) {
      return apiError(
        'No se puede eliminar',
        409,
        'Este producto está referenciado por órdenes en curso; no se puede eliminar.',
        'PRODUCT_HAS_ORDERS'
      );
    }

    const deleted = await prisma.eventProduct.deleteMany({
      where: { id: productId, eventId },
    });
    if (deleted.count !== 1) {
      return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
    }

    return apiSuccess({ data: { deleted: true } });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    if (isForeignKeyViolation(error)) {
      // Only the component relations are RESTRICT; they are the sole source
      // of a foreign-key failure here.
      return apiError(
        'No se puede eliminar',
        409,
        'Este producto forma parte de un combo; no se puede eliminar.',
        'PRODUCT_HAS_COMPONENTS'
      );
    }
    return apiDbError(error, 'Product deletion failed');
  }
}
