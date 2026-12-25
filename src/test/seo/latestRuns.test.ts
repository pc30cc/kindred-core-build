/**
 * The newest run of a site is given with the newest one that completed, within
 * the workspace (a crawl never measured gets its site's last speed audit); and each reason a worker gives for a failed run is known to
 * the wait after it (migration 441): ours or the vendor's holds the next one
 * back for an hour, the customer's for the plan's cooldown.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase, type FakeTables } from './testUtils/fakeSupabase.js';
import { BACKLINKS_ERROR_CODES } from '../../../server/services/seo/backlinks/types.js';
import { KEYWORDS_ERROR_CODES } from '../../../server/services/seo/keywords/types.js';
import { PERFORMANCE_ERROR_CODES } from '../../../server/services/seo/performance/types.js';

let sb: ReturnType<typeof makeFakeSupabase>;
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => sb }));
const { getLatestBacklinkScanForSite } = await import('../../../server/services/seo/backlinkService.js');
const { getSitePerformanceAudit } = await import('../../../server/services/seo/performanceAuditService.js');
const explorer = await import('../../../server/services/seo/siteExplorerService.js');

const row = (id: string, status: string, day: number, workspace_id = 'ws') =>
  ({ id, status, workspace_id, website_id: 'site', created_at: `2026-12-${String(day).padStart(2, '0')}T00:00:00Z` });
const read = async () => {
  const { latest, completed } = await getLatestBacklinkScanForSite({} as never, 'ws', 'site');
  return [latest?.id, completed?.id];
};

describe('the newest run and the newest completed one', () => {
  let tables: FakeTables;
  beforeEach(() => {
    tables = { seo_backlink_scans: [] };
    sb = makeFakeSupabase(tables);
  });

  it('are both given after a failure, and the same one after a success', async () => {
    expect(await read()).toEqual([undefined, undefined]);
    tables.seo_backlink_scans.push(row('failed', 'failed', 3));
    expect(await read()).toEqual(['failed', undefined]);
    tables.seo_backlink_scans.push(row('older', 'completed', 1), row('good', 'completed', 2), row('elsewhere', 'completed', 9, 'other'));
    expect(await read()).toEqual(['failed', 'good']);
    tables.seo_backlink_scans.push(row('new', 'completed', 4));
    expect(await read()).toEqual(['new', 'new']);
  });
});

it("a crawl that was not measured is given its own website's last completed audit, with the date of its crawl", async () => {
  const audit = (id: string, status: string, day: number, more: Record<string, unknown> = {}) => ({ ...row(id, status, day), crawl_id: 'old-crawl', ...more });
  sb = makeFakeSupabase({
    seo_performance_audits: [
      audit('measured', 'completed', 2), audit('failed', 'failed', 3),
      audit('other site', 'completed', 4, { website_id: 'other' }), audit('other workspace', 'completed', 5, { workspace_id: 'other' }),
    ],
    seo_crawls: [{ id: 'old-crawl', workspace_id: 'ws', created_at: '2026-12-01T08:00:00Z' }],
  });
  expect(await getSitePerformanceAudit({} as never, 'ws', 'site')).toMatchObject({ id: 'measured', crawl_created_at: '2026-12-01T08:00:00Z' });
  expect(await getSitePerformanceAudit({} as never, 'ws', 'never measured')).toBeNull();
});

describe("a domain's lookups in Site Explorer", () => {
  it.each([
    ['seo_explorer_backlink_scans', explorer.getLatestExplorerBacklinkScanForDomain],
    ['seo_explorer_keyword_scans', explorer.getLatestExplorerKeywordScanForDomain],
    ['seo_explorer_competitor_scans', explorer.getLatestExplorerCompetitorScanForDomain],
  ] as const)('%s: the newest is given with the last completed one of that domain and workspace', async (table, latestOf) => {
    const lookup = (id: string, status: string, day: number, more: Record<string, unknown> = {}) => ({ ...row(id, status, day), target_domain: 'shop.example', ...more });
    sb = makeFakeSupabase({ [table]: [
      lookup('good', 'completed', 1), lookup('new', 'failed', 3),
      lookup('other domain', 'completed', 2, { target_domain: 'other.example' }), lookup('other workspace', 'completed', 2, { workspace_id: 'other' }),
    ] });
    const { latest, completed } = await latestOf({} as never, 'ws', 'https://www.shop.example/page');
    expect([latest?.id, completed?.id]).toEqual(['new', 'good']);
    expect(await latestOf({} as never, 'ws', 'not a domain')).toEqual({ latest: null, completed: null });
  });
});

describe('the wait after a failed run', () => {
  it('knows every reason a worker gives', () => {
    const folder = resolve(process.cwd(), 'database/migrations');
    const file = readdirSync(folder).sort().reverse().map((name) => readFileSync(resolve(folder, name), 'utf8'))
      .find((sql) => sql.includes('FUNCTION public.seo_run_start('))!;
    const list = /v_not_theirs constant text\[\] := ARRAY\[([^\]]*)\]/.exec(file)![1].match(/'(\w+)'/g)!.map((word) => word.slice(1, -1));
    const theirs = ['backlinks_invalid_target', 'keywords_invalid_input', 'performance_invalid_target'];
    expect([...list, ...theirs].sort()).toEqual(['internal_error', ...BACKLINKS_ERROR_CODES, ...KEYWORDS_ERROR_CODES, ...PERFORMANCE_ERROR_CODES].sort());
  });
});
