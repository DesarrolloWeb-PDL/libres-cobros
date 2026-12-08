'use client';

import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Plus, CalendarDays } from 'lucide-react';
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
import { EVENT_STATUS_LABELS, EVENT_STATUS_VARIANTS } from './constants';
import { formatDateRange } from './format';
import type { EventListItem } from './types';

interface EventListProps {
  events: EventListItem[];
}

/**
 * Table of the selected organizer's events (task 2.2 / spec EMG-2).
 * Rows link to the event detail; the create button always renders so the
 * empty state still offers a way forward.
 */
export function EventList({ events }: EventListProps) {
  const router = useRouter();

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
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
