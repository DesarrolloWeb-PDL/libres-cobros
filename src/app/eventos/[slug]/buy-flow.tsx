'use client';

import { useState, type FormEvent } from 'react';
import { CircleAlert, Loader2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { BuyTicketType } from '@/lib/eventos/public-page';
import {
  createCheckoutSubmitter,
  createIdempotencyKeyStore,
  formatPriceForDisplay,
  submitCheckout,
} from './checkout-request';

/**
 * Public buy flow (task 4.10 / spec TIC-3 / design diagram 1).
 *
 * Quantity selection bounded client-side by the loader's `maxQuantity`
 * (`min(perOrderLimit, remaining)`) plus a buyer form with EXACTLY the
 * fields the checkout API demands — name and email, no other PII (buyer
 * data minimization). Submit POSTs to `/api/eventos/public/checkout` and
 * redirects the browser to the returned gateway URL; every failure surfaces
 * the API's Spanish error inline WITHOUT clearing the form input.
 *
 * The server remains the authority: a stale bound answers 409/406 and that
 * answer is rendered in Spanish instead of crashing. While a checkout is in
 * flight the controls are disabled and a submitter guard drops rapid
 * double-clicks, so one click burst fires at most one checkout.
 *
 * Online-only (spec *Online-only ticketing*): no offline queue, no local
 * hold, no deferred submission — a network failure fails the purchase with
 * Spanish copy.
 */

interface BuyFlowProps {
  eventSlug: string;
  ticketTypes: BuyTicketType[];
}

export function BuyFlow({ eventSlug, ticketTypes }: BuyFlowProps) {
  const [quantities, setQuantities] = useState<Record<string, number>>(() =>
    Object.fromEntries(ticketTypes.map((type) => [type.id, 0]))
  );
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [submitter] = useState(createCheckoutSubmitter);
  const [idempotencyKeys] = useState(createIdempotencyKeyStore);

  const totalQuantity = ticketTypes.reduce((sum, type) => sum + (quantities[type.id] ?? 0), 0);
  const ready = totalQuantity > 0 && name.trim() !== '' && email.trim() !== '';

  function changeQuantity(type: BuyTicketType, raw: string): void {
    const parsed = Number.parseInt(raw, 10);
    const ceiling = type.maxQuantity ?? Number.MAX_SAFE_INTEGER;
    const value = Number.isNaN(parsed) ? 0 : Math.min(Math.max(parsed, 0), ceiling);
    setQuantities((previous) => ({ ...previous, [type.id]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    // UI-level guard; the submitter below is the authority (state is async).
    if (busy) return;
    setBusy(true);
    setError(null);

    let redirected = false;
    try {
      // One idempotency key per payload: a retry of the SAME purchase revives
      // the same order; editing quantities or data rotates the key.
      const signature = JSON.stringify({
        items: ticketTypes.map((type) => [type.id, quantities[type.id] ?? 0]),
        name: name.trim(),
        email: email.trim(),
      });
      const outcome = await submitter.run(() =>
        submitCheckout({
          eventSlug,
          ticketTypes,
          quantities,
          buyer: { name, email },
          idempotencyKey: idempotencyKeys.keyFor(signature),
        })
      );

      if (outcome.kind === 'redirect') {
        redirected = true;
        window.location.assign(outcome.url);
      } else if (outcome.kind === 'error') {
        setError(outcome.message);
      }
      // `skipped`: another attempt owns the flight — keep the busy state.
    } finally {
      if (!redirected && !submitter.inFlight) setBusy(false);
    }
  }

  return (
    <section className="rounded-xl border bg-card p-6">
      <h2 className="mb-4 font-heading text-lg font-bold">Tipos de entrada</h2>
      <ul className="divide-y">
        {ticketTypes.map((type) => (
          <li
            key={type.id}
            className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
          >
            <div className="min-w-0">
              <p className="font-medium">{type.name}</p>
              <p className="text-xs text-muted-foreground">{type.availabilityLabel}</p>
            </div>
            <div className="flex items-center gap-4">
              <p className="font-heading text-lg font-bold">
                {formatPriceForDisplay(type.priceLabel)}
              </p>
              <div className="flex items-center gap-2">
                <Label
                  htmlFor={`qty-${type.id}`}
                  className="text-xs text-muted-foreground"
                >
                  Cantidad
                </Label>
                <Input
                  id={`qty-${type.id}`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={type.maxQuantity ?? undefined}
                  step={1}
                  value={quantities[type.id] ?? 0}
                  disabled={type.soldOut || busy}
                  onChange={(event) => changeQuantity(type, event.target.value)}
                  className="w-20 text-right"
                  aria-label={`Cantidad de ${type.name}`}
                />
              </div>
            </div>
          </li>
        ))}
      </ul>

      <form onSubmit={handleSubmit} className="mt-6 space-y-4 border-t pt-6">
        {error && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="buyer-name">Nombre</Label>
            <Input
              id="buyer-name"
              name="name"
              autoComplete="name"
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={busy}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="buyer-email">Email</Label>
            <Input
              id="buyer-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              disabled={busy}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            {totalQuantity > 0
              ? `Vas a comprar ${totalQuantity} ${totalQuantity === 1 ? 'entrada' : 'entradas'}.`
              : 'Selecciona la cantidad de entradas.'}
          </p>
          <Button type="submit" disabled={busy || !ready}>
            {busy && <Loader2 className="animate-spin" />}
            {busy ? 'Procesando…' : 'Comprar entradas'}
          </Button>
        </div>

        <p className="text-xs text-muted-foreground">
          Serás redirigido a la pasarela de pago para completar la compra.
        </p>
      </form>
    </section>
  );
}
