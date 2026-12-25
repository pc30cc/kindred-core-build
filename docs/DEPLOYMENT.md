# Deployment Guide — Services, Workers & Plugins

Single entry point for installing and deploying the whole platform. Covers every
runnable service, the secrets that bind them together, the migration chain, and
the plugin/channel activation flow.

Related, narrower docs:

- [`../SELF_HOST_GUIDE.md`](../SELF_HOST_GUIDE.md) — first-time self-host setup
- [`../COOLIFY_DEPLOY.md`](../COOLIFY_DEPLOY.md) — Coolify-specific service wiring
- [`DEPLOY_CHANNELS.md`](DEPLOY_CHANNELS.md) — Channels gateway/worker detail
- [`WORKERS_DEPLOYMENT.md`](WORKERS_DEPLOYMENT.md) — background worker kinds
- [`AI_KB_WORKER_DEPLOYMENT.md`](AI_KB_WORKER_DEPLOYMENT.md) — KB builder worker

---

## 1. Topology

```text
        RESTRICTED NETWORK (e.g. Iran)              EXTERNAL NETWORK
 ┌───────────────────────────────────────┐   ┌──────────────────────────────┐
 │ frontend (nginx)                      │   │ ai-runtime  ──▶ AI providers │
 │ backend  (Core API, Express)          │──▶│                              │
 │ postgres (or Supabase as database)    │   │ channels-gateway ──▶ Telegram│
 │ centrifugo (realtime)                 │   │ channels-worker              │
 │ workers (intelligence, source-sync)   │   └──────────────────────────────┘
 └───────────────────────────────────────┘
```

Hard rule enforced in code and tests: **Core never opens a socket to an AI or
channel provider.** All provider egress originates from `ai-runtime` and the
channels services. Breaking this fails `src/test/security/restrictedNetwork*`.

| Service | Image / Dockerfile | Port | Needs DB | Talks to providers |
|---|---|---|---|---|
| frontend | `Dockerfile.frontend` | 80 | no | no |
| backend (Core) | `Dockerfile.server` | 3001 | yes (`DATABASE_URL`) | **no** |
| centrifugo | `centrifugo/centrifugo:v5` | 8000 | no | no |
| channels-gateway | `Dockerfile.channels` | 3011 | no | inbound webhooks only |
| channels-worker | `Dockerfile.worker` (`WORKER_KIND=channels`) | — | yes | yes (Telegram) |
| ai-runtime | `Dockerfile.ai` | 3021 | **no** | yes (OpenAI/Anthropic/Gemini/…) |
| worker: intelligence | `Dockerfile.worker` (`WORKER_KIND=intelligence`) | — | yes | via AI Runtime |
| worker: source-sync | `Dockerfile.worker` (`WORKER_KIND=source-sync`) | — | yes | crawling only |

---

## 2. Prerequisites

- Docker 24+ / Coolify, or any container host
- PostgreSQL 15+ with pgvector: stock PostgreSQL (e.g. `pgvector/pgvector:pg17`),
  a managed server, or a Supabase project used only as a database. All of
  it, including moving between them, is in [`DATABASE.md`](DATABASE.md).
- One public HTTPS hostname per publicly reachable service:
  app (frontend), api (backend), channels gateway, ai-runtime

## 3. Database migrations

Apply `database/migrations/*.sql` **in numeric order** with
`DATABASE_URL=… ./scripts/migrate-database.sh`. It records each file in
`public._schema_migrations` and applies only new ones on later runs. `000` and
`000a` give a plain PostgreSQL the roles and `auth` names the chain refers to,
and are no-ops on Supabase. Details and the per-file rationale:
[`../database/README.md`](../database/README.md).

Every migration is forward-only. Never edit a shipped file — add a new one.

**Migration authority (AI Billing included).** There are two authoritative
chains and every production deployment runs exactly one of them:

| Deployment | Authoritative chain | AI Billing migrations |
|---|---|---|
| Self-hosted Postgres, or a Supabase project built from this chain (this guide) | `database/migrations/*.sql`, numeric order | `073_ai_usage_billing.sql`, `074_ai_billing_pricing_append_only.sql`, `075_ai_billing_recovery_lease.sql` |
| Hosted Supabase | `supabase/migrations/*.sql`, timestamp order | `20260901094824_*`, `20260901103902_*`, `20260901105630_*` |

The two AI Billing sets are byte-equivalent mirrors (comments/whitespace aside)
and CI enforces that: `src/test/integration/migrationMirrorParity.test.ts`
fails on any functional drift, and the `selfhost-chain` job applies the whole
`database/migrations` chain — including 073–075 — against a real database.
Financial invariants themselves are gated by the mandatory `ai-billing-db` CI
job (`REQUIRE_BILLING_DB=1`, which fails rather than skips without a database).

Verification helpers:

```bash
psql "$DATABASE_URL" -f scripts/ci/verify-selfhost-chain.sql
psql "$DATABASE_URL" -f scripts/ci/verify-hosted-chain.sql
```

## 4. Secrets

Generate each with `openssl rand -hex 32`. They are **distinct values** — Core
refuses to start if the AI secret is reused for channels.

| Secret | Held by | Purpose |
|---|---|---|
| `DATABASE_URL` | backend, workers | DB access. **Never** in frontend, channels-gateway or ai-runtime |
| `PLATFORM_SIGNING_SECRET` | backend, workers | root of the server's HMAC keys (widget sessions, signed links, realtime topics). Moving from Supabase: the old `SUPABASE_SERVICE_ROLE_KEY` value |
| `CORE_INTERNAL_SECRET` | backend, channels-gateway, channels-worker | bearer for `/internal/channels/*` |
| `CHANNELS_WEBHOOK_SIGNING_KEY` | backend, channels-gateway | signs/validates provider webhook URLs |
| `PLUGIN_SECRETS_MASTER_KEY` | backend, channels-worker | envelope encryption of plugin credentials (bot tokens) |
| `AI_RUNTIME_INTERNAL_SECRET` | backend, ai-runtime | bearer for the AI Runtime internal API |
| `CENTRIFUGO_TOKEN_HMAC_SECRET`, `CENTRIFUGO_API_KEY` | backend, centrifugo | realtime auth |
| `SESSION_SECRET` | backend | first-party auth sessions |

Rotation: change on both sides of a pair, then restart both services. Losing
`PLUGIN_SECRETS_MASTER_KEY` means stored bot tokens can no longer be decrypted —
each channel must be reconnected.

## 5. Local / single-host deployment

```bash
cp .env.docker.example .env.docker
# fill DATABASE_URL (or POSTGRES_PASSWORD for the bundled database) + the secrets from section 4
docker compose --env-file .env.docker up -d --build
# or, with a bundled PostgreSQL that is migrated on start:
docker compose --env-file .env.docker -f docker-compose.yml -f docker-compose.postgres.yml up -d --build
docker compose ps          # every service should be healthy
```

Health endpoints:

```bash
curl -fsS http://localhost:3001/api/health   # backend
curl -fsS http://localhost:3001/api/health/database   # driver, PostgreSQL version, role
curl -fsS http://localhost:3011/health       # channels-gateway
curl -fsS http://localhost:3021/health       # ai-runtime
curl -fsS http://localhost:8000/health       # centrifugo
```

## 6. Split / production deployment

Deploy each service separately (Coolify: one resource per service, same repo,
different Dockerfile).

### frontend — `Dockerfile.frontend`

Build args (baked at build time, so rebuild after changing):
`VITE_API_BASE_URL`. The frontend has no database or Supabase settings.
Runtime: `BACKEND_URL` (bare origin, no `/api` suffix) for the same-origin nginx proxy.

### backend (Core) — `Dockerfile.server`, port 3001

```env
PORT=3001
DATABASE_URL=postgresql://…                    # direct or session-mode, never a transaction pooler
PLATFORM_SIGNING_SECRET=
SESSION_SECRET=
APP_BASE_URL=https://app.example.com          # links inside auth emails
CORS_ORIGINS=https://app.example.com          # never leave "*" in production
TRUSTED_PROXY_IPS=
CLOUDFLARE_IPS=                               # unset = Cloudflare's ranges; `off` without Cloudflare
PLUGIN_SECRETS_MASTER_KEY= / CHANNELS_WEBHOOK_SIGNING_KEY= / CORE_INTERNAL_SECRET=
PUBLIC_CHANNELS_BASE_URL=https://channels.example.com   # what Telegram calls
CHANNELS_INTERNAL_BASE_URL=https://channels.example.com
AI_RUNTIME_URL=https://ai-runtime.example.com
AI_RUNTIME_INTERNAL_SECRET=
CENTRIFUGO_WS_URL= / CENTRIFUGO_API_URL= / CENTRIFUGO_API_KEY= / CENTRIFUGO_TOKEN_HMAC_SECRET=
APP_VERSION=<git sha>                          # stamped into /internal/channels/ready
```

Persist a volume at `/app/data` for the GeoIP `.mmdb` database (the default
path). Production keeps the Super Admin's path `/usr/share/GeoIP/GeoLite2-City.mmdb`
on a host folder, `/data/webyar/geoip` (RESPOK: `/data/respok/geoip`), so a
deploy no longer drops the file; Super Admin → Map & Geo → "Run update now"
downloads it there.

### ai-runtime — `Dockerfile.ai`, port 3021 (external network)

```env
AI_RUNTIME_PORT=3021
AI_RUNTIME_INTERNAL_SECRET=          # must equal Core's, must differ from CORE_INTERNAL_SECRET
AI_HTTP_TIMEOUT_MS= / AI_RETRY_ATTEMPTS= / AI_TOTAL_BUDGET_MS=   # optional
```

Stateless by contract: no database, no stored provider keys — provider config
travels inline per request from Core. The process **refuses to boot** if
`SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `PLATFORM_SIGNING_SECRET`,
`PLUGIN_SECRETS_MASTER_KEY` or `SESSION_SECRET` are present. Restrict ingress to Core's egress IP.

### channels-gateway — `Dockerfile.channels`, port 3011

```env
CHANNELS_PORT=3011
CHANNELS_WEBHOOK_SIGNING_KEY=
CORE_INTERNAL_SECRET=
CORE_INTERNAL_BASE_URL=https://api.example.com
```

Must be publicly reachable over HTTPS at `PUBLIC_CHANNELS_BASE_URL`. Holds no
database access and no provider credentials by design.

### channels-worker — `Dockerfile.worker`, `WORKER_KIND=channels`

```env
WORKER_KIND=channels
DATABASE_URL=
PLATFORM_SIGNING_SECRET=
CORE_INTERNAL_BASE_URL=https://api.example.com
CORE_INTERNAL_SECRET=
PLUGIN_SECRETS_MASTER_KEY=
```

Drains `channel_jobs` (inbound + outbound). Without it messages queue but are
never delivered.

### background workers — `Dockerfile.worker`

| `WORKER_KIND` | Queue | Purpose |
|---|---|---|
| `intelligence` | `ai_kb_jobs` | AI KB Builder generation |
| `source-sync` | `ai_source_sync_jobs` | Data Hub website crawling and uploaded AI files |
| `all` | both | dev and small deployments only |

`intelligence` additionally requires `AI_RUNTIME_URL` and
`AI_RUNTIME_INTERNAL_SECRET` — it reaches models only through the AI Runtime.
Optional: `WORKER_ID`, `WORKER_INTERVAL_MS`, `WORKER_LOCK_TTL_SECONDS`,
`CRAWLER_TIMEOUT_MS`, `CRAWLER_MAX_BYTES`, `CRAWLER_USER_AGENT`.

---

## 7. Plugins & channels

Plugins are **first-party trusted modules shipped in this repository**
(`server/plugins/registry.ts`). Users never upload code, SQL or modules;
"install" means enabling and configuring a catalog entry.

Two layers of state:

1. **Immutable capabilities** — in source (`registry.ts`): category, version,
   whether it supports inbox/AI/media/webhooks, plan keys.
2. **Operational platform state** — in `public.plugin_platform_state`:
   `enabled`, `marketplace_visible`, `installable`, `maintenance_mode`,
   `featured`, `sort_order`, `rollout_status`.

### Activation order

1. **Super Admin → Plugins** — enable the plugin globally and make it
   installable and visible. A plugin that is not visible is hidden from every
   workspace that has not connected it; one that is visible but disabled, in
   maintenance or not installable is listed with that reason and cannot be set
   up. What is already connected keeps working: these switches are about
   offering a plugin.
2. **Super Admin → Plans** — grant the entitlement. Channel plugins are sold as
   plan *channels* (`planChannelKey`, e.g. `telegram`), other plugins as
   *modules* (`planModuleKey`). Without the grant the workspace sees a
   plan-locked state, even when the plugin is globally enabled.
3. **Workspace → Plugins** — the workspace owner or an admin connects it (e.g.
   pastes the Telegram bot token), and can later switch it off, on again, or
   remove it. Credentials are encrypted with `PLUGIN_SECRETS_MASTER_KEY` and
   stored; they are never returned to the client.
4. For Telegram and Bale, channels-worker registers the provider webhook at
   `PUBLIC_CHANNELS_BASE_URL/<signed path>`; for WhatsApp and Instagram the
   owner enters that address in their own Meta app. X has none: the worker
   reads it. From then on channels-worker drains the jobs.

How the section works, state by state and plugin by plugin:
`docs/operations/PLUGINS.md`.

### Telegram checklist

- `channels-gateway` publicly reachable over HTTPS (Telegram rejects plain HTTP)
- `PUBLIC_CHANNELS_BASE_URL` on Core equals that public origin
- `CORE_INTERNAL_SECRET` and `CHANNELS_WEBHOOK_SIGNING_KEY` identical across
  backend, gateway and worker
- `channels-worker` running with `PLUGIN_SECRETS_MASTER_KEY`
- AI replies additionally require: Super Admin AI toggle on for the plugin,
  the AI module granted to the workspace plan, and a reachable `AI_RUNTIME_URL`

---

## 8. Post-deploy verification

```bash
# 1. Core is up and knows its build
curl -fsS https://api.example.com/api/health

# 2. Gateway ↔ Core internal handshake
curl -fsS https://channels.example.com/health

# 3. AI Runtime reachable from Core's network only
curl -fsS https://ai-runtime.example.com/health

# 4. Provider-isolation and full suite
bunx vitest run src/test/security/
```

Then, in the app: send a widget message (AI replies), send a Telegram message
(appears in Inbox with the channel badge), and run an AI Playground question.

### Uptime monitor (production)

Every other alert runs on the production server itself, so
`.github/workflows/uptime.yml` is what notices the host or its network going
down. About every 10 minutes (GitHub starts scheduled runs late when it is
busy; it runs at minute 3, 13, …, off the busy top of the hour) it asks both
brands' backends (`/api/health`, and `/api/health/database`, which also reaches
Postgres) and frontends, both channels gateways (`/ready`), LiveKit (`200`
with the body `OK`) and the landing pages (`200` or a redirect) from GitHub's
runners. An endpoint counts as down
after 3 tries of 10 s, 20 s apart; the run then fails, and its summary lists
what each endpoint answered. GitHub e-mails a failed scheduled run to the user
who last changed the workflow's `cron` line, or who last re-enabled it, when
Actions e-mail is on in their notification settings (Settings → Notifications
→ Actions; "Only notify for failed workflows" keeps it to red runs), once per
red run while it stays down. Before planned maintenance that stops one of them
(a stopped backend answers 503), disable it: Actions → Uptime → … → Disable
workflow, or `gh workflow disable uptime.yml`. Afterwards enable it again
(`gh workflow enable uptime.yml`, which makes you the one GitHub e-mails) and
run it once by hand to see it green. A check is added or changed in its
`CHECKS` list and in `src/test/ci/uptimeWorkflow.test.ts`, which pins it.
The repository is public, so these runs (144 a day) cost no Actions minutes;
if it ever becomes private, each is billed as at least one minute (about 4,400
a month), and the `cron` line is the place to slow it down. Once it is on `main`, run it by hand (Actions →
Uptime → Run workflow) to see every endpoint answer GitHub's runners; if a bot
or an app merged it, disable and enable it once as the owner, so the e-mail
reaches a person.

## 9. Troubleshooting

| Symptom | Likely cause |
|---|---|
| `AI runtime is not configured` | `AI_RUNTIME_URL` / `AI_RUNTIME_INTERNAL_SECRET` missing on backend **or** on the intelligence worker |
| `runtime_unauthorized` | secret mismatch between Core and ai-runtime |
| Telegram "no available server" | `PUBLIC_CHANNELS_BASE_URL` not HTTPS-reachable, or gateway down |
| Worker logs `Unauthorized` / `Not found` | `CORE_INTERNAL_SECRET` mismatch or stale Core image (check `APP_VERSION` at `/internal/channels/ready`) |
| Messages queue but never deliver | `channels-worker` not running |
| Credentialed cross-origin requests rejected | `CORS_ORIGINS` still `*` — set real origins |
| Broken links in auth emails | `APP_BASE_URL` unset (or set it in Super Admin → Domains) |
| Plugin missing from a workspace's list | not visible in Super Admin → Plugins, or not part of this edition (Bale outside Iran) |
| Plugin listed but it cannot be set up | its page names the reason: not in the plan, disabled or in maintenance in Super Admin → Plugins, or this server is not configured for it (`docs/operations/PLUGINS.md`) |
