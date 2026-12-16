import type { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { isEventsEnabled } from '@/lib/eventos/gate';

/**
 * Event-scoped authorization guard (design D8).
 *
 * Mirrors the SHAPE of `src/lib/access.ts` — a typed error carrying an HTTP
 * status plus a returned context — without inheriting institution semantics.
 * This guard deliberately does NOT read:
 *   - any role queried from `AdminUser` (roles are compared on the SESSION
 *     value only — see the requireEventOrganizer precedence);
 *   - institution membership status (`Club.status`);
 *   - the `active_institution_id` cookie.
 * Organizer selection and staff sessions are their own mechanisms so the
 * events subsystem stays a parallel domain (proposal decision 1).
 *
 * OWNERSHIP ACROSS PHASES
 *   Phase 1 (this file): error contract, gate composition (404), session
 *     presence (401), role/event mismatch (403), signed staff session format,
 *     organizer ownership, and per-request revalidation of the staff row
 *     (revocation = row change).
 *   Phase 2 task 2.1: organizer ABM endpoints.
 *   Phase 3 task 3.2/3.3: the staff login endpoint that ISSUES the cookie
 *     (the verification side is already here).
 *   Phase 3 task 3.4: the role matrix (which endpoints each role may reach).
 *
 * FOR EVERY FUTURE EVENT ROUTE: map a 404 `EventAuthError` to a PLAIN
 * not-found body. Echoing `error.message` or a gate-specific code would
 * disclose that the subsystem exists and defeat design D9's reason for
 * answering 404 instead of 403.
 */

export const EVENT_STAFF_SESSION_COOKIE = 'event_staff_session';
export const EVENT_ORGANIZER_COOKIE = 'active_event_organizer_id';

export type EventStaffRoleValue = 'PUERTA' | 'CAJA' | 'CANTINA';

const EVENT_STAFF_ROLES: readonly EventStaffRoleValue[] = ['PUERTA', 'CAJA', 'CANTINA'];

/** Same contract as `AuthError`: status + message, mapped to apiError by callers. */
export class EventAuthError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'EventAuthError';
  }
}

export interface EventOrganizerContext {
  kind: 'organizer';
  organizerId: string;
}

export interface EventStaffContext {
  kind: 'staff';
  staffId: string;
  eventId: string;
  role: EventStaffRoleValue;
}

export type EventContext = EventOrganizerContext | EventStaffContext;

/**
 * Platform/institution session WITHOUT an organizer selection yet.
 *
 * Needed by the endpoints that list or create organizers: requiring a
 * selection there would be circular (you select an organizer by listing them).
 * Returns the session's own scope — `institutionId: null` means platform
 * level (SUPER_ADMIN) OR an organizer account (ADMIN with no institution);
 * `role` + `userId` let the caller apply the third precedence branch
 * (organizer accounts only see what `ownerUserId` points back at).
 *
 * Reads `session.user.institutionId` / `session.user.role` / `session.user.id`
 * only; never queries `Club`, never reads `Club.status`, never touches
 * `active_institution_id` (design D1).
 */
export interface EventAdminContext {
  kind: 'admin';
  institutionId: string | null;
  userId: string;
  role: string;
}

export async function requireEventAdmin(): Promise<EventAdminContext> {
  await requireEventGate();

  const session = await getServerSession(authOptions);
  if (!session?.user) {
    throw new EventAuthError(401, 'Not authenticated');
  }

  return {
    kind: 'admin',
    institutionId: session.user.institutionId ?? null,
    // Fail closed on the tenant boundary: Prisma DROPS `undefined` values
    // from `where` filters (an undefined owner id would silently degrade the
    // owned-organizer filter to "every organizer"), so normalize to a value
    // that can never match a real owner.
    userId: session.user.id ?? '',
    role: session.user.role,
  };
}

/**
 * Resolves the organizer context AND verifies the requested event belongs to
 * it. Returns the event row so callers do not read it twice.
 *
 * 404 gate off -> 401 no session -> 403 missing/foreign organizer -> 404 unknown
 * event (an event outside the caller's scope is reported as absent rather than
 * forbidden, so the API does not disclose that it exists).
 */
export async function requireOwnedEvent(
  request: NextRequest | undefined,
  eventId: string,
  select: Record<string, boolean>
): Promise<{ organizerId: string; event: Record<string, unknown> }> {
  const context = await requireEventOrganizer(request);

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, organizerId: true, ...select },
  });

  if (!event || event.organizerId !== context.organizerId) {
    throw new EventAuthError(404, 'Not found');
  }

  return { organizerId: context.organizerId, event };
}

// ---------------------------------------------------------------------------
// Signed staff session (payload + HMAC). The login endpoint that ISSUES this
// lands in Phase 3 (task 3.2/3.3); the guard only verifies it here.
// ---------------------------------------------------------------------------

function sessionSecret(): string {
  const secret = process.env.EVENTS_SESSION_SECRET ?? process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error('EVENTS_SESSION_SECRET or NEXTAUTH_SECRET is required');
  }
  return secret;
}

function signBody(body: string): string {
  return createHmac('sha256', sessionSecret()).update(body).digest('base64url');
}

/** Builds an HMAC-signed staff session token with an absolute expiry. */
export function createEventStaffSession(
  ctx: EventStaffContext,
  ttlSeconds: number = 8 * 60 * 60
): string {
  const payload = {
    ...ctx,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${signBody(body)}`;
}

/**
 * Verifies signature, expiry, kind, and shape. Returns null on any failure —
 * a tampered, expired, or malformed token is simply "no session".
 */
export function verifyEventStaffSession(token: string | null | undefined): EventStaffContext | null {
  if (!token) return null;

  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;

  const body = token.slice(0, dot);
  const provided = token.slice(dot + 1);
  const expected = signBody(body);

  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (parsed.kind !== 'staff') return null;
  if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) return null;
  if (typeof parsed.staffId !== 'string' || typeof parsed.eventId !== 'string') return null;
  if (typeof parsed.role !== 'string' || !EVENT_STAFF_ROLES.includes(parsed.role as EventStaffRoleValue)) {
    return null;
  }

  return {
    kind: 'staff',
    staffId: parsed.staffId,
    eventId: parsed.eventId,
    role: parsed.role as EventStaffRoleValue,
  };
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

/**
 * Feature gate first: when `events_enabled` is off the subsystem must look
 * absent, so the failure is 404 rather than 401/403 (proposal rollback plan).
 */
export async function requireEventGate(): Promise<void> {
  if (!(await isEventsEnabled())) {
    throw new EventAuthError(404, 'Not found');
  }
}

/**
 * Organizer context for management routes.
 * 404 gate off -> 401 no platform session -> 403 missing or foreign organizer.
 *
 * OWNERSHIP PRECEDENCE (the tenant boundary of the events domain):
 *
 *   1. SUPER_ADMIN — every organizer, unconditionally.
 *   2. ADMIN WITH an institution — the club ACL: the selected organizer must
 *      carry `clubId === session.user.institutionId`. The organizer's OWN
 *      foreign key is compared against the session; an organizer with
 *      `clubId: null` (standalone or owned by an organizer account) stays
 *      FOREIGN to an institution session -> 403.
 *   3. ADMIN with NO institution (an organizer account) — the owner ACL: the
 *      selected organizer must carry `ownerUserId === session.user.id`.
 *      Everything behind this guard (its events, credentials, quotes) is
 *      therefore scoped to the organizers the account created.
 *
 * The comparison reads only columns already on the `EventOrganizer` row —
 * it performs NO `prisma.club` query, never reads `Club.status`, never
 * touches `active_institution_id`, and never queries `AdminRole`: the
 * `clubId` / `ownerUserId` columns are read only as ownership ACLs against
 * the session, so authorization resolves inside the events domain (D1).
 *
 * Sessions with no institution and no ADMIN/SUPER_ADMIN role are
 * platform-level (the historical behavior) and may manage any organizer.
 */
export async function requireEventOrganizer(request?: NextRequest): Promise<EventOrganizerContext> {
  await requireEventGate();

  const session = await getServerSession(authOptions);
  if (!session?.user) {
    throw new EventAuthError(401, 'Not authenticated');
  }

  const store = await cookies();
  const selected =
    request?.nextUrl.searchParams.get('organizerId') ??
    store.get(EVENT_ORGANIZER_COOKIE)?.value ??
    null;

  if (!selected) {
    throw new EventAuthError(403, 'No event organizer selected');
  }

  const organizer = await prisma.eventOrganizer.findUnique({
    where: { id: selected },
    select: { id: true, clubId: true, ownerUserId: true },
  });

  if (!organizer) {
    throw new EventAuthError(403, 'Forbidden');
  }

  const institutionId = session.user.institutionId ?? null;
  if (session.user.role === 'SUPER_ADMIN') {
    // Branch 1 — platform super admin: every organizer.
  } else if (institutionId) {
    // Branch 2 — institution session: the club ACL (unchanged).
    if (organizer.clubId !== institutionId) {
      throw new EventAuthError(403, 'Forbidden');
    }
  } else if (session.user.role === 'ADMIN') {
    // Branch 3 — organizer account: only the organizers it owns.
    if (organizer.ownerUserId !== session.user.id) {
      throw new EventAuthError(403, 'Forbidden');
    }
  }
  // No institution and no ADMIN/SUPER_ADMIN role: a platform-level session —
  // the historical "may manage any organizer" behavior (real sessions always
  // carry a role, so this arm is unreachable outside mocks).

  return { kind: 'organizer', organizerId: organizer.id };
}

/**
 * Staff context for operational routes (door / cash / cantina).
 * 404 gate off -> 401 no valid staff session -> 403 wrong event or role.
 *
 * The session payload must match the route's event on every request; a session
 * issued for event A can never address event B.
 *
 * FALLBACK BOUND: an assignment with an explicit `validTo` is bounded by that
 * window (the operator's choice wins). With NO explicit window, the session
 * dies at the earlier of the PIN expiry (`pinExpiresAt`) and the event's end
 * (`event.endsAt`) — otherwise only the token's own TTL would bound it.
 */
export async function requireEventStaff(
  request: NextRequest,
  eventId: string,
  requiredRole?: EventStaffRoleValue
): Promise<EventStaffContext> {
  await requireEventGate();

  const token =
    request.cookies.get(EVENT_STAFF_SESSION_COOKIE)?.value ??
    (await cookies()).get(EVENT_STAFF_SESSION_COOKIE)?.value;

  const context = verifyEventStaffSession(token);
  if (!context) {
    throw new EventAuthError(401, 'Not authenticated');
  }

  if (context.eventId !== eventId) {
    throw new EventAuthError(403, 'Forbidden for this event');
  }

  // Revalidate against the `EventStaff` row on EVERY request (spec STA-3):
  // revocation is a row change, so a live token must die when the assignment
  // does — deactivation, expiry of the validity window, or a changed event/role
  // all invalidate an otherwise well-formed session.
  const staff = await prisma.eventStaff.findUnique({
    where: { id: context.staffId },
    select: {
      id: true,
      eventId: true,
      role: true,
      active: true,
      validFrom: true,
      validTo: true,
      pinExpiresAt: true,
      event: { select: { endsAt: true } },
    },
  });

  if (!staff || staff.eventId !== context.eventId) {
    throw new EventAuthError(401, 'Not authenticated');
  }

  const now = Date.now();
  if (!staff.active) {
    throw new EventAuthError(403, 'Forbidden for this role');
  }
  if (staff.validFrom && now < staff.validFrom.getTime()) {
    throw new EventAuthError(403, 'Forbidden for this role');
  }
  if (staff.validTo && now > staff.validTo.getTime()) {
    throw new EventAuthError(403, 'Forbidden for this role');
  }
  if (!staff.validTo && (now > staff.pinExpiresAt.getTime() || now > staff.event.endsAt.getTime())) {
    throw new EventAuthError(403, 'Forbidden for this role');
  }
  if (staff.role !== context.role) {
    throw new EventAuthError(403, 'Forbidden for this role');
  }

  if (requiredRole && context.role !== requiredRole) {
    throw new EventAuthError(403, 'Forbidden for this role');
  }

  return context;
}
