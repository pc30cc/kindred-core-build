/**
 * Products, the store's cart and coupons in the chat, on the real stack
 * (E2E_FULL_STACK=1: e2e/harness/setupFullStack.ts; docs/visitor-widget/P4.md
 * §7.1): what a visitor reads and does in the shipped widget, what the server
 * says, and what is in the cart afterwards. WooCommerce in WebYar's edition,
 * OpenCart in RESPOK's, all six templates; then what goes wrong on the way.
 *
 * This file runs a server of its own. Stubbed: the store. Its site, its plugin's
 * signed API and its cart are src/test/widget/shop/standInStore.ts, which checks
 * the server's signature and authorization as the plugins do; the two real
 * stores are proved by plugins/<store>/tests/integration and shopRealStore.spec.ts.
 * The first test's messages that name products are written into the thread as
 * the server keeps them; in the last one the server's own AI writes them, with
 * the provider stood in for (e2e/harness/fakeAiRuntime.ts).
 */
import { test, expect, type Browser, type Page, type Route } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { shopMeta, type CartRequest } from '../shared/widgetShop';
import { StandInStore } from '../src/test/widget/shop/standInStore';
import { startFakeAiRuntime, isAgentReply, type FakeAiRuntime } from './harness/fakeAiRuntime';
import { API, buildWidgets, FILES, SITE, wordsOf, type LanguageBuild } from './harness/languageWidget';

const ROOT = process.cwd();
const DSN = (process.env.E2E_PG_SUPERUSER_DSN || 'postgres://app_test:app_test@127.0.0.1:5432/postgres')
  .replace(/\/[^/]*$/, `/${process.env.E2E_DB_NAME || 'gv_e2e_stack'}`);
const PORT = Number(process.env.E2E_SHOP_PORT || 24176);
/** The widget's manifest, and the store as the server reaches it. */
const SIDE_PORT = PORT + 1;
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const SLUG = 'shop-e2e';
const EDGE = '173.245.48.1';
const MODEL = 'model-one';
/** The master key of this run's server, and with it the store's shared secret as the server keeps it. */
const MASTER = randomBytes(32).toString('base64');

interface Runtime {
  ports: { gateway: number; proxy: number };
  superAdmin: { token: string };
  workspaceAdmin: { userId: string; token: string };
  serviceRoleKey: string;
  anonKey: string;
}
type Row = Record<string, unknown>;
interface Asked { path: string; body: Row; status?: number; said?: Row }
interface Reply { status: number; type: string; body: string }

for (const side of [
  {
    edition: 'international', build: 'respok', region: 'multi', active: ['en', 'tr'], main: 'en', locale: 'en-US', templates: ['intl', 't1-intl', 't2-intl'],
    provider: 'opencart', protocol: 'platform-commerce/1', header: 'x-platform-', cart: '/index.php?route=extension/respok/module/respok.cart',
    currency: 'USD', money: (n: number) => `$${n.toFixed(2)}`,
    names: { 101: 'Runner', 102: 'Socks', 103: 'Laces' } as Record<string, string>,
    text: { color: 'Color', size: 'Size', black: 'Black', white: 'White', products: 'These would suit you.', winter: 'Winter offer', terms: 'Once for each customer.', later: 'Anything else?', hello: 'Do you have running shoes?' },
    ask: { price: 'How much is this product?', code: 'Do you have a discount code?', answer: 'The Runner is $120.00.', made: 'Yes, use the code SPRING20 at checkout.' },
    two: '2',
  },
  {
    edition: 'iran', build: 'iran', region: 'iran', active: ['fa'], main: 'fa', locale: 'fa-IR', templates: ['default', 't1', 't2'],
    provider: 'woocommerce', protocol: 'webyar-commerce/1', header: 'x-webyar-', cart: '/?wc-ajax=webyar_cart',
    currency: 'IRT', money: (n: number) => `${(n * 10_000).toLocaleString('fa-IR')} تومان`,
    names: { 101: 'کفش دویدن', 102: 'جوراب', 103: 'بند کفش' } as Record<string, string>,
    text: { color: 'رنگ', size: 'اندازه', black: 'مشکی', white: 'سفید', products: 'این‌ها برای شما مناسب است.', winter: 'تخفیف زمستانی', terms: 'برای هر مشتری یک بار.', later: 'کار دیگری هست؟', hello: 'کفش دویدن دارید؟' },
    ask: { price: 'قیمت این محصول چنده؟', code: 'کد تخفیف دارید؟', answer: 'قیمت کفش دویدن ۱٬۲۰۰٬۰۰۰ تومان است.', made: 'بله، از کد SPRING20 استفاده کنید.' },
    two: '۲',
  },
] as const) test.describe(`shopping in the chat (real stack), ${side.edition}`, () => {
  const { text, names } = side;
  const words = wordsOf(side.main, 'shop');
  const say = (key: string, values: Record<string, string> = {}) => words[key].replace(/\{(\w+)\}/g, (_, k: string) => values[k]);
  const total = (price: string) => say('total', { price: `\u2068${price}\u2069` });
  test.skip(process.env.E2E_FULL_STACK !== '1', 'needs E2E_FULL_STACK=1');
  test.describe.configure({ mode: 'serial', timeout: 150_000 });

  let rt: Runtime;
  let db: Pool;
  let server: ChildProcess;
  let beside: Server;
  let build: LanguageBuild;
  let store: StandInStore;
  let ai: FakeAiRuntime;
  let log = '';
  let coupon: Row = {};
  const secret = randomBytes(32).toString('hex');
  const [plan, ws, installation, connection] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const entitlements = {
    chat: true, chat_widget: true, visitor_tracking: true, widget_appearance: true, widget_prechat_form: true, widget_business_hours: true, commerce: true, commerce_catalog: true, ai_assistant: true,
    widget_product_cards: true, widget_cart: true, widget_coupons: true,
  };
  const CODE = 'WINTER-20';

  const q = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows as Row[];
  async function call(method: string, url: string, body?: unknown, token = rt.workspaceAdmin.token): Promise<Row> {
    const res = await fetch(`http://127.0.0.1:${PORT}${url}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: `gs_session=${token}`, origin: `http://localhost:${rt.ports.proxy}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const said = await res.text();
    expect(res.status, `${method} ${url}: ${said.slice(0, 300)}`).toBeLessThan(300);
    return JSON.parse(said || '{}') as Row;
  }
  const admin = (method: string, url: string, body?: unknown) => call(method, url, body, rt.superAdmin.token);
  const settings = (patch: Row) => call('PATCH', `/api/widget-settings/${ws}`, patch);
  const product = (id: string) => store.products.find((p) => p.id === id)!;

  // ─── The store ───
  /** A server's request, refused unless it is signed as this store's protocol says. */
  function signed(headers: Record<string, unknown>, canonical: string, body: string): boolean {
    const h = (name: string) => String(headers[`${side.header}${name}`] ?? '');
    const line = [side.protocol, 'POST', canonical, installation, h('timestamp'), h('nonce'), createHash('sha256').update(body).digest('hex')].join('\n');
    return h('protocol') === side.protocol && h('installation') === installation && Math.abs(Date.now() / 1000 - Number(h('timestamp'))) < 300
      && createHmac('sha256', secret).update(line).digest('hex') === h('signature');
  }
  /** An authorization of the server's, for that product, here and now. */
  function authorizes(authorization: string, id: string): boolean {
    const [body, mac] = authorization.split('.');
    if (createHmac('sha256', secret).update(`shop-cart/1\n${body}`).digest('base64url') !== mac) return false;
    const said = JSON.parse(Buffer.from(body, 'base64url').toString()) as Row;
    return said.v === 1 && said.iid === installation && said.cid === connection && said.org === SITE && said.st === (side.provider === 'opencart' ? '0' : '')
      && said.pid === id && Number(said.exp) > Date.now() / 1000;
  }
  /** The plugin's own API: products as each store writes them. */
  function api(url: string, headers: Record<string, unknown>, body: string): Reply {
    const json = (status: number, said: unknown): Reply => ({ status, type: 'application/json', body: JSON.stringify(said) });
    const { pathname, searchParams } = new URL(url, SITE);
    const op = searchParams.get('op');
    const canonical = side.provider === 'opencart' ? `/opencart/v1/${op}` : pathname;
    if (!signed(headers, canonical, body)) return json(401, { error: 'bad_signature', code: 'bad_signature' });
    const { ids = [], terms = [] } = JSON.parse(body) as { ids?: unknown[]; terms?: string[] };
    const found = store.products.filter((p) => ids.map(String).includes(p.id) || terms.some((t) => p.name.toLowerCase().includes(t.toLowerCase())));
    if (side.provider === 'woocommerce') {
      expect(pathname).toBe('/wp-json/webyar/v1/products/resolve');
      const price = (n: number) => ({ amountMinor: String(n * 10_000), currency: side.currency });
      return json(200, { products: found.map((p) => ({
        externalId: p.id, type: p.variants ? 'variable' : 'simple', title: p.name, canonicalUrl: p.url, imageUrl: null, currency: side.currency,
        regularPrice: price(p.price), salePrice: null, effectivePrice: price(p.price), priceHidden: false, stockState: 'in_stock', stockQuantity: null, updatedAt: '2026-12-01T00:00:00Z',
        variants: (p.variants ?? []).map((v, n) => ({ externalId: `${p.id}${n}`, attributes: v.values, regularPrice: price(v.price), effectivePrice: price(v.price), stockState: 'in_stock' })),
      })) });
    }
    expect(['products/get', 'products/search']).toContain(op);
    return json(200, { products: found.map((p) => ({
      id: p.id, name: p.name, url: p.url, image: null, price: { amount: String(p.price), currency: side.currency, formatted: side.money(p.price) },
      stock: { state: 'in_stock' }, has_options: p.options.length > 0,
    })), not_found: [], _meta: {} });
  }
  /** A page of the store's, with the script tag its plugin writes and the theme's own cart. */
  function page(at: URL, o: { cart: boolean }): string {
    const id = /^\/product\/(\d+)$/.exec(at.pathname)?.[1];
    const tag = { 'data-workspace-id': ws, 'data-api-base': API, 'data-asset-base': FILES, ...(id ? { 'data-commerce-product': id } : {}), ...(o.cart ? { 'data-commerce-cart-url': side.cart } : {}) };
    return `<!doctype html><html lang="${side.main}" dir="${side.main === 'fa' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Shop</title><link rel="icon" href="data:,">
<script>window.__gs = window.__gs || []; window.__gs_id = ${JSON.stringify(ws)}; window.__gs_api_base = ${JSON.stringify(API)};
addEventListener('wc-blocks_added_to_cart', function () { fetch('/mini-cart').then(function (r) { return r.text(); }).then(function (html) { document.getElementById('cart').innerHTML = html; }); });
var s = document.createElement('script'); s.src = ${JSON.stringify(`${FILES}/widget/loader.js`)}; var a = ${JSON.stringify(tag)};
for (var k in a) s.setAttribute(k, a[k]); s.async = true; document.head.appendChild(s);</script></head>
<body><h1>Shop</h1><div id="cart"></div></body></html>`;
  }

  // ─── The chat ───
  /** The assistant's message with these products, as the server writes one. */
  async function named(conversation: string, ids: string[], more: Row = {}): Promise<string> {
    const shop = shopMeta({ connectionId: connection, products: ids.map((id) => ({ id, name: names[id] ?? id })) });
    const [row] = await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body, metadata) VALUES ($1, 'bot', $2, $3) RETURNING id`,
      [conversation, text.products, { ...more, shop }]);
    return String(row.id);
  }
  const sendCoupon = (conversation: string) => call('POST', '/api/conversations/send-message', { workspace_id: ws, conversation_id: conversation, body: '', coupon_id: coupon.id });
  async function changeCoupon(patch: Row): Promise<void> { coupon = (await call('PATCH', `/api/widget-coupons/${ws}/${coupon.id}`, { version: coupon.version, ...patch })).coupon as Row; }

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    rt = JSON.parse(readFileSync(path.join(ROOT, 'e2e/harness/.runtime.json'), 'utf8')) as Runtime;
    build = buildWidgets(side.build);
    ai = await startFakeAiRuntime();
    store = new StandInStore(SITE, side.currency, side.money);
    store.authorizes = authorizes;
    for (const p of store.products) p.name = names[p.id] ?? p.name;
    const spoken: Record<string, string> = { Color: text.color, Size: text.size, Black: text.black, White: text.white };
    for (const o of product('101').options) { o.name = spoken[o.name]; for (const v of o.values) v.name = spoken[v.name] ?? v.name; }
    if (side.provider === 'opencart') store.refresh = { kind: 'load', url: '/mini-cart', from: '[data-count]', into: '#cart' };
    beside = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c)).on('end', () => {
        const out: Reply = req.url === '/widget/widget-manifest.json'
          ? { status: 200, type: 'application/json', body: readFileSync(path.join(build.dist, 'widget/widget-manifest.json'), 'utf8') }
          : api(req.url ?? '/', req.headers, Buffer.concat(chunks).toString());
        res.writeHead(out.status, { 'content-type': out.type }).end(out.body);
      });
    });
    await new Promise<void>((ready) => { beside.listen(SIDE_PORT, '127.0.0.1', ready); });
    db = new Pool({ connectionString: DSN, max: 2 });
    // The harness's chain leaves 251 out: the plan and phone checks it holds, as shipped.
    const parity = readFileSync(path.join(ROOT, 'database/migrations/251_production_parity.sql'), 'utf8');
    for (const name of ['check_workspace_entitlement', 'check_module_access', 'workspace_owner_phone_verified']) {
      await q(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\n(\\$\\w*\\$);\\n`).exec(parity)![0]);
    }
    await q('GRANT EXECUTE ON FUNCTION public.check_workspace_entitlement(uuid, text), public.check_module_access(uuid, text), public.workspace_owner_phone_verified(uuid) TO service_role');
    const owner = rt.workspaceAdmin.userId;
    await q(`INSERT INTO public.user_phone_verifications (user_id, phone_e164, phone_verified_at) VALUES ($1, '+989120000000', now()) ON CONFLICT (user_id) DO UPDATE SET phone_verified_at = now()`, [owner]);
    await q(`INSERT INTO public.billing_plans (id, name, slug, entitlements, limits) VALUES ($1, 'Shop', $2, $3, '{"storage_mb": 100}')`, [plan, SLUG, entitlements]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, SLUG, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, owner]);
    await q('INSERT INTO public.widget_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [ws]);
    await q(
      `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status) VALUES ($1, $2, 'active')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [ws, plan]);
    // The store, as it is once it was paired with a plugin that has the cart.
    await q(`INSERT INTO public.workspace_plugin_installations (id, workspace_id, plugin_id) VALUES ($1, $2, $3)`, [installation, ws, side.provider]);
    await q(
      `INSERT INTO public.commerce_connections (id, workspace_id, installation_id, provider_type, store_id, store_name, approved_origin, protocol_version, capabilities, health, catalog_ready, external_store_id, platform_version)
       VALUES ($1, $2, $3, $4, $5, 'Shop', $5, $6, '["products.read", "cart.v1"]', 'connected', true, $7, $8)`,
      [connection, ws, installation, side.provider, SITE, side.protocol, side.provider === 'opencart' ? '0' : null, side.provider === 'opencart' ? '4.0.2.3' : null]);
    // The AI as a platform sells it: priced and enforced. Its assistant is off until the last test.
    for (const [key, value] of [
      ['default_ai_provider', { provider_name: 'openai', config: { api_key: 'fake-key', model: MODEL } }],
      ['ai_billing_mode', { mode: 'ENFORCED' }],
    ] as const) await q(`INSERT INTO public.app_runtime_config (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, value]);
    // (Prices are never deleted: another spec's, or the other edition's, are these.)
    if (!(await q('SELECT 1 FROM public.ai_exchange_rates LIMIT 1')).length) {
      await q(`INSERT INTO public.ai_exchange_rates (from_currency, to_currency, rate) VALUES ('USD', 'IRR', 1000000)`);
      await q(`INSERT INTO public.ai_sell_policies (scope, multiplier) VALUES ('GLOBAL', 2)`);
    }
    if (!(await q(`SELECT 1 FROM public.ai_rate_cards WHERE provider = 'openai' AND model_key = $1`, [MODEL])).length) {
      const [priced] = await q(`INSERT INTO public.ai_rate_cards (provider, model_key) VALUES ('openai', $1) RETURNING id`, [MODEL]);
      for (const [type, amount] of [['INPUT_TOKENS', '1'], ['OUTPUT_TOKENS', '2']]) {
        await q(`INSERT INTO public.ai_rate_card_components (rate_card_id, component_type, unit_amount) VALUES ($1, $2, $3)`, [priced.id, type, amount]);
      }
    }
    await q(`SELECT public.ai_grant_allowance($1, 1000000, 'c-shop', 'plan', now() + interval '1 day', $2)`, [ws, `grant:${randomUUID()}`]);
    await q(`NOTIFY pgrst, 'reload schema'`);

    const hosts = pathToFileURL(path.join(ROOT, 'e2e/harness/storeHost.mjs')).href;
    const env = {
      ...process.env, PORT: String(PORT), SUPABASE_URL: `http://127.0.0.1:${rt.ports.gateway}`, SUPABASE_ANON_KEY: rt.anonKey,
      SUPABASE_SERVICE_ROLE_KEY: rt.serviceRoleKey, CORS_ORIGINS: `http://localhost:${rt.ports.proxy}`, SELF_HOST_BILLING_MODE: '', NODE_ENV: 'development',
      WIDGET_MANIFEST_URL: `http://127.0.0.1:${SIDE_PORT}/widget/widget-manifest.json`, PLUGIN_SECRETS_MASTER_KEY: MASTER,
      AI_RUNTIME_URL: ai.url, AI_RUNTIME_INTERNAL_SECRET: ai.secret,
      E2E_STORE_ORIGIN: SITE, E2E_STORE_AT: `http://127.0.0.1:${SIDE_PORT}`, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${hosts}`.trim(),
    };
    const { encryptPluginSecret } = await import('../server/lib/pluginCrypto');
    const kept = { installation_id: installation, secret_key: 'commerce_installation_secret', ...encryptPluginSecret(secret, MASTER) } as Row;
    const columns = Object.keys(kept);
    await q(`INSERT INTO public.plugin_secrets (${columns.join(', ')}) VALUES (${columns.map((_, n) => `$${n + 1}`).join(', ')})`, Object.values(kept));
    server = spawn(path.join(ROOT, 'node_modules/.bin/tsx'), [path.join(ROOT, 'server/index.ts')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const out of [server.stdout, server.stderr]) out?.on('data', (d: Buffer) => { log += d.toString(); });
    await expect(async () => {
      const up = await fetch(`http://127.0.0.1:${PORT}/api/health`).then((res) => res.status, () => 599);
      expect(up, log.slice(-2000)).toBeLessThan(500);
    }).toPass({ timeout: 45_000 });
    const platform = ((await admin('GET', '/api/widget-settings/platform/config')) as { settings: Row }).settings;
    await admin('PATCH', '/api/widget-settings/platform/config', {
      id: platform.id, widget_loader_base_url: FILES, widget_asset_base_url: FILES, widget_public_base_url: FILES, widget_api_base_url: API,
      prechat_name_policy: 'default_on', prechat_email_policy: 'default_off', prechat_phone_policy: 'default_off',
    });
    await admin('PUT', '/api/admin/management/platform-settings', { region_mode: side.region, active_locales: side.active, default_locale: side.main });
    const catalog = await admin('GET', '/api/admin/widget-catalog') as { defaultId: string; templates: { id: string }[] };
    await admin('PUT', '/api/admin/widget-catalog', { defaultId: catalog.defaultId, templates: catalog.templates.map(({ id }) => ({ id, enabled: true })) });
    await settings({ enabled: true, brand_name: 'Shop', chat_enabled: true, shop_cards_enabled: true, shop_cart_enabled: true, shop_coupons_enabled: true });
    await call('PUT', `/api/widget-settings/${ws}/prechat`, { prechat_timing: 'never', ask_name: false, ask_email: false, ask_phone: false, require_name: false, require_email: false, require_phone: false });
    coupon = (await call('POST', `/api/widget-coupons/${ws}`, {
      code: CODE, title: text.winter, terms: text.terms, success: '', store_origin: SITE, starts_at: null, ends_at: new Date(Date.now() + 7 * 86_400_000).toISOString(), enabled: true,
    })).coupon as Row;
  });

  test.afterAll(async () => {
    if (server && server.exitCode === null) {
      server.kill('SIGTERM');
      await once(server, 'exit');
    }
    beside?.close();
    await ai?.close();
    build?.cleanup();
    if (!db) return;
    for (const sql of [
      `DELETE FROM public.app_runtime_config WHERE key IN ('default_ai_provider', 'ai_billing_mode')`,
      'DROP FUNCTION IF EXISTS public.check_module_access(uuid, text), public.check_workspace_entitlement(uuid, text), public.workspace_owner_phone_verified(uuid)',
      `UPDATE public.widget_edition_settings SET visitor_languages = '{}', chat_templates = '{}'`,
      `UPDATE public.platform_settings SET region_mode = 'multi', active_locales = '{en}'`,
    ]) await q(sql).catch(() => undefined);
    await q('DELETE FROM public.workspaces WHERE id = $1', [ws]).catch(() => undefined);
    await q('DELETE FROM public.billing_plans WHERE id = $1', [plan]).catch(() => undefined);
    await db.end();
  });

  /** A visitor's browser in the store, and everything it asked the server for. */
  async function visitor(browser: Browser, o: { width?: number; clipboard?: boolean } = {}) {
    const context = await browser.newContext({ viewport: { width: o.width ?? 390, height: 780 }, locale: side.locale });
    if (o.clipboard !== false) await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: SITE });
    const page_ = await context.newPage();
    const session = `s-${randomUUID()}`;
    const errors: string[] = [];
    const printed: string[] = [];
    const asked: Asked[] = [];
    /** Runs on a request to the store's cart before its answer goes back; true: it was answered. */
    const cut: Array<(r: Route, request: CartRequest) => Promise<boolean>> = [];
    const tag = { cart: true };
    page_.on('pageerror', (e) => errors.push(e.message));
    page_.on('console', (m) => printed.push(m.text()));
    if (o.clipboard === false) {
      await context.addInitScript(() => {
        const no = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
        Object.defineProperty(navigator, 'clipboard', { value: { write: no, writeText: no } });
      });
    }
    await context.route('**/*', async (r: Route) => {
      const request = r.request();
      const url = new URL(request.url());
      const put = (status: number, type: string, body: string | Buffer) => r.fulfill({ status, contentType: type, headers: { 'access-control-allow-origin': '*' }, body }).catch(() => undefined);
      if (url.origin === API) {
        let body: Row = {};
        try { body = JSON.parse(request.postData() || '{}') as Row; } catch { /* not ours */ }
        const one: Asked = { path: url.pathname, body };
        asked.push(one);
        const answer = await r.fetch({ url: `http://127.0.0.1:${PORT}${url.pathname}${url.search}`, headers: { ...request.headers(), 'x-forwarded-for': EDGE } }).catch(() => null);
        if (answer) {
          one.status = answer.status();
          if (url.pathname.includes('/shop/')) one.said = await answer.json().catch(() => ({})) as Row;
        }
        return (answer ? r.fulfill({ response: answer }) : r.abort()).catch(() => undefined);
      }
      if (url.origin === FILES) {
        const file = path.join(build.dist, url.pathname);
        return existsSync(file) ? put(200, TYPES[path.extname(file)] || 'application/octet-stream', readFileSync(file)) : put(404, 'text/plain', '');
      }
      if (url.origin !== SITE) return put(404, 'text/plain', '');
      if (`${url.pathname}${url.search}` === side.cart) {
        const h = request.headers();
        if (request.method() !== 'POST' || !h['content-type']?.startsWith('application/json') || h.origin !== SITE) return put(403, 'application/json', '{"ok":false,"code":"not_allowed"}');
        const wants = JSON.parse(request.postData()!) as CartRequest;
        const said = JSON.stringify(store.answer(session, wants));
        for (const one of cut) if (await one(r, wants)) return undefined;
        return put(200, 'application/json', said);
      }
      if (url.pathname === '/mini-cart') return put(200, 'text/html', `<a href="/cart" data-count="${store.count(session)}">${store.count(session)}</a>`);
      return put(200, 'text/html', page(url, tag));
    });
    const w = page_.locator('gs-widget');
    const card = (id: string) => w.locator(`[data-shop-product="${id}"]`);
    const input = w.locator('[data-msg-input]');
    const load = async (at = '/product/101') => {
      await page_.goto(`${SITE}${at}`);
      await w.locator('.launcher:not(.pending)').waitFor();
    };
    const open = async () => {
      await w.locator('.launcher').press('Enter');
      await w.locator('.panel.visible').waitFor();
      await w.locator('.home-root:not(.wy-skeleton), [data-msg-input]').first().waitFor();
      // (The panel places the focus itself, a moment after it opened.)
      await page_.waitForTimeout(400);
    };
    return {
      page: page_, context, session, errors, printed, asked, cut, tag, w, card, input, load, open,
      act: (id: string, what: string) => card(id).locator(`[data-shop-do="${what}"]`),
      said: (id: string) => card(id).getByRole('status'),
      offer: w.locator('.gp-coupon:not([hidden])'),
      count: page_.locator('#cart [data-count]'),
      shopped: () => asked.filter((r) => r.path.includes('/shop/')),
      adds: () => store.asked.filter((r) => r.op === 'add'),
      /** Writes the first message; the conversation it began. */
      async writes(): Promise<string> {
        await page_.evaluate(() => (window as unknown as { __gs_runtime: { _instance: { setTab(t: string): void } } }).__gs_runtime._instance.setTab('chat'));
        await input.fill(text.hello);
        await input.press('Enter');
        const sent = () => asked.find((r) => r.path === '/api/widget/message' && r.status === 200);
        await expect.poll(sent).toBeTruthy();
        const [row] = await q('SELECT c.id FROM public.conversations c JOIN public.conversation_messages m ON m.conversation_id = c.id WHERE c.workspace_id = $1 AND m.body = $2 ORDER BY m.created_at DESC LIMIT 1', [ws, text.hello]);
        return String(row.id);
      },
      /** The page is loaded again: back in their conversation, its cards in. */
      async returns(at?: string) {
        await load(at);
        await open();
        // Opened before the list of conversations came, it stands at home and offers the way back.
        const back = w.locator('[data-home-action="chat"]');
        await expect(async () => {
          if (await back.isVisible()) await back.click({ timeout: 1_000 });
          await expect(input).toBeVisible({ timeout: 1_000 });
        }).toPass({ timeout: 15_000 });
      },
      /** Chooses a colour and a size of the shoe, once the store has said what there is. */
      async chooses(color: string, size: string) {
        await card('101').locator('select').first().selectOption(color);
        await card('101').locator('select').nth(1).selectOption(size);
      },
    };
  }
  type Visitor = Awaited<ReturnType<typeof visitor>>;
  /** A visitor in the middle of a conversation whose last message names these products. */
  async function shopping(browser: Browser, ids: string[], o: Parameters<typeof visitor>[1] = {}) {
    const who = await visitor(browser, o);
    await loads(who, (c) => !!c.shop);
    await who.open();
    const conversation = await who.writes();
    const message = await named(conversation, ids);
    await who.returns();
    await expect(who.card(ids[0])).toBeVisible({ timeout: 15_000 });
    return { who, conversation, message };
  }
  /** Nothing broke, and no code, token or authorization was written to the console. */
  async function done(who: Visitor) {
    expect(who.errors).toEqual([]);
    const tokens = who.shopped().map((r) => r.said?.authorization).filter(Boolean) as string[];
    for (const word of [CODE, secret, ...tokens]) expect(who.printed.join('\n')).not.toContain(word);
    await who.context.close();
  }

  /** The page once the server says of the widget what `ready` wants: loaded one time, for a load cut off by the next one is another matter. */
  async function loads(who: Visitor, ready: (config: Row) => boolean) {
    await expect(async () => {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/widget/bootstrap`, {
        method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'x-forwarded-for': EDGE }, body: JSON.stringify({ workspace_id: ws, include_config: true }),
      });
      const { config = {} } = (await res.json()) as { config?: Row };
      expect(ready(config), JSON.stringify({ status: res.status, templateId: config.templateId, shop: config.shop }).slice(0, 400)).toBe(true);
    }).toPass({ timeout: 30_000, intervals: [500, 1_000] });
    await who.load();
  }

  /** SHOTS_DIR: pictures for the eye. */
  async function shot(name: string, page: Page, widths = [390, 320, 1440]) {
    const dir = process.env.SHOTS_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const before = page.viewportSize()!;
    for (const width of widths) {
      await page.setViewportSize({ width, height: width > 500 ? 900 : 780 });
      await page.waitForTimeout(350);
      await page.screenshot({ path: path.join(dir, `${side.edition}-${name}-${width}.png`) });
    }
    await page.setViewportSize(before);
  }

  /** Nothing of a card is wider than what holds it, at 390 and 320 px. */
  async function fits(who: Visitor) {
    const before = who.page.viewportSize()!;
    for (const width of [390, 320]) {
      await who.page.setViewportSize({ width, height: 780 });
      await expect.poll(() => who.w.evaluate((host) => {
        const out: string[] = [];
        host.shadowRoot!.querySelectorAll('.gs-shop').forEach((box) => {
          const hold = box.getBoundingClientRect();
          box.querySelectorAll('*').forEach((el) => {
            const r = el.getBoundingClientRect();
            if (r.width > 0 && (r.left < Math.max(hold.left, 0) - 1 || r.right > Math.min(hold.right, innerWidth) + 1)) out.push(`${el.className} ${r.left}-${r.right}`);
          });
        });
        return out;
      }), `${width}px`).toEqual([]);
    }
    await who.page.setViewportSize(before);
  }

  const focusIs = (who: Visitor, selector: string) => who.w.evaluate((host, css) => !!host.shadowRoot!.activeElement?.matches(css), selector);
  /** Tab until it has the focus: never the mouse. */
  async function tabTo(who: Visitor, selector: string) {
    for (let i = 0; i < 60 && !(await focusIs(who, selector)); i += 1) await who.page.keyboard.press('Tab');
    expect(await focusIs(who, selector), `${selector} is reached with Tab`).toBe(true);
  }

  test('cards, a choice, the cart and the code, in every template', async ({ browser }) => {
    test.setTimeout(240_000);
    for (const template of side.templates) {
      await settings({ widget_template_id: template });
      const who = await visitor(browser);
      await loads(who, (c) => c.templateId === template && !!(c.shop as Row | undefined)?.cart);
      await who.open();
      const conversation = await who.writes();
      // The page's product went with the message, for the server to read again from the store.
      const sent = who.asked.find((r) => r.path === '/api/widget/message')!.body;
      expect((sent.page_context as Row).product_id).toBe('101');
      // Nothing of the shop is loaded or asked before a message names something.
      expect(who.shopped()).toEqual([]);
      await named(conversation, ['101', '102']);
      await sendCoupon(conversation);
      await who.returns();
      await expect(who.card('101'), template).toBeVisible({ timeout: 15_000 });
      await expect(who.card('101').locator('.gp-name')).toHaveText(names[101]);
      // The price is the store's own.
      const shown = who.card('102').locator('.gp-price').first();
      await expect(shown).toHaveText(/\S/);
      if (side.provider === 'opencart') await expect(shown).toHaveText(side.money(9));
      await expect(who.act('102', 'view')).toHaveAttribute('href', product('102').url);
      await expect(who.offer).toContainText(CODE);
      await expect(who.offer).toContainText(text.terms);
      await shot(`${template}-cards`, who.page);
      await fits(who);

      await who.act('101', 'add').click();
      await expect(who.card('101').locator('select')).toHaveCount(2);
      await who.chooses('black', '42');
      await expect(who.card('101').locator('.gp-choose .gp-price')).toHaveText(total(side.money(125)));
      await expect(who.card('101')).toContainText(say('left', { n: side.two }));
      await who.card('101').locator('.gp-choose').scrollIntoViewIfNeeded();
      await shot(`${template}-choice`, who.page);
      await fits(who);
      await who.act('101', 'confirm').click();
      await expect(who.said('101'), template).toHaveText(words.added);
      expect(store.cart(who.session)).toEqual([{ product: '101', options: { color: 'black', size: '42' }, quantity: 1 }]);
      await expect(who.act('101', 'cart')).toHaveAttribute('href', `${SITE}/cart`);
      // The page's own cart says it too, without a load.
      await expect(who.count).toHaveText('1');

      await who.offer.locator('[data-shop-do="copy"]').click();
      await expect(who.offer.getByRole('status')).toHaveText(words.copied);
      expect(await who.page.evaluate(() => navigator.clipboard.readText())).toBe(CODE);
      await who.offer.scrollIntoViewIfNeeded();
      await shot(`${template}-added`, who.page);
      await done(who);
    }
    await settings({ widget_template_id: side.templates[1] });
  });

  test('two clicks are one line; an answer that is lost, and a page loaded in the middle, never add twice', async ({ browser }) => {
    const { who } = await shopping(browser, ['102']);
    await who.act('102', 'add').click();
    await expect(who.card('102')).toContainText(side.money(9));
    await who.act('102', 'confirm').dblclick();
    await expect(who.said('102')).toHaveText(words.added);
    expect(store.count(who.session)).toBe(1);

    // The store added it and the answer never came: it is asked what became of it.
    let lost = 1;
    who.cut.push(async (r, request) => {
      if (request.op !== 'add' || !lost) return false;
      lost -= 1;
      await r.abort('connectionreset');
      return true;
    });
    const before = who.adds().length;
    await who.act('102', 'add').click();
    await expect(who.act('102', 'confirm')).not.toHaveAttribute('aria-disabled', 'true');
    await who.act('102', 'confirm').click();
    await expect(who.said('102')).toHaveText(words.added, { timeout: 15_000 });
    expect(who.adds().length - before).toBe(1);
    expect(store.count(who.session)).toBe(2);

    // And a page that is left before the answer: the next one says what came of it.
    who.cut.push((_r, request) => Promise.resolve(request.op === 'add'));
    await who.act('102', 'add').click();
    await expect(who.act('102', 'confirm')).not.toHaveAttribute('aria-disabled', 'true');
    await who.act('102', 'confirm').click();
    await expect.poll(() => store.count(who.session)).toBe(3);
    await who.returns();
    await expect(who.said('102')).toHaveText(words.added, { timeout: 15_000 });
    expect(who.adds().length - before).toBe(2);
    expect(store.count(who.session)).toBe(3);
    await done(who);
  });

  test('a price that changed is read and confirmed again; what is sold out says so', async ({ browser }) => {
    const { who } = await shopping(browser, ['102']);
    const socks = product('102');
    await who.act('102', 'add').click();
    const sum = who.card('102').locator('.gp-choose .gp-price');
    await expect(sum).toHaveText(total(side.money(9)));
    socks.price = 11;
    await who.act('102', 'confirm').click();
    await expect(who.said('102')).toHaveText(words.changed);
    await expect(sum).toHaveText(total(side.money(11)));
    expect(store.count(who.session)).toBe(0);
    await shot('changed', who.page, [390]);
    await who.page.waitForTimeout(700);
    await who.act('102', 'confirm').click();
    await expect(who.said('102')).toHaveText(words.added);
    expect(store.count(who.session)).toBe(1);

    await who.act('102', 'add').click();
    await expect(who.act('102', 'confirm')).not.toHaveAttribute('aria-disabled', 'true');
    socks.stock = 0;
    await who.act('102', 'confirm').click();
    await expect(who.said('102')).toHaveText(words.outOfStock);
    expect(store.count(who.session)).toBe(1);
    Object.assign(socks, { price: 9, stock: 50 });
    await done(who);
  });

  test('by the keyboard alone at 320 px; a message that comes meanwhile takes neither the focus nor the choice', async ({ browser }) => {
    const { who, conversation } = await shopping(browser, ['101'], { width: 320 });
    const keys = who.page.keyboard;
    await tabTo(who, '[data-shop-do="add"]');
    await keys.press('Enter');
    await expect(who.card('101').locator('select')).toHaveCount(2);
    await expect.poll(() => focusIs(who, '.gp-choose')).toBe(true);
    await keys.press('Tab');
    await keys.press('ArrowDown'); // the first colour
    await expect(who.card('101').locator('select').first()).toHaveValue('black');
    await keys.press('Tab');
    await expect.poll(() => focusIs(who, 'select[id$="-1"]')).toBe(true);

    await call('POST', '/api/conversations/send-message', { workspace_id: ws, conversation_id: conversation, body: text.later });
    await expect(who.w.locator('.messages')).toContainText(text.later, { timeout: 45_000 });
    expect(await focusIs(who, 'select[id$="-1"]')).toBe(true);
    await expect(who.card('101').locator('select').first()).toHaveValue('black');

    await keys.press('ArrowDown');
    await keys.press('ArrowDown'); // 42
    await expect(who.card('101').locator('select').nth(1)).toHaveValue('42');
    await tabTo(who, '[role="spinbutton"]');
    await keys.press('ArrowUp');
    await expect(who.card('101').getByRole('spinbutton')).toHaveAttribute('aria-valuenow', '2');
    await expect(who.card('101').locator('.gp-choose .gp-price')).toHaveText(total(side.money(250)));
    await fits(who);
    await tabTo(who, '[data-shop-do="confirm"]');
    await keys.press('Enter');
    await expect(who.said('101')).toHaveText(words.added);
    await expect.poll(() => focusIs(who, '[data-shop-do="cart"]')).toBe(true);
    expect(store.cart(who.session)).toEqual([{ product: '101', options: { color: 'black', size: '42' }, quantity: 2 }]);
    await done(who);
  });

  test('a code whose browser refuses the copy can be selected; one that ended is not shown any more', async ({ browser }) => {
    const who = await visitor(browser, { clipboard: false });
    await loads(who, (c) => !!c.shop);
    await who.open();
    await sendCoupon(await who.writes());
    await who.returns();
    await expect(who.offer).toContainText(CODE, { timeout: 15_000 });
    await who.offer.locator('[data-shop-do="copy"]').click();
    await expect(who.offer.getByRole('status')).toHaveText(words.select);
    const field = who.offer.locator('input');
    await expect(field).toHaveValue(CODE);
    await expect(field).toBeFocused();
    expect(await field.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!))).toBe(CODE);

    // Turned off while they look at it: the click gives no code of a while ago.
    await changeCoupon({ enabled: false });
    await who.offer.locator('[data-shop-do="copy"]').click();
    await expect(who.offer).toHaveText(words.ended, { useInnerText: true });
    await expect(who.offer).not.toContainText(CODE);
    await expect(field).toHaveValue('');
    await who.returns();
    await expect(who.offer).toHaveText(words.ended, { useInnerText: true, timeout: 15_000 });
    expect(JSON.stringify(who.shopped().at(-1)!.said)).toBe('{"state":"ended"}');
    // The offer and its terms stay in the text of the message.
    await expect(who.w.locator('.messages')).toContainText(text.terms);
    await shot('ended', who.page, [390]);
    await changeCoupon({ enabled: true });
    await done(who);
  });

  test('another visitor reads nothing of it; a price the owner hides leaves the server nowhere', async ({ browser }) => {
    const { who, conversation, message } = await shopping(browser, ['101']);
    /** As the page itself asks, with this visitor's credentials. */
    const asks = (v: Visitor, url: string, body: Row = {}) => v.page.evaluate(async ({ url, body, api }) => {
      const t = (window as unknown as { __gs_token: { get?: () => string; token?: string; vc?: string } }).__gs_token;
      const res = await fetch(`${api}/api/widget/shop/${url}`, {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', 'x-widget-token': t.get ? t.get() : String(t.token), ...(t.vc ? { 'x-widget-visitor': t.vc } : {}) }, body: JSON.stringify(body),
      });
      return res.status;
    }, { url, body: { workspace_id: ws, conversation_id: conversation, message_id: message, ...body }, api: API });
    expect(await asks(who, 'products')).toBe(200);
    // The cart is opened for what the message names, nothing else.
    expect(await asks(who, 'cart/authorize', { product_id: '101' })).toBe(200);
    expect(await asks(who, 'cart/authorize', { product_id: '102' })).toBe(403);
    const stranger = await visitor(browser);
    await stranger.load();
    await stranger.open();
    expect(await asks(stranger, 'products')).toBe(404);
    expect(await asks(stranger, 'cart/authorize', { product_id: '101' })).not.toBe(200);
    await stranger.context.close();

    await q(`UPDATE public.commerce_connections SET permissions = permissions || '{"prices": false}' WHERE id = $1`, [connection]);
    await who.returns();
    await expect(who.act('101', 'view')).toBeVisible({ timeout: 15_000 });
    const { said } = who.shopped().filter((r) => r.path.endsWith('/products')).at(-1)!;
    expect(said).toMatchObject({ cart: false });
    expect(JSON.stringify(said)).not.toMatch(/price|was|120/);
    await expect(who.act('101', 'add')).toBeHidden();
    await q(`UPDATE public.commerce_connections SET permissions = permissions || '{"prices": true}' WHERE id = $1`, [connection]);
    await done(who);
  });

  test('the switches and the plan: without the cart only the way to the product, without the cards only the message', async ({ browser }) => {
    const { who } = await shopping(browser, ['101']);
    // The plugin's own switch is off: its page says no address.
    who.tag.cart = false;
    await who.returns();
    await expect(who.act('101', 'view')).toBeVisible({ timeout: 15_000 });
    await expect(who.act('101', 'add')).toBeHidden();
    who.tag.cart = true;
    // It is turned off here while they look at it.
    await who.returns();
    await expect(who.act('101', 'add')).toBeVisible({ timeout: 15_000 });
    await settings({ shop_cart_enabled: false });
    await who.act('101', 'add').click();
    await expect(who.said('101')).toHaveText(words.onPage);
    await expect(who.act('101', 'view')).toBeVisible();
    await expect(who.act('101', 'add')).toBeHidden();
    await settings({ shop_cart_enabled: true });

    await admin('PUT', `/api/plans/admin/${plan}`, { entitlements: { ...entitlements, widget_product_cards: false, widget_coupons: false } });
    await loads(who, (c) => !('shop' in c) && !('shop' in (c.modules as Row)));
    who.asked.length = 0;
    await who.returns();
    await expect(who.w.locator('.messages')).toContainText(text.products);
    await who.page.waitForTimeout(1_000);
    await expect(who.w.locator('[data-gs-shop]')).toHaveCount(0);
    expect(who.shopped()).toEqual([]);
    // Nor does the page's product go along any more.
    await who.input.fill(text.later);
    await who.input.press('Enter');
    await expect.poll(() => who.asked.filter((r) => r.path === '/api/widget/message').length).toBe(1);
    expect((who.asked.find((r) => r.path === '/api/widget/message')!.body.page_context as Row).product_id).toBeUndefined();
    await admin('PUT', `/api/plans/admin/${plan}`, { entitlements });
    await loads(who, (c) => !!c.shop);
    await done(who);
  });

  test('the assistant answers about the product of the page with its card, and a discount with the real code', async ({ browser }) => {
    await q(`INSERT INTO public.ai_agent_settings (workspace_id, enabled, mode, ai_intro_enabled) VALUES ($1, true, 'auto_reply_always', false)
      ON CONFLICT (workspace_id) DO UPDATE SET enabled = true, mode = 'auto_reply_always', ai_intro_enabled = false`, [ws]);
    ai.agent({ reply: (request) => `${request.prompt?.includes(side.ask.code) ? side.ask.made : side.ask.answer}\n<ai_control>{"resolution_status":"resolved"}</ai_control>` });
    const who = await visitor(browser);
    await loads(who, (c) => !!c.shop);
    await who.open();
    await who.page.evaluate(() => (window as unknown as { __gs_runtime: { _instance: { setTab(t: string): void } } }).__gs_runtime._instance.setTab('chat'));
    const says = async (words_: string) => { await who.input.fill(words_); await who.input.press('Enter'); };
    // "This product" is the one on the page: its store was asked, the message keeps its name alone.
    await says(side.ask.price);
    await expect(who.w.locator('.messages')).toContainText(side.ask.answer, { timeout: 60_000 });
    await expect(who.card('101')).toBeVisible({ timeout: 15_000 });
    const kept = async () => (await q(`SELECT m.metadata->'shop' AS shop, m.body FROM public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id
      WHERE c.workspace_id = $1 AND m.sender_type = 'ai' ORDER BY m.created_at DESC LIMIT 1`, [ws]))[0];
    expect((await kept()).shop).toEqual({ v: 1, products: { connection_id: connection, items: [{ id: '101', name: names[101] }] } });
    const prompts = () => ai.calls.filter((c) => isAgentReply(c.request)).map((c) => `${c.request.systemPrompt}\n${c.request.prompt}`).join('\n');
    expect(prompts()).toContain(names[101]);
    await who.act('101', 'add').click();
    await who.chooses('black', '42');
    await expect(who.act('101', 'confirm')).not.toHaveAttribute('aria-disabled', 'true');
    await who.act('101', 'confirm').click();
    await expect(who.said('101')).toHaveText(words.added);
    expect(store.cart(who.session)).toEqual([{ product: '101', options: { color: 'black', size: '42' }, quantity: 1 }]);

    // The model makes a code up: it is not said, and the workspace's own stands in the card.
    await says(side.ask.code);
    await expect(who.offer).toContainText(CODE, { timeout: 60_000 });
    await expect(who.w.locator('.messages')).not.toContainText('SPRING20');
    const last = await kept();
    expect(last.shop).toEqual({ v: 1, coupon: { id: coupon.id } });
    expect(String(last.body)).toContain(text.winter);
    expect(prompts()).not.toContain(CODE);
    await shot('assistant', who.page);
    await done(who);
  });
});
