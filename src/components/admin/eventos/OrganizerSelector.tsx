'use client';

import { Building2 } from 'lucide-react';
import { StyledSelect } from '@/components/ui/styled-select';
import { ORGANIZER_COOKIE } from './constants';
import type { OrganizerListItem } from './types';

interface OrganizerSelectorProps {
  organizers: OrganizerListItem[];
  selectedId: string | null;
}

/**
 * Organizer selection for the events admin screens (task 2.2, item 4).
 *
 * Persists the choice exactly the way the app already persists context
 * (house pattern: `InstitutionSelector` and its `active_institution_id`
 * cookie) — a one-year `document.cookie` write followed by a full reload, so
 * the server pages and the API guard (`active_event_organizer_id`) read the
 * same value on the next request.
 */
export function OrganizerSelector({ organizers, selectedId }: OrganizerSelectorProps) {
  if (organizers.length === 0) {
    return (
      <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
        No hay organizadores disponibles. Creá un organizador antes de administrar eventos.
      </div>
    );
  }

  function handleSelect(organizerId: string) {
    const days = 365;
    const expires = new Date(Date.now() + days * 864e5).toUTCString();
    document.cookie = `${ORGANIZER_COOKIE}=${encodeURIComponent(organizerId)}; expires=${expires}; path=/`;
    window.location.reload();
  }

  return (
    <div className="space-y-1 max-w-sm">
      <label
        htmlFor="event-organizer"
        className="flex items-center gap-2 text-xs font-medium text-muted-foreground"
      >
        <Building2 className="size-3.5" />
        Organizador activo
      </label>
      <StyledSelect
        id="event-organizer"
        value={selectedId ?? ''}
        onChange={handleSelect}
        options={organizers.map((organizer) => ({
          value: organizer.id,
          label: organizer.name,
        }))}
        placeholder="Seleccioná un organizador"
        className="h-10"
      />
    </div>
  );
}
