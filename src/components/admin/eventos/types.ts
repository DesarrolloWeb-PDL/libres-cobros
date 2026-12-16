/**
 * Client-side shapes for the `/admin/eventos` screens.
 *
 * Mirrors the payloads returned by the management endpoints under
 * `/api/eventos/*` (task 2.2 / spec EMG-2). Contains event-owned data only —
 * no member, plan, or payment entities exist on this surface.
 */

export type EventStatus = 'DRAFT' | 'PUBLISHED' | 'ON_SALE' | 'CLOSED' | 'SETTLED';

export type EventFeeMode = 'FIXED' | 'PERCENTAGE' | 'MIXED';

export interface OrganizerListItem {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  cuit?: string | null;
  clubId?: string | null;
  status?: string;
}

/**
 * One row of the standalone organizers table: the API payload plus the
 * collection summary the SERVER resolves (per-organizer gateway gates), so
 * the client never fetches credentials flags itself.
 */
export interface OrganizerListRow extends OrganizerListItem {
  /** True when at least one gateway of the organizer is configured. */
  cobroConfigured: boolean;
}

export interface EventListItem {
  id: string;
  organizerId: string;
  name: string;
  slug: string;
  status: EventStatus;
  location?: string | null;
  startsAt: string;
  endsAt: string;
  saleOpensAt?: string | null;
  saleClosesAt?: string | null;
  redeemOpensAt?: string | null;
  redeemClosesAt?: string | null;
  createdAt?: string;
}

export interface EventDetailItem extends EventListItem {
  config?: unknown;
  updatedAt?: string;
}

export interface EventContractData {
  id?: string;
  eventId?: string;
  feeMode: EventFeeMode;
  fixedAmount?: string | number | null;
  percentage?: string | number | null;
  notes?: string | null;
  signedAt?: string | null;
  updatedAt?: string;
}

/** `{error, details, code}` envelope produced by every event route. */
export interface EventApiErrorBody {
  error?: string;
  details?: string;
  code?: string;
}

/**
 * The four priced line kinds of an event quote (task 4.1 / spec PRG-2).
 * Connectivity is NEVER a kind — it may only exist as free `description`
 * text, because it is included in the equipment rental.
 */
export type EventQuoteLineKind =
  | 'TICKETING_BASE'
  | 'TICKETING_PER_TICKET'
  | 'POS_USER'
  | 'EQUIPMENT';

/** One line row of `GET/PUT /api/eventos/[id]/quote` (task 3.2 / design D6). */
export interface EventQuoteLineData {
  id?: string;
  kind: EventQuoteLineKind;
  description?: string | null;
  /** `0` placeholder on `TICKETING_PER_TICKET` — settlement derives it. */
  quantity?: number | null;
  /** Raw stored amount (`Decimal` serialized as string); never a line total. */
  unitAmount: string | number;
}

/** The event's single quote (`eventId @unique`) with its lines, or null. */
export interface EventQuoteData {
  id?: string;
  eventId?: string;
  lines: EventQuoteLineData[];
  updatedAt?: string;
}

/** Ticket-type kinds (spec TIC-1); `kind` is immutable once created. */
export type EventTicketKind = 'GENERAL' | 'ANTICIPADA' | 'CORTESIA';

/** One row of `GET /api/eventos/[id]/ticket-types` (spec TIC-1). */
export interface EventTicketTypeData {
  id: string;
  eventId: string;
  name: string;
  kind: EventTicketKind;
  /** `Decimal` serialized over the wire — displayed as-is, never computed. */
  price: string | number;
  cap: number | null;
  perOrderLimit: number | null;
  /** Server-authoritative stock column (design D4); read-only in the UI. */
  remaining: number;
  createdAt?: string;
  updatedAt?: string;
}
