'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { toast } from '@/components/ui/toast';
import type { EventApiErrorBody, EventQuoteData, EventQuoteLineKind } from './types';

interface EventQuotePanelProps {
  eventId: string;
  organizerId: string;
  /** The event's single quote (`eventId @unique`), or null before the first save. */
  quote: EventQuoteData | null;
  /** Read-only presentation once the event is `SETTLED` (design D8/PRG-6). */
  locked?: boolean;
}

/** Row labels for the four priced kinds — connectivity is never one (PRG-2). */
const KIND_LABELS: Record<EventQuoteLineKind, string> = {
  TICKETING_BASE: 'Ticketeo base',
  TICKETING_PER_TICKET: 'Ticketeo por tique',
  POS_USER: 'Punto de venta',
  EQUIPMENT: 'Equipamiento',
};

const KINDS: EventQuoteLineKind[] = [
  'TICKETING_BASE',
  'TICKETING_PER_TICKET',
  'POS_USER',
  'EQUIPMENT',
];

/**
 * The four kinds are NOT equals: they are three commercial units of the
 * event's package. Grouping them is information design, not decoration —
 * the operator reads "what am I selling" instead of four anonymous rows.
 */
const GROUPS: { id: string; title: string; kinds: EventQuoteLineKind[] }[] = [
  {
    id: 'quote-group-tickets',
    title: 'Venta de entradas',
    kinds: ['TICKETING_BASE', 'TICKETING_PER_TICKET'],
  },
  { id: 'quote-group-pos', title: 'Puntos de venta', kinds: ['POS_USER'] },
  { id: 'quote-group-equipment', title: 'Alquiler de equipo', kinds: ['EQUIPMENT'] },
];

/**
 * One editable row: every value is kept as the raw input string and only
 * converted on save, so partial operator input never gets coerced (the
 * contract panel's `toAmountString` pattern).
 */
interface EditableLine {
  kind: EventQuoteLineKind;
  description: string;
  quantity: string;
  unitAmount: string;
}

function toAmountString(value?: string | number | null): string {
  if (value === null || value === undefined || value === '') return '';
  return String(value);
}

/** The four fixed rows shown before the first save (and as the base set after it). */
function defaultLines(): EditableLine[] {
  return KINDS.map((kind) => ({
    kind,
    description: '',
    quantity: kind === 'TICKETING_PER_TICKET' ? '' : '1',
    unitAmount: '',
  }));
}

/**
 * Merge the stored lines onto the four fixed rows: the first stored line of
 * each kind overwrites that row, anything else (extra `EQUIPMENT` lines,
 * PRG-5) is appended. The panel always shows at least the four kinds, and a
 * save posts exactly what is displayed (replace-all semantics of the API).
 */
function toInitialLines(quote: EventQuoteData | null): EditableLine[] {
  const rows = defaultLines();
  if (!quote) return rows;

  const used = new Set<number>();
  for (const line of quote.lines) {
    const row: EditableLine = {
      kind: line.kind,
      description: line.description ?? '',
      quantity:
        line.kind === 'TICKETING_BASE'
          ? '1'
          : line.kind === 'TICKETING_PER_TICKET'
            ? ''
            : String(line.quantity ?? '1'),
      unitAmount: toAmountString(line.unitAmount),
    };
    const index = rows.findIndex(
      (candidate, i) => candidate.kind === line.kind && !used.has(i)
    );
    if (index === -1) {
      rows.push(row);
    } else {
      rows[index] = row;
      used.add(index);
    }
  }
  return rows;
}

/**
 * The "Presupuesto por evento" editor, saved through
 * `PUT /api/eventos/[id]/quote?organizerId=…`.
 *
 * Renders exactly the four priced kinds as rows. There is NO total field
 * anywhere and no computed amount on this screen: line math is
 * server-authoritative and happens only at settlement (design D2/D3), and
 * connectivity is never a selectable kind — only free description text.
 */
export function EventQuotePanel({
  eventId,
  organizerId,
  quote,
  locked = false,
}: EventQuotePanelProps) {
  const router = useRouter();
  const [lines, setLines] = useState<EditableLine[]>(() => toInitialLines(quote));
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  function updateLine(index: number, patch: Partial<EditableLine>) {
    setLines((previous) =>
      previous.map((line, i) => (i === index ? { ...line, ...patch } : line))
    );
  }

  function addEquipment() {
    setLines((previous) => [
      ...previous,
      { kind: 'EQUIPMENT', description: '', quantity: '1', unitAmount: '' },
    ]);
  }

  /** Remove one EQUIPMENT row (replace-all semantics drop it at save). */
  function removeLine(index: number) {
    setLines((previous) => previous.filter((_, i) => i !== index));
  }

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    for (const line of lines) {
      if (line.unitAmount.trim() === '') {
        setError('Ingresá el precio unitario de cada servicio.');
        return;
      }
      const amount = Number(line.unitAmount);
      if (!Number.isFinite(amount) || amount < 0) {
        setError('El precio unitario debe ser un número mayor o igual a cero.');
        return;
      }
      if (line.kind === 'POS_USER' || line.kind === 'EQUIPMENT') {
        const quantity = Number(line.quantity);
        if (!Number.isInteger(quantity) || quantity < 1) {
          setError('La cantidad debe ser un número entero mayor o igual a 1.');
          return;
        }
      }
    }

    // The payload is ONLY `{ lines: [...] }` — no total, no lineTotal, no
    // client-side math of any kind (design D2).
    const payload = {
      lines: lines.map((line) => ({
        kind: line.kind,
        description: line.description.trim(),
        quantity:
          line.kind === 'TICKETING_BASE'
            ? 1
            : line.kind === 'TICKETING_PER_TICKET'
              ? 0
              : Number(line.quantity),
        unitAmount: Number(line.unitAmount),
      })),
    };

    setIsSaving(true);
    try {
      const response = await fetch(`/api/eventos/${eventId}/quote?organizerId=${organizerId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as EventApiErrorBody | null;
        throw new Error(data?.details || data?.error || 'No se pudo guardar el presupuesto');
      }

      toast.add({
        title: 'Presupuesto guardado',
        description: 'Los importes quedan registrados para la liquidación',
        type: 'success',
      });
      router.refresh();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'No se pudo guardar el presupuesto');
    } finally {
      setIsSaving(false);
    }
  }

  /**
   * One row: the kind names the service, the money sits on the right as the
   * data the operator came here to enter. `fieldset`/`legend` keeps the row
   * scoping accessible (the kind label is the group's accessible name).
   */
  function renderRow(line: EditableLine, index: number) {
    const quantityLocked = line.kind === 'TICKETING_BASE' || line.kind === 'TICKETING_PER_TICKET';
    const isPerTicket = line.kind === 'TICKETING_PER_TICKET';
    const isExtraEquipment =
      line.kind === 'EQUIPMENT' && lines.findIndex((l) => l.kind === 'EQUIPMENT') !== index;

    return (
      <fieldset key={`${line.kind}-${index}`} className="space-y-3 border-0 p-4">
        <legend className="px-0 text-sm font-semibold text-foreground">
          {KIND_LABELS[line.kind]}
        </legend>

        <div className="grid gap-3 sm:grid-cols-[1fr_7.5rem_11rem]">
          <div className="space-y-1">
            <Label htmlFor={`quote-desc-${index}`}>Descripción</Label>
            <Input
              id={`quote-desc-${index}`}
              value={line.description}
              onChange={(e) => updateLine(index, { description: e.target.value })}
              placeholder="Servicio facturado"
              disabled={locked}
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor={`quote-qty-${index}`}>Cantidad</Label>
            <Input
              id={`quote-qty-${index}`}
              type="number"
              min="1"
              step="1"
              value={line.quantity}
              onChange={(e) => updateLine(index, { quantity: e.target.value })}
              disabled={quantityLocked || locked}
              placeholder={isPerTicket ? '—' : '1'}
              aria-describedby={isPerTicket ? `quote-qty-hint-${index}` : undefined}
            />
            {isPerTicket && (
              <p id={`quote-qty-hint-${index}`} className="text-xs text-muted-foreground">
                Se calcula al liquidar según los tiques emitidos
              </p>
            )}
          </div>

          <div className="space-y-1">
            <Label htmlFor={`quote-amount-${index}`}>Precio unitario</Label>
            <div className="relative">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground"
              >
                $
              </span>
              <Input
                id={`quote-amount-${index}`}
                type="number"
                min="0"
                step="0.01"
                value={line.unitAmount}
                onChange={(e) => updateLine(index, { unitAmount: e.target.value })}
                placeholder="0"
                disabled={locked}
                className="pl-6 text-right font-mono tabular-nums"
              />
            </div>
          </div>
        </div>

        {isExtraEquipment && !locked && (
          <div className="flex justify-end">
            <Button type="button" variant="ghost" size="sm" onClick={() => removeLine(index)}>
              Quitar
            </Button>
          </div>
        )}
      </fieldset>
    );
  }

  return (
    <form onSubmit={handleSave} className="space-y-5">
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {locked && (
        <Alert role="status">
          <AlertDescription>
            El presupuesto no puede modificarse porque el evento ya está liquidado.
          </AlertDescription>
        </Alert>
      )}

      <p className="text-sm text-muted-foreground">
        Ingresá el precio unitario de cada servicio.
      </p>

      {GROUPS.map((group) => {
        const groupLines = lines
          .map((line, index) => ({ line, index }))
          .filter(({ line }) => group.kinds.includes(line.kind));
        return (
          <section
            key={group.id}
            aria-labelledby={group.id}
            className="overflow-hidden rounded-xl border border-border"
          >
            <h3
              id={group.id}
              className="border-b border-border bg-muted/40 px-4 py-2.5 font-heading text-sm font-bold text-foreground"
            >
              {group.title}
            </h3>
            <div className="divide-y divide-border">
              {groupLines.map(({ line, index }) => renderRow(line, index))}
            </div>
            {group.id === 'quote-group-equipment' && (
              <div className="space-y-3 border-t border-border px-4 py-3">
                {!locked && (
                  <Button type="button" variant="outline" size="sm" onClick={addEquipment}>
                    Agregar equipo
                  </Button>
                )}
                <p className="text-xs text-muted-foreground">
                  La conectividad está incluida en el alquiler de equipamiento.
                </p>
              </div>
            )}
          </section>
        );
      })}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Guardá el presupuesto antes de cerrar el evento.
        </p>
        <Button type="submit" disabled={isSaving || locked}>
          {isSaving ? 'Guardando…' : 'Guardar presupuesto'}
        </Button>
      </div>
    </form>
  );
}
