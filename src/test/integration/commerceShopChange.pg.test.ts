// @vitest-environment node
/**
 * A workspace connects another shop with the plugin it already used: the real
 * exchange (server/services/commerce/pairing.ts) and the real sync over the
 * real data layer, on a database built by the whole chain. Only the shops'
 * HTTP side is a stand-in. Product and customer numbers are small in every
 * shop, so nothing the first shop left may be read as the second one's:
 *
 *   P1 the same shop paired again keeps its installation, connection and index;
 *   P2 another shop starts from nothing: no product, sync position, recorded
 *      deletion, job or signed-in customer of the first; its own catalogue is
 *      indexed whole, products the first shop had newer or deleted included.
 *      Its installation has an id of its own, since a contact names its
 *      customer by installation id and number;
 *   P3 a sync still walking the first shop when the second is connected
 *      writes nothing to the second;
 *   P4 the record of what the assistant did stays;
 *   P5 permissions switched at the same moment all hold, the others stay;
 *   P6 every approval is one row of the audit log: who approved it and the
 *      request's own id, no part of its state.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

const FIRST = 'https://first-shop.example.com';
const SECOND = 'https://second-shop.example.com';
const THIRD = 'https://third-shop.example.com';

const product = (id: number, title: string, updatedAt: string) => ({
  externalId: String(id), type: 'simple', title, currency: 'USD', stockState: 'in_stock', variants: [], updatedAt,
});
/** What each shop sells, and what happens once its catalogue was read. */
const shops: Record<string, unknown[]> = {
  [FIRST]: [product(15, 'Red shoe', '2026-06-01T00:00:00+00:00'), product(16, 'Blue shoe', '2026-06-01T00:00:00+00:00')],
  [SECOND]: [product(15, 'Coffee mug', '2026-05-01T00:00:00+00:00'), product(17, 'Tea pot', '2026-05-01T00:00:00+00:00')],
  [THIRD]: [product(15, 'Garden chair', '2026-04-01T00:00:00+00:00')],
};
let afterRead: (() => Promise<void>) | null = null;

vi.mock('../../../shared/net/hostGuard.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  checkOutboundUrl: async () => ({ ok: true }),
}));
vi.mock('../../../server/services/commerce/credentials.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  storeInstallationSecret: async () => {},
  readInstallationSecret: async () => 'secret',
}));
vi.mock('../../../server/services/commerce/httpClient.js', () => ({
  commerceHttpRequest: async ({ url }: { url: string }) => {
    const products = shops[new URL(url).origin];
    await afterRead?.();
    return { status: 200, json: { products, page: 1, per_page: 50, has_more: false } };
  },
}));

const VERIFIER = 'v'.repeat(64);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');

suite('another shop with the same plugin', () => {
  let chain: FullChainDatabase;
  let config: never;
  let sync: typeof import('../../../server/services/commerce/sync.js');
  let pairing: typeof import('../../../server/services/commerce/pairing.js');
  const ws = randomUUID();
  const owner = randomUUID();
  const visitor = randomUUID();
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const titles = async (conn: string) =>
    (await q(`SELECT title FROM public.commerce_products WHERE connection_id = $1 ORDER BY external_id`, [conn])).map((r) => r.title);

  async function connect(shop: string) {
    const state = `state-${randomUUID()}`;
    await pairing.registerPairingRequest(config, { state, codeChallenge: CHALLENGE, redirectUri: `${shop}/wp-admin/admin.php?page=webyar`, storeOrigin: shop });
    const { redirectUrl } = await pairing.approvePairingRequest(config, { state, workspaceId: ws, userId: owner, permissions: {} });
    const code = new URL(redirectUrl).searchParams.get('code') as string;
    return (await pairing.exchangePairingCode(config, { state, code, codeVerifier: VERIFIER })).connectionId;
  }
  async function syncNow(conn: string) {
    await sync.enqueueSyncJob(config, ws, conn, 'initial_sync');
    for (let tick = 0; tick < 5; tick += 1) {
      const job = await sync.claimNextSyncJob(config, 'worker-test');
      if (!job) return;
      await sync.runSyncJobOnce(config, job);
    }
  }

  const installations = async () => (await q(`SELECT id FROM public.workspace_plugin_installations WHERE workspace_id = $1`, [ws])).map((r) => r.id);

  let first: string;
  let firstInstallation: unknown[];

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `commerce_shop_change_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      PLUGIN_SECRETS_MASTER_KEY: 'a'.repeat(64),
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      APP_BASE_URL: 'http://127.0.0.1:5173',
    });
    delete process.env.DATABASE_MODE;
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [owner, `o-${owner.slice(0, 8)}@test.local`]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    // A shop is connected only where the plan has the plugin and the platform has it on.
    await q(`UPDATE public.plugin_platform_state SET enabled = true, installable = true, maintenance_mode = false, rollout_status = 'public' WHERE plugin_id = 'woocommerce'`);
    const [plan] = await q(
      `INSERT INTO public.billing_plans (name, slug, prices, limits, entitlements, is_active, is_free, is_hidden, sort_order)
       VALUES ('Stores', 'stores-x', '{"USD": {"monthly": 900, "yearly": 9000}}', '{}', '{"commerce": true}', true, false, false, 10) RETURNING id`);
    await q(
      `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, billing_interval, provider_name, current_period_start, current_period_end)
       VALUES ($1, $2, 'active', 'monthly', 'account', now(), now() + interval '20 days')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active', current_period_end = EXCLUDED.current_period_end`, [ws, plan.id]);
    const { loadConfig } = await import('../../../server/config.js');
    config = loadConfig() as never;
    sync = await import('../../../server/services/commerce/sync.js');
    pairing = await import('../../../server/services/commerce/pairing.js');

    first = await connect(FIRST);
    firstInstallation = await installations();
    await syncNow(first);
    expect(await titles(first)).toEqual(['Red shoe', 'Blue shoe']);
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('P1 the same shop paired again keeps its connection and its index', async () => {
    expect(await connect(FIRST)).toBe(first);
    expect(await installations()).toEqual(firstInstallation);
    expect(await titles(first)).toEqual(['Red shoe', 'Blue shoe']);
  });

  it('P6 the approval is recorded once, with who gave it and the id of the request', async () => {
    const [request] = await q(`SELECT id, state FROM public.commerce_pairing_requests WHERE workspace_id = $1 ORDER BY created_at LIMIT 1`, [ws]);
    const approvals = await q(`SELECT * FROM public.audit_logs WHERE workspace_id = $1 AND action = 'commerce.pairing.approved' AND entity_id = $2`, [ws, request.id]);
    expect(approvals).toMatchObject([{ user_id: owner, entity_type: 'commerce_pairing' }]);
    expect(JSON.stringify(approvals)).not.toContain(String(request.state));
  });

  it('P2 another shop starts from nothing and is indexed whole; P4 the record of calls stays', async () => {
    // What the first shop left: a walk cut off at page 3, a product it
    // deleted, a customer of its signed in, an answer in the audit.
    await q(`UPDATE public.commerce_sync_cursors SET page = 3, modified_after = NULL WHERE connection_id = $1`, [first]);
    await q(`INSERT INTO public.commerce_deleted_entities (connection_id, kind, external_id, entity_version) VALUES ($1, 'product', '17', '2026-06-01T00:00:00+00:00')`, [first]);
    await q(`INSERT INTO public.commerce_customer_links (workspace_id, connection_id, external_customer_id, visitor_id, expires_at) VALUES ($1, $2, '7', $3, now() + interval '1 day')`, [ws, first, visitor]);
    await q(`INSERT INTO public.commerce_tool_audit (workspace_id, connection_id, tool_name, success) VALUES ($1, $2, 'commerce.search_products', true)`, [ws, first]);

    const second = await connect(SECOND);
    for (const table of ['commerce_products', 'commerce_sync_cursors', 'commerce_deleted_entities', 'commerce_sync_jobs', 'commerce_customer_links']) {
      expect(await q(`SELECT 1 FROM public.${table}`), table).toEqual([]);
    }
    expect(await installations()).toEqual([expect.any(String)]);
    expect(await installations()).not.toEqual(firstInstallation);
    expect(await q(`SELECT id, store_id, last_success_at FROM public.commerce_connections WHERE workspace_id = $1`, [ws]))
      .toEqual([{ id: second, store_id: SECOND, last_success_at: null }]);

    await syncNow(second);
    expect(await titles(second)).toEqual(['Coffee mug', 'Tea pot']);
    expect(await q(`SELECT tool_name FROM public.commerce_tool_audit WHERE workspace_id = $1`, [ws])).toEqual([{ tool_name: 'commerce.search_products' }]);
  });

  it('P3 a sync still walking the former shop writes nothing to the next one', async () => {
    const [{ id: second }] = await q(`SELECT id FROM public.commerce_connections WHERE workspace_id = $1`, [ws]);
    let third = '';
    afterRead = async () => { afterRead = null; third = await connect(THIRD); };
    await syncNow(String(second));

    expect(third).toBeTruthy();
    expect(await titles(third)).toEqual([]);
    expect(await q(`SELECT catalog_ready, last_sync_at FROM public.commerce_connections WHERE id = $1`, [third])).toEqual([{ catalog_ready: false, last_sync_at: null }]);
    await syncNow(third);
    expect(await titles(third)).toEqual(['Garden chair']);
  });

  it('P5 permissions switched at the same moment all hold, the others stay', async () => {
    const { updateConnectionPermissions } = await import('../../../server/services/commerce/lifecycle.js');
    const [{ id }] = await q(`UPDATE public.commerce_connections SET permissions = '{"orders": true, "tracking": true, "customer_history": true}' WHERE workspace_id = $1 RETURNING id`, [ws]);
    await Promise.all([{ orders: false }, { customer_history: false }, { coupons: true }].map((change) => updateConnectionPermissions(config, ws, String(id), owner, change)));
    expect(await q(`SELECT permissions FROM public.commerce_connections WHERE id = $1`, [id]))
      .toEqual([{ permissions: { orders: false, tracking: true, customer_history: false, coupons: true } }]);
  });
});
