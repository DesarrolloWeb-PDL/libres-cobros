import { NextRequest } from 'next/server';
import { apiDbError, apiError, apiSuccess } from '@/lib/api-response';
import { prisma } from '@/lib/db';
import { EventAuthError, requireEventOrganizer } from '@/lib/eventos/guard';
import { upsertOrganizerGatewaySecrets } from '@/lib/eventos/gateway-credentials';
import { GatewayCredentialsSchema, validationDetail } from '@/types/eventos';
import type { GatewayGateStatus } from '@/types/eventos';

export const dynamic = 'force-dynamic';

/**
 * Organizer gateway credentials (spec TIC-3 / Phase 4 public checkout): the
 * collection setup the public checkout spends. Flat route addressed by
 * `?organizerId=` like the whole management family; `requireEventOrganizer`
 * enforces club scoping (design D8), so a foreign selection answers 403.
 *
 * SECURITY CONTRACT (live payment credentials):
 * - Responses carry ONLY the `configured` / `hasWebhookSecret` booleans.
 *   Stored values never leave this file, so there is no GET masking step —
 *   nothing is displayed to mask.
 * - Writes go exclusively through `upsertOrganizerGatewaySecrets`
 *   (AES-256-GCM at rest). The plaintext exists in this request body and
 *   that one lib call — never in errors, logs, or responses.
 * - `SiteConfig` gateway keys belong to the fee domain and are never read
 *   here (spec TIC-3 / design D2).
 */

const GATEWAYS = ['MERCADOPAGO', 'STRIPE'] as const;

type GatewayName = (typeof GATEWAYS)[number];
type GatewayRow = { gateway: string; secret: string; webhookSecret: string | null };

/** Maps the guard's error contract onto the HTTP response (house pattern). */
function authError(error: EventAuthError) {
  if (error.status === 401) {
    return apiError('Not authenticated', 401, 'Not authenticated', 'UNAUTHORIZED');
  }
  if (error.status === 403) {
    return apiError('Forbidden', 403, 'Forbidden for this event or role', 'FORBIDDEN');
  }
  return apiError('Not found', 404, 'Not found', 'NOT_FOUND');
}

/** Reads the row values and discards them: only booleans cross the wire. */
function toGate(gateway: GatewayName, row?: GatewayRow): GatewayGateStatus {
  return {
    gateway,
    configured: Boolean(row?.secret.trim()),
    hasWebhookSecret: Boolean(row?.webhookSecret?.trim()),
  };
}

/** Both gateways always appear, configured or not (UI needs the full set). */
async function readGates(organizerId: string): Promise<GatewayGateStatus[]> {
  const rows = await prisma.eventGatewayCredential.findMany({
    where: { organizerId },
    select: { gateway: true, secret: true, webhookSecret: true },
  });
  const byGateway = new Map(rows.map((row) => [row.gateway, row]));
  return GATEWAYS.map((gateway) => toGate(gateway, byGateway.get(gateway)));
}

export async function GET(request: NextRequest) {
  try {
    const { organizerId } = await requireEventOrganizer(request);
    return apiSuccess({ data: await readGates(organizerId) });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    return apiDbError(error, 'Gateway credentials read failed');
  }
}

/**
 * Save (rotate) ONE gateway's credentials for the guarded organizer.
 * `webhookSecret` is optional: an organizer may enable checkout before a
 * webhook endpoint exists (or never, selling through one gateway only).
 */
export async function PUT(request: NextRequest) {
  try {
    const { organizerId } = await requireEventOrganizer(request);

    const body = await request.json().catch(() => null);
    const parsed = GatewayCredentialsSchema.safeParse(body);
    if (!parsed.success) {
      return apiError('Datos inválidos', 400, validationDetail(parsed.error), 'VALIDATION_ERROR');
    }

    const { gateway, secret, webhookSecret } = parsed.data;
    await upsertOrganizerGatewaySecrets(organizerId, gateway, {
      secret,
      webhookSecret: webhookSecret ?? null,
    });

    // Re-read the flags so the answer has exactly the GET shape; the values
    // just written are never echoed back.
    return apiSuccess({ data: await readGates(organizerId) });
  } catch (error) {
    if (error instanceof EventAuthError) return authError(error);
    return apiDbError(error, 'Gateway credentials save failed');
  }
}
