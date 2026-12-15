'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { cn } from '@/lib/utils';
import { EventForm } from './EventForm';
import type { EventApiErrorBody, OrganizerListItem } from './types';

interface EventCreateWizardProps {
  organizers: OrganizerListItem[];
  /** The organizer already active in the cookie, preselected on step 1. */
  initialOrganizerId?: string | null;
}

/** Step-1 choice: an existing organizer, or a brand-new one to create. */
type OrganizerChoice =
  | { kind: 'select'; organizerId: string }
  | { kind: 'create' }
  | null;

/** Sentinel radio value for the "create a new organizer" option. */
const CREATE_VALUE = 'create-new';

/**
 * Two-step event creation wizard (maintainer-approved "wizard único").
 *
 * Step 1 resolves WHO organizes: pick an existing organizer or create one
 * inline through `POST /api/eventos/organizers`. Step 2 hands the chosen
 * organizer to the existing `EventForm`, which owns submit/cancel and posts
 * `/api/eventos?organizerId=…`. Events stay independent of clubs: no club
 * field appears anywhere in this flow (API-side scoping only).
 */
export function EventCreateWizard({ organizers, initialOrganizerId }: EventCreateWizardProps) {
  const [step, setStep] = useState<1 | 2>(1);
  const [choice, setChoice] = useState<OrganizerChoice>(() => {
    if (initialOrganizerId && organizers.some((organizer) => organizer.id === initialOrganizerId)) {
      return { kind: 'select', organizerId: initialOrganizerId };
    }
    // With no organizers there is nothing to select: start on the only path.
    return organizers.length === 0 ? { kind: 'create' } : null;
  });
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [chosen, setChosen] = useState<{ id: string; name: string } | null>(null);

  const selectedValue =
    choice === null ? '' : choice.kind === 'select' ? choice.organizerId : CREATE_VALUE;

  function handleSelect(value: string) {
    setError(null);
    setChoice(value === CREATE_VALUE ? { kind: 'create' } : { kind: 'select', organizerId: value });
  }

  async function handleContinue(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    if (!choice) {
      setError('Elegí un organizador o creá uno nuevo para continuar.');
      return;
    }

    if (choice.kind === 'select') {
      const organizer = organizers.find((candidate) => candidate.id === choice.organizerId);
      if (!organizer) {
        setError('Elegí un organizador válido para continuar.');
        return;
      }
      setChosen({ id: organizer.id, name: organizer.name });
      setStep(2);
      return;
    }

    // Create mode: the organizer POST must succeed before step 2 can run,
    // because `EventForm` needs the real id for `?organizerId=…`.
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Ingresá el nombre del grupo u organización.');
      return;
    }
    const trimmedEmail = email.trim();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setError('Ingresá un email válido o dejalo vacío.');
      return;
    }

    setIsCreating(true);
    try {
      const response = await fetch('/api/eventos/organizers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmedName, email: trimmedEmail }),
      });

      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as EventApiErrorBody | null;
        throw new Error(data?.details || data?.error || 'No se pudo crear el organizador');
      }

      const json = (await response.json()) as { data?: { id?: string; name?: string } };
      const organizerId = json.data?.id;
      if (!organizerId) {
        throw new Error('No se pudo crear el organizador');
      }

      setChosen({ id: organizerId, name: json.data?.name || trimmedName });
      setStep(2);
    } catch (createError) {
      setError(
        createError instanceof Error ? createError.message : 'No se pudo crear el organizador'
      );
    } finally {
      setIsCreating(false);
    }
  }

  function handleBack() {
    setError(null);
    setStep(1);
  }

  if (step === 2 && chosen) {
    return (
      <div className="space-y-4">
        <section className="overflow-hidden rounded-xl border border-border">
          <h2 className="border-b border-border bg-muted/40 px-4 py-2.5 font-heading text-sm font-bold text-foreground">
            Datos del evento
          </h2>
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <p className="text-sm text-muted-foreground">
              Organizador:{' '}
              <span className="font-medium text-foreground">{chosen.name}</span>
            </p>
            <Button type="button" variant="outline" size="sm" onClick={handleBack}>
              Volver
            </Button>
          </div>
        </section>

        <EventForm mode="create" organizerId={chosen.id} />
      </div>
    );
  }

  return (
    <form onSubmit={handleContinue} noValidate className="space-y-5">
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <section className="overflow-hidden rounded-xl border border-border">
        <h2 className="border-b border-border bg-muted/40 px-4 py-2.5 font-heading text-sm font-bold text-foreground">
          ¿Quién organiza?
        </h2>
        <div className="space-y-3 p-4">
          {organizers.map((organizer) => (
            <label
              key={organizer.id}
              className={cn(
                'flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3 transition-colors',
                selectedValue === organizer.id
                  ? 'border-primary/40 bg-primary/5'
                  : 'border-border bg-background/50 hover:bg-muted/50'
              )}
            >
              <input
                type="radio"
                name="event-organizer-choice"
                value={organizer.id}
                checked={selectedValue === organizer.id}
                onChange={() => handleSelect(organizer.id)}
                className="mt-1 size-4 shrink-0 accent-primary"
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium">{organizer.name}</span>
                {organizer.email && (
                  <span className="block text-xs text-muted-foreground">{organizer.email}</span>
                )}
              </span>
            </label>
          ))}

          <label
            className={cn(
              'flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 transition-colors',
              selectedValue === CREATE_VALUE
                ? 'border-primary/40 bg-primary/5'
                : 'border-border bg-background/50 hover:bg-muted/50'
            )}
          >
            <input
              type="radio"
              name="event-organizer-choice"
              value={CREATE_VALUE}
              checked={selectedValue === CREATE_VALUE}
              onChange={() => handleSelect(CREATE_VALUE)}
              className="size-4 shrink-0 accent-primary"
            />
            <span className="text-sm font-medium">Crear un organizador nuevo</span>
          </label>

          {choice?.kind === 'create' && (
            <div className="space-y-4 rounded-xl border border-border bg-muted/20 p-4">
              <div className="space-y-2">
                <Label htmlFor="new-organizer-name">Nombre del grupo u organización</Label>
                <Input
                  id="new-organizer-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  required
                  placeholder="Ej.: Cooperativa de Barrio"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="new-organizer-email">Email de contacto</Label>
                <Input
                  id="new-organizer-email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="opcional@ejemplo.com"
                />
                <p className="text-xs text-muted-foreground">Opcional.</p>
              </div>
            </div>
          )}
        </div>
      </section>

      <div className="flex gap-3">
        <Button type="submit" disabled={isCreating}>
          {isCreating ? 'Creando...' : 'Continuar'}
        </Button>
      </div>
    </form>
  );
}
