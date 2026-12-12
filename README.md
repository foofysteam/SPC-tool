# SPC-tool — SpaceCrafter image studio

SpaceCrafter Studio is a private desktop workspace for spatial branding. Open a project to work on design references and concept checks, inspect and revise a STEP model, or create drawings and renders for review.

## Layout

| Path               | What it is                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| `apps/desktop`     | Tauri v2 desktop client: project picker, Concepts, CAD and Outputs.                                      |
| `apps/admin`       | Next.js 15 admin portal + BFF. Create/disable users, issue credentials, orgs, projects, audit log.       |
| `services/api`     | Fastify 5 API with Drizzle and Postgres (embedded PGlite by default), project access and private assets. |
| `packages/shared`  | Roles/permissions, zod schemas and DTOs shared by all apps.                                              |
| `services/compute` | Python worker for PDF extraction, OCCT STEP rebuilds and drawings, and Blender Cycles renders.           |

## Prerequisites

- Node.js 22.13 or newer (use `nvm use` for Node 22) and pnpm 10 (`corepack enable`)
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

# 4. Python worker (separate terminal; Python 3.11+)
cd services/compute
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e ".[dev]"
python -m spc_compute.server --port 8100
```

Set `COMPUTE_WORKER_URL=http://127.0.0.1:8100` for HTTP PDF extraction; leaving it unset uses the local Python CLI at `PYTHON_BIN`. `CAD_COMPUTE_URL` defaults to the same worker port. Renders also require Blender. See the [compute setup](services/compute/README.md).

To use real Postgres instead of PGlite: `docker compose up -d` and set `DATABASE_URL=postgres://spc:spc@localhost:5432/spc` in `services/api/.env`. Migrations (`services/api/drizzle`) are applied automatically at startup. The migrations upgrade foundation to the image tables, then the CAD tables; regenerate with `pnpm --filter @spc/api db:generate` after schema changes.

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

| Variable                                                | Where | Notes                                                                     |
| ------------------------------------------------------- | ----- | ------------------------------------------------------------------------- |
| `DATABASE_URL`                                          | api   | Empty = embedded PGlite in `DATA_DIR`                                     |
| `JWT_SECRET`                                            | api   | Required (>= 32 chars) in production; random ephemeral value in dev       |
| `CORS_ORIGINS`                                          | api   | Defaults to the Vite dev server and Tauri webview origins                 |
| `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | api   | Optional provider adapters; a configured key does not verify model access |
| `API_URL`                                               | admin | Base URL of the API, used server-side by the BFF                          |

## Auth model

- **No public signup.** Admins create users and receive a generated one-time credential (shown once); the user must change it at first login.
- **Roles:** `admin`, `designer` (internal), `client` (external). Permissions live in `packages/shared/src/roles.ts`.
- **Project scoping:** clients only see projects they are a member of and that belong to their organization; anything else returns 404. Admin endpoints are admin-only.
- **Tokens:** 15-minute HS256 access JWT; opaque 32-byte refresh tokens stored only as SHA-256 hashes, rotated on every use. Re-use of a rotated token revokes the session. Refresh is bound to the device id.
- **Revocation:** every request re-checks the session and the user's seat (disabled / expired) in the database, so disabling a user or revoking a session takes effect immediately. Per-user device limit, seat expiry, lockout after 5 failed logins (15 min), and an audit log.
- **Admin portal:** BFF stores tokens in httpOnly, SameSite=Strict cookies, allowlists proxied paths, checks the Origin header, and only admits `admin` users.
- **Desktop:** tokens are kept in the OS keychain through Tauri (`keyring` crate); the browser dev mode falls back to `localStorage`.

## Model router

`services/api/src/model-router` routes supported image and text requests through configured provider adapters. The Gemini and OpenAI image SDKs require Node.js 22 or newer. `GET /v1/models/status` reports which providers have keys configured, not whether a request would succeed.

## CI

`.github/workflows/ci.yml`: lint, typecheck, test, build, fresh and foundation-upgrade Postgres smoke checks, Python compute tests, and a Linux `cargo check` of the Tauri shell.

## Status

- Photo measurements are **same-plane estimates**, not surveyed site dimensions. Image concepts and mockups are not to scale.
- Shop checks are advisory: inspect rule provenance and which inputs were actually checked. A drawing for review, permit drafting or fabrication handoff is not a signed approval or a verified CNC cut path.
- Cycles jobs use the configured private worker. They are not a durable queue across worker restarts. Signed production installers, offline grace, and deployment validation are separate from this local workflow.
