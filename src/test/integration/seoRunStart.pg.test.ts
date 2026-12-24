// @vitest-environment node
/**
 * Starting SEO runs and checking tracked keywords within the plan, on a real
 * database built by the whole chain (migration 390c). Only the vendor's HTTP
 * answers are made up:
 *
 *   · of requests sent together, only as many start as the plan allows, each
 *     with exactly one job, for every kind of run;
 *   · a refused or failed start leaves no row and no job behind;
 *   · a run ends with its job, whoever ends it, so its place is free (416e);
 *   · a Site Explorer domain waits for the plan's interval in every lookup;
 *   · a website removed and added again keeps the clock of its last run;
 *   · a run that failed on our side or the vendor's holds the next one back for
 *     an hour at most, any other for the plan's cooldown (441);
 *   · keywords added together stay within the plan's number;
 *   · a keyword removed and added again keeps the clock of its last check;
 *   · the scheduled check asks the vendor only about keywords the plan in
 *     force covers, and takes them up again with the plan.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;
type Start = () => Promise<{ id: string; job_id: string }>;

/** The keywords the vendor was asked to rank. */
let asked: string[] = [];
const fakeVendor = async (_url: unknown, init?: { body?: string }) => {
  const body = (JSON.parse(init?.body || '[{}]') as Row[])[0];
  asked.push(String(body.keyword));
  const items = [{ type: 'organic', rank_absolute: 4, rank_group: 4, domain: 'nowhere.test', url: 'https://nowhere.test/' }];
  return new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ items }] }] }), { status: 200 });
};

suite('SEO runs and keyword checks within the plan', () => {
  let chain: FullChainDatabase;
  let config: never;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];
  const count = async (sql: string, params: unknown[] = []): Promise<number> => Number((await one(`SELECT count(*)::int AS n FROM ${sql}`, params)).n);

  const owner = randomUUID();
  let ws = '';
  let site = '';
  let host = '';

  const limit = (key: string, value: number) => q(
    `INSERT INTO public.workspace_limit_overrides (workspace_id, limit_key, limit_value) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, limit_key) DO UPDATE SET limit_value = EXCLUDED.limit_value`, [ws, key, value]);
  const module = async (key: string, enabled: boolean) => {
    await q(`INSERT INTO public.workspace_module_overrides (workspace_id, module_key, enabled) VALUES ($1, $2, $3)
             ON CONFLICT (workspace_id, module_key) DO UPDATE SET enabled = EXCLUDED.enabled`, [ws, key, enabled]);
  };
  const addSite = async (): Promise<string> => (await one(
    `INSERT INTO public.workspace_domains (workspace_id, domain) VALUES ($1, $2) RETURNING id`, [ws, `www.${host}`])).id as string;

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `seo_run_start_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `o-${owner.slice(0, 8)}@test.local`]);
    await q(`INSERT INTO public.platform_rank_tracking_provider_config (singleton, provider_name, config, is_active) VALUES (true, 'dataforseo', $1, true)
             ON CONFLICT (singleton) DO UPDATE SET provider_name = EXCLUDED.provider_name, config = EXCLUDED.config, is_active = true`,
    [JSON.stringify({ login: 'login', password: 'password' })]);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    config = (await import('../../../server/config.js')).loadConfig() as never;
    vi.stubGlobal('fetch', fakeVendor);
  }, 600_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  }, 60_000);

  beforeEach(async () => {
    asked = [];
    ws = randomUUID();
    host = `site-${ws.slice(0, 8)}.test`;
    await q(`UPDATE public.seo_tracked_keywords SET is_active = false`);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    site = await addSite();
    for (const key of [
      'seo_backlinks_max_per_scan', 'seo_keywords_max_per_lookup', 'seo_performance_max_pages_per_audit',
      'seo_explorer_max_backlinks_per_scan', 'seo_explorer_max_keywords_per_scan',
    ]) await limit(key, 100);
    await module('seo', true);
    await module('seo_rank_tracking', true);
  });

  const services = async () => ({
    ...(await import('../../../server/services/seo/crawlService.js')),
    ...(await import('../../../server/services/seo/backlinkService.js')),
    ...(await import('../../../server/services/seo/keywordResearchService.js')),
    ...(await import('../../../server/services/seo/performanceAuditService.js')),
    ...(await import('../../../server/services/seo/siteExplorerService.js')),
  });
  const starts = async (crawlId = ''): Promise<Record<string, Start>> => {
    const s = await services();
    const args = () => ({ workspaceId: ws, siteId: site, userId: owner });
    const domain = () => ({ workspaceId: ws, domain: 'rival.test', userId: owner });
    return {
      seo_crawl: () => s.createCrawl(config, args()),
      seo_backlink_scan: () => s.createBacklinkScan(config, args()),
      seo_keyword_research: () => s.createKeywordResearchRun(config, { ...args(), seedKeywords: ['shoes', 'کفش'] }),
      seo_performance_audit: () => s.createPerformanceAudit(config, { workspaceId: ws, crawlId, userId: owner }),
      seo_explorer_backlink_scan: () => s.createExplorerBacklinkScan(config, domain()),
      seo_explorer_keyword_scan: () => s.createExplorerKeywordScan(config, domain()),
      seo_explorer_competitor_scan: () => s.createExplorerCompetitorScan(config, domain()),
    };
  };
  /** Twenty requests at once: how many started, and why the others did not. */
  const together = async (start: Start) => {
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => start()));
    const refusals = results.flatMap((r) => (r.status === 'rejected' ? [String((r.reason as { reason?: string }).reason ?? r.reason)] : []));
    return { started: 20 - refusals.length, refusals: [...new Set(refusals)] };
  };
  const jobs = (type: string) => count(`public.background_jobs WHERE workspace_id = $1 AND job_type = $2`, [ws, type]);

  it('twenty requests together start one run with one job, for every kind of website run', async () => {
    for (const key of ['seo_crawl_frequency_hours', 'seo_backlinks_scan_frequency_hours', 'seo_keywords_lookup_frequency_hours', 'seo_performance_audit_frequency_hours']) await limit(key, 24);
    for (const key of ['seo_workspace_concurrent_jobs', 'seo_site_concurrent_jobs', 'seo_backlinks_workspace_concurrent_scans', 'seo_keywords_workspace_concurrent_runs']) await limit(key, 50);
    const crawl = await (await starts()).seo_crawl();
    await q(`UPDATE public.background_jobs SET created_at = now() - interval '2 days' WHERE id = $1`, [crawl.job_id]);
    await q(`UPDATE public.seo_crawls SET created_at = now() - interval '2 days', status = 'completed' WHERE id = $1`, [crawl.id]);
    const all = await starts(crawl.id);
    for (const [kind, table] of [
      ['seo_crawl', 'seo_crawls'], ['seo_backlink_scan', 'seo_backlink_scans'],
      ['seo_keyword_research', 'seo_keyword_research_runs'], ['seo_performance_audit', 'seo_performance_audits'],
    ]) {
      const before = await jobs(kind);
      expect(await together(all[kind]), kind).toEqual({ started: 1, refusals: ['frequency_limit'] });
      expect(await jobs(kind) - before, kind).toBe(1);
      const row = await one(`SELECT r.status, r.created_by, j.status AS job, j.max_attempts, j.payload FROM public.${table} r JOIN public.background_jobs j ON j.id = r.job_id
                             WHERE r.workspace_id = $1 ORDER BY r.created_at DESC LIMIT 1`, [ws]);
      expect(row, kind).toMatchObject({ status: 'queued', created_by: owner, job: 'queued', max_attempts: 2 });
      expect(row.payload, kind).toEqual(kind === 'seo_performance_audit' ? { crawlId: crawl.id } : { siteId: site, host });
    }
    expect((await one(`SELECT seed_keywords FROM public.seo_keyword_research_runs WHERE workspace_id = $1`, [ws])).seed_keywords).toEqual(['shoes', 'کفش']);
  }, 60_000);

  it('the plan\'s number of open runs holds for requests sent together, per site and per workspace', async () => {
    await limit('seo_crawl_frequency_hours', 0);
    await limit('seo_workspace_concurrent_jobs', 3);
    await limit('seo_site_concurrent_jobs', 2);
    const { seo_crawl } = await starts();
    expect(await together(seo_crawl)).toEqual({ started: 2, refusals: ['site_concurrency_limit'] });
    host = `b-${host}`;
    site = await addSite();
    expect(await together(seo_crawl)).toEqual({ started: 1, refusals: ['workspace_concurrency_limit'] });
    // Without a limit nothing is counted.
    await limit('seo_workspace_concurrent_jobs', -1);
    await limit('seo_site_concurrent_jobs', -1);
    expect(await together(seo_crawl)).toEqual({ started: 20, refusals: [] });
  });

  it('the three Site Explorer lookups share the workspace\'s number', async () => {
    await limit('seo_explorer_workspace_concurrent_scans', 2);
    await limit('seo_explorer_scan_frequency_hours', 0);
    const all = await starts();
    await all.seo_explorer_backlink_scan();
    await all.seo_explorer_keyword_scan();
    await expect(all.seo_explorer_competitor_scan()).rejects.toMatchObject({ reason: 'workspace_concurrency_limit' });
    expect(await jobs('seo_explorer_competitor_scan')).toBe(0);
  });

  it('a run ends with its job, however the job ended, and its place is free again', async () => {
    for (const key of [
      'seo_crawl_frequency_hours', 'seo_backlinks_scan_frequency_hours', 'seo_keywords_lookup_frequency_hours',
      'seo_performance_audit_frequency_hours', 'seo_explorer_scan_frequency_hours',
    ]) await limit(key, 0);
    for (const key of [
      'seo_workspace_concurrent_jobs', 'seo_site_concurrent_jobs', 'seo_backlinks_workspace_concurrent_scans',
      'seo_keywords_workspace_concurrent_runs', 'seo_explorer_workspace_concurrent_scans',
    ]) await limit(key, 1);
    const queue = await import('../../../server/services/jobs/queue.js');
    await q(`UPDATE public.background_jobs SET status = 'cancelled' WHERE status = 'queued'`); // the other tests'
    const audited = await (await starts()).seo_crawl();
    await q(`UPDATE public.seo_crawls SET status = 'completed' WHERE id = $1`, [audited.id]);
    await q(`UPDATE public.background_jobs SET status = 'completed' WHERE id = $1`, [audited.job_id]);
    const all = await starts(audited.id);
    for (const [kind, table] of [
      ['seo_crawl', 'seo_crawls'], ['seo_backlink_scan', 'seo_backlink_scans'],
      ['seo_keyword_research', 'seo_keyword_research_runs'], ['seo_performance_audit', 'seo_performance_audits'],
      ['seo_explorer_backlink_scan', 'seo_explorer_backlink_scans'], ['seo_explorer_keyword_scan', 'seo_explorer_keyword_scans'],
      ['seo_explorer_competitor_scan', 'seo_explorer_competitor_scans'],
    ]) {
      const state = (id: string) => one(`SELECT status, error_category, error_message, finished_at IS NOT NULL AS ended FROM public.${table} WHERE id = $1`, [id]);
      const claim = (workerId: string) => queue.claimNextJob(config, { jobTypes: [kind], workerId, lockTtlSeconds: 120 });
      const lapse = (id: string) => q(`UPDATE public.background_jobs SET lock_expires_at = now() - interval '1 second' WHERE id = $1`, [id]);

      // The worker is stopped in both attempts and writes nothing.
      const left = await all[kind]();
      await q(`UPDATE public.${table} SET status = 'running' WHERE id = $1`, [left.id]);
      for (const worker of ['one', 'two']) {
        expect(await claim(worker), kind).toMatchObject({ id: left.job_id });
        await lapse(left.job_id);
        expect(await state(left.id), kind).toMatchObject({ status: 'running', ended: false });
      }
      expect(await claim('three'), kind).toBeNull();
      expect(await state(left.id), kind).toEqual({ status: 'failed', error_category: 'internal_error', error_message: 'max_attempts_exceeded', ended: true });

      // An attempt that is made again leaves the run open; a cancelled one ends as such.
      const next = await all[kind]();
      await claim('one');
      await queue.failJob(config, { jobId: next.job_id, workerId: 'one', errorMessage: 'timeout', errorCategory: 'timeout', retryable: true });
      expect(await state(next.id), kind).toMatchObject({ status: 'queued', ended: false });
      await queue.cancelQueuedJob(config, next.job_id);
      expect(await state(next.id), kind).toEqual({ status: 'cancelled', error_category: null, error_message: null, ended: true });

      // The last attempt's failure is the run's.
      const failed = await all[kind]();
      await claim('one');
      await queue.failJob(config, { jobId: failed.job_id, workerId: 'one', errorMessage: 'no such site', errorCategory: 'invalid_target' });
      expect(await state(failed.id), kind).toEqual({ status: 'failed', error_category: 'invalid_target', error_message: 'no such site', ended: true });

      // What the worker stored before it ended the job stays.
      const done = await all[kind]();
      await claim('one');
      await q(`UPDATE public.${table} SET status = 'completed', finished_at = now() WHERE id = $1`, [done.id]);
      await queue.completeJob(config, { jobId: done.job_id, workerId: 'one' });
      expect(await state(done.id), kind).toMatchObject({ status: 'completed', error_category: null });
    }
    await q(readFileSync(resolve(process.cwd(), 'database/migrations/416e_seo_run_ends_with_its_job.sql'), 'utf8'));
  }, 60_000);

  it('a domain looked up within the plan\'s interval waits, in every Site Explorer lookup', async () => {
    await limit('seo_explorer_workspace_concurrent_scans', 5);
    await limit('seo_explorer_scan_frequency_hours', 168);
    const all = await starts();
    for (const [kind, table] of [
      ['seo_explorer_backlink_scan', 'seo_explorer_backlink_scans'],
      ['seo_explorer_keyword_scan', 'seo_explorer_keyword_scans'],
      ['seo_explorer_competitor_scan', 'seo_explorer_competitor_scans'],
    ]) {
      const scan = await all[kind]();
      const close = (status: string, ago: string) => q(`UPDATE public.${table} SET status = $2, finished_at = now() - $3::interval WHERE id = $1`, [scan.id, status, ago]);
      await close('completed', '1 hour');
      const refusal = await all[kind]().catch((e: unknown) => e as { reason: string; retryAfterSeconds: number });
      expect(refusal, kind).toMatchObject({ reason: 'frequency_limit' });
      expect((refusal as { retryAfterSeconds: number }).retryAfterSeconds / 3600, kind).toBeCloseTo(167, 1);
      // A lookup that failed can be tried again, and so can one after the interval.
      await close('failed', '1 hour');
      const again = await all[kind]();
      await q(`UPDATE public.${table} SET status = 'completed', finished_at = now() - interval '169 hours' WHERE id = $1`, [again.id]);
      await expect(all[kind](), kind).resolves.toMatchObject({ target_domain: 'rival.test', status: 'queued' });
      await q(`UPDATE public.${table} SET status = 'failed' WHERE workspace_id = $1`, [ws]);
    }
  });

  it('a website removed and added again keeps the clock of its last run', async () => {
    await limit('seo_backlinks_scan_frequency_hours', 24);
    await limit('seo_backlinks_workspace_concurrent_scans', 5);
    const { seo_backlink_scan } = await starts();
    await seo_backlink_scan();
    await q(`DELETE FROM public.workspace_domains WHERE id = $1`, [site]);
    expect(await count(`public.seo_backlink_scans WHERE workspace_id = $1`, [ws])).toBe(0);
    site = await addSite();
    await expect(seo_backlink_scan()).rejects.toMatchObject({ reason: 'frequency_limit' });

    // Another website of the workspace has its own clock.
    host = `other-${host}`;
    site = await addSite();
    await expect(seo_backlink_scan()).resolves.toMatchObject({ website_id: site });
  });

  it('a run that failed on our side holds the next one back for an hour, any other for the plan\'s cooldown', async () => {
    for (const key of ['seo_crawl_frequency_hours', 'seo_backlinks_scan_frequency_hours', 'seo_keywords_lookup_frequency_hours', 'seo_performance_audit_frequency_hours']) await limit(key, 168);
    for (const key of ['seo_workspace_concurrent_jobs', 'seo_site_concurrent_jobs', 'seo_backlinks_workspace_concurrent_scans', 'seo_keywords_workspace_concurrent_runs']) await limit(key, -1);
    const audited = await (await starts()).seo_crawl();
    await q(`UPDATE public.seo_crawls SET status = 'completed', created_at = now() - interval '30 days' WHERE id = $1`, [audited.id]);
    await q(`UPDATE public.background_jobs SET status = 'completed', created_at = now() - interval '30 days' WHERE id = $1`, [audited.job_id]);
    const all = await starts(audited.id);
    const hoursLeft = async (kind: string): Promise<number> => {
      const refusal = await all[kind]().then(() => ({ retryAfterSeconds: 0 }), (e: unknown) => e as { retryAfterSeconds: number });
      return refusal.retryAfterSeconds / 3600;
    };
    for (const [kind, table, ours, theirs] of [
      ['seo_crawl', 'seo_crawls', 'internal_error', 'dns_failure'],
      ['seo_backlink_scan', 'seo_backlink_scans', 'backlinks_insufficient_credit', 'backlinks_invalid_target'],
      ['seo_keyword_research', 'seo_keyword_research_runs', 'keywords_provider_error', 'keywords_invalid_input'],
      ['seo_performance_audit', 'seo_performance_audits', 'performance_rate_limited', 'performance_invalid_target'],
    ]) {
      const run = await all[kind]();
      const ended = async (status: string, category: string | null, ago: string) => {
        await q(`UPDATE public.${table} SET status = $2, error_category = $3, created_at = now() - $4::interval WHERE id = $1`, [run.id, status, category, ago]);
        await q(`UPDATE public.background_jobs SET status = $2, error_category = $3, created_at = now() - $4::interval WHERE id = $1`, [run.job_id, status, category, ago]);
      };
      await ended('failed', ours, '10 minutes');
      expect(await hoursLeft(kind), kind).toBeCloseTo(50 / 60, 1);
      for (const [status, category] of [['failed', theirs], ['cancelled', null], ['completed', null], ['completed', ours]] as const) {
        await ended(status, category, '10 minutes');
        expect(await hoursLeft(kind), `${kind} ${status}`).toBeCloseTo(168 - 10 / 60, 1);
      }
      // A run made before the failed one keeps its own clock.
      await ended('failed', ours, '2 hours');
      const again = await all[kind]();
      await q(`UPDATE public.${table} SET status = 'completed', created_at = now() - interval '100 hours' WHERE id = $1`, [again.id]);
      await q(`UPDATE public.background_jobs SET status = 'completed', created_at = now() - interval '100 hours' WHERE id = $1`, [again.job_id]);
      expect(await hoursLeft(kind), kind).toBeCloseTo(68, 1);
    }
  });

  it('a cooldown shorter than an hour stays as it is after a failure on our side', async () => {
    const run = { workspace_id: ws, website_id: site, target_url: 'https://site.test', provider: 'dataforseo', max_backlinks: 10 };
    const start = async () => (await one(`SELECT public.seo_run_start('seo_backlink_scan', $1, 'site.test', NULL, NULL, 0.5) AS v`, [JSON.stringify(run)])).v as Row;
    await start();
    await q(`UPDATE public.seo_backlink_scans SET status = 'failed', error_category = 'internal_error' WHERE workspace_id = $1`, [ws]);
    expect(Number((await start()).retry_after_seconds)).toBeLessThanOrEqual(1800);
  });

  it('the job of a removed website is read by its own error', async () => {
    await limit('seo_backlinks_scan_frequency_hours', 168);
    await limit('seo_backlinks_workspace_concurrent_scans', 5);
    const { seo_backlink_scan } = await starts();
    const { job_id } = await seo_backlink_scan();
    await q(`DELETE FROM public.workspace_domains WHERE id = $1`, [site]);
    site = await addSite();
    for (const [category, message, hours] of [
      ['backlinks_timeout', 'timed out', 1],
      ['limit_exceeded', 'max_attempts_exceeded', 1],
      ['backlinks_invalid_target', 'no such site', 168],
    ] as const) {
      await q(`UPDATE public.background_jobs SET status = 'failed', error_category = $2, error_message = $3 WHERE id = $1`, [job_id, category, message]);
      const refusal = await seo_backlink_scan().catch((e: unknown) => e as { reason: string; retryAfterSeconds: number });
      expect(refusal, category).toMatchObject({ reason: 'frequency_limit' });
      expect((refusal as { retryAfterSeconds: number }).retryAfterSeconds / 3600, category).toBeCloseTo(hours, 1);
    }
  });

  it('a start that cannot be written leaves no job behind', async () => {
    const start = (run: Row, kind = 'seo_backlink_scan') => q(
      `SELECT public.seo_run_start($1, $2, 'site.test', NULL, NULL, 0)`, [kind, JSON.stringify(run)]);
    const run = { workspace_id: ws, website_id: site, target_url: 'https://site.test', provider: 'dataforseo', max_backlinks: 10 };
    await expect(start({ ...run, target_url: null })).rejects.toThrow(/null value/);
    await expect(start({ ...run, not_a_column: 1 })).rejects.toThrow(/not_a_column/);
    await expect(start({ ...run, job_id: randomUUID() })).rejects.toThrow(/job_id/);
    await expect(start({ ...run, website_id: null })).rejects.toThrow(/subject/);
    await expect(start(run, 'something_else')).rejects.toThrow(/known kind/);
    expect(await jobs('seo_backlink_scan')).toBe(0);
    await start(run);
    expect(await jobs('seo_backlink_scan')).toBe(1);
  });

  it('only the backend may call the functions and read the times, and the file may run twice', async () => {
    for (const file of ['390c_seo_runs_start_in_one_step.sql', '441_seo_failed_runs_wait_an_hour.sql']) {
      await q(readFileSync(resolve(process.cwd(), 'database/migrations', file), 'utf8'));
    }
    for (const signature of ['seo_run_start(text, jsonb, text, integer, integer, numeric)', 'seo_tracked_keyword_add(uuid, uuid, text, text, uuid, integer)']) {
      expect(await one(`SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS backend, has_function_privilege('authenticated', $1, 'EXECUTE') AS member,
                               has_function_privilege('anon', $1, 'EXECUTE') AS anyone`, [`public.${signature}`])).toEqual({ backend: true, member: false, anyone: false });
    }
    expect(await one(`SELECT has_table_privilege('service_role', 'public.seo_rank_check_times', 'SELECT') AS backend, has_table_privilege('authenticated', 'public.seo_rank_check_times', 'SELECT') AS member,
                             (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.seo_rank_check_times'::regclass) AS rls`)).toEqual({ backend: true, member: false, rls: true });
  });

  it('a purge of operational data takes the times too, beside the tables it already names', async () => {
    const sql = readFileSync(resolve(process.cwd(), 'database/migrations/390c_seo_runs_start_in_one_step.sql'), 'utf8');
    await q(`CREATE OR REPLACE FUNCTION public.admin_reset_operational_tables() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = public
             AS $$ SELECT array['seo_crawls','seo_rank_checks']::text[] $$`);
    await q(`REVOKE ALL ON FUNCTION public.admin_reset_operational_tables() FROM PUBLIC`);
    for (let run = 0; run < 2; run++) {
      await q(sql);
      expect((await one(`SELECT public.admin_reset_operational_tables() AS tables`)).tables).toEqual(['seo_crawls', 'seo_rank_checks', 'seo_rank_check_times']);
    }
    expect((await one(`SELECT has_function_privilege('anon', 'public.admin_reset_operational_tables()', 'EXECUTE') AS anyone`)).anyone).toBe(false);
  });

  // ─── Tracked keywords ──────────────────────────────────────────────────
  const ranks = () => import('../../../server/services/seo/rankTrackingService.js');
  const track = async (keyword: string): Promise<string> =>
    (await (await ranks()).addTrackedKeyword(config, { workspaceId: ws, siteId: site, userId: owner, keyword })).id;
  const tick = async () => {
    // Every tick is a new cycle (migration 192 keeps two of them 765 s apart).
    await q(`UPDATE public.observability_ticker_lease SET min_interval_seconds = 0 WHERE name = 'seo_rank_tracking'`);
    await (await import('../../../server/services/seo/rankTrackingTicker.js')).__runRankTrackingTickForTests(config);
  };
  const due = () => q(`UPDATE public.seo_tracked_keywords SET next_check_at = now() - interval '1 minute' WHERE workspace_id = $1`, [ws]);
  const hoursToNext = async (keyword: string): Promise<number> => Number((await one(
    `SELECT round(extract(epoch FROM next_check_at - now()) / 3600) AS h FROM public.seo_tracked_keywords WHERE workspace_id = $1 AND keyword = $2`, [ws, keyword])).h);

  it('keywords added together stay within the plan\'s number', async () => {
    await limit('seo_rank_tracking_max_keywords', 3);
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => track(`k${i}`)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect(await count(`public.seo_tracked_keywords WHERE website_id = $1`, [site])).toBe(3);
    await limit('seo_rank_tracking_max_keywords', 50);
    await track('one');
    await expect(track('one')).rejects.toMatchObject({ reason: 'duplicate_keyword' });
  });

  it('a keyword removed and added again keeps the clock of its last check', async () => {
    await limit('seo_rank_tracking_max_keywords', 5);
    await limit('seo_rank_tracking_check_frequency_hours', 24);
    const { checkTrackedKeywordNow, removeTrackedKeyword } = await ranks();
    const first = await track('red shoes');
    await expect(checkTrackedKeywordNow(config, ws, first)).resolves.toMatchObject({ last_checked_at: expect.anything() });
    expect(asked).toEqual(['red shoes']);

    await removeTrackedKeyword(config, ws, first);
    const again = await track('Red  Shoes');
    const refusal = await checkTrackedKeywordNow(config, ws, again).catch((e: unknown) => e as Row);
    expect(refusal).toMatchObject({ reason: 'frequency_limit' });
    expect(Number((refusal as Row).retryAfterSeconds)).toBeGreaterThan(3500);
    // The scheduled check waits for the rest of the plan's interval.
    await tick();
    expect(asked).toEqual(['red shoes']);
    expect(await hoursToNext('Red  Shoes')).toBe(24);

    // So does the same keyword after its website was removed and added again.
    await q(`DELETE FROM public.workspace_domains WHERE id = $1`, [site]);
    site = await addSite();
    await expect(checkTrackedKeywordNow(config, ws, await track('red shoes'))).rejects.toMatchObject({ reason: 'frequency_limit' });

    // An hour later a manual check is due again, a scheduled one is not.
    await q(`UPDATE public.seo_rank_check_times SET checked_at = now() - interval '61 minutes' WHERE workspace_id = $1`, [ws]);
    await tick();
    expect(asked).toHaveLength(1);
    const id = (await one(`SELECT id FROM public.seo_tracked_keywords WHERE workspace_id = $1`, [ws])).id as string;
    await checkTrackedKeywordNow(config, ws, id);
    expect(asked).toHaveLength(2);
  });

  it('within an hour a website asks for no more keywords by hand than the plan tracks', async () => {
    await limit('seo_rank_tracking_max_keywords', 2);
    const { checkTrackedKeywordNow, removeTrackedKeyword } = await ranks();
    for (const keyword of ['a', 'b', 'c']) {
      const id = await track(keyword);
      // Never asked for itself: it is the website's checks that are used.
      if (keyword === 'c') await expect(checkTrackedKeywordNow(config, ws, id)).rejects.toMatchObject({ reason: 'site_checks_used', retryAfterSeconds: expect.any(Number) });
      else await checkTrackedKeywordNow(config, ws, id);
      await removeTrackedKeyword(config, ws, id);
    }
    expect(asked).toEqual(['a', 'b']);
  });

  it('within the plan\'s interval a website asks for no more keywords on the schedule than the plan tracks', async () => {
    await limit('seo_rank_tracking_max_keywords', 2);
    await limit('seo_rank_tracking_check_frequency_hours', 24);
    const { checkTrackedKeywordNow, removeTrackedKeyword } = await ranks();
    const kept = await track('kept');
    const swapped = await track('swapped');
    await tick();
    expect(asked.splice(0).sort()).toEqual(['kept', 'swapped']);

    // Another keyword in the place of one: it waits for the turn that one had.
    await q(`UPDATE public.seo_rank_check_times SET checked_at = now() - interval '3 hours' WHERE workspace_id = $1 AND keyword = 'kept'`, [ws]);
    await removeTrackedKeyword(config, ws, swapped);
    const fresh = await track('fresh');
    await tick();
    expect(asked).toEqual([]);
    expect(await hoursToNext('fresh')).toBe(21);
    // By hand it may be asked for at once, and what stayed on the list keeps its day.
    await checkTrackedKeywordNow(config, ws, fresh);
    await q(`UPDATE public.seo_rank_check_times SET checked_at = now() - interval '25 hours' WHERE workspace_id = $1 AND keyword = 'kept'`, [ws]);
    await due();
    await tick();
    expect(asked).toEqual(['fresh', 'kept']);
    expect(await hoursToNext('fresh')).toBe(24);
    expect((await one(`SELECT id FROM public.seo_tracked_keywords WHERE keyword = 'kept' AND workspace_id = $1`, [ws])).id).toBe(kept);
  });

  it('a list that stays the same is checked whole at every interval, on desktop and mobile', async () => {
    await limit('seo_rank_tracking_max_keywords', 4);
    await limit('seo_rank_tracking_check_frequency_hours', 24);
    for (const keyword of ['a', 'b']) await track(keyword);
    await q(`INSERT INTO public.seo_tracked_keywords (workspace_id, website_id, keyword, device) SELECT workspace_id, website_id, keyword, 'mobile' FROM public.seo_tracked_keywords WHERE website_id = $1`, [site]);
    for (let day = 0; day < 3; day++) {
      await tick();
      expect(asked.splice(0).sort()).toEqual(['a', 'a', 'b', 'b']);
      await tick();
      expect(asked).toEqual([]);
      await q(`UPDATE public.seo_rank_check_times SET checked_at = checked_at - interval '24 hours' WHERE workspace_id = $1`, [ws]);
      await q(`UPDATE public.seo_tracked_keywords SET last_checked_at = last_checked_at - interval '24 hours', next_check_at = next_check_at - interval '24 hours' WHERE website_id = $1`, [site]);
    }
  });

  it('a workspace whose plan has no rank tracking is not checked, and is again once it has', async () => {
    await limit('seo_rank_tracking_max_keywords', 5);
    const { checkTrackedKeywordNow } = await ranks();
    const id = await track('a');
    await track('b');
    for (const off of ['seo_rank_tracking', 'seo']) {
      await module(off, false);
      await due();
      await tick();
      expect(asked, off).toEqual([]);
      // The whole list leaves the queue for a day.
      expect([await hoursToNext('a'), await hoursToNext('b')], off).toEqual([24, 24]);
      await expect(checkTrackedKeywordNow(config, ws, id)).rejects.toMatchObject({ reason: 'module_not_available' });
      await module(off, true);
    }
    await due();
    await tick();
    expect(asked.sort()).toEqual(['a', 'b']);
  });

  it('of a list longer than the plan\'s number the oldest keywords are checked', async () => {
    await limit('seo_rank_tracking_max_keywords', 5);
    const { checkTrackedKeywordNow } = await ranks();
    await track('oldest');
    await track('older');
    const newest = await track('newest');
    await limit('seo_rank_tracking_max_keywords', 2);
    await due();
    await tick();
    expect(asked.sort()).toEqual(['older', 'oldest']);
    expect(await hoursToNext('newest')).toBe(24);
    await expect(checkTrackedKeywordNow(config, ws, newest)).rejects.toMatchObject({ reason: 'max_keywords_reached' });
  });

  it('a check whose result cannot be stored is not paid for again at the next tick', async () => {
    await limit('seo_rank_tracking_max_keywords', 5);
    await track('a');
    await q(`ALTER TABLE public.seo_rank_checks RENAME COLUMN provider TO provider_away`);
    try {
      await tick();
      expect(asked).toEqual(['a']);
      expect(await hoursToNext('a')).toBe(1);
      await tick();
    } finally {
      await q(`ALTER TABLE public.seo_rank_checks RENAME COLUMN provider_away TO provider`);
    }
    expect(asked).toEqual(['a']);
  });
});
