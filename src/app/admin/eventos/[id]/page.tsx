import Link from 'next/link';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { adminFetch } from '@/lib/admin-fetch';
import { Badge } from '@/components/ui/badge';
import { EventForm } from '@/components/admin/eventos/EventForm';
import { EventLifecycleControl } from '@/components/admin/eventos/EventLifecycleControl';
import { EventContractPanel } from '@/components/admin/eventos/EventContractPanel';
import { EventQuotePanel } from '@/components/admin/eventos/EventQuotePanel';
import { EventTicketTypesPanel } from '@/components/admin/eventos/EventTicketTypesPanel';
import { EventGatewayCredentialsPanel } from '@/components/admin/eventos/EventGatewayCredentialsPanel';
import { isEventQuotePricingEnabled } from '@/lib/eventos/gate';
import {
  EVENT_STATUS_LABELS,
  EVENT_STATUS_VARIANTS,
  ORGANIZER_COOKIE,
} from '@/components/admin/eventos/constants';
import type {
  EventContractData,
  EventDetailItem,
  EventQuoteData,
  EventTicketTypeData,
} from '@/components/admin/eventos/types';
import type { GatewayGateStatus } from '@/types/eventos';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/**
 * Event detail (task 2.2 / spec EMG-2): read view, edit form, the
 * forward-only lifecycle control, and the single per-event contract.
 * An event outside the caller's organizer scope is reported by the API as
 * 404, so it maps to `notFound()` here as well.
 */
export default async function EventoDetailPage({ params }: Params) {
  const { id } = await params;

  const cookieStore = await cookies();
  const organizerId = cookieStore.get(ORGANIZER_COOKIE)?.value;
  if (!organizerId) {
    redirect('/admin/eventos');
  }

  const eventResponse = await adminFetch(`/api/eventos/${id}?organizerId=${organizerId}`);
  if (eventResponse.status === 404) {
    notFound();
  }
  if (!eventResponse.ok) {
    throw new Error('No se pudo cargar el evento');
  }
  const eventJson = (await eventResponse.json()) as { data?: EventDetailItem };
  if (!eventJson.data) {
    notFound();
  }
  const event = eventJson.data;

  const contractResponse = await adminFetch(
    `/api/eventos/${id}/contract?organizerId=${organizerId}`
  );
  const contractJson = contractResponse.ok
    ? ((await contractResponse.json()) as { data?: EventContractData | null })
    : null;
  const contract = contractJson?.data ?? null;

  const typesResponse = await adminFetch(
    `/api/eventos/${id}/ticket-types?organizerId=${organizerId}`
  );
  const typesJson = typesResponse.ok
    ? ((await typesResponse.json()) as { data?: EventTicketTypeData[] })
    : null;
  const ticketTypes = typesJson?.data ?? [];

  // Organizer-scoped (not event-scoped): the flags are the collection setup
  // shared by every event of this organizer. A failed or malformed read
  // degrades to "not configured" — the panel must never claim a gateway is
  // ready unverified, and a bad payload must not crash the detail page.
  const gatesResponse = await adminFetch(
    `/api/eventos/gateway-credentials?organizerId=${organizerId}`
  );
  const gatesJson = gatesResponse.ok
    ? ((await gatesResponse.json()) as { data?: GatewayGateStatus[] })
    : null;
  const gatewayGates = Array.isArray(gatesJson?.data) ? gatesJson.data : [];

  // Design D7: while the pricing flag is ON the quote panel supersedes the
  // contract panel's pricing role; the contract path below is left byte-identical
  // for the flag-OFF rollback.
  const quotePricingEnabled = await isEventQuotePricingEnabled();
  let quote: EventQuoteData | null = null;
  if (quotePricingEnabled) {
    const quoteResponse = await adminFetch(
      `/api/eventos/${id}/quote?organizerId=${organizerId}`
    );
    const quoteJson = quoteResponse.ok
      ? ((await quoteResponse.json()) as { data?: EventQuoteData | null })
      : null;
    quote = quoteJson?.data ?? null;
  }

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/admin/eventos"
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground mb-2 -ml-2"
        >
          <ArrowLeft className="size-4" />
          Volver
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold tracking-tight">{event.name}</h1>
          <Badge variant={EVENT_STATUS_VARIANTS[event.status]}>
            {EVENT_STATUS_LABELS[event.status]}
          </Badge>
        </div>
        <p className="text-muted-foreground">
          {event.slug}
          {event.location ? ` · ${event.location}` : ''}
        </p>
      </div>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Estado del evento</h2>
        <EventLifecycleControl
          eventId={event.id}
          organizerId={organizerId}
          status={event.status}
        />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Datos del evento</h2>
        <EventForm mode="edit" organizerId={organizerId} eventId={event.id} initial={event} />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Tipos de entrada</h2>
        <EventTicketTypesPanel
          eventId={event.id}
          organizerId={organizerId}
          initialTypes={ticketTypes}
        />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Cobro del organizador</h2>
        <EventGatewayCredentialsPanel organizerId={organizerId} gates={gatewayGates} />
      </section>

      {quotePricingEnabled ? (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Presupuesto por evento</h2>
          <EventQuotePanel
            key={quote?.updatedAt ?? 'no-quote'}
            eventId={event.id}
            organizerId={organizerId}
            quote={quote}
            locked={event.status === 'SETTLED'}
          />
        </section>
      ) : (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Contrato</h2>
          <EventContractPanel
            key={contract?.updatedAt ?? 'no-contract'}
            eventId={event.id}
            organizerId={organizerId}
            contract={contract}
          />
        </section>
      )}
    </div>
  );
}
