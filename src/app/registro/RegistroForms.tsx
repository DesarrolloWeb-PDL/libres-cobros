'use client';

import { useState } from 'react';
import Link from 'next/link';
import { z } from 'zod';
import { Loader2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RegistrationForm } from '@/components/auth/RegistrationForm';

/**
 * Dual registration entry for `/registro`: a Club (the existing form,
 * untouched) and an organizer account (events-first — ZERO club fields).
 * The organizer flow posts `kind: 'organizer'` to `/api/register`, which
 * creates the AdminUser and its first EventOrganizer in one transaction.
 */
const OrganizerSchema = z.object({
  name: z.string().min(1, 'El nombre del grupo u organización es obligatorio'),
  email: z.string().email('Ingresá un email válido'),
  password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres'),
});

type Mode = 'club' | 'organizer';

function OrganizerRegistrationForm() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [globalError, setGlobalError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [created, setCreated] = useState(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrors({});
    setGlobalError('');

    const parsed = OrganizerSchema.safeParse({ name, email, password });
    if (!parsed.success) {
      const fieldErrors: Record<string, string> = {};
      parsed.error.issues.forEach((err) => {
        const key = err.path[0];
        if (key && !(key in fieldErrors)) {
          fieldErrors[key as string] = err.message;
        }
      });
      setErrors(fieldErrors);
      return;
    }

    setIsLoading(true);

    try {
      const response = await fetch('/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'organizer', ...parsed.data }),
      });

      const data = await response.json();

      if (!response.ok) {
        setGlobalError(data.error || 'No se pudo crear la cuenta');
        return;
      }

      setCreated(true);
    } catch {
      setGlobalError('Ocurrió un error inesperado. Intentá de nuevo más tarde.');
    } finally {
      setIsLoading(false);
    }
  }

  if (created) {
    return (
      <Card className="w-full">
        <CardHeader className="text-center">
          <CardTitle>Cuenta creada</CardTitle>
          <CardDescription>
            Ya podés iniciar sesión con tu email y tu contraseña para organizar tus eventos.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Link href="/login" className={`${buttonVariants({ className: 'w-full' })}`}>
            Iniciar sesión
          </Link>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="w-full">
      <CardHeader className="text-center">
        <CardTitle>Crear cuenta de organizador</CardTitle>
        <CardDescription>
          Sin institución ni datos de club: solo tu grupo y tus eventos.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="organizer-name">Nombre del grupo u organización</Label>
            <Input
              id="organizer-name"
              name="name"
              type="text"
              autoComplete="organization"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Peña Vecinal"
              aria-invalid={!!errors.name}
              disabled={isLoading}
            />
            {errors.name && <p className="text-sm text-destructive">{errors.name}</p>}
          </div>

          <div className="space-y-2">
            <Label htmlFor="organizer-email">Email</Label>
            <Input
              id="organizer-email"
              name="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="organizador@ejemplo.com"
              aria-invalid={!!errors.email}
              disabled={isLoading}
            />
            {errors.email && <p className="text-sm text-destructive">{errors.email}</p>}
          </div>

          <div className="space-y-2">
            <Label htmlFor="organizer-password">Contraseña</Label>
            <Input
              id="organizer-password"
              name="password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              aria-invalid={!!errors.password}
              disabled={isLoading}
            />
            {errors.password && <p className="text-sm text-destructive">{errors.password}</p>}
          </div>

          {globalError && (
            <p className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
              {globalError}
            </p>
          )}

          <Button type="submit" className="w-full" disabled={isLoading}>
            {isLoading ? (
              <>
                <Loader2 className="mr-2 size-4 animate-spin" />
                Creando cuenta...
              </>
            ) : (
              'Crear cuenta'
            )}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export function RegistroForms() {
  const [mode, setMode] = useState<Mode>('club');

  return (
    <div className="space-y-4">
      <div
        role="group"
        aria-label="Tipo de cuenta"
        className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-muted p-1"
      >
        <button
          type="button"
          aria-pressed={mode === 'club'}
          onClick={() => setMode('club')}
          className={`rounded-md px-3 py-2 text-sm font-medium transition-colors ${
            mode === 'club'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          Club
        </button>
        <button
          type="button"
          aria-pressed={mode === 'organizer'}
          onClick={() => setMode('organizer')}
          className={`rounded-md px-3 py-2 text-sm font-medium transition-colors ${
            mode === 'organizer'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          Organizador de eventos
        </button>
      </div>

      {mode === 'club' ? <RegistrationForm /> : <OrganizerRegistrationForm />}
    </div>
  );
}
