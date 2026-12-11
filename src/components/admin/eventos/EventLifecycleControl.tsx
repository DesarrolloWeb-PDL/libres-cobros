'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { toast } from '@/components/ui/toast';
import {
  EVENT_STATUS_LABELS,
  EVENT_STATUS_VARIANTS,
  TRANSITION_LABELS,
  nextEventStatus,
} from './constants';
import type { EventApiErrorBody, EventStatus } from './types';

interface EventLifecycleControlProps {
  eventId: string;
  organizerId: string;
  status: EventStatus;
}

/**
 * Forward-only lifecycle control (task 2.2 / spec EMG-3).
 *
 * The chain is `DRAFT → PUBLISHED → ON_SALE → CLOSED → SETTLED`. Exactly one
 * button is ever rendered — the single legal next step — so a backward or
 * skipped transition is not even representable in the UI. A rejected
 * transition (HTTP 409, `INVALID_TRANSITION`) surfaces the API message and
 * refreshes the server-rendered status.
 */
export function EventLifecycleControl({ eventId, organizerId, status }: EventLifecycleControlProps) {
  const router = useRouter();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const next = nextEventStatus(status);

  async function handleTransition() {
    if (!next || isSubmitting) return;
    setError(null);
    setIsSubmitting(true);

    try {
      const response = await fetch(
        `/api/eventos/${eventId}/transition?organizerId=${organizerId}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: next }),
        }
      );

      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as EventApiErrorBody | null;
        throw new Error(data?.details || data?.error || 'No se pudo actualizar el estado');
      }

      toast.add({
        title: 'Estado actualizado',
        description: `${EVENT_STATUS_LABELS[status]} → ${EVENT_STATUS_LABELS[next]}`,
        type: 'success',
      });
    } catch (transitionError) {
      setError(
        transitionError instanceof Error
          ? transitionError.message
          : 'No se pudo actualizar el estado'
      );
    } finally {
      setIsSubmitting(false);
      // Always re-sync: on 409 the event may have moved concurrently, and on
      // success the badge must show the new status.
      router.refresh();
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border p-4">
        <div className="flex items-center gap-3">
          <span className="text-sm font-medium text-muted-foreground">Estado actual</span>
          <Badge variant={EVENT_STATUS_VARIANTS[status]}>
            {EVENT_STATUS_LABELS[status]}
          </Badge>
        </div>

        {/* The CLOSED -> SETTLED button stays hidden until Phase 7 re-enables
            it: the generic transition route rejects `SETTLED`, so offering it
            here would only produce a 400. */}
        {next && next !== 'SETTLED' ? (
          <Button onClick={handleTransition} disabled={isSubmitting}>
            {isSubmitting ? 'Aplicando…' : TRANSITION_LABELS[next]}
          </Button>
        ) : next === 'SETTLED' ? (
          <p className="text-sm text-muted-foreground">
            La liquidación estará disponible en una versión próxima.
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            Estado final: el evento ya no tiene transiciones disponibles.
          </p>
        )}
      </div>

      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
