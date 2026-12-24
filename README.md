# Kindred Core

> **Canonical internal platform name:** Kindred Core (documentation only).
> Customer-facing brand strings are not hardcoded — they are resolved at
> runtime from `platform_branding` / `workspace_branding`. Existing legacy
> identifiers in code (`growth-suite-server`, `__gs_runtime`, `gs-widget`,
> `[Widget Runtime]`, etc.) are intentionally preserved for compatibility.
> See [`NAMING.md`](./NAMING.md).

---

## What this is it

Kindred Core is a self-hosted, provider-driven customer engagement platform.
It bundles, in a single codebase:

- A multi-tenant operator/admin web application (React SPA).
- An embeddable visitor chat widget (Shadow-DOM, content-hashed runtime).
- An independent embeddable voice/video **call widget**.
- An Express backend that brokers PostgreSQL, LiveKit, Centrifugo, email
  providers, MaxMind GeoIP, and AI services.
- A multi-kind worker process (AI knowledge-base builder, data-source
  sync, regression runner).
- A platform admin layer (super-admin), a workspace admin layer, an
  operator inbox, a public help center, and per-workspace branding.

The deployment model is **self-host first**. There is no required
dependency on managed Lovable Cloud or Supabase Edge Functions —
all server-side logic runs in the project's own Express server.
The database is any PostgreSQL 15+: your own server, a managed one, or a
Supabase project used only as a database. Moving between them is a
connection string plus `scripts/db/move-data.sh` — see
[`docs/DATABASE.md`](docs/DATABASE.md).

---

## Core product surfaces

| Surface                | Route prefix                         | Purpose                                                                                                                                                                                    |
| ---------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Public help center     | `/help/:locale/...`                  | Knowledge-base articles, search                                                                                                                                                            |
| Auth                   | `/auth/...`                          | Login, signup, invite, password reset, email verification                                                                                                                                  |
| Workspace app          | `/app/w/:slug/...`                   | Operator inbox, contacts, visitors, KB, widget config, call center (the `:slug` param resolves to a workspace)                                                                             |
| Platform admin         | `/admin/...`                         | Super-admin dashboard: users, workspaces, providers, billing, plans, observability, branding, domains, audit logs, security, voice/video, AI agent control, widget settings, feature flags |
| Embeddable chat widget | `/widget/loader.js` + hashed runtime | Customer-site visitor widget                                                                                                                                                               |
| Embeddable call widget | `/call-widget/l.js` + runtime        | Standalone voice/video widget                                                                                                                                                              |

The full route table lives in `src/App.tsx`.

---

## Frontend stack

- React 18 + TypeScript 5
- Vite 5
- Tailwind CSS v3 + shadcn/ui (Radix primitives)
- TanStack Query
- React Router (BrowserRouter)
- i18n: `fa` (RTL), `en` (LTR), `tr` (LTR)
- Maps: Leaflet + react-leaflet + markercluster
- LiveKit JS SDK (self-hosted vendor bundle)
- No database client in the browser: every read and write goes through the
  Express backend's `/api/...`

The root `package.json` `name` field is `vite_react_shadcn_ts` (the
default Lovable Vite template name). It has not been renamed in order
to avoid breaking deploy scripts and image caches. See `NAMING.md`.

---

## Backend stack

- Node + Express 4 (`server/index.ts`)
- TypeScript, run directly by `tsx` (no compiled output); `tsc` only checks types
- Helmet, CORS, cookie-parser, express-rate-limit
- PostgreSQL over `DATABASE_URL` (`pg` pool). Queries are built with the
  supabase-js API and run by an in-process PostgREST-compatible engine
  (`server/db`). Details in [`docs/DATABASE.md`](docs/DATABASE.md).
- JWT (`jsonwebtoken`), `crypto-js`
- Email providers: our own SMTP relay (production), Resend, SendGrid; chosen
  in Super Admin → Providers → Email (see `docs/operations/EMAIL.md`)
- MaxMind GeoIP (`maxmind`) for visitor geolocation
- PDF parsing (`pdf-parse`) for AI ingestion

The server package is named `growth-suite-server` (legacy). This is an
internal identifier only and is not surfaced to end users.

### Server boot responsibilities (`server/index.ts`)

The Express app mounts ~30 routers (widget, visitors, conversations,
calls, KB, AI agent, billing, plans, admin, observability, privacy,
notifications, etc.) and starts in-process tickers/workers:

- Source worker (AI sources — small/dev deploys)
- Call queue ticker, invitation expiry sweeper
- Attachment janitor
- Privacy worker + privacy expiry sweep
- Metrics rollup, alerting ticker, perf collectors
- Auto-actions ticker + cache
- Realtime failover ticker
- Reliability rollup, enforcement ticker

Six reversible env switches decide how much of this runs. **Every one
defaults to today's behaviour**: only the literal value `off` (trimmed,
lowercased) disables anything, so unset — or a typo — changes nothing. Each
is read once at boot, and a switch that IS off logs one line at startup
naming what was skipped and how to restore it. See `server/.env.example`
for the full cost of turning each one off.

| Env var | Risk | What `off` skips |
|---|---|---|
| `OBSERVABILITY_REPORTING_TICKERS` | safe | The six observe-and-report tickers: alerting, perf collectors, reliability+business rollup, auto-actions ticker, auto-actions cache, SLO+enforcement. Reports stop; nothing refuses work and no visitor sees a change (auto-actions only ever remove capability, and the runtime check fails open). |
| `REALTIME_FAILOVER_TICKER` | caution | The 30s realtime provider health probe and failover/failback engine — the largest periodic writer left. Realtime keeps working, pinned to its last provider; automatic failover and failback stop. |
| `PRODUCT_ANALYTICS_LOGGING` | safe | Charts-only telemetry writes (`visitor_page_views`, `web_analytics_events`, `widget_smart_events`, `ai_agent_debug_events`, `ai_usage_logs`). Analytics panels go blank. AI billing is unaffected — it reads `ai_usage_events`, written in Postgres. |
| `DELIVERY_DIAGNOSTICS_LOGGING` | caution | The "did it actually send/sync" trails (`email_logs`, `channel_delivery_attempts`, `ai_source_sync_logs`). Sending, retry and ingestion are unaffected; you lose the evidence afterwards. |
| `COMPLIANCE_AUDIT_LOGGING` | **do not disable in production** | The financial, security and legal record (`audit_logs`, `security_events`, `login_attempts`, `admin_gate_bypass_log`, `plan_change_log`, `commerce_tool_audit`, `realtime_provider_audit`). Saves nothing on an idle install and removes the only forensic trail. |
| `CHANNELS_WORKER_HEARTBEAT` | caution | The channels worker's 45s liveness beacon. Set it on **both** Core and the worker: Core relaxes its staleness gate under the same flag so no request path starts refusing work. Raising `CHANNELS_HEARTBEAT_MS` (up to ~100s) is the cheaper lever. |

Functional tickers — call queue, billing schedulers, AI-billing recovery,
deletions, invitations and the retention/privacy janitors — have no switch
here and always start: they change what the product *does*, not just what it
records. The one exception is `SIMPLE_BILLING_JOB=off`, for a process that
must not run the billing job (a second replica of a test install): with it
off, renewals, the move to Free at the due moment, monthly AI credit and
billing reminders stop on that process. Leave it on in production; see
`server/.env.example`.

The client address (`req.ip`) is `server/utils/clientIp.ts` `getClientIp`:
the hop our own proxies saw in `x-forwarded-for`, and `cf-connecting-ip` only
when that hop is a Cloudflare address (`CLOUDFLARE_IPS`). See "Client IP" in
`docs/operations/WIDGET_CONFIG_CACHE.md`.

---

## Worker / process model

Workers ship as **one** image (`Dockerfile.worker`) with multiple kinds
selected via `WORKER_KIND`:

| `WORKER_KIND`            | Source                      | Purpose                                                                                                  |
| ------------------------ | --------------------------- | -------------------------------------------------------------------------------------------------------- |
| `intelligence` (default) | `worker/intelligence/`      | AI knowledge-base builder (`public.ai_kb_jobs`)                                                          |
| `source-sync`            | `worker/source-sync/`       | Data Hub website syncs and uploaded AI files (`public.ai_source_sync_jobs`)                              |
| `file-ingest`            | `worker/source-sync/`       | The uploaded AI files of the same queue only (a dedicated container beside `source-sync`)                |
| `regression-runner`      | `worker/regression-runner/` | AI agent regression batches/schedules                                                                    |
| `seo-crawler`            | `worker/seo-crawler/`       | SEO / Website Audit crawler (`public.background_jobs`, `job_type='seo_crawl'`) — see `docs/SEO_AUDIT.md` |
| `all`                    | all of the above            | Dev / small deploys only                                                                                 |

Operators run one Coolify service per kind for isolation. The legacy
entry `worker/intelligence/index.ts` is preserved and exposed as
`worker:intelligence:legacy` in `package.json` scripts.

See `docs/WORKERS_DEPLOYMENT.md` and `docs/AI_KB_WORKER_DEPLOYMENT.md`.

---

## Routing overview

- SPA routing via React Router (`BrowserRouter`). Lovable / nginx
  hosting falls back unknown paths to `index.html` automatically — no
  `_redirects` file is needed.
- Auth-gated layouts: `RequireAuth`, `RequireAdmin`, `AppLayout`,
  `AdminLayout`, `CallCenterLayout`, `AiAgentLayout`, `AuthLayout`,
  `PublicLayout`, `SettingsLayout`.
- Public surfaces: `/`, `/help/...`, marketing pages under
  `src/pages/public/`, and `/auth/...`.
- API surface: every backend route is mounted under `/api/...` from
  `server/index.ts`.

---

## Environment variables

### Frontend (`.env` at repo root, see `.env.example`)

| Variable                      | Required | Notes                                                                                                                        |
| ----------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `VITE_API_BASE_URL`           | yes      | URL of the Express backend                                                                                                   |
| `VITE_WIDGET_LOADER_BASE_URL` | no       | Used **only** for the in-panel preview snippet shown on the login page when widget assets are served from a different origin |
| `VITE_WIDGET_ASSET_BASE_URL`  | no       | Same as above for hashed runtime URLs                                                                                        |

Vite env vars are **build-time** — the frontend image must be rebuilt
after changing them.

### Backend (`server/.env`, see `server/.env.example`)

Required:

- `DATABASE_URL`: any PostgreSQL 15+ (with pgvector for AI knowledge
  retrieval). On Supabase, use the direct or session-pooler connection
  string, never the transaction pooler.
- `PLATFORM_SIGNING_SECRET`: root of the server's HMAC keys
  (`openssl rand -hex 32`). When moving off the Supabase REST driver, set it
  to the old `SUPABASE_SERVICE_ROLE_KEY` value.

Optional: `SUPABASE_URL` / `SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY`,
only for the Supabase Realtime transport. Without `DATABASE_URL`, the server
falls back to the legacy driver, Supabase's REST API with these keys. The
`DATABASE_*` tuning variables are listed in
[`docs/DATABASE.md`](docs/DATABASE.md#8-environment-reference).

Optional / common:

- `PORT` (default `3001`)
- `CORS_ORIGINS` (comma-separated list of frontend origins)
- `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX` — accepted but currently have no
  effect: rate limits are fixed per route in `server/middleware/security.ts`
- Email: none needed. The provider is a Super Admin setting stored in the
  database (`docs/operations/EMAIL.md`). `RESEND_API_KEY`, `SENDGRID_API_KEY`,
  `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` and `SMTP_PASS` only fill a field the
  setting leaves blank; `SMTP_TLS_REJECT_UNAUTHORIZED=false` turns off an SMTP
  server's certificate check (test servers only)
- Widget asset resolution (split deploy):
  - `WIDGET_MANIFEST_URL` — explicit URL to `widget-manifest.json`
  - `WIDGET_ASSET_BASE_URL` — base URL where the frontend serves `/widget/`

Realtime (Centrifugo) connection details (`ws_url`, `api_url`,
`api_key`, `token_hmac_secret`) are **not** in `.env` — they are
configured at runtime via _Super Admin → Providers → Realtime_ and
stored in the database. Do not duplicate them in env files.

Worker-only env: `WORKER_KIND` (see Worker section).

---

## Local development

Prereqs: Node 24 (`.nvmrc`), PostgreSQL 15+ (any: local, Docker, or a Supabase
project's database), Docker (optional, for compose-based dev).

1. Database. Apply the whole chain:
   `DATABASE_URL=postgresql://… ./scripts/migrate-database.sh`. It runs every
   `database/migrations/*.sql` in order and records them, so a re-run applies
   only new files. A throwaway local server:
   `docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=dev pgvector/pgvector:pg17`.
2. Backend:
   ```sh
   cd server
   cp .env.example .env   # fill DATABASE_URL and PLATFORM_SIGNING_SECRET
   npm install
   npm run dev            # tsx watch on :3001
   ```
3. Frontend (from repo root):
   ```sh
   cp .env.example .env   # fill VITE_API_BASE_URL
   npm install
   npm run dev            # vite on http://localhost:8080
   ```
4. Workers (optional during dev):
   ```sh
   npm run worker:all     # both AI loops in one process
   # or:
   npm run worker:intelligence
   npm run worker:source-sync
   ```

Compose-based local dev (frontend + backend, no workers, no Centrifugo):

```sh
docker compose -f docker-compose.yaml up --build
```

The full stack with a bundled PostgreSQL (migrations applied on start):

```sh
docker compose -f docker-compose.yml -f docker-compose.postgres.yml up -d
```

Centrifugo and LiveKit are deployed as separate services — see
`docker-compose.centrifugo.yml`, `docker-compose.livekit.yml`,
`DEPLOY_CENTRIFUGO_COOLIFY.md`, and `deploy/livekit/README.md`.

---

## Build and run

- `npm run build` — runs `vite build` **and** `node scripts/widget-hash.js`.
  The widget-hash step copies `public/widget/*` into `dist/widget/` with
  content-hashed filenames and writes `dist/widget/widget-manifest.json`.
  This script is **mandatory** — production widgets break without it.
- `npm run typecheck:all` — frontend + server typecheck.
- `npm run lint` — ESLint.
- `npm test` — Vitest.
- Server: `cd server && npm install && npm start` (`tsx index.ts`; there is no
  compile step, and `npm run build` there only checks types).

---

## Deployment overview

The production model is **two independent services** — frontend (nginx)
and backend (Express) — plus optional worker, Centrifugo, and LiveKit
services. Detailed runbooks:

- `COOLIFY_DEPLOY.md` — multi-domain Coolify deployment.
- `SELF_HOST_GUIDE.md` — self-hosting overview (legacy title: "Growth
  Suite — Self-Host Deployment Guide"; preserved for compatibility).
- `DEPLOY_CENTRIFUGO_COOLIFY.md` — Centrifugo as its own Coolify service.
- `docs/WORKERS_DEPLOYMENT.md`, `docs/AI_KB_WORKER_DEPLOYMENT.md`.
- `docs/CALLS_ARCHITECTURE.md`, `docs/call-center-livekit.md`.
- [`DEPLOYMENT.md`](./DEPLOYMENT.md) — manifest / hashed-asset / cache
  invalidation operational notes (this audit).

Critical operational rule for split deploys: the Express backend cannot
read the nginx container's filesystem and therefore cannot find
`widget-manifest.json` locally. **Set `WIDGET_ASSET_BASE_URL` (or
`WIDGET_MANIFEST_URL`) on the backend** so it can fetch the manifest
over HTTP. Otherwise the widget config endpoint serves
`runtime.js?v=unresolved` with stale cache risk.

Verify after every deploy:

```sh
curl https://api.example.com/api/health/widget
# manifest.source must start with "remote:" or "fs:"
# loaderVersion must NOT be "unresolved"
```

---

## Widget / call-widget notes

There are **two separate** embeddable widgets, each with its own loader
and runtime bundle. They do not share runtime code at the bundle level.

### Chat widget (`public/widget/`)

- Entry: `loader.js` (stable filename, never hashed). Embeds via:
  ```html
  <script async src="https://YOUR_DOMAIN/widget/loader.js" workspace-id="..."></script>
  ```
- Runtime files (`runtime.js`, `runtime.css`, `runtime-chat.js`,
  `runtime-kb.js`, `runtime-ext.js`, `runtime-call.js`, `runtime-rt-*.js`, plus
  `vendor/livekit-client.umd.min.js`) are **content-hashed** by
  `scripts/widget-hash.js` into `dist/widget/runtime.<hash>.js` etc.
- Hashed URLs are resolved by the backend at request time (see
  `server/services/widget/manifest.ts`) and returned to the loader via
  `/api/widget/config` (and the call-widget bootstrap). The loader
  refuses to fall back to unhashed URLs in production — failing loud
  is the documented preference over silently serving stale assets for
  a year (CDN cache).
- Shadow-DOM scoped: all widget CSS lives under `.shell ...` selectors
  inside `runtime.css`.
- **Single canonical design**: the chat widget has exactly one visual
  implementation and one runtime path. There is no template registry,
  no template selector, and no per-template branching — the legacy
  multi-template system was removed. `src/test/widget/noTemplateSystem.test.ts`
  guards against reintroducing it. The legacy `widget_templates` table and
  `widget_settings.template_slug` column are no longer read by any code.
- **Internal identifiers** (legacy, intentionally preserved):
  `__gs_runtime`, `<gs-widget>`, `.gs-launcher`, runtime log prefix
  `[Widget Runtime]`, loader log prefix `[Widget]` with constant
  `LOADER_VERSION` (e.g. `"2026-08-06-canonical-v1"`).
  See `NAMING.md` and the migration-readiness package under `docs/`
  (`ADR-001`, `ADR-002`, `LEGACY_IDENTIFIER_INVENTORY.md`,
  `LEGACY_MIGRATION_PLAN.md`, `LEGACY_NAMING_DECISION_MATRIX.md`) for
  the full classification and migration policy.

### Call widget (`public/call-widget/`)

- Entry: `l.js`, runtime: `runtime.js`, styles: `runtime.css`. Vendor
  bundle: `vendor/livekit-client.umd.min.js`.
- These are **not** included in the widget-hash manifest. They are
  served as static files. A cache-bust query string is appended at
  fetch time (see `public/call-widget/l.js`).
- Bootstrap endpoint: `GET /api/call-widget/bootstrap`. Logs use the
  prefix `[call-widget]`.

---

## Operational sensitivities visible in the current implementation

1. **Widget asset consistency.** A mismatch between the loader's
   expected hash and the runtime present on the CDN produces silent
   "old style sometimes appears" bugs. The build script and the
   manifest reader fail loudly on purpose; deploys must rebuild
   _both_ frontend and (if dependent on a remote manifest) the backend
   manifest cache.
2. **Database credentials stay on the server.** `DATABASE_URL`,
   `PLATFORM_SIGNING_SECRET` and `SUPABASE_SERVICE_ROLE_KEY` never reach the
   browser, the channels gateway or the AI runtime. The frontend has no
   database client at all; everything crosses through `/api/...`.
3. **Edge Functions are forbidden by project policy.** All backend
   logic runs in the Express server.
4. **White-label.** No customer-facing brand string is hardcoded in
   user-visible UI. Defaults are intentionally generic
   (`platformName: 'Platform'`, index.html title `Platform`). Branding
   comes from `platform_branding` and `workspace_branding`.
5. **Multilingual / RTL.** `fa` is RTL with full fallback chains; do
   not hardcode left/right CSS — use logical properties.
6. **Realtime configuration lives in the database**, not env files.
   Centrifugo credentials are managed at runtime via Super Admin →
   Providers → Realtime.
7. **Migrations live in two places.** `database/migrations/NNN_*.sql`
   are the canonical numbered migrations. They build any database from
   empty, plain PostgreSQL included, via `scripts/migrate-database.sh`.
   `supabase/migrations/<timestamp>_*.sql` are produced by the
   Supabase migration tooling for incremental schema changes against
   the connected hosted project.
8. **Trust proxy is private-only.** Public IPs in the
   `x-forwarded-for` chain are not trusted — operators terminating
   TLS in custom topologies should verify this matches their setup.

---

## Repository layout (high level)

```text
.
├── src/                    # React SPA
│   ├── pages/              # Route-level pages (admin, app, auth, public)
│   ├── components/         # UI + feature components
│   ├── features/           # Auth, branding, calls, providers, workspace
│   ├── hooks/              # TanStack Query hooks + domain hooks
│   ├── lib/                # API clients, helpers
│   ├── providers/          # Provider-driven architecture (self-hosted, stubs, registry)
│   ├── realtime/           # Realtime resolver + drivers
│   ├── i18n/               # fa / en / tr
│   └── integrations/       # supabase/client, generated types
├── server/                 # Express backend (package: growth-suite-server)
│   ├── routes/             # ~50 route modules
│   ├── services/           # Domain services (widget manifest, calls, AI, etc.)
│   ├── middleware/         # Security, CORS, gating
│   └── index.ts            # Boot
├── worker/                 # Multi-kind worker dispatcher
├── public/
│   ├── widget/             # Chat widget loader + runtime sources
│   └── call-widget/        # Call widget loader + runtime sources
├── scripts/
│   └── widget-hash.js      # Hashes widget runtime + writes widget-manifest.json
├── database/migrations/    # Numbered migrations — build any PostgreSQL from empty
├── supabase/migrations/    # Timestamped migrations from Supabase tooling
├── docs/                   # Architecture and ops runbooks
├── deploy/                 # Centrifugo / LiveKit / MaxMind config templates
├── Dockerfile.frontend     # nginx static SPA
├── Dockerfile.server       # Express backend
├── Dockerfile.worker       # Worker container (WORKER_KIND-driven)
├── Dockerfile              # Combined image (legacy / single-host)
├── docker-compose.yaml     # Local dev (frontend + backend)
├── COOLIFY_DEPLOY.md
├── SELF_HOST_GUIDE.md
├── DEPLOY_CENTRIFUGO_COOLIFY.md
├── NAMING.md               # ← naming audit (this audit)
└── DEPLOYMENT.md           # ← deployment / manifest audit (this audit)
```

---

## License / status

Internal project. Production-style codebase under active development.
