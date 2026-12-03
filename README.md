# SPC-tool — SpaceCrafter image studio

Foundation of the SpaceCrafter spatial-branding studio: a credential-gated desktop client, an admin portal, and an API. Image generation, CAD and compute workers are **not** implemented yet (see [Status](#status)).

## Layout

| Path               | What it is                                                                                                  |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| `apps/desktop`     | Tauri v2 desktop client: React 19 + TypeScript + Vite + Three.js (R3F). Login screen and empty workspace.   |
| `apps/admin`       | Next.js 15 admin portal + BFF. Create/disable users, issue credentials, orgs, projects, audit log.          |
| `services/api`     | Fastify 5 API, Drizzle ORM, Postgres (embedded PGlite by default). Auth, access control, model-router stub. |
| `packages/shared`  | Roles/permissions, zod schemas and DTOs shared by all apps.                                                 |
| `services/compute` | Placeholder for the Python compute workers (not part of the pnpm workspace).                                |

## Prerequisites

- Node >= 20 (see `.nvmrc`) and pnpm 10 (`corepack enable`)
- Optional: Docker, for a real Postgres (`docker compose up -d`)
- Optional: Rust toolchain + [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/) to run the native shell

## Quick start

```bash
pnpm install

# 1. API (embedded Postgres in services/api/.data/pglite, no Docker needed)
cp services/api/.env.example services/api/.env      # optional
BOOTSTRAP_ADMIN_EMAIL=you@example.com pnpm --filter @spc/api seed   # prints a one-time password
pnpm dev:api                                        # http://127.0.0.1:4000

# 2. Admin portal
cp apps/admin/.env.example apps/admin/.env.local    # API_URL
pnpm dev:admin                                      # http://localhost:3100

# 3. Desktop client (browser dev mode)
pnpm dev:desktop                                    # http://localhost:1420
# native shell: pnpm --filter @spc/desktop tauri dev
```

To use real Postgres instead of PGlite: `docker compose up -d` and set `DATABASE_URL=postgres://spc:spc@localhost:5432/spc` in `services/api/.env`. Migrations (`services/api/drizzle`) are applied automatically at startup; regenerate with `pnpm --filter @spc/api db:generate` after schema changes.

## Commands

```bash
pnpm lint        # eslint + prettier --check
pnpm format      # prettier --write
pnpm typecheck   # tsc in every package
pnpm test        # vitest in every package
pnpm build       # build every package
pnpm check       # lint + typecheck + test
```

## Environment variables

See `services/api/.env.example`, `apps/admin/.env.example`, `apps/desktop/.env.example`. `.env*` files are git-ignored; never commit secrets.

| Variable                                                | Where | Notes                                                               |
| ------------------------------------------------------- | ----- | ------------------------------------------------------------------- |
| `DATABASE_URL`                                          | api   | Empty = embedded PGlite in `DATA_DIR`                               |
| `JWT_SECRET`                                            | api   | Required (>= 32 chars) in production; random ephemeral value in dev |
| `CORS_ORIGINS`                                          | api   | Defaults to the Vite dev server and Tauri webview origins           |
| `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | api   | Read by the model-router stub; nothing calls the providers yet      |
| `API_URL`                                               | admin | Base URL of the API, used server-side by the BFF                    |

## Auth model

- **No public signup.** Admins create users and receive a generated one-time credential (shown once); the user must change it at first login.
- **Roles:** `admin`, `designer` (internal), `client` (external). Permissions live in `packages/shared/src/roles.ts`.
- **Project scoping:** clients only see projects they are a member of and that belong to their organization; anything else returns 404. Admin endpoints are admin-only.
- **Tokens:** 15-minute HS256 access JWT; opaque 32-byte refresh tokens stored only as SHA-256 hashes, rotated on every use. Re-use of a rotated token revokes the session. Refresh is bound to the device id.
- **Revocation:** every request re-checks the session and the user's seat (disabled / expired) in the database, so disabling a user or revoking a session takes effect immediately. Per-user device limit, seat expiry, lockout after 5 failed logins (15 min), and an audit log.
- **Admin portal:** BFF stores tokens in httpOnly, SameSite=Strict cookies, allowlists proxied paths, checks the Origin header, and only admits `admin` users.
- **Desktop:** tokens are kept in the OS keychain through Tauri (`keyring` crate); the browser dev mode falls back to `localStorage`.

## Model router

`services/api/src/model-router` exposes a provider-agnostic interface with stubs for Gemini, GPT-6.2 Astra (`openai`) and Claude Opus 5.5 (`anthropic`), a per-task routing table with fallback, and key discovery from the environment. `generate` throws `ModelNotImplementedError`. `GET /v1/models/status` reports which providers have keys configured.

## CI

`.github/workflows/ci.yml`: lint, typecheck, test, build, a Postgres-backed migration/auth smoke test (`services/api/scripts/db-smoke.ts`), and a `cargo check` of the Tauri shell.

## Status

Done: monorepo and tooling, CI, auth + access control + tests, admin portal, desktop shell (login, forced password change, empty workspace with a Three.js viewport), model-router stub.

Not done: image generation, CAD/geometry, real model-provider calls, compute workers (`services/compute`), file/asset storage, desktop installers and code signing, email delivery of credentials, MFA. The Rust side of the Tauri shell is only checked in CI (not built in the original dev VM).
