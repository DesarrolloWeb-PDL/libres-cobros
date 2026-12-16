import type { EventStatus, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { isEventsEnabled } from '@/lib/eventos/gate';

/**
 * Data loader for the public event page (task 4.9 / design route table, D9).
 *
 * Server-only: the `src/app/eventos/[slug]` server component reads Prisma
 * through this function — there is NO public API route for the event detail,
 * so nothing in this module can be reached from a client bundle.
 *
 * PER-REQUEST GATE. The `events_enabled` flag (design D9) is read on EVERY
 * call: the page is `force-dynamic`, so flipping the flag takes effect on the
 * next request and the loader itself never caches.
 *
 * ONE SHAPE OF ABSENCE. Gate-off, an unknown slug and a `DRAFT` event all
 * collapse into the SAME `{ notFound: true }` result, and the page turns it
 * into a plain 404. No gate-specific message exists anywhere on this surface:
 * from the outside, a disabled subsystem is indistinguishable from an event
 * that was never published (design D9).
 */

/** Gateway redirect outcomes carried as `?checkout=...` (task 4.9). */
export type CheckoutResult = 'success' | 'pending' | 'cancel' | 'failure';

export interface PublicCheckoutBanner {
  result: CheckoutResult;
  /** Spanish UI copy for the banner body; kept next to its key so both move together. */
  message: string;
}

/** Every status EXCEPT `DRAFT`: a `DRAFT` event never reaches this type. */
export type PublicEventStatus = Exclude<EventStatus, 'DRAFT'>;

export interface PublicEventPageEvent {
  id: string;
  name: string;
  slug: string;
  status: PublicEventStatus;
  location: string | null;
  startsAt: Date;
  endsAt: Date;
  saleOpensAt: Date | null;
  saleClosesAt: Date | null;
}

export interface PublicTicketType {
  id: string;
  name: string;
  price: Prisma.Decimal;
  /**
   * `null` means UNCAPPED (spec TIC-1): `remaining` then holds the INT4
   * stand-in written by `initialRemainingData` and must be IGNORED when
   * displaying availability — see the header comment of `stock.ts`.
   */
  cap: number | null;
  remaining: number;
  perOrderLimit: number | null;
}

/**
 * Availability copy. `cap === null` means UNCAPPED: `remaining` then holds
 * the INT4 stand-in and must be ignored (spec TIC-1 / `stock.ts` header).
 */
export function availabilityLine(type: Pick<PublicTicketType, 'cap' | 'remaining'>): string {
  if (type.cap === null) return 'Disponible';
  if (type.remaining <= 0) return 'Agotado';
  return `Quedan ${type.remaining} disponibles`;
}

/**
 * Exact price serialization for the buy flow (task 4.10 / design D7).
 *
 * `toFixed(2)` keeps the DECIMAL string on the wire to the client component:
 * no float ever leaves the server for money (spec *Money uses Decimal*), and
 * the checkout request body itself carries quantities only — this label is
 * display formatting, it never affects what is sent to the API.
 */
export function formatTicketPrice(price: Prisma.Decimal): string {
  return price.toFixed(2);
}

/** One buy-flow row: fully serializable, no `Decimal` crosses to the client. */
export interface BuyTicketType {
  id: string;
  name: string;
  /** Exact `toFixed(2)` price string; the client formats it for display only. */
  priceLabel: string;
  availabilityLabel: string;
  /**
   * Upper bound combining the per-order limit and the remaining stock —
   * client-side UX only; the checkout API stays the authority (task 4.10).
   * `null` means no bound applies (uncapped type without per-order limit).
   */
  maxQuantity: number | null;
  soldOut: boolean;
}

/**
 * Purchasable data for the buy section. Anything but `ON_SALE` yields
 * `{ purchasable: false }` — no quantities, no bounds, no buy controls.
 */
export type BuySection =
  | { purchasable: false }
  | { purchasable: true; ticketTypes: BuyTicketType[] };

/**
 * Derives the buy section from the already-loaded event and ticket types
 * (task 4.10): ON_SALE only, with per-type exact price serialization,
 * availability copy and the quantity bound (`min(perOrderLimit, remaining)`,
 * stock ignored while uncapped). Read-only — it never touches orders or
 * stock; the server re-validates every bound on checkout.
 */
export function resolveBuySection(
  status: PublicEventStatus,
  ticketTypes: PublicTicketType[]
): BuySection {
  if (status !== 'ON_SALE') return { purchasable: false };

  return {
    purchasable: true,
    ticketTypes: ticketTypes.map((type) => {
      const priceLabel = formatTicketPrice(type.price);
      const availabilityLabel = availabilityLine(type);

      if (type.cap === null) {
        // UNCAPPED: `remaining` is the INT4 stand-in (stock.ts) — IGNORE it;
        // only the per-order limit (when present) can bound the selection.
        return {
          id: type.id,
          name: type.name,
          priceLabel,
          availabilityLabel,
          maxQuantity: type.perOrderLimit,
          soldOut: false,
        };
      }

      const soldOut = type.remaining <= 0;
      const stockBound = Math.max(type.remaining, 0);
      const maxQuantity =
        type.perOrderLimit === null ? stockBound : Math.min(type.perOrderLimit, stockBound);
      return { id: type.id, name: type.name, priceLabel, availabilityLabel, maxQuantity, soldOut };
    }),
  };
}

export type PublicEventPageResult =
  | { notFound: true }
  | {
      notFound: false;
      event: PublicEventPageEvent;
      ticketTypes: PublicTicketType[];
      buy: BuySection;
      banner: PublicCheckoutBanner | null;
    };

const CHECKOUT_MESSAGES: Record<CheckoutResult, string> = {
  success: 'Pago aprobado. Recibirás tus entradas por email.',
  pending: 'Pago en proceso. Te avisaremos por email cuando se confirme.',
  cancel: 'Pago cancelado. Puedes intentarlo de nuevo.',
  failure: 'Pago rechazado. Intenta nuevamente o prueba otro medio de pago.',
};

/**
 * Maps the raw `?checkout=` search value to its result banner.
 *
 * Any other or absent value resolves to `null`: an unknown value must never
 * fake a payment outcome. Repeated params (`?checkout=a&checkout=b`) fall back
 * to the first value, so the outcome stays deterministic.
 */
export function resolveCheckoutBanner(
  param: string | string[] | undefined
): PublicCheckoutBanner | null {
  const raw = Array.isArray(param) ? param[0] : param;
  if (raw === undefined || !Object.hasOwn(CHECKOUT_MESSAGES, raw)) return null;
  const result = raw as CheckoutResult;
  return { result, message: CHECKOUT_MESSAGES[result] };
}

/**
 * Loads everything the public event page renders, or a single `notFound`
 * discriminator. Read-only by design: it derives the buy section (task 4.10)
 * from event status and ticket types, but never touches orders, stock or
 * carts — the checkout API re-validates every bound on its own.
 */
export async function loadPublicEventPage(
  slug: string,
  checkoutParam: string | string[] | undefined
): Promise<PublicEventPageResult> {
  // Gate FIRST (design D9): while the subsystem looks absent, no event data
  // is read at all — the 404 cannot leak that a row exists.
  if (!(await isEventsEnabled())) return { notFound: true };

  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      location: true,
      startsAt: true,
      endsAt: true,
      saleOpensAt: true,
      saleClosesAt: true,
    },
  });

  // Unknown slug and DRAFT are indistinguishable from outside (design D9):
  // a draft event is NEVER public, so both answer plain 404.
  if (!event || event.status === 'DRAFT') return { notFound: true };

  // Narrowed into a local immediately: reading the property here is where
  // TypeScript can prove `status !== 'DRAFT'` (whole-object narrowing does
  // not propagate per-property guards).
  const status: PublicEventStatus = event.status;

  const ticketTypes = await prisma.eventTicketType.findMany({
    where: { eventId: event.id },
    select: {
      id: true,
      name: true,
      price: true,
      cap: true,
      remaining: true,
      perOrderLimit: true,
    },
    orderBy: { createdAt: 'asc' },
  });

  return {
    notFound: false,
    event: {
      id: event.id,
      name: event.name,
      slug: event.slug,
      status,
      location: event.location,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      saleOpensAt: event.saleOpensAt,
      saleClosesAt: event.saleClosesAt,
    },
    ticketTypes,
    buy: resolveBuySection(status, ticketTypes),
    banner: resolveCheckoutBanner(checkoutParam),
  };
}

/** One publicly visible event row for the `/eventos` index (DRAFT never). */
export interface PublicEventListItem {
  id: string;
  name: string;
  slug: string;
  status: PublicEventStatus;
  startsAt: Date;
  endsAt: Date;
  location: string | null;
  /** Organizer display name only — no club data ever leaves this loader. */
  organizerName: string;
}

/**
 * Lists every publicly visible event for the `/eventos` index, soonest
 * first. Same visibility rule as `loadPublicEventPage` (design D9): the
 * gate is read FIRST, and gate-off answers an EMPTY list — the index's
 * single shape of absence, indistinguishable from an empty catalog — and
 * a `DRAFT` row is never public. Public-safe fields ONLY: no prices (money
 * display rules), no counts, no club data.
 */
export async function listPublicEvents(): Promise<PublicEventListItem[]> {
  // Gate FIRST (design D9): while the subsystem looks absent, no event row
  // is read at all.
  if (!(await isEventsEnabled())) return [];

  const events = await prisma.event.findMany({
    where: { status: { not: 'DRAFT' } },
    orderBy: { startsAt: 'asc' },
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      startsAt: true,
      endsAt: true,
      location: true,
      organizer: { select: { name: true } },
    },
  });

  return events.flatMap((event) => {
    // The `where` already excludes DRAFT, but the narrowing is repeated per
    // row exactly like `loadPublicEventPage`: reading the property past this
    // guard is where TypeScript can prove `status !== 'DRAFT'`.
    if (event.status === 'DRAFT') return [];
    const status: PublicEventStatus = event.status;
    return [
      {
        id: event.id,
        name: event.name,
        slug: event.slug,
        status,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        location: event.location,
        organizerName: event.organizer.name,
      },
    ];
  });
}
