import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, Calendar, MapPin } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import {
  EVENT_STATUS_LABELS,
  EVENT_STATUS_VARIANTS,
} from '@/components/admin/eventos/constants';
import { listPublicEvents } from '@/lib/eventos/public-page';

/**
 * Public events index (design route table `/eventos/*`): the catalog entry
 * point the maintainer hit as a 404 and the natural way into the event
 * detail page. Same shell and identity as `/eventos/[slug]` — no redesign.
 *
 * Visibility comes from `listPublicEvents` (gate + no-DRAFT, design D9), so
 * gate-off and an empty catalog share ONE shape: the empty state below.
 * `force-dynamic` because the gate flag and the rows are re-read on every
 * request, exactly like the detail page.
 */

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: 'Eventos — Libres Cobros',
    description: 'Mirá los próximos eventos y comprá tus entradas online.',
  };
}

const dateFormatter = new Intl.DateTimeFormat('es-AR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export default async function PublicEventsIndexPage() {
  const events = await listPublicEvents();

  return (
    <div className="flex min-h-screen flex-col">
      {/* Index header — mirrors the detail page shell */}
      <header className="px-6 pt-12 pb-8 text-center">
        <p className="mb-3 font-mono text-xs uppercase tracking-[0.2em] text-accent">Eventos</p>
        <h1 className="text-4xl font-heading font-extrabold tracking-tight">Próximos eventos</h1>
        <p className="mt-3 text-sm text-muted-foreground">Comprá tus entradas para los próximos eventos.</p>
      </header>

      <main className="mx-auto w-full max-w-5xl px-6 pb-16">
        {events.length === 0 ? (
          /* One shape of absence (design D9): gate-off and empty catalog
             render this same state. */
          <p className="rounded-xl border bg-card p-6 text-center text-sm text-muted-foreground">
            No hay eventos disponibles por ahora.
          </p>
        ) : (
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {events.map((event) => (
              <li key={event.id} className="h-full">
                {/* Whole card is the link; focus-visible follows the house
                    ring used by Button/Badge. */}
                <Link
                  href={`/eventos/${event.slug}`}
                  className="group flex h-full flex-col rounded-xl border bg-card p-6 outline-none transition-all duration-200 ease-out hover:border-accent/50 hover:bg-accent/5 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                    <Badge variant={EVENT_STATUS_VARIANTS[event.status]}>
                      {EVENT_STATUS_LABELS[event.status]}
                    </Badge>
                    <span className="inline-flex flex-wrap items-center gap-1">
                      <Calendar className="size-4 shrink-0" aria-hidden />
                      <time dateTime={event.startsAt.toISOString()}>
                        {dateFormatter.format(event.startsAt)}
                      </time>
                      <span aria-hidden>—</span>
                      <time dateTime={event.endsAt.toISOString()}>
                        {dateFormatter.format(event.endsAt)}
                      </time>
                    </span>
                  </div>

                  <h2 className="font-heading text-lg font-bold">{event.name}</h2>

                  <p className="mt-2 flex items-center gap-1 text-sm text-muted-foreground">
                    <MapPin className="size-4 shrink-0" aria-hidden />
                    {event.location ?? 'Sin lugar informado'}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">Organiza: {event.organizerName}</p>

                  <span className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium transition-colors group-hover:text-accent">
                    Ver evento
                    <ArrowRight
                      className="size-4 transition-transform group-hover:translate-x-1"
                      aria-hidden
                    />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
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
