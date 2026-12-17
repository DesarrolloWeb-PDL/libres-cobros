'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { signIn } from 'next-auth/react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

const LoginSchema = z.object({
  email: z.string().email('Ingresá un email válido'),
  password: z.string().min(1, 'La contraseña es obligatoria'),
});

type LoginFormProps = {
  /**
   * True when the auth-api bridge (`AUTH_API_URL`) is active. The server
   * wrapper passes ONLY this boolean — the bridge URL itself never crosses
   * into the client bundle. When false, the OAuth block is not rendered.
   */
  oauthEnabled?: boolean;
  /** Server-rendered OAuth buttons, present only when the bridge is active. */
  children?: React.ReactNode;
};

export function LoginForm({ oauthEnabled = false, children }: LoginFormProps) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [globalError, setGlobalError] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrors({});
    setGlobalError('');

    const parsed = LoginSchema.safeParse({ email, password });
    if (!parsed.success) {
      const fieldErrors: Record<string, string> = {};
      parsed.error.issues.forEach((err) => {
        if (err.path[0]) {
          fieldErrors[err.path[0] as string] = err.message;
        }
      });
      setErrors(fieldErrors);
      return;
    }

    setIsLoading(true);

    try {
      const result = await signIn('credentials', {
        email,
        password,
        redirect: false,
        callbackUrl: '/admin',
      });

      if (result?.error) {
        // next-auth returns "CredentialsSignin" for generic credential failures;
        // custom messages thrown by authorize() arrive here verbatim.
        setGlobalError(
          result.error === 'CredentialsSignin'
            ? 'Email o contraseña incorrectos'
            : result.error
        );
      } else if (result?.ok) {
        router.push('/admin');
        router.refresh();
      }
    } catch {
      setGlobalError('Ocurrió un error al iniciar sesión');
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="admin@libres.com"
            aria-invalid={!!errors.email}
          />
          {errors.email && (
            <p className="text-sm text-destructive">{errors.email}</p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="password">Contraseña</Label>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            aria-invalid={!!errors.password}
          />
          {errors.password && (
            <p className="text-sm text-destructive">{errors.password}</p>
          )}
        </div>

        {globalError && (
          <p className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
            {globalError}
          </p>
        )}

        <Button type="submit" className="w-full" disabled={isLoading}>
          {isLoading ? 'Ingresando...' : 'Ingresar'}
        </Button>
      </form>

      {/* OAuth entry points are rendered server-side and handed over as
          children; this block only gates them behind the bridge flag. */}
      {oauthEnabled && children && (
        <div className="mt-4 space-y-2">
          <div className="relative text-center text-xs text-muted-foreground">
            <span className="relative z-10 bg-card px-2">o continuá con</span>
            <span
              aria-hidden="true"
              className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border"
            />
          </div>
          {children}
        </div>
      )}
    </>
  );
}
