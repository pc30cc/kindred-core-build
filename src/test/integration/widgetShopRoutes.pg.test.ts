// @vitest-environment node
/**
 * Shopping in the chat (docs/visitor-widget/P4.md §4, §6) through the real
 * routes and the real AI engine, on a database built by the whole chain: which
 * products and coupon a reply names, the product of the page, what the cards
 * say now, who gets an authorization for the cart, the coupons of the panel,
 * the operator's coupon, and every part switched off.
 *
 * The stores are scripted (WooCommerce and OpenCart connectors); the only model
 * is the fake AI Runtime. The visitor is a signed one, the owner has a session.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import type { CommerceProduct, DirectProductDetail } from '../../../shared/commerce/types';
import { isAgentReply } from '../../../e2e/harness/fakeAiRuntime';
import { createTranslationPgWorld, type Row, type TranslationPgWorld } from './translationPgWorld';

const store = vi.hoisted(() => ({ woo: new Map<string, unknown>(), open: new Map<string, unknown>(), down: false, reads: [] as string[] }));
vi.mock('../../../server/services/commerce/connectors/registry.js', async (original) => {
  const { CommerceError } = await import('../../../shared/commerce/types.js');
  const read = (op: string, ids: string[]) => {
    store.reads.push(`${op}:${ids.join(',')}`);
    if (store.down) throw new CommerceError('commerce_live_unavailable', 'down');
  };
  return {
    ...(await original<object>()),
    resolveConnector: (provider: string) => (provider === 'woocommerce'
      ? { providerType: 'woocommerce', async getProducts(_c: unknown, ids: string[], opts: { language?: string | null } = {}) { read('woo', ids); return ids.flatMap((id) => store.woo.get(`${id} ${opts.language}`) ?? store.woo.get(id) ?? []); } }
      : { providerType: 'opencart', searchStrategy: 'direct', async getProductDetails(_c: unknown, ids: string[], opts: { language?: string | null }) { read('open', ids); return { products: ids.flatMap((id) => store.open.get(`${id} ${opts.language}`) ?? store.open.get(id) ?? []), notFound: [], context: null }; } }),
  };
});

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const WOO = 'https://shop.example';
const OPEN = 'https://oc.example';
const SECRET = 'installation-secret-of-this-test-0123456789';
const usd = (amountMinor: string) => ({ amountMinor, currency: 'USD' });

const woo = (id: string, title: string, over: Partial<CommerceProduct> = {}): CommerceProduct => ({
  externalId: id, type: 'simple', sku: null, title, shortDescription: null, canonicalUrl: `${WOO}/product/p-${id}/`, imageUrl: 'https://cdn.example/p.jpg', currency: 'USD',
  regularPrice: usd('25.00'), salePrice: usd('19.90'), effectivePrice: usd('19.90'), priceHidden: false, stockState: 'in_stock', stockQuantity: 3, categories: [], tags: [], attributes: [], variants: [],
  isVirtual: false, isDownloadable: false, updatedAt: '2026-12-01T00:00:00Z', ...over,
});
const open = (id: string, name: string, over: Partial<DirectProductDetail> = {}): DirectProductDetail => ({
  externalId: id, name, model: null, manufacturer: null, url: `${OPEN}/index.php?route=product/product&product_id=${id}`, imageUrl: null,
  price: { amount: '500000', currency: 'IRT', formatted: '500,000 Toman', taxIncluded: true }, special: null, priceHidden: null, stock: { state: 'in_stock' }, rating: null, reviewCount: 0,
  hasOptions: false, description: '', minimum: 1, options: [], attributes: [], specialEnds: null, quantityDiscounts: [], ...over,
} as DirectProductDetail);

suite('shopping in the chat, by the routes (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let ws: string;
  let credential: (visitor: string) => string;
  let tokenOf: (origin: string) => string;
  let forget: () => void;
  let address = '45.33.41.1';
  const conn: Record<'woo' | 'open', { id: string; installation: string }> = {} as never;
  const q = (sql: string, params: unknown[] = []) => world.q(sql, params);

  const as = (visitor: string | null, origin = WOO) => ({
    id: visitor!,
    post(path: string, body: Row) {
      const r = request(world.app).post(`/api/widget${path}`).set('Origin', origin).set('X-Widget-Token', tokenOf(origin)).set('X-Forwarded-For', address);
      return (visitor ? r.set('x-widget-visitor', credential(visitor)) : r).send({ workspace_id: ws, ...body });
    },
  });
  type Visitor = ReturnType<typeof as>;

  async function chatOf(visitor: string, channel: string | null = null): Promise<string> {
    const id = randomUUID();
    const [contact] = await q(`INSERT INTO public.contacts (workspace_id, name, metadata) VALUES ($1, 'Visitor', $2) RETURNING id`, [ws, JSON.stringify({ visitor_id: visitor })]);
    await q(`INSERT INTO public.conversations (id, workspace_id, status, contact_id, metadata) VALUES ($1, $2, 'open', $3, $4)`,
      [id, ws, contact.id, JSON.stringify({ visitor_id: visitor, ...(channel ? { channel } : {}) })]);
    return id;
  }
  const message = async (conversation: string, metadata: Row) => (await q(
    `INSERT INTO public.conversation_messages (conversation_id, sender_type, body, metadata) VALUES ($1, 'ai', 'Look at this', $2) RETURNING id`, [conversation, JSON.stringify(metadata)]))[0].id as string;
  const naming = (ids: string[], over: Row = {}): Row => ({ shop: { v: 1, products: { connection_id: conn.woo.id, items: ids.map((id) => ({ id, name: `P${id}` })) } }, ...over });
  const set = async (patch: Row) => {
    for (const [column, value] of Object.entries(patch)) await q(`UPDATE public.widget_settings SET ${column} = $2 WHERE workspace_id = $1`, [ws, value]);
    forget();
  };
  const permissions = async (over: Row = {}) => {
    await q(`UPDATE public.commerce_connections SET permissions = $2, capabilities = $3, health = 'connected' WHERE workspace_id = $1`,
      [ws, JSON.stringify({ products: true, prices: true, stock: true, ...over }), JSON.stringify(['store.read', 'products.read', 'search.direct', 'cart.v1'])]);
    forget();
  };
  async function withoutPlan(run: () => Promise<void>, entitlements: Row = {}) {
    const config = world.config as { selfHostBillingUnlimited: boolean };
    const billed = (on: boolean) => { process.env.SELF_HOST_BILLING_MODE = on ? 'plans' : 'unlimited'; config.selfHostBillingUnlimited = !on; forget(); };
    const [plan] = await q(`INSERT INTO public.billing_plans (name, slug, prices, limits, is_active, entitlements) VALUES ('P', $1, '{}', '{}', true, $2) RETURNING id`, [`p-${randomUUID()}`, JSON.stringify(entitlements)]);
    await q(`INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, current_period_start, current_period_end)
      VALUES ($1, $2, 'active', now() - interval '1 day', now() + interval '29 days') ON CONFLICT (workspace_id) DO UPDATE SET plan_id = excluded.plan_id, status = 'active'`, [ws, plan.id]);
    billed(true);
    try { await run(); } finally { billed(false); }
  }
  const coupons = (path = '') => `/api/widget-coupons/${ws}${path}`;
  const INPUT = { code: 'SPRING20', title: 'Twenty percent off', terms: 'Not on sale items', success: '', store_origin: null, starts_at: null, ends_at: null, enabled: true };
  const newCoupon = async (over: Row = {}): Promise<Row> => {
    const made = await world.post(coupons(), { ...INPUT, ...over });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.coupon;
  };

  beforeAll(async () => {
    process.env.PLUGIN_SECRETS_MASTER_KEY = 'a'.repeat(64);
    world = await createTranslationPgWorld(DSN!, 'widget_shop_routes');
    ws = world.ws;
    world.app.use('/api/widget', (await import('../../../server/routes/widget.js')).widgetRouter);
    world.app.use('/api/widget-coupons', (await import('../../../server/routes/widgetCoupons.js')).widgetCouponsRouter);
    const { createSessionToken } = await import('../../../server/services/widget/security.js');
    const { issueVisitorCredential } = await import('../../../server/services/widget/visitorIdentity.js');
    tokenOf = (origin) => createSessionToken(ws, origin);
    credential = (v) => issueVisitorCredential({ v, w: ws, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
    const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
    const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
    const { invalidateLocal } = await import('../../../server/lib/cacheBus.js');
    const { __resetShopCardsForTests } = await import('../../../server/services/widget/shop/cards.js');
    const { publicCache } = await import('../../../server/services/commerce/liveGuard.js');
    forget = () => { invalidateLocal(['all']); __resetWidgetConfigCachesForTests(); clearEntitlementCache(); __resetShopCardsForTests(); publicCache.clear(); };
    const { storeInstallationSecret } = await import('../../../server/services/commerce/credentials.js');
    for (const [key, provider, origin] of [['woo', 'woocommerce', WOO], ['open', 'opencart', OPEN]] as const) {
      const [installation] = await q(`INSERT INTO public.workspace_plugin_installations (workspace_id, plugin_id, status) VALUES ($1, $2, 'installed') RETURNING id`, [ws, provider]);
      const [row] = await q(`INSERT INTO public.commerce_connections (workspace_id, installation_id, provider_type, store_id, approved_origin, external_store_id, catalog_ready, health)
        VALUES ($1, $2, $3, $4, $4, $5, true, 'connected') RETURNING id`, [ws, installation.id, provider, origin, key === 'open' ? '2' : null]);
      conn[key] = { id: row.id as string, installation: installation.id as string };
      await storeInstallationSecret(world.config, installation.id as string, SECRET);
    }
    for (const [id, title] of [['11', 'Nova 12 Headphones'], ['12', 'Aurora Lamp']]) {
      await q(`INSERT INTO public.commerce_products (workspace_id, connection_id, external_id, title, canonical_url, currency, regular_price_minor, effective_price_minor, stock_state, product_type, entity_version)
        VALUES ($1, $2, $3, $4, $5, 'USD', 25, 20, 'in_stock', 'simple', '1')`, [ws, conn.woo.id, id, title, `${WOO}/product/p-${id}/`]);
    }
    await q(`UPDATE public.widget_settings SET chat_enabled = true, locale = 'en' WHERE workspace_id = $1`, [ws]);
    await q(`INSERT INTO public.widget_prechat_settings (workspace_id, require_email) VALUES ($1, false) ON CONFLICT (workspace_id) DO UPDATE SET require_email = false`, [ws]);
    await q(`INSERT INTO public.ai_agent_settings (workspace_id, enabled, mode, agent_name, answer_only_from_kb, handoff_when_no_kb_match, handoff_on_low_confidence)
      VALUES ($1, true, 'auto_reply_always', 'Aria', false, false, false) ON CONFLICT (workspace_id) DO UPDATE SET enabled = true, mode = 'auto_reply_always', answer_only_from_kb = false,
      handoff_when_no_kb_match = false, handoff_on_low_confidence = false`, [ws]);
  }, 600_000);
  afterAll(async () => { await world?.close(); });
  let tests = 0;
  beforeEach(async () => {
    address = `45.33.41.${++tests}`;
    Object.assign(store, { down: false, reads: [] });
    store.woo = new Map([['11', woo('11', 'Nova 12 Headphones')], ['12', woo('12', 'Aurora Lamp', { stockState: 'out_of_stock' })]]);
    store.open = new Map([['7', open('7', 'Copper Kettle')]]);
    world.ai.reset();
    await q(`DELETE FROM public.workspace_coupons WHERE workspace_id = $1`, [ws]);
    await permissions();
    await set({ shop_cards_enabled: true, shop_cart_enabled: true, shop_coupons_enabled: true, chat_enabled: true });
  });

  describe('the cards of a message', () => {
    const ask = (visit: Visitor, conversation: string, id: string, over: Row = {}) => visit.post('/shop/products', { conversation_id: conversation, message_id: id, locale: 'en', ...over });

    it('are what the store says now, in the order of the message', async () => {
      const visit = as(randomUUID());
      const chat = await chatOf(visit.id);
      const id = await message(chat, naming(['12', '11', '99']));
      const res = await ask(visit, chat, id);
      expect([res.status, res.headers['cache-control']]).toEqual([200, 'no-store']);
      expect(res.body).toEqual({ cart: true, products: [
        { id: '12', name: 'Aurora Lamp', image: 'https://cdn.example/p.jpg', url: `${WOO}/product/p-12/`, price: { amount: '19.90', currency: 'USD', text: '$19.90' }, was: { amount: '25.00', currency: 'USD', text: '$25.00' }, stock: 'out_of_stock' },
        { id: '11', name: 'Nova 12 Headphones', image: 'https://cdn.example/p.jpg', url: `${WOO}/product/p-11/`, price: { amount: '19.90', currency: 'USD', text: '$19.90' }, was: { amount: '25.00', currency: 'USD', text: '$25.00' }, stock: 'in_stock' },
      ] });
      // Asked again within a minute: the store is not.
      await ask(visit, chat, id);
      expect(store.reads).toEqual(['woo:11,12,99']);
    });

    it('name a product in the language the widget is read in, where the store has it', async () => {
      const visit = as(randomUUID());
      const chat = await chatOf(visit.id);
      store.woo.set('11 de', woo('11', 'Nova 12 Kopfhörer'));
      store.open.set('7 de', open('7', 'Kupferkessel'));
      const kettle = { shop: { v: 1, products: { connection_id: conn.open.id, items: [{ id: '7', name: 'Copper Kettle' }] } } };
      for (const [metadata, own, german] of [[naming(['11']), 'Nova 12 Headphones', 'Nova 12 Kopfhörer'], [kettle, 'Copper Kettle', 'Kupferkessel']] as const) {
        const id = await message(chat, metadata);
        const says = async (locale: string) => (await ask(visit, chat, id, { locale })).body.products.map((p: { name: string }) => p.name);
        // The second visitor of each language is answered from what was read for the first.
        for (const locale of ['de', 'en', 'de', 'en']) expect(await says(locale)).toEqual([locale === 'de' ? german : own]);
      }
      expect(store.reads).toEqual(['woo:11', 'woo:11', 'open:7', 'open:7']);
    });

    it('never tell a price or a stock the workspace keeps, not even from what was read before', async () => {
      const visit = as(randomUUID());
      const chat = await chatOf(visit.id);
      const id = await message(chat, naming(['11']));
      expect((await ask(visit, chat, id)).body.products[0].price).toBeTruthy();
      await q(`UPDATE public.commerce_connections SET permissions = $2 WHERE id = $1`, [conn.woo.id, JSON.stringify({ products: true, prices: false, stock: false })]);
      const res = await ask(visit, chat, id);
      expect(res.body).toEqual({ cart: false, products: [{ id: '11', name: 'Nova 12 Headphones', image: 'https://cdn.example/p.jpg', url: `${WOO}/product/p-11/` }] });
      expect(JSON.stringify(res.body)).not.toMatch(/19|25\.00|stock/);
      await q(`UPDATE public.commerce_connections SET permissions = '{"products": false}' WHERE id = $1`, [conn.woo.id]);
      expect((await ask(visit, chat, id)).body).toEqual({ products: [], cart: false });
    });

    it('a price the shop hides from visitors is on no card, nor one of a plugin that cannot say whether it does', async () => {
      const visit = as(randomUUID());
      const chat = await chatOf(visit.id);
      const id = await message(chat, naming(['11', '12']));
      store.woo.set('11', woo('11', 'Nova 12 Headphones', { priceHidden: true }));
      store.woo.set('12', woo('12', 'Aurora Lamp', { priceHidden: undefined }));
      const res = await ask(visit, chat, id);
      expect(res.body.products).toEqual(['11', '12'].map((p) => ({ id: p, name: expect.any(String), image: 'https://cdn.example/p.jpg', url: `${WOO}/product/p-${p}/`, stock: 'in_stock' })));
      expect(JSON.stringify(res.body)).not.toMatch(/19\.90|25\.00/);
    });

    it('"from" is of all variations, not only of the fifty the store lists', async () => {
      const visit = as(randomUUID());
      const chat = await chatOf(visit.id);
      const id = await message(chat, naming(['11', '12']));
      const variants = (n: number) => Array.from({ length: n }, (_, i) => ({ externalId: `${200 + i}`, sku: null, attributes: { Size: `${i}` }, regularPrice: usd('30.00'), salePrice: null, effectivePrice: usd('19.90'), stockState: 'in_stock' as const, stockQuantity: null, imageUrl: null, updatedAt: '' }));
      const range = (max: string) => ({ min: usd('19.90'), max: usd(max), regular: usd('22.00') });
      store.woo.set('11', woo('11', 'Nova', { type: 'variable', variants: variants(50), priceRange: range('89.00') }));
      store.woo.set('12', woo('12', 'Aurora', { type: 'variable', variants: variants(50), priceRange: range('19.90') }));
      const [more, same] = (await ask(visit, chat, id)).body.products;
      expect(more).toMatchObject({ price: { amount: '19.90' }, was: { amount: '22.00' }, from: true });
      expect(same).not.toHaveProperty('from');
      forget();
      // Without the range, a full list is not known to be all of them.
      store.woo.set('11', woo('11', 'Nova', { type: 'variable', variants: variants(50) }));
      store.woo.set('12', woo('12', 'Aurora', { type: 'variable', variants: variants(49) }));
      const [full, short] = (await ask(visit, chat, id)).body.products;
      expect([full.from, short.from]).toEqual([true, undefined]);
    });

    it('are only for the visitor of that conversation, and only of a message they may read', async () => {
      const visit = as(randomUUID());
      const chat = await chatOf(visit.id);
      const id = await message(chat, naming(['11']));
      const elsewhere = await chatOf(visit.id);
      expect((await ask(as(randomUUID()), chat, id)).status).toBe(404);
      expect((await ask(as(null), chat, id)).body).toEqual({ error: 'visitor_unknown' });
      expect((await ask(visit, elsewhere, id)).status).toBe(404);
      expect((await ask(visit, chat, await message(chat, {}))).status).toBe(404);
      expect((await ask(visit, chat, await message(chat, naming(['11'], { internal: true, visibility: 'internal' })))).status).toBe(404);
      expect((await ask(visit, chat, 'x')).status).toBe(400);
      expect(store.reads).toEqual([]);
    });

    it('a store that does not answer is said so, and asked again later; one that was cut off shows nothing', async () => {
      const visit = as(randomUUID());
      const chat = await chatOf(visit.id);
      const id = await message(chat, naming(['11']));
      store.down = true;
      const res = await ask(visit, chat, id);
      expect([res.status, res.body]).toEqual([503, { error: 'store_unavailable', retryable: true }]);
      store.down = false;
      expect((await ask(visit, chat, id)).body.products).toHaveLength(1);
      await q(`UPDATE public.commerce_connections SET health = 'stale_origin' WHERE id = $1`, [conn.woo.id]);
      expect((await ask(visit, chat, id)).body).toEqual({ products: [], cart: false });
    });

    it('nothing while the switch or the plan has none', async () => {
      const visit = as(randomUUID());
      const chat = await chatOf(visit.id);
      const id = await message(chat, naming(['11']));
      await set({ shop_cards_enabled: false });
      expect((await ask(visit, chat, id)).body).toEqual({ products: [], cart: false });
      await set({ shop_cards_enabled: true });
      await withoutPlan(async () => { expect((await ask(visit, chat, id)).body).toEqual({ products: [], cart: false }); }, { chat: true, commerce: true, commerce_catalog: true });
      expect(store.reads).toEqual([]);
    });
  });

  describe('the cart', () => {
    const authorize = (visit: Visitor, conversation: string, id: string, product = '11') => visit.post('/shop/cart/authorize', { conversation_id: conversation, message_id: id, product_id: product });

    it('is authorized for one named product on the store’s own page, with nothing of the visitor in it', async () => {
      const visit = as(randomUUID());
      const chat = await chatOf(visit.id);
      const id = await message(chat, naming(['11']));
      const res = await authorize(visit, chat, id);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const [body, signature] = res.body.authorization.split('.');
      expect(signature).toBe(createHmac('sha256', SECRET).update(`shop-cart/1\n${body}`).digest('base64url'));
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      expect(payload).toEqual({ v: 1, iid: conn.woo.installation, cid: conn.woo.id, st: '', org: WOO, pid: '11', iat: expect.any(Number), exp: payload.iat + 120, n: expect.stringMatching(/^[0-9a-f]{32}$/) });
      expect(JSON.stringify(res.body) + JSON.stringify(payload)).not.toContain(SECRET);
      expect(JSON.stringify(payload)).not.toContain(visit.id);
    });

    it('is refused for a product the message does not name, on another page, without the plugin’s word, the switch or the plan', async () => {
      const visitor = randomUUID();
      const visit = as(visitor);
      const chat = await chatOf(visitor);
      const id = await message(chat, naming(['11']));
      const refused = async (by = visit, product = '11') => { const res = await authorize(by, chat, id, product); expect([res.status, res.body]).toEqual([403, { error: 'cart_unavailable', code: 'cart_unavailable' }]); };
      await refused(visit, '12');
      await refused(as(visitor, 'https://blog.example'));
      await permissions({ prices: false });
      await refused();
      await permissions();
      await q(`UPDATE public.commerce_connections SET capabilities = '["store.read","products.read"]' WHERE id = $1`, [conn.woo.id]);
      await refused();
      await permissions();
      // The switch counts at once: no cache is dropped here.
      await q(`UPDATE public.widget_settings SET shop_cart_enabled = false WHERE workspace_id = $1`, [ws]);
      await refused();
      await set({ shop_cart_enabled: true });
      await withoutPlan(() => refused(), { chat: true, commerce: true, commerce_catalog: true, widget_product_cards: true });
      expect((await authorize(as(randomUUID()), chat, id)).status).toBe(404);
      expect((await authorize(visit, chat, id)).status).toBe(200);
    });

    it('an OpenCart store’s authorization names its store', async () => {
      const visit = as(randomUUID(), OPEN);
      const chat = await chatOf(visit.id);
      const id = await message(chat, { shop: { v: 1, products: { connection_id: conn.open.id, items: [{ id: '7', name: 'Copper Kettle' }] } } });
      const cards = await visit.post('/shop/products', { conversation_id: chat, message_id: id, locale: 'fa' });
      expect(cards.body).toMatchObject({ cart: true, products: [{ id: '7', price: { amount: '500000', currency: 'IRT', text: '500,000 Toman' } }] });
      const res = await visit.post('/shop/cart/authorize', { conversation_id: chat, message_id: id, product_id: '7' });
      expect(JSON.parse(Buffer.from(res.body.authorization.split('.')[0], 'base64url').toString('utf8'))).toMatchObject({ st: '2', org: OPEN, pid: '7' });
    });
  });

  describe('coupons', () => {
    it('are written, changed over the version that was seen, and deleted; no code reaches the audit log', async () => {
      const made = await newCoupon();
      expect(made).toMatchObject({ ...INPUT, version: 1 });
      const changed = await world.send('patch', coupons(`/${made.id}`), { version: 1, code: 'SPRING30' });
      expect([changed.status, changed.body.coupon]).toMatchObject([200, { code: 'SPRING30', version: 2, title: INPUT.title }]);
      const late = await world.send('patch', coupons(`/${made.id}`), { version: 1, title: 'Old' });
      expect([late.status, late.body]).toMatchObject([409, { error: 'version_conflict', coupon: { version: 2, title: INPUT.title } }]);
      expect((await world.get(coupons())).body).toEqual({ allowed: true, coupons: [changed.body.coupon], stores: expect.arrayContaining([{ origin: WOO, name: 'shop.example' }, { origin: OPEN, name: 'oc.example' }]) });
      expect((await world.send('delete', coupons(`/${made.id}`), {})).status).toBe(204);
      expect((await world.send('delete', coupons(`/${made.id}`), {})).status).toBe(404);
      const audit = await q(`SELECT action, old_value, new_value FROM public.audit_logs WHERE entity_type = 'widget_coupon' ORDER BY created_at`);
      expect(audit.map((a) => a.action)).toEqual(['widget_coupon.created', 'widget_coupon.updated', 'widget_coupon.deleted']);
      expect(audit[1].new_value).toMatchObject({ code_changed: true });
      expect(JSON.stringify(audit)).not.toMatch(/SPRING/);
    });

    it('refuse what is none, a store that is not connected, and the fifty-first', async () => {
      const bad = async (over: Row, field: string, problem: string) => {
        const res = await world.post(coupons(), { ...INPUT, ...over });
        expect([res.status, res.body]).toEqual([400, { error: 'invalid_coupon', field, problem }]);
      };
      await bad({ code: '<b>' }, 'code', 'invalid');
      await bad({ title: '' }, 'title', 'required');
      await bad({ store_origin: 'https://else.example' }, 'store_origin', 'invalid');
      await bad({ starts_at: '2027-01-02T00:00:00Z', ends_at: '2027-01-01T00:00:00Z' }, 'ends_at', 'dates_order');
      await q(`INSERT INTO public.workspace_coupons (workspace_id, code, title) SELECT $1, 'C' || g, 'T' FROM generate_series(1, 50) g`, [ws]);
      const res = await world.post(coupons(), INPUT);
      expect([res.status, res.body]).toEqual([409, { error: 'coupon_limit' }]);
    });

    it('without the plan none is made or turned on; one can still be changed, turned off and deleted', async () => {
      const [on, off] = [await newCoupon(), await newCoupon({ enabled: false })];
      await withoutPlan(async () => {
        expect((await world.post(coupons(), INPUT)).body).toEqual({ error: 'plan_upgrade_required', denied: ['widget_coupons'] });
        expect((await world.send('patch', coupons(`/${off.id}`), { version: 1, enabled: true })).status).toBe(403);
        expect((await world.get(coupons())).body).toMatchObject({ allowed: false, coupons: [{}, {}] });
        expect((await world.get(coupons('/sendable'))).body).toEqual({ coupons: [] });
        expect((await world.send('patch', coupons(`/${on.id}`), { version: 1, enabled: false })).status).toBe(200);
        expect((await world.send('delete', coupons(`/${off.id}`), {})).status).toBe(204);
      }, { chat: true });
    });

    it('are the owner’s and the admins’; an agent sees only what can be sent, a stranger nothing', async () => {
      await newCoupon();
      await newCoupon({ code: 'LATER', starts_at: '2099-01-01T00:00:00Z' });
      const { createSession } = await import('../../../server/services/auth/sessions.js');
      const login = async (role: string | null) => {
        const id = randomUUID();
        await q(`INSERT INTO auth.users (id, email) VALUES ($1, $2)`, [id, `${id}@example.test`]);
        await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, `${id}@example.test`]);
        if (role) await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)`, [ws, id, role]);
        const { token } = await createSession(world.config as never, { userId: id, email: `${id}@example.test` });
        return (path = '') => request(world.app).get(coupons(path)).set('Authorization', `Bearer ${token}`);
      };
      const [agent, stranger] = [await login('agent'), await login(null)];
      expect((await agent()).status).toBe(403);
      expect((await agent('/sendable')).body.coupons).toMatchObject([{ code: 'SPRING20', title: INPUT.title }]);
      expect((await stranger('/sendable')).status).toBe(403);
      expect((await world.send('patch', `/api/widget-coupons/${randomUUID()}/${randomUUID()}`, { version: 1 })).status).toBe(403);
    });
  });

  describe('the coupon of a message', () => {
    const read = (visit: Visitor, conversation: string, id: string) => visit.post('/shop/coupon', { conversation_id: conversation, message_id: id, language: 'en' });

    it('is sent by an operator as words without the code, and its visitor reads the code while it is on', async () => {
      const visit = as(randomUUID());
      const chat = await chatOf(visit.id);
      const made = await newCoupon({ success: 'Paste it at checkout' });
      const sent = await world.post('/api/conversations/send-message', { workspace_id: ws, conversation_id: chat, coupon_id: made.id });
      expect(sent.status, JSON.stringify(sent.body)).toBe(200);
      const [row] = await q(`SELECT id, body, metadata FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'agent'`, [chat]);
      expect((row.metadata as Row).shop).toEqual({ v: 1, coupon: { id: made.id } });
      expect(row.body).toContain(INPUT.title);
      expect(JSON.stringify(row) + JSON.stringify(sent.body)).not.toContain('SPRING20');

      const now = await read(visit, chat, row.id as string);
      expect([now.headers['cache-control'], now.body]).toEqual(['no-store', { state: 'on', code: 'SPRING20', title: INPUT.title, terms: INPUT.terms, success: 'Paste it at checkout', ends_at: null }]);
      expect((await read(as(randomUUID()), chat, row.id as string)).status).toBe(404);

      // At another of the workspace's stores: where it is good, no code.
      await q(`UPDATE public.workspace_coupons SET store_origin = $2 WHERE id = $1`, [made.id, OPEN]);
      expect((await read(visit, chat, row.id as string)).body).toEqual({ state: 'elsewhere', store: 'oc.example' });
      expect((await world.get(coupons('/sendable'))).body.coupons).toMatchObject([{ id: made.id, store: 'oc.example' }]);
      await q(`UPDATE public.workspace_coupons SET store_origin = NULL WHERE id = $1`, [made.id]);

      // Ended, turned off, deleted, and that at another store: one answer, no code.
      const ended = async () => { const res = await read(visit, chat, row.id as string); expect([res.status, res.body]).toEqual([200, { state: 'ended' }]); };
      for (const [column, value] of [['ends_at', '2026-01-01T00:00:00Z'], ['enabled', false]] as const) {
        const [before] = await q(`SELECT ${column} AS v FROM public.workspace_coupons WHERE id = $1`, [made.id]);
        await q(`UPDATE public.workspace_coupons SET ${column} = $2 WHERE id = $1`, [made.id, value]);
        await ended();
        await q(`UPDATE public.workspace_coupons SET ${column} = $2 WHERE id = $1`, [made.id, before.v]);
      }
      expect((await read(visit, chat, row.id as string)).body.state).toBe('on');
      await set({ shop_coupons_enabled: false });
      await ended();
      await set({ shop_coupons_enabled: true });
      await q(`DELETE FROM public.workspace_coupons WHERE id = $1`, [made.id]);
      await ended();
    });

    it('reads in the visitor’s language once its translation is published, the code as it is', async () => {
      const visit = as(randomUUID());
      const chat = await chatOf(visit.id);
      const made = await newCoupon();
      const { sourceHash } = await import('../../../server/services/contentTranslation/hash.js');
      await q(`INSERT INTO public.workspace_content_translations (workspace_id, kind, item_id, field, language, published_text, published_origin, published_source_hash, published_at)
        VALUES ($1, 'shop_coupon', $2, 'title', 'tr', 'Yüzde yirmi indirim', 'manual', $3, now())`, [ws, made.id, sourceHash(INPUT.title)]);
      await q(`INSERT INTO public.widget_edition_settings (edition, visitor_languages) SELECT e, '{"enabled":["en","tr"],"fallback":null}'::jsonb FROM unnest(ARRAY['iran', 'international']) e
        ON CONFLICT (edition) DO UPDATE SET visitor_languages = excluded.visitor_languages`);
      forget();
      const id = await message(chat, { shop: { v: 1, coupon: { id: made.id } } });
      const inTurkish = await visit.post('/shop/coupon', { conversation_id: chat, message_id: id, language: 'tr' });
      expect(inTurkish.body).toMatchObject({ state: 'on', code: 'SPRING20', title: 'Yüzde yirmi indirim', terms: INPUT.terms });
      expect((await read(visit, chat, id)).body.title).toBe(INPUT.title);
      // The operator's words follow the visitor's language too.
      await q(`INSERT INTO public.conversation_translation_settings (conversation_id, workspace_id, enabled, visitor_language, created_by, updated_by) VALUES ($1, $2, false, 'tr', $3, $3)`, [chat, ws, world.owner]);
      expect((await world.post('/api/conversations/send-message', { workspace_id: ws, conversation_id: chat, coupon_id: made.id })).status).toBe(200);
      expect((await q(`SELECT body FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'agent'`, [chat]))[0].body).toContain('Yüzde yirmi indirim');
    });

    it('goes into a visitor’s export as the message that named it, without its code', async () => {
      const visit = as(randomUUID());
      const chat = await chatOf(visit.id);
      const made = await newCoupon();
      expect((await world.post('/api/conversations/send-message', { workspace_id: ws, conversation_id: chat, coupon_id: made.id })).status).toBe(200);
      const [{ contact_id: contact }] = await q(`SELECT contact_id FROM public.conversations WHERE id = $1`, [chat]);
      const { buildExportZip } = await import('../../../server/services/privacy/exporter.js');
      const out = await buildExportZip(world.config, { id: randomUUID(), workspace_id: ws, subject_type: 'contact', subject_id: contact, scope: {}, resolved_identity: { contact_ids: [contact], visitor_ids: [visit.id], emails: [] } } as never);
      const text = out.buffer.toString('utf8'); // store-only: the files stand in it as they are
      expect(text).toContain(INPUT.title);
      expect(text).not.toContain('SPRING20');
    });

    it('thirty authorizations a minute from one visitor', async () => {
      const visit = as(randomUUID());
      const asked = { conversation_id: randomUUID(), message_id: randomUUID(), product_id: '11' };
      const seen = [];
      for (let i = 0; i < 31; i += 1) seen.push((await visit.post('/shop/cart/authorize', asked)).status);
      expect([new Set(seen.slice(0, 30)), seen[30]]).toEqual([new Set([404]), 429]);
    });

    it('is not sent when it is not on, is not theirs, on another channel or with anything beside it', async () => {
      const chat = await chatOf(randomUUID());
      const made = await newCoupon({ enabled: false });
      const send = (body: Row, conversation = chat) => world.post('/api/conversations/send-message', { workspace_id: ws, conversation_id: conversation, ...body });
      expect((await send({ coupon_id: made.id })).body).toMatchObject({ error: 'coupon_not_active' });
      expect((await send({ coupon_id: randomUUID() })).status).toBe(404);
      expect((await send({ coupon_id: made.id, body: 'Hi' })).status).toBe(400);
      expect((await send({ coupon_id: made.id }, await chatOf(randomUUID(), 'telegram'))).body).toMatchObject({ error: 'coupon_widget_only' });
      await withoutPlan(async () => { expect((await send({ coupon_id: made.id })).body).toMatchObject({ error: 'plan_upgrade_required' }); }, { chat: true, inbox: true });
      expect(await q(`SELECT 1 FROM public.conversation_messages WHERE conversation_id = $1`, [chat])).toEqual([]);
    });
  });

  describe('what the AI’s answer names', () => {
    const page = (origin: string, path: string, productId?: string) => ({ currentPageUrl: `${origin}${path}`, currentPageOrigin: origin, currentPagePath: path, currentPageTitle: 'P', source: 'widget', ...(productId ? { productId } : {}) });
    /** One turn: the visitor's words, the model's, and what was stored and asked. */
    async function turn(question: string, reply: string, over: { pageContext?: Row; channel?: string } = {}) {
      const chat = await chatOf(randomUUID(), over.channel ?? null);
      const id = await world.says(chat, question);
      world.ai.agent({ reply: () => reply });
      const before = world.ai.calls.length;
      const { maybeRunAiAssistantAfterVisitorMessage } = await import('../../../server/services/ai-agent/engine.js');
      const result = await maybeRunAiAssistantAfterVisitorMessage(world.config, { workspaceId: ws, conversationId: chat, visitorMessageId: id, question, pageContext: (over.pageContext ?? page(WOO, '/')) as never });
      const [row] = await q(`SELECT body, metadata FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'ai'`, [chat]);
      const prompt = world.ai.calls.slice(before).filter((c) => isAgentReply(c.request)).map((c) => `${c.request.systemPrompt}\n${c.request.prompt}`).join('\n');
      const runs = await q(`SELECT * FROM public.ai_agent_runs WHERE conversation_id = $1`, [chat]);
      expect(result, JSON.stringify(result)).toMatchObject({ action: 'replied' });
      return { body: row.body as string, shop: (row.metadata as Row).shop as Row | undefined, prompt, runs: JSON.stringify(runs) };
    }

    it('the product a search found and the answer says, not the one it leaves out', async () => {
      const said = await turn('Do you have Nova 12 headphones in stock?', 'Yes, the Nova 12 Headphones are in stock.');
      expect(said.shop).toEqual({ v: 1, products: { connection_id: conn.woo.id, items: [{ id: '11', name: 'Nova 12 Headphones' }] } });
      const silent = await turn('Do you have Nova 12 headphones in stock?', 'Which colour are you looking for?');
      expect(silent.shop).toBeUndefined();
      expect(said.prompt).not.toMatch(/product card|shop_cards/i);
    });

    it('nothing outside the widget, and nothing while the workspace has it off', async () => {
      expect((await turn('Do you have Nova 12 headphones in stock?', 'Yes, the Nova 12 Headphones are in stock.', { channel: 'telegram' })).shop).toBeUndefined();
      await set({ shop_cards_enabled: false, shop_coupons_enabled: false });
      const off = await turn('Do you have Nova 12 headphones in stock?', 'Yes, the Nova 12 Headphones are in stock.', { pageContext: page(WOO, '/product/p-12/', '12') });
      expect(off.shop).toBeUndefined();
      expect(off.prompt).not.toContain('page_product');
    });

    it('the product of the page, read from the store of that page (WooCommerce)', async () => {
      store.woo.set('12', woo('12', 'Aurora Lamp', { type: 'variable', variants: [
        { externalId: '121', sku: null, attributes: { Color: 'Red' }, regularPrice: usd('25.00'), salePrice: null, effectivePrice: usd('19.90'), stockState: 'out_of_stock', stockQuantity: 0, imageUrl: null, updatedAt: '' },
      ] }));
      const said = await turn('How much is this?', 'It is $19.90.', { pageContext: page(WOO, '/product/p-12/', '12') });
      expect(said.shop).toEqual({ v: 1, products: { connection_id: conn.woo.id, items: [{ id: '12', name: 'Aurora Lamp' }] } });
      expect(said.prompt).toContain('commerce.page_product: external_id=12, name=Aurora Lamp');
      expect(said.prompt).toContain('Color Red | out_of_stock | 19.90');
      expect(store.reads).toEqual(['woo:12']);
    });

    it('the product of the page answers for a page nothing is indexed of', async () => {
      const said = await turn('What is this page about?', 'This is the Aurora Lamp.', { pageContext: page(WOO, '/product/p-12/', '12') });
      expect(said.body).toBe('This is the Aurora Lamp.');
      expect(said.shop).toMatchObject({ products: { items: [{ id: '12' }] } });
    });

    it('the product of an OpenCart page, by the same way', async () => {
      const said = await turn('Is this in stock?', 'Yes, it is.', { pageContext: page(OPEN, '/index.php', '7') });
      expect(said.shop).toEqual({ v: 1, products: { connection_id: conn.open.id, items: [{ id: '7', name: 'Copper Kettle' }] } });
      expect(said.prompt).toContain('500,000 Toman');
    });

    it('an id the store does not know, or of a page of no store, is dropped without a word', async () => {
      const unknown = await turn('How much is this?', 'Which product do you mean?', { pageContext: page(WOO, '/x', '404') });
      expect([unknown.shop, unknown.prompt.includes('commerce.')]).toEqual([undefined, unknown.prompt.includes('named commerce.')]);
      expect(unknown.prompt).not.toMatch(/page_product|product_not_found/);
      store.reads.length = 0;
      expect((await turn('How much is this?', 'Which product do you mean?', { pageContext: page('https://blog.example', '/x', '11') })).shop).toBeUndefined();
      expect(store.reads).toEqual([]);
    });

    it('a hidden price reaches neither the model nor the message', async () => {
      await permissions({ prices: false, stock: false });
      const said = await turn('How much is this?', 'Please ask the shop.', { pageContext: page(WOO, '/product/p-12/', '12') });
      expect(said.prompt).toContain('page_product');
      expect(said.prompt).not.toMatch(/19\.90|25\.00|out_of_stock/);
    });

    it.each([[true, 'the_shop_does_not_show_it_to_visitors'], [undefined, 'page_product']] as const)('nor one the shop hides from visitors, or a plugin that cannot say whether it does (%s)', async (priceHidden, there) => {
      store.woo.set('12', woo('12', 'Aurora Lamp', { priceHidden, variants: [
        { externalId: '121', sku: null, attributes: { Color: 'Red' }, regularPrice: usd('25.00'), salePrice: null, effectivePrice: usd('19.90'), stockState: 'in_stock', stockQuantity: 1, imageUrl: null, updatedAt: '' },
      ] }));
      const said = await turn('How much is this?', 'Please ask the shop.', { pageContext: page(WOO, '/product/p-12/', '12') });
      expect(said.prompt).toContain(there);
      expect(said.prompt).not.toMatch(/19\.90|25\.00/);
    });

    it('OpenCart’s hidden price stays hidden the same way, and a WHMCS page has no product card', async () => {
      await permissions({ prices: false, stock: false });
      const said = await turn('How much is this?', 'Please ask the shop.', { pageContext: page(OPEN, '/index.php', '7') });
      expect(said.prompt).toContain('page_product');
      expect(said.prompt).not.toMatch(/500,?000|in_stock/);
      await permissions();
      await q(`UPDATE public.commerce_connections SET provider_type = 'whmcs' WHERE id = $1`, [conn.open.id]);
      store.reads.length = 0;
      try {
        const whmcs = await turn('How much is this?', 'Which product do you mean?', { pageContext: page(OPEN, '/cart.php', '7') });
        expect([whmcs.shop, whmcs.prompt.includes('page_product'), store.reads]).toEqual([undefined, false, []]);
      } finally { await q(`UPDATE public.commerce_connections SET provider_type = 'opencart' WHERE id = $1`, [conn.open.id]); }
    });

    it('a visitor handed to a person gets no card and no coupon beside the line', async () => {
      await newCoupon();
      const chat = await chatOf(randomUUID());
      const question = 'I want to talk to a human about a discount code for the Nova 12 headphones';
      const id = await world.says(chat, question);
      world.ai.agent({ reply: () => 'The Nova 12 Headphones are in stock.' });
      const { maybeRunAiAssistantAfterVisitorMessage } = await import('../../../server/services/ai-agent/engine.js');
      const result = await maybeRunAiAssistantAfterVisitorMessage(world.config, { workspaceId: ws, conversationId: chat, visitorMessageId: id, question, pageContext: page(WOO, '/product/p-11/', '11') as never });
      expect(result).toMatchObject({ action: 'handoff' });
      const rows = await q(`SELECT metadata FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type <> 'contact'`, [chat]);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row.metadata).not.toHaveProperty('shop');
    });

    it('the coupon a visitor asks for, by its id: the code is in no prompt, message or run', async () => {
      const made = await newCoupon();
      const said = await turn('Do you have a discount code?', 'Yes, twenty percent off. The code is in the card below.', { pageContext: page(WOO, '/') });
      expect(said.shop).toEqual({ v: 1, coupon: { id: made.id } });
      expect(said.prompt).toContain('title=Twenty percent off, terms=Not on sale items');
      expect(said.prompt + said.runs + said.body).not.toContain('SPRING20');
    });

    it('a code the model makes up is not said', async () => {
      const none = await turn('Do you have a discount code?', 'Sure, use the code WELCOME15 at checkout.');
      expect(none.prompt).toContain('There is no code to give right now');
      expect([none.shop, none.body]).toEqual([undefined, (await import('../../../server/services/ai-agent/fixedLines.js')).aiFixedLine('noConfirmed', 'en')]);
      expect(none.runs).not.toContain('WELCOME15');
      const made = await newCoupon();
      const some = await turn('Do you have a discount code?', 'Sure, use the code WELCOME15 at checkout.');
      expect([some.body, some.shop]).toEqual([`${INPUT.title}\n${INPUT.terms}`, { v: 1, coupon: { id: made.id } }]);
    });

    it('nor in other words than "code", nor to a visitor who asked for none', async () => {
      const made = await newCoupon();
      // Asked in other words, and with no word for "code" beside it.
      const promotion = await turn('Any promotions today?', 'Yes! Enter WELCOME15 at checkout.');
      expect([promotion.body, promotion.shop]).toEqual([`${INPUT.title}\n${INPUT.terms}`, { v: 1, coupon: { id: made.id } }]);
      const unasked = await turn('What do you sell?', 'Shoes. Get 10% off with WELCOME15.');
      expect([unasked.body, unasked.shop]).toEqual([(await import('../../../server/services/ai-agent/fixedLines.js')).aiFixedLine('noConfirmed', 'en'), undefined]);
      expect((await turn('Where is my parcel?', 'Your tracking code is AB12345.')).body).toBe('Your tracking code is AB12345.');
    });

    it('a coupon kept to another store, one that has not begun, and a coupon nobody asked for are not offered', async () => {
      await newCoupon({ store_origin: OPEN });
      await newCoupon({ starts_at: '2099-01-01T00:00:00Z' });
      const said = await turn('Do you have a discount code?', 'There is no code right now.', { pageContext: page(WOO, '/') });
      expect([said.shop, said.prompt.includes('There is no code to give right now')]).toEqual([undefined, true]);
      await newCoupon();
      expect((await turn('Do you have Nova 12 headphones in stock?', 'Yes, the Nova 12 Headphones are in stock.')).shop).not.toHaveProperty('coupon');
    });

    it('the page’s product comes with the visitor’s message and is not stored with it', async () => {
      const visit = as(randomUUID());
      world.ai.agent({ reply: () => 'It is $19.90.' });
      const sent = await visit.post('/message', { message: 'How much is this?', visitor_id: visit.id, page_context: { currentPageUrl: `${WOO}/product/p-12/`, product_id: '12' } });
      expect(sent.status, JSON.stringify(sent.body)).toBe(200);
      const chat = sent.body.conversation_id;
      await vi.waitFor(async () => {
        const [row] = await q(`SELECT metadata FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'ai'`, [chat]);
        expect((row?.metadata as Row)?.shop).toMatchObject({ products: { items: [{ id: '12' }] } });
      }, { timeout: 15_000, interval: 200 });
      const [asked] = await q(`SELECT metadata FROM public.conversation_messages WHERE id = $1`, [sent.body.message_id]);
      expect((asked.metadata as Row).page_context).toMatchObject({ currentPagePath: '/product/p-12/' });
      expect(JSON.stringify(asked.metadata)).not.toMatch(/product_?id/i);
      // Not an id at all: the message goes on without it.
      const odd = await as(randomUUID()).post('/message', { message: 'Hello', page_context: { currentPageUrl: `${WOO}/`, product_id: '1 OR 1' } });
      expect(odd.status).toBe(200);
    }, 30_000);
  });
});
