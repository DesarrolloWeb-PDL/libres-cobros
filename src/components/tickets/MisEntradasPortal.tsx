'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { ArrowRight, Loader2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/**
 * Buyer portal behind `/mis-entradas`: email form → 6-digit code form →
 * orders list. Account-less by design (email + code, the market standard):
 * the session is an httpOnly cookie the browser carries, never localStorage.
 *
 * All copy is voseo (Libres family voice); every request surfaces the
 * server's own message so the generic anti-enumeration wording reaches the
 * buyer unchanged.
 */

const API_BASE = '/api/eventos/public/my-tickets';

interface BuyerOrder {
  id: string;
  eventName: string;
  eventSlug: string;
  startsAt: string;
  status: 'PENDING' | 'PAID' | 'CANCELLED';
  ticketCount: number;
}

type Step = 'email' | 'code' | 'tickets';

/** AA-contrast badges: dark text on tinted backgrounds. */
const STATUS_BADGES: Record<BuyerOrder['status'], { label: string; className: string }> = {
  PAID: { label: 'Pago confirmado', className: 'bg-green-100 text-green-800' },
  PENDING: { label: 'Pago pendiente', className: 'bg-amber-100 text-amber-800' },
  CANCELLED: { label: 'Cancelada', className: 'bg-red-100 text-red-800' },
};

const dateFormatter = new Intl.DateTimeFormat('es-AR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

const GATE_OFF_MESSAGE = 'El portal de entradas no está disponible ahora. Intentá más tarde.';

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  if (response.status === 404) return GATE_OFF_MESSAGE;
  try {
    const body = (await response.json()) as { error?: unknown };
    return typeof body.error === 'string' ? body.error : fallback;
  } catch {
    return fallback;
  }
}

export function MisEntradasPortal() {
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [orders, setOrders] = useState<BuyerOrder[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // A live session goes straight to the list on reload (the cookie is the
  // only credential; without one this resolves to the email step).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(API_BASE, { cache: 'no-store' });
        if (!response.ok || cancelled) return;
        const body = (await response.json()) as { data?: { orders?: BuyerOrder[] } };
        if (!cancelled && Array.isArray(body.data?.orders)) {
          setOrders(body.data.orders);
          setStep('tickets');
        }
      } catch {
        // No session or offline: stay on the email step.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function requestCode(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`${API_BASE}/request-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      if (!response.ok) {
        setError(
          await readErrorMessage(
            response,
            'No pudimos enviar el código. Intentá de nuevo en unos minutos.'
          )
        );
        return;
      }
      const body = (await response.json()) as { message?: string };
      setNotice(typeof body.message === 'string' ? body.message : null);
      setStep('code');
    } catch {
      setError('No pudimos enviar el código. Revisá tu conexión y probá de nuevo.');
    } finally {
      setPending(false);
    }
  }

  async function verifyCode(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`${API_BASE}/verify-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code }),
      });
      if (!response.ok) {
        setError(
          await readErrorMessage(response, 'El código es incorrecto o expiró. Pedí uno nuevo.')
        );
        return;
      }
      const list = await fetch(API_BASE, { cache: 'no-store' });
      if (!list.ok) {
        setError('No pudimos cargar tus entradas. Probá de nuevo en unos minutos.');
        return;
      }
      const body = (await list.json()) as { data?: { orders?: BuyerOrder[] } };
      setOrders(Array.isArray(body.data?.orders) ? body.data.orders : []);
      setStep('tickets');
    } catch {
      setError('No pudimos verificar tu código. Revisá tu conexión y probá de nuevo.');
    } finally {
      setPending(false);
    }
  }

  /** "Cambiar email": drop the session (httpOnly cookie) and start over. */
  async function changeEmail() {
    setPending(true);
    try {
      await fetch(`${API_BASE}/logout`, { method: 'POST' });
    } catch {
      // Best-effort: the re-verification below overwrites the cookie anyway.
    }
    setEmail('');
    setCode('');
    setNotice(null);
    setError(null);
    setOrders([]);
    setStep('email');
    setPending(false);
  }

  const changeEmailButton = (
    <button
      type="button"
      onClick={changeEmail}
      className="rounded-md text-sm font-medium text-accent underline-offset-4 transition-colors hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
    >
      Cambiar email
    </button>
  );

  if (step === 'email') {
    return (
      <div className="mx-auto w-full max-w-xl">
        <section className="rounded-xl border bg-card p-6 sm:p-8" aria-labelledby="step-email-title">
          <h2
            id="step-email-title"
            className="font-heading text-xl font-extrabold tracking-tight sm:text-2xl"
          >
            Ingresá el email con el que compraste
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Te mandamos un código para verificar que sos vos. No hace falta crear una cuenta.
          </p>
          {error && (
            <Alert variant="destructive" className="mt-4">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <form onSubmit={requestCode} className="mt-6 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="buyer-email">Email</Label>
              <Input
                id="buyer-email"
                type="email"
                autoComplete="email"
                required
                placeholder="vos@ejemplo.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>
            <Button type="submit" disabled={pending} className="w-full">
              {pending && (
                <Loader2
                  className="mr-2 size-4 animate-spin motion-reduce:animate-none"
                  aria-hidden
                />
              )}
              Enviar código
            </Button>
          </form>
        </section>
      </div>
    );
  }

  if (step === 'code') {
    return (
      <div className="mx-auto w-full max-w-xl">
        <section className="rounded-xl border bg-card p-6 sm:p-8" aria-labelledby="step-code-title">
          <h2
            id="step-code-title"
            className="font-heading text-xl font-extrabold tracking-tight sm:text-2xl"
          >
            Te mandamos un código a tu email
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Revisá tu bandeja: el código tiene 6 dígitos y vence en 10 minutos.
          </p>
          {notice && (
            <p className="mt-3 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
              {notice}
            </p>
          )}
          {error && (
            <Alert variant="destructive" className="mt-4">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <form onSubmit={verifyCode} className="mt-6 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="buyer-code">Código de 6 dígitos</Label>
              <Input
                id="buyer-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                pattern="\d{6}"
                required
                placeholder="123456"
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
              />
            </div>
            <Button type="submit" disabled={pending} className="w-full">
              {pending && (
                <Loader2
                  className="mr-2 size-4 animate-spin motion-reduce:animate-none"
                  aria-hidden
                />
              )}
              Ver mis entradas
            </Button>
          </form>
          <div className="mt-4 text-center">{changeEmailButton}</div>
        </section>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-2xl">
      <section
        className="rounded-xl border bg-card p-6 sm:p-8"
        aria-labelledby="step-tickets-title"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2
              id="step-tickets-title"
              className="font-heading text-xl font-extrabold tracking-tight sm:text-2xl"
            >
              Tus entradas
            </h2>
            <p className="mt-1 break-all text-sm text-muted-foreground">Compras de {email}</p>
          </div>
          {changeEmailButton}
        </div>

        {error && (
          <Alert variant="destructive" className="mt-4">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {orders.length === 0 ? (
          <div className="mt-6 rounded-xl border border-dashed p-6 text-center">
            <p className="text-sm text-muted-foreground">
              Todavía no tenés entradas con este email.
            </p>
            <Link
              href="/eventos"
              className="mt-4 inline-flex h-10 items-center justify-center rounded-xl bg-primary px-5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
            >
              Explorar eventos
            </Link>
          </div>
        ) : (
          <ul className="mt-6 space-y-4">
            {orders.map((order) => {
              const badge = STATUS_BADGES[order.status] ?? {
                label: order.status,
                className: 'bg-muted text-foreground',
              };
              return (
                <li key={order.id} className="rounded-xl border p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="font-heading text-lg font-extrabold tracking-tight">
                        {order.eventName}
                      </h3>
                      <p className="mt-1 text-sm text-muted-foreground">
                        <time dateTime={order.startsAt}>
                          {dateFormatter.format(new Date(order.startsAt))}
                        </time>
                        {' · '}
                        <span>
                          {order.ticketCount === 1 ? '1 entrada' : `${order.ticketCount} entradas`}
                        </span>
                      </p>
                    </div>
                    <span
                      className={`inline-flex h-5 shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${badge.className}`}
                    >
                      {badge.label}
                    </span>
                  </div>
                  <Link
                    href={`/eventos/${order.eventSlug}?order=${order.id}`}
                    className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
                  >
                    Ver entrada
                    <ArrowRight className="size-4" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
