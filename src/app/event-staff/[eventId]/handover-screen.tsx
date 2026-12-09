'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, PackageCheck, Search } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/**
 * DELIVERY handover panel (task 6.4 / spec "DELIVERY redemption shows exactly
 * what to hand over" / design diagram 4).
 *
 * Flow: paste the signed order token -> PREVIEW (`GET`) lists each item and
 * its EXACT quantity (combos already expanded to components) -> confirm
 * (`POST`) records the redemption and moves the guarded stock in ONE
 * transaction. Every failure is surfaced in Spanish; a 401 from the API means
 * the staff session or assignment died, so the operator returns to login.
 *
 * Online-only by design (spec "Cantina requires connectivity" / D5): a
 * failed request fails the operation — there is no queue, no local hold and
 * no deferred submission anywhere in this screen.
 */

interface DeliveryItem {
  productId: string;
  name: string;
  qty: number;
}

interface PreviewData {
  orderId: string;
  status: string;
  total: string;
  items: DeliveryItem[];
}

interface HandoverScreenProps {
  eventId: string;
}

type Feedback = { kind: 'error' | 'success'; message: string };

/** Spanish copy per outcome: the API's codes map to operator-facing text. */
function messageFor(status: number, code: string | undefined, fallback: string): string {
  if (status === 404) return 'Pedido no encontrado o código inválido.';
  if (status === 409) {
    if (code === 'ALREADY_DELIVERED') return 'Este pedido ya fue entregado.';
    if (code === 'STOCK_INCONSISTENT') {
      return 'Inconsistencia de stock: la entrega no se registró.';
    }
    if (code === 'ORDER_NOT_PAID') return 'La orden no está pagada.';
  }
  if (status === 403) return 'Tu usuario no puede realizar entregas en este evento.';
  return fallback;
}

export function HandoverScreen({ eventId }: HandoverScreenProps) {
  const router = useRouter();
  const [token, setToken] = useState('');
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [busy, setBusy] = useState(false);

  function goToLogin() {
    router.push(`/event-staff/${eventId}/login`);
  }

  async function loadPreview(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFeedback(null);

    try {
      const query = new URLSearchParams({ eventId, token: token.trim() });
      const response = await fetch(`/api/event-staff/deliveries?${query.toString()}`);

      if (response.status === 401) {
        goToLogin();
        return;
      }

      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setPreview(null);
        setFeedback({
          kind: 'error',
          message: messageFor(response.status, body?.code, 'No se pudo cargar el pedido.'),
        });
        return;
      }

      setPreview(body.data as PreviewData);
    } catch {
      setPreview(null);
      setFeedback({ kind: 'error', message: 'No se pudo conectar con el servidor.' });
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelivery() {
    setBusy(true);
    setFeedback(null);

    try {
      const response = await fetch('/api/event-staff/deliveries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId, token: token.trim() }),
      });

      if (response.status === 401) {
        goToLogin();
        return;
      }

      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setFeedback({
          kind: 'error',
          message: messageFor(
            response.status,
            body?.code,
            'No se pudo registrar la entrega.'
          ),
        });
        return;
      }

      setFeedback({ kind: 'success', message: 'Entrega registrada correctamente.' });
      setPreview(null);
      setToken('');
    } catch {
      setFeedback({ kind: 'error', message: 'No se pudo conectar con el servidor.' });
    } finally {
      setBusy(false);
    }
  }

  const notPaid = preview !== null && preview.status !== 'PAID';

  return (
    <div className="flex min-h-screen flex-col items-center bg-muted/30 p-4">
      <Card className="w-full max-w-lg">
        <CardHeader className="text-center">
          <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-accent/10">
            <PackageCheck className="size-6 text-accent" />
          </div>
          <CardTitle className="text-xl">Entrega de cantina</CardTitle>
          <CardDescription>
            Ingresa el código del pedido para ver qué entregar y confirmar la entrega.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={loadPreview} className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="order-token">Código del pedido</Label>
              <Input
                id="order-token"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="Pega el código del pedido"
                required
              />
            </div>
            <Button type="submit" variant="outline" className="w-full" disabled={busy}>
              {busy ? (
                <Loader2 className="mr-2 size-4 animate-spin" />
              ) : (
                <Search className="mr-2 size-4" />
              )}
              Ver pedido
            </Button>
          </form>

          {feedback && (
            <Alert variant={feedback.kind === 'error' ? 'destructive' : 'info'}>
              <AlertDescription>{feedback.message}</AlertDescription>
            </Alert>
          )}

          {preview && (
            <section className="rounded-xl border bg-card p-4">
              <div className="mb-2 flex items-baseline justify-between gap-2">
                <h2 className="font-heading text-sm font-bold">Entregar ahora</h2>
                <span className="text-xs text-muted-foreground">Total {preview.total}</span>
              </div>
              <ul className="divide-y">
                {preview.items.map((item) => (
                  <li
                    key={item.productId}
                    className="flex items-baseline justify-between gap-3 py-2 first:pt-0 last:pb-0"
                  >
                    <span className="min-w-0">{item.name}</span>
                    <span className="font-heading font-bold">× {item.qty}</span>
                  </li>
                ))}
              </ul>

              {notPaid && (
                <p className="mt-3 text-sm text-destructive">
                  La orden no está pagada: no se puede confirmar la entrega.
                </p>
              )}

              <Button
                type="button"
                className="mt-4 w-full"
                onClick={confirmDelivery}
                disabled={busy || notPaid}
              >
                {busy ? (
                  <Loader2 className="mr-2 size-4 animate-spin" />
                ) : (
                  <PackageCheck className="mr-2 size-4" />
                )}
                Confirmar entrega
              </Button>
            </section>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
