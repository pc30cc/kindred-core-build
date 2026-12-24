# Workers — Multi-Worker Deployment

One image (`Dockerfile.worker`) runs every standalone worker. The `WORKER_KIND`
env var selects which loop runs inside the container, so each worker can be a
separate Coolify service on the same server without maintaining a second
Dockerfile.

## Worker kinds

| `WORKER_KIND` | Loop                              | Queue table                |
|---------------|-----------------------------------|----------------------------|
| `intelligence` (default) | AI KB Builder pipeline | `public.ai_kb_jobs`        |
| `source-sync` | Data Hub website sync + uploaded AI files | `public.ai_source_sync_jobs` (every `job_type`) |
| `file-ingest` | Uploaded AI files only, for a dedicated container beside `source-sync` (optional) | `public.ai_source_sync_jobs` (`job_type='file_ingest'`) |
| `seo-crawler` | SEO / Website Audit crawler + backlink scans + keyword research + performance audits (all pluggable vendors) | `public.background_jobs` (`job_type IN ('seo_crawl','seo_backlink_scan','seo_keyword_research','seo_performance_audit')`) |
| `commerce-sync` | Commerce catalog sync + periodic reconciliation | `public.commerce_sync_jobs` |
| `all`         | Every loop in same process (dev only) | all of the above        |

`all` logs a warning. Use only for local/small deploys.

### Grouping kinds onto one container

`WORKER_KIND` also accepts a comma-separated list, so any subset of kinds can
share a single container instead of requiring one container per kind — e.g.
`WORKER_KIND=seo-crawler,channels,invitations` runs exactly those three loops
in one process, while another container runs the rest with
`WORKER_KIND=intelligence,source-sync,regression-runner`. This is useful when
you want fewer containers than kinds without going all the way to `all`
(every kind, no isolation). Order and whitespace in the list don't matter;
an unknown kind anywhere in the list fails startup with a clear error.

## Coolify setup

Create one service per worker below, all from the same repo and the same
`Dockerfile.worker`:

1. **Intelligence Worker**
   - `WORKER_KIND=intelligence`
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
2. **Source Sync Worker** — website syncs and the AI agent's uploaded files.
   Syncs come from the panel's buttons and, for a website with a refresh
   interval (daily, weekly, monthly), from the backend's hourly ticker
   (`server/services/ai-agent/sourceRefreshTicker.ts`); both count in the
   plan's monthly sync jobs, and the worker takes the buttons' jobs first.
   It runs one job at a time, so a file waits behind a crawl; a second
   container with `WORKER_KIND=file-ingest` takes files at once.
   - `WORKER_KIND=source-sync`
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
   - Optional: `AI_SOURCE_JOB_TYPES`, a comma-separated list that replaces the
     kind's job types (`website_sync`, `website_rebuild`, `file_ingest`, or
     `all`). Leave it unset unless another container takes the rest: a job
     type nobody claims stays queued.
3. **Commerce Sync Worker** — REQUIRED for any workspace with a connected
   store. Without it a newly paired store stays stuck: `commerce_sync_jobs`
   holds an `initial_sync` row that nothing ever claims, so the product
   index is never filled, `commerce_connections.catalog_ready` never turns
   true, and the assistant correctly answers every product question with
   `catalog_syncing` instead of quoting the catalogue. Webhook events keep
   the handful of products a shopper happens to touch up to date, which
   makes the gap easy to miss — the store looks connected, because it IS
   connected.
   - `WORKER_KIND=commerce-sync`
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
   - `PLUGIN_SECRETS_MASTER_KEY` — the same value the Backend API uses.
     Catalogue pages are fetched with the store's installation secret, which
     is stored encrypted; without this key every job fails to authenticate.
   - Optional: `COMMERCE_WORKER_POLL_MS` (default `5000`),
     `COMMERCE_WORKER_MAX_IDLE_POLL_MS` (default `30000` — see "Idle polling"
     below), `COMMERCE_WORKER_RECONCILE_MS` (default `900000` — how often
     connected stores get a bounded incremental reconciliation pass)
   - Locally: `npm run worker:commerce-sync`
4. **SEO Crawler Worker** (also handles backlink scans, keyword research and
   performance audits — one poller, one process, claiming all four
   `background_jobs` job types)
   - `WORKER_KIND=seo-crawler`
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (same two secrets as every
     other worker kind — this worker is given nothing extra; Core remains
     the authorization boundary, and the worker only ever trusts a
     `seo_crawls`/`seo_backlink_scans`/`seo_keyword_research_runs`/
     `seo_performance_audits` row that Core itself created). If the
     plan-gated `seo_backlinks` / `seo_keywords` / `seo_performance` modules
     are enabled for any plan, this same process also reads
     `platform_backlinks_provider_config` / `platform_keywords_provider_config`
     / `platform_performance_provider_config` through the service client to
     reach the configured vendor for each — no separate credential or env
     var is given to it. Rank Tracking does NOT run on this worker: it has
     no user-triggered job, only a periodic watchlist refresh, so it runs as
     a ticker inside the Backend API process instead (see below).
   - Optional: `SEO_CRAWLER_USER_AGENT` (default `KindredSeoBot/1.0
     (+self-hosted)`), `SEO_WORKER_INTERVAL_MS` (default `5000`),
     `SEO_WORKER_MAX_IDLE_POLL_MS` (default `30000`),
     `SEO_WORKER_LOCK_TTL_SECONDS` (default `120`)
   - No public port, no public UI. The end user never sees the crawler
     engine (SiteOne) — all SEO business logic, normalization, scoring and
     UI belong to this codebase.
   - Resource limits: recommend 0.5–1 vCPU / 512MB–1GB RAM per instance to
     start; scale instance count (not size) if audit volume grows, since
     each crawl is already bounded by plan-resolved page/duration/byte
     limits (server/services/seo/limits.ts) and never blocks the event loop
     for long stretches (page fetches are async with per-request timeouts).
     A backlink scan is one outbound HTTP call to the vendor, so it adds
     negligible load next to the crawler.
   - Graceful shutdown: on `SIGTERM`/`SIGINT` the worker stops claiming new
     jobs immediately and waits up to 30s for any in-flight crawl/scan to
     reach a heartbeat/completion boundary before exiting; a job still
     running past that window is safely picked up again once its lock TTL
     expires (crash-recovery, not data loss —
     `background_jobs.lock_expires_at`).

No domain or port required for any of these services.

## SEO Rank Tracking ticker (runs on the Backend API, not a worker)

Unlike Backlinks and Keyword Research, Rank Tracking has no user-triggered
"run" — it's a persistent per-site keyword watchlist that gets refreshed on
a schedule. `server/services/seo/rankTrackingTicker.ts` is started from
`server/index.ts` (the Backend API process) alongside the other
observability tickers, on a 15-minute `setInterval`. It acquires a
cluster-wide lease (`server/services/observability/tickerLease.ts`, same
mechanism as `alertingTicker.ts`) before each run so horizontally-scaled API
replicas never double-check the same keyword. It no-ops entirely unless a
platform Rank Tracking provider is configured and active
(`platform_rank_tracking_provider_config`). No extra env var or worker
deployment is required for it — it ships with the Backend API container.

## Backend API production env

The Backend API container should NOT run worker loops in production:

- `AI_KB_INTELLIGENCE_WORKER_INPROC` unset / `0`
- `AI_SOURCE_SYNC_WORKER_INPROC`     unset / `0`
- `AI_KB_WORKER_INPROC`              unset / `0` (deprecated)

If `AI_KB_WORKER_INPROC=1` is detected, the server logs a deprecation warning
and starts the corresponding loop in-process for backward compatibility.

## Env reference (all kinds)

| Preferred                  | Legacy fallback                              |
|----------------------------|----------------------------------------------|
| `WORKER_ID`                | `AI_KB_WORKER_ID`                            |
| `WORKER_INTERVAL_MS`       | `AI_KB_WORKER_INTERVAL_MS` / `AI_KB_WORKER_POLL_MS` |
| `WORKER_LOCK_TTL_SECONDS`  | `AI_KB_WORKER_LOCK_TTL_SECONDS`              |

## Idle polling

Every queue worker polls at its configured interval while it finds work,
and eases off while its queue stays empty: the first empty poll still waits
the normal interval, consecutive ones double the wait up to a ceiling, and
the first poll that finds work resets it. A busy queue behaves exactly as
before; an idle one stops asking the database every few seconds around the
clock. The ceiling is also the longest a new job can wait after a quiet
spell:

| Kind                | Ceiling env                          | Default |
|---------------------|--------------------------------------|---------|
| `intelligence`      | `AI_KB_WORKER_MAX_IDLE_POLL_MS`      | `30000` |
| `source-sync`       | `AI_SOURCE_WORKER_MAX_IDLE_POLL_MS`  | `30000` |
| `seo-crawler`       | `SEO_WORKER_MAX_IDLE_POLL_MS`        | `30000` |
| `commerce-sync`     | `COMMERCE_WORKER_MAX_IDLE_POLL_MS`   | `30000` |
| channels            | `CHANNELS_MAX_IDLE_POLL_MS`          | `4000`  |
| `regression-runner` | `REGRESSION_WORKER_MAX_IDLE_POLL_MS` | `60000` |
| `channels`          | `CHANNELS_MAX_IDLE_POLL_MS`          | `5000`  |

The channels worker's is short because people wait on it: a customer's first
message, a reply, a connect in the panel. An idle poll there is one probe of
an index and writes nothing.

The Channels Worker's is short on purpose: a customer's message, the team's
reply and the connecting of a bot all wait on that queue.

Interval and lease variables are read as plain integers and clamped to a
sane range: a value such as `5s` or a typo no longer turns into a
millisecond-scale poll.

## Local commands

```
npm run worker                  # default kind=intelligence
npm run worker:intelligence
npm run worker:source-sync
npm run worker:seo-crawler
npm run worker:all
```