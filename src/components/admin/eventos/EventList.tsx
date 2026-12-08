'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Plus, CalendarDays, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { toast } from '@/components/ui/toast';
import { EVENT_STATUS_LABELS, EVENT_STATUS_VARIANTS } from './constants';
import { formatDateRange } from './format';
import type { EventApiErrorBody, EventListItem } from './types';

interface EventListProps {
  events: EventListItem[];
}

/**
 * Table of the selected organizer's events (task 2.2 / spec EMG-2).
 * Rows link to the event detail; the create button always renders so the
 * empty state still offers a way forward.
 *
 * Deletion mirrors the confirmation pattern used elsewhere in the admin
 * (e.g. `AutoDebitList`): `confirm()` first, then `DELETE /api/eventos/[id]`.
 * The API is conservative — an event that sold tickets answers 409
 * `EVENT_HAS_ORDERS` — and that message is surfaced verbatim through the
 * toast instead of a generic error.
 */
export function EventList({ events }: EventListProps) {
  const router = useRouter();
  const [deletingId, setDeletingId] = useState<string | null>(null);

  async function handleDelete(event: EventListItem) {
    if (deletingId) return;
    if (!confirm(`¿Eliminar el evento "${event.name}"? Esta acción no se puede deshacer.`)) {
      return;
    }

    setDeletingId(event.id);
    try {
      const response = await fetch(
        `/api/eventos/${event.id}?organizerId=${event.organizerId}`,
        { method: 'DELETE' }
      );

      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as EventApiErrorBody | null;
        throw new Error(data?.details || data?.error || 'No se pudo eliminar el evento');
      }

      toast.add({
        title: 'Evento eliminado',
        description: `El evento "${event.name}" fue eliminado.`,
        type: 'success',
      });
    } catch (deleteError) {
      toast.add({
        title: 'No se pudo eliminar',
        description:
          deleteError instanceof Error ? deleteError.message : 'No se pudo eliminar el evento',
        type: 'error',
      });
    } finally {
      setDeletingId(null);
      // Always re-sync: on 409 the row must stay visible, on success it goes.
      router.refresh();
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          {events.length} evento{events.length !== 1 ? 's' : ''}
        </p>
        <Button onClick={() => router.push('/admin/eventos/nuevo')}>
          <Plus className="mr-2 size-4" />
          Nuevo evento
        </Button>
      </div>

      {events.length === 0 ? (
        <EmptyState
          icon={CalendarDays}
          title="No hay eventos"
          description="Este organizador todavía no tiene eventos cargados."
        />
      ) : (
        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nombre</TableHead>
                <TableHead>Fechas</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead>Ubicación</TableHead>
                <TableHead className="w-12">
                  <span className="sr-only">Acciones</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((event) => (
                <TableRow key={event.id}>
                  <TableCell>
                    <Link
                      href={`/admin/eventos/${event.id}`}
                      className="font-medium hover:underline"
                    >
                      {event.name}
                    </Link>
                    <div className="text-xs text-muted-foreground font-normal">{event.slug}</div>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {formatDateRange(event.startsAt, event.endsAt)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={EVENT_STATUS_VARIANTS[event.status]}>
                      {EVENT_STATUS_LABELS[event.status] ?? event.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {event.location || '—'}
                  </TableCell>
                  <TableCell>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Eliminar evento ${event.name}`}
                      title="Eliminar evento"
                      disabled={deletingId !== null}
                      onClick={() => handleDelete(event)}
                    >
                      <Trash2 className="size-4 text-destructive" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
