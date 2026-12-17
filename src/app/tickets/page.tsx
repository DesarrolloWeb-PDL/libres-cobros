import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, MapPin } from 'lucide-react';
import { TicketsHeader } from '@/components/tickets/TicketsHeader';
import { listPublicEvents, type PublicEventListItem } from '@/lib/eventos/public-page';

/**
 * Libres Tickets landing (`/tickets`): the public face of the ticketing
 * product — a standalone shell (its own header/footer, NOT the marketing
 * landing's) with the real catalog fed by `listPublicEvents()`. Same
 * visibility rule as `/eventos` (design D9): gate + no-DRAFT, and gate-off
 * collapses into the one empty state. `force-dynamic` so the gate flag and
 * the rows are re-read on every request.
 */

export const dynamic = 'force-dynamic';

const HERO_SUB =
  'Festivales, cenas y torneos con entradas QR. Comprá en dos toques y entrá con tu código.';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: 'Libres Tickets — Entradas para eventos',
    description: HERO_SUB,
  };
}

const dateFormatter = new Intl.DateTimeFormat('es-AR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

const ORGANIZER_STEPS = [
  'Creá tu cuenta de organizador',
  'Cargá el evento y los tipos de entrada',
  'Vendé con QR y cobrá directo',
];

const TRUST_FACTS = [
  'QR verificable en la puerta',
  'La plata va directo a la cuenta del organizador',
  'Sin app: se compra desde el navegador',
];

const FOOTER_LINKS = [
  { label: 'Explorar eventos', href: '/eventos' },
  { label: 'Ingresar', href: '/login' },
  { label: 'Privacidad', href: '/privacidad' },
  { label: 'Soporte', href: '/soporte' },
];

/** Decorative QR motif for the hero stub: rows of an abstract 4x4 grid. */
const QR_ROWS = ['1101', '1010', '0110', '1101'];

function EventCard({ event }: { event: PublicEventListItem }) {
  const sameDay = event.startsAt.toDateString() === event.endsAt.toDateString();

  return (
    <li className="h-full">
      {/* Whole card is the link, like the /eventos index. */}
      <Link
        href={`/eventos/${event.slug}`}
        className="group flex h-full flex-col overflow-hidden rounded-xl border bg-card outline-none transition-colors duration-200 hover:border-accent/50 focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none"
      >
        {/* Navy poster block stands in for event art: events carry no art
            field, so identity + dates live on the brand band instead. */}
        <div className="bg-[#001a40] px-5 py-6">
          <h3 className="font-heading text-lg font-extrabold text-white">{event.name}</h3>
          <p className="mt-2 text-xs text-white/75">
            <time dateTime={event.startsAt.toISOString()}>
              {dateFormatter.format(event.startsAt)}
            </time>
            {!sameDay && (
              <>
                {' — '}
                <time dateTime={event.endsAt.toISOString()}>
                  {dateFormatter.format(event.endsAt)}
                </time>
              </>
            )}
          </p>
        </div>

        <div className="flex flex-1 flex-col p-5">
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <MapPin className="size-4 shrink-0" aria-hidden />
            {event.location ?? 'Sin lugar informado'}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Organiza: {event.organizerName}</p>
          <span className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium transition-colors group-hover:text-accent motion-reduce:transition-none">
            Comprar entradas
            <ArrowRight
              className="size-4 transition-transform group-hover:translate-x-1 motion-reduce:transition-none"
              aria-hidden
            />
          </span>
        </div>
      </Link>
    </li>
  );
}

export default async function TicketsLandingPage() {
  const events = await listPublicEvents();

  return (
    <div className="flex min-h-screen flex-col">
      <TicketsHeader />

      <main className="flex-1">
        {/* The ONE bold moment: a navy band with the wordmark eyebrow and a
            restrained CSS ticket-stub accent (no art assets, no imagery). */}
        <section className="relative overflow-hidden bg-[#001a40]">
          <div className="hero-scrim-navy absolute inset-0" aria-hidden />
          <div
            aria-hidden
            className="pointer-events-none absolute top-1/2 right-8 hidden -translate-y-1/2 rotate-6 lg:block"
          >
            <div className="w-52 rounded-2xl bg-white/5 p-5 ring-1 ring-white/20">
              <div className="grid grid-cols-4 gap-1.5">
                {QR_ROWS.join('')
                  .split('')
                  .map((cell, index) => (
                    <span
                      key={index}
                      className={`size-4 rounded-[2px] ${
                        cell === '1'
                          ? index % 7 === 0
                            ? 'bg-accent'
                            : 'bg-white/85'
                          : 'bg-white/15'
                      }`}
                    />
                  ))}
              </div>
              <div className="my-4 border-t border-dashed border-white/30" />
              <div className="space-y-2">
                <div className="h-2 w-24 rounded-full bg-white/50" />
                <div className="h-2 w-14 rounded-full bg-white/30" />
              </div>
            </div>
          </div>

          <div className="relative mx-auto max-w-6xl px-6 py-16 sm:py-20 md:py-28">
            <p className="font-mono text-xs tracking-[0.3em] text-white/80 uppercase">
              LIBRES TICKETS
            </p>
            <h1 className="mt-4 max-w-2xl font-heading text-4xl font-extrabold tracking-tight text-white sm:text-5xl md:text-6xl">
              Del club a la calle.
            </h1>
            <p className="mt-4 max-w-xl text-base text-white/85 md:text-lg">{HERO_SUB}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link
                href="/eventos"
                className="inline-flex h-10 items-center justify-center rounded-xl bg-accent px-5 text-sm font-medium text-white transition-colors hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
              >
                Explorar eventos
              </Link>
              <Link
                href="/registro"
                className="inline-flex h-10 items-center justify-center rounded-xl border border-white/40 px-5 text-sm font-medium text-white transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
              >
                Organizá tu evento
              </Link>
            </div>
          </div>
        </section>

        {/* Real catalog: same loader, gate and empty shape as /eventos. */}
        <section className="px-6 py-16">
          <div className="mx-auto w-full max-w-6xl">
            <h2 className="font-heading text-2xl font-extrabold tracking-tight sm:text-3xl">
              Próximos eventos
            </h2>
            <div className="mt-8">
              {events.length === 0 ? (
                <p className="rounded-xl border bg-card p-6 text-center text-sm text-muted-foreground">
                  Muy pronto publicamos los primeros eventos.
                </p>
              ) : (
                <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                  {events.map((event) => (
                    <EventCard key={event.id} event={event} />
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>

        {/* Numbered because these ARE a sequence, not decoration. */}
        <section className="border-t px-6 py-16">
          <div className="mx-auto w-full max-w-6xl">
            <h2 className="font-heading text-2xl font-extrabold tracking-tight sm:text-3xl">
              Organizá tu evento en 3 pasos
            </h2>
            <ol className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {ORGANIZER_STEPS.map((step, index) => (
                <li key={step} className="rounded-xl border bg-card p-6">
                  <span className="flex size-8 items-center justify-center rounded-full bg-primary font-heading text-sm font-bold text-primary-foreground">
                    {index + 1}
                  </span>
                  <p className="mt-4 font-medium">{step}</p>
                </li>
              ))}
            </ol>
            <div className="mt-8">
              <Link
                href="/registro"
                className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
              >
                Crear cuenta de organizador
              </Link>
            </div>
          </div>
        </section>

        {/* Trust strip: three quiet facts, no cards, no claims beyond them. */}
        <section className="border-t bg-muted/50 px-6 py-10">
          <ul className="mx-auto grid max-w-6xl gap-4 sm:grid-cols-3 sm:gap-6">
            {TRUST_FACTS.map((fact) => (
              <li
                key={fact}
                className="flex items-start gap-2.5 text-sm text-muted-foreground"
              >
                <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent" aria-hidden />
                {fact}
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="border-t px-6 py-10">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
          <p className="font-heading text-base font-extrabold tracking-tight">
            <span className="text-foreground">Libres</span>{' '}
            <span className="text-accent">Tickets</span>
          </p>
          <nav className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
            {FOOTER_LINKS.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
              >
                {link.label}
              </Link>
            ))}
          </nav>
        </div>
        <p className="mx-auto mt-6 max-w-6xl text-xs text-muted-foreground">
          <Link href="/" className="text-muted-foreground hover:text-foreground hover:underline">
            Un producto de Libres Cobros.
          </Link>
        </p>
      </footer>
    </div>
  );
}
