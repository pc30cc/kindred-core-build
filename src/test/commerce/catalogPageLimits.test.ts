/**
 * A page of the catalogue export, however heavy the shop's products are
 * (server/services/commerce/sync.ts over the real httpClient.ts):
 *
 *   - fifty products with their variants, in a script WordPress writes six
 *     bytes a letter, are more than a visitor's question may ever bring: the
 *     export has ceilings of its own, and every other call keeps the small ones;
 *   - a page a store still cannot deliver in one answer (too big, too slow, a
 *     server error half way) is read in five smaller ones. The cursor keeps
 *     counting pages of fifty, so nothing is skipped or read twice;
 *   - a run stops for the next shop once its time is used, however few pages
 *     that was;
 *   - a walk ends: at an empty page that promises more, at 200,000 products
 *     read, and at 200,000 products kept;
 *   - one product the index refuses does not hold up the others; an index that
 *     cannot be reached does.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

type Row = Record<string, unknown>;

let cursorWrites: Row[] = [];
let jobUpdates: Row[] = [];
let indexed: string[] = [];
let cursorRow: Row | null = null;
/** Products of the shop already in the index. */
let kept = 0;
/** What the index answers for a product, when not yes. */
let refusal: (externalId: string) => (Error & { code?: string }) | null = () => null;
/** The ids stamped as met by a full walk. */
let stamped: string[] = [];

function fakeClient() {
  const make = (table: string) => {
    let patch: Row | null = null;
    const b: Record<string, unknown> = {};
    Object.assign(b, {
      select: () => b, eq: () => b, lt: () => b, or: () => b, limit: () => b,
      in: (_col: string, vals: string[]) => { if (table === 'commerce_products' && patch) stamped.push(...vals); return b; },
      update: (p: Row) => { patch = p; return b; },
      upsert: async (row: Row) => { if (table === 'commerce_sync_cursors') cursorWrites.push(row); return { data: null, error: null }; },
      maybeSingle: async () => ({
        data: table === 'commerce_connections'
          ? { id: 'conn-1', workspace_id: 'ws-1', installation_id: 'inst-1', approved_origin: 'https://93.184.216.34', revoked_at: null }
          : table === 'commerce_sync_cursors' ? cursorRow : null,
        error: null,
      }),
      then: (resolve: (r: Row) => unknown) => {
        if (table === 'commerce_sync_jobs' && patch) jobUpdates.push(patch);
        return resolve({ data: null, error: null, count: table === 'commerce_products' ? kept : null });
      },
    });
    return b;
  };
  return { from: make, rpc: async () => ({ data: 0, error: null }) };
}

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient() }));
vi.mock('../../../server/services/commerce/credentials.js', () => ({ readInstallationSecret: async () => 'secret' }));
vi.mock('../../../server/services/commerce/productIndex.js', () => ({
  upsertProductInIndex: async (_c: unknown, _w: string, _conn: string, p: { externalId: string }) => {
    const error = refusal(p.externalId);
    if (error) throw error;
    indexed.push(p.externalId);
    return p.externalId;
  },
  takeBackDeletedProducts: async () => {},
}));

const { runSyncJobOnce } = await import('../../../server/services/commerce/sync.js');
const { commerceHttpRequest } = await import('../../../server/services/commerce/httpClient.js');

const CONFIG = {} as Parameters<typeof runSyncJobOnce>[0];
type SyncJob = Parameters<typeof runSyncJobOnce>[1];
const job = (over: Partial<SyncJob> = {}): SyncJob => ({
  id: 'job-1', workspace_id: 'ws-1', connection_id: 'conn-1', job_type: 'manual_resync', status: 'running', attempts: 1, max_attempts: 5, ...over,
});

/** The shop: `count` products, each `weight` bytes of the export. */
let shop = { count: 0, weight: 0 };
let asked: Array<{ page: number; perPage: number }> = [];
/** What the store does with a page of this size; null is the page itself. */
let trouble: (perPage: number) => Response | Error | null = () => null;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=UTF-8' } });
const timedOut = () => Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
const ids = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => String(from + i));

const realFetch = globalThis.fetch;
beforeEach(() => {
  cursorWrites = []; jobUpdates = []; indexed = []; cursorRow = null; kept = 0; asked = [];
  refusal = () => null; stamped = [];
  shop = { count: 60, weight: 0 };
  trouble = () => null;
  globalThis.fetch = vi.fn(async (url: string) => {
    const q = new URL(url).searchParams;
    const page = Number(q.get('page'));
    const perPage = Number(q.get('per_page'));
    asked.push({ page, perPage });
    const answer = trouble(perPage);
    if (answer instanceof Error) throw answer;
    if (answer) return answer;
    const pageIds = ids((page - 1) * perPage + 1, Math.min(page * perPage, shop.count));
    return json({
      products: pageIds.map((id) => ({ externalId: id, title: `P${id}`, currency: 'IRT', shortDescription: 'x'.repeat(shop.weight) })),
      has_more: page * perPage < shop.count,
    });
  }) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; vi.restoreAllMocks(); });

describe('a heavy catalogue page', () => {
  it('of more than a megabyte is read', async () => {
    shop = { count: 60, weight: 27_000 }; // 1.3 MB for fifty: 50 variants each, in Persian
    await runSyncJobOnce(CONFIG, job());
    expect(jobUpdates).toEqual([{ status: 'succeeded' }]);
    expect(indexed).toEqual(ids(1, 60));
    expect(asked).toEqual([{ page: 1, perPage: 50 }, { page: 2, perPage: 50 }]);
  });

  it('gets the time a slow shop needs to build it', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await runSyncJobOnce(CONFIG, job());
    expect(timers.mock.calls.map(([, ms]) => ms)).toContain(30_000);
  });

  it('is an exception: any other call keeps the small ceilings, whatever it asks for', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    trouble = () => json({ filler: 'x'.repeat(600 * 1024) });
    await expect(commerceHttpRequest({ url: 'https://93.184.216.34/x', method: 'POST', headers: {}, timeoutMs: 60_000, maxResponseBytes: 9_000_000 }))
      .rejects.toMatchObject({ code: 'commerce_invalid_response' });
    expect(timers.mock.calls.map(([, ms]) => ms)).toContain(8_000);
  });
});

describe('a page the store cannot deliver in one answer', () => {
  const troubles: Array<[string, () => Response | Error]> = [
    ['too big even for the export', () => json({ filler: 'x'.repeat(5 * 1024 * 1024) })],
    ['too slow', timedOut],
    ['ending in a server error', () => json({ code: 'internal_server_error' }, 500)],
    ['ending in a proxy’s own page', () => new Response('<html>504</html>', { status: 504, headers: { 'content-type': 'text/html' } })],
  ];
  it.each(troubles)('(%s) is read in five smaller ones, and so are the pages after it', async (_what, answer) => {
    shop = { count: 130, weight: 0 };
    trouble = (perPage) => (perPage === 50 ? answer() : null);
    await runSyncJobOnce(CONFIG, job());

    expect(jobUpdates).toEqual([{ status: 'succeeded' }]);
    expect(indexed).toEqual(ids(1, 130)); // each product once, none skipped
    expect(asked.filter((a) => a.perPage === 50)).toEqual([{ page: 1, perPage: 50 }]);
    expect(asked.filter((a) => a.perPage === 10).map((a) => a.page)).toEqual(Array.from({ length: 13 }, (_, i) => i + 1));
    // The cursor counts pages of fifty throughout.
    expect(cursorWrites.map((w) => w.page)).toEqual([2, 3, 1]);
  });

  it('starts at the right product when the walk resumes on it', async () => {
    shop = { count: 130, weight: 0 };
    cursorRow = { page: 3, modified_after: null, sweep_epoch: '2026-09-20T20:00:00.000Z', after_cursor: '2026-09-20T20:00:00.000Z' };
    trouble = (perPage) => (perPage === 50 ? timedOut() : null);
    await runSyncJobOnce(CONFIG, job());
    expect(indexed).toEqual(ids(101, 130));
  });

  it('is retried later when the smaller ones fail too', async () => {
    trouble = timedOut;
    await runSyncJobOnce(CONFIG, job());
    expect(asked).toEqual([{ page: 1, perPage: 50 }, { page: 1, perPage: 10 }]);
    expect(jobUpdates).toHaveLength(1);
    expect(jobUpdates[0]).toMatchObject({ status: 'running', leased_by: null, last_error_code: 'commerce_timeout' });
  });

  it('a store that is away is not asked again in small pieces', async () => {
    trouble = () => json({ code: 'maintenance' }, 503);
    await runSyncJobOnce(CONFIG, job());
    expect(asked).toEqual([{ page: 1, perPage: 50 }]);
    expect(jobUpdates[0]).toMatchObject({ last_error_code: 'commerce_live_unavailable' });
  });
});

describe('a run’s time', () => {
  it('ends it between two pages, with the walk where it stopped', async () => {
    shop = { count: 500, weight: 0 };
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    trouble = () => { clock += 50_000; return null; };
    await runSyncJobOnce(CONFIG, job());
    expect(asked.map((a) => a.page)).toEqual([1, 2, 3]);
    expect(jobUpdates).toEqual([{ status: 'queued', attempts: 0 }]);
    expect(cursorWrites[cursorWrites.length - 1].page).toBe(4);
  });
});

describe('a walk that would not end', () => {
  const endless = () => json({ products: [], has_more: true });
  const at = (page: number) => ({ page, modified_after: null, sweep_epoch: '2026-09-20T20:00:00.000Z', after_cursor: '2026-09-20T20:00:00.000Z' });

  it('stops at an empty page that promises more, and does not move on from it', async () => {
    trouble = endless;
    await runSyncJobOnce(CONFIG, job());
    expect(asked).toEqual([{ page: 1, perPage: 50 }]);
    expect(cursorWrites).toEqual([]);
    expect(jobUpdates).toHaveLength(1);
    expect(jobUpdates[0]).toMatchObject({ status: 'running', leased_by: null, last_error_code: 'commerce_invalid_response' });
  });

  it('is given up when that page stays empty', async () => {
    trouble = endless;
    await runSyncJobOnce(CONFIG, job({ attempts: 5 }));
    expect(jobUpdates[0]).toMatchObject({ status: 'dead_letter', last_error_code: 'commerce_invalid_response' });
  });

  it('reads 200,000 products at most', async () => {
    shop = { count: 1_000_000, weight: 0 };
    cursorRow = at(4_000);
    await runSyncJobOnce(CONFIG, job());
    expect(asked).toEqual([{ page: 4_000, perPage: 50 }]);
    expect(jobUpdates).toHaveLength(1);
    expect(jobUpdates[0]).toMatchObject({ status: 'dead_letter', last_error_code: 'catalog_too_large' });

    // The periodic pass does not start it over; a sync somebody asks for does.
    cursorRow = cursorWrites[cursorWrites.length - 1];
    asked = []; jobUpdates = [];
    await runSyncJobOnce(CONFIG, job({ job_type: 'reconciliation' }));
    expect(asked).toEqual([]);
    expect(jobUpdates[0]).toMatchObject({ status: 'dead_letter', last_error_code: 'catalog_too_large' });

    shop = { count: 60, weight: 0 };
    asked = []; jobUpdates = [];
    await runSyncJobOnce(CONFIG, job({ job_type: 'manual_resync' }));
    expect(asked.map((a) => a.page)).toEqual([1, 2]);
    expect(jobUpdates).toEqual([{ status: 'succeeded' }]);
  });

  it('ends at the last page it may read when a run ends there too', async () => {
    shop = { count: 1_000_000, weight: 0 };
    cursorRow = at(3_981); // twenty pages from the end: what a store without a pause reads in one run
    await runSyncJobOnce(CONFIG, job());
    expect(asked.map((a) => a.page)).toEqual(Array.from({ length: 20 }, (_, i) => 3_981 + i));
    expect(jobUpdates).toHaveLength(1);
    expect(jobUpdates[0]).toMatchObject({ status: 'dead_letter', last_error_code: 'catalog_too_large' });
  });

  it('takes at most fifty products from a page', async () => {
    trouble = () => json({ products: Array.from({ length: 5_000 }, (_, i) => ({ externalId: String(i + 1), title: 'P' })), has_more: false });
    await runSyncJobOnce(CONFIG, job());
    expect(indexed).toEqual(ids(1, 50));

    // Read in five, a page of a store that ignores per_page is no larger.
    indexed = [];
    const whole = trouble;
    trouble = (perPage) => (perPage === 50 ? timedOut() : whole(perPage));
    await runSyncJobOnce(CONFIG, job());
    expect(indexed).toEqual(ids(1, 10));
  });

  it('adds nothing to an index that already keeps more than 200,000 of its products', async () => {
    kept = 200_001;
    await runSyncJobOnce(CONFIG, job({ job_type: 'incremental_sync' }));
    expect(asked).toEqual([]);
    expect(jobUpdates[0]).toMatchObject({ status: 'dead_letter', last_error_code: 'catalog_too_large' });

    kept = 200_000;
    jobUpdates = [];
    await runSyncJobOnce(CONFIG, job({ job_type: 'incremental_sync' }));
    expect(jobUpdates).toEqual([{ status: 'succeeded' }]);
  });
});

describe('a product the index does not take', () => {
  const refused = (code?: string) => Object.assign(new Error('product index upsert failed'), { code });

  it.each(['22P02', '22003', '22021', '23502', '23514', '54000'])('for what it says (%s) is passed over, and still counts as met', async (code) => {
    shop = { count: 3, weight: 0 };
    refusal = (id) => (id === '2' ? refused(code) : null);
    await runSyncJobOnce(CONFIG, job());
    expect(indexed).toEqual(['1', '3']);
    expect(stamped).toEqual(['1', '2', '3']);
    expect(jobUpdates).toEqual([{ status: 'succeeded' }]);
  });

  it.each([undefined, '08006', '57014', '53300', '23503'])('because it cannot be written now (%s) is tried again later, with the ones after it', async (code) => {
    shop = { count: 3, weight: 0 };
    refusal = (id) => (id === '2' ? refused(code) : null);
    await runSyncJobOnce(CONFIG, job());
    expect(indexed).toEqual(['1']);
    expect(jobUpdates).toHaveLength(1);
    expect(jobUpdates[0]).toMatchObject({ status: 'running', leased_by: null });
    expect(cursorWrites).toEqual([]);
  });
});
