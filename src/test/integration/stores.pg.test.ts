// @vitest-environment node
/**
 * Connecting, replacing and disconnecting a store against a database built by
 * the whole migration chain: what goes by foreign key with the first store's
 * row, what a disconnect deletes, what the same store finds again, whose
 * answer a check may write down, and what the hourly clean-up deletes. The
 * rest is covered without a database in src/test/commerce/storeLifecycle.test.ts.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { ServerConfig } from '../../../server/config.js';
import { refusalOf } from '../commerce/support/pluginRefusals';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

// The shops of this test have no address in DNS.
vi.mock('../../../shared/net/hostGuard.js', async (original) => ({
  ...(await original<typeof import('../../../shared/net/hostGuard.js')>()),
  checkOutboundUrl: async () => ({ ok: true }),
}));

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

suite('stores: connected, replaced and disconnected, on the real chain', () => {
  let chain: FullChainDatabase;
  let config: ServerConfig;
  let pairing: typeof import('../../../server/services/commerce/pairing.js');
  let lifecycle: typeof import('../../../server/services/commerce/lifecycle.js');
  let sync: typeof import('../../../server/services/commerce/sync.js');
  const ws = randomUUID();
  const owner = randomUUID();
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];

  async function connect(origin: string, permissions: Record<string, boolean> = {}) {
    const state = randomBytes(24).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    await pairing.registerPairingRequest(config, {
      state, codeChallenge: createHash('sha256').update(codeVerifier).digest('base64url'), redirectUri: `${origin}/wp-admin/admin.php?page=webyar`, storeOrigin: origin,
    });
    const { redirectUrl, replaces } = await pairing.approvePairingRequest(config, { state, workspaceId: ws, userId: owner, permissions });
    const { connectionId } = await pairing.exchangePairingCode(config, { state, code: new URL(redirectUrl).searchParams.get('code')!, codeVerifier });
    return { connectionId, replaces };
  }

  /** What a store leaves behind after a few days: a product, a removed one, a cursor, a job, a signed-in customer. */
  async function use(connection: string): Promise<void> {
    await q(`INSERT INTO public.commerce_products (workspace_id, connection_id, external_id, title, currency, entity_version) VALUES ($1, $2, '1', 'Lamp', 'USD', '1')`, [ws, connection]);
    await q(`INSERT INTO public.commerce_deleted_entities (connection_id, kind, external_id, entity_version) VALUES ($1, 'product', '2', '1')`, [connection]);
    await q(`INSERT INTO public.commerce_sync_cursors (connection_id, cursor_type, page) VALUES ($1, 'products', 7)`, [connection]);
    await q(`INSERT INTO public.commerce_sync_jobs (workspace_id, connection_id, job_type) VALUES ($1, $2, 'reconciliation')`, [ws, connection]);
    await q(
      `INSERT INTO public.commerce_customer_links (workspace_id, connection_id, visitor_id, external_customer_id, expires_at) VALUES ($1, $2, $3, '42', now() + interval '1 day')`,
      [ws, connection, randomUUID()],
    );
  }

  const counts = async (connection: string) => {
    const [row] = await q(
      `SELECT (SELECT count(*)::int FROM public.commerce_products WHERE connection_id = $1) AS products,
              (SELECT count(*)::int FROM public.commerce_deleted_entities WHERE connection_id = $1) AS removed,
              (SELECT count(*)::int FROM public.commerce_sync_cursors WHERE connection_id = $1) AS cursors,
              (SELECT count(*)::int FROM public.commerce_sync_jobs WHERE connection_id = $1) AS jobs,
              (SELECT count(*)::int FROM public.commerce_customer_links WHERE connection_id = $1) AS links,
              (SELECT count(*)::int FROM public.commerce_customer_links WHERE connection_id = $1 AND expires_at > now()) AS signed_in`, [connection]);
    return row;
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `stores_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      DATABASE_MODE: 'postgres-only',
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      PLUGIN_SECRETS_MASTER_KEY: 'a'.repeat(64),
    });
    delete process.env.SELF_HOST_BILLING_MODE;
    await q(`UPDATE public.plugin_platform_state SET enabled = true, installable = true, maintenance_mode = false, rollout_status = 'public' WHERE plugin_id = 'woocommerce'`);
    const [plan] = await q(
      `INSERT INTO public.billing_plans (name, slug, prices, limits, entitlements, is_active, is_free, is_hidden, sort_order)
       VALUES ('Stores', 'stores-x', '{"USD": {"monthly": 900, "yearly": 9000}}', '{}', '{"commerce": true}', true, false, false, 10) RETURNING id`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner@test.local', 'Owner')`, [owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Sample', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(
      `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, billing_interval, provider_name, current_period_start, current_period_end)
       VALUES ($1, $2, 'active', 'monthly', 'account', now(), now() + interval '20 days')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active', current_period_end = EXCLUDED.current_period_end`, [ws, plan.id]);
    config = (await import('../../../server/config.js')).loadConfig();
    pairing = await import('../../../server/services/commerce/pairing.js');
    lifecycle = await import('../../../server/services/commerce/lifecycle.js');
    sync = await import('../../../server/services/commerce/sync.js');
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('another store takes the first one’s place, and nothing of the first is left', async () => {
    const first = await connect('https://first.test.local', { products: true });
    await use(first.connectionId);
    expect(await counts(first.connectionId)).toEqual({ products: 1, removed: 1, cursors: 1, jobs: 1, links: 1, signed_in: 1 });

    const second = await connect('https://second.test.local', { products: true, prices: true });
    expect(second.replaces).toEqual({ name: null, url: 'https://first.test.local' });
    expect(await counts(first.connectionId)).toEqual({ products: 0, removed: 0, cursors: 0, jobs: 0, links: 0, signed_in: 0 });
    expect(await q(`SELECT id, store_id, permissions FROM public.commerce_connections WHERE workspace_id = $1`, [ws]))
      .toEqual([{ id: second.connectionId, store_id: 'https://second.test.local', permissions: { products: true, prices: true } }]);
  });

  it('a disconnect deletes the copy and the key, and the same store finds its permissions again', async () => {
    const [{ id }] = await q(`SELECT id FROM public.commerce_connections WHERE workspace_id = $1`, [ws]);
    const connection = String(id);
    await use(connection);
    await lifecycle.updateConnectionPermissions(config, ws, connection, owner, { stock: false });
    await lifecycle.disconnectConnection(config, ws, connection, owner);
    expect(await counts(connection)).toEqual({ products: 0, removed: 0, cursors: 0, jobs: 0, links: 1, signed_in: 0 });
    expect(await q(`SELECT 1 FROM public.plugin_secrets`)).toEqual([]);

    const again = await connect('https://second.test.local', { products: true, stock: true });
    expect(again.connectionId).toBe(connection);
    expect(await q(`SELECT health, revoked_at, permissions FROM public.commerce_connections WHERE id = $1`, [connection]))
      .toEqual([{ health: 'reconnecting', revoked_at: null, permissions: { products: true, prices: true, stock: false } }]);
  });

  it('a check writes its answer down, unless the store was given another key meanwhile', async () => {
    const [{ id }] = await q(`SELECT id FROM public.commerce_connections WHERE workspace_id = $1`, [ws]);
    const connection = String(id);
    const state = async () => (await q(`SELECT health, last_error_code FROM public.commerce_connections WHERE id = $1`, [connection]))[0];
    const refused = { health: 'authentication_error', error: 'commerce_permission_denied' };
    let meanwhile = async () => {};
    vi.stubGlobal('fetch', async () => {
      await meanwhile();
      return new Response(JSON.stringify(refusalOf.woocommerce(401, 'bad_signature')), { status: 401, headers: { 'content-type': 'application/json' } });
    });
    try {
      meanwhile = async () => { await connect('https://second.test.local'); };
      expect(await pairing.runCapabilityHandshake(config, connection)).toEqual(refused);
      expect(await state()).toEqual({ health: 'reconnecting', last_error_code: null });

      meanwhile = async () => {};
      expect(await pairing.runCapabilityHandshake(config, connection)).toEqual(refused);
      expect(await state()).toEqual({ health: refused.health, last_error_code: refused.error });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the hourly clean-up takes what is left of a disconnected store, and nothing of a connected one', async () => {
    const [{ id }] = await q(`SELECT id FROM public.commerce_connections WHERE workspace_id = $1`, [ws]);
    const connected = String(id);
    const [installation] = await q(
      `INSERT INTO public.workspace_plugin_installations (workspace_id, plugin_id, instance_key, status) VALUES ($1, 'woocommerce', 'left', 'uninstalled') RETURNING id`, [ws]);
    const [left] = await q(
      `INSERT INTO public.commerce_connections (workspace_id, installation_id, store_id, approved_origin, health, revoked_at)
       VALUES ($1, $2, 'https://left.test.local', 'https://left.test.local', 'disconnected', now()) RETURNING id`, [ws, installation.id]);
    const gone = String(left.id);
    for (const connection of [connected, gone]) {
      await q(
        `WITH product AS (
           INSERT INTO public.commerce_products (workspace_id, connection_id, external_id, title, currency, entity_version, created_at)
           VALUES ($1, $2, '9', 'Chair', 'USD', '1', now() - interval '1 day') RETURNING id)
         INSERT INTO public.commerce_product_variants (workspace_id, connection_id, product_id, external_id, currency, entity_version)
         SELECT $1, $2, id, '91', 'USD', '1' FROM product`, [ws, connection]);
    }
    const kept = async () => q(
      `SELECT p.connection_id, count(DISTINCT p.id)::int AS products, count(v.id)::int AS variants
       FROM public.commerce_products p JOIN public.commerce_product_variants v ON v.product_id = p.id
       WHERE p.connection_id = ANY($1) GROUP BY 1`, [[connected, gone]]);

    // Disconnected this minute: its own clean-up may still be at work.
    expect(await sync.pruneLeftProducts(config)).toBe(0);
    await q(`UPDATE public.commerce_connections SET revoked_at = now() - interval '1 hour' WHERE id = $1`, [gone]);
    expect(await sync.pruneLeftProducts(config)).toBe(1);
    expect(await kept()).toEqual([{ connection_id: connected, products: 1, variants: 1 }]);
    expect(await sync.pruneLeftProducts(config)).toBe(0);
  });
});
