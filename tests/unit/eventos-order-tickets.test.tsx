import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }));

import { OrderTickets } from '@/app/eventos/[slug]/order-tickets';

function jsonResponse(data: unknown, ok = true) {
  return { ok, status: ok ? 200 : 404, json: async () => (ok ? { data } : { error: 'Not found' }) };
}

const PAID_DATA = {
  status: 'PAID',
  eventName: 'Festival',
  eventSlug: 'festival',
  tickets: [
    { qrToken: 'tok-1', ticketTypeName: 'General', qrDataUrl: 'data:image/png;base64,AAA' },
  ],
};

const PENDING_DATA = {
  status: 'PENDING',
  eventName: 'Festival',
  eventSlug: 'festival',
  tickets: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * On-screen QR panel after the gateway return: polls while the payment is
 * PENDING (webhooks are async), renders each PAID ticket as a QR card with a
 * browser-print action, and never polls on an unknown order.
 */
describe('OrderTickets (on-screen QR + print after purchase)', () => {
  it('shows the ticket QR and the print action once the order is PAID', async () => {
    mockFetch.mockResolvedValue(jsonResponse(PAID_DATA));

    render(<OrderTickets orderId="ord-1" autoPoll />);

    expect(await screen.findByText('General')).toBeInTheDocument();
    const qr = screen.getByAltText('QR de entrada');
    expect(qr).toHaveAttribute('src', 'data:image/png;base64,AAA');
    expect(screen.getByRole('button', { name: /Imprimir entradas/i })).toBeInTheDocument();
  });

  it('calls window.print when the print action is used', async () => {
    mockFetch.mockResolvedValue(jsonResponse(PAID_DATA));
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});

    render(<OrderTickets orderId="ord-1" autoPoll />);
    fireEvent.click(await screen.findByRole('button', { name: /Imprimir entradas/i }));

    expect(printSpy).toHaveBeenCalledTimes(1);
    printSpy.mockRestore();
  });

  it('keeps polling while the gateway has not confirmed, then shows the QR', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(PENDING_DATA))
      .mockResolvedValueOnce(jsonResponse(PAID_DATA));

    render(<OrderTickets orderId="ord-1" autoPoll pollMs={10} />);

    expect(await screen.findByText(/Procesando el pago/i)).toBeInTheDocument();
    expect(await screen.findByText('General', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('reports an unknown order without polling forever', async () => {
    mockFetch.mockResolvedValue(jsonResponse(null, false));

    render(<OrderTickets orderId="nope" autoPoll />);

    expect(await screen.findByText(/No encontramos tu orden/i)).toBeInTheDocument();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('stops polling and offers a retry once the attempts are exhausted', async () => {
    mockFetch.mockResolvedValue(jsonResponse(PENDING_DATA));

    render(<OrderTickets orderId="ord-1" autoPoll pollMs={5} maxPolls={2} />);

    expect(await screen.findByText(/Todavía no pudimos confirmar/i, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: /Reintentar/i })).toBeInTheDocument();
  });
});
