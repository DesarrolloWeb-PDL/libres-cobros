'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { toast } from '@/components/ui/toast';
import { EventGatewayCredentialsPanel } from './EventGatewayCredentialsPanel';
import { ORGANIZER_COOKIE } from './constants';
import type { EventApiErrorBody, OrganizerListItem } from './types';
import type { GatewayGateStatus } from '@/types/eventos';

interface EventOrganizerDetailProps {
  organizer: OrganizerListItem;
  /** Flags as returned by `GET /api/eventos/gateway-credentials`. */
  gates: GatewayGateStatus[];
}

/**
 * Organizer detail: edit `name` / `email` through PATCH, the reused
 * collection-credentials panel, and a shortcut into the organizer's events.
 * The shortcut persists the SAME cookie the events pages and the API guard
 * read (`active_event_organizer_id`), mirroring `OrganizerSelector`.
 * No club/institution field exists on this surface by design.
 */
export function EventOrganizerDetail({ organizer, gates }: EventOrganizerDetailProps) {
  const router = useRouter();
  const [name, setName] = useState(organizer.name);
  const [email, setEmail] = useState(organizer.email ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const response = await fetch(
        `/api/eventos/organizers?organizerId=${organizer.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, email }),
        }
      );

      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as EventApiErrorBody | null;
        throw new Error(data?.details || data?.error || 'No se pudieron guardar los datos');
      }

      toast.add({
        title: 'Organizador guardado',
        description: 'Los datos del organizador se actualizaron.',
        type: 'success',
      });
      router.refresh();
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : 'No se pudieron guardar los datos'
      );
    } finally {
      setSaving(false);
    }
  }

  function handleViewEvents() {
    // House pattern (`OrganizerSelector`): one-year cookie write, then the
    // events area reads it server-side on the next request.
    const days = 365;
    const expires = new Date(Date.now() + days * 864e5).toUTCString();
    document.cookie = `${ORGANIZER_COOKIE}=${encodeURIComponent(organizer.id)}; expires=${expires}; path=/`;
    router.push('/admin/eventos');
  }

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/admin/eventos/organizadores"
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground mb-2 -ml-2"
        >
          <ArrowLeft className="size-4" />
          Volver
        </Link>
        <h1 className="text-2xl font-bold tracking-tight">{organizer.name}</h1>
        <p className="text-muted-foreground">{organizer.email || 'Sin email de contacto'}</p>
      </div>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Datos del organizador</h2>
        <form onSubmit={handleSubmit} className="max-w-sm space-y-4">
          {error && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="space-y-2">
            <Label htmlFor="edit-organizer-name">Nombre</Label>
            <Input
              id="edit-organizer-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="edit-organizer-email">Email de contacto</Label>
            <Input
              id="edit-organizer-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="Sin email de contacto"
            />
            <p className="text-xs text-muted-foreground">Opcional.</p>
          </div>
          <Button type="submit" disabled={saving}>
            {saving ? 'Guardando…' : 'Guardar cambios'}
          </Button>
        </form>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Cobro del organizador</h2>
        <EventGatewayCredentialsPanel organizerId={organizer.id} gates={gates} />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Eventos</h2>
        <p className="text-sm text-muted-foreground">
          Seleccioná a este organizador para ver y crear sus eventos.
        </p>
        <Button type="button" variant="outline" onClick={handleViewEvents}>
          Ver eventos del organizador
        </Button>
      </section>
    </div>
  );
}
