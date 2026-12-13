import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Tasks 3.1 + 3.2 (specs `event-pricing` + `event-management` "Quote endpoint
 * mirrors the contract endpoint"; design D2/D5/D6/D8) — the zod quote schema
 * and `GET/PUT /api/eventos/[id]/quote`, unit layer (mocked Prisma).
 *
 * The mocks behave like the database: every read honors its `where` clause
 * (`eventId`, `quoteId`), the replace-all write is replayed against the
 * in-memory rows, and the fixture ALWAYS carries a second event's quote (the
 * `foreignNoise` precedent) — so a missing scope filter or a leftover line
 * would visibly leak into the assertions. Testing is fully fictional: no
 * credentials, no gateway, no money movement.
 */
const { mockPrisma, mockGetServerSession, mockCookies } = vi.hoisted(() => ({
  mockPrisma: {
    siteConfig: { findFirst: vi.fn() },
    eventOrganizer: { findUnique: vi.fn() },
    event: { findUnique: vi.fn() },
    eventQuote: { findUnique: vi.fn(), upsert: vi.fn() },
    eventQuoteLine: { deleteMany: vi.fn(), createMany: vi.fn() },
    eventSettlement: { findUnique: vi.fn(), create: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
  mockGetServerSession: vi.fn(),
  mockCookies: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('next-auth', () => ({ getServerSession: mockGetServerSession }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('next/headers', () => ({ cookies: mockCookies }));

import { GET as getQuote, PUT as putQuote } from '@/app/api/eventos/[id]/quote/route';
import { QuoteUpsertSchema } from '@/types/eventos';
import { EVENT_QUOTE_PRICING_KEY } from '@/lib/eventos/gate-row';

const EVENT_ID = 'e1';
const FOREIGN_EVENT_ID = 'e2';
const ORGANIZER_ID = 'org-1';

const FOREIGN_QUOTE_ID = 'q-foreign';
const FOREIGN_LINE_UNIT_AMOUNT = 999999999;

interface StoredLine {
  id: string;
  quoteId: string;
  kind: string;
  description: string;
  quantity: number;
  unitAmount: number;
  createdAt: Date;
}

interface StoredQuote {
  id: string;
  eventId: string;
  createdAt: Date;
  updatedAt: Date;
  lines: StoredLine[];
}

let quotes: StoredQuote[] = [];
let lineSeq = 0;
let quoteSeq = 0;

/** Foreign noise present in EVERY test: only an unscoped read/write sees it. */
function foreignNoise(): StoredQuote[] {
  return [
    {
      id: FOREIGN_QUOTE_ID,
      eventId: FOREIGN_EVENT_ID,
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
      updatedAt: new Date('2026-12-01T10:00:00.000Z'),
      lines: [
        {
          id: 'l-foreign',
          quoteId: FOREIGN_QUOTE_ID,
          kind: 'EQUIPMENT',
          description: 'foreign equipment',
          quantity: 3,
          unitAmount: FOREIGN_LINE_UNIT_AMOUNT,
          createdAt: new Date('2026-12-01T10:00:00.000Z'),
        },
      ],
    },
  ];
}

function seedQuote(
  eventId: string,
  lines: Array<{ kind: string; quantity: number; unitAmount: number; createdAt?: Date }>
): StoredQuote {
  const id = `q-${++quoteSeq}`;
  const quote: StoredQuote = {
    id,
    eventId,
    createdAt: new Date('2026-12-01T09:00:00.000Z'),
    updatedAt: new Date('2026-12-01T09:00:00.000Z'),
    lines: [],
  };
  for (const line of lines) {
    quote.lines.push({
      id: `l-${++lineSeq}`,
      quoteId: id,
      kind: line.kind,
      description: '',
      quantity: line.quantity,
      unitAmount: line.unitAmount,
      createdAt: line.createdAt ?? new Date('2026-12-01T09:00:00.000Z'),
    });
  }
  quotes.push(quote);
  return quote;
}

/**
 * DB-like reads/writes: each mock applies the same filters (and the same
 * ordering) the real query would, so the fixture rows are the assertions'
 * source of truth.
 */
function installQuoteDb(): void {
  mockPrisma.eventQuote.findUnique.mockImplementation(
    async (args: {
      where: { eventId: string };
      include?: { lines?: { orderBy?: unknown } };
    }) => {
      const quote = quotes.find((row) => row.eventId === args.where.eventId);
      if (!quote) return null;
      const lines = [...quote.lines];
      // Honor the requested deterministic order (createdAt, then id): an
      // unsorted read would return insertion order instead.
      if (args.include?.lines?.orderBy) {
        lines.sort(
          (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)
        );
      }
      return { ...quote, lines };
    }
  );

  mockPrisma.eventQuote.upsert.mockImplementation(
    async (args: { where: { eventId: string }; create: { eventId: string } }) => {
      const existing = quotes.find((row) => row.eventId === args.where.eventId);
      if (existing) return { id: existing.id, eventId: existing.eventId };
      const created = seedQuote(args.create.eventId, []);
      return { id: created.id, eventId: created.eventId };
    }
  );

  mockPrisma.eventQuoteLine.deleteMany.mockImplementation(
    async (args: { where: { quoteId: string } }) => {
      let count = 0;
      for (const quote of quotes) {
        const before = quote.lines.length;
        quote.lines = quote.lines.filter((line) => line.quoteId !== args.where.quoteId);
        count += before - quote.lines.length;
      }
      return { count };
    }
  );

  mockPrisma.eventQuoteLine.createMany.mockImplementation(
    async (args: {
      data: Array<{
        quoteId: string;
        kind: string;
        description: string;
        quantity: number;
        unitAmount: number;
      }>;
    }) => {
      for (const row of args.data) {
        const quote = quotes.find((candidate) => candidate.id === row.quoteId);
        if (!quote) continue;
        quote.lines.push({
          id: `l-${++lineSeq}`,
          quoteId: row.quoteId,
          kind: row.kind,
          description: row.description,
          quantity: row.quantity,
          unitAmount: row.unitAmount,
          createdAt: new Date('2026-12-02T00:00:00.000Z'),
        });
      }
      return { count: args.data.length };
    }
  );
}

// ---------------------------------------------------------------------------
// Request / guard harness (same shape as the contract-route tests)
// ---------------------------------------------------------------------------
function request(opts: { query?: Record<string, string>; body?: unknown } = {}): NextRequest {
  const url = new URL(`http://localhost/api/eventos/${EVENT_ID}/quote`);
  for (const [key, value] of Object.entries({
    organizerId: ORGANIZER_ID,
    ...(opts.query ?? {}),
  })) {
    url.searchParams.set(key, value);
  }
  return {
    cookies: { get: () => undefined },
    nextUrl: url,
    json: async () => opts.body ?? {},
  } as unknown as NextRequest;
}

function withParams(id: string) {
  return { params: Promise.resolve({ id }) };
}

/**
 * The events gate (`events_enabled`) is ON for every test, while the pricing
 * flag stays OFF (absent row = OFF, design D4): `siteConfig.findFirst` is
 * shared by the guard's gate read, so the mock dispatches per `where.key`
 * and lets a test pin which keys were read.
 */
function gateOn(): void {
  mockPrisma.siteConfig.findFirst.mockImplementation(
    async (args: { where?: { key?: string } }) =>
      args?.where?.key === EVENT_QUOTE_PRICING_KEY ? null : { value: 'true' }
  );
}

/** Puts the guard past gate + session + ownership for the route event. */
function owns(status: string, organizerId = ORGANIZER_ID): void {
  mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: ORGANIZER_ID, clubId: null });
  mockPrisma.event.findUnique.mockResolvedValue({ id: EVENT_ID, organizerId, status });
}

const VALID_BODY = {
  lines: [
    { kind: 'TICKETING_BASE', unitAmount: 30000 },
    { kind: 'TICKETING_PER_TICKET', quantity: 99, unitAmount: 1500.5 },
    { kind: 'POS_USER', quantity: 2, unitAmount: 20000 },
    {
      kind: 'EQUIPMENT',
      quantity: 3,
      unitAmount: 15000,
      description: 'Tiqueadoras con conectividad',
    },
  ],
};

function ownQuote(): StoredQuote {
  const quote = quotes.find((row) => row.eventId === EVENT_ID);
  if (!quote) throw new Error('fixture is missing the event quote');
  return quote;
}

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    // `$transaction`/`$queryRaw` are bare `vi.fn()`s, not delegate objects.
    if (typeof model !== 'object' || model === null) continue;
    for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  (mockPrisma.$transaction as ReturnType<typeof vi.fn>).mockReset();
  (mockPrisma.$queryRaw as ReturnType<typeof vi.fn>).mockReset();
  mockGetServerSession.mockReset();
  mockCookies.mockReset();
  mockCookies.mockResolvedValue({ get: () => undefined });
  mockGetServerSession.mockResolvedValue({
    user: { id: 'admin-1', institutionId: null },
  });

  quotes = foreignNoise();
  lineSeq = 0;
  quoteSeq = 0;
  gateOn();
  installQuoteDb();
  mockPrisma.eventOrganizer.findUnique.mockResolvedValue({ id: ORGANIZER_ID, clubId: null });
  // Interactive transaction that commits on a normal return: the route's
  // replace-all runs against the in-memory rows through the SAME client.
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma)
  );

  process.env.NEXTAUTH_SECRET = 'unit-test-secret';
});

// ---------------------------------------------------------------------------
// 3.1 — the zod quote schema (spec event-pricing, design D2)
// ---------------------------------------------------------------------------
describe('3.1 QuoteUpsertSchema (spec event-pricing, design D2)', () => {
  it('accepts only the four line kinds — CONNECTIVITY is rejected with a Spanish detail', () => {
    const parsed = QuoteUpsertSchema.safeParse({
      lines: [{ kind: 'CONNECTIVITY', quantity: 1, unitAmount: 100 }],
    });

    if (parsed.success) throw new Error('expected an unknown kind to be rejected');
    expect(parsed.error.issues[0].path).toEqual(['lines', 0, 'kind']);
    expect(parsed.error.issues[0].message).toBe('Tipo de línea inválido');
  });

  it('forces TICKETING_BASE quantity to 1: omitted is stored as 1, 2 is rejected', () => {
    const omitted = QuoteUpsertSchema.safeParse({
      lines: [{ kind: 'TICKETING_BASE', unitAmount: 30000 }],
    });
    if (!omitted.success) throw new Error('expected an omitted base quantity to be accepted');
    expect(omitted.data.lines[0].quantity).toBe(1);

    const two = QuoteUpsertSchema.safeParse({
      lines: [{ kind: 'TICKETING_BASE', quantity: 2, unitAmount: 30000 }],
    });
    if (two.success) throw new Error('expected base quantity 2 to be rejected');
    expect(two.error.issues[0].path).toEqual(['lines', 0, 'quantity']);
    expect(two.error.issues[0].message).toBe('La cantidad de TICKETING_BASE debe ser 1');
  });

  it('ignores the posted TICKETING_PER_TICKET quantity (stored as the 0 placeholder)', () => {
    const parsed = QuoteUpsertSchema.safeParse({
      lines: [{ kind: 'TICKETING_PER_TICKET', quantity: 99, unitAmount: 1500.5 }],
    });

    if (!parsed.success) throw new Error('expected the per-ticket line to be accepted');
    expect(parsed.data.lines[0].quantity).toBe(0);
  });

  it('requires POS_USER/EQUIPMENT quantities to be integers >= 1 (Spanish detail)', () => {
    const missing = QuoteUpsertSchema.safeParse({
      lines: [{ kind: 'POS_USER', unitAmount: 20000 }],
    });
    if (missing.success) throw new Error('expected a missing quantity to be rejected');
    expect(missing.error.issues[0].message).toBe(
      'quantity es obligatoria para este tipo de línea'
    );

    const zero = QuoteUpsertSchema.safeParse({
      lines: [{ kind: 'EQUIPMENT', quantity: 0, unitAmount: 15000 }],
    });
    if (zero.success) throw new Error('expected quantity 0 to be rejected');
    expect(zero.error.issues[0].message).toBe('quantity debe ser al menos 1');

    const fractional = QuoteUpsertSchema.safeParse({
      lines: [{ kind: 'EQUIPMENT', quantity: 2.5, unitAmount: 15000 }],
    });
    if (fractional.success) throw new Error('expected a fractional quantity to be rejected');
    expect(fractional.error.issues[0].message).toBe(
      'La cantidad debe ser un número entero'
    );
  });

  it('requires unitAmount to be present and non-negative (Spanish detail)', () => {
    const missing = QuoteUpsertSchema.safeParse({
      lines: [{ kind: 'POS_USER', quantity: 1 }],
    });
    if (missing.success) throw new Error('expected a missing unitAmount to be rejected');
    expect(missing.error.issues[0].message).toBe('unitAmount es obligatoria');

    const negative = QuoteUpsertSchema.safeParse({
      lines: [{ kind: 'POS_USER', quantity: 1, unitAmount: -50 }],
    });
    if (negative.success) throw new Error('expected a negative unitAmount to be rejected');
    expect(negative.error.issues[0].path).toEqual(['lines', 0, 'unitAmount']);
    expect(negative.error.issues[0].message).toBe('unitAmount no puede ser negativo');
  });

  it('requires at least one line', () => {
    const parsed = QuoteUpsertSchema.safeParse({ lines: [] });

    if (parsed.success) throw new Error('expected an empty line set to be rejected');
    expect(parsed.error.issues[0].path).toEqual(['lines']);
    expect(parsed.error.issues[0].message).toBe(
      'El presupuesto debe tener al menos una línea'
    );
  });

  it('strips posted totals at the root and on every line', () => {
    const parsed = QuoteUpsertSchema.safeParse({
      total: 999999,
      lines: [
        { kind: 'TICKETING_BASE', unitAmount: 30000, total: 30000, lineTotal: 30000 },
      ],
    });

    if (!parsed.success) throw new Error('expected posted totals to be stripped, not fatal');
    expect(Object.keys(parsed.data)).toEqual(['lines']);
    expect(Object.keys(parsed.data.lines[0])).not.toContain('total');
    expect(Object.keys(parsed.data.lines[0])).not.toContain('lineTotal');
    expect(parsed.data.lines[0].unitAmount).toBe(30000);
  });

  it('accepts a zero-amount line (free services are legal)', () => {
    const parsed = QuoteUpsertSchema.safeParse({
      lines: [{ kind: 'TICKETING_BASE', unitAmount: 0 }],
    });

    if (!parsed.success) throw new Error('expected a zero-amount line to be accepted');
    expect(parsed.data.lines[0].unitAmount).toBe(0);
  });

  it('rejects a non-object body with a Spanish detail', () => {
    const parsed = QuoteUpsertSchema.safeParse(null);

    if (parsed.success) throw new Error('expected a null body to be rejected');
    expect(parsed.error.issues[0].message).toBe('El cuerpo debe ser un objeto con lines');
  });
});

// ---------------------------------------------------------------------------
// 3.2 — route guards, mirroring the contract route (design D6)
// ---------------------------------------------------------------------------
describe('3.2 quote route guards (contract-route parity, design D6)', () => {
  it('answers 401 UNAUTHORIZED on both verbs, before any read', async () => {
    mockGetServerSession.mockResolvedValue(null);

    const read = await getQuote(request(), withParams(EVENT_ID));
    const readBody = await read.json();
    const write = await putQuote(request({ body: VALID_BODY }), withParams(EVENT_ID));
    const writeBody = await write.json();

    expect(read.status).toBe(401);
    expect(readBody.code).toBe('UNAUTHORIZED');
    expect(write.status).toBe(401);
    expect(writeBody.code).toBe('UNAUTHORIZED');
    expect(mockPrisma.event.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.eventQuote.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 403 FORBIDDEN without an organizer selection, before any read', async () => {
    const response = await putQuote(
      request({ query: { organizerId: '' }, body: VALID_BODY }),
      withParams(EVENT_ID)
    );
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.code).toBe('FORBIDDEN');
    expect(mockPrisma.event.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers a plain 404 for a foreign event with no disclosure', async () => {
    owns('CLOSED', 'org-2');

    const response = await getQuote(request(), withParams(EVENT_ID));
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body).toEqual({ error: 'Not found', details: 'Not found', code: 'NOT_FOUND' });
    // The guard's failure message and the gate name never reach the client.
    expect(JSON.stringify(body)).not.toMatch(/organizer|gate|events_enabled/i);
    expect(mockPrisma.eventQuote.findUnique).not.toHaveBeenCalled();
  });

  it('PUT refuses a foreign event with a plain 404 and writes nothing', async () => {
    owns('CLOSED', 'org-2');

    const response = await putQuote(request({ body: VALID_BODY }), withParams(EVENT_ID));

    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe('NOT_FOUND');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventQuoteLine.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.eventQuoteLine.createMany).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 3.2 — GET
// ---------------------------------------------------------------------------
describe('3.2 GET /api/eventos/[id]/quote', () => {
  it('reads an absent quote as 200 { data: null } — not an error', async () => {
    owns('ON_SALE');

    const response = await getQuote(request(), withParams(EVENT_ID));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ data: null });
    expect(mockPrisma.eventQuote.findUnique).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID },
      include: { lines: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
    });
  });

  it('returns only this event’s lines, in deterministic createdAt, id order', async () => {
    owns('ON_SALE');
    seedQuote(EVENT_ID, [
      {
        kind: 'TICKETING_BASE',
        quantity: 1,
        unitAmount: 30000,
        createdAt: new Date('2026-12-02T00:00:00.000Z'),
      },
      {
        kind: 'POS_USER',
        quantity: 2,
        unitAmount: 20000,
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
      },
    ]);

    const response = await getQuote(request(), withParams(EVENT_ID));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.eventId).toBe(EVENT_ID);
    // Inserted first, but with a later createdAt: the requested order wins.
    expect(body.data.lines.map((line: { kind: string }) => line.kind)).toEqual([
      'POS_USER',
      'TICKETING_BASE',
    ]);
    // The second event's quote never leaks into this read (foreignNoise).
    expect(JSON.stringify(body)).not.toContain(String(FOREIGN_LINE_UNIT_AMOUNT));
    expect(body.data.lines).toHaveLength(2);
  });

  it('never touches EventSettlement rows', async () => {
    owns('CLOSED');
    seedQuote(EVENT_ID, [{ kind: 'TICKETING_BASE', quantity: 1, unitAmount: 30000 }]);

    const response = await getQuote(request(), withParams(EVENT_ID));

    expect(response.status).toBe(200);
    expect(mockPrisma.eventSettlement.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.eventSettlement.create).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 3.2 — PUT
// ---------------------------------------------------------------------------
describe('3.2 PUT /api/eventos/[id]/quote', () => {
  it('rejects TICKETING_BASE quantity 2 with 400 VALIDATION_ERROR and writes nothing', async () => {
    owns('CLOSED');

    const response = await putQuote(
      request({ body: { lines: [{ kind: 'TICKETING_BASE', quantity: 2, unitAmount: 30000 }] } }),
      withParams(EVENT_ID)
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.details).toBe('lines.0.quantity: La cantidad de TICKETING_BASE debe ser 1');
    // Rejected BEFORE the transaction: no lock, no quote row, no line write.
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventQuote.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.eventQuoteLine.createMany).not.toHaveBeenCalled();
    expect(quotes).toHaveLength(1); // only the foreign fixture quote exists
  });

  it('stores the posted base quantity as 1 and the per-ticket quantity as 0', async () => {
    owns('CLOSED');

    const response = await putQuote(request({ body: VALID_BODY }), withParams(EVENT_ID));
    const body = await response.json();

    expect(response.status).toBe(200);
    const stored = ownQuote().lines;
    expect(stored).toHaveLength(4);
    expect(stored.find((line) => line.kind === 'TICKETING_BASE')?.quantity).toBe(1);
    expect(stored.find((line) => line.kind === 'TICKETING_PER_TICKET')?.quantity).toBe(0);
    expect(body.data.lines).toHaveLength(4);
    expect(body.data.lines.map((line: { quantity: number }) => line.quantity)).toEqual([
      1, 0, 2, 3,
    ]);
  });

  it('never stores nor echoes a client-posted total', async () => {
    owns('CLOSED');

    const response = await putQuote(
      request({
        body: {
          total: 999999,
          lines: [
            { kind: 'TICKETING_BASE', unitAmount: 30000, total: 30000, lineTotal: 30000 },
          ],
        },
      }),
      withParams(EVENT_ID)
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    // Response: no total anywhere, only the stored quantity x unitAmount inputs.
    expect(JSON.stringify(body)).not.toContain('total');
    expect(body.data.lines[0].unitAmount).toBe(30000);

    // Stored rows: the same four columns, nothing else.
    const created = mockPrisma.eventQuoteLine.createMany.mock.calls[0][0].data[0];
    expect(created).not.toHaveProperty('total');
    expect(created).not.toHaveProperty('lineTotal');
    const storedKeys = Object.keys(ownQuote().lines[0]);
    expect(storedKeys).not.toContain('total');
    expect(storedKeys).not.toContain('lineTotal');
    expect(ownQuote().lines[0].unitAmount).toBe(30000);
  });

  it('answers 409 QUOTE_LOCKED once SETTLED, with the quote unchanged (D8 text)', async () => {
    const seed = seedQuote(EVENT_ID, [
      { kind: 'TICKETING_BASE', quantity: 1, unitAmount: 30000 },
      { kind: 'POS_USER', quantity: 2, unitAmount: 20000 },
    ]);
    owns('SETTLED');

    const response = await putQuote(
      request({ body: { lines: [{ kind: 'TICKETING_BASE', unitAmount: 1 }] } }),
      withParams(EVENT_ID)
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.error).toBe('Presupuesto bloqueado');
    expect(body.details).toBe(
      'El presupuesto no puede modificarse porque el evento ya está liquidado'
    );
    expect(body.code).toBe('QUOTE_LOCKED');
    // Nothing written: no transaction, no replacement, the stored lines stand.
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.eventQuoteLine.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.eventQuoteLine.createMany).not.toHaveBeenCalled();
    expect(quotes.find((quote) => quote.id === seed.id)?.lines).toHaveLength(2);
    expect(mockPrisma.eventSettlement.create).not.toHaveBeenCalled();
  });

  // PRG-6 / SET-9 regression (verify finding F-1): the guard read happens
  // BEFORE the row lock, so a concurrent settlement can settle the event in
  // between. The PUT must re-read the status UNDER the lock and answer
  // QUOTE_LOCKED, writing nothing.
  it('answers 409 QUOTE_LOCKED when the event settles under the row lock', async () => {
    const seed = seedQuote(EVENT_ID, [
      { kind: 'TICKETING_BASE', quantity: 1, unitAmount: 30000 },
    ]);
    owns('CLOSED');
    // Call #1 (guard): CLOSED. Call #2 (post-lock re-read): SETTLED.
    (mockPrisma.event.findUnique as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ id: EVENT_ID, organizerId: ORGANIZER_ID, status: 'CLOSED' })
      .mockResolvedValueOnce({ id: EVENT_ID, organizerId: ORGANIZER_ID, status: 'SETTLED' });

    const response = await putQuote(
      request({ body: { lines: [{ kind: 'TICKETING_BASE', unitAmount: 1 }] } }),
      withParams(EVENT_ID)
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('QUOTE_LOCKED');
    expect(body.error).toBe('Presupuesto bloqueado');
    // The lock WAS taken first, then the status re-read aborted the write.
    expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(mockPrisma.eventQuote.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.eventQuoteLine.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.eventQuoteLine.createMany).not.toHaveBeenCalled();
    expect(quotes.find((quote) => quote.id === seed.id)?.lines).toHaveLength(1);
  });

  it('succeeds while CLOSED — the quote is finalized before running settlement', async () => {
    owns('CLOSED');

    const response = await putQuote(request({ body: VALID_BODY }), withParams(EVENT_ID));

    expect(response.status).toBe(200);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    // The endpoint computes and writes NO settlement data in either flag state.
    expect(mockPrisma.eventSettlement.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.eventSettlement.create).not.toHaveBeenCalled();
  });

  it('re-save keeps exactly one quote row holding only the posted lines', async () => {
    seedQuote(EVENT_ID, [
      { kind: 'TICKETING_BASE', quantity: 1, unitAmount: 30000 },
      { kind: 'POS_USER', quantity: 2, unitAmount: 20000 },
    ]);
    owns('CLOSED');

    const response = await putQuote(
      request({ body: { lines: [{ kind: 'EQUIPMENT', quantity: 1, unitAmount: 15000 }] } }),
      withParams(EVENT_ID)
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    const eventQuotes = quotes.filter((quote) => quote.eventId === EVENT_ID);
    expect(eventQuotes).toHaveLength(1); // eventId @unique: never a second row
    expect(eventQuotes[0].lines).toHaveLength(1);
    expect(eventQuotes[0].lines[0].kind).toBe('EQUIPMENT');
    expect(eventQuotes[0].lines[0].unitAmount).toBe(15000);
    expect(body.data.lines).toHaveLength(1);
    expect(mockPrisma.eventQuoteLine.deleteMany).toHaveBeenCalledWith({
      where: { quoteId: eventQuotes[0].id },
    });
    expect(mockPrisma.eventQuote.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: EVENT_ID } })
    );
  });

  it('never crosses into the second event’s quote (PUT, foreignNoise)', async () => {
    seedQuote(EVENT_ID, [{ kind: 'TICKETING_BASE', quantity: 1, unitAmount: 30000 }]);
    owns('CLOSED');

    const response = await putQuote(
      request({ body: { lines: [{ kind: 'POS_USER', quantity: 1, unitAmount: 5000 }] } }),
      withParams(EVENT_ID)
    );

    expect(response.status).toBe(200);
    const foreign = quotes.find((quote) => quote.eventId === FOREIGN_EVENT_ID);
    expect(foreign?.lines).toHaveLength(1);
    expect(foreign?.lines[0].unitAmount).toBe(FOREIGN_LINE_UNIT_AMOUNT);
    // The replacement was scoped to THIS event's quote id only.
    const deletedQuoteIds = mockPrisma.eventQuoteLine.deleteMany.mock.calls.map(
      (call) => (call[0] as { where: { quoteId: string } }).where.quoteId
    );
    expect(deletedQuoteIds).toEqual([ownQuote().id]);
    expect(deletedQuoteIds).not.toContain(FOREIGN_QUOTE_ID);
    // And the read-back used this event's id.
    expect(mockPrisma.eventQuote.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: EVENT_ID } })
    );
  });

  it('is live while the pricing flag is OFF (pre-entry) and never reads the flag', async () => {
    owns('ON_SALE');
    // `gateOn()` already answers the pricing key with `null` = absent = OFF.

    const response = await putQuote(request({ body: VALID_BODY }), withParams(EVENT_ID));

    expect(response.status).toBe(200);
    const pricingReads = mockPrisma.siteConfig.findFirst.mock.calls.filter(
      (call) => (call[0] as { where?: { key?: string } }).where?.key === EVENT_QUOTE_PRICING_KEY
    );
    expect(pricingReads).toHaveLength(0);
    // Only the guard's `events_enabled` gate was read, exactly once.
    const gateReads = mockPrisma.siteConfig.findFirst.mock.calls.filter(
      (call) => (call[0] as { where?: { key?: string } }).where?.key === 'events_enabled'
    );
    expect(gateReads).toHaveLength(1);
  });

  it('issues the D5 event-row lock FIRST — before the quote row is touched', async () => {
    seedQuote(EVENT_ID, [{ kind: 'TICKETING_BASE', quantity: 1, unitAmount: 30000 }]);
    owns('CLOSED');

    const response = await putQuote(
      request({ body: { lines: [{ kind: 'POS_USER', quantity: 1, unitAmount: 5000 }] } }),
      withParams(EVENT_ID)
    );
    expect(response.status).toBe(200);

    // Exactly one lock, carrying the raw `FOR UPDATE` statement for THIS event.
    expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = mockPrisma.$queryRaw.mock.calls[0] as [
      TemplateStringsArray,
      string,
    ];
    const sql = strings.join('?');
    expect(sql).toContain('SELECT id FROM "Event" WHERE id =');
    expect(sql).toContain('FOR UPDATE');
    expect(values).toEqual([EVENT_ID]);

    // Ordering: the lock is the FIRST statement inside the transaction.
    const lockOrder = mockPrisma.$queryRaw.mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(mockPrisma.eventQuote.upsert.mock.invocationCallOrder[0]);
    expect(lockOrder).toBeLessThan(
      mockPrisma.eventQuoteLine.deleteMany.mock.invocationCallOrder[0]
    );
    expect(lockOrder).toBeLessThan(
      mockPrisma.eventQuoteLine.createMany.mock.invocationCallOrder[0]
    );
    expect(lockOrder).toBeLessThan(mockPrisma.eventQuote.findUnique.mock.invocationCallOrder[0]);
  });
});
