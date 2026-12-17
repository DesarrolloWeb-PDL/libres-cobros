'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { signIn } from 'next-auth/react';
import { Loader2 } from 'lucide-react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { buttonVariants } from '@/components/ui/button';
import { Logo } from '@/components/Logo';
import { Wordmark } from '@/components/Wordmark';

type Status = 'working' | 'error';

/**
 * Landing point of the auth-api OAuth redirects
 * (`<FRONTEND_URL>/oauth/callback#access_token=...&refresh_token=...`).
 *
 * The fragment is read once and scrubbed immediately (history.replaceState)
 * so tokens never linger in the address bar, the history stack, or a
 * screenshot. The access token is handed to the credentials provider, which
 * verifies it LOCALLY with jose before any session exists — this page never
 * trusts the fragment on its own. Tokens are never logged.
 */
export default function OAuthCallbackPage() {
  const router = useRouter();
  const [status, setStatus] = useState<Status>('working');
  const startedRef = useRef(false);

  useEffect(() => {
    // React 18 StrictMode runs effects twice in development; signIn must
    // happen exactly once per callback.
    if (startedRef.current) {
      return;
    }
    startedRef.current = true;

    const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const accessToken = params.get('access_token');

    // Scrub the fragment before any async work: no token ever stays in the
    // URL, the history stack, or a screenshot.
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${window.location.search}`
    );

    (async () => {
      if (!accessToken) {
        setStatus('error');
        return;
      }

      try {
        const result = await signIn('credentials', { accessToken, redirect: false });

        if (result?.error) {
          // Same generic failure as a wrong password: verify failed, no
          // matching local account, or auth-api/bridge problems.
          setStatus('error');
          return;
        }

        router.replace('/admin/eventos');
        router.refresh();
      } catch {
        setStatus('error');
      }
    })();
  }, [router]);

  const isWorking = status === 'working';

  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <Card className="w-full">
        <CardHeader className="flex flex-col items-center gap-3 text-center">
          <Link href="/" aria-label="Ir al inicio">
            <Logo size={56} showScroll={false} />
          </Link>
          <h1 className="text-xl font-bold"><Wordmark /></h1>
          {isWorking ? (
            <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
              Ingresando con tu cuenta…
            </p>
          ) : (
            <>
              <h2 className="text-base font-medium">No pudimos iniciar sesión</h2>
              <p className="text-sm text-muted-foreground">
                El inicio de sesión con Google o Facebook falló. Volvé a intentarlo
                desde la pantalla de inicio de sesión.
              </p>
            </>
          )}
        </CardHeader>
        {!isWorking && (
          <CardContent className="text-center">
            <Link
              href="/login"
              className={buttonVariants({ variant: 'outline', className: 'w-full' })}
            >
              Volver a iniciar sesión
            </Link>
          </CardContent>
        )}
      </Card>
    </div>
  );
}
