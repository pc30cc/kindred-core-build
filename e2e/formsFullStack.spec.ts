/**
 * The workspace's own forms on the real stack (E2E_FULL_STACK=1:
 * e2e/harness/setupFullStack.ts; docs/visitor-widget/P3A.md): the owner builds a form in the panel with
 * the keyboard, an operator sends it into a chat, the visitor fills it in with
 * the keyboard in the shipped widget, and the panel shows what came back.
 * Both editions, all six templates.
 *
 * This file runs a server of its own. Stubbed: the visitor's site, and the
 * network where a case cuts it.
 */
import { test, expect, type Browser, type BrowserContext, type Locator, type Page, type Route } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { widgetFormsEn, widgetFormsFa } from '../src/i18n/widgetForms';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '../src/lib/widgetEmbed';
import { API, buildWidgets, FILES, SITE, wordsOf, type LanguageBuild } from './harness/languageWidget';

const ROOT = process.cwd();
const DSN = (process.env.E2E_PG_SUPERUSER_DSN || 'postgres://app_test:app_test@127.0.0.1:5432/postgres')
  .replace(/\/[^/]*$/, `/${process.env.E2E_DB_NAME || 'gv_e2e_stack'}`);
const PORT = Number(process.env.E2E_FORMS_PORT || 24163);
const MANIFEST_PORT = PORT + 1;
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const SLUG = 'forms-e2e';
/** An address of Cloudflare's: only behind one is the visitor's country believed. */
const EDGE = '173.245.48.1';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAKAAAAB4CAIAAAD6wG44AAAA6klEQVR42u3TwQnAIBBFQRVblFRhNbnagKQBC7CwnJOzEIjzGlj4w8Y2R9B/SyYALMACLMACLMACDFiABViABViABRiwAAuwAAuwAAuwAAMWYAEWYAEWYL3LXx0+r77b1rUcPliABViAAQuwAAuwAAuwAAMWYAEWYAEWYAEWYMACLMACLMACLMCABViABViABViAAQuwAAuwAAuwAAswYAEWYAEWYAEWYMACLMACLMACLMCABViABViAtbbY5rCCDxZgARZgARZgAQYswAIswAIswAIMWIAFWIAFWIAFWIABC7AAC7AAC7Ae3elGCCEcSWJlAAAAAElFTkSuQmCC', 'base64');

interface Runtime {
  ports: { gateway: number; proxy: number };
  superAdmin: { token: string };
  workspaceAdmin: { userId: string; token: string };
  serviceRoleKey: string;
  anonKey: string;
}
type Row = Record<string, unknown>;
interface Asked { method: string; path: string; body: Row }

for (const side of [
  {
    edition: 'international', build: 'respok', region: 'multi', active: ['en', 'tr'], main: 'en', locale: 'en-US', templates: ['intl', 't1-intl', 't2-intl'], words: widgetFormsEn,
    text: {
      form: 'About your order', order: 'Order number', day: 'Delivery day', reach: 'How should we answer?', mail: 'Your address for invoices', tel: 'Number for the courier',
      offers: 'Send me offers once a month', terms: 'I accept the delivery terms', topics: 'What is it about?', a: 'Price', b: 'Delivery', size: 'Parcel size', small: 'Small', large: 'Large',
      plan: 'Speed', fast: 'Express', slow: 'Standard', gift: 'It is a gift', note: 'Anything else?', dept: 'Which team?', sales: 'Sales', support: 'Support', photo: 'Photo of the parcel',
      company: 'Company',
    },
    date: { day: '21', month: '3', year: '2026', iso: '2026-03-21', shown: 'March 21, 2026' },
  },
  {
    edition: 'iran', build: 'iran', region: 'iran', active: ['fa'], main: 'fa', locale: 'fa-IR', templates: ['default', 't1', 't2'], words: widgetFormsFa,
    text: {
      form: 'درباره‌ی سفارش شما', order: 'شماره‌ی سفارش', day: 'روز تحویل', reach: 'از چه راهی پاسخ بدهیم؟', mail: 'ایمیل برای صورت‌حساب', tel: 'تلفن برای پیک',
      offers: 'ماهی یک بار پیشنهادها را برایم بفرستید', terms: 'شرایط ارسال را می‌پذیرم', topics: 'درباره‌ی چیست؟', a: 'قیمت', b: 'ارسال', size: 'اندازه‌ی بسته', small: 'کوچک', large: 'بزرگ',
      plan: 'سرعت', fast: 'فوری', slow: 'عادی', gift: 'هدیه است', note: 'نکته‌ی دیگری هست؟', dept: 'کدام بخش؟', sales: 'فروش', support: 'پشتیبانی', photo: 'عکس بسته',
      company: 'نام شرکت',
    },
    date: { day: '۱', month: '1', year: '۱۴۰۵', iso: '2026-03-21', shown: '۱ فروردین ۱۴۰۵' },
  },
] as const) test.describe(`forms (real stack), ${side.edition}`, () => {
  const { text } = side;
  const form = wordsOf(side.main, 'form');
  test.skip(process.env.E2E_FULL_STACK !== '1', 'needs E2E_FULL_STACK=1');
  test.describe.configure({ mode: 'serial', timeout: 120_000 });

  let rt: Runtime;
  let db: Pool;
  let server: ChildProcess;
  let manifest: Server;
  let build: LanguageBuild;
  let log = '';
  let files = '';
  let operator: { page: Page; context: BrowserContext; errors: string[] };
  const entitlements = {
    chat: true, chat_widget: true, visitor_tracking: true, widget_appearance: true, widget_prechat_form: true, widget_business_hours: true,
    widget_attachments: true, advanced_forms: true, widget_visitor_languages: true,
  };
  const [plan, ws] = [randomUUID(), randomUUID()];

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
  const newForm = async (placement: string, name: string, fields: Row[], title = '') => (await call('POST', `/api/widget-forms/${ws}`, { placement, name, document: { title, intro: '', fields } })).form as Row;
  const submissions = (placement: string) => q(`SELECT * FROM public.widget_form_submissions WHERE workspace_id = $1 AND placement = $2 ORDER BY created_at`, [ws, placement]);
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
    const owner = rt.workspaceAdmin.userId;
    await q(`INSERT INTO public.user_phone_verifications (user_id, phone_e164, phone_verified_at) VALUES ($1, '+989120000000', now()) ON CONFLICT (user_id) DO UPDATE SET phone_verified_at = now()`, [owner]);
    await q(`INSERT INTO public.billing_plans (id, name, slug, entitlements, limits) VALUES ($1, 'Forms', $2, $3, '{"storage_mb": 100}')`, [plan, SLUG, entitlements]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, SLUG, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, owner]);
    await q('INSERT INTO public.widget_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [ws]);
    await q(
      `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status) VALUES ($1, $2, 'active')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [ws, plan]);
    for (const name of [text.sales, text.support]) await q(`INSERT INTO public.workspace_departments (workspace_id, name) VALUES ($1, $2)`, [ws, name]);
    // Visitors' files, in a folder of this run.
    files = mkdtempSync(path.join(tmpdir(), 'forms-e2e-files-'));
    await q(`INSERT INTO public.app_runtime_config (key, value) VALUES ('default_storage_provider', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [{ provider_name: 'local', config: { local_path: files, public_url: 'https://files.widget.test' } }]);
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
      prechat_name_policy: 'default_on', prechat_email_policy: 'default_off', prechat_phone_policy: 'default_off',
    });
    await admin('PUT', '/api/admin/management/platform-settings', { region_mode: side.region, active_locales: side.active, default_locale: side.main });
    const catalog = await admin('GET', '/api/admin/widget-catalog') as { defaultId: string; templates: { id: string }[] };
    await admin('PUT', '/api/admin/widget-catalog', { defaultId: catalog.defaultId, templates: catalog.templates.map(({ id }) => ({ id, enabled: true })) });
    await settings({ enabled: true, brand_name: 'Shop', attachments_enabled: true, chat_enabled: true });
    await call('PUT', `/api/widget-settings/${ws}/prechat`, { prechat_timing: 'never', ask_name: false, ask_email: false, ask_phone: false, require_name: false, require_email: false, require_phone: false });
    operator = await panel(browser);
  });

  test.afterAll(async () => {
    await operator?.context.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined);
    await operator?.context.close().catch(() => undefined);
    if (server && server.exitCode === null) {
      server.kill('SIGTERM');
      await once(server, 'exit');
    }
    manifest?.close();
    build?.cleanup();
    if (files) rmSync(files, { recursive: true, force: true });
    if (!db) return;
    for (const sql of [
      `DELETE FROM public.app_runtime_config WHERE key = 'default_storage_provider'`,
      'DROP FUNCTION IF EXISTS public.check_module_access(uuid, text), public.check_workspace_entitlement(uuid, text), public.workspace_owner_phone_verified(uuid)',
      `UPDATE public.widget_edition_settings SET visitor_languages = '{}', chat_templates = '{}'`,
      `UPDATE public.platform_settings SET region_mode = 'multi', active_locales = '{en}'`,
    ]) await q(sql).catch(() => undefined);
    await q('DELETE FROM public.workspaces WHERE id = $1', [ws]).catch(() => undefined);
    await q('DELETE FROM public.billing_plans WHERE id = $1', [plan]).catch(() => undefined);
    await db.end();
  });

  /** The owner's panel, answered by this file's own server; `phone`: the web screens the phones' shell shows. */
  async function panel(browser: Browser, phone = false) {
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 780 } : { width: 1440, height: 900 }, locale: side.locale });
    if (phone) {
      await context.addInitScript((locale) => {
        Object.assign(window, { CapacitorCustomPlatform: { name: 'ios', plugins: {} }, Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' } });
        localStorage.setItem('app-locale-choice', locale);
      }, side.main);
      await context.route('**/runtime-config.js', (r) => r.fulfill({
        contentType: 'application/javascript', body: `window.__APP_RUNTIME_CONFIG__ = { mobileApiBaseUrl: 'http://localhost:${rt.ports.proxy}', defaultLocale: '${side.main}' };`,
      }));
    }
    const token = rt.workspaceAdmin.token;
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

  /** A visitor's browser on the site, and everything it asked for. */
  async function visitor(browser: Browser, o: { width?: number } = {}) {
    const context = await browser.newContext({
      viewport: { width: o.width ?? 390, height: 780 }, locale: side.locale,
    });
    const page = await context.newPage();
    // From the start, and for good: Playwright starts to intercept a chooser with its first listener, and a
    // press while it does opens one that it never reports (6 of 60 times on a bare page).
    page.on('filechooser', () => {});
    const errors: string[] = [];
    const asked: Asked[] = [];
    /** Answers a request itself, once it says so. */
    const cut: Array<(r: Route, request: Asked) => Promise<boolean>> = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const urls = resolveWidgetUrls({ widget_loader_base_url: FILES, widget_asset_base_url: FILES, widget_public_base_url: FILES, widget_api_base_url: API });
    const snippet = buildWidgetEmbedSnippet(urls, { variant: 'window', workspaceId: ws });
    await context.route('**/*', async (r: Route) => {
      const url = new URL(r.request().url());
      if (url.origin === API || url.origin === FILES) {
        let body: Row = {};
        try { body = JSON.parse(r.request().postData() || '{}') as Row; } catch { /* a file */ }
        const request = { method: r.request().method(), path: url.pathname, body };
        asked.push(request);
        for (const one of cut) if (await one(r, request)) return undefined;
      }
      if (url.origin === API) {
        const headers = { ...r.request().headers(), 'x-forwarded-for': EDGE };
        // (A page that left meanwhile takes its request along.)
        const answer = await r.fetch({ url: `http://127.0.0.1:${PORT}${url.pathname}${url.search}`, headers }).catch(() => null);
        return (answer ? r.fulfill({ response: answer }) : r.abort()).catch(() => undefined);
      }
      if (url.origin === FILES) {
        const file = path.join(build.dist, url.pathname);
        if (!existsSync(file)) return r.fulfill({ status: 404, body: '' });
        return r.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: readFileSync(file) });
      }
      if (url.origin !== SITE) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html lang="${side.main}" dir="${side.main === 'fa' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Site</title><link rel="icon" href="data:,">${snippet}</head><body><h1>Shop</h1></body></html>` });
    });
    const w = page.locator('gs-widget');
    const load = async () => {
      await page.goto(`${SITE}/?utm_source=letter`, { referer: 'https://search.example/' });
      await w.locator('.launcher:not(.pending)').waitFor();
    };
    const showChat = () => page.evaluate(() => (window as unknown as { __gs_runtime: { _instance: { setTab(t: string): void } } }).__gs_runtime._instance.setTab('chat'));
    const openChat = async () => {
      await w.locator('.launcher').press('Enter');
      await w.locator('.panel.visible').waitFor();
      // (A visitor with a conversation is back in it by themselves.)
      await w.locator('.home-root:not(.wy-skeleton), [data-msg-input]').first().waitFor();
      await showChat();
      // (The panel places the focus itself, a moment after it opened.)
      await page.waitForTimeout(400);
    };
    const input = w.locator('[data-msg-input]');
    const chat = w.locator('[data-gs-form="chat"] .gs-form');
    return {
      page, context, errors, asked, cut, w, load, openChat, showChat, input, chat,
      /** One field of the form in the thread, by its id. */
      field: (id: string, part = '') => chat.locator(`[id$="-${id}${part}"]`),
      errorOf: (id: string) => chat.locator(`[id$="-${id}-e"]`),
      async says(words: string) {
        await expect(input).toBeEnabled();
        await input.fill(words);
        await input.press('Enter');
        const found = () => q(`SELECT c.id FROM public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE c.workspace_id = $1 AND m.body = $2`, [ws, words]);
        await expect.poll(async () => (await found()).length).toBe(1);
        return String((await found())[0].id);
      },
    };
  }
  type Visitor = Awaited<ReturnType<typeof visitor>>;

  /** The widget as it is now set: a page load until the config says `ready`. */
  async function loads(who: Visitor, ready: (config: Row) => boolean) {
    await expect(async () => {
      let config: Row = {};
      const heard = who.page.waitForResponse((r) => /\/api\/widget\/(boot|bootstrap)$/.test(new URL(r.url()).pathname));
      await who.load();
      config = ((await (await heard).json()) as { config?: Row }).config ?? {};
      expect(ready(config), JSON.stringify({ templateId: config.templateId, forms: config.forms }).slice(0, 600)).toBe(true);
    }).toPass({ timeout: 30_000 });
  }

  /** SHOTS_DIR: pictures for the eye. */
  async function shot(name: string, page: Page, widths = [390, 320], at?: Locator) {
    const dir = process.env.SHOTS_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const before = page.viewportSize()!;
    for (const width of widths) {
      await page.setViewportSize({ width, height: width > 500 ? 900 : 780 });
      await page.waitForTimeout(350);
      await at?.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: path.join(dir, `${side.edition}-${name}-${width}.png`) });
    }
    await page.setViewportSize(before);
  }

  /** Nothing of the forms is wider than what holds it, at 390 and 320 px. */
  async function fits(who: Visitor) {
    const before = who.page.viewportSize()!;
    for (const width of [390, 320]) {
      await who.page.setViewportSize({ width, height: 780 });
      await expect.poll(() => who.w.evaluate((host) => {
        const out: string[] = [];
        host.shadowRoot!.querySelectorAll('.gs-form, .gs-form *, .gs-form-line, .gs-form-line *').forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && !el.classList.contains('gf-x') && (r.left < -1 || r.right > innerWidth + 1)) out.push(`${el.className} ${r.left}-${r.right}`);
        });
        return out;
      }), `${width}px`).toEqual([]);
    }
    await who.page.setViewportSize(before);
  }

  /** Tab (or Shift+Tab) until `id` has the focus: never the mouse. */
  async function tabTo(who: Visitor, selector: string) {
    const reached = () => who.w.evaluate((host, css) => !!host.shadowRoot!.activeElement?.matches(css), selector);
    for (let i = 0; i < 60; i += 1) {
      if (await reached()) return;
      await who.page.keyboard.press('Tab');
    }
    expect(await reached(), `${selector} is reached with Tab`).toBe(true);
  }

  test('the owner builds a form with the keyboard alone, and it is saved in the order they gave it', async () => {
    const { page } = operator;
    await page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/widget?tab=prechat`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-new-form="chat"]').waitFor({ timeout: 45_000 });
    await page.locator('[data-new-form="chat"]').focus();
    await page.keyboard.press('Enter');
    const editor = page.locator('[data-form-editor="chat"]');
    await editor.locator('[data-form-name]').focus();
    await page.keyboard.type(text.form);
    await editor.locator('[data-form-text="title"]').focus();
    await page.keyboard.type(text.form);
    for (const [type, label] of [['date', text.day], ['short_text', text.order], ['agreement', text.terms]] as const) {
      await editor.locator('[data-add-field]').focus();
      await page.keyboard.press('Enter');
      const item = page.locator(`[data-add-field-type="${type}"]`);
      await item.waitFor();
      await expect(async () => {
        if (!(await item.evaluate((el) => el === document.activeElement))) await page.keyboard.press('ArrowDown');
        await expect(item).toBeFocused({ timeout: 80 });
      }).toPass({ timeout: 10_000, intervals: [1] });
      await page.keyboard.press('Enter');
      // The new field's label has the focus: it is written at once.
      await expect(editor.locator(`[data-field-type="${type}"] [data-field-label]`)).toBeFocused();
      await page.keyboard.type(label);
    }
    await editor.locator('[data-field-type="short_text"] [data-field-move="up"]').focus();
    await page.keyboard.press('Enter');
    await expect(editor.locator('[data-form-field]').first()).toHaveAttribute('data-field-type', 'short_text');
    // The first row cannot go further up: its other button keeps the focus.
    await expect(editor.locator('[data-field-type="short_text"] [data-field-move="down"]')).toBeFocused();
    await shot('panel-editor', page, [1440, 390, 320]);
    await editor.locator('[data-form-save]').focus();
    await page.keyboard.press('Enter');
    await expect(editor).toHaveCount(0);
    const [saved] = await q(`SELECT document FROM public.widget_forms WHERE workspace_id = $1 AND placement = 'chat'`, [ws]);
    const { fields } = saved.document as { fields: Row[] };
    expect(fields.map((f) => [f.type, f.label])).toEqual([['short_text', text.order], ['date', text.day], ['agreement', text.terms]]);
    await shot('panel-forms', page, [1440, 390, 320], page.locator('[data-widget-forms]'));
    expect(operator.errors).toEqual([]);
  });

  test('a form sent from the inbox: every kind of field by the keyboard, a cut upload, a lost answer, one submission', async ({ browser }) => {
    const doc = [
      { id: 'orderno1', type: 'short_text', label: text.order, state: 'required', editable: true },
      { id: 'notes001', type: 'long_text', label: text.note, state: 'optional' },
      { id: 'delivery', type: 'date', label: text.day, state: 'required' },
      { id: 'parcel01', type: 'dropdown', label: text.size, state: 'optional', options: [{ id: 'small001', label: text.small }, { id: 'large001', label: text.large }] },
      { id: 'speed001', type: 'radio', label: text.plan, state: 'required', options: [{ id: 'fast0001', label: text.fast }, { id: 'slow0001', label: text.slow }] },
      { id: 'topics01', type: 'multi_select', label: text.topics, state: 'optional', options: [{ id: 'price001', label: text.a }, { id: 'deliv001', label: text.b }] },
      { id: 'agift001', type: 'checkbox', label: text.gift, state: 'optional' },
      { id: 'dept0001', type: 'department', label: text.dept, state: 'optional' },
      { id: 'photo001', type: 'attachment', label: text.photo, state: 'optional' },
      { id: 'reachby1', type: 'contact_preference', label: text.reach, state: 'optional' },
      { id: 'mailadd1', type: 'email', label: text.mail, state: 'optional' },
      { id: 'phonenr1', type: 'phone', label: text.tel, state: 'optional' },
      { id: 'offers01', type: 'agreement', label: text.offers, state: 'optional', purpose: 'marketing', url: 'https://site.test/offers' },
      { id: 'terms001', type: 'agreement', label: text.terms, state: 'required', purpose: 'terms' },
      { id: 'hidden01', type: 'short_text', label: 'Kept for later', state: 'hidden' },
    ];
    const [{ id: formId, revision }] = await q(`SELECT id, revision FROM public.widget_forms WHERE workspace_id = $1 AND placement = 'chat'`, [ws]);
    const document = { title: text.form, intro: '', fields: doc };
    await call('PUT', `/api/widget-forms/${ws}/${formId}`, { expected_revision: revision, document });

    const who = await visitor(browser);
    await who.load();
    await who.openChat();
    const conversation = await who.says(`order-${side.main}`);
    // A department is offered once somebody works in it (from now on, so that this chat began without choosing one).
    const staffed = async (ids: string[]) => {
      for (const { id } of await q(`SELECT id FROM public.workspace_departments WHERE workspace_id = $1`, [ws])) await call('PUT', `/api/workspace-departments/${ws}/${id}/members`, { user_ids: ids });
    };
    await staffed([rt.workspaceAdmin.userId]);
    const { page } = operator;
    await page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/inbox?c=${conversation}`, { waitUntil: 'domcontentloaded' });
    await page.locator(`[data-conv-id="${conversation}"][data-state="selected"]`).waitFor({ timeout: 45_000 });
    await page.locator('[data-send-form]').click();
    await shot('panel-send', page, [1440]);
    await page.locator(`[data-send-form-id="${formId}"]`).click();
    await expect(who.chat).toBeVisible({ timeout: 30_000 });
    // Marketing is never ticked beforehand, and a hidden field is not in the browser at all.
    await expect(who.field('offers01')).not.toBeChecked();
    await expect(who.chat).not.toContainText('Kept for later');
    await shot('chat-form', who.page);
    await fits(who);

    const keys = who.page.keyboard;
    const at = (id: string, part = '') => tabTo(who, `[id$="-${id}${part}"]`);
    // Sent empty: every missing answer is said, and the first one has the focus.
    await who.field('orderno1').focus();
    await keys.press('Enter');
    await expect(who.errorOf('orderno1')).toHaveText(form.field_required);
    await expect(who.errorOf('terms001')).toHaveText(form.field_required);
    await expect(who.errorOf('offers01')).toBeEmpty();
    await expect(who.field('orderno1')).toBeFocused();
    await shot('chat-form-errors', who.page);

    await keys.type('A-12');
    await at('notes001');
    await keys.type('1');
    for (const part of ['day', 'month', 'year'] as const) {
      await tabTo(who, `[id$="-delivery-${part}"]`);
      if (part === 'month') for (let i = 0; i < Number(side.date.month); i += 1) await keys.press('ArrowDown');
      else await who.page.keyboard.insertText(side.date[part]);
      // (The parts stand in the order the language writes a day.)
      await who.field('orderno1').focus();
    }
    await at('parcel01');
    await keys.press('ArrowDown');
    await keys.press('ArrowDown');
    await at('speed001', '-0');
    await keys.press('Space');
    await at('topics01', '-1');
    await keys.press('Space');
    await at('agift001');
    await keys.press('Space');
    await at('dept0001');
    await keys.press('ArrowDown');

    // The connection drops while the photo is on its way; the same file goes again, the answers stay.
    let drops = 1;
    who.cut.push(async (r, request) => {
      if (!/\/attachments\/[^/]+\/upload$/.test(request.path) || !drops) return false;
      drops -= 1;
      await r.abort('connectionreset');
      return true;
    });
    await at('photo001');
    // One press opens it.
    const chooser = who.page.waitForEvent('filechooser', { timeout: 10_000 });
    await keys.press('Enter');
    await (await chooser).setFiles({ name: 'crack.png', mimeType: 'image/png', buffer: PNG });
    await expect(who.chat.locator('.gf-fs')).toContainText(form.fileFailed);
    await shot('chat-form-upload', who.page, [390]);
    await tabTo(who, '.gf-fl .gf-t');
    await keys.press('Enter');
    await expect(who.chat.locator('.gf-fs')).toContainText(form.fileAttached, { timeout: 15_000 });
    await expect(who.field('orderno1')).toHaveValue('A-12');

    // "By email", and no address anywhere: said at the field, and nothing is sent.
    await at('reachby1', '-0');
    await keys.press('ArrowDown');
    await expect(who.field('reachby1', '-1')).toBeChecked();
    await at('terms001');
    await keys.press('Space');
    await tabTo(who, '.gf-go');
    await keys.press('Enter');
    await expect(who.errorOf('reachby1')).toHaveText(form.contact_missing);
    expect(who.asked.filter((r) => /\/submissions$/.test(r.path))).toEqual([]);
    expect(await submissions('chat')).toEqual([]);
    await at('mailadd1');
    await keys.type('visitor@example.com');
    await at('phonenr1');
    await who.page.keyboard.insertText(side.main === 'fa' ? '۰۹۱۲۰۰۰۰۰۰۰' : '+15550100200');

    // The owner saves the form meanwhile: the visitor is told, keeps the answers and sends again.
    const [{ revision: now }] = await q(`SELECT revision FROM public.widget_forms WHERE id = $1`, [formId]);
    await call('PUT', `/api/widget-forms/${ws}/${formId}`, { expected_revision: now, document: { ...document, fields: doc.map((f) => (f.id === 'notes001' ? { ...f, help: 'New' } : f)) } });
    await tabTo(who, '.gf-go');
    await keys.press('Enter');
    await expect(who.chat.locator('.gf-n')).toHaveText(form.changed);
    await expect(who.field('orderno1')).toHaveValue('A-12');
    expect(await submissions('chat')).toEqual([]);

    // Pressed twice, and the answer to it is lost: it says so, and the next press finds it done.
    let lost = 1;
    who.cut.push(async (r, request) => {
      if (!/\/submissions$/.test(request.path) || !lost) return false;
      lost -= 1;
      await r.fetch({ url: `http://127.0.0.1:${PORT}${request.path}`, headers: { ...r.request().headers(), 'x-forwarded-for': EDGE } });
      await r.abort('connectionreset');
      return true;
    });
    await who.chat.locator('.gf-go').dblclick();
    await expect(who.chat.locator('.gf-n')).toHaveText(form.failed, { timeout: 15_000 });
    await expect(who.chat.locator('.gf-go')).toBeEnabled();
    await tabTo(who, '.gf-go');
    await keys.press('Enter');
    await expect(who.w.locator('.gs-form-line')).toContainText(form.sent, { timeout: 15_000 });
    await expect(who.chat).toHaveCount(0);

    const rows = await submissions('chat');
    expect(rows).toHaveLength(1);
    const answers = Object.fromEntries((rows[0].answers as Row[]).map((a) => [a.field, a.value]));
    const [dept] = await q(`SELECT id FROM public.workspace_departments WHERE id = $1`, [answers.dept0001]);
    expect(dept).toBeTruthy();
    expect(answers).toMatchObject({
      orderno1: 'A-12', notes001: '1', delivery: side.date.iso, parcel01: 'large001', speed001: 'fast0001', topics01: ['deliv001'], agift001: true,
      reachby1: 'email', mailadd1: 'visitor@example.com', phonenr1: side.main === 'fa' ? '09120000000' : '+15550100200', offers01: false, terms001: true,
    });
    expect(answers).not.toHaveProperty('hidden01');
    expect(await q(`SELECT status FROM public.conversation_attachments WHERE id = $1`, [answers.photo001])).toEqual([{ status: 'attached' }]);
    const [message] = await q(`SELECT count(*)::int AS n, max(body) AS body FROM public.conversation_messages WHERE conversation_id = $1 AND metadata->>'kind' = 'form_answers'`, [conversation]);
    expect(message.n).toBe(1);
    expect(message.body).toContain(side.date.shown);
    // What was agreed to stays with the answers: the sentence, its language, its link.
    expect((rows[0].answers as Row[]).filter((a) => a.type === 'agreement')).toEqual([
      { field: 'offers01', type: 'agreement', label: text.offers, value: false, purpose: 'marketing', language: side.main, url: 'https://site.test/offers' },
      { field: 'terms001', type: 'agreement', label: text.terms, value: true, purpose: 'terms', language: side.main },
    ]);
    await expect(who.w.locator('.msg-row').getByText(side.date.shown)).toHaveCount(1);
    await shot('chat-form-sent', who.page);
    await fits(who);

    // The panel reads it as it was given; a change the visitor makes shows as one.
    const card = page.locator('[data-form-answers]');
    await expect(card).toContainText(side.date.shown, { timeout: 20_000 });
    await expect(card).toContainText('crack.png');
    await card.scrollIntoViewIfNeeded();
    await shot('panel-answers', page, [1440]);
    await who.w.locator('.gs-form-line button').click();
    await expect(who.field('orderno1')).toHaveValue('A-12');
    await expect(who.field('delivery-day')).toHaveCount(0);
    await who.field('orderno1').fill('A-13');
    await who.chat.locator('.gf-go').click();
    await expect.poll(async () => ((await submissions('chat'))[0].answers as Row[]).find((a) => a.field === 'orderno1')?.value).toBe('A-13');
    await expect(card).toContainText('A-13', { timeout: 20_000 });
    await expect(card).toContainText(side.words.answers.changed);
    expect(await submissions('chat')).toHaveLength(1);
    expect(who.errors).toEqual([]);
    expect(operator.errors).toEqual([]);
    await who.context.close();
    await staffed([]);
  });

  test('the contact’s own page and the phone’s screens: the same answers, and a form sent from the phone', async ({ browser }) => {
    const [{ conversation_id: conversation, contact_id: contact }] = await submissions('chat');
    const [{ id: formId }] = await q(`SELECT id FROM public.widget_forms WHERE workspace_id = $1 AND placement = 'chat'`, [ws]);
    const to = (path: string) => `http://localhost:${rt.ports.proxy}/${SLUG}/${path}`;
    /** What was filled in, on this page: whole, and nothing of it wider than a narrow screen. */
    const answered = async (page: Page) => {
      const card = page.locator('[data-form-answers]');
      await expect(card).toContainText('A-13', { timeout: 45_000 });
      await expect(card).toContainText('crack.png');
      const before = page.viewportSize()!;
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 780 });
        await expect.poll(() => card.evaluate((el) => [el, ...el.querySelectorAll('*')].filter((one) => { const r = one.getBoundingClientRect(); return r.width > 0 && (r.left < 0 || r.right > innerWidth); }).length), `${width}px`).toBe(0);
      }
      await page.setViewportSize(before);
      return card;
    };
    const { page } = operator;
    await page.goto(to(`contacts/${contact}`), { waitUntil: 'domcontentloaded' });
    await shot('panel-contact-answers', page, [1440, 390, 320], await answered(page));

    const phone = await panel(browser, true);
    await phone.page.goto(to(`inbox/${conversation}`), { waitUntil: 'domcontentloaded' });
    const send = phone.page.locator('[data-send-form]');
    await expect(send).toBeVisible({ timeout: 45_000 });
    await phone.page.getByRole('button', { name: 'Actions' }).click();
    await phone.page.getByRole('menuitem', { name: side.words.answers.title }).click();
    const sheet = phone.page.getByRole('dialog', { name: side.words.answers.title });
    await expect(sheet).toBeVisible();
    await answered(phone.page);
    await shot('phone-answers', phone.page);
    await sheet.locator('[data-slot="sheet-close"]').click();
    await expect(sheet).toHaveCount(0);

    // A form goes alone: words in the box take its button's room, and stay where they are.
    const requests = async () => (await q(`SELECT metadata->>'form_id' AS form FROM public.conversation_messages WHERE conversation_id = $1 AND metadata->>'kind' = 'form_request'`, [conversation])).map((m) => m.form);
    expect(await requests()).toEqual([formId]);
    const box = phone.page.locator('textarea');
    await box.fill('One moment');
    await expect(send).toBeHidden();
    await box.fill('');
    await shot('phone-thread', phone.page);
    await send.click();
    await phone.page.locator(`[data-send-form-id="${formId}"]`).click();
    await expect.poll(requests).toEqual([formId, formId]);
    await expect(phone.page.locator('p', { hasText: `${text.form} ${text.order} ${text.note}` })).toHaveCount(2, { timeout: 20_000 });

    await phone.page.goto(to(`contacts/${contact}`), { waitUntil: 'domcontentloaded' });
    await shot('phone-contact-answers', phone.page, [390, 320], await answered(phone.page));
    // (The shell's own plugins are not in a browser.)
    expect(phone.errors.filter((e) => !/is not implemented on ios/.test(e))).toEqual([]);
    expect(operator.errors).toEqual([]);
    await phone.context.close();
  });

  test('before a chat, in it and while the team is away: the workspace’s own fields in every template', async ({ browser }) => {
    const own = { id: 'company1', type: 'short_text', label: text.company, state: 'required' };
    const offers = { id: 'offers01', type: 'agreement', label: text.offers, state: 'optional', purpose: 'marketing' };
    await newForm('prechat', 'Before', [own, offers]);
    await newForm('offline', 'Away', [own]);
    const [{ id: formId }] = await q(`SELECT id FROM public.widget_forms WHERE workspace_id = $1 AND placement = 'chat'`, [ws]);
    const open = { enabled: false };
    const closed = { enabled: true, timezone: 'UTC', weekly: { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] } };
    const left = async (template: string) => (await q(`SELECT count(*)::int AS n FROM public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE c.workspace_id = $1 AND m.body LIKE $2`, [ws, `away-${template}%`]))[0].n;
    for (const [i, template] of side.templates.entries()) {
      await settings({ widget_template_id: template, business_hours: open });
      await call('PUT', `/api/widget-settings/${ws}/prechat`, { prechat_timing: 'always', ask_name: true, require_name: true });
      const who = await visitor(browser);
      await loads(who, (c) => c.templateId === template && !!(c.forms as Row)?.prechat);
      await who.openChat();

      // Before the chat: the form's own field and the workspace's, checked together.
      const before = who.w.locator('[data-gs-form="prechat"] .gs-form');
      const name = who.w.locator('[data-prechat="name"]');
      if (!(await before.isVisible())) {
        await expect(name).toBeVisible();
        await name.fill('Sam');
      }
      await expect(name.or(before).first()).toBeVisible();
      await shot(`${template}-prechat`, who.page);
      if (await name.isVisible()) await name.fill('Sam');
      await who.w.locator('[data-prechat-submit]:visible').click();
      await expect(before).toBeVisible();
      if (!(await before.locator('.gf-e:not(:empty)').count())) await who.w.locator('[data-prechat-submit]:visible').click();
      await expect(before.locator('[id$="-company1-e"]')).toHaveText(form.field_required);
      await expect(before.locator('input[id$="-company1"]'), template).toBeFocused();
      expect(await submissions('prechat')).toHaveLength(i);
      await shot(`${template}-prechat-fields`, who.page);
      await fits(who);
      await before.locator('input[id$="-company1"]').fill('Acme');
      await who.w.locator('[data-prechat-submit]:visible').click();
      await expect.poll(async () => (await submissions('prechat')).length, template).toBe(i + 1);

      // In the chat.
      await expect(who.input).toBeVisible();
      const conversation = await who.says(`hello-${template}`);
      await call('POST', '/api/conversations/send-message', { workspace_id: ws, conversation_id: conversation, form_id: formId, client_message_id: randomUUID() });
      await expect(who.chat).toBeVisible({ timeout: 30_000 });
      await who.chat.scrollIntoViewIfNeeded();
      await shot(`${template}-chat-form`, who.page);
      await fits(who);
      expect(who.errors, template).toEqual([]);
      await who.context.close();

      // The team is away: contact details, the message and the workspace's field in one form, sent once.
      // (Also where the widget asks for no details: the field is not skipped.)
      await settings({ business_hours: closed, offline_mode: 'capture_message' });
      await call('PUT', `/api/widget-settings/${ws}/prechat`, { prechat_timing: 'never', ask_name: false, require_name: false });
      const late = await visitor(browser);
      await loads(late, (c) => !!(c.forms as Row)?.offline && (c.availability as Row)?.online !== true);
      await late.openChat();
      const away = late.w.locator('[data-gs-form="offline"] .gs-form');
      await expect(away, template).toBeVisible();
      await late.w.locator('[data-fb="message"]').fill(`away-${template}`);
      const mail = late.w.locator('[data-fb="email"]');
      if (await mail.isVisible()) await mail.fill(`v${i}@example.com`);
      const send = late.w.locator('[data-fb-submit]');
      await send.click();
      await expect(away.locator('[id$="-company1-e"]')).toHaveText(form.field_required);
      await expect(away.locator('input[id$="-company1"]'), template).toBeFocused();
      expect(await submissions('offline')).toHaveLength(i);
      await shot(`${template}-away`, late.page);
      await fits(late);
      await away.locator('input[id$="-company1"]').fill('Acme');
      await send.dblclick();
      await expect.poll(async () => (await submissions('offline')).length, template).toBe(i + 1);
      // The answers are kept first, then the message: it is there, and once.
      await expect.poll(() => left(template), template).toBe(1);
      expect(late.errors, template).toEqual([]);
      await late.context.close();
    }
    // Nor did the second press of any of them bring another one later.
    expect(await Promise.all(side.templates.map(left))).toEqual(side.templates.map(() => 1));
    expect((await submissions('prechat')).map((s) => (s.answers as Row[]).map((a) => a.value))).toEqual(side.templates.map(() => ['Acme', false]));
    await settings({ business_hours: open });
  });

  test('without the plan’s key the widget is what it was', async ({ browser }) => {
    await call('PUT', `/api/widget-settings/${ws}/prechat`, { prechat_timing: 'always', ask_name: true, require_name: true });
    // The Super Admin takes it out of the plan.
    await admin('PUT', `/api/plans/admin/${plan}`, { entitlements: { ...entitlements, advanced_forms: false } });
    const who = await visitor(browser);
    await loads(who, (c) => !('forms' in c));
    who.asked.length = 0;
    await who.load();
    await who.openChat();
    await expect(who.w.locator('[data-prechat="name"]')).toBeVisible();
    await expect(who.w.locator('.gs-form')).toHaveCount(0);
    expect(who.asked.filter((r) => /runtime-form/.test(r.path))).toEqual([]);
    await expect.poll(() => who.asked.some((r) => r.path === '/api/widget/track')).toBe(true);
    expect(who.errors).toEqual([]);
    await who.context.close();
  });
});
