// @vitest-environment node
/**
 * The SEO pages' figures past DATABASE_MAX_ROWS, on a real database built by
 * the whole chain, with DATABASE_MAX_ROWS at 6 so every read the data layer
 * would cut short shows with a handful of rows:
 *
 *   · the ranking trend covers every check up to today (migration 390);
 *   · the overview and the competitor list read every active keyword's own
 *     latest checks, however many the others have;
 *   · a domain's referring domains and top pages count every stored backlink;
 *   · the Super Admin's usage figures count every workspace and every run.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

suite('SEO figures past DATABASE_MAX_ROWS', () => {
  let chain: FullChainDatabase;
  let config: never;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];

  const owner = randomUUID();
  const workspaces = Array.from({ length: 7 }, () => randomUUID());
  const ws = workspaces[0];
  const site = randomUUID();
  const keywords = ['k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6'].map((keyword) => ({ id: randomUUID(), keyword }));
  const DAYS = 6;

  const job = async (workspace: string, type: string): Promise<string> =>
    (await one(`INSERT INTO public.background_jobs (workspace_id, job_type, subject_type, subject_id, status) VALUES ($1, $2, 'workspace', $1, 'completed') RETURNING id`, [workspace, type])).id as string;

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `seo_row_caps_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `o-${owner.slice(0, 8)}@test.local`]);
    for (const id of workspaces) await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_domains (id, workspace_id, domain) VALUES ($1, $2, 'shop.test')`, [site, ws]);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      DATABASE_MAX_ROWS: '6',
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    config = (await import('../../../server/config.js')).loadConfig() as never;

    // Seven keywords, checked once a day for six days: positions 20 to 26 on the
    // first day, one better each day, except k6, which the last day did not find.
    for (const [index, kw] of keywords.entries()) {
      const last = kw.keyword === 'k6' ? null : 20 + index - (DAYS - 1);
      await q(`INSERT INTO public.seo_tracked_keywords (id, workspace_id, website_id, keyword, is_active, last_position) VALUES ($1, $2, $3, $4, true, $5)`, [kw.id, ws, site, kw.keyword, last]);
      for (let day = 0; day < DAYS; day++) {
        const position = day === DAYS - 1 ? last : 20 + index - day;
        const check = await one(
          `INSERT INTO public.seo_rank_checks (tracked_keyword_id, workspace_id, website_id, position, provider, checked_at)
           VALUES ($1, $2, $3, $4, 'dataforseo', date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - make_interval(days => $5)) RETURNING id`,
          [kw.id, ws, site, position, DAYS - 1 - day],
        );
        await q(`INSERT INTO public.seo_rank_check_competitors (rank_check_id, tracked_keyword_id, workspace_id, website_id, domain, position)
                 VALUES ($1, $2, $3, $4, $5, $6)`, [check.id, kw.id, ws, site, day === DAYS - 1 ? 'rival.test' : 'former.test', index + 1]);
      }
    }
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    delete process.env.DATABASE_MAX_ROWS;
    await chain?.drop();
  });

  const ranks = () => import('../../../server/services/seo/rankTrackingService.js');
  const utcDay = (daysAgo: number): string => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);

  it('the ranking trend has every day of the window, today included', async () => {
    const { getRankTrackingLandscape } = await ranks();
    const { points } = await getRankTrackingLandscape(config, ws, site, { days: 90 });
    expect(points.map((p) => p.date)).toEqual(Array.from({ length: DAYS }, (_, day) => utcDay(DAYS - 1 - day)));
    expect(points.map((p) => p.keywordsChecked)).toEqual([7, 7, 7, 7, 7, 7]);
    // 20..26, then one better each day; on the last day six of them: 15..20.
    expect(points.map((p) => p.avgPosition)).toEqual([23, 22, 21, 20, 19, 17.5]);
    expect(points.map((p) => p.top10Count)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('a window leaves the older days out, and another site has no points', async () => {
    const { getRankTrackingLandscape } = await ranks();
    expect((await getRankTrackingLandscape(config, ws, site, { days: 3 })).points.map((p) => p.date)).toEqual([utcDay(1), utcDay(0)]);
    expect((await getRankTrackingLandscape(config, workspaces[1], site, { days: 90 })).points).toEqual([]);
  });

  it('the overview compares every active keyword with its own previous check', async () => {
    const { getRankTrackingOverview } = await ranks();
    const overview = await getRankTrackingOverview(config, ws, site);
    expect(overview).toMatchObject({ totalKeywords: 7, improved: 6, declined: 1, unchanged: 0 });
    expect(overview.topMovers.map((m) => m.delta)).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it('a keyword checked once is neither better nor worse, and one found again is better', async () => {
    const { getRankTrackingOverview } = await ranks();
    const other = (await one(`INSERT INTO public.workspace_domains (workspace_id, domain) VALUES ($1, 'new.test') RETURNING id`, [workspaces[1]])).id as string;
    const track = async (keyword: string, positions: Array<number | null>) => {
      const id = (await one(`INSERT INTO public.seo_tracked_keywords (workspace_id, website_id, keyword, last_position) VALUES ($1, $2, $3, $4) RETURNING id`,
        [workspaces[1], other, keyword, positions[0] ?? null])).id;
      for (const [days, position] of positions.entries()) {
        await q(`INSERT INTO public.seo_rank_checks (tracked_keyword_id, workspace_id, website_id, position, provider, checked_at) VALUES ($1, $2, $3, $4, 'dataforseo', now() - make_interval(days => $5))`,
          [id, workspaces[1], other, position, days]);
      }
    };
    await track('first check', [4]);
    await track('first check, not found', [null]);
    await track('not checked yet', []);
    await q(`UPDATE public.seo_tracked_keywords SET last_checked_at = now() WHERE website_id = $1 AND keyword LIKE 'first check%'`, [other]);
    expect(await getRankTrackingOverview(config, workspaces[1], other)).toMatchObject({ totalKeywords: 3, distribution: { top10: 1, notRanked: 1, notChecked: 1 }, improved: 0, declined: 0, unchanged: 0 });
    await track('found again', [9, null]);
    expect(await getRankTrackingOverview(config, workspaces[1], other)).toMatchObject({ totalKeywords: 4, improved: 1, declined: 0, unchanged: 0 });
    await q(`DELETE FROM public.workspace_domains WHERE id = $1`, [other]);
  });

  it('the competitors come from the latest check of every active keyword', async () => {
    const { getRankTrackingCompetitors } = await ranks();
    const { rows } = await getRankTrackingCompetitors(config, ws, site);
    expect(rows.map((r) => ({ domain: r.domain, keywords: r.sharedKeywordCount }))).toEqual([{ domain: 'rival.test', keywords: 7 }]);
  });

  it('referring domains and top pages count every stored backlink', async () => {
    const { listExplorerReferringDomains, listExplorerTopPages } = await import('../../../server/services/seo/siteExplorerService.js');
    const scan = await one(`INSERT INTO public.seo_explorer_backlink_scans (job_id, workspace_id, target_domain, target_url, provider, status, max_backlinks)
      VALUES ($1, $2, 'rival.test', 'https://rival.test', 'dataforseo', 'completed', 100) RETURNING id`, [await job(ws, 'seo_explorer_backlink_scan'), ws]);
    for (let i = 0; i < 9; i++) {
      await q(`INSERT INTO public.seo_explorer_backlinks (scan_id, workspace_id, source_url, source_domain, target_url, is_dofollow)
               VALUES ($1, $2, $3, $4, 'https://rival.test/', true)`, [scan.id, ws, `https://s${i}.test/p`, `s${i}.test`]);
    }
    const domains = await listExplorerReferringDomains(config, ws, scan.id as string, { limit: 50, offset: 0 });
    expect(domains.rows).toHaveLength(9);
    const pages = await listExplorerTopPages(config, ws, scan.id as string, { limit: 50, offset: 0 });
    expect(pages.rows).toMatchObject([{ backlinkCount: 9 }]);
  });

  it('the Super Admin figures count every workspace and every completed run', async () => {
    for (const id of workspaces) {
      const domain = (await one(`INSERT INTO public.workspace_domains (workspace_id, domain) VALUES ($1, $2) RETURNING id`, [id, `d-${id.slice(0, 8)}.test`])).id;
      const jobId = await job(id, 'seo_backlink_scan');
      await q(`INSERT INTO public.seo_backlink_scans (job_id, workspace_id, website_id, target_url, provider, status, max_backlinks, total_backlinks) VALUES ($1, $2, $3, 'https://d.test', 'dataforseo', 'completed', 10, 10)`, [jobId, id, domain]);
      await q(`INSERT INTO public.seo_keyword_research_runs (job_id, workspace_id, website_id, seed_keywords, provider, status, max_keywords, total_keywords) VALUES ($1, $2, $3, ARRAY['a'], 'dataforseo', 'completed', 10, 4)`, [jobId, id, domain]);
      await q(`INSERT INTO public.seo_explorer_keyword_scans (job_id, workspace_id, target_domain, provider, status, max_keywords) VALUES ($1, $2, 'rival.test', 'dataforseo', 'failed', 10)`, [jobId, id]);
    }
    const { getBacklinksPlatformStats } = await import('../../../server/services/seo/backlinkAdminStats.js');
    const { getKeywordsPlatformStats } = await import('../../../server/services/seo/keywordAdminStats.js');
    const { getPerformancePlatformStats } = await import('../../../server/services/seo/performanceAdminStats.js');
    const { getRankTrackingPlatformStats } = await import('../../../server/services/seo/rankTrackingAdminStats.js');
    const { getExplorerPlatformStats } = await import('../../../server/services/seo/explorerAdminStats.js');
    expect(await getBacklinksPlatformStats(config)).toMatchObject({ completedScans: 7, workspacesUsed: 7, totalBacklinksFetched: 70 });
    expect(await getKeywordsPlatformStats(config)).toMatchObject({ completedRuns: 7, workspacesUsed: 7, totalKeywordsLookedUp: 28 });
    expect(await getPerformancePlatformStats(config)).toMatchObject({ totalAudits: 0, workspacesUsed: 0, totalPagesAudited: 0 });
    expect(await getRankTrackingPlatformStats(config)).toMatchObject({ totalTrackedKeywords: 7, workspacesUsed: 1 });
    expect(await getExplorerPlatformStats(config)).toMatchObject({ keywordLookups: 7, backlinkLookups: 1, workspacesUsed: 7 });
  });

  it('a Search Console connection lists every property it linked', async () => {
    const connection = await one(`INSERT INTO public.seo_gsc_connections (workspace_id, refresh_token_envelope, connected_by) VALUES ($1, '{}', $2) RETURNING id`, [ws, owner]);
    for (let i = 0; i < 8; i++) {
      await q(`INSERT INTO public.seo_gsc_properties (workspace_id, connection_id, site_url, permission_level) VALUES ($1, $2, $3, 'siteOwner')`, [ws, connection.id, `https://p${i}.test/`]);
    }
    const { listRecentGscConnectionsAcrossWorkspaces } = await import('../../../server/services/seo/gscAdminStats.js');
    expect(await listRecentGscConnectionsAcrossWorkspaces(config)).toMatchObject([{ workspace_id: ws, properties_linked: 8 }]);
  });

  it('migration 390 may run twice, and only the backend may call its functions', async () => {
    await q(readFileSync(resolve(process.cwd(), 'database/migrations/390_seo_rank_days_and_platform_usage.sql'), 'utf8'));
    for (const fn of ['public.seo_rank_days(uuid, uuid, timestamptz)', 'public.seo_platform_usage()']) {
      for (const [role, allowed] of [['service_role', true], ['authenticated', false], ['anon', false]] as const) {
        expect((await one(`SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [role, fn])).ok, `${role} ${fn}`).toBe(allowed);
      }
    }
  });
});
