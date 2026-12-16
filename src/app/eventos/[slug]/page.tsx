import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  AlertTriangle,
  Calendar,
  CalendarDays,
  CircleAlert,
  CircleCheck,
  Clock,
  MapPin,
} from 'lucide-react';
import type { Prisma } from '@prisma/client';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import {
  EVENT_STATUS_LABELS,
  EVENT_STATUS_VARIANTS,
} from '@/components/admin/eventos/constants';
import {
  availabilityLine,
  loadPublicEventPage,
  type CheckoutResult,
  type PublicEventStatus,
} from '@/lib/eventos/public-page';
import { BuyFlow } from './buy-flow';
import { OrderTickets } from './order-tickets';

/**
 * Public event page (task 4.9 / design route table `/eventos/*`, buy flow
 * task 4.10).
 *
 * Read-only header, dates and checkout-result banner; the ticket section
 * renders the BUY flow (`BuyFlow`, quantity selection + buyer form posting
 * to `/api/eventos/public/checkout`) for an `ON_SALE` event with purchasable
 * ticket types, and falls back to the read-only listing otherwise. The gate
 * (design D9) is re-read per request — hence `force-dynamic` — and a
 * gate-off request is a PLAIN 404, exactly like an unknown or `DRAFT` slug
 * (`loadPublicEventPage` collapses all three into one result).
 */

export const dynamic = 'force-dynamic';

interface PublicEventPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

const dateFormatter = new Intl.DateTimeFormat('es-AR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

const currencyFormatter = new Intl.NumberFormat('es-AR', {
  style: 'currency',
  currency: 'ARS',
});

/** One Spanish status line per public status (`DRAFT` never renders). */
const STATUS_LINES: Record<PublicEventStatus, string> = {
  PUBLISHED: 'Evento publicado. La venta de entradas todavía no está abierta.',
  ON_SALE: 'Entradas a la venta.',
  CLOSED: 'La venta de entradas está cerrada.',
  SETTLED: 'Evento finalizado.',
};

/** Existing `Alert` variants only — no new palette is invented here. */
const BANNER_VARIANTS: Record<CheckoutResult, 'info' | 'warning' | 'default' | 'destructive'> = {
  success: 'info',
  pending: 'warning',
  cancel: 'default',
  failure: 'destructive',
};

const BANNER_ICONS: Record<CheckoutResult, ReactNode> = {
  success: <CircleCheck />,
  pending: <Clock />,
  cancel: <CircleAlert />,
  failure: <AlertTriangle />,
};

function formatArs(price: Prisma.Decimal): string {
  return currencyFormatter.format(price.toNumber());
}

export async function generateMetadata({ params }: PublicEventPageProps): Promise<Metadata> {
  const { slug } = await params;
  const result = await loadPublicEventPage(slug, undefined);

  if (result.notFound) {
    // Same generic title for gate-off, unknown and DRAFT slugs: metadata
    // must not leak which case produced it (design D9).
    return { title: 'Evento no encontrado' };
  }

  return {
    title: `${result.event.name} — Entradas`,
    description: `Fechas, ubicación y tipos de entrada de ${result.event.name}.`,
  };
}

export default async function PublicEventPage({ params, searchParams }: PublicEventPageProps) {
  const { slug } = await params;
  const { checkout, order } = await searchParams;
  // The gateway return URLs carry `&order=<id>` so the on-screen ticket panel
  // can resolve the order (Path A); anything else is ignored.
  const orderId = typeof order === 'string' && order.length > 0 ? order : null;

  const result = await loadPublicEventPage(slug, checkout);
  if (result.notFound) {
    notFound();
  }

  const { event, ticketTypes, banner, buy } = result;

  return (
    <div className="flex min-h-screen flex-col">
      {/* Event header */}
      <header className="px-6 pt-12 pb-8 text-center">
        <Link
          href="/eventos"
          className="mb-4 inline-block text-sm text-muted-foreground underline-offset-2 transition-colors hover:text-accent hover:underline"
        >
          Ver todos los eventos
        </Link>
        <p className="mb-3 font-mono text-xs uppercase tracking-[0.2em] text-accent">Eventos</p>
        <h1 className="text-4xl font-heading font-extrabold tracking-tight">{event.name}</h1>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-sm text-muted-foreground">
          <Badge variant={EVENT_STATUS_VARIANTS[event.status]}>
            {EVENT_STATUS_LABELS[event.status]}
          </Badge>
          {event.location && (
            <span className="inline-flex items-center gap-1">
              <MapPin className="size-4" aria-hidden />
              {event.location}
            </span>
          )}
        </div>
        <p className="mt-3 text-sm text-muted-foreground">{STATUS_LINES[event.status]}</p>
      </header>

      <main className="mx-auto w-full max-w-3xl space-y-6 px-6 pb-16">
        {/* Checkout result (gateway redirect ?checkout=...) */}
        {banner && (
          <Alert variant={BANNER_VARIANTS[banner.result]}>
            {BANNER_ICONS[banner.result]}
            <AlertDescription>{banner.message}</AlertDescription>
          </Alert>
        )}

        {/* On-screen QR ticket panel after the gateway return (Path A). */}
        {orderId && (
          <OrderTickets
            orderId={orderId}
            autoPoll={checkout === 'success' || checkout === 'pending'}
          />
        )}

        {/* Dates and place */}
        <section className="rounded-xl border bg-card p-6">
          <h2 className="mb-4 font-heading text-lg font-bold">Fechas y lugar</h2>
          <ul className="space-y-3 text-sm">
            <li className="flex items-center gap-2">
              <Calendar className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span>
                Inicio:{' '}
                <time dateTime={event.startsAt.toISOString()}>
                  {dateFormatter.format(event.startsAt)}
                </time>
              </span>
            </li>
            <li className="flex items-center gap-2">
              <Calendar className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span>
                Fin: <time dateTime={event.endsAt.toISOString()}>{dateFormatter.format(event.endsAt)}</time>
              </span>
            </li>
            {event.saleOpensAt && (
              <li className="flex items-center gap-2">
                <CalendarDays className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span>
                  Apertura de venta:{' '}
                  <time dateTime={event.saleOpensAt.toISOString()}>
                    {dateFormatter.format(event.saleOpensAt)}
                  </time>
                </span>
              </li>
            )}
            {event.saleClosesAt && (
              <li className="flex items-center gap-2">
                <CalendarDays className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span>
                  Cierre de venta:{' '}
                  <time dateTime={event.saleClosesAt.toISOString()}>
                    {dateFormatter.format(event.saleClosesAt)}
                  </time>
                </span>
              </li>
            )}
            {!event.location && (
              <li className="flex items-center gap-2">
                <MapPin className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="text-muted-foreground">Sin lugar informado</span>
              </li>
            )}
          </ul>
        </section>

        {/* Ticket types — BUY flow for an ON_SALE event with purchasable
            types (task 4.10); read-only listing otherwise. */}
        {buy.purchasable && buy.ticketTypes.length > 0 ? (
          <BuyFlow eventSlug={event.slug} ticketTypes={buy.ticketTypes} />
        ) : (
          <section className="rounded-xl border bg-card p-6">
            <h2 className="mb-4 font-heading text-lg font-bold">Tipos de entrada</h2>
            {ticketTypes.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Todavía no hay tipos de entrada publicados.
              </p>
            ) : (
              <ul className="divide-y">
                {ticketTypes.map((type) => (
                  <li
                    key={type.id}
                    className="flex flex-wrap items-baseline justify-between gap-2 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <p className="font-medium">{type.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {availabilityLine(type)}
                        {type.perOrderLimit !== null &&
                          ` · Máximo ${type.perOrderLimit} por compra`}
                      </p>
                    </div>
                    <p className="font-heading text-lg font-bold">{formatArs(type.price)}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </main>

      <footer className="mt-auto px-6 pb-8 text-center text-xs text-muted-foreground">
        Entradas en{' '}
        <Link href="/" className="font-medium underline-offset-2 hover:underline">
          Libres Cobros
        </Link>
      </footer>
    </div>
  );
}
