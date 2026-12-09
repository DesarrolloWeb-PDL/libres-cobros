'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, LogIn } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/**
 * PIN login form for event staff (task 6.4). Posts `{eventId, name, pin}` to
 * `/api/event-staff/login`; on success the route sets the
 * `event_staff_session` cookie and the form navigates to the handover screen.
 *
 * The API answers ONE generic 401 for "no such person" and "wrong PIN" (no
 * enumeration, spec STA-2), so the form simply shows its message: nothing
 * here can reveal whether the event or the assignment exists.
 */

interface StaffLoginScreenProps {
  eventId: string;
}

export function StaffLoginScreen({ eventId }: StaffLoginScreenProps) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setIsLoading(true);

    try {
      const response = await fetch('/api/event-staff/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId, name, pin }),
      });

      if (!response.ok) {
        const data = await response.json().catch(() => null);
        // 404 = gate off or missing route (D9): show neutral copy, never the
        // raw body, so the form cannot echo a gate-specific answer.
        throw new Error(
          response.status === 404
            ? 'Servicio no disponible'
            : typeof data?.error === 'string' && data.error
              ? data.error
              : 'No se pudo iniciar sesión'
        );
      }

      router.push(`/event-staff/${eventId}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo iniciar sesión');
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-accent/10">
            <LogIn className="size-6 text-accent" />
          </div>
          <CardTitle className="text-xl">Acceso de personal</CardTitle>
          <CardDescription>Ingresa tu nombre y PIN del evento para continuar.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="staff-name">Nombre</Label>
              <Input
                id="staff-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoComplete="username"
                required
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="staff-pin">PIN</Label>
              <Input
                id="staff-pin"
                type="password"
                value={pin}
                onChange={(event) => setPin(event.target.value)}
                autoComplete="current-password"
                required
              />
            </div>

            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}

            <Button type="submit" className="w-full" disabled={isLoading}>
              {isLoading ? (
                <Loader2 className="mr-2 size-4 animate-spin" />
              ) : (
                <LogIn className="mr-2 size-4" />
              )}
              Ingresar
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
