import { describe, it, expect, vi } from 'vitest';
import { Prisma } from '@prisma/client';

// `@/lib/eventos/public-page` (price serialization for the buy flow) imports
// Prisma and the gate at module load — mocked exactly like
// `eventos-public-page.test.ts`.
vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/eventos/gate', () => ({ isEventsEnabled: vi.fn() }));

// The REAL schema of the checkout API: the body this UI builds must parse
// against it field-for-field (task 4.10 / spec TIC-3).
import { CheckoutCreateSchema } from '@/types/eventos';
import { formatTicketPrice } from '@/lib/eventos/public-page';
import {
  buildCheckoutRequest,
  createCheckoutSubmitter,
  createIdempotencyKeyStore,
  formatPriceForDisplay,
  resolveCheckoutErrorMessage,
  submitCheckout,
  type CheckoutOutcome,
} from '@/app/eventos/[slug]/checkout-request';

/** One bounded type and one uncapped/unlimited type, as the loader hands them over. */
const TICKET_TYPES = [
  { id: 'tt-1', name: 'General', maxQuantity: 4 },
  { id: 'tt-2', name: 'VIP', maxQuantity: null },
];

function requestInput(overrides: Record<string, unknown> = {}) {
  return {
    eventSlug: 'fiesta-anual',
    ticketTypes: TICKET_TYPES,
    quantities: { 'tt-1': 2, 'tt-2': 1 } as Record<string, number>,
    buyer: { name: 'Ana Pérez', email: 'ana@example.com' },
    ...overrides,
  };
}

function jsonResponse(status: number, payload: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  } as unknown as Response;
}

describe('4.10 checkout request body (spec TIC-3 / route CheckoutCreateSchema)', () => {
  it('builds a body that parses against the checkout API schema EXACTLY', () => {
    const body = buildCheckoutRequest(
      requestInput({ idempotencyKey: '11111111-2222-3333-4444-555555555555' })
    );

    expect(body).toEqual({
      event: 'fiesta-anual',
      items: [
        { ticketTypeId: 'tt-1', qty: 2 },
        { ticketTypeId: 'tt-2', qty: 1 },
      ],
      buyer: { name: 'Ana Pérez', email: 'ana@example.com' },
      idempotencyKey: '11111111-2222-3333-4444-555555555555',
    });

    const parsed = CheckoutCreateSchema.safeParse(body);
    expect(parsed.success).toBe(true);
  });

  it('carries ONLY the buyer fields the schema demands — no extra PII', () => {
    const body = buildCheckoutRequest(requestInput());

    expect(body).not.toBeNull();
    expect(Object.keys(body!.buyer ?? {})).toEqual(['name', 'email']);
    expect(body).not.toHaveProperty('buyer.phone');
    expect(body).not.toHaveProperty('gateway');
  });

  it('never puts money on the wire: the body carries quantities only', () => {
    const body = buildCheckoutRequest(requestInput());
    const serialized = JSON.stringify(body);

    expect(serialized).not.toMatch(/price|total|amount/i);
  });

  it('clamps a stale quantity to the per-order/stock bound instead of sending it', () => {
    const body = buildCheckoutRequest(requestInput({ quantities: { 'tt-1': 99, 'tt-2': 1 } }));

    expect(body!.items.find((item) => item.ticketTypeId === 'tt-1')?.qty).toBe(4);
    expect(CheckoutCreateSchema.safeParse(body).success).toBe(true);
  });

  it('drops unselected, zero, negative and sold-out lines instead of sending them', () => {
    const body = buildCheckoutRequest(
      requestInput({
        ticketTypes: [
          { id: 'tt-1', name: 'General', maxQuantity: 4 },
          { id: 'tt-2', name: 'VIP', maxQuantity: null },
          { id: 'tt-3', name: 'Agotada', maxQuantity: 0 },
        ],
        quantities: { 'tt-1': 0, 'tt-2': -3, 'tt-3': 2 },
      })
    );

    // tt-1 unselected, tt-2 negative, tt-3 sold out: nothing selectable.
    expect(body).toBeNull();
  });

  it('returns null when no line survives the bounds so no empty order is posted', () => {
    expect(buildCheckoutRequest(requestInput({ quantities: {} }))).toBeNull();
    expect(buildCheckoutRequest(requestInput({ ticketTypes: [] }))).toBeNull();
  });
});

describe('4.10 idempotency key store (route: key revives the SAME order)', () => {
  it('keeps one key per payload signature and rotates it when the payload changes', () => {
    let counter = 0;
    const store = createIdempotencyKeyStore(() => `key-${++counter}`);

    const first = store.keyFor('sig-a');
    expect(store.keyFor('sig-a')).toBe(first);
    expect(store.keyFor('sig-a')).toBe(first);

    const second = store.keyFor('sig-b');
    expect(second).not.toBe(first);
    expect(store.keyFor('sig-b')).toBe(second);
  });
});

describe('4.10 API error surfacing in Spanish (route error codes)', () => {
  it('maps every checkout error code to its Spanish buyer copy', () => {
    expect(
      resolveCheckoutErrorMessage(409, {
        error: 'Entradas no disponibles',
        details: 'Sin stock suficiente',
        code: 'TICKETS_UNAVAILABLE',
      })
    ).toBe('Entradas no disponibles.');
    expect(
      resolveCheckoutErrorMessage(409, { error: 'Evento no disponible', code: 'EVENT_NOT_ON_SALE' })
    ).toBe('El evento no está en venta.');
    expect(
      resolveCheckoutErrorMessage(409, { error: 'Venta cerrada', code: 'EVENT_SALE_CLOSED' })
    ).toBe('La venta de entradas no está abierta.');
    expect(
      resolveCheckoutErrorMessage(404, { error: 'Not found', code: 'NOT_FOUND' })
    ).toBe('El evento ya no está disponible.');
    expect(
      resolveCheckoutErrorMessage(404, { error: 'Entrada no encontrada', code: 'TICKET_TYPE_NOT_FOUND' })
    ).toBe('Tipo de entrada inválido.');
    expect(
      resolveCheckoutErrorMessage(400, { error: 'Datos inválidos', code: 'VALIDATION_ERROR' })
    ).toBe('Datos inválidos. Revisa los campos e inténtalo de nuevo.');
    expect(
      resolveCheckoutErrorMessage(400, { error: 'Límite por compra excedido', code: 'PER_ORDER_LIMIT' })
    ).toBe('Límite por compra excedido.');
    expect(
      resolveCheckoutErrorMessage(409, {
        error: 'Pago no disponible',
        code: 'GATEWAY_NOT_CONFIGURED',
      })
    ).toBe('El organizador no tiene credenciales de este medio de pago configuradas.');
    expect(
      resolveCheckoutErrorMessage(502, { error: 'No se pudo iniciar el pago', code: 'GATEWAY_ERROR' })
    ).toBe('No se pudo iniciar el pago.');
    expect(
      resolveCheckoutErrorMessage(409, {
        error: 'La orden ya está paga',
        code: 'ORDER_ALREADY_PAID',
      })
    ).toBe('La orden ya está paga.');
    expect(
      resolveCheckoutErrorMessage(409, {
        error: 'Clave de idempotencia reutilizada',
        details: 'Usá una clave nueva para iniciar otra compra',
        code: 'IDEMPOTENCY_KEY_CONFLICT',
      })
    ).toBe('No se pudo iniciar la compra. Intenta nuevamente.');
  });

  it('surfaces an unknown code through the API message instead of crashing', () => {
    expect(resolveCheckoutErrorMessage(409, { error: 'Condición nueva', code: 'FUTURE_CODE' })).toBe(
      'Condición nueva'
    );
  });

  it('answers a 5xx without code with the Spanish details, never raw driver text', () => {
    expect(
      resolveCheckoutErrorMessage(500, {
        error: "Can't reach database server at `localhost:5432`",
        details: 'Error al procesar la compra de entradas',
      })
    ).toBe('Error al procesar la compra de entradas');
  });

  it('answers any unexpected status (406, empty body) with Spanish fallback copy', () => {
    expect(resolveCheckoutErrorMessage(406, null)).toBe(
      'No se pudo procesar la compra. Intenta nuevamente.'
    );
    expect(resolveCheckoutErrorMessage(409, undefined)).toBe(
      'No se pudo completar la compra. Intenta nuevamente.'
    );
    expect(resolveCheckoutErrorMessage(400, {})).toBe(
      'Datos inválidos. Revisa los campos e inténtalo de nuevo.'
    );
  });
});

describe('4.10 submitCheckout posts to the public checkout API', () => {
  it('POSTs the built body and returns the gateway redirect URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        data: {
          orderId: 'ord-1',
          status: 'PENDING',
          gateway: 'MERCADOPAGO',
          checkoutUrl: 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref=abc',
          total: '3001.00',
        },
      })
    );

    const outcome = await submitCheckout(requestInput(), fetchMock as unknown as typeof fetch);

    expect(outcome).toEqual({
      kind: 'redirect',
      url: 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref=abc',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/eventos/public/checkout',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(CheckoutCreateSchema.safeParse(body).success).toBe(true);
  });

  it('returns the API Spanish error on 409 sold out without losing the request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(409, {
        error: 'Entradas no disponibles',
        details: 'Sin stock suficiente',
        code: 'TICKETS_UNAVAILABLE',
      })
    );

    const outcome = await submitCheckout(requestInput(), fetchMock as unknown as typeof fetch);

    expect(outcome).toEqual({ kind: 'error', message: 'Entradas no disponibles.' });
  });

  it('returns Spanish copy when the event is no longer on sale (stale page)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(409, { error: 'Evento no disponible', code: 'EVENT_NOT_ON_SALE' })
    );

    const outcome = await submitCheckout(requestInput(), fetchMock as unknown as typeof fetch);

    expect(outcome).toEqual({ kind: 'error', message: 'El evento no está en venta.' });
  });

  it('fails fast in Spanish when the network is down — no queue, no retry store', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('fetch failed'));

    const outcome = await submitCheckout(requestInput(), fetchMock as unknown as typeof fetch);

    expect(outcome).toEqual({
      kind: 'error',
      message: 'No se pudo conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.',
    });
  });

  it('reports a missing gateway URL instead of redirecting to nowhere', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, { data: { orderId: 'ord-1', status: 'PENDING', checkoutUrl: null } })
    );

    const outcome = await submitCheckout(requestInput(), fetchMock as unknown as typeof fetch);

    expect(outcome).toEqual({ kind: 'error', message: 'No se pudo iniciar el pago. Intenta nuevamente.' });
  });

  it('never fires the request when nothing selectable remains', async () => {
    const fetchMock = vi.fn();

    const outcome = await submitCheckout(
      requestInput({ quantities: {} }),
      fetchMock as unknown as typeof fetch
    );

    expect(outcome).toEqual({ kind: 'error', message: 'Selecciona al menos una entrada.' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('4.10 double-submit guard (one checkout per click burst)', () => {
  it('skips a second run while a checkout is in flight', async () => {
    const submitter = createCheckoutSubmitter();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const task = vi.fn(async (): Promise<CheckoutOutcome> => {
      await gate;
      return { kind: 'redirect', url: 'https://gateway.example/checkout' };
    });

    const first = submitter.run(task);
    const second = await submitter.run(task);

    expect(second).toEqual({ kind: 'skipped' });
    expect(task).toHaveBeenCalledTimes(1);
    expect(submitter.inFlight).toBe(true);

    release();
    expect(await first).toEqual({ kind: 'redirect', url: 'https://gateway.example/checkout' });
    expect(submitter.inFlight).toBe(false);

    // After the first checkout settles a new attempt is allowed again.
    await submitter.run(task);
    expect(task).toHaveBeenCalledTimes(2);
  });
});

describe('4.10 money stays Decimal (spec Money uses Decimal / design D7)', () => {
  it('serializes prices with exact toFixed(2) formatting, no float arithmetic', () => {
    expect(formatTicketPrice(new Prisma.Decimal('1500.50'))).toBe('1500.50');
    expect(formatTicketPrice(new Prisma.Decimal('1500.5'))).toBe('1500.50');
    expect(formatTicketPrice(new Prisma.Decimal('8000'))).toBe('8000.00');
    expect(formatTicketPrice(new Prisma.Decimal('0'))).toBe('0.00');
  });

  it('formats the exact string for display only (never for the request)', () => {
    const display = formatPriceForDisplay('1500.50');
    expect(display).toContain('1.500,50');
  });
});
