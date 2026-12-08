'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { toast } from '@/components/ui/toast';
import { toLocalInputValue } from './format';
import type { EventApiErrorBody, EventDetailItem } from './types';

interface EventFormProps {
  mode: 'create' | 'edit';
  organizerId: string;
  /** Required in `edit` mode: the event being patched. */
  eventId?: string;
  initial?: EventDetailItem;
}

/**
 * Create/edit form for the fields `EventCreateSchema` accepts (task 2.2 /
 * spec EMG-2). There is NO `status` field on purpose: lifecycle moves only go
 * through the transition control. API validation errors (`{error, details,
 * code}` with `code: VALIDATION_ERROR`) are surfaced verbatim.
 */
export function EventForm({ mode, organizerId, eventId, initial }: EventFormProps) {
  const router = useRouter();
  const [name, setName] = useState(initial?.name ?? '');
  const [slug, setSlug] = useState(initial?.slug ?? '');
  const [location, setLocation] = useState(initial?.location ?? '');
  const [startsAt, setStartsAt] = useState(toLocalInputValue(initial?.startsAt));
  const [endsAt, setEndsAt] = useState(toLocalInputValue(initial?.endsAt));
  const [saleOpensAt, setSaleOpensAt] = useState(toLocalInputValue(initial?.saleOpensAt));
  const [saleClosesAt, setSaleClosesAt] = useState(toLocalInputValue(initial?.saleClosesAt));
  const [redeemOpensAt, setRedeemOpensAt] = useState(toLocalInputValue(initial?.redeemOpensAt));
  const [redeemClosesAt, setRedeemClosesAt] = useState(toLocalInputValue(initial?.redeemClosesAt));
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    if (!name.trim()) {
      setError('El nombre es obligatorio.');
      return;
    }
    if (mode === 'create' && !slug.trim()) {
      setError('El identificador URL es obligatorio.');
      return;
    }
    if (!startsAt || !endsAt) {
      setError('Las fechas de inicio y fin del evento son obligatorias.');
      return;
    }

    const body: Record<string, unknown> = {
      name: name.trim(),
      location,
      startsAt: new Date(startsAt).toISOString(),
      endsAt: new Date(endsAt).toISOString(),
      saleOpensAt: saleOpensAt ? new Date(saleOpensAt).toISOString() : null,
      saleClosesAt: saleClosesAt ? new Date(saleClosesAt).toISOString() : null,
      redeemOpensAt: redeemOpensAt ? new Date(redeemOpensAt).toISOString() : null,
      redeemClosesAt: redeemClosesAt ? new Date(redeemClosesAt).toISOString() : null,
    };
    if (mode === 'create') {
      body.slug = slug.trim();
    }

    setIsSubmitting(true);
    try {
      const url =
        mode === 'create'
          ? `/api/eventos?organizerId=${organizerId}`
          : `/api/eventos/${eventId}?organizerId=${organizerId}`;
      const response = await fetch(url, {
        method: mode === 'create' ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as EventApiErrorBody | null;
        throw new Error(data?.details || data?.error || 'No se pudo guardar el evento');
      }

      const json = (await response.json()) as { data?: EventDetailItem };

      toast.add({
        title: mode === 'create' ? 'Evento creado' : 'Evento actualizado',
        description:
          mode === 'create'
            ? `El evento "${name}" fue creado como borrador`
            : `El evento "${name}" fue actualizado correctamente`,
        type: 'success',
      });

      if (mode === 'create' && json.data?.id) {
        router.push(`/admin/eventos/${json.data.id}`);
      } else {
        router.refresh();
      }
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : 'No se pudo guardar el evento'
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <div className="space-y-2">
        <Label htmlFor="event-name">Nombre</Label>
        <Input
          id="event-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          placeholder="Nombre del evento"
        />
      </div>

      {mode === 'create' && (
        <div className="space-y-2">
          <Label htmlFor="event-slug">Identificador URL</Label>
          <Input
            id="event-slug"
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            required
            pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
            title="Minúsculas, números y guiones"
            placeholder="nombre-del-evento"
          />
          <p className="text-xs text-muted-foreground">
            Minúsculas, números y guiones. Ejemplo: feria-de-primavera
          </p>
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="event-location">Ubicación</Label>
        <Input
          id="event-location"
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          placeholder="Sede o dirección del evento"
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="event-starts-at">Inicio del evento</Label>
          <Input
            id="event-starts-at"
            type="datetime-local"
            value={startsAt}
            onChange={(e) => setStartsAt(e.target.value)}
            required
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="event-ends-at">Fin del evento</Label>
          <Input
            id="event-ends-at"
            type="datetime-local"
            value={endsAt}
            onChange={(e) => setEndsAt(e.target.value)}
            required
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="event-sale-opens-at">Apertura de venta</Label>
          <Input
            id="event-sale-opens-at"
            type="datetime-local"
            value={saleOpensAt}
            onChange={(e) => setSaleOpensAt(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="event-sale-closes-at">Cierre de venta</Label>
          <Input
            id="event-sale-closes-at"
            type="datetime-local"
            value={saleClosesAt}
            onChange={(e) => setSaleClosesAt(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="event-redeem-opens-at">Apertura de canje</Label>
          <Input
            id="event-redeem-opens-at"
            type="datetime-local"
            value={redeemOpensAt}
            onChange={(e) => setRedeemOpensAt(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="event-redeem-closes-at">Cierre de canje</Label>
          <Input
            id="event-redeem-closes-at"
            type="datetime-local"
            value={redeemClosesAt}
            onChange={(e) => setRedeemClosesAt(e.target.value)}
          />
        </div>
      </div>

      <div className="flex gap-3 pt-4">
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting
            ? mode === 'create'
              ? 'Creando...'
              : 'Guardando...'
            : mode === 'create'
              ? 'Crear evento'
              : 'Guardar cambios'}
        </Button>
        {mode === 'create' && (
          <Button type="button" variant="outline" onClick={() => router.push('/admin/eventos')}>
            Cancelar
          </Button>
        )}
      </div>
    </form>
  );
}
