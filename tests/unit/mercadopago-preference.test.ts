import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The fee-domain default line is load-bearing: three callers depend on it and
 * none of them test the real body of `createMercadoPagoPreference` (every
 * existing suite mocks the module). These tests exercise the REAL function so
 * parameterising it for the events domain cannot silently change what a
 * member sees when paying a monthly fee.
 */

const { mockCreate } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
}));

vi.mock('mercadopago', () => ({
  // mercadopago is imported both as a default and as named exports.
  default: class {},
  Preference: class {
    create = mockCreate;
  },
  MercadoPagoConfig: class {},
}));

import { createMercadoPagoPreference } from '@/lib/mercadopago';

const FEE_INPUT = {
  paymentId: 'pay-1',
  feeId: 'fee-1',
  amount: 15000,
  memberName: 'Ana Pérez',
  clubSlug: 'institucion-libres',
  accessToken: 'token',
  successUrl: 'https://x/success',
  failureUrl: 'https://x/failure',
  pendingUrl: 'https://x/pending',
  notificationUrl: 'https://x/notify',
};

function lastBody() {
  return mockCreate.mock.calls[mockCreate.mock.calls.length - 1][0].body;
}

beforeEach(() => {
  mockCreate.mockReset();
  mockCreate.mockResolvedValue({ id: 'pref-1', init_point: 'https://mp.init' });
});

describe('createMercadoPagoPreference — fee-domain default (regression guard)', () => {
  it('keeps the historical fee line when no items are supplied', async () => {
    const result = await createMercadoPagoPreference(FEE_INPUT);

    expect(result).toEqual({ preferenceId: 'pref-1', initPoint: 'https://mp.init' });

    const items = lastBody().items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: 'fee-1',
      title: 'Cuota mensual de la institución',
      description: 'Cuota - Ref: fee-1',
      quantity: 1,
      unit_price: 15000,
      currency_id: 'ARS',
    });
  });

  it('keeps the fee-shaped payer, reference and metadata', async () => {
    await createMercadoPagoPreference(FEE_INPUT);
    const body = lastBody();

    expect(body.payer).toEqual({ name: 'Ana Pérez' });
    expect(body.external_reference).toBe('fee-1');
    expect(body.metadata).toEqual({
      paymentId: 'pay-1',
      feeId: 'fee-1',
      clubSlug: 'institucion-libres',
    });
    expect(body.notification_url).toBe('https://x/notify');
    expect(body.back_urls).toEqual({
      success: 'https://x/success',
      failure: 'https://x/failure',
      pending: 'https://x/pending',
    });
  });

  it('treats an explicitly empty items array as caller-supplied (no default line)', async () => {
    await createMercadoPagoPreference({ ...FEE_INPUT, items: [] });

    expect(lastBody().items).toEqual([]);
  });
});

describe('createMercadoPagoPreference — caller-supplied lines (events)', () => {
  const EVENT_ITEMS = [
    { id: 'tt-general', title: 'General', description: 'Festival 2026', quantity: 2, unitPrice: 8000 },
    { id: 'tt-anticipada', title: 'Anticipada', description: 'Festival 2026', quantity: 1, unitPrice: 6000 },
  ];

  it('renders the caller lines verbatim instead of the fee line', async () => {
    await createMercadoPagoPreference({ ...FEE_INPUT, items: EVENT_ITEMS });

    const items = lastBody().items;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: 'tt-general',
      title: 'General',
      description: 'Festival 2026',
      quantity: 2,
      unit_price: 8000,
      currency_id: 'ARS',
    });
    expect(items[1]).toMatchObject({ id: 'tt-anticipada', quantity: 1, unit_price: 6000 });

    // The whole point of the parameterisation: no fee copy leaks to a buyer.
    const serialized = JSON.stringify(items);
    expect(serialized).not.toContain('Cuota mensual');
    expect(serialized).not.toContain('Cuota - Ref');
  });

  it('omits description when the caller does not provide one', async () => {
    await createMercadoPagoPreference({
      ...FEE_INPUT,
      items: [{ id: 'x', title: 'Entrada', quantity: 1, unitPrice: 1000 }],
    });

    expect(lastBody().items[0]).not.toHaveProperty('description');
  });

  it('sends the caller quantities rather than forcing 1', async () => {
    await createMercadoPagoPreference({ ...FEE_INPUT, items: EVENT_ITEMS });

    const totalQty = lastBody().items.reduce(
      (sum: number, line: { quantity: number }) => sum + line.quantity,
      0
    );
    expect(totalQty).toBe(3);
  });
});
