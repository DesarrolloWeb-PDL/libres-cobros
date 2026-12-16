'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { toast } from '@/components/ui/toast';
import type { EventApiErrorBody } from './types';
import type { GatewayGateStatus } from '@/types/eventos';

type GatewayName = GatewayGateStatus['gateway'];

interface EventGatewayCredentialsPanelProps {
  organizerId: string;
  /** Flags as returned by `GET /api/eventos/gateway-credentials`. */
  gates: GatewayGateStatus[];
}

const GATEWAY_META: { gateway: GatewayName; title: string; hint: string }[] = [
  {
    gateway: 'MERCADOPAGO',
    title: 'Mercado Pago',
    hint: 'Access token de tu cuenta de Mercado Pago.',
  },
  {
    gateway: 'STRIPE',
    title: 'Stripe',
    hint: 'Secret key de tu cuenta de Stripe.',
  },
];

/** Raw strings kept while editing; never seeded from stored credentials. */
interface SecretDraft {
  secret: string;
  webhookSecret: string;
}

const EMPTY_DRAFT: SecretDraft = { secret: '', webhookSecret: '' };

/**
 * The "Cobro del organizador" editor, saved through
 * `PUT /api/eventos/gateway-credentials?organizerId=…`.
 *
 * Scope copy states it out loud: these are the ORGANIZER's collection
 * credentials and they apply to ALL of its events — not to this event alone.
 *
 * SECURITY: inputs are `type="password"` and start EMPTY on every render —
 * the API only ever returns booleans, so there is nothing to prefill and no
 * stored secret can reach this component. After a save the draft is cleared
 * so the typed plaintext does not linger in state. Errors surface verbatim
 * in the Alert via `details || error` (house pattern), never the payload.
 */
export function EventGatewayCredentialsPanel({
  organizerId,
  gates,
}: EventGatewayCredentialsPanelProps) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<GatewayName | null>(null);
  const [drafts, setDrafts] = useState<Record<GatewayName, SecretDraft>>({
    MERCADOPAGO: EMPTY_DRAFT,
    STRIPE: EMPTY_DRAFT,
  });

  function updateDraft(gateway: GatewayName, patch: Partial<SecretDraft>) {
    setDrafts((previous) => ({ ...previous, [gateway]: { ...previous[gateway], ...patch } }));
  }

  async function handleSave(gateway: GatewayName) {
    const draft = drafts[gateway];
    setError(null);

    if (draft.secret.trim() === '') {
      setError('Ingresá la clave secreta.');
      return;
    }

    // Only non-empty fields travel: `secret` is required, the webhook secret
    // is sent only when filled (the API stores it as null otherwise).
    const payload: Record<string, string> = { gateway, secret: draft.secret.trim() };
    if (draft.webhookSecret.trim() !== '') payload.webhookSecret = draft.webhookSecret.trim();

    setSaving(gateway);
    try {
      const response = await fetch(
        `/api/eventos/gateway-credentials?organizerId=${organizerId}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );

      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as EventApiErrorBody | null;
        throw new Error(data?.details || data?.error || 'No se pudieron guardar las credenciales');
      }

      const title = GATEWAY_META.find((meta) => meta.gateway === gateway)?.title ?? 'El gateway';
      toast.add({
        title: 'Credenciales guardadas',
        description: `${title} ya puede cobrar en el checkout de tus eventos.`,
        type: 'success',
      });
      // Never keep typed plaintext in state once it has been stored.
      setDrafts((previous) => ({ ...previous, [gateway]: EMPTY_DRAFT }));
      router.refresh();
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : 'No se pudieron guardar las credenciales'
      );
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="space-y-4">
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <p className="text-sm text-muted-foreground">
        Estas son las credenciales de cobro del organizador y se aplican a todos sus eventos: el
        checkout público cobra con estas claves.
      </p>

      {GATEWAY_META.map((meta) => {
        const gate = gates.find((candidate) => candidate.gateway === meta.gateway);
        const configured = Boolean(gate?.configured);
        const draft = drafts[meta.gateway];

        return (
          <section
            key={meta.gateway}
            aria-label={meta.title}
            className="space-y-3 rounded-lg border p-4"
          >
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold">{meta.title}</h3>
              {configured ? (
                <Badge>Configurado</Badge>
              ) : (
                <Badge variant="destructive">
                  Sin configurar — el checkout no puede cobrar hasta cargarlas
                </Badge>
              )}
              {gate?.hasWebhookSecret && (
                <span className="text-xs text-muted-foreground">Webhook configurado</span>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={`${meta.gateway}-secret`}>Clave secreta</Label>
                <Input
                  id={`${meta.gateway}-secret`}
                  type="password"
                  autoComplete="new-password"
                  value={draft.secret}
                  onChange={(e) => updateDraft(meta.gateway, { secret: e.target.value })}
                  placeholder="Pegá la clave nueva"
                  className="font-mono"
                />
                <p className="text-xs text-muted-foreground">{meta.hint}</p>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${meta.gateway}-webhook`}>Clave de webhook (opcional)</Label>
                <Input
                  id={`${meta.gateway}-webhook`}
                  type="password"
                  autoComplete="new-password"
                  value={draft.webhookSecret}
                  onChange={(e) => updateDraft(meta.gateway, { webhookSecret: e.target.value })}
                  placeholder="Pegá la clave del webhook"
                  className="font-mono"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-muted-foreground">
                Las claves guardadas nunca se vuelven a mostrar: para cambiarlas, pegá la nueva.
              </p>
              <Button
                type="button"
                disabled={saving !== null}
                onClick={() => handleSave(meta.gateway)}
              >
                {saving === meta.gateway ? 'Guardando…' : 'Guardar credenciales'}
              </Button>
            </div>
          </section>
        );
      })}
    </div>
  );
}
