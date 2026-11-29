# Landing template — source of truth

Single source of truth for every institution landing (static, no build step).
Each landing is a copy of this folder in its own repository (see
`config.js` for the institution slug).

## How to enable a new landing

1. Copy this folder to `PROYECTOS/landing-<slug>/`.
2. Edit `config.js`: set the institution `slug` (and `apiBase` per environment).
3. Serve the folder with any static server (local preview:
   `node landing-server2.cjs <folder> <port>`).
4. Create its GitHub repo and push.
5. In the app: `Panel → Landing` → manage content for that institution.

## Rules

- **Never edit a landing copy directly.** Change these files here first, verify,
  commit, then propagate the change to every existing landing copy
  (`index.html`, `styles.css`, `app.js` are identical across landings;
  only `config.js` differs — one per institution).
- `config.js` is intentionally NOT shared: it carries the institution slug.
- Keep files BOM-less UTF-8. Never round-trip these files through PowerShell
  `Get-Content`/`Set-Content` (it corrupts UTF-8).

## What lives where

| Concern | Lives in |
|---|---|
| API schema, validation, URL building | `libres-cobros` app (applies to ALL institutions) |
| Admin editor UI (`Panel → Landing`) | `libres-cobros` app (applies to ALL institutions) |
| Static rendering, styles, social icons | This template (propagated to each landing copy) |
| Institution content | Database, via `Panel → Landing` |
