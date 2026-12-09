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

export type PublicEventPageResult =
  | { notFound: true }
  | {
      notFound: false;
      event: PublicEventPageEvent;
      ticketTypes: PublicTicketType[];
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
 * discriminator. Read-only by design: the buy flow is a separate task
 * (tasks.md 4.10), so this function never touches orders, stock or carts.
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
    banner: resolveCheckoutBanner(checkoutParam),
  };
}
