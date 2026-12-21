'use client'

import { useEffect } from 'react';
import Link from 'next/link';

/** Server-rendered errors arrive with a `digest` instead of a real message. */
function readDigest(error: unknown): string | null {
  if (error instanceof Error) {
    const { digest } = error as Error & { digest?: unknown };
    return typeof digest === 'string' ? digest : null;
  }
  return null;
}

export default function RouteError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const digest = readDigest(error);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-6 py-16">
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-8 text-center">
        <p className="mb-3 font-mono text-xs tracking-[0.2em] uppercase text-accent">
          Error
        </p>
        <h1 className="mb-3 text-2xl font-heading font-extrabold tracking-tight">
          No pudimos cargar esta pantalla
        </h1>
        <p className="mb-7 text-sm leading-relaxed text-muted-foreground">
          Es un problema momentáneo del servicio y tus datos no se perdieron.
          Probá de nuevo en unos segundos.
        </p>

        <div className="flex flex-col gap-3">
          <button
            type="button"
            onClick={() => retry()}
            className="inline-flex items-center justify-center rounded-lg bg-accent px-6 py-3 font-medium text-white transition-colors hover:bg-accent/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            Intentar de nuevo
          </button>
          <Link
            href="/"
            className="inline-flex items-center justify-center rounded-lg border border-border px-6 py-3 font-medium transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            Volver al inicio
          </Link>
        </div>

        {digest && (
          <p className="mt-6 font-mono text-xs text-muted-foreground">
            Código de referencia: {digest}
          </p>
        )}
      </div>
    </div>
  );
}
