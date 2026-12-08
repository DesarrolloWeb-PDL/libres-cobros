import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { startPostgresHarness, type PostgresHarness } from '../helpers/pglite-prisma';
import { POST as redeem } from '@/app/api/event-staff/redemptions/route';
import { createEventStaffSession, EVENT_STAFF_SESSION_COOKIE } from '@/lib/eventos/guard';
import { signTicketToken } from '@/lib/eventos/qr';
import { ensureEventsGateRow, EVENTS_ENABLED_KEY } from '@/lib/eventos/gate-row';

/**
 * Task 4.6 — integration against REAL Postgres (design D3).
 *
 * A mocked Prisma cannot prove that `@@unique([token, kind])` rejects a
 * duplicate insert: the mock answers whatever the test tells it. These tests
 * therefore run the actual route (and the actual insert) against a PGlite
 * Postgres with the repo's migrations applied — see `tests/helpers/pglite-prisma.ts`.
 *
 * SKIPPED BY DEFAULT (the harness boots a database, so it must not slow or
 * destabilize the default suite). Enable explicitly:
 *
 *   # PowerShell
 *   $env:EVENTS_PG_TESTS='1'; node_modules\.bin\vitest.cmd run tests/integration/eventos-redemption.test.ts
 *   # sh
 *   EVENTS_PG_TESTS=1 node_modules/.bin/vitest run tests/integration/eventos-redemption.test.ts
 *
 * HONESTY NOTE ON "SIMULTANEITY": PGlite is a single Postgres backend; the
 * socket server queues protocol messages and serializes open transactions.
 * The concurrent test below proves the OUTCOME semantics the spec requires
 * (exactly one scan commits, the other fails on the real constraint), not
 * literal multi-process simultaneity — that needs a multi-connection server.
 */

const ENABLED = process.env.EVENTS_PG_TESTS === '1';

let harness: PostgresHarness | null = null;
let fixture: { eventId: string; staffId: string } | null = null;
let ticketSeq = 0;

function db(): PrismaClient {
  if (!harness) throw new Error('Postgres harness not started');
  return harness.prisma;
}

function fx(): { eventId: string; staffId: string } {
  if (!fixture) throw new Error('Fixture not seeded');
  return fixture;
}

/** Mints a fresh issued ticket (type -> order -> ticket -> signed QR token). */
async function issueTicket(): Promise<string> {
  ticketSeq += 1;
  const { eventId } = fx();
  const prisma = db();

  const ticketType = await prisma.eventTicketType.create({
    data: { eventId, name: `Type ${ticketSeq}`, kind: 'GENERAL', price: 1000, remaining: 10 },
  });
  const order = await prisma.eventOrder.create({
    data: {
      eventId,
      idempotencyKey: `integration-${ticketSeq}-${Date.now()}`,
      status: 'PAID',
      total: 1000,
    },
  });
  const ticket = await prisma.eventTicket.create({
    data: {
      eventId,
      orderId: order.id,
      ticketTypeId: ticketType.id,
      qrToken: `placeholder-${ticketSeq}`,
    },
  });
  const token = signTicketToken({
    ticketId: ticket.id,
    eventId,
    nonce: `integration-${ticketSeq}`,
  });
  await prisma.eventTicket.update({ where: { id: ticket.id }, data: { qrToken: token } });
  return token;
}

function doorRequest(token: string): NextRequest {
  const { eventId, staffId } = fx();
  const session = createEventStaffSession({
    kind: 'staff',
    staffId,
    eventId,
    role: 'PUERTA',
  });
  return {
    cookies: {
      get: (name: string) =>
        name === EVENT_STAFF_SESSION_COOKIE ? { value: session } : undefined,
    },
    json: async () => ({ eventId, token }),
  } as unknown as NextRequest;
}

async function countRedemptions(token: string): Promise<number> {
  return db().eventRedemption.count({ where: { token } });
}

const suite = describe.skipIf(!ENABLED);

suite('task 4.6 — door redemption against a real Postgres constraint', () => {
  // Captured so the suite leaves no trace: DATABASE_URL is rewritten to point
  // at the ephemeral harness, and NEXTAUTH_SECRET to a test value. Vitest
  // isolates per file today, but a future pool/isolate change would otherwise
  // hand the next test a dead socket with no clue why.
  let originalDatabaseUrl: string | undefined;
  let originalNextauthSecret: string | undefined;

  beforeAll(async () => {
    if (!ENABLED) return;
    originalDatabaseUrl = process.env.DATABASE_URL;
    originalNextauthSecret = process.env.NEXTAUTH_SECRET;
    process.env.NEXTAUTH_SECRET = 'integration-secret';

    harness = await startPostgresHarness();
    // `@/lib/db` reads DATABASE_URL lazily, so setting it here — before any
    // route call — binds the app's Prisma client to the harness socket.
    process.env.DATABASE_URL = harness.connectionString;

    const prisma = harness.prisma;
    await ensureEventsGateRow(prisma);
    await prisma.siteConfig.updateMany({
      where: { clubId: null, key: EVENTS_ENABLED_KEY },
      data: { value: 'true' },
    });

    const organizer = await prisma.eventOrganizer.create({
      data: { name: 'Integration Organizer' },
    });
    const event = await prisma.event.create({
      data: {
        organizerId: organizer.id,
        name: 'Integration Event',
        slug: `integration-${Date.now()}`,
        startsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
        endsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        status: 'ON_SALE',
        redeemOpensAt: new Date(Date.now() - 60 * 60 * 1000),
        redeemClosesAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    const staff = await prisma.eventStaff.create({
      data: {
        eventId: event.id,
        name: 'Door Staff',
        role: 'PUERTA',
        pinHash: 'not-used-by-this-suite',
        pinExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });

    fixture = { eventId: event.id, staffId: staff.id };
  }, 180_000);

  afterAll(async () => {
    if (harness) {
      await harness.stop();
      harness = null;
      fixture = null;
    }

    // Restore whatever the process had before this suite rewrote it.
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
    if (originalNextauthSecret === undefined) {
      delete process.env.NEXTAUTH_SECRET;
    } else {
      process.env.NEXTAUTH_SECRET = originalNextauthSecret;
    }
  });

  it('first scan commits and the redemption row exists', async () => {
    const token = await issueTicket();

    const response = await redeem(doorRequest(token));

    expect(response.status).toBe(200);
    expect(await countRedemptions(token)).toBe(1);

    const body = await response.json();
    expect(body.data.ticketId).toBeTruthy();
    expect(body.data.kind).toBe('ENTRY');
    // No buyer PII anywhere in the operator-facing payload (D6/TIC-4).
    expect(JSON.stringify(body)).not.toMatch(/buyer|@|integration-\d+/i);
  }, 30_000);

  it('second scan fails on the REAL constraint (P2002) with no second row', async () => {
    const token = await issueTicket();
    expect((await redeem(doorRequest(token))).status).toBe(200);

    const second = await redeem(doorRequest(token));

    // The route's only path to this code is the P2002 catch — there is no
    // application-level "already redeemed" pre-check (design D3).
    expect(second.status).toBe(409);
    expect((await second.json()).code).toBe('ALREADY_REDEEMED');
    expect(await countRedemptions(token)).toBe(1); // rollback left nothing

    // Belt and braces: the raw insert the route performs is rejected by the
    // constraint itself, with Prisma's P2002, and still writes no row.
    await expect(
      db().eventRedemption.create({
        data: { token, kind: 'ENTRY', eventId: fx().eventId, staffId: fx().staffId },
      })
    ).rejects.toMatchObject({ code: 'P2002' });
    expect(await countRedemptions(token)).toBe(1);
  }, 30_000);

  it('two concurrent scans: exactly one commits, the other hits the constraint', async () => {
    const token = await issueTicket();

    const [first, second] = await Promise.all([
      redeem(doorRequest(token)),
      redeem(doorRequest(token)),
    ]);

    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect(await countRedemptions(token)).toBe(1);
  }, 30_000);

  it('retry after a rolled-back transaction succeeds (no row left behind)', async () => {
    const token = await issueTicket();

    // A redemption transaction that rolls back must leave NOTHING behind.
    await expect(
      db().$transaction(async (tx) => {
        await tx.eventRedemption.create({
          data: { token, kind: 'ENTRY', eventId: fx().eventId, staffId: fx().staffId },
        });
        throw new Error('forced rollback');
      })
    ).rejects.toThrow('forced rollback');
    expect(await countRedemptions(token)).toBe(0);

    // Spec scenario "Retry after failed transaction is safe": the same token
    // scans cleanly afterwards, because no redemption row exists.
    const retry = await redeem(doorRequest(token));
    expect(retry.status).toBe(200);
    expect(await countRedemptions(token)).toBe(1);
  }, 30_000);

  it('ENTRY does not satisfy DELIVERY for the same token (kinds are independent)', async () => {
    const token = await issueTicket();
    expect((await redeem(doorRequest(token))).status).toBe(200);

    // Same token, other kind: permitted, because the unique key is per kind
    // (event-cantina "Same token, different kinds both allowed").
    await db().eventRedemption.create({
      data: { token, kind: 'DELIVERY', eventId: fx().eventId, staffId: fx().staffId },
    });
    expect(await countRedemptions(token)).toBe(2);

    // ...and DELIVERY is protected by the same constraint.
    await expect(
      db().eventRedemption.create({
        data: { token, kind: 'DELIVERY', eventId: fx().eventId, staffId: fx().staffId },
      })
    ).rejects.toMatchObject({ code: 'P2002' });
    expect(await countRedemptions(token)).toBe(2);
  }, 30_000);
});
