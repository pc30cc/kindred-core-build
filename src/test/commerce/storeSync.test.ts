/**
 * The sync worker and the switch: it hears no cache bus, so it reads the
 * switch with the connection, and notices before its next write that a job
 * was taken from it. And which stores the periodic pass looks after.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { CommerceError } from '../../../shared/commerce/types';
import { createFakeDb, type FakeDb, type Row } from './support/fakeSupabase';
import { refusalOf } from './support/pluginRefusals';

const WS = '6ee40d07-32a3-4594-8a5f-d439f81afa5b';
const WORKER = 'worker-1';

let db: FakeDb;
let shop: () => { status: number; json: unknown };
let asked = 0;
const upserted: string[] = [];
const handshakes: string[] = [];
let check: { health: string; error: string | null };

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../server/services/commerce/credentials.js', () => ({ readInstallationSecret: async () => 'secret' }));
vi.mock('../../../server/services/commerce/httpClient.js', () => ({
  commerceHttpRequest: async () => { asked += 1; return shop(); },
}));
vi.mock('../../../server/services/commerce/productIndex.js', () => ({
  upsertProductInIndex: async (_c: unknown, _ws: string, _id: string, p: { externalId: string }) => { upserted.push(p.externalId); },
}));
vi.mock('../../../server/services/commerce/connectors/woocommerce.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/commerce/connectors/woocommerce.js')>()), normalizeWooCommerceProduct: (raw: unknown) => raw,
}));
vi.mock('../../../server/services/commerce/pairing.js', () => ({
  runCapabilityHandshake: async (_c: unknown, id: string) => { handshakes.push(id); return check; },
}));

const { enqueueSyncJob, runSyncJobOnce } = await import('../../../server/services/commerce/sync.js');
const { reconcileStores } = await import('../../../worker/commerce-sync/index');
const CONFIG = {} as Parameters<typeof runSyncJobOnce>[0];

const page = (...ids: string[]) => ({ status: 200, json: { products: ids.map((externalId) => ({ externalId })), has_more: false } });
const store = (id: string, over: Row = {}): Row => ({
  id, workspace_id: WS, installation_id: `inst-${id}`, provider_type: 'woocommerce', approved_origin: 'https://shop.example.com',
  health: 'connected', revoked_at: null, last_success_at: new Date().toISOString(), ...over,
});
const setUp = (stores: Row[], off: string[] = []) => {
  db = createFakeDb({
    commerce_connections: stores,
    workspace_plugin_installations: stores.map((s) => ({ id: s.installation_id, status: off.includes(String(s.id)) ? 'disabled' : 'installed' })),
    commerce_sync_jobs: [],
  });
};
const claimed = (connectionId: string) => {
  const job = { id: 'job-1', workspace_id: WS, connection_id: connectionId, job_type: 'manual_resync' as const, status: 'running', attempts: 1, max_attempts: 5, leased_by: WORKER };
  db.tables.commerce_sync_jobs.push(job);
  return { ...job };
};
const theJob = () => db.tables.commerce_sync_jobs[0];

beforeEach(() => {
  asked = 0;
  upserted.length = 0;
  handshakes.length = 0;
  check = { health: 'connected', error: null };
  shop = () => page('1', '2');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('a claimed sync', () => {
  it('of a store that is switched off never contacts the shop', async () => {
    setUp([store('a')], ['a']);
    await runSyncJobOnce(CONFIG, claimed('a'));
    expect(asked).toBe(0);
    expect(theJob()).toMatchObject({ status: 'dead_letter', last_error_code: 'plugin_paused' });
  });

  it('whose job is taken away while a page is on its way writes nothing of that page', async () => {
    setUp([store('a')]);
    const job = claimed('a');
    // Switching off, disconnecting and connecting again all delete the waiting job.
    shop = () => { db.tables.commerce_sync_jobs = []; return page('1', '2'); };
    await runSyncJobOnce(CONFIG, job);
    expect(upserted).toEqual([]);
    expect(db.tables.commerce_sync_cursors ?? []).toEqual([]);
    expect(db.tables.commerce_connections[0]).not.toHaveProperty('last_sync_at');
  });

  it('that another worker took over is left to that worker', async () => {
    setUp([store('a')]);
    const job = claimed('a');
    shop = () => { theJob().leased_by = 'worker-2'; throw new CommerceError('commerce_live_unavailable', 'gone'); };
    await runSyncJobOnce(CONFIG, job);
    expect(theJob()).toMatchObject({ status: 'running', leased_by: 'worker-2' });
    expect(theJob()).not.toHaveProperty('last_error_code');
  });

  // Only a key that our plugin refuses is given up for good: what stands in front of it may let us through at the next try.
  it.each([
    ['refuses our key', 401, refusalOf.woocommerce(401, 'bad_signature'), 'commerce_permission_denied', 'dead_letter'],
    ['is behind a firewall that refuses us', 403, { message: 'Forbidden' }, 'commerce_invalid_response', 'running'],
    ['has another plugin that wants a sign-in', 401, refusalOf.woocommerce(401, 'rest_cannot_access'), 'commerce_invalid_response', 'running'],
    ['no longer has our plugin', 404, refusalOf.woocommerce(404, 'rest_no_route'), 'store_plugin_inactive', 'running'],
    ['is down', 503, {}, 'commerce_live_unavailable', 'running'],
  ])('a shop that %s leaves the reason a check would give on the job', async (_what, status, json, code, left) => {
    setUp([store('a')]);
    shop = () => ({ status, json });
    await runSyncJobOnce(CONFIG, claimed('a'));
    expect(theJob()).toMatchObject({ last_error_code: code, status: left });
  });
});

describe('asking for a sync while there is one', () => {
  const failed = { id: 'job-1', workspace_id: WS, connection_id: 'a', job_type: 'reconciliation', status: 'running', attempts: 3, leased_by: null, leased_until: '2999-01-01T00:00:00Z', last_error_code: 'commerce_timeout' };
  const withJob = (job: Row) => {
    setUp([store('a')]);
    db.unique.commerce_sync_jobs = [['connection_id']];
    db.tables.commerce_sync_jobs.push({ ...job });
  };

  it('one that failed and waits for its next try is started, as if it were the first', async () => {
    withJob(failed);
    expect(await enqueueSyncJob(CONFIG, WS, 'a', 'manual_resync')).toMatchObject({ id: 'job-1' });
    expect(db.tables.commerce_sync_jobs).toEqual([expect.objectContaining({ id: 'job-1', job_type: 'manual_resync', status: 'queued', attempts: 0, leased_until: null })]);
  });

  it.each([
    ['one that runs', { ...failed, leased_by: 'worker-2' }, 'manual_resync'],
    ['one that waits for its turn', { ...failed, status: 'queued' }, 'manual_resync'],
    ['one that failed, by the periodic pass', failed, 'reconciliation'],
  ] as const)('%s is left alone', async (_what, job, kind) => {
    withJob(job);
    expect(await enqueueSyncJob(CONFIG, WS, 'a', kind)).toBeNull();
    expect(db.tables.commerce_sync_jobs).toEqual([job]);
  });

  it('what the database refuses is not a sync that runs', async () => {
    withJob(failed);
    db.failing.add('update commerce_sync_jobs');
    await expect(enqueueSyncJob(CONFIG, WS, 'a', 'manual_resync')).rejects.toThrow('sync job retry failed');
  });
});

describe('the periodic pass', () => {
  const queued = () => db.tables.commerce_sync_jobs.map((j) => j.connection_id);

  it('looks after every store that can come back by itself, and leaves the others alone', async () => {
    setUp([
      store('works'), store('never-finished', { health: 'reconnecting' }), store('refused', { health: 'authentication_error' }), store('old-protocol', { health: 'protocol_mismatch' }),
      store('off'), store('gone', { revoked_at: '2026-12-01T00:00:00Z' }), store('billing', { provider_type: 'whmcs' }), store('live', { provider_type: 'opencart' }),
    ], ['off']);
    await reconcileStores(CONFIG);
    expect(handshakes).toEqual(['works', 'never-finished', 'refused', 'old-protocol']);
    expect(queued()).toEqual(handshakes);
  });

  it('queues nothing for a store it cannot read', async () => {
    setUp([store('a')]);
    check = { health: 'authentication_error', error: 'commerce_permission_denied' };
    await reconcileStores(CONFIG);
    expect(queued()).toEqual([]);
  });

  it('a shop that went away an hour ago is asked, but not synced', async () => {
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    setUp([store('just-now', { last_success_at: hoursAgo(0.5) }), store('long-ago', { last_success_at: hoursAgo(2) })]);
    check = { health: 'offline', error: 'commerce_timeout' };
    await reconcileStores(CONFIG);
    expect(handshakes).toHaveLength(2);
    expect(queued()).toEqual(['just-now']);
  });
});
