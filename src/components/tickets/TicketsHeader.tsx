'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Menu, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/**
 * Sticky header of the Libres Tickets landing (`/tickets`): its OWN shell —
 * not the marketing landing Header — with the wordmark, the two public
 * doors, and ONE "Ingresar" menu splitting the two audiences: organizers
 * (`/login`) and ticket buyers (`/mis-entradas`). The compact mobile menu
 * repeats the same doors.
 */

const NAV_LINKS = [
  { label: 'Explorar eventos', href: '/eventos' },
  { label: 'Organizá tu evento', href: '/registro' },
];

export function TicketsHeader() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const closeMobile = () => setMobileOpen(false);

  // One element descriptor rendered in both the desktop nav and the compact
  // menu: each mount owns its own menu state.
  const ingresarMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={(props) => (
          <Button {...props} variant="outline" size="sm">
            Ingresar
          </Button>
        )}
      />
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          render={(props) => (
            <Link {...props} href="/login" onClick={closeMobile}>
              Soy organizador
            </Link>
          )}
        />
        <DropdownMenuItem
          render={(props) => (
            <Link {...props} href="/mis-entradas" onClick={closeMobile}>
              Mis entradas
            </Link>
          )}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <header className="sticky top-0 z-50 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <Link
          href="/tickets"
          className="rounded-md font-heading text-lg font-extrabold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <span className="text-foreground">Libres</span> <span className="text-accent">Tickets</span>
        </Link>

        <nav className="hidden items-center gap-5 md:flex">
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="rounded-md text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
            >
              {link.label}
            </Link>
          ))}
          {ingresarMenu}
        </nav>

        <button
          type="button"
          aria-expanded={mobileOpen}
          aria-controls="tickets-mobile-menu"
          aria-label={mobileOpen ? 'Cerrar menú' : 'Abrir menú'}
          onClick={() => setMobileOpen((open) => !open)}
          className="inline-flex size-10 items-center justify-center rounded-lg border border-border hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent md:hidden"
        >
          {mobileOpen ? (
            <X className="size-5" aria-hidden />
          ) : (
            <Menu className="size-5" aria-hidden />
          )}
        </button>
      </div>

      {mobileOpen && (
        <div
          id="tickets-mobile-menu"
          className="border-t border-border bg-background px-4 pb-4 shadow-sm md:hidden"
        >
          <nav className="flex flex-col gap-1 pt-2">
            {NAV_LINKS.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                onClick={closeMobile}
                className="rounded-md px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                {link.label}
              </Link>
            ))}
            <div className="mt-2 px-3">{ingresarMenu}</div>
          </nav>
        </div>
      )}
    </header>
  );
}
