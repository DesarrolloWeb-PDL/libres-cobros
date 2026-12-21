'use client'

/* global-error replaces the root layout, so it renders its own document and
   does NOT load globals.css. Styling must be self-contained here. */
const styles = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    background: #f8fafc;
    color: #001a40;
    text-align: center;
  }
  main { max-width: 26rem; }
  .kicker {
    margin: 0 0 12px;
    font-size: 0.75rem;
    letter-spacing: 0.2em;
    text-transform: uppercase;
    color: #582694;
  }
  h1 { margin: 0 0 12px; font-size: 1.5rem; line-height: 1.25; }
  p { margin: 0 0 24px; font-size: 0.95rem; line-height: 1.6; color: #475569; }
  button {
    padding: 12px 24px;
    border: 0;
    border-radius: 8px;
    background: #582694;
    color: #fff;
    font-size: 1rem;
    font-weight: 600;
    cursor: pointer;
  }
  button:focus-visible { outline: 2px solid #582694; outline-offset: 2px; }
  @media (prefers-color-scheme: dark) {
    body { background: #001a40; color: #f8fafc; }
    .kicker { color: #d8b4fe; }
    p { color: #cbd5e1; }
    button { background: #ad42af; }
    button:focus-visible { outline-color: #ad42af; }
  }
`;

/** Server-rendered errors arrive with a `digest` instead of a real message. */
function readDigest(error: unknown): string | null {
  if (error instanceof Error) {
    const { digest } = error as Error & { digest?: unknown };
    return typeof digest === 'string' ? digest : null;
  }
  return null;
}

export default function GlobalError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  const digest = readDigest(error);

  return (
    <html lang="es">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Libres Cobros</title>
        <style>{styles}</style>
      </head>
      <body>
        <main>
          <p className="kicker">Libres Cobros</p>
          <h1>No pudimos cargar la aplicación</h1>
          <p>
            Hay un problema momentáneo del servicio y tus datos no se perdieron.
            Probá de nuevo en unos segundos.
          </p>
          <button type="button" onClick={() => retry()}>
            Intentar de nuevo
          </button>
          {digest && (
            <p style={{ marginTop: 24, fontSize: '0.75rem' }}>
              Código de referencia: {digest}
            </p>
          )}
        </main>
      </body>
    </html>
  );
}
