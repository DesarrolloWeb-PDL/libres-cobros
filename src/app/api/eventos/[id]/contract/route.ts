import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireOwnedEvent } from '@/lib/eventos/guard';
import { ContractUpsertSchema, validationDetail } from '@/types/eventos';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

function notFound(error: EventAuthError) {
  return error.status === 401
    ? apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED')
    : apiError('Not found', 404, 'Not found', 'NOT_FOUND');
}

const CONTRACT_SELECT = {
  id: true,
  eventId: true,
  feeMode: true,
  fixedAmount: true,
  percentage: true,
  notes: true,
  signedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export async function GET(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const contract = await prisma.eventContract.findUnique({
      where: { eventId: event.id as string },
      select: CONTRACT_SELECT,
    });

    return apiSuccess({ data: contract });
  } catch (error) {
    if (error instanceof EventAuthError) return notFound(error);
    return apiDbError(error, 'Contract read failed');
  }
}

/**
 * Create-or-update the ONE contract of this event (`eventId @unique`).
 *
 * `feeMode` is required by the schema and stored verbatim — there is no
 * default and no global fee policy (proposal decision 4). The fee itself is
 * computed later, at settlement; storing a contract while the event is still
 * on sale computes nothing.
 */
export async function PUT(request: NextRequest, { params }: Params) {
  try {
    const { id } = await params;
    const { event } = await requireOwnedEvent(request, id, { id: true });

    const body = await request.json().catch(() => null);
    const parsed = ContractUpsertSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const { feeMode, fixedAmount, percentage, notes, signedAt } = parsed.data;
    const values = {
      feeMode,
      fixedAmount: fixedAmount ?? null,
      percentage: percentage ?? null,
      notes: notes ?? null,
      signedAt: signedAt ?? null,
    };

    const contract = await prisma.eventContract.upsert({
      where: { eventId: event.id as string },
      update: values,
      create: { eventId: event.id as string, ...values },
      select: CONTRACT_SELECT,
    });

    return apiSuccess({ data: contract });
  } catch (error) {
    if (error instanceof EventAuthError) return notFound(error);
    return apiDbError(error, 'Contract save failed');
  }
}
