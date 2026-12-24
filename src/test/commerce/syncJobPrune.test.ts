/**
 * What the commerce-sync worker deletes every hour.
 *
 * Finished sync jobs: every reconciliation pass enqueues one per connected
 * store, 96 a day each, and nothing removed them. Succeeded ones go after a
 * week, dead-lettered ones (listed by the admin diagnostics) after a month;
 * queued and running jobs are never touched.
 *
 * Products of stores that are gone: a disconnect deletes them, but not what a
 * sync still under way writes after it, and it did not always.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createFakeDb, type FakeDb, type Row } from './support/fakeSupabase';

let db: FakeDb;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../server/services/commerce/credentials.js', () => ({ readInstallationSecret: async () => 'secret' }));

const { pruneFinishedSyncJobs, pruneLeftProducts } = await import('../../../server/services/commerce/sync.js');
const config = {} as Parameters<typeof pruneFinishedSyncJobs>[0];

const NOW = Date.parse('2026-09-26T12:00:00Z');
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const daysAgo = (d: number) => minutesAgo(d * 1440);
const ids = (table: string) => db.tables[table].map((row) => row.id).sort();

describe('pruneFinishedSyncJobs', () => {
  beforeEach(() => {
    db = createFakeDb({
      commerce_sync_jobs: [
        { id: 'ok-old', status: 'succeeded', updated_at: daysAgo(8) },
        { id: 'ok-new', status: 'succeeded', updated_at: daysAgo(2) },
        { id: 'dead-old', status: 'dead_letter', updated_at: daysAgo(31) },
        { id: 'dead-new', status: 'dead_letter', updated_at: daysAgo(10) },
        { id: 'queued-old', status: 'queued', updated_at: daysAgo(90) },
        { id: 'running-old', status: 'running', updated_at: daysAgo(90) },
      ],
    });
  });

  it('removes succeeded jobs after a week and dead letters after a month, nothing active', async () => {
    expect(await pruneFinishedSyncJobs(config, NOW)).toBe(2);
    expect(ids('commerce_sync_jobs')).toEqual(['dead-new', 'ok-new', 'queued-old', 'running-old']);
  });

  it('works through a backlog in bounded batches', async () => {
    db.tables.commerce_sync_jobs = Array.from({ length: 1200 }, (_, i) => ({ id: `j${i}`, status: 'succeeded', updated_at: daysAgo(20) }));
    expect(await pruneFinishedSyncJobs(config, NOW)).toBe(1200);
    expect(ids('commerce_sync_jobs')).toEqual([]);
  });

  it('stops quietly when a delete fails', async () => {
    db.failing.add('delete commerce_sync_jobs');
    await expect(pruneFinishedSyncJobs(config, NOW)).resolves.toBe(0);
    expect(ids('commerce_sync_jobs')).toHaveLength(6);
  });
});

describe('pruneLeftProducts', () => {
  const store = (id: string, revoked_at: string | null): Row => ({ id, revoked_at });
  const products = (connection_id: string, count: number, created_at = daysAgo(40)): Row[] =>
    Array.from({ length: count }, (_, i) => ({ id: `${connection_id}-${i}`, connection_id, created_at }));
  const left = (connection_id: string) => db.tables.commerce_products.filter((row) => row.connection_id === connection_id).length;

  it('takes the products of a store that is gone, never of one that is connected or was left a moment ago', async () => {
    db = createFakeDb({
      commerce_connections: [store('gone', daysAgo(20)), store('live', null), store('leaving', minutesAgo(5))],
      commerce_products: [...products('gone', 3), ...products('live', 3), ...products('leaving', 3)],
    });
    expect(await pruneLeftProducts(config, NOW)).toBe(3);
    expect([left('gone'), left('live'), left('leaving')]).toEqual([0, 3, 3]);
  });

  it('works through a backlog in batches, and asks twice when there is none', async () => {
    db = createFakeDb({
      commerce_connections: [store('a', daysAgo(20)), store('b', daysAgo(3)), store('live', null)],
      commerce_products: [...products('a', 1200), ...products('live', 700), ...products('b', 10)],
    });
    expect(await pruneLeftProducts(config, NOW)).toBe(1210);
    expect([left('a'), left('b'), left('live')]).toEqual([0, 0, 700]);
    db.reset();
    expect(await pruneLeftProducts(config, NOW)).toBe(0);
    expect(db.ops).toEqual([{ table: 'commerce_connections', verb: 'select' }, { table: 'commerce_products', verb: 'select' }]);
  });

  it('looks behind the first stores when there are more than one batch of them', async () => {
    const many = Array.from({ length: 500 }, (_, i) => store(`a${String(i).padStart(3, '0')}`, daysAgo(20)));
    db = createFakeDb({ commerce_connections: [...many, store('b', daysAgo(20))], commerce_products: products('b', 4) });
    expect(await pruneLeftProducts(config, NOW)).toBe(4);
  });

  it('a store that comes back while it runs keeps what it copies then', async () => {
    db = createFakeDb({ commerce_connections: [store('back', daysAgo(20))], commerce_products: products('back', 3) });
    const { from } = db.client;
    vi.spyOn(db.client, 'from').mockImplementation((table) => {
      // Between the list of stores and that of their products: connected
      // again, without the old ones (pairing.ts), and its first page is in.
      if (table === 'commerce_products' && db.tables.commerce_connections[0].revoked_at) {
        db.tables.commerce_connections[0].revoked_at = null;
        db.tables.commerce_products = products('back', 2, new Date(NOW).toISOString());
      }
      return from(table);
    });
    expect(await pruneLeftProducts(config, NOW)).toBe(0);
    expect(left('back')).toBe(2);
  });

  it('stops quietly when a delete fails', async () => {
    db = createFakeDb({ commerce_connections: [store('gone', daysAgo(20))], commerce_products: products('gone', 3) });
    db.failing.add('delete commerce_products');
    await expect(pruneLeftProducts(config, NOW)).resolves.toBe(0);
    expect(left('gone')).toBe(3);
  });
});
