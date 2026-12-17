import type { Metadata } from 'next';
import Link from 'next/link';
import { TicketsHeader } from '@/components/tickets/TicketsHeader';
import { MisEntradasPortal } from '@/components/tickets/MisEntradasPortal';

/**
 * `/mis-entradas`: the buyer door of the Libres Tickets landing (the
 * "usuario" side of the email + 6-digit-code portal). Visual sibling of
 * `/tickets` — same standalone shell (own header/footer) and navy band,
 * quieter because the page's job is the form, not the pitch.
 */

export const metadata: Metadata = {
  title: 'Mis entradas — Libres Tickets',
  description: 'Consultá tus compras de entradas y abrí tu QR desde cualquier dispositivo.',
};

const FOOTER_LINKS = [
  { label: 'Explorar eventos', href: '/eventos' },
  { label: 'Ingresar', href: '/login' },
  { label: 'Privacidad', href: '/privacidad' },
  { label: 'Soporte', href: '/soporte' },
];

export default function MisEntradasPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <TicketsHeader />

      <main className="flex-1">
        {/* Compact navy band: the /tickets hero identity, at form-page scale. */}
        <section className="relative overflow-hidden bg-[#001a40]">
          <div className="hero-scrim-navy absolute inset-0" aria-hidden />
          <div className="relative mx-auto max-w-6xl px-6 py-10 sm:py-14">
            <p className="font-mono text-xs tracking-[0.3em] text-white/80 uppercase">
              LIBRES TICKETS
            </p>
            <h1 className="mt-3 font-heading text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
              Mis entradas
            </h1>
            <p className="mt-3 max-w-xl text-base text-white/85">
              Consultá tus compras y abrí tu entrada desde donde estés.
            </p>
          </div>
        </section>

        <section className="px-6 py-10 sm:py-14">
          <MisEntradasPortal />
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
          Un producto de Libres Cobros.
        </p>
      </footer>
    </div>
  );
}
