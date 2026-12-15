'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Pencil, Plus, Ticket, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { StyledSelect } from '@/components/ui/styled-select';
import { toast } from '@/components/ui/toast';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { EventApiErrorBody, EventTicketKind, EventTicketTypeData } from './types';

interface EventTicketTypesPanelProps {
  eventId: string;
  organizerId: string;
  /** Rows as returned by `GET /api/eventos/[id]/ticket-types`, in order. */
  initialTypes: EventTicketTypeData[];
}

const KIND_LABELS: Record<EventTicketKind, string> = {
  GENERAL: 'General',
  ANTICIPADA: 'Anticipada',
  CORTESIA: 'Cortesía',
};

const KIND_VARIANTS: Record<EventTicketKind, 'default' | 'secondary' | 'outline'> = {
  GENERAL: 'default',
  ANTICIPADA: 'secondary',
  CORTESIA: 'outline',
};

const KIND_OPTIONS: { value: EventTicketKind; label: string }[] = (
  Object.keys(KIND_LABELS) as EventTicketKind[]
).map((kind) => ({ value: kind, label: KIND_LABELS[kind] }));

/** Raw strings kept while editing, converted only on save (house pattern). */
interface TicketTypeDraft {
  name: string;
  price: string;
  cap: string;
  perOrderLimit: string;
}

function validateName(raw: string): string | null {
  return raw.trim() === '' ? 'Ingresá el nombre del tipo de entrada.' : null;
}

function validatePrice(raw: string): string | null {
  const price = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(price) || price < 0) {
    return 'El precio debe ser un número mayor o igual a cero.';
  }
  return null;
}

function validateOptionalInt(raw: string, label: string): string | null {
  if (raw.trim() === '') return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    return `El ${label} debe ser un número entero mayor o igual a 1.`;
  }
  return null;
}

/**
 * Ticket types administration (task 4.1 / spec TIC-1): list, create, edit
 * and delete through `GET/POST/PATCH/DELETE /api/eventos/[id]/ticket-types`.
 *
 * Displayed money is ALWAYS the API value, formatted as-is — no totals, no
 * client-side arithmetic. `remaining` is the server's load-bearing stock
 * column (design D4): shown as returned, never computed and never sent.
 * `kind` is create-only; the edit form shows it disabled with a hint.
 * Every API error (409 included) surfaces verbatim in the Alert via
 * `details || error`.
 */
export function EventTicketTypesPanel({
  eventId,
  organizerId,
  initialTypes,
}: EventTicketTypesPanelProps) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<TicketTypeDraft | null>(null);

  const [createName, setCreateName] = useState('');
  const [createKind, setCreateKind] = useState<EventTicketKind>('GENERAL');
  const [createPrice, setCreatePrice] = useState('');
  const [createCap, setCreateCap] = useState('');
  const [createLimit, setCreateLimit] = useState('');

  function readError(body: EventApiErrorBody | null, fallback: string): string {
    return body?.details || body?.error || fallback;
  }

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    const invalid =
      validateName(createName) ||
      validatePrice(createPrice) ||
      validateOptionalInt(createCap, 'cupo') ||
      validateOptionalInt(createLimit, 'límite por compra');
    if (invalid) {
      setError(invalid);
      return;
    }

    setIsCreating(true);
    try {
      // `remaining` is initialised server-side from `cap` and never travels.
      const response = await fetch(
        `/api/eventos/${eventId}/ticket-types?organizerId=${organizerId}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: createName.trim(),
            kind: createKind,
            price: Number(createPrice),
            ...(createCap.trim() === '' ? {} : { cap: Number(createCap) }),
            ...(createLimit.trim() === '' ? {} : { perOrderLimit: Number(createLimit) }),
          }),
        }
      );

      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as EventApiErrorBody | null;
        throw new Error(readError(data, 'No se pudo agregar el tipo de entrada'));
      }

      toast.add({
        title: 'Tipo de entrada agregado',
        description: `El tipo "${createName.trim()}" ya está disponible para la venta.`,
        type: 'success',
      });
      setCreateName('');
      setCreatePrice('');
      setCreateCap('');
      setCreateLimit('');
      setCreateKind('GENERAL');
      router.refresh();
    } catch (createError) {
      setError(
        createError instanceof Error
          ? createError.message
          : 'No se pudo agregar el tipo de entrada'
      );
    } finally {
      setIsCreating(false);
    }
  }

  async function handleSave(type: EventTicketTypeData) {
    if (!draft) return;
    setError(null);

    const invalid =
      validateName(draft.name) ||
      validatePrice(draft.price) ||
      validateOptionalInt(draft.cap, 'cupo') ||
      validateOptionalInt(draft.perOrderLimit, 'límite por compra');
    if (invalid) {
      setError(invalid);
      return;
    }

    // PATCH only what actually changed; `kind` is immutable and never sent.
    const payload: Record<string, unknown> = {};
    if (draft.name.trim() !== type.name) payload.name = draft.name.trim();
    if (Number(draft.price) !== Number(type.price)) payload.price = Number(draft.price);
    const nextCap = draft.cap.trim() === '' ? null : Number(draft.cap);
    if (nextCap !== type.cap) payload.cap = nextCap;
    const nextLimit = draft.perOrderLimit.trim() === '' ? null : Number(draft.perOrderLimit);
    if (nextLimit !== type.perOrderLimit) payload.perOrderLimit = nextLimit;
    if (Object.keys(payload).length === 0) {
      setError('No hay cambios para guardar.');
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch(
        `/api/eventos/${eventId}/ticket-types?organizerId=${organizerId}&ticketTypeId=${type.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );

      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as EventApiErrorBody | null;
        throw new Error(readError(data, 'No se pudo guardar el tipo de entrada'));
      }

      toast.add({
        title: 'Tipo de entrada actualizado',
        description: `Los cambios del tipo "${type.name}" quedaron guardados.`,
        type: 'success',
      });
      setEditingId(null);
      setDraft(null);
      router.refresh();
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : 'No se pudo guardar el tipo de entrada'
      );
    } finally {
      setIsSaving(false);
    }
  }

  async function handleDelete(type: EventTicketTypeData) {
    if (deletingId) return;
    if (!confirm(`¿Eliminar el tipo de entrada "${type.name}"? Esta acción no se puede deshacer.`)) {
      return;
    }
    setError(null);

    setDeletingId(type.id);
    try {
      const response = await fetch(
        `/api/eventos/${eventId}/ticket-types?organizerId=${organizerId}&ticketTypeId=${type.id}`,
        { method: 'DELETE' }
      );

      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as EventApiErrorBody | null;
        throw new Error(readError(data, 'No se pudo eliminar el tipo de entrada'));
      }

      toast.add({
        title: 'Tipo de entrada eliminado',
        description: `El tipo "${type.name}" fue eliminado.`,
        type: 'success',
      });
    } catch (deleteError) {
      setError(
        deleteError instanceof Error ? deleteError.message : 'No se pudo eliminar el tipo de entrada'
      );
    } finally {
      setDeletingId(null);
      // Always re-sync (EventList): on 409 the row must stay visible.
      router.refresh();
    }
  }

  function startEditing(type: EventTicketTypeData) {
    setError(null);
    setEditingId(type.id);
    setDraft({
      name: type.name,
      price: String(type.price),
      cap: type.cap === null ? '' : String(type.cap),
      perOrderLimit: type.perOrderLimit === null ? '' : String(type.perOrderLimit),
    });
  }

  return (
    <div className="space-y-4">
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <form onSubmit={handleCreate} className="space-y-3 rounded-lg border p-4">
        <p className="text-sm font-medium">Nuevo tipo de entrada</p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-1">
            <Label htmlFor="tt-name">Nombre</Label>
            <Input
              id="tt-name"
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              placeholder="General"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="tt-kind">Tipo</Label>
            <StyledSelect
              id="tt-kind"
              value={createKind}
              onChange={(value) => setCreateKind(value as EventTicketKind)}
              options={KIND_OPTIONS}
              placeholder="Seleccioná el tipo"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="tt-price">Precio</Label>
            <div className="relative">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground"
              >
                $
              </span>
              <Input
                id="tt-price"
                type="number"
                min="0"
                step="0.01"
                value={createPrice}
                onChange={(e) => setCreatePrice(e.target.value)}
                placeholder="0"
                className="pl-6 text-right font-mono tabular-nums"
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="tt-cap">Cupo (opcional)</Label>
            <Input
              id="tt-cap"
              type="number"
              min="1"
              step="1"
              value={createCap}
              onChange={(e) => setCreateCap(e.target.value)}
              placeholder="Sin límite"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="tt-limit">Límite por compra (opcional)</Label>
            <Input
              id="tt-limit"
              type="number"
              min="1"
              step="1"
              value={createLimit}
              onChange={(e) => setCreateLimit(e.target.value)}
              placeholder="—"
            />
          </div>
        </div>
        <Button type="submit" disabled={isCreating}>
          <Plus className="mr-2 size-4" />
          {isCreating ? 'Agregando…' : 'Agregar tipo de entrada'}
        </Button>
      </form>

      {initialTypes.length === 0 ? (
        <EmptyState
          icon={Ticket}
          title="No hay tipos de entrada"
          description="Este evento todavía no tiene tipos de entrada cargados."
        />
      ) : (
        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nombre</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead className="text-right">Precio</TableHead>
                <TableHead>Cupo</TableHead>
                <TableHead>Límite por compra</TableHead>
                <TableHead className="text-right">Disponibles</TableHead>
                <TableHead className="w-24">
                  <span className="sr-only">Acciones</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {initialTypes.map((type) => (
                <Row
                  key={type.id}
                  type={type}
                  draft={editingId === type.id ? draft : null}
                  isSaving={isSaving}
                  isDeleting={deletingId !== null}
                  onEdit={() => startEditing(type)}
                  onCancel={() => {
                    setEditingId(null);
                    setDraft(null);
                  }}
                  onDraftChange={(patch) =>
                    setDraft((previous) => (previous ? { ...previous, ...patch } : previous))
                  }
                  onSave={() => handleSave(type)}
                  onDelete={() => handleDelete(type)}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

interface RowProps {
  type: EventTicketTypeData;
  draft: TicketTypeDraft | null;
  isSaving: boolean;
  isDeleting: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onDraftChange: (patch: Partial<TicketTypeDraft>) => void;
  onSave: () => void;
  onDelete: () => void;
}

/** One display row plus its inline edit row while `draft` is active. */
function Row({
  type,
  draft,
  isSaving,
  isDeleting,
  onEdit,
  onCancel,
  onDraftChange,
  onSave,
  onDelete,
}: RowProps) {
  return (
    <>
      <TableRow>
        <TableCell className="font-medium">{type.name}</TableCell>
        <TableCell>
          <Badge variant={KIND_VARIANTS[type.kind]}>{KIND_LABELS[type.kind]}</Badge>
        </TableCell>
        <TableCell className="text-right font-mono tabular-nums">${type.price}</TableCell>
        <TableCell className="text-muted-foreground">
          {type.cap === null ? 'Sin límite' : type.cap}
        </TableCell>
        <TableCell className="text-muted-foreground">
          {type.perOrderLimit === null ? '—' : type.perOrderLimit}
        </TableCell>
        {/* Uncapped types have no meaningful availability (the server keeps
            the INT4 stand-in in `remaining`): show a dash, never that raw
            sentinel. Capped types show the server value verbatim. */}
        <TableCell className="text-right font-mono tabular-nums">
          {type.cap === null ? '—' : type.remaining}
        </TableCell>
        <TableCell>
          <div className="flex justify-end gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Editar tipo ${type.name}`}
              title="Editar"
              onClick={onEdit}
            >
              <Pencil className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Eliminar tipo ${type.name}`}
              title="Eliminar"
              disabled={isDeleting}
              onClick={onDelete}
            >
              <Trash2 className="size-4 text-destructive" />
            </Button>
          </div>
        </TableCell>
      </TableRow>

      {draft && (
        <TableRow data-testid="tt-edit-row">
          <TableCell colSpan={7}>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="space-y-1">
                <Label htmlFor="tt-edit-name">Nombre</Label>
                <Input
                  id="tt-edit-name"
                  value={draft.name}
                  onChange={(e) => onDraftChange({ name: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="tt-edit-price">Precio</Label>
                <Input
                  id="tt-edit-price"
                  type="number"
                  min="0"
                  step="0.01"
                  value={draft.price}
                  onChange={(e) => onDraftChange({ price: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="tt-edit-cap">Cupo (opcional)</Label>
                <Input
                  id="tt-edit-cap"
                  type="number"
                  min="1"
                  step="1"
                  value={draft.cap}
                  onChange={(e) => onDraftChange({ cap: e.target.value })}
                  placeholder="Sin límite"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="tt-edit-limit">Límite por compra (opcional)</Label>
                <Input
                  id="tt-edit-limit"
                  type="number"
                  min="1"
                  step="1"
                  value={draft.perOrderLimit}
                  onChange={(e) => onDraftChange({ perOrderLimit: e.target.value })}
                  placeholder="—"
                />
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
              <div className="max-w-xs space-y-1">
                <Label>Tipo</Label>
                <StyledSelect
                  value={type.kind}
                  onChange={() => undefined}
                  options={KIND_OPTIONS}
                  disabled
                />
                <p className="text-xs text-muted-foreground">
                  El tipo no se puede cambiar después de creado
                </p>
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="outline" size="sm" onClick={onCancel}>
                  Cancelar
                </Button>
                <Button type="button" size="sm" disabled={isSaving} onClick={onSave}>
                  {isSaving ? 'Guardando…' : 'Guardar'}
                </Button>
              </div>
            </div>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}
