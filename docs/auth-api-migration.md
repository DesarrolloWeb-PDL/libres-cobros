# Migrating login to the standalone auth-api service

This project can delegate credential checking to the standalone `auth-api`
service (Fastify · argon2id · JWT). The mode is selected by a single
environment variable — nothing else changes:

| `AUTH_API_URL` | Login behavior |
| --- | --- |
| **unset** | Legacy flow: bcrypt against the local `AdminUser.passwordHash` (byte-identical to pre-migration behavior) |
| **set** | Bridge flow: credentials are proxied to `POST ${AUTH_API_URL}/login`; the returned access token is verified locally with `jose` |

The session layer (NextAuth JWT, `session.user.id/institutionId/role`) and all
scoping (organizer `ownerUserId`, club `institutionId`) are unchanged in both
modes. Only the password check and the identity source move.

## Security properties of the bridge

- The password is sent **only** to `AUTH_API_URL` and is never stored,
  hashed, logged, or echoed by this project. Local bcrypt never sees it.
- The access token is verified **locally** with `jose` against
  `AUTH_JWT_SECRET` (`issuer: 'auth-api'`, `audience: 'api-clients'`) —
  unverified claims are never trusted.
- **No auto-provisioning**: a valid auth-api login whose email matches no
  local `AdminUser` is rejected with the same generic error as a wrong
  password (no account-existence oracle).
- Every failure (auth-api down, bad token, unknown email, wrong password)
  produces the same generic error on the login form.

## Deployment steps

1. **Host auth-api** on its own host/port following its README
   (`DATABASE_URL`, `JWT_SECRET`, migrations, `npm run dev` / process
   manager). HTTPS in front of it is strongly recommended.
2. **Share the JWT secret.** Generate one strong value and use it in both
   services:
   - auth-api: `JWT_SECRET=<value>`
   - libres-cobros: `AUTH_JWT_SECRET=<value>` (same value)
3. **Point this app at it** (set both in the app's environment, e.g.
   Vercel/project settings):
   - `AUTH_API_URL=https://auth-api.example.com` (base URL, no `/login` suffix)
   - `AUTH_JWT_SECRET=<same value as auth-api JWT_SECRET>`
4. **Move SMTP and OAuth keys into auth-api** (`SMTP_*`, Google/Facebook
   keys). They are no longer needed by this app for login: email
   verification, password reset, and OAuth live entirely in auth-api.
   `NEXTAUTH_SECRET` (this app's own session signing) stays as it is.
5. **Restart the app.** From that moment all logins go through auth-api.
   If `AUTH_API_URL` is unset again, the app instantly falls back to the
   legacy local bcrypt flow (rollback = remove the variable).

## Provisioning existing accounts

While the bridge is active, an account must exist in **both** places:

- **Local `AdminUser`** — provides the identity used by the app
  (`id`, `role`, `institutionId`/`clubId`, `mustChangePassword`) and all
  scoping. It keeps existing rows untouched; nothing is migrated.
- **auth-api user** — provides the password check. Create one with the
  **same email** as the local account (via auth-api's `POST /register` or
  its own UI) and the password the user should use from now on. The local
  bcrypt hash is ignored while the bridge is active, so the passwords do
  not need to match — but the user must know the auth-api one.

Recommended rollout order:

1. Provision every active account in auth-api (same email, known password).
2. Set `AUTH_API_URL` + `AUTH_JWT_SECRET` and restart.
3. Have a few users confirm login, then watch auth-api's audit log.

## Known gaps in this slice (login only)

- **Registration stays local**: `/registro` and the club-registration API
  create local accounts only, so newly registered users cannot log in until
  they are also provisioned in auth-api. Provision them manually (step
  above) until registration is bridged in a later slice.
- **Password changes stay local**: `/api/auth/change-password` updates the
  local bcrypt hash only and has no effect on auth-api. Until that route is
  bridged, password changes must be done through auth-api
  (`/forgot-password`, `/reset-password`).

## OAuth login (Google / Facebook)

With the bridge active, the login page also shows **Continuar con Google**
and **Continuar con Facebook**. Configuration lives mostly in auth-api:

1. **auth-api owns the whole OAuth flow.** In its environment set:
   - `FRONTEND_URL=<this app's origin>` (e.g. `https://app.example.com`) —
     the browser lands on `<FRONTEND_URL>/oauth/callback#access_token=...`
     after the provider consent screen.
   - `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` and `FACEBOOK_CLIENT_ID` /
     `FACEBOOK_CLIENT_SECRET`, with the provider apps' redirect URI pointing
     at auth-api: `<auth-api origin>/auth/google/callback` and
     `<auth-api origin>/auth/facebook/callback`.
2. **This app needs nothing new**: the same `AUTH_API_URL` + `AUTH_JWT_SECRET`
   already required by the bridge. The buttons only render when
   `AUTH_API_URL` is set (dormant deployments show nothing new), and only a
   boolean — never the URL — crosses from the server wrapper into the client
   form.
3. **The callback page** (`/oauth/callback`) reads `#access_token=` once,
   scrubs the fragment with `history.replaceState` (no token lingers in the
   URL, history, or screenshots), then hands the token to the credentials
   provider. The token is verified **locally** with `jose` (same rules as
   the password bridge) and mapped to the local `AdminUser` **by email** —
   no auto-provisioning: an unknown email fails with the same generic error
   as a wrong password. The user must exist in both places (see
   "Provisioning existing accounts" above); OAuth accounts are provisioned
   without needing to know a password.

## Verification

```bash
npx vitest run tests/unit/auth-api-bridge.test.ts   # bridge + legacy modes
npx vitest run tests/unit/oauth-login.test.ts       # OAuth login seams
npx vitest run                                      # full suite
npx tsc --noEmit
npx eslint src/lib/auth.ts src/lib/auth-api.ts tests/unit/auth-api-bridge.test.ts tests/unit/oauth-login.test.ts
```

The bridge tests use fully fictitious emails, passwords, and test-only
secrets — never real credentials.

## Note: "Libres Tickets" is a standalone app

The ticketing brand **Libres Tickets** now belongs to the standalone
`libres-tickets` app (https://libres-tickets.vercel.app — own repository,
own database, own deploy). This project keeps its events feature as the
optional club tool **"Eventos"**; `/tickets` here is only a server-side
redirect to the standalone app, driven by `NEXT_PUBLIC_LIBRES_TICKETS_URL`
(fallback: the live URL above) — the same value used by the landing's nav
entry and events CTA.
