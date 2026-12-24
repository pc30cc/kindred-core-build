/**
 * An issue's addresses and the watchlist come in one order, so their pages neither repeat nor
 * skip a row; and a removal the database refused is an error, not an answer
 * that reads as removed.
 */
import { describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase, type FakeTables } from './testUtils/fakeSupabase.js';

let fakeSb: ReturnType<typeof makeFakeSupabase>;
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));
const { getIssueAffectedUrls } = await import('../../../server/services/seo/crawlService.js');
const { listTrackedKeywordsForSite, removeTrackedKeyword } = await import('../../../server/services/seo/rankTrackingService.js');
const { deleteImport } = await import('../../../server/services/botAnalytics/importService.js');
const { deleteFunnel } = await import('../../../server/services/webAnalytics/eventsService.js');
const { deleteTopic } = await import('../../../server/services/brandRadar/settingsService.js');
const config = {} as never;

it('the pages of an issue\'s addresses follow one order', async () => {
  const tables: FakeTables = {
    seo_issues: [{ id: 'issue', crawl_id: 'crawl', workspace_id: 'ws' }],
    seo_issue_pages: ['/c', '/a', '/d', '/b'].map((url, n) => ({ id: `row-${n}`, issue_id: 'issue', url, page_id: null })),
  };
  fakeSb = makeFakeSupabase(tables);
  const read = async (offset: number) => (await getIssueAffectedUrls(config, 'ws', 'crawl', 'issue', { limit: 2, offset })).urls.map((u) => u.url);
  const first = await read(0);
  // The same rows, as the database may keep them after a write in between.
  tables.seo_issue_pages.reverse();
  expect([...first, ...await read(2)]).toEqual(['/a', '/b', '/c', '/d']);
});

it('keywords added at the same moment keep one order across the pages of the watchlist', async () => {
  const tables: FakeTables = {
    seo_tracked_keywords: ['c', 'a', 'd', 'b'].map((id) => ({ id, workspace_id: 'ws', website_id: 'site', created_at: '2026-01-01T00:00:00Z' })),
  };
  fakeSb = makeFakeSupabase(tables);
  const read = async (offset: number) => (await listTrackedKeywordsForSite(config, 'ws', 'site', { limit: 2, offset })).keywords.map((k) => k.id);
  const first = await read(0);
  tables.seo_tracked_keywords.reverse();
  expect([...first, ...await read(2)]).toEqual(['a', 'b', 'c', 'd']);
});

describe('a removal the database refused is an error', () => {
  it.each([
    ['tracked keyword', removeTrackedKeyword], ['log import', deleteImport], ['funnel', deleteFunnel], ['topic', deleteTopic],
  ])('%s', async (_what, remove) => {
    fakeSb = makeFakeSupabase({}, (_table, call) => call === 'delete');
    await expect(remove(config, 'ws', 'id')).rejects.toThrow('terminating connection');
    fakeSb = makeFakeSupabase({});
    await expect(remove(config, 'ws', 'id')).resolves.not.toThrow();
  });
});
