'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, Key, Loader2, Palette, ReceiptText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { StyledSelect } from '@/components/ui/styled-select';
import { toast } from '@/components/ui/toast';
import { TempPasswordDialog } from '@/components/admin/TempPasswordDialog';
import type { ClubListItem } from '@/types/club';

interface InstitutionFormProps {
  club: ClubListItem;
}

export function InstitutionForm({ club }: InstitutionFormProps) {
  const router = useRouter();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResettingPassword, setIsResettingPassword] = useState(false);
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [name, setName] = useState(club.name);
  const [siglas, setSiglas] = useState(club.siglas || '');
  const [phone, setPhone] = useState(club.phone || '');
  const [slug, setSlug] = useState(club.slug);
  const [status, setStatus] = useState<'ACTIVE' | 'INACTIVE'>(
    club.status as 'ACTIVE' | 'INACTIVE'
  );
  const [cuit, setCuit] = useState(club.cuit ?? '');
  const [ivaCondicion, setIvaCondicion] = useState<'CF' | 'MONO' | 'RI' | 'EXENTO'>(
    (club.ivaCondicion as 'CF' | 'MONO' | 'RI' | 'EXENTO') ?? 'CF'
  );
  const [bgColor, setBgColor] = useState<string>(club.bgColor ?? '#f8fafc');
  const [landingEnabled, setLandingEnabled] = useState<boolean>(club.landingEnabled ?? false);
  const [feeGenerationStart, setFeeGenerationStart] = useState(
    club.feeGenerationStart ?? ''
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setIsSubmitting(true);

    try {
      const response = await fetch(`/api/admin/clubs/${club.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          siglas: siglas || null,
          phone: phone || null,
          slug,
          status,
          cuit: cuit.trim() || null,
          ivaCondicion,
          bgColor,
          landingEnabled,
          feeGenerationStart: feeGenerationStart || null,
        }),
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'Error al actualizar la institución');
      }

      toast.add({
        title: 'Institución actualizada',
        description: `La institución "${name}" fue actualizada correctamente`,
        type: 'success',
      });

      router.push('/admin/instituciones');
    } catch (error) {
      toast.add({
        title: 'Error',
        description: error instanceof Error ? error.message : 'No se pudo actualizar la institución',
        type: 'error',
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleDeactivate() {
    if (!confirm('¿Desactivar esta institución? Los datos no se eliminarán.')) return;

    setIsSubmitting(true);

    try {
      const response = await fetch(`/api/admin/clubs/${club.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'INACTIVE' }),
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'Error al desactivar la institución');
      }

      toast.add({
        title: 'Institución desactivada',
        description: `La institución "${name}" fue desactivada`,
        type: 'success',
      });

      router.push('/admin/instituciones');
    } catch (error) {
      toast.add({
        title: 'Error',
        description: error instanceof Error ? error.message : 'No se pudo desactivar la institución',
        type: 'error',
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleResetPassword() {
    if (!confirm('¿Blanquear la clave del administrador de esta institución? Se generará una contraseña temporal que deberá cambiar en el próximo login.')) return;

    setIsResettingPassword(true);

    try {
      const response = await fetch(`/api/admin/clubs/${club.id}/reset-password`, {
        method: 'POST',
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Error al blanquear la clave');
      }

      setTempPassword(data.tempPassword);
    } catch (error) {
      toast.add({
        title: 'Error',
        description: error instanceof Error ? error.message : 'No se pudo blanquear la clave',
        type: 'error',
      });
    } finally {
      setIsResettingPassword(false);
    }
  }

  return (
    <div className="space-y-6">
      <Link href="/admin/instituciones" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors -ml-2">
        <ArrowLeft className="size-4" />
        Volver
      </Link>

      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="space-y-2">
          <Label htmlFor="name" className="text-sm font-medium">Nombre</Label>
          <Input
            id="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className="h-10"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="siglas" className="text-sm font-medium">Siglas (opcional)</Label>
          <Input
            id="siglas"
            value={siglas}
            onChange={(e) => setSiglas(e.target.value)}
            placeholder="Ej: LDC"
            maxLength={10}
            className="h-10"
          />
          <p className="text-xs text-muted-foreground">
            Acrónimo que se muestra en el selector de instituciones
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="phone" className="text-sm font-medium">Teléfono de contacto</Label>
          <Input
            id="phone"
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="Ej: +54 11 1234-5678"
            className="h-10"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="slug" className="text-sm font-medium">Identificador URL</Label>
          <Input
            id="slug"
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            required
            className="h-10"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="feeGenerationStart" className="text-sm font-medium">
            Inicio de generación de cuotas
          </Label>
          <Input
            id="feeGenerationStart"
            type="date"
            value={feeGenerationStart}
            onChange={(e) => setFeeGenerationStart(e.target.value)}
            className="h-10"
          />
          <p className="text-xs text-muted-foreground">
            Fecha desde la que empiezan a generarse las cuotas de esta institución.
            Si la dejás vacía, arranca el <strong>mes siguiente</strong> al alta.
          </p>
        </div>

        <div className="space-y-2">
          <Label className="text-sm font-medium">Estado</Label>
          <StyledSelect
            value={status}
            onChange={(v) => setStatus(v as 'ACTIVE' | 'INACTIVE')}
            options={[
              { value: 'ACTIVE', label: 'Activo' },
              { value: 'INACTIVE', label: 'Inactivo' },
            ]}
            className="h-10"
          />
        </div>

        <div className="space-y-3 rounded-xl border bg-muted/30 p-4">
          <div className="flex items-center gap-2">
            <ReceiptText className="size-4 text-muted-foreground" />
            <Label className="text-sm font-medium">Datos fiscales (SaaS / ARCA)</Label>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="cuit" className="text-sm font-medium">CUIT</Label>
              <Input
                id="cuit"
                type="text"
                inputMode="numeric"
                maxLength={11}
                value={cuit}
                onChange={(e) => setCuit(e.target.value.replace(/\D/g, '').slice(0, 11))}
                placeholder="Ej: 30712345678"
                className="h-10"
              />
              <p className="text-xs text-muted-foreground">
                11 dígitos, sin guiones. Requerido para emitir comprobantes ante ARCA.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="ivaCondicion" className="text-sm font-medium">Condición ante IVA</Label>
              <StyledSelect
                value={ivaCondicion}
                onChange={(v) => setIvaCondicion(v as 'CF' | 'MONO' | 'RI' | 'EXENTO')}
                options={[
                  { value: 'CF', label: 'Consumidor Final' },
                  { value: 'MONO', label: 'Monotributo' },
                  { value: 'RI', label: 'Responsable Inscripto' },
                  { value: 'EXENTO', label: 'Exento' },
                ]}
                className="h-10"
              />
            </div>
          </div>
        </div>

        <div className="space-y-3 rounded-xl border bg-muted/30 p-4">
          <div className="flex items-center gap-2">
            <Palette className="size-4 text-muted-foreground" />
            <Label className="text-sm font-medium">Apariencia</Label>
          </div>
          <div className="space-y-2">
            <Label htmlFor="bgColor" className="text-sm font-medium">Color de fondo del panel</Label>
            <div className="flex gap-2">
              <input
                id="bgColor"
                type="color"
                value={bgColor}
                onChange={(e) => setBgColor(e.target.value)}
                className="w-10 h-10 rounded-lg border cursor-pointer"
              />
              <Input
                type="text"
                value={bgColor}
                onChange={(e) => setBgColor(e.target.value)}
                placeholder="#f8fafc"
                className="h-10 flex-1"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Color de fondo que se aplica al panel de administración de esta institución.
            </p>
          </div>
        </div>

        <div className="border-t pt-4">
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              className="size-4 rounded border-gray-300"
              checked={landingEnabled}
              onChange={(e) => setLandingEnabled(e.target.checked)}
            />
            Habilitar la landing de esta institución
          </label>
          <p className="mt-1 text-xs text-muted-foreground">
            Mientras esté deshabilitada, el administrador de la institución no ve ni puede editar
            Panel → Landing. El super admin siempre tiene acceso.
          </p>
        </div>

        <div className="flex gap-3 pt-4">
          <Button type="submit" disabled={isSubmitting} className="gap-2">
            {isSubmitting && <Loader2 className="size-4 animate-spin" />}
            {isSubmitting ? 'Guardando...' : 'Guardar cambios'}
          </Button>
          {club.status === 'ACTIVE' && (
            <Button
              type="button"
              variant="destructive"
              onClick={handleDeactivate}
              disabled={isSubmitting}
            >
              Desactivar institución
            </Button>
          )}
        </div>
      </form>

      {/* Password Reset Section */}
      <div className="border-t pt-6">
        <h3 className="text-base font-semibold mb-2">Seguridad</h3>
        <p className="text-sm text-muted-foreground mb-4">
          Blanquear la clave del administrador de esta institución. Se generará una contraseña temporal que deberá cambiar en el próximo login.
        </p>
        <Button
          variant="outline"
          onClick={handleResetPassword}
          disabled={isResettingPassword}
          className="gap-2"
        >
          {isResettingPassword ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Key className="size-4" />
          )}
          {isResettingPassword ? 'Procesando...' : 'Blanquear clave'}
        </Button>
      </div>

      <TempPasswordDialog
        open={tempPassword !== null}
        onOpenChange={(open) => {
          if (!open) setTempPassword(null);
        }}
        tempPassword={tempPassword ?? ''}
      />
    </div>
  );
}
