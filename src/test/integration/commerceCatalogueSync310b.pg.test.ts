// @vitest-environment node
/**
 * A full catalogue sync removes only what the store no longer sells: the
 * worker's own claim and run (server/services/commerce/sync.ts) over the real
 * data layer and the real RPCs, 310b's sweep included, on a database built by
 * the whole chain. Only the store's HTTP side is a stand-in: a catalogue paged
 * by number, ordered by id, as the WooCommerce plugin exports it.
 *
 *   C1 a product trashed on a page already read moves the later ones up: the
 *      one no page listed is met by the second walk and stays;
 *   C2 the next full sync removes what the store no longer lists, in one go;
 *   C3 a product recorded as deleted while the store still lists it comes back
 *      with the next sync, at the same version;
 *   C4 a deletion recorded while a page was on its way stands;
 *   C5 a product the store's event indexed while the sync ran is not swept;
 *   A  only service_role reaches the sweep.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

/** The store: published product ids, and what happens while a page is asked for. */
const store = {
  ids: [] as number[],
  pages: [] as number[],
  beforePage: null as ((page: number) => Promise<void> | void) | null,
  afterPage: null as ((page: number) => Promise<void> | void) | null,
};
const UPDATED_AT = '2026-09-01T08:00:00+00:00';
const wire = (id: number) => ({
  externalId: String(id), type: 'simple', title: `Product ${id}`, currency: 'USD', stockState: 'in_stock', variants: [], updatedAt: UPDATED_AT,
});

vi.mock('../../../server/services/commerce/credentials.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  readInstallationSecret: async () => 'secret',
}));
vi.mock('../../../server/services/commerce/httpClient.js', () => ({
  commerceHttpRequest: async ({ url }: { url: string }) => {
    const params = new URL(url).searchParams;
    const page = Number(params.get('page'));
    const size = Number(params.get('per_page'));
    store.pages.push(page);
    await store.beforePage?.(page);
    const products = store.ids.slice((page - 1) * size, page * size).map(wire);
    const json = { products, page, per_page: size, has_more: page * size < store.ids.length };
    await store.afterPage?.(page);
    return { status: 200, json };
  },
}));

suite('310b — a full catalogue sync on a real database', () => {
  let chain: FullChainDatabase;
  let config: never;
  let sync: typeof import('../../../server/services/commerce/sync.js');
  let index: typeof import('../../../server/services/commerce/productIndex.js');
  const ws = randomUUID();
  const conn = randomUUID();
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const indexed = async () =>
    (await q(`SELECT external_id FROM public.commerce_products WHERE connection_id = $1`, [conn])).map((r) => Number(r.external_id)).sort((a, b) => a - b);
  const recordedDeletions = async () =>
    (await q(`SELECT external_id FROM public.commerce_deleted_entities WHERE connection_id = $1`, [conn])).map((r) => Number(r.external_id)).sort((a, b) => a - b);

  /** "Sync now", and the worker's ticks until the job is done. */
  async function syncNow() {
    expect(await sync.enqueueSyncJob(config, ws, conn, 'manual_resync')).not.toBeNull();
    store.pages.length = 0;
    for (let tick = 0; tick < 10; tick += 1) {
      const job = await sync.claimNextSyncJob(config, 'worker-test');
      if (!job) break;
      await sync.runSyncJobOnce(config, job);
    }
    expect(await q(`SELECT status, last_error_code FROM public.commerce_sync_jobs WHERE connection_id = $1 ORDER BY created_at DESC LIMIT 1`, [conn]))
      .toEqual([{ status: 'succeeded', last_error_code: null }]);
  }

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `commerce_sync_310b_${Date.now()}`);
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
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [owner, `o-${owner.slice(0, 8)}@test.local`]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    const installation = String((await q(
      `INSERT INTO public.workspace_plugin_installations (workspace_id, plugin_id) VALUES ($1, 'woocommerce') RETURNING id`, [ws]))[0].id);
    await q(
      `INSERT INTO public.commerce_connections (id, workspace_id, installation_id, store_id, approved_origin, health)
       VALUES ($1, $2, $3, 'https://shop.example.com', 'https://shop.example.com', 'connected')`, [conn, ws, installation]);
    const { loadConfig } = await import('../../../server/config.js');
    config = loadConfig() as never;
    sync = await import('../../../server/services/commerce/sync.js');
    index = await import('../../../server/services/commerce/productIndex.js');

    // 120 products on three pages, indexed by the first full sync.
    store.ids = Array.from({ length: 120 }, (_, i) => i + 1);
    await syncNow();
    expect(store.pages).toEqual([1, 2, 3]);
    expect(await indexed()).toHaveLength(120);
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(() => {
    store.beforePage = null;
    store.afterPage = null;
  });

  it('C1 a product no page listed because the pages moved is met by the second walk', async () => {
    // Product 1 is trashed after page 1 was read: product 51 now closes page 1
    // and page 2 begins with 52.
    let once = true;
    store.afterPage = (page) => {
      if (page === 1 && once) { once = false; store.ids = store.ids.filter((id) => id !== 1); }
    };
    await syncNow();

    expect(store.pages).toEqual([1, 2, 3, 1, 2, 3]);
    expect(await indexed()).toContain(51);
    expect(await recordedDeletions()).toEqual([]);
  });

  it('C2 the next full sync removes what the store no longer lists', async () => {
    await syncNow();

    expect(await indexed()).toEqual(store.ids);
    expect(await recordedDeletions()).toEqual([1]);
    expect((await q(`SELECT page, sweep_epoch FROM public.commerce_sync_cursors WHERE connection_id = $1`, [conn]))[0])
      .toEqual({ page: 1, sweep_epoch: null });
    // Nothing is missing now: one walk.
    await syncNow();
    expect(store.pages).toEqual([1, 2, 3]);
    expect(await recordedDeletions()).toEqual([1]);
  });

  it('C3 a product recorded as deleted while the store still lists it comes back with the next sync', async () => {
    await q(`UPDATE public.commerce_products SET last_seen_at = NULL WHERE connection_id = $1 AND external_id = '60'`, [conn]);
    await q(`SELECT public.commerce_sweep_absent_products($1, (SELECT min(last_seen_at) FROM public.commerce_products WHERE connection_id = $1))`, [conn]);
    expect(await indexed()).not.toContain(60);
    expect(await recordedDeletions()).toEqual([1, 60]);

    await syncNow();
    expect(await indexed()).toEqual(store.ids);
    expect(await recordedDeletions()).toEqual([1]);
    expect((await q(`SELECT entity_version FROM public.commerce_products WHERE connection_id = $1 AND external_id = '60'`, [conn]))[0].entity_version)
      .toBe(UPDATED_AT);
  });

  it('C4 a deletion recorded while the page was on its way stands', async () => {
    let once = true;
    store.afterPage = async (page) => {
      // The page was read with product 70 on it; its deletion arrives first.
      if (page === 2 && once) {
        once = false;
        await index.tombstoneProductInIndex(config, conn, '70', new Date().toISOString());
        store.ids = store.ids.filter((id) => id !== 70);
      }
    };
    await syncNow();

    expect(await indexed()).not.toContain(70);
    expect(await recordedDeletions()).toEqual([1, 70]);
  });

  it('C5 a product indexed by the store\'s own event while the sync ran is not swept', async () => {
    store.afterPage = async (page) => {
      if (page !== 3 || store.ids.includes(500)) return;
      store.ids = [...store.ids, 500];
      const { normalizeWooCommerceProduct } = await import('../../../server/services/commerce/connectors/woocommerce.js');
      await index.upsertProductInIndex(config, ws, conn, normalizeWooCommerceProduct(wire(500))!);
    };
    await syncNow();

    expect(store.pages).toEqual([1, 2, 3]);
    expect(await indexed()).toContain(500);
    expect(await recordedDeletions()).toEqual([1, 70]);
  });

  it('A only service_role reaches the sweep', async () => {
    const sig = 'public.commerce_sweep_absent_products(uuid, timestamptz)';
    for (const [role, ok] of [['anon', false], ['authenticated', false], ['service_role', true]] as const) {
      expect((await q(`SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [role, sig]))[0].ok).toBe(ok);
    }
  });
});
