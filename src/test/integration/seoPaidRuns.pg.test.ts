// @vitest-environment node
/**
 * The paid SEO lookups (Backlinks, Keyword Research, Site Explorer) from the
 * request to the stored result, on a real database built by the whole chain,
 * through the worker's own poll. Only the vendor's HTTP answers are made up:
 *
 *   · a fractional traffic estimate is stored, and the next lookup may start;
 *   · a link, keyword or domain the vendor names twice is stored once;
 *   · a row the database refuses is left out, and the rest of the answer is
 *     kept; an answer of which nothing can be stored ends the run as failed.
 *     Neither asks the vendor again;
 *   · a write that failed for a passing reason is made again, and the vendor
 *     is not;
 *   · a run that starts over replaces what its first try stored;
 *   · the vendor is asked about the domain, not about its home page;
 *   · a performance audit that starts over keeps its pages and counts them all;
 *   · cancelling closes a run whose job has already ended;
 *   · migration 390b closes the runs whose job ended without them.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

/** What the vendor answers per endpoint, and what it was asked. */
const vendor = {
  items: [] as unknown[],
  results: null as unknown[] | null,
  asked: [] as Array<{ url: string; body: Row }>,
};
const fakeVendor = async (url: unknown, init?: { body?: string }) => {
  vendor.asked.push({ url: String(url), body: (JSON.parse(init?.body || '[{}]') as Row[])[0] });
  const result = vendor.results ?? [{ total_count: vendor.items.length, items: vendor.items }];
  // One answer for both vendors: the paid one reads `tasks`, PageSpeed `lighthouseResult`.
  const lighthouseResult = { categories: { performance: { score: 0.9 } }, audits: {} };
  return new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result }], lighthouseResult }), { status: 200 });
};

const link = (from: string, to: string, anchor: string, extra: Row = {}): Row => ({
  url_from: from, url_to: to, domain_from: new URL(from).hostname, anchor, dofollow: true,
  rank: 12, domain_from_rank: 40, backlink_spam_score: 1,
  first_seen: '2026-01-05 10:00:00 +00:00', last_seen: '2026-06-05 10:00:00 +00:00', ...extra,
});
const ranked = (keyword: string, etv: number): Row => ({
  keyword_data: { keyword, keyword_info: { search_volume: 1000, cpc: 1.234, competition: 0.5 } },
  ranked_serp_element: { serp_item: { rank_absolute: 3, url: `https://rival.test/${keyword}`, etv } },
});

suite('paid SEO lookups, from the request to the stored result', () => {
  let chain: FullChainDatabase;
  let config: never;
  let tick: (config: never) => Promise<boolean>;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];
  const count = async (table: string, column: string, id: string): Promise<number> =>
    Number((await one(`SELECT count(*)::int AS n FROM public.${table} WHERE ${column} = $1`, [id])).n);

  const owner = randomUUID();
  let ws = '';
  let site = '';

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `seo_paid_runs_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `o-${owner.slice(0, 8)}@test.local`]);
    for (const table of ['platform_keywords_provider_config', 'platform_backlinks_provider_config']) {
      await q(`INSERT INTO public.${table} (singleton, provider_name, config, is_active) VALUES (true, 'dataforseo', $1, true)
               ON CONFLICT (singleton) DO UPDATE SET provider_name = EXCLUDED.provider_name, config = EXCLUDED.config, is_active = true`,
      [JSON.stringify({ login: 'login', password: 'password' })]);
    }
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
    tick = (await import('../../../worker/seo-crawler/index.js')).tick as never;
    vi.stubGlobal('fetch', fakeVendor);
  }, 600_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    vendor.items = [];
    vendor.results = null;
    vendor.asked = [];
    ws = randomUUID();
    site = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_domains (id, workspace_id, domain) VALUES ($1, $2, $3)`, [site, ws, `www.site-${ws.slice(0, 8)}.test`]);
    for (const key of [
      'seo_explorer_max_backlinks_per_scan', 'seo_explorer_max_keywords_per_scan',
      'seo_backlinks_max_per_scan', 'seo_keywords_max_per_lookup',
    ]) await q(`INSERT INTO public.workspace_limit_overrides (workspace_id, limit_key, limit_value) VALUES ($1, $2, 1000)`, [ws, key]);
  });

  const explorer = () => import('../../../server/services/seo/siteExplorerService.js');

  it("a keyword lookup stores the domain's own number of keywords beside the plan's part of them", async () => {
    const { createExplorerKeywordScan } = await explorer();
    vendor.results = [{ total_count: 65, items: [ranked('shoes', 10), ranked('boots', 5)] }];
    const scan = await createExplorerKeywordScan(config, { workspaceId: ws, domain: 'rival.test', userId: owner });
    await tick(config);
    expect(await count('seo_explorer_keywords', 'scan_id', scan.id)).toBe(2);
    expect(await one(`SELECT total_keywords, total_traffic_estimate FROM public.seo_explorer_keyword_scans WHERE id = $1`, [scan.id]))
      .toEqual({ total_keywords: 65, total_traffic_estimate: 15 });
  });

  it('a keyword lookup keeps a fractional traffic estimate, and the next lookup may start', async () => {
    const { createExplorerKeywordScan, createExplorerCompetitorScan } = await explorer();
    vendor.items = [ranked('shoes', 79.8), ranked('boots', 12.345), ranked('shoes', 79.8)];
    const scan = await createExplorerKeywordScan(config, { workspaceId: ws, domain: 'rival.test', userId: owner });
    await tick(config);

    const rows = await q(`SELECT keyword, traffic_estimate, position FROM public.seo_explorer_keywords WHERE scan_id = $1 ORDER BY keyword`, [scan.id]);
    expect(rows).toEqual([
      { keyword: 'boots', traffic_estimate: 12, position: 3 },
      { keyword: 'shoes', traffic_estimate: 80, position: 3 },
    ]);
    expect(await one(`SELECT status, progress, total_keywords, total_traffic_estimate FROM public.seo_explorer_keyword_scans WHERE id = $1`, [scan.id]))
      .toEqual({ status: 'completed', progress: 100, total_keywords: 2, total_traffic_estimate: 92 });

    vendor.items = [{ domain: 'other.test', avg_position: 7.456, intersections: 12, full_domain_metrics: { organic: { etv: 4321.7 } } }];
    const next = await createExplorerCompetitorScan(config, { workspaceId: ws, domain: 'rival.test', userId: owner });
    await tick(config);
    expect(await q(`SELECT domain, avg_position::text, intersections, traffic_estimate FROM public.seo_explorer_competitors WHERE scan_id = $1`, [next.id]))
      .toEqual([{ domain: 'other.test', avg_position: '7.46', intersections: 12, traffic_estimate: 4322 }]);
  });

  it('a page that links twice to one address is one stored backlink, and the rest are kept', async () => {
    const { createExplorerBacklinkScan } = await explorer();
    const { createBacklinkScan } = await import('../../../server/services/seo/backlinkService.js');
    vendor.items = [
      link('https://a.test/p', 'https://rival.test/', 'logo'),
      link('https://a.test/p', 'https://rival.test/', 'footer'),
      link('https://b.test/p', 'https://rival.test/x', 'x'),
    ];
    const scan = await createExplorerBacklinkScan(config, { workspaceId: ws, domain: 'rival.test', userId: owner });
    await tick(config);
    expect((await one(`SELECT status FROM public.seo_explorer_backlink_scans WHERE id = $1`, [scan.id])).status).toBe('completed');
    expect(await q(`SELECT source_url, anchor_text FROM public.seo_explorer_backlinks WHERE scan_id = $1 ORDER BY source_url`, [scan.id]))
      .toEqual([{ source_url: 'https://a.test/p', anchor_text: 'logo' }, { source_url: 'https://b.test/p', anchor_text: 'x' }]);

    const own = await createBacklinkScan(config, { workspaceId: ws, siteId: site, userId: owner });
    await tick(config);
    expect((await one(`SELECT status FROM public.seo_backlink_scans WHERE id = $1`, [own.id])).status).toBe('completed');
    expect(await count('seo_backlinks', 'scan_id', own.id)).toBe(2);
  });

  it('a keyword the vendor names twice is one stored result', async () => {
    const { createKeywordResearchRun } = await import('../../../server/services/seo/keywordResearchService.js');
    const kw = (keyword: string): Row => ({ keyword, search_volume: 10, cpc: 1, competition: 'LOW', competition_index: 10 });
    vendor.results = [kw('shoes'), kw('shoes'), kw('boots')];
    const run = await createKeywordResearchRun(config, { workspaceId: ws, siteId: site, userId: owner, seedKeywords: ['shoes', 'boots'] });
    await tick(config);
    expect(await one(`SELECT status, total_keywords FROM public.seo_keyword_research_runs WHERE id = $1`, [run.id]))
      .toEqual({ status: 'completed', total_keywords: 2 });
    expect(await count('seo_keyword_results', 'run_id', run.id)).toBe(2);
  });

  it('asks about the domain, not about its home page', async () => {
    const { createExplorerBacklinkScan } = await explorer();
    const { createBacklinkScan } = await import('../../../server/services/seo/backlinkService.js');
    await createExplorerBacklinkScan(config, { workspaceId: ws, domain: 'https://www.rival.test/page', userId: owner });
    await tick(config);
    await createBacklinkScan(config, { workspaceId: ws, siteId: site, userId: owner });
    await tick(config);
    expect(vendor.asked.map((c) => c.body.target)).toEqual(['rival.test', `site-${ws.slice(0, 8)}.test`]);
  });

  const closed = (scan: { id: string }) => one(
    `SELECT s.status, s.total_backlinks, j.status AS job FROM public.seo_explorer_backlink_scans s JOIN public.background_jobs j ON j.id = s.job_id WHERE s.id = $1`, [scan.id]);

  it('a row the database refuses costs that row, whatever refused it, and buys no second answer', async () => {
    const { createExplorerBacklinkScan, createExplorerKeywordScan } = await explorer();
    const endless = `https://long.test/?t=${randomBytes(2_000).toString('hex')}`;
    vendor.items = Array.from({ length: 503 }, (_, i) => link(`https://s${i}.test/p`, 'https://rival.test/', 'ok'));
    vendor.items[7] = link(endless, 'https://rival.test/', 'too long for the index');
    vendor.items[499] = link('https://date.test/p', 'https://rival.test/', 'no such day', { first_seen: '2026-02-31 10:00:00 +00:00' });
    vendor.items[502] = link('https://nul.test/p', 'https://rival.test/', 'a\u0000b\ud83d');
    const scan = await createExplorerBacklinkScan(config, { workspaceId: ws, domain: 'rival.test', userId: owner });
    await tick(config);
    expect(await closed(scan)).toEqual({ status: 'completed', total_backlinks: 503, job: 'completed' });
    expect(await count('seo_explorer_backlinks', 'scan_id', scan.id)).toBe(501);
    expect(await q(`SELECT anchor_text FROM public.seo_explorer_backlinks WHERE scan_id = $1 AND anchor_text <> 'ok'`, [scan.id])).toEqual([{ anchor_text: 'ab' }]);
    expect(vendor.asked).toHaveLength(1);

    // The totals are those of the rows stored.
    vendor.items = [ranked('shoes', 5), ranked('boots', 7)];
    (vendor.items[1] as { ranked_serp_element: { serp_item: Row } }).ranked_serp_element.serp_item.url = endless;
    const keywords = await createExplorerKeywordScan(config, { workspaceId: ws, domain: 'rival.test', userId: owner });
    await tick(config);
    expect(await one(`SELECT status, total_keywords, total_traffic_estimate FROM public.seo_explorer_keyword_scans WHERE id = $1`, [keywords.id]))
      .toEqual({ status: 'completed', total_keywords: 1, total_traffic_estimate: 5 });
  });

  it('an answer of which nothing can be stored fails the run, once, and buys no second one', async () => {
    const { createExplorerBacklinkScan, createExplorerKeywordScan } = await explorer();
    await q(`ALTER TABLE public.seo_explorer_backlinks ADD CONSTRAINT test_refused_row CHECK (anchor_text IS DISTINCT FROM 'refused')`);
    vendor.items = Array.from({ length: 3 }, (_, i) => link(`https://s${i}.test/p`, 'https://rival.test/', 'refused'));
    const scan = await createExplorerBacklinkScan(config, { workspaceId: ws, domain: 'rival.test', userId: owner });
    await tick(config);
    expect(await closed(scan)).toEqual({ status: 'failed', total_backlinks: null, job: 'failed' });
    expect(await count('seo_explorer_backlinks', 'scan_id', scan.id)).toBe(0);
    expect(await tick(config)).toBe(false);
    expect(vendor.asked).toHaveLength(1);
    await q(`ALTER TABLE public.seo_explorer_backlinks DROP CONSTRAINT test_refused_row`);

    // The workspace is free for its next lookup.
    vendor.items = [ranked('shoes', 1)];
    await expect(createExplorerKeywordScan(config, { workspaceId: ws, domain: 'rival.test', userId: owner })).resolves.toMatchObject({ status: 'queued' });
    await tick(config);
  });

  it('a write that failed for a passing reason is made again, not the paid request', async () => {
    const { createExplorerBacklinkScan } = await explorer();
    // The second chunk meets a full disk, once.
    await q(`CREATE SEQUENCE public.test_writes`);
    await q(`CREATE FUNCTION public.test_disk_full() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
             BEGIN IF nextval('public.test_writes') = 2 THEN RAISE EXCEPTION 'disk full' USING ERRCODE = '53100'; END IF; RETURN NULL; END $$`);
    await q(`CREATE TRIGGER test_disk_full AFTER INSERT ON public.seo_explorer_backlinks FOR EACH STATEMENT EXECUTE FUNCTION public.test_disk_full()`);
    vendor.items = Array.from({ length: 501 }, (_, i) => link(`https://s${i}.test/p`, 'https://rival.test/', 'ok'));
    const scan = await createExplorerBacklinkScan(config, { workspaceId: ws, domain: 'rival.test', userId: owner });
    await tick(config);
    await q(`DROP FUNCTION public.test_disk_full() CASCADE`);
    expect(await closed(scan)).toEqual({ status: 'completed', total_backlinks: 501, job: 'completed' });
    expect(await count('seo_explorer_backlinks', 'scan_id', scan.id)).toBe(501);
    expect(vendor.asked).toHaveLength(1);
  }, 30_000);

  it('a run that starts over replaces what its first try stored', async () => {
    const { createExplorerBacklinkScan } = await explorer();
    vendor.items = [link('https://a.test/p', 'https://rival.test/', 'new'), link('https://b.test/p', 'https://rival.test/', 'new')];
    const scan = await createExplorerBacklinkScan(config, { workspaceId: ws, domain: 'rival.test', userId: owner });
    // The first try stopped after storing rows, and its lease has lapsed.
    await q(`INSERT INTO public.seo_explorer_backlinks (scan_id, workspace_id, source_url, source_domain, target_url, anchor_text)
             VALUES ($1, $2, 'https://a.test/p', 'a.test', 'https://rival.test/', 'old'), ($1, $2, 'https://gone.test/p', 'gone.test', 'https://rival.test/', 'old')`, [scan.id, ws]);
    await q(`UPDATE public.background_jobs SET status = 'running', attempts = 1, locked_by = 'gone', lock_expires_at = now() - interval '1 minute' WHERE id = $1`, [scan.job_id]);
    await tick(config);
    expect((await one(`SELECT status FROM public.seo_explorer_backlink_scans WHERE id = $1`, [scan.id])).status).toBe('completed');
    expect(await q(`SELECT source_url, anchor_text FROM public.seo_explorer_backlinks WHERE scan_id = $1 ORDER BY source_url`, [scan.id]))
      .toEqual([{ source_url: 'https://a.test/p', anchor_text: 'new' }, { source_url: 'https://b.test/p', anchor_text: 'new' }]);
  });

  it('a performance audit that starts over still has its pages, and counts every one it audited', async () => {
    await q(`INSERT INTO public.platform_performance_provider_config (singleton, provider_name, config, is_active) VALUES (true, 'pagespeed', '{}', true)
             ON CONFLICT (singleton) DO UPDATE SET provider_name = 'pagespeed', is_active = true`);
    const jobOf = async (type: string, status: string): Promise<string> => (await one(
      `INSERT INTO public.background_jobs (workspace_id, job_type, subject_type, subject_id, status) VALUES ($1, $2, 'seo_crawl', $1, $3) RETURNING id`, [ws, type, status])).id as string;
    const crawl = (await one(`INSERT INTO public.seo_crawls (job_id, workspace_id, website_id, canonical_url, user_agent, status) VALUES ($1, $2, $3, 'https://site.test', 'test', 'completed') RETURNING id`,
      [await jobOf('seo_crawl', 'completed'), ws, site])).id;
    const jobId = await jobOf('seo_performance_audit', 'queued');
    const audit = (await one(`INSERT INTO public.seo_performance_audits (job_id, workspace_id, website_id, crawl_id, provider, max_pages) VALUES ($1, $2, $3, $4, 'pagespeed', 10) RETURNING id`, [jobId, ws, site, crawl])).id;
    for (const path of ['a', 'b', 'c']) {
      await q(`INSERT INTO public.seo_performance_results (crawl_id, workspace_id, audit_id, url, status) VALUES ($1, $2, $3, $4, $5)`, [crawl, ws, audit, `https://site.test/${path}`, path === 'a' ? 'completed' : 'pending']);
    }

    // The pages cannot be read: the audit is not closed as if it had none.
    await q(`ALTER TABLE public.seo_performance_results RENAME COLUMN url TO url_away`);
    await tick(config);
    await q(`ALTER TABLE public.seo_performance_results RENAME COLUMN url_away TO url`);
    expect((await one(`SELECT status FROM public.background_jobs WHERE id = $1`, [jobId])).status).toBe('queued');
    expect(Number((await one(`SELECT count(*)::int AS n FROM public.seo_performance_results WHERE audit_id = $1 AND status = 'pending'`, [audit])).n)).toBe(2);

    await tick(config);
    expect(await one(`SELECT status, pages_audited FROM public.seo_performance_audits WHERE id = $1`, [audit])).toEqual({ status: 'completed', pages_audited: 3 });
  });

  /** A run left open beside a job that has ended. */
  const leftOpen = async (scan: { id: string; job_id: string }, table: string, job = 'completed'): Promise<void> => {
    await q(`UPDATE public.background_jobs SET status = $2, finished_at = now() WHERE id = $1`, [scan.job_id, job]);
    await q(`UPDATE public.${table} SET status = 'running', started_at = now() WHERE id = $1`, [scan.id]);
  };

  it('cancelling closes a run whose job has already ended', async () => {
    const { createExplorerKeywordScan, requestExplorerKeywordScanCancel } = await explorer();
    const { createBacklinkScan, requestBacklinkScanCancel } = await import('../../../server/services/seo/backlinkService.js');
    const scan = await createExplorerKeywordScan(config, { workspaceId: ws, domain: 'rival.test', userId: owner });
    await leftOpen(scan, 'seo_explorer_keyword_scans');
    expect(await requestExplorerKeywordScanCancel(config, ws, scan.id)).toEqual({ ok: true });
    expect((await one(`SELECT status FROM public.seo_explorer_keyword_scans WHERE id = $1`, [scan.id])).status).toBe('cancelled');

    const own = await createBacklinkScan(config, { workspaceId: ws, siteId: site, userId: owner });
    await leftOpen(own, 'seo_backlink_scans', 'failed');
    expect(await requestBacklinkScanCancel(config, ws, own.id)).toEqual({ ok: true });
    expect((await one(`SELECT status FROM public.seo_backlink_scans WHERE id = $1`, [own.id])).status).toBe('cancelled');
  });

  it('migration 390b closes the runs whose job ended, and only those', async () => {
    const { createExplorerKeywordScan } = await explorer();
    const { createBacklinkScan } = await import('../../../server/services/seo/backlinkService.js');
    const stuck = await createExplorerKeywordScan(config, { workspaceId: ws, domain: 'rival.test', userId: owner });
    await leftOpen(stuck, 'seo_explorer_keyword_scans');
    const waiting = await createBacklinkScan(config, { workspaceId: ws, siteId: site, userId: owner });

    const sql = readFileSync(resolve(process.cwd(), 'database/migrations/390b_seo_open_runs_of_ended_jobs.sql'), 'utf8');
    await q(sql);
    const closed = await one(`SELECT status, error_category, error_message, finished_at FROM public.seo_explorer_keyword_scans WHERE id = $1`, [stuck.id]);
    expect(closed).toMatchObject({ status: 'failed', error_category: 'internal_error', error_message: null });
    expect(closed.finished_at).not.toBeNull();
    expect((await one(`SELECT status FROM public.seo_backlink_scans WHERE id = $1`, [waiting.id])).status).toBe('queued');

    await q(sql);
    expect(await one(`SELECT status, error_category, error_message, finished_at FROM public.seo_explorer_keyword_scans WHERE id = $1`, [stuck.id])).toEqual(closed);
    // The lookup that was still waiting runs as usual.
    await tick(config);
    expect((await one(`SELECT status FROM public.seo_backlink_scans WHERE id = $1`, [waiting.id])).status).toBe('completed');
  });
});
