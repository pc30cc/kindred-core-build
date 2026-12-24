# SEO / Website Audit

A native feature: a workspace member can crawl and analyze the technical SEO
health of a website that is **already registered in that workspace**
(`workspace_domains` — the same table `Settings → Domains` uses; no separate
"sites" concept exists). There is deliberately **no domain-ownership
verification** — registration in the workspace is the only authorization
check.

## Architecture

```
Web App → Core API (server/routes/seo.ts)
            → server/services/seo/{siteResolver,limits,crawlService}.ts
            → generic job queue (server/services/jobs/*, background_jobs)
                → SEO Crawler Worker (worker/seo-crawler/, WORKER_KIND=seo-crawler)
                    → server/services/seo/crawler/* (fetch, HTML parse, robots, sitemap, BFS)
                    → server/services/seo/canonicalRepository.ts (pages, links, link-graph finalize)
                    → server/services/seo/rules/* (issue rules)
                    → server/services/seo/scoring/score.ts (SEO Health Score)
            → Supabase/Postgres (seo_crawls, seo_pages, seo_links, seo_issues,
              seo_issue_pages, seo_sitemaps, seo_performance_results)
            → SEO UI (src/pages/app/seo/SeoPage.tsx)
```

`background_jobs` is a fully generic async job queue with no SEO knowledge —
any future worker kind (DNS checks, SSL checks, uptime, performance audits)
can reuse it. All SEO-specific state lives in the `seo_*` tables, which
reference a job by id but own their own richer status/progress fields.

The crawl **never** runs synchronously inside an API request. `POST
/api/seo/:workspaceId/crawls` only enqueues a job and returns immediately;
the actual crawl happens in a separate worker process/container.

## Security model

- **No arbitrary URL crawling.** The client sends only `{ siteId }`. The
  server resolves the canonical URL from `workspace_domains` itself
  (`server/services/seo/siteResolver.ts`) before ever creating a job. There
  is no endpoint anywhere that accepts a URL from the client.
- **Tenant isolation, multiple layers.** Every route calls
  `authorizeWorkspaceAccess` first; every DB read/write is additionally
  scoped by `workspace_id` in the query itself (never trusting a resource id
  alone); every `seo_*` table carries its own `workspace_id` FK.
- **SSRF-hardened transport**, reused (not reimplemented) from the Data Hub
  crawler: `shared/net/hostGuard.ts` (blocklist primitives) +
  `server/services/ai-agent/crawler/safeCrawlFetch.ts`'s `assertHopAllowed`
  (per-hop redirect revalidation) and `pinnedFetch` (connect-time DNS
  pinning against rebinding). See `server/services/seo/crawler/seoFetch.ts`.
- **Crawl scope.** `isSameDomain()` (www-stripped exact-host match) gates
  every fetch and every enqueue: `example.com` authorizes crawling any path
  under `example.com`, but never an external domain discovered on a page,
  and never a subdomain (`admin.example.com` requires its own separate
  registration).
- **Plan-aware limits**, resolved server-side, never trusted from the
  client: `server/services/seo/limits.ts` (`seo_max_pages_per_crawl`,
  `seo_max_depth`, `seo_max_duration_seconds`, byte caps, concurrency,
  frequency, etc).
- **Least-privilege worker.** The SEO crawler worker needs only
  `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` — the same two secrets every
  other worker in this repo already has. It carries no platform secrets it
  doesn't use.

## Links, depth and sitemaps

- **Broken internal link**: its target answered with an error (4xx, 5xx) or
  could not be reached at all (DNS, timeout, a redirect loop, a redirect to a
  private address). A target that robots.txt closes to crawlers
  (`robots_blocked`), or that redirects to a public page of another site
  (`redirect_external`), is not opened and is not broken. The verdict is this
  crawl's: a link whose target was not visited this time has none
  (`isBrokenTarget`, `finalizeCanonicalLinkGraph`).
- **Redirects**: an address that only redirects to another one of the site is
  stored as that redirect (its own status, `final_url`, `redirect_chain`), with
  no title or content. The page it leads to is audited once, under its own
  address, whatever leads there: `http://` and `https://`, or the bare domain
  and www, are never two pages with one title. `pages_crawled` and the plan's
  page limit count pages, not redirects. An address that differs only by a
  slash at the end or a tracking code is the same address.
- **www**: the site is registered without www and is one site with it. A
  robots.txt that redirects between the two is followed (`isRobotsRedirectAllowed`,
  the AI's website sources too), and a site whose bare domain does not answer
  (no DNS record, no valid certificate) is read on www (`locateSite`).
- **Links to a page** (`incoming_internal_links_count`): the links other pages
  have to it, or to an address that redirects to it; its links to itself do not
  count. **Orphan pages** are the indexable pages of the sitemap with none, and
  are only reported when every page the site shows (its sitemap and its links)
  was visited: after a crawl that stopped at a limit, the link may be on a page
  that was not reached. A performance audit takes the home page, then the pages
  with the most links to them.
- **Depth**: the fewest clicks from the home page; null (shown as a dash) when
  no link leads to the page. The plan's `seo_max_depth` counts the same clicks;
  the links of a sitemap page no link has led to so far are followed from there.
- These, `discovered_via` and `response_time_ms` are measured by each crawl, so
  they are kept on that crawl's row of the page (`seo_crawl_url_membership`,
  migration 399) and not with the stored content, which an unchanged page
  shares with earlier crawls.
- **Reading a page** (`htmlParse.ts` over `shared/markupScan.ts`): its tags as a
  browser reads them. Attributes with or without quotes, entities decoded,
  relative links and the canonical from the page's `<base href>`; what stands in
  a comment, a script, a style or a template is no tag of the page. `noscript`
  counts, since the crawler runs no script.
- **Sitemaps**: the ones robots.txt declares; `/sitemap.xml` is tried only when
  none of them can be read, and is recorded only when a sitemap is there. A site
  with neither has `sitemapCount` 0 and no sitemap error. A sitemap may be a
  gzip file (`sitemap.xml.gz`), whatever its type says.
- **Sitemaps are inside the crawl's limits**: at most 20, together at most half
  of the plan's `seo_max_total_bytes` (never over 50 MB, unpacked) and half of
  its time, so pages always have the rest. A sitemap there was no room for is
  left out, not reported as an error; the crawl is then cut short by that limit.
  So is one whose site announces more than 20 sitemaps, or more than 20,000
  addresses in one of them (`max_sitemaps`); the others are read all the same.
  Everything a crawl downloads counts, a page given up as too large included.
- **A crawl that a limit cut short** keeps which one in `seo_crawls.truncated_by`
  (migration 399b): `max_pages`, `max_depth` (links past the plan's number of
  clicks were left), `max_duration`, `max_total_bytes` or `max_sitemaps` (named
  only when no limit of the plan left anything out). The report then says
  that it is on a part of the site (`seo.partial`), and no address is marked
  removed: a page that was not reached is not a page that is gone. An address
  with no room at first that was visited after all does not count, nor does one
  that robots.txt closes.

## Scoring

`server/services/seo/scoring/score.ts` — versioned (`score_version`),
deterministic, never touched by an LLM. Penalty = severity weight ×
log-dampened affected-count factor × percent-of-site factor. The full
breakdown (which issues cost how many points) is persisted on
`seo_crawls.score_breakdown` and shown in the Overview tab.

## Performance module (plan-gated, provider-agnostic)

A fourth module, structurally close to Backlinks/Keywords but auditing a
bounded batch of pages per run instead of one target:

```
Web App → Core API (server/routes/seo.ts, /performance-audits routes)
            → server/services/seo/{performanceLimits,performanceAuditService}.ts
            → generic job queue (background_jobs, job_type=seo_performance_audit)
                → SEO Crawler Worker (worker/seo-crawler/, WORKER_KIND=seo-crawler
                  — same process as the other three SEO job types; claims
                  all four)
                    → worker/seo-performance/processAudit.ts
                    → server/services/seo/performance/ (pluggable provider adapter)
            → Supabase/Postgres (seo_performance_audits, seo_performance_results,
              platform_performance_provider_config)
            → SEO UI (SeoPage.tsx's Performance tab)
```

- **Plan-gated, opt-in by default.** `seo_performance` defaults to `false`
  in every plan's entitlements. Its limits
  (`seo_performance_max_pages_per_audit`, `seo_performance_audit_frequency_hours`)
  are resolved in `server/services/seo/performanceLimits.ts`.
- **Pluggable vendor, platform-level config.** `server/services/seo/performance/`
  follows the same adapter shape as the other three modules, with
  `providers/pagespeed.ts` calling Google's PageSpeed Insights v5 API — a
  single synchronous HTTP call that runs a real Lighthouse audit server-side
  (no headless Chrome on our own infrastructure) and returns Performance,
  Accessibility, Best Practices and SEO category scores plus Core Web
  Vitals (LCP, CLS, INP, FCP, TBT) directly. The active vendor is
  `platform_performance_provider_config`, set from `/admin/seo-integrations`.
  Unlike the other three modules' `{login, password}` shape, PageSpeed
  Insights authenticates with a single optional API key (`{apiKey}`) — it
  works keyless at a lower shared quota.
- **Credential never reaches the browser**, same guarantee as the other
  modules.
- **Runs on top of a completed crawl, not an arbitrary URL.**
  `POST /:workspaceId/crawls/:crawlId/performance-audits` takes only the
  crawl to audit; up to the plan's `seo_performance_max_pages_per_audit`
  already-crawled indexable pages are selected server-side (home page
  first, then by internal-link count) — the client never supplies a page
  list or URL.

## Deployment (Coolify)

See `docs/WORKERS_DEPLOYMENT.md` — add one more service from the existing
`Dockerfile.worker` image with `WORKER_KIND=seo-crawler`. No public port, no
domain, container-running-status healthcheck (already built into the shared
image). Env vars: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (required),
`SEO_CRAWLER_USER_AGENT`, `SEO_WORKER_INTERVAL_MS`,
`SEO_WORKER_LOCK_TTL_SECONDS` (all optional, sane defaults).

### A run and its job

- The worker holds a job for as long as its run lasts: a timer renews the lease
  (`server/services/jobs/lease.ts`), so a slow site or a long write is never
  started a second time beside the first. Every claim has a holder id of its
  own, also within one process: a run that lost its job stops, without ending
  the job or writing results.
- A run ends with its job. The database closes the run in the step that ends the
  job (trigger `background_jobs_seo_run_ends_t`, migration 416e): cancelled with
  a cancelled job, failed otherwise, with the job's error. What the worker wrote
  before stays. When the worker is stopped during every attempt of a job (a
  deploy, memory), the queue gives the job up at the next poll. An open run takes
  one of the workspace's places, so none may stay behind.
- **A crawl that read no page is a failure**, never an audit with a score: the
  site is down, unknown to the DNS, closed by its robots.txt or guarded against
  bots, or its home page leads to another site or is no web page
  (`SiteUnreadableError`). `error_message` is `site_unreadable: <reason>` and
  `error_category` names the kind, which the page puts in words
  (`seo.empty.failedReason`). The addresses the site had stay as they were.
  Only a site that did not answer, or answered 5xx, 408 or 429, is tried again.
  Any other failure is one on our side: the page says so, never its message.
- **A crawl is completed once all of it was read and stored.** Every read of
  what it stored goes to the end of the rows (`readEveryRow`: one read returns
  1000 at most), and a read or write that the database refuses ends the attempt
  (`mustSucceed`): "it failed" is never taken for "there is none". Text the
  database takes in no field (a NUL, half of an emoji cut at a length limit) is
  left out before a page is stored (`storable`), and a link is known by a hash
  when its address is too long for the index, so what a page holds never ends a
  crawl.
- A crawl that is run again (its worker died, or a call to the database failed)
  replaces the issues and sitemaps of the attempt before it.
- A run whose job goes back to the queue after a failed attempt (two attempts
  by default) is shown as `queued` again, without an error, so the page keeps
  following it. `failed` is the last attempt's.

## Backlinks module (plan-gated, provider-agnostic)

A second, independently plan-gated module living alongside the crawler,
sharing its worker process (one poller, one container — a backlink scan is a
single vendor HTTP call, not a multi-page crawl, so it doesn't warrant its
own container) but with its own result tables:

```
Web App → Core API (server/routes/seo.ts, /backlink-scans routes)
            → server/services/seo/{backlinksLimits,backlinkService}.ts
            → generic job queue (background_jobs, job_type=seo_backlink_scan)
                → SEO Crawler Worker (worker/seo-crawler/, WORKER_KIND=seo-crawler
                  — same process as the crawl loop; claims both job types)
                    → worker/seo-backlinks/processScan.ts
                    → server/services/seo/backlinks/ (pluggable provider adapter)
            → Supabase/Postgres (seo_backlink_scans, seo_backlinks,
              platform_backlinks_provider_config)
            → SEO UI (SeoPage.tsx's Backlinks tab)
```

- **Plan-gated, opt-in by default.** Unlike the always-on crawl module, the
  `seo_backlinks` module defaults to `false` in every plan's entitlements
  (`server/services/billing/capabilityRegistry.ts`) — a platform admin must
  explicitly enable it per plan (`/admin/plans`) before any workspace on that
  plan can use it. Its own limits (`seo_backlinks_max_per_scan`,
  `seo_backlinks_workspace_concurrent_scans`,
  `seo_backlinks_scan_frequency_hours`) are resolved the same way as the
  crawler's, in `server/services/seo/backlinksLimits.ts`.
- **Pluggable vendor, platform-level config.** The actual backlink-data
  vendor is never hardcoded into call sites: `server/services/seo/backlinks/`
  defines a small adapter interface (`types.ts`) with one concrete
  implementation today (`providers/dataforseo.ts`, DataForSEO's `live`
  Backlinks API — one synchronous HTTP call per scan, no task polling). Which
  vendor is active is a single platform-level config row
  (`platform_backlinks_provider_config`, same singleton-credential shape as
  `platform_sms_provider_config`), set from `/admin/seo-integrations`. Adding
  a second vendor is one new adapter file plus one branch in
  `resolveProvider()` — no route or UI call site changes.
- **Credential never reaches the browser.** The admin UI only ever sees
  `hasCredentials: boolean` and the login (never the password); the actual
  vendor credential is read only by `server/services/seo/backlinks/index.ts`
  through the service-role client.
- **No arbitrary URL, same as the crawler.** `POST /:workspaceId/backlink-scans`
  takes only `{ siteId }`; the target URL is resolved server-side from
  `workspace_domains` via the same `siteResolver.ts` the crawler uses.

## Keyword Research module (plan-gated, provider-agnostic)

A third module, structured identically to Backlinks: same worker process,
same job-queue pattern, its own result tables and its own plan-gated limits.

```
Web App → Core API (server/routes/seo.ts, /keyword-runs routes)
            → server/services/seo/{keywordsLimits,keywordResearchService}.ts
            → generic job queue (background_jobs, job_type=seo_keyword_research)
                → SEO Crawler Worker (worker/seo-crawler/, WORKER_KIND=seo-crawler
                  — same process as the crawl + backlink scan loops; claims
                  all three job types)
                    → worker/seo-keywords/processRun.ts
                    → server/services/seo/keywords/ (pluggable provider adapter)
            → Supabase/Postgres (seo_keyword_research_runs, seo_keyword_results,
              platform_keywords_provider_config)
            → SEO UI (SeoPage.tsx's Keywords tab)
```

- **Plan-gated, opt-in by default.** `seo_keywords` defaults to `false` in
  every plan's entitlements, same as Backlinks. Its limits
  (`seo_keywords_max_per_lookup`, `seo_keywords_workspace_concurrent_runs`,
  `seo_keywords_lookup_frequency_hours`) are resolved in
  `server/services/seo/keywordsLimits.ts`.
- **Pluggable vendor, platform-level config.** `server/services/seo/keywords/`
  follows the same adapter shape as Backlinks, with `providers/dataforseo.ts`
  calling DataForSEO's `google_ads/search_volume/live` endpoint. The active
  vendor is a single platform-level config row
  (`platform_keywords_provider_config`), set from `/admin/seo-integrations`.
- **Credential never reaches the browser**, same guarantee as Backlinks.
- **Seed keywords, not arbitrary crawling.** `POST /:workspaceId/keyword-runs`
  takes `{ siteId, seedKeywords }` (1–1000 keywords, bounded by the plan's
  `seo_keywords_max_per_lookup`); the provider returns search volume, CPC and
  a locally-derived competition level (low/medium/high) for each seed.

## Rank Tracking module (plan-gated, provider-agnostic)

Structurally different from the other two modules: there is no user-triggered
"run" to poll for completion. A workspace builds a persistent per-site
keyword watchlist, and a periodic ticker refreshes each tracked keyword's
search position on a schedule — so it does not use `background_jobs` or the
SEO Crawler Worker at all.

```
Web App → Core API (server/routes/seo.ts, /tracked-keywords routes)
            → server/services/seo/{rankTrackingLimits,rankTrackingService}.ts
            → Supabase/Postgres (seo_tracked_keywords — direct writes, no queue)

server/index.ts (Backend API process)
    → server/services/seo/rankTrackingTicker.ts (setInterval, 15 min,
      cluster-wide lease via tickerLease.ts — same pattern as
      alertingTicker.ts)
        → server/services/seo/rankTracking/ (pluggable provider adapter)
        → Supabase/Postgres (seo_rank_checks, seo_tracked_keywords)
        → SEO UI (SeoPage.tsx's Rank Tracking tab)
```

- **Plan-gated, opt-in by default.** `seo_rank_tracking` defaults to `false`
  in every plan's entitlements. Its limits (`seo_rank_tracking_max_keywords`,
  `seo_rank_tracking_check_frequency_hours`) are resolved in
  `server/services/seo/rankTrackingLimits.ts`.
- **Pluggable vendor, platform-level config.** `server/services/seo/rankTracking/`
  follows the same adapter shape as the other two modules, with
  `providers/dataforseo.ts` calling DataForSEO's `serp/google/organic/live`
  endpoint and scanning the result for the tracked domain. The active vendor
  is `platform_rank_tracking_provider_config`, set from
  `/admin/seo-integrations`.
- **Credential never reaches the browser**, same guarantee as the other
  modules.
- **No user-triggered run; the ticker is the only writer of rank data.**
  `POST /:workspaceId/tracked-keywords` only adds a keyword to the watchlist
  (bounded by `seo_rank_tracking_max_keywords`) with `next_check_at = now()`
  for an immediate first check; `rankTrackingTicker.ts` is the sole process
  that ever calls the vendor and writes `seo_rank_checks` /
  `seo_tracked_keywords.last_position`. A per-keyword provider error bumps
  `next_check_at` by 1 hour rather than leaving the keyword perpetually due.
  The one exception is the row's "check now" button
  (`POST /:workspaceId/tracked-keywords/:keywordId/check`), a synchronous
  vendor call: it is throttled to one check per keyword per hour, counted
  from the keyword's last check, and one at a time (429 `frequency_limit`
  with `retryAfterSeconds`; audit 2026-11-04). A website also asks for no
  more keywords by hand within an hour than its plan tracks (429
  `site_checks_used`).
- **The clock is the keyword's, not its row's** (migration 390c). When a
  keyword was last asked for is kept per workspace, host, keyword and device
  in `seo_rank_check_times`, so a keyword (or its website) removed and added
  again waits for the rest of the hour by hand and for the rest of the plan's
  interval on the schedule.
- **Another keyword in the place of one waits for its turn.** Within the plan's
  interval the schedule asks for no more keywords of a website than the plan
  tracks (`seo_rank_tracking_max_keywords`, desktop and mobile counted apart),
  so a keyword that takes the place of one already checked has its first check
  when the interval of the oldest check ends, or at once by hand. A keyword
  that stays on the list is not counted again: it keeps its own interval.
- **Only what the plan in force covers is checked.** Before each vendor call
  the workspace's `seo` and `seo_rank_tracking` modules and its
  `seo_rank_tracking_max_keywords` are read: without them nothing is asked,
  and of a list longer than the plan's number the oldest keywords are checked.
  The rest stay on the list and are looked at again a day later, so tracking
  resumes with the plan. A plan that cannot be read is tried again an hour
  later, without a vendor call.
- **Market.** A keyword in Persian or Arabic script is checked for Iran in
  Persian, any other for the United States in English.

### Cooldowns (enforced since 2026-11-04)

The plan cooldowns are checked when a run is started, before any job is
queued, and a run inside one is refused with 429 `frequency_limit` and
`retryAfterSeconds`. On a plan whose `seo_max_pages_per_crawl` is 0 an audit is
refused with 403 `no_pages_in_plan`. The plan's number of open runs, the cooldown, the job and
the run's row are one step in the database, one start at a time per workspace
(`seo_run_start()`, migration 390c, called by `server/services/seo/startRun.ts`),
so requests sent together start no more runs than one after another. Each
cooldown counts from the last run of its kind started for the same subject,
whatever its outcome (a website is its host: removed and added again it keeps
the clock of its last run). One outcome waits less: a run that failed for a
cause of ours or the vendor's (our account refused or out of credit, the
provider off, its error or its silence, a fault of our own) holds the next one
back for an hour at most (migration 441, whose list names each
`error_category`; a new one is added to that list or is the customer's,
`src/test/seo/latestRuns.test.ts`). The cooldowns:
`seo_crawl_frequency_hours` (a site's audits), `seo_backlinks_scan_frequency_hours`
(a site's backlink scans), `seo_keywords_lookup_frequency_hours` (a site's
keyword lookups), `seo_performance_audit_frequency_hours` (a crawl's
performance audits), `seo_explorer_scan_frequency_hours` (a domain's last
completed Site Explorer lookup) and `brand_radar_check_frequency_hours` (a workspace's AI
and Web Brand Radar runs, each on its own; Brand Radar also never runs twice
at once). A value of 0 or -1 waits for nothing. Site Explorer's holds for its
three lookups (backlinks, keywords, competing domains), each with its own
clock per domain.

### What the pages show while the newest run is no result

The `latest` reads of audits, backlink scans, keyword lookups and performance
audits answer the newest run and, as `completed`, the newest that completed.
The page keeps that last result under a line on the newest run while it is
queued or running, or once it failed or was cancelled. Backlinks, Keywords and
History are drawn whatever the audit's state, also for a site never audited; a
completed audit of the history opens its own report.

### What the vendor's figures cover

- Keyword lookups, Site Explorer's organic keywords and its competing domains
  ask DataForSEO about Google in the United States in English
  (`server/services/seo/keywords/providers/dataforseo.ts`), whatever the
  keyword's language; the pages say so.
- A backlink scan stores at most the plan's number of links. Only the total is
  over every link the vendor knows; referring domains, dofollow and new links
  are counted over the stored ones, and the pages say so when the two differ.
- Only live links are asked for, so there is no figure for lost ones
  (`lost_backlinks` stays empty).

## Known V1 limitations

- Performance/Lighthouse auditing is schema-only (see above).
- robots.txt "parse errors" are not distinguished from "no rules matched" —
  a malformed file degrades to "no directives" rather than surfacing a
  distinct parse-error state.
- Sitemap-vs-crawl comparison ("404 URLs in sitemap", "non-indexable URLs in
  sitemap") is computed against a bounded in-run sample of sitemap URLs
  (`seo_crawls.sitemap_summary`), not against every sitemap URL ever seen,
  to avoid unbounded fetches purely for reporting.
- Mixed-content detection is a regex heuristic (`http://` in an `src`/`href`
  attribute on an HTTPS page), not a full resource-load audit.
