'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Plus, UsersRound } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { toast } from '@/components/ui/toast';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import type { EventApiErrorBody, OrganizerListRow } from './types';

interface EventOrganizerListProps {
  organizers: OrganizerListRow[];
}

/**
 * Standalone organizers table (maintainer-approved surface): Nombre, Email,
 * the server-resolved Cobro chip and a per-row link to the detail page.
 * The create dialog posts ONLY `{ name, email }` — an organizer is a group of
 * people, never an institution, so no club field exists anywhere here.
 * After a create the list re-syncs through `router.refresh()` (house pattern).
 */
export function EventOrganizerList({ organizers }: EventOrganizerListProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setError(null);
      setName('');
      setEmail('');
    }
  }

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const response = await fetch('/api/eventos/organizers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email }),
      });

      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as EventApiErrorBody | null;
        throw new Error(data?.details || data?.error || 'No se pudo crear el organizador');
      }

      toast.add({
        title: 'Organizador creado',
        description: `El organizador "${name}" ya está disponible.`,
        type: 'success',
      });
      handleOpenChange(false);
      router.refresh();
    } catch (createError) {
      setError(
        createError instanceof Error
          ? createError.message
          : 'No se pudo crear el organizador'
      );
    } finally {
      setSaving(false);
    }
  }

  const createButton = (
    <Button type="button" onClick={() => handleOpenChange(true)}>
      <Plus className="mr-2 size-4" />
      Crear organizador
    </Button>
  );

  if (organizers.length === 0) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">0 organizadores</p>
          {createButton}
        </div>
        <EmptyState
          icon={UsersRound}
          title="Todavía no hay organizadores"
          description="Creá el primer organizador para empezar a cargar sus eventos."
        />
        <CreateDialog
          open={open}
          onOpenChange={handleOpenChange}
          name={name}
          email={email}
          error={error}
          saving={saving}
          onNameChange={setName}
          onEmailChange={setEmail}
          onSubmit={handleCreate}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          {organizers.length} organizador{organizers.length !== 1 ? 'es' : ''}
        </p>
        {createButton}
      </div>

      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nombre</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Cobro</TableHead>
              <TableHead className="w-24 text-right">
                <span className="sr-only">Acciones</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {organizers.map((organizer) => (
              <TableRow key={organizer.id}>
                <TableCell className="font-medium">{organizer.name}</TableCell>
                <TableCell className="text-muted-foreground">
                  {organizer.email || '—'}
                </TableCell>
                <TableCell>
                  <Badge variant={organizer.cobroConfigured ? 'default' : 'outline'}>
                    {organizer.cobroConfigured ? 'Configurado' : 'Pendiente'}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  <Link
                    href={`/admin/eventos/organizadores/${organizer.id}`}
                    className={cn(buttonVariants({ variant: 'outline', size: 'sm' }))}
                  >
                    Gestionar
                  </Link>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <CreateDialog
        open={open}
        onOpenChange={handleOpenChange}
        name={name}
        email={email}
        error={error}
        saving={saving}
        onNameChange={setName}
        onEmailChange={setEmail}
        onSubmit={handleCreate}
      />
    </div>
  );
}

interface CreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  email: string;
  error: string | null;
  saving: boolean;
  onNameChange: (value: string) => void;
  onEmailChange: (value: string) => void;
  onSubmit: (event: React.FormEvent) => void;
}

/** Compact create dialog: Nombre + Email, nothing else (house pattern). */
function CreateDialog({
  open,
  onOpenChange,
  name,
  email,
  error,
  saving,
  onNameChange,
  onEmailChange,
  onSubmit,
}: CreateDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={onSubmit} className="space-y-4">
        <DialogHeader>
          <DialogTitle>Crear organizador</DialogTitle>
          <DialogDescription>
            Un organizador es el grupo que organiza los eventos. Podés cargar sus datos de
            contacto ahora.
          </DialogDescription>
        </DialogHeader>

        {error && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="space-y-2">
          <Label htmlFor="organizer-name">Nombre</Label>
          <Input
            id="organizer-name"
            value={name}
            onChange={(event) => onNameChange(event.target.value)}
            required
            placeholder="Ej.: Cooperativa de Barrio"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="organizer-email">Email de contacto</Label>
          <Input
            id="organizer-email"
            type="email"
            value={email}
            onChange={(event) => onEmailChange(event.target.value)}
            placeholder="opcional@ejemplo.com"
          />
          <p className="text-xs text-muted-foreground">Opcional.</p>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? 'Creando…' : 'Crear organizador'}
          </Button>
        </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
