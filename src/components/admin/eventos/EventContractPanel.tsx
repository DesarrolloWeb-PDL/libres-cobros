'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { StyledSelect } from '@/components/ui/styled-select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { toast } from '@/components/ui/toast';
import { toDateInputValue } from './format';
import type { EventApiErrorBody, EventContractData, EventFeeMode } from './types';

interface EventContractPanelProps {
  eventId: string;
  organizerId: string;
  /** The event's single contract (`eventId @unique`), or null when absent. */
  contract: EventContractData | null;
}

const FEE_MODE_OPTIONS: { value: EventFeeMode; label: string }[] = [
  { value: 'FIXED', label: 'Fijo — monto único' },
  { value: 'PERCENTAGE', label: 'Porcentaje de la recaudación' },
  { value: 'MIXED', label: 'Mixto — monto fijo + porcentaje' },
];

function toAmountString(value?: string | number | null): string {
  if (value === null || value === undefined || value === '') return '';
  return String(value);
}

/**
 * Contract panel (task 2.2 / spec EMG-4): the ONE contract of the event,
 * saved through `PUT /api/eventos/[id]/contract`.
 *
 * Only the amount matching the selected `feeMode` is enabled (both, for
 * `MIXED`); the fee is agreed per contract with the contractor and is
 * computed ONLY at settlement — nothing on this screen calculates a fee.
 */
export function EventContractPanel({
  eventId,
  organizerId,
  contract,
}: EventContractPanelProps) {
  const router = useRouter();
  const [feeMode, setFeeMode] = useState<EventFeeMode | ''>(contract?.feeMode ?? '');
  const [fixedAmount, setFixedAmount] = useState(toAmountString(contract?.fixedAmount));
  const [percentage, setPercentage] = useState(toAmountString(contract?.percentage));
  const [notes, setNotes] = useState(contract?.notes ?? '');
  const [signedAt, setSignedAt] = useState(toDateInputValue(contract?.signedAt));
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const fixedEnabled = feeMode === 'FIXED' || feeMode === 'MIXED';
  const percentageEnabled = feeMode === 'PERCENTAGE' || feeMode === 'MIXED';

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    if (!feeMode) {
      setError('Seleccioná el modo de comisión.');
      return;
    }
    if (fixedEnabled && fixedAmount.trim() === '') {
      setError('Ingresá el monto fijo de la comisión.');
      return;
    }
    if (percentageEnabled && percentage.trim() === '') {
      setError('Ingresá el porcentaje de la comisión.');
      return;
    }

    const parsedFixed = fixedEnabled ? Number(fixedAmount) : null;
    const parsedPercentage = percentageEnabled ? Number(percentage) : null;
    if (parsedFixed !== null && (!Number.isFinite(parsedFixed) || parsedFixed < 0)) {
      setError('El monto fijo debe ser un número mayor o igual a cero.');
      return;
    }
    if (
      parsedPercentage !== null &&
      (!Number.isFinite(parsedPercentage) || parsedPercentage < 0 || parsedPercentage > 100)
    ) {
      setError('El porcentaje debe estar entre 0 y 100.');
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch(`/api/eventos/${eventId}/contract?organizerId=${organizerId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          feeMode,
          fixedAmount: parsedFixed,
          percentage: parsedPercentage,
          notes: notes.trim() || null,
          signedAt: signedAt ? new Date(signedAt).toISOString() : null,
        }),
      });

      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as EventApiErrorBody | null;
        throw new Error(data?.details || data?.error || 'No se pudo guardar el contrato');
      }

      toast.add({
        title: 'Contrato guardado',
        description: 'La comisión queda registrada para la liquidación',
        type: 'success',
      });
      router.refresh();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'No se pudo guardar el contrato');
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <form onSubmit={handleSave} className="space-y-4">
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <p className="text-sm text-muted-foreground">
        La comisión se acuerda por contrato con cada organizador. No se calcula mientras
        el evento está en venta: el importe se determina únicamente al momento de la
        liquidación.
      </p>

      <div className="space-y-2 max-w-md">
        <Label htmlFor="contract-fee-mode">Modo de comisión</Label>
        <StyledSelect
          id="contract-fee-mode"
          value={feeMode}
          onChange={(value) => setFeeMode(value as EventFeeMode | '')}
          options={FEE_MODE_OPTIONS}
          placeholder="Seleccioná el modo de comisión"
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="contract-fixed-amount">Monto fijo</Label>
          <Input
            id="contract-fixed-amount"
            type="number"
            min="0"
            step="0.01"
            value={fixedAmount}
            onChange={(e) => setFixedAmount(e.target.value)}
            disabled={!fixedEnabled}
            placeholder={fixedEnabled ? '0' : '—'}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="contract-percentage">Porcentaje</Label>
          <Input
            id="contract-percentage"
            type="number"
            min="0"
            max="100"
            step="0.1"
            value={percentage}
            onChange={(e) => setPercentage(e.target.value)}
            disabled={!percentageEnabled}
            placeholder={percentageEnabled ? '0' : '—'}
          />
        </div>
      </div>

      <div className="space-y-2 max-w-md">
        <Label htmlFor="contract-signed-at">Fecha de firma</Label>
        <Input
          id="contract-signed-at"
          type="date"
          value={signedAt}
          onChange={(e) => setSignedAt(e.target.value)}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="contract-notes">Observaciones</Label>
        <Textarea
          id="contract-notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          placeholder="Condiciones acordadas con el organizador"
        />
      </div>

      <Button type="submit" disabled={isSaving}>
        {isSaving ? 'Guardando…' : 'Guardar contrato'}
      </Button>
    </form>
  );
}
