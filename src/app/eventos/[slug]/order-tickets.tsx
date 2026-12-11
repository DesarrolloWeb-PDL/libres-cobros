'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Clock, Loader2, Printer } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

/**
 * On-screen ticket panel (Path A — QR on screen + browser print).
 *
 * Rendered by the public event page when a gateway return URL carries
 * `?checkout=...&order=<id>`. The order status endpoint answers PENDING until
 * the async webhook confirms payment, so this panel polls (bounded attempts)
 * and only ever displays tickets the endpoint serves for a PAID order.
 *
 * Printing reuses the browser's own print dialog (`window.print()`): the
 * `@media print` rules below hide everything except `#entradas-print`, so the
 * buyer can print the QR tickets on any printer (including an 80 mm thermal
 * one with a normal driver) without any ESC/POS integration.
 */

interface TicketQr {
  qrToken: string;
  ticketTypeName: string;
  qrDataUrl: string;
}

interface OrderStatusData {
  status: 'PENDING' | 'PAID' | 'CANCELLED';
  eventName: string;
  eventSlug: string;
  tickets: TicketQr[];
}

type PanelState =
  | { phase: 'loading' }
  | { phase: 'unknown' }
  | { phase: 'pending' }
  | { phase: 'timeout' }
  | { phase: 'error' }
  | { phase: 'cancelled' }
  | { phase: 'paid'; eventName: string; tickets: TicketQr[] };

/** Poll cadence while the webhook is still in flight. */
const POLL_MS = 2000;
/** Bounded polling: after this many PENDING answers, offer a manual retry. */
const MAX_POLLS = 15;

/** Print-only visibility rules; injected once next to the paid panel. */
const PRINT_CSS = `
  @media print {
    body * { visibility: hidden; }
    #entradas-print, #entradas-print * { visibility: visible; }
    #entradas-print { position: absolute; left: 0; top: 0; width: 100%; padding-top: 0; }
    .no-print { display: none !important; }
  }
`;

export function OrderTickets({
  orderId,
  autoPoll,
  pollMs = POLL_MS,
  maxPolls = MAX_POLLS,
}: {
  orderId: string;
  /** Poll automatically (true when the gateway returned success/pending). */
  autoPoll: boolean;
  /** Poll cadence override (tests use a short interval). */
  pollMs?: number;
  /** PENDING attempts before offering a manual retry. */
  maxPolls?: number;
}) {
  const [state, setState] = useState<PanelState>({ phase: 'loading' });
  const [trigger, setTrigger] = useState(0);
  const attemptsRef = useRef(0);

  const retry = useCallback(() => {
    attemptsRef.current = 0;
    setState({ phase: 'loading' });
    setTrigger((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    async function load(): Promise<void> {
      try {
        const response = await fetch(`/api/eventos/public/orders/${orderId}`);
        if (cancelled) return;

        if (!response.ok) {
          setState({ phase: 'unknown' });
          return;
        }

        const body = (await response.json()) as { data?: OrderStatusData };
        const data = body.data;
        if (!data || cancelled) {
          setState({ phase: 'unknown' });
          return;
        }

        if (data.status === 'PAID') {
          setState({ phase: 'paid', eventName: data.eventName, tickets: data.tickets });
          return;
        }
        if (data.status === 'CANCELLED') {
          setState({ phase: 'cancelled' });
          return;
        }

        // Still PENDING: bound the polling, then offer a manual retry.
        attemptsRef.current += 1;
        if (attemptsRef.current >= maxPolls) {
          setState({ phase: 'timeout' });
          return;
        }
        setState({ phase: 'pending' });
        if (autoPoll) {
          timer = window.setTimeout(() => setTrigger((n) => n + 1), pollMs);
        }
      } catch {
        if (!cancelled) setState({ phase: 'error' });
      }
    }

    void load();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [orderId, trigger, autoPoll, pollMs, maxPolls]);

  if (state.phase === 'loading') {
    return (
      <div className="mb-6 flex items-center justify-center gap-2 rounded-md border p-6 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        Consultando tu orden…
      </div>
    );
  }

  if (state.phase === 'unknown') {
    return (
      <Alert variant="destructive" className="mb-6">
        <AlertDescription>
          No encontramos tu orden. Revisá el enlace que te devolvió la pasarela o consultá tu email.
        </AlertDescription>
      </Alert>
    );
  }

  if (state.phase === 'cancelled') {
    return (
      <Alert variant="default" className="mb-6">
        <AlertDescription>
          El pago no se completó. Si querés, volvé a intentar la compra desde el formulario.
        </AlertDescription>
      </Alert>
    );
  }

  if (state.phase === 'error') {
    return (
      <Alert variant="destructive" className="mb-6">
        <AlertDescription className="flex flex-wrap items-center gap-3">
          No pudimos cargar tu orden.
          <Button type="button" size="sm" variant="outline" onClick={retry}>
            Reintentar
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (state.phase === 'timeout') {
    return (
      <Alert variant="warning" className="mb-6">
        <AlertDescription className="flex flex-wrap items-center gap-3">
          Todavía no pudimos confirmar tu pago. Puede tardar unos minutos: si ya pagaste, volvé a
          intentar en un momento.
          <Button type="button" size="sm" variant="outline" onClick={retry}>
            Reintentar
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (state.phase === 'pending') {
    return (
      <Alert variant="warning" className="mb-6">
        <AlertDescription className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-2">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Procesando el pago… esperamos la confirmación de la pasarela.
          </span>
          {!autoPoll && (
            <Button type="button" size="sm" variant="outline" onClick={retry}>
              Reintentar
            </Button>
          )}
        </AlertDescription>
      </Alert>
    );
  }

  const { eventName, tickets } = state;

  return (
    <section id="entradas-print" className="mb-8 rounded-lg border p-6">
      <style>{PRINT_CSS}</style>
      <div className="mb-4 text-center">
        <p className="mb-2 inline-flex items-center gap-2 rounded-full bg-green-500/10 px-3 py-1 text-xs font-semibold text-green-600">
          <Clock className="size-3" aria-hidden />
          Pago confirmado
        </p>
        <h2 className="text-2xl font-heading font-extrabold">Tus entradas</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {eventName} — mostrá este QR en el acceso. También te lo enviamos por email.
        </p>
      </div>

      <ul className="grid gap-4 sm:grid-cols-2">
        {tickets.map((ticket) => (
          <li
            key={ticket.qrToken}
            className="flex flex-col items-center gap-2 rounded-md border p-4 text-center"
          >
            <span className="text-sm font-semibold">{ticket.ticketTypeName}</span>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={ticket.qrDataUrl}
              alt="QR de entrada"
              width={240}
              height={240}
              className="rounded bg-white p-1"
            />
            <code className="w-full break-all font-mono text-[10px] text-muted-foreground">
              {ticket.qrToken}
            </code>
          </li>
        ))}
      </ul>

      <div className="no-print mt-5 flex justify-center">
        <Button type="button" onClick={() => window.print()}>
          <Printer className="mr-2 size-4" aria-hidden />
          Imprimir entradas
        </Button>
      </div>
    </section>
  );
}
