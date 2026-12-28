/**
 * The plan switches of the visitor-widget work on the real stack
 * (E2E_FULL_STACK=1: e2e/harness/setupFullStack.ts;
 * docs/visitor-widget/PLAN_SWITCHES.md): the Super Admin turns them on and
 * off for a plan in the panel's plan editor, and the shipped widget on a
 * customer's site and the workspace's own Widget page follow, on both
 * editions. What the workspace saved stays through every "off".
 *
 * This file runs a server of its own. Stubbed: only the visitor's site.
 */
import { test, expect, type Browser, type BrowserContext, type Page, type Route, type Locator } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { Pool } from 'pg';
import en from '../src/i18n/locales/en';
import fa from '../src/i18n/locales/fa';
import { capabilityDescription, capabilityGroupLabel, capabilityLabel } from '../src/lib/capability-i18n';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '../src/lib/widgetEmbed';
import { getCapability } from '../server/services/billing/capabilityRegistry';
import { VISITOR_EMAIL_FEATURES_ENABLED } from '../shared/visitorEmail';
import { CONTROL_COLUMNS, CONTROL_MAIL_COLUMNS, CONTROL_SWITCHES, RATING_STYLE_SWITCH } from '../shared/widgetControls';
import { CALL_SWITCHES } from '../shared/callScreenShare';
import { SHOP_SWITCHES } from '../shared/widgetShop';
import { VISITOR_MAIL_PLAN_KEYS, VISITOR_WIDGET_PLAN_KEYS, type VisitorWidgetPlanKey } from '../shared/visitorWidgetPlanKeys';
import { API, buildWidgets, FILES, SITE, type LanguageBuild } from './harness/languageWidget';

const ROOT = process.cwd();
const DSN = (process.env.E2E_PG_SUPERUSER_DSN || 'postgres://app_test:app_test@127.0.0.1:5432/postgres')
  .replace(/\/[^/]*$/, `/${process.env.E2E_DB_NAME || 'gv_e2e_stack'}`);
const PORT = Number(process.env.E2E_PLAN_SWITCHES_PORT || 24193);
const MANIFEST_PORT = PORT + 1;
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const SLUG = 'plan-switches-e2e';
/** What the plan had before the work. */
const BEFORE = { chat: true, chat_widget: true, visitor_tracking: true, widget_appearance: true, widget_reply_time_text: true, knowledge_base: true, ai_assistant: true };
const ALL = Object.fromEntries(VISITOR_WIDGET_PLAN_KEYS.map((key) => [key, true]));
/** What the plan editor lists: the two mails to a visitor only while the platform sends visitors any (shared/visitorEmail.ts). */
const OFFERED = VISITOR_WIDGET_PLAN_KEYS.filter((key) => VISITOR_EMAIL_FEATURES_ENABLED || !(VISITOR_MAIL_PLAN_KEYS as readonly string[]).includes(key));

interface Runtime {
  ports: { gateway: number; proxy: number };
  superAdmin: { token: string };
  workspaceAdmin: { userId: string; token: string };
  serviceRoleKey: string;
  anonKey: string;
}
type Row = Record<string, unknown>;

for (const side of [
  { edition: 'international', build: 'respok', region: 'multi', active: ['en', 'tr'], main: 'en', locale: 'en-US', words: en, card: 'Talk to our team', topic: 'Orders', guided: 'Track an order', offer: 'Ten percent off', plain: 'Ask about an order', template: 'intl' },
  { edition: 'iran', build: 'iran', region: 'iran', active: ['fa'], main: 'fa', locale: 'fa-IR', words: fa, card: 'با تیم ما گفتگو کنید', topic: 'سفارش‌ها', guided: 'پیگیری سفارش', offer: 'ده درصد تخفیف', plain: 'پرسش درباره‌ی سفارش', template: 'default' },
] as const) test.describe(`plan switches (real stack), ${side.edition}`, () => {
  test.skip(process.env.E2E_FULL_STACK !== '1', 'needs E2E_FULL_STACK=1');
  test.describe.configure({ mode: 'serial', timeout: 120_000 });
  const words = side.words as typeof en;
  const [plan, onSale, ws] = [randomUUID(), randomUUID(), randomUUID()];
  const planName = 'Growth e2e';
  let flow = '';
  let form = '';
  const COUPON = 'E2E-WELCOME';

  let rt: Runtime;
  let db: Pool;
  let server: ChildProcess;
  let manifest: Server;
  let build: LanguageBuild;
  let log = '';
  let owner: { page: Page; context: BrowserContext; errors: string[] };
  let boss: { page: Page; context: BrowserContext; errors: string[] };

  const q = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows as Row[];
  async function ask(method: string, url: string, body?: unknown, token = rt.workspaceAdmin.token): Promise<{ status: number; body: Row }> {
    const res = await fetch(`http://127.0.0.1:${PORT}${url}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: `gs_session=${token}`, origin: `http://localhost:${rt.ports.proxy}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: JSON.parse((await res.text()) || '{}') as Row };
  }
  async function call(method: string, url: string, body?: unknown, token?: string): Promise<Row> {
    const res = await ask(method, url, body, token);
    expect(res.status, `${method} ${url}: ${JSON.stringify(res.body).slice(0, 300)}`).toBeLessThan(300);
    return res.body;
  }
  const admin = (method: string, url: string, body?: unknown) => call(method, url, body, rt.superAdmin.token);
  const settings = (patch: Row) => ask('PATCH', `/api/widget-settings/${ws}`, patch);
  const stored = async () => (await q('SELECT home_cards, widget_template_options, widget_language, shop_cards_enabled, shop_cart_enabled, shop_coupons_enabled, ticket_mode, ticket_form FROM public.widget_settings WHERE workspace_id = $1', [ws]))[0];
  const entitlements = async () => (await q('SELECT entitlements FROM public.billing_plans WHERE id = $1', [plan]))[0].entitlements as Row;

  /** A signed-in person's browser on the panel, its API on this file's server. */
  async function panel(browser: Browser, token: string) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: side.locale });
    await context.addCookies([{ name: 'gs_session', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    await context.route(`http://localhost:${rt.ports.proxy}/api/**`, async (r) => {
      const to = new URL(r.request().url());
      await r.fulfill({ response: await r.fetch({ url: `http://127.0.0.1:${PORT}${to.pathname}${to.search}`, headers: { ...r.request().headers(), cookie: `gs_session=${token}` } }) }).catch(() => undefined);
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    return { page, context, errors };
  }

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000);
    rt = JSON.parse(readFileSync(path.join(ROOT, 'e2e/harness/.runtime.json'), 'utf8')) as Runtime;
    build = buildWidgets(side.build);
    manifest = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(readFileSync(path.join(build.dist, 'widget/widget-manifest.json')));
    });
    await new Promise<void>((ready) => { manifest.listen(MANIFEST_PORT, '127.0.0.1', ready); });
    db = new Pool({ connectionString: DSN, max: 2 });
    // The harness's chain leaves 251 out: the plan and phone checks it holds, as shipped.
    const parity = readFileSync(path.join(ROOT, 'database/migrations/251_production_parity.sql'), 'utf8');
    for (const name of ['check_workspace_entitlement', 'check_module_access', 'workspace_owner_phone_verified']) {
      await q(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\n(\\$\\w*\\$);\\n`).exec(parity)![0]);
    }
    await q('GRANT EXECUTE ON FUNCTION public.check_workspace_entitlement(uuid, text), public.check_module_access(uuid, text), public.workspace_owner_phone_verified(uuid) TO service_role');
    const person = rt.workspaceAdmin.userId;
    await q(`INSERT INTO public.user_phone_verifications (user_id, phone_e164, phone_verified_at) VALUES ($1, '+989120000000', now()) ON CONFLICT (user_id) DO UPDATE SET phone_verified_at = now()`, [person]);
    // The workspace's plan, first with everything (to set it all up), and one on sale that has it all.
    const price = JSON.stringify({ [side.edition === 'iran' ? 'IRR' : 'USD']: { monthly: 1900, yearly: 19000 } });
    await q(`INSERT INTO public.billing_plans (id, name, slug, entitlements, limits, prices, is_active, is_hidden, sort_order) VALUES
      ($1, $3, $4, $5, '{"storage_mb": 100, "max_kb_articles": 100}', $6, true, false, 900),
      ($2, 'Everything e2e', 'everything-e2e', $5, '{"storage_mb": 100}', $6, true, false, 901)`, [plan, onSale, planName, SLUG, { ...BEFORE, ...ALL }, price]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, SLUG, person]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, person]);
    await q('INSERT INTO public.widget_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [ws]);
    await q(
      `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status) VALUES ($1, $2, 'active')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [ws, plan]);
    await q(`NOTIFY pgrst, 'reload schema'`);

    server = spawn(path.join(ROOT, 'node_modules/.bin/tsx'), [path.join(ROOT, 'server/index.ts')], {
      cwd: ROOT,
      env: {
        ...process.env, PORT: String(PORT), SUPABASE_URL: `http://127.0.0.1:${rt.ports.gateway}`, SUPABASE_ANON_KEY: rt.anonKey,
        SUPABASE_SERVICE_ROLE_KEY: rt.serviceRoleKey, CORS_ORIGINS: `http://localhost:${rt.ports.proxy}`, SELF_HOST_BILLING_MODE: '', NODE_ENV: 'development',
        WIDGET_MANIFEST_URL: `http://127.0.0.1:${MANIFEST_PORT}/widget/widget-manifest.json`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const out of [server.stdout, server.stderr]) out?.on('data', (d: Buffer) => { log += d.toString(); });
    await expect(async () => {
      const up = await fetch(`http://127.0.0.1:${PORT}/api/health`).then((res) => res.status, () => 599);
      expect(up, log.slice(-2000)).toBeLessThan(500);
    }).toPass({ timeout: 45_000 });
    const platform = ((await admin('GET', '/api/widget-settings/platform/config')) as { settings: Row }).settings;
    await admin('PATCH', '/api/widget-settings/platform/config', {
      id: platform.id, widget_loader_base_url: FILES, widget_asset_base_url: FILES, widget_public_base_url: FILES, widget_api_base_url: API,
      prechat_name_policy: 'force_off', prechat_email_policy: 'force_off', prechat_phone_policy: 'force_off',
    });
    await admin('PUT', '/api/admin/management/platform-settings', { region_mode: side.region, active_locales: side.active, default_locale: side.main });
    await admin('PUT', '/api/admin/widget-catalog', { defaultId: side.template, templates: [{ id: side.template, enabled: true }] });
    await q(`INSERT INTO public.widget_edition_settings (edition, visitor_languages) VALUES ($1, $2) ON CONFLICT (edition) DO UPDATE SET visitor_languages = EXCLUDED.visitor_languages`,
      [side.edition, { enabled: [side.main, 'de'], fallback: side.main }]);
    // Everything is set up while the plan has it…
    const made = (await call('POST', `/api/widget-flows/${ws}`, { name: 'Orders e2e', draft: {
      v: 1, start: 'orders01', steps: [
        { id: 'orders01', type: 'choices', style: 'quick', text: `${side.topic}?`, choices: [{ id: 'status01', label: side.card, action: { type: 'goto', step: 'thanks01' } }] },
        { id: 'thanks01', type: 'finish', text: 'OK' },
      ],
    } })).flow as Row;
    flow = String(made.id);
    await call('POST', `/api/widget-flows/${ws}/${flow}/publish`, { expected_version: made.draft_version });
    form = String(((await call('POST', `/api/widget-forms/${ws}`, {
      placement: 'offline', name: 'Order e2e', document: { title: '', intro: '', fields: [{ id: 'orderno1', type: 'short_text', label: side.guided, state: 'required' }] },
    })).form as Row).id);
    const saved = await settings({
      enabled: true, brand_name: 'Shop', chat_enabled: true, widget_language: 'auto', reply_time_estimate_enabled: true,
      home_cards: [{ id: 'c1', type: 'contact', title: { [side.main]: side.card } }],
      widget_template_options: { topics: [{ label: side.topic, icon: 'box' }, { label: side.guided, icon: 'box', kind: 'link', flowId: flow, fallback: side.plain }], queuePlace: true },
      booking_url: 'https://book.example.com/visit', shop_cards_enabled: true, shop_cart_enabled: true, shop_coupons_enabled: true,
      ticket_mode: 'both', ticket_form: { title: side.guided, fields: { name: 'hidden', email: 'hidden' } },
      call_actions_enabled: true, call_screen_share_enabled: true,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    await call('POST', `/api/widget-coupons/${ws}`, { code: COUPON, title: side.offer, terms: '', success: '', store_origin: null, starts_at: null, ends_at: null, enabled: true });
    const tools = await settings({ chat_menu_enabled: true, chat_window_enabled: true, end_chat_enabled: true, chat_export_enabled: true, rating_style: 'numbers' });
    expect(tools.status, JSON.stringify(tools.body)).toBe(200);
    // …and then it is a plan of before the work.
    await admin('PUT', `/api/plans/admin/${plan}`, { entitlements: BEFORE });
    owner = await panel(browser, rt.workspaceAdmin.token);
    boss = await panel(browser, rt.superAdmin.token);
  });

  test.afterAll(async () => {
    await owner?.context.close().catch(() => undefined);
    await boss?.context.close().catch(() => undefined);
    if (server && server.exitCode === null) {
      server.kill('SIGTERM');
      await once(server, 'exit');
    }
    manifest?.close();
    build?.cleanup();
    if (!db) return;
    for (const sql of [
      'DROP FUNCTION IF EXISTS public.check_module_access(uuid, text), public.check_workspace_entitlement(uuid, text), public.workspace_owner_phone_verified(uuid)',
      `UPDATE public.widget_edition_settings SET visitor_languages = '{}', chat_templates = '{}'`,
      `UPDATE public.platform_settings SET region_mode = 'multi', active_locales = '{en}'`,
    ]) await q(sql).catch(() => undefined);
    await q('DELETE FROM public.workspaces WHERE id = $1', [ws]).catch(() => undefined);
    await q('DELETE FROM public.billing_plans WHERE id = ANY($1)', [[plan, onSale]]).catch(() => undefined);
    await db.end();
  });

  /** A new visitor's browser on the site, the widget open on its home. */
  async function visitor(browser: Browser, locale: string = side.locale) {
    const context = await browser.newContext({ viewport: { width: 390, height: 780 }, locale });
    const page = await context.newPage();
    const errors: string[] = [];
    let config: Row = {};
    page.on('pageerror', (e) => errors.push(e.message));
    const urls = resolveWidgetUrls({ widget_loader_base_url: FILES, widget_asset_base_url: FILES, widget_public_base_url: FILES, widget_api_base_url: API });
    const snippet = buildWidgetEmbedSnippet(urls, { variant: 'window', workspaceId: ws });
    await context.route('**/*', async (r: Route) => {
      const url = new URL(r.request().url());
      if (url.origin === API) {
        const res = await r.fetch({ url: `http://127.0.0.1:${PORT}${url.pathname}${url.search}` });
        if (/\/widget\/(boot|bootstrap)$/.test(url.pathname) && res.ok()) config = ((await res.json()) as { config: Row }).config;
        return r.fulfill({ response: res });
      }
      if (url.origin === FILES) {
        const file = path.join(build.dist, url.pathname);
        if (!existsSync(file)) return r.fulfill({ status: 404, body: '' });
        return r.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: readFileSync(file) });
      }
      if (url.origin !== SITE) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html><head><meta charset="utf-8"><title>Site</title><link rel="icon" href="data:,">${snippet}</head><body><h1>Site</h1></body></html>` });
    });
    await page.goto(`${SITE}/`);
    await page.locator('gs-widget .launcher:not(.pending)').waitFor();
    await page.locator('gs-widget .launcher').press('Enter');
    await page.locator('gs-widget .panel.visible').waitFor();
    await page.locator('gs-widget .home-root:not(.wy-skeleton)').waitFor();
    return {
      config, errors,
      card: page.locator('gs-widget').getByText(side.card),
      topic: page.locator(`gs-widget [data-topic="${side.topic}"]`),
      /** The topic that starts the flow, and the plain one it is without it. */
      guided: page.locator(`gs-widget [data-topic="${side.guided}"]`),
      plain: page.locator(`gs-widget [data-topic="${side.plain}"]`),
      flow: page.locator('gs-widget [data-gs-flow]'),
      flowChoice: page.locator('gs-widget [data-flow-choice="status01"]'),
      /** The way to a ticket on home, its form, and what stands there once it was received. */
      ticket: page.locator('gs-widget [data-gs-ticket="home"] [data-ticket-way]'),
      ticketField: (id: string) => page.locator(`gs-widget [data-gs-form="ticket"] [id$="-${id}"]`),
      ticketIs: (screen: string) => page.locator(`gs-widget [data-ticket-screen="${screen}"]`),
      close: async () => { expect(errors).toEqual([]); await context.unrouteAll({ behavior: 'ignoreErrors' }); await context.close(); },
    };
  }

  /** Super Admin → Plans → the plan → the section of this work. */
  async function openSection() {
    await boss.page.goto(`http://localhost:${rt.ports.proxy}/admin/plans`, { waitUntil: 'domcontentloaded' });
    // The pencil of the plan's own card (the page's "new plan" button has words).
    const PENCIL = 'button[@aria-haspopup="dialog" and not(normalize-space())]';
    await boss.page.locator(`xpath=(//*[.//*[normalize-space(text())="${planName}"] and count(.//${PENCIL})=1])[last()]//${PENCIL}`).click();
    const dialog = boss.page.getByRole('dialog');
    await expect(dialog).toContainText(`${words.admin.plans.editPlan}: ${planName}`);
    await dialog.getByRole('button', { name: capabilityGroupLabel('visitor_widget', side.main) }).click();
    const section = dialog.locator('[data-plan-section="visitor_widget"]');
    await section.waitFor();
    return { dialog, section, toggle: (key: VisitorWidgetPlanKey) => section.getByRole('switch', { name: capabilityLabel(key, side.main), exact: true }) };
  }
  /** Flips switches in the plan editor and saves the plan. */
  async function flip(keys: readonly VisitorWidgetPlanKey[], on: boolean) {
    const before = await entitlements();
    const { dialog, toggle } = await openSection();
    for (const key of keys) {
      await expect(toggle(key), key).toHaveAttribute('aria-checked', String(!on));
      await toggle(key).click();
    }
    await dialog.getByRole('button', { name: words.admin.plans.form.updatePlan }).click();
    await expect.poll(async () => { const now = await entitlements(); return keys.map((k) => now[k] === true); }).toEqual(keys.map(() => on));
    // Nothing else of the plan moved.
    const after = await entitlements();
    for (const key of Object.keys(before).filter((k) => !(keys as readonly string[]).includes(k))) expect(after[key], key).toEqual(before[key]);
    expect(boss.errors).toEqual([]);
  }
  /** Widget → Appearance, as the owner sees it. */
  async function appearance() {
    await owner.page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/widget?tab=appearance`, { waitUntil: 'domcontentloaded' });
    await owner.page.locator('[data-locked-widget-features], [data-home-cards-editor]').first().waitFor();
    return owner.page.locator('[data-locked-widget-features]');
  }

  test('the plan editor shows all of them in one section, off, each with a line of words', async () => {
    const { section, toggle } = await openSection();
    await expect(section.getByRole('switch')).toHaveCount(OFFERED.length);
    await expect(section).toContainText(words.admin.plans.form.widgetWorkHint);
    for (const key of OFFERED) {
      await expect(toggle(key), key).toHaveAttribute('aria-checked', 'false');
      await expect(section).toContainText(capabilityDescription(key, side.main, getCapability(key)?.description)!);
    }
    for (const width of [390, 1440]) {
      await boss.page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await boss.page.waitForTimeout(400);
      // Nothing of it runs out of a phone's screen.
      expect(await section.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      const box = (await section.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      if (process.env.SHOTS_DIR) {
        mkdirSync(process.env.SHOTS_DIR, { recursive: true });
        await boss.page.screenshot({ path: path.join(process.env.SHOTS_DIR, `plan-${side.main}-${width}.png`) });
      }
    }
    if (process.env.SHOTS_DIR) {
      await boss.page.setViewportSize({ width: 390, height: 844 });
      await section.getByRole('switch').last().scrollIntoViewIfNeeded();
      await boss.page.screenshot({ path: path.join(process.env.SHOTS_DIR, `plan-${side.main}-390-end.png`) });
      await boss.page.setViewportSize({ width: 1440, height: 900 });
      await section.getByRole('switch').last().scrollIntoViewIfNeeded();
      await boss.page.screenshot({ path: path.join(process.env.SHOTS_DIR, `plan-${side.main}-1440-end.png`) });
    }
  });

  test('all off: the widget is what it was, the page names what another plan has, and the server refuses it', async ({ browser }) => {
    const v = await visitor(browser, 'de-DE');
    for (const key of ['homeCards', 'homeStyleUrl', 'replyEstimate', 'helpSearch', 'language', 'forms', 'flows', 'shop', 'tickets', 'calls']) expect(v.config, key).not.toHaveProperty(key);
    expect(v.config.locale).toBe(side.main);
    expect(v.config).not.toHaveProperty('controls');
    expect(JSON.stringify(v.config.templateOptions ?? {})).not.toMatch(/topics|queuePlace|book\.example/);
    await expect(v.card).toHaveCount(0);
    await expect(v.topic).toHaveCount(0);
    await expect(v.ticket).toHaveCount(0);
    await v.close();

    const locked = await appearance();
    for (const key of ['widget_home_cards', 'widget_quick_topics', 'widget_visitor_languages', 'widget_reply_estimate'] as const) {
      await expect(locked, key).toContainText(capabilityLabel(key, side.main));
    }
    await expect(locked.getByRole('link')).toHaveAttribute('href', new RegExp(`/${SLUG}/billing$`));
    if (process.env.SHOTS_DIR) {
      await locked.scrollIntoViewIfNeeded();
      await owner.page.screenshot({ path: path.join(process.env.SHOTS_DIR, `plan-locked-${side.main}-1440.png`) });
      await owner.page.setViewportSize({ width: 390, height: 844 });
      await locked.scrollIntoViewIfNeeded();
      await owner.page.screenshot({ path: path.join(process.env.SHOTS_DIR, `plan-locked-${side.main}-390.png`) });
      await owner.page.setViewportSize({ width: 1440, height: 900 });
    }
    for (const [body, key] of [
      [{ home_cards: [{ id: 'c2', type: 'contact', title: { [side.main]: 'x' } }] }, 'widget_home_cards'],
      [{ widget_language: 'de' }, 'widget_visitor_languages'],
      [{ booking_url: 'https://book.example.com/other' }, 'widget_booking_page'],
      [{ ticket_mode: 'prefer' }, 'widget_tickets'],
    ] as const) expect(await settings(body as Row)).toMatchObject({ status: 403, body: { error: 'plan_upgrade_required', denied: [key] } });
    expect(await ask('POST', `/api/widget-flows/${ws}`, { name: 'x' })).toMatchObject({ status: 403, body: { error: 'plan_upgrade_required', denied: ['visitor_flows'] } });
    expect(await ask('POST', `/api/widget-coupons/${ws}`, { code: 'X', title: 'x', enabled: true })).toMatchObject({ status: 403, body: { error: 'plan_upgrade_required', denied: ['widget_coupons'] } });
    expect((await call('GET', `/api/widget-coupons/${ws}/sendable`)).coupons).toEqual([]);
    // Another setting of the page is saved as ever.
    expect((await settings({ primary_color: '#0F766E' })).status).toBe(200);
  });

  test('no plan on sale has them: what is stored is read with a plain note, nothing is offered, and a form is still turned off', async () => {
    /** A part of the panel once the plans on sale are read, with its locks and its ways to them. */
    const open = async (to: string, selector: string) => {
      const plans = owner.page.waitForResponse((res) => new URL(res.url()).pathname === '/api/plans');
      await owner.page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/${to}`, { waitUntil: 'domcontentloaded' });
      const part = owner.page.locator(selector);
      await part.waitFor();
      await plans;
      await owner.page.waitForTimeout(300);
      return { part, offers: part.locator('a[href$="/billing"], .lucide-lock') };
    };
    const forms = () => open('widget?tab=prechat', '[data-widget-forms]');
    const flows = () => open('widget?tab=flows', '[data-widget-flows]');
    const shop = () => open('widget?tab=shop', '[data-widget-shop]');
    const translations = () => open('translations', '[data-translations-state="locked"]');
    const cards = () => open('widget?tab=appearance', '[data-home-cards-editor]');
    /** A tab's lock is a promise too: another plan opens it. */
    const tabLock = (tab: 'flows' | 'shop') => owner.page.getByRole('tab', { name: words.widgetPage.tabs[tab] }).locator('.lucide-lock');
    const translate = owner.page.locator('[data-translate-link]');
    // A text of every plan, which a widget with two languages of the region's could have in both.
    const translates = side.region === 'multi';
    expect((await settings({ reply_time_text: side.guided })).status).toBe(200);

    // While one on sale has them, each says so, once.
    for (const [name, show] of Object.entries({ forms, flows, shop, ...(translates ? { translations } : {}) })) await expect((await show()).offers, name).toHaveCount(2);
    await cards();
    if (translates) await expect(translate.first()).toBeVisible();
    for (const tab of ['flows', 'shop'] as const) await expect(tabLock(tab), tab).toHaveCount(1);

    await admin('PUT', `/api/plans/admin/${onSale}`, { is_hidden: true });
    try {
      let { part, offers } = await flows();
      await expect(part.locator(`[data-flow="${flow}"]`)).toBeVisible();
      await expect(part).toContainText(words.widgetFlows.lockedNote);
      await expect(offers).toHaveCount(0);
      for (const tab of ['flows', 'shop'] as const) await expect(tabLock(tab), tab).toHaveCount(0);
      await shots('not-sold-flows');

      ({ part, offers } = await shop());
      await expect(part).toContainText(COUPON);
      await expect(part).toContainText(words.widgetShop.coupons.lockedNote);
      await expect(offers).toHaveCount(0);
      await shots('not-sold-shop');

      ({ part } = await cards());
      await expect(part.locator('[data-home-card="c1"]')).toBeVisible();
      await expect(part).toContainText(words.homeCards.notes.locked);
      await expect(owner.page.locator('[data-locked-widget-features]')).toHaveCount(0);
      await expect(translate).toHaveCount(0);

      // Nothing is translated: there is nothing to read either.
      if (translates) {
        ({ part, offers } = await translations());
        await expect(part).toHaveText(words.contentTranslation.page.lockedTitle);
        await expect(offers).toHaveCount(0);
        await shots('not-sold-translations');
      }

      ({ part, offers } = await forms());
      await expect(part.locator(`[data-form="${form}"]`)).toBeVisible();
      await expect(part).toContainText(words.widgetForms.lockedNote);
      await expect(offers).toHaveCount(0);
      await shots('not-sold-forms', part);
      // It is turned off without the plan, and not on again.
      const on = part.getByRole('switch');
      await expect(on).toHaveAttribute('aria-checked', 'true');
      await on.click();
      await expect(on).toHaveAttribute('aria-checked', 'false');
      await expect(on).toBeDisabled();
      const { enabled, revision } = (await q('SELECT enabled, revision FROM public.widget_forms WHERE id = $1', [form]))[0];
      expect(enabled).toBe(false);
      expect(await ask('PUT', `/api/widget-forms/${ws}/${form}`, { expected_revision: revision, enabled: true }))
        .toMatchObject({ status: 403, body: { error: 'plan_upgrade_required', denied: ['advanced_forms'] } });
    } finally {
      await admin('PUT', `/api/plans/admin/${onSale}`, { is_hidden: false });
      await settings({ reply_time_text: null });
    }
    expect(owner.errors).toEqual([]);
  });

  test('turned on in the plan editor: the visitor gets it at once, the owner edits it, and only what is still off is named', async ({ browser }) => {
    const kept = await stored();
    await flip(['widget_home_cards', 'widget_quick_topics', 'widget_visitor_languages'], true);
    const v = await visitor(browser);
    await expect(v.card).toBeVisible();
    await expect(v.topic).toBeVisible();
    expect(v.config).not.toHaveProperty('helpSearch');
    // A topic that starts a flow is its plain self while the plan has no flows.
    await expect(v.plain).toBeVisible();
    await expect(v.guided).toHaveCount(0);
    expect(v.config).not.toHaveProperty('flows');
    expect(JSON.stringify(v.config)).not.toContain(flow);
    expect(JSON.stringify(v.config.templateOptions)).not.toContain('queuePlace');
    await v.close();
    const german = await visitor(browser, 'de-DE');
    expect(german.config.locale).toBe('de');
    await german.close();
    // It is what was saved before the plan lost it.
    expect(await stored()).toEqual(kept);

    const locked = await appearance();
    await expect(owner.page.locator('[data-home-cards-editor]')).toBeVisible();
    await expect(locked).toContainText(capabilityLabel('widget_reply_estimate', side.main));
    for (const key of ['widget_home_cards', 'widget_quick_topics', 'widget_visitor_languages'] as const) {
      await expect(locked, key).not.toContainText(capabilityLabel(key, side.main));
    }
    expect((await settings({ home_cards: kept.home_cards })).status).toBe(200);
    expect(owner.errors).toEqual([]);
  });

  test('one turned off again: it alone goes, everywhere, and the setting is kept', async ({ browser }) => {
    const kept = await stored();
    await flip(['widget_home_cards'], false);
    const v = await visitor(browser);
    await expect(v.topic).toBeVisible();
    await expect(v.card).toHaveCount(0);
    expect(v.config).not.toHaveProperty('homeCards');
    await v.close();
    const locked = await appearance();
    await expect(locked).toContainText(capabilityLabel('widget_home_cards', side.main));
    expect(await stored()).toEqual(kept);
    expect(owner.errors).toEqual([]);
  });

  /** Widget → Guided flows, as the owner sees it, at both sizes when pictures are asked for. */
  async function flowsPage() {
    await owner.page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/widget?tab=flows`, { waitUntil: 'domcontentloaded' });
    const list = owner.page.locator('[data-widget-flows]');
    await list.locator(`[data-flow="${flow}"]`).waitFor();
    return list;
  }
  async function shots(name: string, at?: Locator) {
    if (!process.env.SHOTS_DIR) return;
    mkdirSync(process.env.SHOTS_DIR, { recursive: true });
    for (const width of [390, 1440]) {
      await owner.page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await owner.page.waitForTimeout(400);
      await at?.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await owner.page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}-${side.main}-${width}.png`), fullPage: true });
    }
  }

  test('guided flows: made before, kept through the off, live again with the switch, edited, and gone with it', async ({ browser }) => {
    const f = words.widgetFlows;
    const revisions = async () => (await q('SELECT count(*)::int AS n FROM public.widget_flow_revisions WHERE flow_id = $1', [flow]))[0].n;
    // Without the plan the owner reads them, and may only stop or delete them.
    let list = await flowsPage();
    await expect(list).toContainText(f.lockedNote);
    await expect(list.locator('[data-new-flow]')).toHaveCount(0);
    await shots('flows-locked');

    await flip(['visitor_flows'], true);
    const on = await visitor(browser);
    expect((on.config.flows as Row).ids).toEqual([flow]);
    await expect(on.plain).toHaveCount(0);
    await on.guided.click();
    await on.flowChoice.waitFor();
    await on.close();

    // The owner changes the text in a browser of their own, and publishes it.
    list = await flowsPage();
    await expect(list.locator('[data-new-flow]')).toBeVisible();
    await list.locator(`[data-flow="${flow}"]`).getByRole('button', { name: f.list.edit }).first().click();
    const editor = owner.page.locator('[data-flow-editor]');
    const first = editor.locator('[data-flow-step-card="orders01"]');
    if (await first.locator('[data-step-toggle]').getAttribute('aria-expanded') !== 'true') await first.locator('[data-step-toggle]').press('Enter');
    await first.locator('[data-step-text]').fill('E2E?');
    const frame = owner.page.frameLocator('[data-flow-preview] iframe');
    await expect(frame.locator('.gs-flow')).toContainText('E2E?');
    await frame.locator('[data-flow-choice="status01"]').click();
    await expect(frame.locator('.gs-flow')).toContainText('OK');
    // In the widget's own typeface, not the browser's.
    await expect.poll(() => frame.locator('.gs-flow').evaluate(() => [...document.fonts].filter((face) => face.status === 'loaded').map((face) => face.family.replace(/["']/g, '')))).toContain(side.main === 'fa' ? 'IRANSansWY' : 'InterWY');
    for (const width of [390, 1440]) {
      await owner.page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await owner.page.waitForTimeout(300);
      // Nothing of it runs out of a phone's screen.
      expect(await owner.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), String(width)).toBeLessThanOrEqual(1);
      expect(await editor.evaluate((el) => el.scrollWidth - el.clientWidth), String(width)).toBeLessThanOrEqual(1);
    }
    await shots('flows-editor');
    await editor.locator('[data-flow-publish]').click();
    await expect.poll(revisions).toBe(2);
    const changed = await visitor(browser);
    await changed.guided.click();
    await expect(changed.flowChoice).toBeVisible();
    await expect(changed.flow).toContainText('E2E?');
    await changed.close();

    const kept = await stored();
    await flip(['visitor_flows'], false);
    const off = await visitor(browser);
    expect(off.config).not.toHaveProperty('flows');
    await expect(off.guided).toHaveCount(0);
    await off.plain.click();
    await expect(off.flowChoice).toHaveCount(0);
    await off.close();
    expect(await stored()).toEqual(kept);
    expect(await revisions()).toBe(2);
    expect(owner.errors).toEqual([]);
  });

  /** Widget → Chat tools, as the owner sees it. */
  async function toolsPage() {
    await owner.page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/widget?tab=tools`, { waitUntil: 'domcontentloaded' });
    const tools = owner.page.locator('[data-chat-controls]');
    await tools.waitFor();
    return {
      tools,
      part: (name: string) => tools.locator(`[data-control-part="${name}"]`),
      look: (name: string) => tools.locator(`[data-rating-style="${name}"]`),
      locked: tools.locator('[data-locked-widget-features]'),
    };
  }

  test('the chat tools: each key alone brings its own part back as it was saved, the two mails bring none, and the owner changes them', async ({ browser }) => {
    test.setTimeout(240_000);
    const w = words.chatControls;
    const PARTS = ['menu', 'window', 'end', 'export'] as const;
    const KEYS = [...PARTS.map((name) => CONTROL_SWITCHES[name].planKey), RATING_STYLE_SWITCH.planKey];
    const saved = async () => (await q(`SELECT ${CONTROL_COLUMNS.join(', ')} FROM public.widget_settings WHERE workspace_id = $1`, [ws]))[0];
    /** What a new visitor's widget is told of them. */
    const given = async () => { const v = await visitor(browser); await v.close(); return v.config.controls as Row | undefined; };
    const kept = await saved();

    // Without the plan: what is stored is seen, said to reach nobody, and can only be turned off.
    let page = await toolsPage();
    for (const name of PARTS) {
      await expect(page.part(name).getByRole('switch'), name).toHaveAttribute('aria-checked', 'true');
      await expect(page.part(name).locator('[data-control-note]'), name).toHaveText(w.lockedKept);
    }
    for (const key of KEYS) await expect(page.locked, key).toContainText(capabilityLabel(key, side.main));
    await expect(page.look('numbers')).toHaveAttribute('aria-checked', 'true');
    await expect(page.look('faces')).toBeDisabled();
    await expect(page.tools.locator('[data-menu-item]')).toHaveCount(0);
    await shots('tools-locked');

    const on: Row = Object.fromEntries(PARTS.map((name) => [name, false]));
    for (const name of PARTS) {
      await flip([CONTROL_SWITCHES[name].planKey], true);
      on[name] = true;
      const controls = await given();
      expect(controls, name).toMatchObject(on);
      expect(controls, name).not.toHaveProperty('rating');
    }
    await flip([RATING_STYLE_SWITCH.planKey], true);
    expect(await given()).toMatchObject({ ...on, rating: 'numbers' });
    expect(await saved()).toEqual(kept);
    if (!VISITOR_EMAIL_FEATURES_ENABLED) {
      // A plan that names the two mails gives none of them, and nobody turns one on.
      await admin('PUT', `/api/plans/admin/${plan}`, { entitlements: { ...await entitlements(), ...Object.fromEntries(VISITOR_MAIL_PLAN_KEYS.map((key) => [key, true])) } });
      expect(JSON.stringify(await given())).not.toMatch(/transcript|reminder/i);
      for (const column of CONTROL_MAIL_COLUMNS) expect(await settings({ [column]: true }), column).toMatchObject({ status: 403, body: { error: 'visitor_email_disabled' } });
    }

    page = await toolsPage();
    await expect(page.tools.locator('[data-control-part]')).toHaveCount(PARTS.length + (VISITOR_EMAIL_FEATURES_ENABLED ? CONTROL_MAIL_COLUMNS.length : 0));
    await expect(page.tools.locator('[data-control-note]')).toHaveCount(0);
    await expect(page.locked).toHaveCount(0);
    for (const width of [390, 1440]) {
      await owner.page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await owner.page.waitForTimeout(300);
      // Nothing of it runs out of a phone's screen.
      expect(await owner.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), String(width)).toBeLessThanOrEqual(1);
      expect(await page.tools.evaluate((el) => el.scrollWidth - el.clientWidth), String(width)).toBeLessThanOrEqual(1);
    }
    await shots('tools');
    // The menu they get is drawn beside it: an item goes with its part.
    await expect(page.tools.locator('[data-menu-item="pdf"]')).toBeVisible();
    await page.part('export').getByRole('switch').click();
    await expect(page.tools.locator('[data-menu-item="pdf"]')).toHaveCount(0);
    await page.look('faces').click();
    const changed = { ...kept, chat_export_enabled: false, rating_style: 'faces' };
    await expect.poll(saved).toEqual(changed);
    expect(await given()).toMatchObject({ ...on, export: false, rating: 'faces' });

    await flip(KEYS, false);
    expect(await given()).toBeUndefined();
    expect(await saved()).toEqual(changed);
    // Without the plan each can be turned off, and not on again.
    for (const { column, planKey } of PARTS.map((name) => CONTROL_SWITCHES[name])) {
      expect((await settings({ [column]: false })).status, planKey).toBe(200);
      expect(await settings({ [column]: true }), planKey).toMatchObject({ status: 403, body: { error: 'plan_upgrade_required', denied: [planKey] } });
    }
    expect((await settings({ rating_style: 'auto' })).status).toBe(200);
    expect(await settings({ rating_style: 'stars' })).toMatchObject({ status: 403, body: { error: 'plan_upgrade_required', denied: [RATING_STYLE_SWITCH.planKey] } });
    // Nothing of it is left on the page but its name in another plan.
    page = await toolsPage();
    await expect(page.locked).toBeVisible();
    await expect(page.tools.locator('[data-control-part], [data-rating-style]')).toHaveCount(0);
    expect(owner.errors).toEqual([]);
  });

  /** Widget → Shopping, as the owner sees it. */
  async function shopPage() {
    await owner.page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/widget?tab=shop`, { waitUntil: 'domcontentloaded' });
    const shop = owner.page.locator('[data-widget-shop]');
    await shop.locator('[data-coupon]').waitFor();
    return { shop, part: (name: string) => shop.locator(`[data-shop-part="${name}"]`).getByRole('switch') };
  }

  test('shopping: each key alone brings its own part back as it was saved, and takes it away again', async ({ browser }) => {
    const w = words.widgetShop;
    const kept = await stored();
    // Without the plan: what is stored is seen, and can be turned off; the code can be read and deleted, not added to.
    let { shop, part } = await shopPage();
    await expect(shop).toContainText(COUPON);
    await expect(shop.locator('[data-new-coupon]')).toHaveCount(0);
    for (const name of Object.keys(SHOP_SWITCHES)) await expect(part(name), name).toBeEnabled();
    await expect(shop.locator('[data-locked-widget-features]')).toContainText(capabilityLabel('widget_cart', side.main));
    await shots('shop-locked');

    await flip(['widget_coupons'], true);
    let v = await visitor(browser);
    expect(v.config.shop).toMatchObject({ products: false, cart: false, coupons: true });
    // A code is given out one by one, never with the page.
    expect(JSON.stringify(v.config)).not.toContain(COUPON);
    await v.close();
    expect((await call('GET', `/api/widget-coupons/${ws}/sendable`)).coupons).toMatchObject([{ title: side.offer, code: COUPON }]);

    // The cart is nothing without the cards.
    await flip(['widget_cart'], true);
    v = await visitor(browser);
    expect(v.config.shop).toMatchObject({ products: false, cart: false, coupons: true });
    await v.close();
    await flip(['widget_product_cards'], true);
    v = await visitor(browser);
    expect(v.config.shop).toMatchObject({ products: true, cart: true, coupons: true });
    await v.close();
    expect(await stored()).toEqual(kept);

    // The owner writes another code in a browser of their own, and stops the first part of it.
    ({ shop, part } = await shopPage());
    await expect(shop.locator('[data-locked-widget-features]')).toHaveCount(0);
    await expect(shop.locator('[data-shop-stores]')).toContainText(w.stores.none);
    await shop.locator('[data-new-coupon]').click();
    const editor = owner.page.locator('[data-coupon-editor]');
    await editor.getByLabel(w.editor.code, { exact: true }).fill('E2E-SECOND');
    await editor.getByLabel(w.editor.title, { exact: true }).fill(side.offer);
    if (side.main === 'fa') {
      await editor.getByLabel(`${w.editor.endsAt}: ${w.editor.day}`).selectOption('1');
      await editor.getByLabel(`${w.editor.endsAt}: ${w.editor.month}`).selectOption('1');
      await editor.getByLabel(`${w.editor.endsAt}: ${w.editor.year}`).selectOption('1408');
    } else {
      await editor.getByLabel(w.editor.endsAt, { exact: true }).fill('2029-03-20T23:59');
    }
    for (const width of [390, 1440]) {
      await owner.page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await owner.page.waitForTimeout(300);
      // Nothing of it runs out of a phone's screen.
      expect(await editor.evaluate((el) => [el, el.querySelector('form')!].map((box) => box.scrollWidth - box.clientWidth > 1)), String(width)).toEqual([false, false]);
      const box = (await editor.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    await shots('shop-editor');
    await editor.getByRole('button', { name: w.editor.save }).click();
    await expect(editor).toHaveCount(0);
    await expect(shop.locator('[data-coupon]')).toHaveCount(2);
    const ends = (await q('SELECT ends_at FROM public.workspace_coupons WHERE workspace_id = $1 AND code = $2', [ws, 'E2E-SECOND']))[0].ends_at as Date;
    expect(ends.toISOString().slice(0, 7)).toBe('2029-03');
    for (const width of [390, 1440]) {
      await owner.page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await owner.page.waitForTimeout(300);
      expect(await owner.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), String(width)).toBeLessThanOrEqual(1);
    }
    await shots('shop');
    await part('products').click();
    await expect.poll(async () => (await stored()).shop_cards_enabled).toBe(false);
    v = await visitor(browser);
    expect(v.config.shop).toMatchObject({ products: false, cart: false, coupons: true });
    await v.close();

    await flip(['widget_product_cards', 'widget_cart', 'widget_coupons'], false);
    v = await visitor(browser);
    expect(v.config).not.toHaveProperty('shop');
    await v.close();
    expect((await stored()).shop_coupons_enabled).toBe(true);
    expect((await q('SELECT count(*)::int AS n FROM public.workspace_coupons WHERE workspace_id = $1', [ws]))[0].n).toBe(2);
    // Without the plan each can be turned off, and not on again.
    for (const { column, planKey } of Object.values(SHOP_SWITCHES)) {
      expect((await settings({ [column]: false })).status, planKey).toBe(200);
      expect(await settings({ [column]: true }), planKey).toMatchObject({ status: 403, body: { error: 'plan_upgrade_required', denied: [planKey] } });
    }
    expect(owner.errors).toEqual([]);
  });

  test('tickets: set up before, kept through the off, there with the switch, and one that was opened stays a chat', async ({ browser }) => {
    const w = words.widgetTickets;
    /** Widget → Tickets, as the owner sees it. */
    const ticketsPage = async () => {
      await owner.page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/widget?tab=tickets`, { waitUntil: 'domcontentloaded' });
      const section = owner.page.locator('[data-tickets-section]');
      await section.waitFor();
      return { section, mode: (name: string) => section.locator(`[data-ticket-mode="${name}"]`).getByRole('radio') };
    };
    const opened = () => q('SELECT t.reference, t.subject, c.status FROM public.visitor_tickets t JOIN public.conversations c ON c.id = t.conversation_id WHERE t.workspace_id = $1', [ws]);
    const kept = await stored();
    // Without the plan: said, with what is stored beside it.
    let page = await ticketsPage();
    await expect(page.section.locator('[data-tickets-locked]')).toContainText(w.notes.locked);
    await expect(page.mode('both')).toHaveAttribute('aria-checked', 'true');
    await shots('tickets-locked');

    await flip(['widget_tickets'], true);
    const on = await visitor(browser);
    expect(on.config.tickets).toMatchObject({ mode: 'both' });
    // The form is given out with the visitor's own tickets, never with the page.
    expect(JSON.stringify(on.config)).not.toContain(side.guided);
    await on.ticket.click();
    await expect(on.ticketIs('form')).toContainText(side.guided);
    await on.ticketField('subject').fill(side.topic);
    await on.ticketField('description').fill(side.plain);
    await on.ticketIs('form').locator('[data-ticket-do="send"]').click();
    await expect(on.ticketIs('done')).toBeVisible();
    await on.close();
    const [ticket] = await opened();
    expect(ticket).toMatchObject({ subject: side.topic, status: 'open' });
    page = await ticketsPage();
    await expect(page.section.locator('[data-tickets-locked]')).toHaveCount(0);

    await flip(['widget_tickets'], false);
    const off = await visitor(browser);
    expect(off.config).not.toHaveProperty('tickets');
    await expect(off.ticket).toHaveCount(0);
    await off.close();
    expect(await stored()).toEqual(kept);
    // What was opened stays in the Inbox, with what it is.
    expect(await opened()).toEqual([ticket]);
    expect(JSON.stringify((await call('GET', `/api/conversations?workspace_id=${ws}&scope=all`)).conversations)).toContain(ticket.reference);
    // Without the plan it can be turned off, in the page too, and not on again.
    page = await ticketsPage();
    await page.mode('off').click();
    await expect.poll(async () => (await stored()).ticket_mode).toBe('off');
    expect(await settings({ ticket_mode: 'both' })).toMatchObject({ status: 403, body: { error: 'plan_upgrade_required', denied: ['widget_tickets'] } });
    expect((await stored()).ticket_form).toEqual(kept.ticket_form);
  });

  test('calls: each key alone brings its own part back as it was saved, sharing with the platform\'s switch too, and takes it away again', async ({ browser }) => {
    const c = words.widgetCalls;
    const saved = async () => (await q('SELECT call_actions_enabled, call_screen_share_enabled FROM public.widget_settings WHERE workspace_id = $1', [ws]))[0];
    const kept = await saved();
    expect(kept).toEqual({ call_actions_enabled: true, call_screen_share_enabled: true });
    /** Widget → Behavior, as the owner sees it. */
    async function card() {
      await owner.page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/widget?tab=behavior`, { waitUntil: 'domcontentloaded' });
      const calls = owner.page.locator('[data-widget-calls]');
      await calls.locator('[data-call-part]').first().waitFor();
      return { calls, part: (name: keyof typeof CALL_SWITCHES) => calls.locator(`[data-call-part="${name}"]`).getByRole('switch') };
    }
    async function config() {
      const v = await visitor(browser);
      await v.close();
      return v.config;
    }
    await admin('PUT', '/api/call-center/admin/platform', { screen_share_enabled: false });
    // Without the plan: what is stored is seen, named as another plan's, and can be turned off.
    let { calls, part } = await card();
    for (const name of ['actions', 'share'] as const) {
      await expect(calls.locator('[data-locked-widget-features]')).toContainText(capabilityLabel(CALL_SWITCHES[name].planKey, side.main));
      await expect(part(name)).toHaveAttribute('aria-checked', 'true');
      await expect(part(name)).toBeEnabled();
    }
    await shots('calls-locked', calls);

    await flip(['widget_call_actions'], true);
    expect((await config()).calls).toMatchObject({ actions: true, share: false, shareStyleUrl: null });
    // Sharing waits for the Super Admin's own switch, and the page says so.
    await flip(['call_screen_share'], true);
    expect((await config()).calls).toMatchObject({ actions: true, share: false });
    ({ calls, part } = await card());
    await expect(calls.locator('[data-locked-widget-features]')).toHaveCount(0);
    await expect(calls).toContainText(c.needsPlan.split('{')[0]);
    for (const width of [390, 1440]) {
      await owner.page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await owner.page.waitForTimeout(300);
      expect(await owner.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), String(width)).toBeLessThanOrEqual(1);
    }
    await shots('calls', calls);
    await admin('PUT', '/api/call-center/admin/platform', { screen_share_enabled: true });
    expect((await config()).calls).toMatchObject({ actions: true, share: true });
    expect(await saved()).toEqual(kept);

    await flip(['widget_call_actions'], false);
    expect((await config()).calls).toMatchObject({ actions: false, share: true, styleUrl: null });
    await flip(['call_screen_share'], false);
    expect(await config()).not.toHaveProperty('calls');
    expect(await saved()).toEqual(kept);
    // Without the plan each can be turned off, and not on again.
    for (const { column, planKey } of Object.values(CALL_SWITCHES)) {
      expect((await settings({ [column]: false })).status, planKey).toBe(200);
      expect(await settings({ [column]: true }), planKey).toMatchObject({ status: 403, body: { error: 'plan_upgrade_required', denied: [planKey] } });
    }
    await admin('PUT', '/api/call-center/admin/platform', { screen_share_enabled: false });
    expect(owner.errors).toEqual([]);
  });
});
