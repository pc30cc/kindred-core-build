/**
 * The backfill of the canonical SEO tables converts what the older tables
 * hold, and only that: a crawl that stored itself in the canonical tables
 * keeps its own figures, and one that still runs is not touched. A crawl
 * counts as converted once all of it was read and stored.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase, type FakeTables } from './testUtils/fakeSupabase.js';

let tables: FakeTables;
let fakeSb: ReturnType<typeof makeFakeSupabase>;
/** The database calls that fail. */
let refuse: (call: string) => boolean;
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));
const recordObservation = vi.fn(async (args: { crawlId: string; normalizedUrl: string }) => {
  tables.seo_crawl_url_membership.push({ crawl_id: args.crawlId, url_id: `url-${args.normalizedUrl}`, state: 'new' });
  return { urlId: `url-${args.normalizedUrl}`, observationWritten: true };
});
vi.mock('../../../server/services/seo/urlRepository.js', async (orig) => ({ ...(await orig<object>()), recordObservation }));

const { runCanonicalBackfill } = await import('../../../server/services/seo/backfillService.js');
const config = {} as Parameters<typeof runCanonicalBackfill>[0];

const crawl = (id: string, day: number, status = 'completed') => ({
  id, workspace_id: 'ws', website_id: 'site', status, created_at: `2026-01-0${day}T00:00:00.000Z`,
  pages_discovered: 5, pages_crawled: 4, pages_failed: 1,
});
const legacyPage = (crawlId: string) => ({ id: `page-${crawlId}`, crawl_id: crawlId, url: 'https://example.com/', normalized_url: 'https://example.com/', http_status: 200 });
const ownSummary = (crawlId: string) => ({ crawl_id: crawlId, internal_links: 40, external_links: 7, issue_counts: { total: 9 }, duration_ms: 61_000 });

beforeEach(() => {
  recordObservation.mockClear();
  tables = {
    seo_crawls: [], seo_pages: [], seo_links: [], seo_urls: [], seo_crawl_url_membership: [], seo_crawl_observations: [],
    seo_crawl_summaries: [], seo_backfill_state: [], seo_issue_pages: [], seo_performance_results: [],
  };
  refuse = () => false;
  fakeSb = makeFakeSupabase(tables, (table, call) => refuse(`${call} ${table}`));
  const from = fakeSb.from;
  fakeSb.from = ((name: string) => {
    const query = from(name);
    query.is = (column: string, value: unknown) => query.eq(column, value);
    return query;
  }) as typeof from;
});

describe('the canonical backfill', () => {
  it('leaves a crawl that stored itself alone', async () => {
    tables.seo_crawls.push(crawl('own', 1), crawl('own-both', 2), crawl('own-failed', 3, 'failed'), crawl('running', 4, 'running'), crawl('nothing', 5, 'cancelled'));
    tables.seo_crawl_summaries.push(ownSummary('own'), ownSummary('own-both'));
    // Written to both sets of tables (SEO_LEGACY_WRITES), or still being written.
    tables.seo_pages.push(legacyPage('own-both'), legacyPage('own-failed'), legacyPage('running'));
    tables.seo_crawl_url_membership.push(...['own', 'own-both', 'own-failed', 'running'].map((id) => ({ crawl_id: id, url_id: 'u', state: 'new' })));
    const before = structuredClone(tables.seo_crawl_summaries);

    expect(await runCanonicalBackfill(config, 25)).toEqual({ crawlsProcessed: 0, crawlsRemaining: 0, observationsCreated: 0, results: [] });
    expect(tables.seo_crawl_summaries).toEqual(before);
    expect(tables.seo_backfill_state).toEqual([]);
  });

  it('converts the crawls of the older tables, oldest first, each once', async () => {
    tables.seo_crawls.push(crawl('z-old', 1), crawl('a-newer', 2), crawl('newest', 3, 'failed'), crawl('own', 4));
    tables.seo_pages.push(legacyPage('z-old'), legacyPage('a-newer'), legacyPage('newest'));
    tables.seo_crawl_summaries.push(ownSummary('own'));

    const first = await runCanonicalBackfill(config, 2);
    expect(first.results.map((r) => [r.crawlId, r.status, r.pagesProcessed])).toEqual([['z-old', 'completed', 1], ['a-newer', 'completed', 1]]);
    expect(first.crawlsRemaining).toBe(1);
    expect(first.observationsCreated).toBe(first.results.reduce((sum, r) => sum + r.observationsCreated, 0));
    expect(first.observationsCreated).toBe(2);
    expect(tables.seo_crawl_summaries.find((s) => s.crawl_id === 'z-old')).toMatchObject({ urls_discovered: 5, urls_crawled: 4, urls_failed: 1 });
    expect(await runCanonicalBackfill(config, 2)).toMatchObject({ crawlsProcessed: 1, crawlsRemaining: 0 });
    expect(await runCanonicalBackfill(config, 2)).toMatchObject({ crawlsProcessed: 0, crawlsRemaining: 0 });
    expect(recordObservation).toHaveBeenCalledTimes(3);
  });

  it('takes an interrupted crawl up again, and keeps a summary it already has', async () => {
    tables.seo_crawls.push(crawl('half', 1));
    tables.seo_pages.push(legacyPage('half'));
    tables.seo_crawl_url_membership.push({ crawl_id: 'half', url_id: 'u', state: 'new' });
    tables.seo_backfill_state.push({ crawl_id: 'half', status: 'failed', cursor_offset: 0 });
    tables.seo_crawl_summaries.push(ownSummary('half'));
    expect(await runCanonicalBackfill(config)).toMatchObject({ crawlsProcessed: 1, crawlsRemaining: 0 });
    expect(tables.seo_crawl_summaries).toEqual([ownSummary('half')]);
  });

  it('is not done with a crawl of which a part could not be read or stored', async () => {
    tables.seo_crawls.push(crawl('old', 1));
    tables.seo_pages.push(legacyPage('old'));
    tables.seo_links.push(...Array.from({ length: 1_200 }, (_, n) => ({
      id: `link-${String(n).padStart(4, '0')}`, source_page_id: 'page-old', target_url: `https://example.com/${n}`, target_normalized_url: `https://example.com/${n}`,
    })));
    const edges = () => new Set((tables.seo_link_edges ?? []).map((e) => e.target_url)).size;
    for (const [failing, nth] of [['read seo_pages', 2], ['read seo_links', 1], ['read seo_links', 2], ['update seo_issue_pages', 1], ['upsert seo_crawl_summaries', 1]] as const) {
      let seen = 0;
      refuse = (call) => call === failing && ++seen === nth;
      expect([failing, (await runCanonicalBackfill(config)).results.map((r) => [r.status, r.error])])
        .toEqual([failing, [['failed', expect.stringContaining('terminating connection')]]]);
      expect(tables.seo_backfill_state).toMatchObject([{ crawl_id: 'old', status: 'failed' }]);
    }
    refuse = () => false;
    expect(await runCanonicalBackfill(config)).toMatchObject({ crawlsProcessed: 1, crawlsRemaining: 0, results: [{ status: 'completed' }] });
    // More links than one read returns.
    expect(edges()).toBe(1_200);
  });
});
