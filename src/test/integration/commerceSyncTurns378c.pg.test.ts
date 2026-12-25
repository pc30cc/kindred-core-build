// @vitest-environment node
/**
 * How shops share the commerce sync worker's queue, against a database built
 * by the whole chain (378c included) and the real data layer: the real claim,
 * runs and index writes, over stores that are made up here.
 *
 *   378c a job that goes back to the queue goes behind the ones waiting
 *        there: a shop whose walk takes many runs takes its turn, and the
 *        shop paired after it is synced in between.
 *
 * And one product never stands in the way of the others: a stock of 2.5 is
 * kept as 2, and a product the database refuses is passed over.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ServerConfig } from '../../../server/config';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;
type Page = { products: unknown[]; has_more: boolean };

/** What each store (by host) answers for a page. */
const stores = new Map<string, (page: number) => Page>();
const fetched: string[] = [];

vi.mock('../../../server/services/commerce/credentials.js', () => ({ readInstallationSecret: async () => 'secret' }));
vi.mock('../../../server/services/commerce/httpClient.js', () => ({
  commerceHttpRequest: async ({ url }: { url: string }) => {
    const u = new URL(url);
    fetched.push(u.host);
    return { status: 200, json: stores.get(u.host)!(Number(u.searchParams.get('page'))) };
  },
}));

suite('the commerce sync queue (real PostgreSQL)', () => {
  let chain: FullChainDatabase;
  let config: ServerConfig;
  let sync: typeof import('../../../server/services/commerce/sync');
  let ws = '';
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];

  const shop = async (name: string, answer: (page: number) => Page): Promise<string> => {
    const installation = randomUUID();
    const id = randomUUID();
    const host = `${name}-${id.slice(0, 8)}.example`;
    await q(`INSERT INTO public.workspace_plugin_installations (id, workspace_id, plugin_id, instance_key) VALUES ($1, $2, 'woocommerce', $3)`, [installation, ws, id]);
    await q(`INSERT INTO public.commerce_connections (id, workspace_id, installation_id, store_id, approved_origin) VALUES ($1, $2, $3, $4, $4)`,
      [id, ws, installation, `https://${host}`]);
    stores.set(host, answer);
    return id;
  };
  const product = (id: string, over: Row = {}) => ({
    externalId: id, type: 'simple', title: `Product ${id}`, currency: 'IRT', stockState: 'in_stock', stockQuantity: 3, updatedAt: '2026-06-01T10:00:00+00:00', ...over,
  });
  const page = (n: number, size = 1) => Array.from({ length: size }, (_, i) => product(`${n}-${i}`));
  const jobOf = async (conn: string) => (await q('SELECT status, attempts, last_error_code FROM public.commerce_sync_jobs WHERE connection_id = $1 ORDER BY created_at DESC LIMIT 1', [conn]))[0];
  const kept = async (conn: string) => (await q('SELECT external_id, stock_quantity FROM public.commerce_products WHERE connection_id = $1 ORDER BY external_id', [conn]));
  /** One turn of the worker: claim, run. The connection it served. */
  const turn = async (): Promise<string | null> => {
    const job = await sync.claimNextSyncJob(config, 'worker-1');
    if (!job) return null;
    await sync.runSyncJobOnce(config, job);
    return job.connection_id;
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `commerce_sync_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      APP_BASE_URL: 'http://127.0.0.1:5173',
    });
    delete process.env.DATABASE_MODE;
    const owner = randomUUID();
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `owner-${owner.slice(0, 6)}@test.local`]);
    ws = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, `shop-${ws.slice(0, 8)}`, owner]);
    const { loadConfig } = await import('../../../server/config.js');
    config = loadConfig();
    sync = await import('../../../server/services/commerce/sync.js');
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    await q('DELETE FROM public.commerce_sync_jobs');
    fetched.length = 0;
  });

  it('a walk of many runs lets the shops behind it go in between', async () => {
    const large = await shop('large', (n) => ({ products: page(n), has_more: n < 50 }));
    await sync.enqueueSyncJob(config, ws, large, 'initial_sync');
    const small = await shop('small', (n) => ({ products: page(n), has_more: false }));
    await sync.enqueueSyncJob(config, ws, small, 'initial_sync');

    expect([await turn(), await turn(), await turn(), await turn()]).toEqual([large, small, large, large]);
    expect(await turn()).toBeNull();
    expect(await jobOf(large)).toMatchObject({ status: 'succeeded' });
    expect(await kept(large)).toHaveLength(50);
    expect(await jobOf(small)).toMatchObject({ status: 'succeeded' });
  });

  it('a shop that joins while another one is being read waits for one more run of it at most', async () => {
    let late = '';
    const large = await shop('large', (n) => ({ products: page(n), has_more: true }));
    await sync.enqueueSyncJob(config, ws, large, 'initial_sync');
    const running = await sync.claimNextSyncJob(config, 'worker-1');
    late = await shop('late', (n) => ({ products: page(n), has_more: false }));
    await sync.enqueueSyncJob(config, ws, late, 'initial_sync');
    await sync.runSyncJobOnce(config, running!);

    expect([await turn(), await turn()]).toContain(late);
  });

  it('a store of empty pages that promise more ends by itself', async () => {
    const empty = await shop('empty', () => ({ products: [], has_more: true }));
    await sync.enqueueSyncJob(config, ws, empty, 'initial_sync');
    for (let i = 0; i < 5; i += 1) {
      expect(await turn()).toBe(empty);
      // The pause before the next attempt, over.
      await q(`UPDATE public.commerce_sync_jobs SET leased_until = now() - interval '1 second' WHERE connection_id = $1 AND status = 'running'`, [empty]);
    }
    expect(await turn()).toBeNull();
    expect(fetched).toHaveLength(5);
    expect(await jobOf(empty)).toMatchObject({ status: 'dead_letter', last_error_code: 'commerce_invalid_response' });
  });

  it('a shop that sells by the metre gets its whole catalogue', async () => {
    const conn = await shop('fabric', () => ({
      products: [product('A'), product('B', { stockQuantity: 2.5, type: 'variable', variants: [{ externalId: 'B1', stockQuantity: 0.75, stockState: 'in_stock', updatedAt: '2026-06-01T10:00:00+00:00' }] }), product('C')],
      has_more: false,
    }));
    await sync.enqueueSyncJob(config, ws, conn, 'initial_sync');
    await turn();
    expect(await jobOf(conn)).toMatchObject({ status: 'succeeded', last_error_code: null });
    expect(await kept(conn)).toEqual([{ external_id: 'A', stock_quantity: 3 }, { external_id: 'B', stock_quantity: 2 }, { external_id: 'C', stock_quantity: 3 }]);
    expect(await q('SELECT external_id, stock_quantity FROM public.commerce_product_variants WHERE connection_id = $1', [conn])).toEqual([{ external_id: 'B1', stock_quantity: null }]);
    expect(await q('SELECT catalog_ready FROM public.commerce_connections WHERE id = $1', [conn])).toEqual([{ catalog_ready: true }]);
  });

  it('a product the database refuses is passed over, and an earlier copy of it stays', async () => {
    let sku = 'SKU-1';
    const endless = Array.from({ length: 200 }, () => randomUUID()).join(''); // an id longer than an index entry may be
    const conn = await shop('odd', () => ({ products: [product('A'), product('B', { sku, updatedAt: `2026-06-0${sku.length}T10:00:00+00:00` }), product(endless), product('C')], has_more: false }));
    await sync.enqueueSyncJob(config, ws, conn, 'initial_sync');
    await turn();
    await q("ALTER TABLE public.commerce_products ADD CONSTRAINT refused_here CHECK (sku <> 'SKU-10')");
    sku = 'SKU-10';
    await sync.enqueueSyncJob(config, ws, conn, 'manual_resync');
    await turn();
    expect(await jobOf(conn)).toMatchObject({ status: 'succeeded', last_error_code: null });
    expect((await q('SELECT external_id, sku FROM public.commerce_products WHERE connection_id = $1 ORDER BY external_id', [conn])).map((r) => [r.external_id, r.sku])).toEqual([['A', null], ['B', 'SKU-1'], ['C', null]]);
  });

  it('a claim leases the job, counts the attempt and is for the server only', async () => {
    const conn = await shop('one', () => ({ products: [], has_more: false }));
    await sync.enqueueSyncJob(config, ws, conn, 'manual_resync');
    const job = await sync.claimNextSyncJob(config, 'worker-7');
    expect(job).toMatchObject({ connection_id: conn, status: 'running', leased_by: 'worker-7', attempts: 1 });
    expect(await sync.claimNextSyncJob(config, 'worker-8')).toBeNull();
    const [fn] = await q(`SELECT p.prosecdef, p.proconfig, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
                                 has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
                                 has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
                            FROM pg_proc p WHERE p.oid = 'public.commerce_claim_sync_job(text,integer)'::regprocedure`);
    expect(fn).toMatchObject({ prosecdef: true, proconfig: ['search_path=public'], anon: false, authenticated: false, service_role: true });
  });

  it('378c runs a second time without changing anything', async () => {
    const def = async () => (await q(`SELECT pg_get_functiondef('public.commerce_claim_sync_job(text,integer)'::regprocedure) AS def`))[0].def;
    const before = await def();
    await applyMigrationSql(chain.db, readFileSync(resolve(process.cwd(), 'database/migrations/378c_commerce_sync_turns.sql'), 'utf8'));
    expect(await def()).toBe(before);
  });
});
