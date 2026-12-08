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
