# Landing template — source of truth

Single source of truth for every institution landing (static, no build step).
Each landing is a copy of ONE variant folder in its own repository.

## Structure

```
landing-template/
├── engine/app.js          # shared JS engine (fetches API, renders content)
├── variants/
│   ├── salgueiro/         # option 1 — bold/sporty: Anton display, fullscreen
│   │                      #   gradient hero, ticker, card grids, watermarks
│   ├── editorial/         # option 2 — classic/elegant: Fraunces+Inter, split
│   │                      #   hero, event list rows, roster, paper palette
│   └── impacto/           # option 3 — dark/bold: Archivo Black+Space Grotesk,
│                          #   asymmetric grid, brand color blocks, outlined watermarks
├── config.js              # placeholder (slug per institution)
└── README.md
```

Every variant honors the SAME DOM contract (the24 element ids the engine
requires) and consumes `--primary/--secondary/--accent` brand variables, so
any variant works with any institution's content and colors.

## How to enable a new landing

1. Pick a variant and copy its `index.html` + `styles.css`, plus
   `engine/app.js`, to `PROYECTOS/landing-<slug>/`.
2. Add `config.js` with the institution `slug` (and `apiBase` per environment).
3. Serve with any static server (local preview:
   `node landing-server2.cjs <folder> <port>`).
4. Create its GitHub repo and push.
5. In the app: `Panel → Landing` → manage content for that institution.

## Rules

- **Never edit a landing copy directly.** Change the variant files here first,
  verify, commit, then propagate to every existing landing copy
  (`index.html`, `styles.css`, `app.js` are identical across landings using the
  same variant; only `config.js` differs — one per institution).
- **Demo copies for the admin gallery** live in `libres-cobros/public/disenos/<variant>/`
  (index.html, styles.css, app.js + a same-origin `config.js`). After changing a
  variant or the engine, re-copy those files there too — they power the
  "Diseños de landing" card in `Panel → Landing` and the `/disenos/<variant>/index.html`
  live previews (same-origin API, demo content of `club-zum-zum`).
- `config.js` is intentionally NOT shared: it carries the institution slug.
- Keep files BOM-less UTF-8. Never round-trip these files through PowerShell
  `Get-Content`/`Set-Content` (it corrupts UTF-8).
- Changing `engine/app.js` affects ALL landings of ALL variants: run the E2E
  suites (`verify-landing-full`, `verify-sections`, `verify-social`,
  `verify-club-libres`) before propagating.

## What lives where

| Concern | Lives in |
|---|---|
| API schema, validation, URL building | `libres-cobros` app (applies to ALL institutions) |
| Admin editor UI (`Panel → Landing`) | `libres-cobros` app (applies to ALL institutions) |
| JS engine (content rendering) | `landing-template/engine/app.js` (all variants) |
| Visual design / layout | `landing-template/variants/<variant>/` |
| Institution content | Database, via `Panel → Landing` |
