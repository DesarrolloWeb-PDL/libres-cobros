import Link from 'next/link';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { buttonVariants } from '@/components/ui/button';
import { Logo } from '@/components/Logo';
import { Wordmark } from '@/components/Wordmark';
import { LoginForm } from '@/components/LoginForm';

/**
 * Server wrapper for the login form. It reads the auth-api bridge flag and
 * hands the client form ONLY a boolean — `AUTH_API_URL` itself never crosses
 * into the client bundle. The OAuth anchors are rendered here (server-side)
 * from the same flag, so dormant deployments (bridge inactive) render
 * nothing new.
 */
export default function AdminLoginPage() {
  const authApiUrl = process.env.AUTH_API_URL?.replace(/\/+$/, '') || null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col items-center gap-3">
        <Link href="/" aria-label="Ir al inicio">
          <Logo size={64} showScroll={false} />
        </Link>
        <div className="text-center">
          <h1 className="text-2xl font-bold"><Wordmark /></h1>
          <p className="text-sm text-muted-foreground">Sistema de administración de instituciones</p>
        </div>
      </div>

      <Card>
        <CardHeader className="text-center">
          <CardTitle>Iniciar Sesión</CardTitle>
          <CardDescription>Ingresá tus credenciales para continuar</CardDescription>
        </CardHeader>
        <CardContent>
          <LoginForm oauthEnabled={authApiUrl !== null}>
            {authApiUrl && (
              <div className="space-y-2">
                <a
                  href={`${authApiUrl}/auth/google`}
                  className={buttonVariants({ variant: 'outline', className: 'w-full' })}
                >
                  Continuar con Google
                </a>
                <a
                  href={`${authApiUrl}/auth/facebook`}
                  className={buttonVariants({ variant: 'outline', className: 'w-full' })}
                >
                  Continuar con Facebook
                </a>
              </div>
            )}
          </LoginForm>
        </CardContent>
      </Card>

      {/* Exit paths for everyone else who lands here: members, prospects and
          locked-out admins (there is no self-service password recovery). */}
      <div className="space-y-3 text-center">
        <Link
          href="/pagos"
          className="inline-flex items-center justify-center gap-1.5 text-sm font-medium text-foreground transition-colors hover:text-accent"
        >
          ¿Sos socio? Entrá al Portal de socios
          <span aria-hidden="true">→</span>
        </Link>
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <Link
            href="/registro"
            className="transition-colors underline-offset-4 hover:text-foreground hover:underline"
          >
            ¿Todavía no tenés cuenta? Registrar mi club
          </Link>
          <span aria-hidden="true" className="text-muted-foreground/50">
            ·
          </span>
          <Link
            href="/registro"
            className="transition-colors underline-offset-4 hover:text-foreground hover:underline"
          >
            ¿Organizás eventos? Creá tu cuenta de organizador
          </Link>
          <span aria-hidden="true" className="text-muted-foreground/50">
            ·
          </span>
          <Link
            href="/soporte"
            className="transition-colors underline-offset-4 hover:text-foreground hover:underline"
          >
            ¿Problemas para entrar? Soporte
          </Link>
        </div>
      </div>
    </div>
  );
}
