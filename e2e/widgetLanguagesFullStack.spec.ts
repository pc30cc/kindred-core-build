/**
 * A visitor's language on the real stack (E2E_FULL_STACK=1:
 * e2e/harness/setupFullStack.ts; docs/visitor-widget/P2A.md §7.4): the Super
 * Admin's list saved through its route, the boot and /config of the real
 * server, the widget's files as a build ships them, and what is in PostgreSQL
 * after a visitor changed the language with a message and a file on their way:
 * the same visitor, one conversation, each message once. Both editions.
 *
 * This file runs a server of its own (WIDGET_MANIFEST_URL names the scratch
 * build). Stubbed: the visitor's site and the file host.
 */
import { test, expect, type Browser, type Page, type Route } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '../src/lib/widgetEmbed';
import { visitorLanguagesEn, visitorLanguagesFa } from '../src/i18n/visitorLanguages';
import { widgetCatalogEn, widgetCatalogFa } from '../src/i18n/widgetCatalog';
import { isPackLanguage, visitorLanguage } from '../shared/visitorLanguages';
import { API, buildWidgets, FILES, SITE, wordsOf, type LanguageBuild } from './harness/languageWidget';

const ROOT = process.cwd();
const DSN = (process.env.E2E_PG_SUPERUSER_DSN || 'postgres://app_test:app_test@127.0.0.1:5432/postgres')
  .replace(/\/[^/]*$/, `/${process.env.E2E_DB_NAME || 'gv_e2e_stack'}`);
const PORT = Number(process.env.E2E_LANGUAGES_PORT || Number(process.env.E2E_PORT_BASE || 24120) + 13);
const MANIFEST_PORT = PORT + 1;
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };

interface Runtime {
  ports: { gateway: number; proxy: number };
  superAdmin: { token: string };
  workspaceAdmin: { userId: string; token: string };
  serviceRoleKey: string;
  anonKey: string;
}
type Row = Record<string, unknown>;

for (const side of [
  { edition: 'iran', build: 'iran', region: 'iran', active: ['fa'], template: 'default', before: 'fa' },
  { edition: 'international', build: 'respok', region: 'multi', active: ['en', 'tr'], template: 't2-intl', before: 'en' },
] as const) test.describe(`visitor languages (real stack), ${side.edition}`, () => {
  test.skip(process.env.E2E_FULL_STACK !== '1', 'needs E2E_FULL_STACK=1');
  test.describe.configure({ mode: 'serial' });

  let rt: Runtime;
  let db: Pool;
  let server: ChildProcess;
  let manifest: Server;
  let build: LanguageBuild;
  let log = '';
  let uploads = '';
  let platform: Row = {};
  let stored: Row[] = [];
  const plan = randomUUID();
  const ws = randomUUID();

  async function call(token: string, method: string, url: string, body?: unknown): Promise<Row> {
    const res = await fetch(`http://127.0.0.1:${PORT}${url}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: `gs_session=${token}`, origin: `http://localhost:${rt.ports.proxy}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    expect(res.status, `${method} ${url}: ${text.slice(0, 300)}\n${res.status > 499 ? log.slice(-1500) : ''}`).toBeLessThan(300);
    return JSON.parse(text || '{}') as Row;
  }
  const admin = (method: string, url: string, body?: unknown) => call(rt.superAdmin.token, method, url, body);
  const owner = (method: string, url: string, body?: unknown) => call(rt.workspaceAdmin.token, method, url, body);

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    rt = JSON.parse(readFileSync(path.join(ROOT, 'e2e/harness/.runtime.json'), 'utf8')) as Runtime;
    build = buildWidgets(side.build);
    manifest = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(readFileSync(path.join(build.dist, 'widget/widget-manifest.json')));
    });
    await new Promise<void>((ready) => { manifest.listen(MANIFEST_PORT, '127.0.0.1', ready); });
    db = new Pool({ connectionString: DSN, max: 2 });
    uploads = mkdtempSync(path.join(tmpdir(), 'widget-language-uploads-'));
    // The harness's chain leaves 251 out: the plan and phone checks it holds, as shipped.
    const parity = readFileSync(path.join(ROOT, 'database/migrations/251_production_parity.sql'), 'utf8');
    for (const name of ['check_workspace_entitlement', 'check_module_access', 'workspace_owner_phone_verified']) {
      await db.query(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\n(\\$\\w*\\$);\\n`).exec(parity)![0]);
    }
    await db.query('GRANT EXECUTE ON FUNCTION public.check_workspace_entitlement(uuid, text), public.check_module_access(uuid, text), public.workspace_owner_phone_verified(uuid) TO service_role');
    await db.query(`INSERT INTO public.user_phone_verifications (user_id, phone_e164, phone_verified_at) VALUES ($1, '+989120000000', now()) ON CONFLICT (user_id) DO UPDATE SET phone_verified_at = now()`, [rt.workspaceAdmin.userId]);
    await db.query(`INSERT INTO public.billing_plans (id, name, slug, entitlements, limits) VALUES ($1, 'Visitor languages', 'visitor-languages', $2, '{"storage_mb": 100}')`,
      [plan, { chat: true, knowledge_base: true, chat_widget: true, visitor_tracking: true, widget_appearance: true, widget_attachments: true, widget_visitor_languages: true, widget_quick_topics: true, widget_booking_page: true }]);
    await db.query(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'visitor-languages', 'visitor-languages', $2)`, [ws, rt.workspaceAdmin.userId]);
    await db.query(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, rt.workspaceAdmin.userId]);
    await db.query('INSERT INTO public.widget_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [ws]);
    await db.query(
      `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status) VALUES ($1, $2, 'active')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [ws, plan]);
    stored = (await db.query(`SELECT value FROM public.app_runtime_config WHERE key = 'default_storage_provider'`)).rows as Row[];
    await db.query(
      `INSERT INTO public.app_runtime_config (key, value) VALUES ('default_storage_provider', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [{ provider: 'local', config: { local_path: uploads, public_url: 'https://files.widget.test' } }]);
    await db.query(`NOTIFY pgrst, 'reload schema'`);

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
      expect((await fetch(`http://127.0.0.1:${PORT}/api/health`)).status, log.slice(-2000)).toBeLessThan(500);
    }).toPass({ timeout: 45_000 });
    platform = ((await admin('GET', '/api/widget-settings/platform/config')) as { settings: Row }).settings;
    await admin('PATCH', '/api/widget-settings/platform/config', {
      id: platform.id, widget_loader_base_url: FILES, widget_asset_base_url: FILES, widget_public_base_url: FILES, widget_api_base_url: API,
      prechat_name_policy: 'force_off', prechat_email_policy: 'force_off',
    });
    await admin('PUT', '/api/admin/management/platform-settings', { region_mode: side.region, active_locales: side.active });
    // A template beside the edition's default is worn once the Super Admin enables it.
    const catalog = await admin('GET', '/api/admin/widget-catalog') as { defaultId: string; templates: { id: string }[] };
    await admin('PUT', '/api/admin/widget-catalog', { defaultId: catalog.defaultId, templates: catalog.templates.map(({ id }) => ({ id, enabled: true })) });
    await owner('PATCH', `/api/widget-settings/${ws}`, { enabled: true, brand_name: 'Shop', attachments_enabled: true, widget_template_id: side.template });
  });

  test.afterAll(async () => {
    server?.kill('SIGTERM');
    manifest?.close();
    build?.cleanup();
    if (db) {
      await db.query('DELETE FROM public.workspaces WHERE id = $1', [ws]).catch(() => undefined);
      await db.query('DELETE FROM public.billing_plans WHERE id = $1', [plan]).catch(() => undefined);
      await db.query('DROP FUNCTION IF EXISTS public.check_module_access(uuid, text), public.check_workspace_entitlement(uuid, text), public.workspace_owner_phone_verified(uuid)').catch(() => undefined);
      await db.query(`DELETE FROM public.app_runtime_config WHERE key = 'default_storage_provider'`).catch(() => undefined);
      if (stored[0]) await db.query(`INSERT INTO public.app_runtime_config (key, value) VALUES ('default_storage_provider', $1)`, [stored[0].value]).catch(() => undefined);
      await db.query('UPDATE public.platform_call_center_settings SET call_center_enabled = false').catch(() => undefined);
      await db.query(`UPDATE public.widget_edition_settings SET visitor_languages = '{}', chat_templates = '{}'`).catch(() => undefined);
      await db.query(`UPDATE public.platform_settings SET region_mode = 'multi', active_locales = '{en}'`).catch(() => undefined);
      await db.end();
    }
    if (uploads) rmSync(uploads, { recursive: true, force: true });
  });

  /** One visitor's browser on the site: the widget's files from the build, its API from the real server. */
  async function visitor(browser: Browser, locale = 'fa-IR') {
    const context = await browser.newContext({ viewport: { width: 390, height: 780 }, locale });
    const page = await context.newPage();
    const configs: Row[] = [];
    const files: string[] = [];
    const errors: string[] = [];
    const held = new Map<string, Array<() => void>>();
    page.on('pageerror', (e) => errors.push(e.message));
    const urls = resolveWidgetUrls({ widget_loader_base_url: FILES, widget_asset_base_url: FILES, widget_public_base_url: FILES, widget_api_base_url: API });
    const snippet = buildWidgetEmbedSnippet(urls, { variant: 'window', workspaceId: ws });
    await context.route('**/*', async (r: Route) => {
      const url = new URL(r.request().url());
      if (url.origin === API) {
        const waiting = held.get(url.pathname);
        if (waiting) await new Promise<void>((go) => { waiting.push(go); });
        const res = await r.fetch({ url: `http://127.0.0.1:${PORT}${url.pathname}${url.search}` });
        if (/\/widget\/(boot|bootstrap)$/.test(url.pathname) && res.ok()) configs.push(((await res.json()) as { config: Row }).config);
        return r.fulfill({ response: res });
      }
      if (url.origin === FILES) {
        files.push(path.basename(url.pathname).replace(/\.[0-9a-f]{8,12}(?=\.)/, ''));
        const file = path.join(build.dist, url.pathname);
        if (!existsSync(file)) return r.fulfill({ status: 404, body: '' });
        return r.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: readFileSync(file) });
      }
      if (url.origin !== SITE) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><title>Site</title><link rel="icon" href="data:,">${snippet}</head><body><h1>Site</h1></body></html>` });
    });
    return {
      page, context, configs, files, errors,
      hold(pathname: string) { const waiting: Array<() => void> = []; held.set(pathname, waiting); return { waiting, release: () => { held.delete(pathname); waiting.splice(0).forEach((go) => go()); } }; },
      async open() {
        await page.goto(`${SITE}/`);
        await page.locator('gs-widget .launcher:not(.pending)').waitFor();
        await page.locator('gs-widget .launcher').press('Enter');
        await page.locator('gs-widget .panel.visible').waitFor();
      },
    };
  }
  const panel = (page: Page) => page.locator('gs-widget .panel');
  async function pick(page: Page, id: string) {
    await page.locator('gs-widget .gs-lang-btn').click();
    await page.locator(`gs-widget .gs-lang-list [data-lang="${id}"]`).click();
    await expect(panel(page)).toHaveAttribute('lang', id);
  }
  /** Home by the thread's own way back. */
  const home = async (page: Page) => {
    await page.evaluate(() => (window as unknown as { __gs_runtime: { _instance: { setTab(t: string): void } } }).__gs_runtime._instance.setTab('home'));
    await page.locator('gs-widget .gs-lang-btn').waitFor();
  };

  test('not set up: the widget has no choice, and its config says nothing of one', async ({ browser }) => {
    const v = await visitor(browser);
    await v.open();
    await v.page.locator('gs-widget .home-root:not(.wy-skeleton)').waitFor();
    expect(v.configs[0]).toMatchObject({ edition: side.edition, templateId: side.template, locale: side.before });
    expect(v.configs[0]).not.toHaveProperty('language');
    await expect(v.page.locator('gs-widget .gs-lang-btn')).toHaveCount(0);
    expect(v.files.filter((f) => /runtime-lang|runtime-i18n/.test(f))).toEqual([]);
    await v.context.unrouteAll({ behavior: 'ignoreErrors' });
    await v.context.close();
  });

  test('a language in preview: every public answer, and what the workspace is offered, is as without it', async ({ browser }) => {
    test.setTimeout(60_000);
    /** What a German visitor's browser asks, less what is new in every answer: the session, the visitor, the moment. */
    let token = '';
    const ask = async (url: string, body?: Row) => {
      const res = await fetch(`http://127.0.0.1:${PORT}${url}`, {
        method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
        headers: { origin: SITE, 'accept-language': 'de-DE,de;q=0.9', 'content-type': 'application/json', ...(token && { 'x-widget-token': token }) },
      });
      const text = await res.text();
      expect(res.status, `${url}: ${text.slice(0, 300)}`).toBe(200);
      token = (JSON.parse(text) as { session_token?: string }).session_token ?? token;
      return JSON.parse(text, (key, value) => (/^(session_token|token|expires_at|visitor_id|visitor|visitor_credential|session|presence_ticket|checked_at|generated_at|server_time)$/.test(key) ? undefined : value)) as Row;
    };
    const answers = async () => ({
      bootstrap: await ask('/api/widget/bootstrap', { workspace_id: ws, locale: 'de', ui_language: 'de', include_config: true }),
      config: await ask(`/api/widget/config?workspace_id=${ws}&ui_language=de`),
      call: await ask(`/api/call-widget/bootstrap?workspaceId=${ws}`),
      settings: await owner('GET', `/api/widget-settings/${ws}`),
      callCenter: await owner('GET', `/api/call-center/settings?workspaceId=${ws}`),
    });
    // (The harness's chain leaves 251 out: its call center row has no default this check takes.)
    await db.query(
      `INSERT INTO public.call_center_settings (workspace_id, enabled, public_key, allowed_domains, offline_behavior) VALUES ($1, true, $2, '{site.test}', 'show_message')`,
      [ws, `cck_${randomUUID().replaceAll('-', '')}`]);
    await db.query('UPDATE public.platform_call_center_settings SET call_center_enabled = true');
    const before = await answers();
    expect(before.call).toHaveProperty('i18n');
    await admin('PUT', '/api/admin/visitor-languages', { enabled: [], preview: ['de', 'ar'], fallback: null });
    expect((await db.query('SELECT visitor_languages FROM public.widget_edition_settings WHERE edition = $1', [side.edition])).rows[0].visitor_languages).toEqual({ enabled: [], preview: ['de', 'ar'], fallback: null });
    expect(await answers()).toEqual(before);
    const v = await visitor(browser, 'de-DE');
    await v.open();
    expect(v.configs[0]).toMatchObject({ locale: side.before });
    expect(v.configs[0]).not.toHaveProperty('language');
    await expect(v.page.locator('gs-widget .gs-lang-btn')).toHaveCount(0);
    await v.context.unrouteAll({ behavior: 'ignoreErrors' });
    await v.context.close();
    // Beside published ones it is as absent.
    await admin('PUT', '/api/admin/visitor-languages', { enabled: ['fa', 'en'], preview: [], fallback: null });
    const published = await answers();
    await admin('PUT', '/api/admin/visitor-languages', { enabled: ['fa', 'en'], preview: ['de'], fallback: null });
    expect(await answers()).toEqual(published);
    expect(JSON.stringify(published)).toContain('"language"');
    await admin('PUT', '/api/admin/visitor-languages', { enabled: [], preview: [], fallback: null });
  });

  /** A panel page as `token`'s person, answered by this file's own server. */
  const panelPage = async (browser: Browser, token: string, url: string, width = 1440) => {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, locale: side.edition === 'iran' ? 'fa-IR' : 'en-US' });
    await context.addCookies([{ name: 'gs_session', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    await context.route(`http://localhost:${rt.ports.proxy}/api/**`, async (r) => {
      const to = new URL(r.request().url());
      await r.fulfill({ response: await r.fetch({ url: `http://127.0.0.1:${PORT}${to.pathname}${to.search}`, headers: { ...r.request().headers(), cookie: `gs_session=${token}` } }) }).catch(() => undefined);
    });
    const page = await context.newPage();
    await page.goto(`http://localhost:${rt.ports.proxy}${url}`, { waitUntil: 'domcontentloaded' });
    return page;
  };
  const done = async (page: Page) => { await page.context().unrouteAll({ behavior: 'ignoreErrors' }); await page.context().close(); };
  const shot = async (page: Page, name: string) => {
    if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `panel-${side.edition}-${name}.png`) });
  };
  const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  test('in the panel: the Super Admin names the languages, the workspace chooses among them', async ({ browser }) => {
    test.setTimeout(90_000);
    const fa = side.edition === 'iran';
    const say = fa ? visitorLanguagesFa : visitorLanguagesEn;
    await admin('PUT', '/api/admin/management/platform-settings', { default_locale: fa ? 'fa' : 'en' });
    const desk = await panelPage(browser, rt.superAdmin.token, '/admin/widget-settings');
    await desk.getByRole('tab', { name: (fa ? widgetCatalogFa : widgetCatalogEn).admin.tab }).click();
    const card = desk.locator('[data-visitor-languages]');
    await expect(card.locator('[data-visitor-language]')).toHaveCount(20);
    const publish = async (id: string) => {
      const row = card.locator(`[data-visitor-language="${id}"]`);
      await row.getByRole('radio', { name: say.admin.states.published, exact: true }).click();
      // A machine's translation asks once.
      if (isPackLanguage(id)) await desk.getByRole('button', { name: say.admin.confirmPublish, exact: true }).click();
      await expect(row.getByRole('radio', { name: say.admin.states.published, exact: true })).toBeChecked();
    };
    for (const id of [...(fa ? ['fa'] : ['en', 'tr']), 'de', 'ar', 'pt-BR']) await publish(id);
    await expect(card.locator('[data-visitor-language="de"]')).toContainText(say.admin.machine);
    await card.scrollIntoViewIfNeeded();
    await shot(desk, 'admin-1440');
    await card.getByRole('button', { name: say.admin.save, exact: true }).click();
    const listed = async () => (await db.query('SELECT visitor_languages FROM public.widget_edition_settings WHERE edition = $1', [side.edition])).rows[0]?.visitor_languages as Row | undefined;
    await expect.poll(listed).toEqual({ enabled: [...(fa ? ['fa'] : ['en', 'tr']), 'de', 'ar', 'pt-BR'], fallback: null });
    await done(desk);

    const own = await panelPage(browser, rt.workspaceAdmin.token, '/visitor-languages/widget?tab=appearance');
    const choice = own.locator('[data-widget-language]');
    await expect(choice.getByRole('checkbox')).toHaveCount(fa ? 4 : 5);
    await choice.getByRole('checkbox', { name: visitorLanguage('pt-BR')!.name }).click();
    const chosen = async () => (await db.query('SELECT widget_language, widget_languages FROM public.widget_settings WHERE workspace_id = $1', [ws])).rows[0] as Row;
    await expect.poll(async () => (await chosen()).widget_languages).toEqual(fa ? ['fa', 'de', 'ar'] : ['en', 'tr', 'de', 'ar']);
    await choice.scrollIntoViewIfNeeded();
    await shot(own, 'workspace-1440');
    // One language for everybody: the preview speaks it too.
    for (const id of ['ar', 'de']) {
      await choice.getByRole('combobox').click();
      await own.getByRole('option', { name: visitorLanguage(id)!.name, exact: true }).click();
      await expect.poll(async () => (await chosen()).widget_language).toBe(id);
      const preview = own.frameLocator('iframe').first();
      await expect(preview.locator(`html[lang="${id}"] .panel`)).toBeVisible({ timeout: 20_000 });
      await expect(preview.locator('.panel')).toHaveAttribute('dir', visitorLanguage(id)!.dir);
      // The home's first words: the site's greeting, or the template's own.
      await expect(preview.locator('.panel')).toContainText(side.template === 'default' ? wordsOf(id, 'server').welcome : wordsOf(id, 't2').ask);
      await shot(own, `workspace-${id}-1440`);
    }
    await done(own);

    const phone = await panelPage(browser, rt.workspaceAdmin.token, '/visitor-languages/widget?tab=appearance', 390);
    await phone.locator('[data-widget-language]').scrollIntoViewIfNeeded();
    expect(await sideways(phone)).toBeLessThanOrEqual(0);
    await shot(phone, 'workspace-390');
    await done(phone);
    const adminPhone = await panelPage(browser, rt.superAdmin.token, '/admin/widget-settings', 390);
    await adminPhone.getByRole('tab', { name: (fa ? widgetCatalogFa : widgetCatalogEn).admin.tab }).click();
    await adminPhone.locator('[data-visitor-languages] [data-visitor-language]').nth(3).scrollIntoViewIfNeeded();
    expect(await sideways(adminPhone)).toBeLessThanOrEqual(0);
    await shot(adminPhone, 'admin-390');
    await done(adminPhone);
    await owner('PATCH', `/api/widget-settings/${ws}`, { widget_language: 'auto', widget_languages: null });
  });

  test('in the panel: the brand\'s booking link stays the platform\'s, a workspace gives its own', async ({ browser }) => {
    test.setTimeout(90_000);
    const say = side.edition === 'iran' ? widgetCatalogFa : widgetCatalogEn;
    const brandLink = 'https://booking.example.test/brand';
    const ownLink = 'https://booking.example.test/shop';
    await owner('PATCH', `/api/widget-settings/${ws}`, { widget_template_options: { topics: [{ label: 'Demo', icon: 'chat', kind: 'link', booking: true }] } });

    const desk = await panelPage(browser, rt.superAdmin.token, '/admin/widget-settings');
    await desk.getByRole('tab', { name: say.admin.tab }).click();
    const card = desk.locator('[data-brand-booking]');
    const save = card.getByRole('button', { name: say.booking.admin.save, exact: true });
    await card.getByLabel(say.booking.label).fill('http://booking.example.test/brand');
    await expect(card).toContainText(say.booking.errors.invalid_booking_url);
    await expect(save).toBeDisabled();
    await card.getByLabel(say.booking.label).fill(brandLink);
    await save.click();
    const brandRow = async () => (await db.query('SELECT booking_url FROM public.widget_edition_settings WHERE edition = $1', [side.edition])).rows[0]?.booking_url as string | null | undefined;
    await expect.poll(brandRow).toBe(brandLink);
    await expect(save).toBeDisabled();
    await card.scrollIntoViewIfNeeded();
    await shot(desk, 'booking-brand-1440');
    // A language is seen before anybody else can.
    await desk.locator('[data-visitor-language="ar"]').getByRole('button', { name: visitorLanguage('ar')!.name }).filter({ has: desk.locator('.lucide-eye') }).click();
    const look = desk.locator('[data-language-preview="ar"]');
    await expect(look.frameLocator('iframe').first().locator('html[lang="ar"] .panel')).toBeVisible({ timeout: 20_000 });
    await expect(look.frameLocator('iframe').first().locator('.panel')).toContainText(wordsOf('ar', 'server').welcome);
    await shot(desk, 'language-look-1440');
    await done(desk);

    // A customer's widget and panel never hear of the brand's link.
    const without = await visitor(browser);
    await without.open();
    expect(JSON.stringify(without.configs[0])).not.toContain('booking.example.test');
    await without.context.unrouteAll({ behavior: 'ignoreErrors' });
    await without.context.close();
    expect(await owner('GET', `/api/widget-settings/${ws}/templates`)).toMatchObject({ booking: { ready: true, brandUrl: null } });

    const own = await panelPage(browser, rt.workspaceAdmin.token, '/visitor-languages/widget?tab=appearance');
    const field = own.locator('[data-booking-link]');
    await expect(field).toContainText(say.booking.empty);
    await field.getByLabel(say.booking.label).fill(ownLink);
    await expect.poll(async () => (await db.query('SELECT booking_url FROM public.widget_settings WHERE workspace_id = $1', [ws])).rows[0].booking_url).toBe(ownLink);
    await field.scrollIntoViewIfNeeded();
    await shot(own, 'booking-workspace-1440');
    await done(own);
    const v = await visitor(browser);
    await v.open();
    expect(v.configs[0]).toMatchObject({ templateOptions: { topics: [{ label: 'Demo', url: ownLink }] } });
    await v.context.unrouteAll({ behavior: 'ignoreErrors' });
    await v.context.close();

    for (const width of [390, 320]) {
      const phone = await panelPage(browser, rt.workspaceAdmin.token, '/visitor-languages/widget?tab=appearance', width);
      await phone.locator('[data-booking-link]').scrollIntoViewIfNeeded();
      expect(await sideways(phone)).toBeLessThanOrEqual(0);
      // The topic's own words keep room to be read and written.
      expect((await phone.locator('[data-topic-row="0"] input').first().boundingBox())!.width).toBeGreaterThan(130);
      await shot(phone, `booking-workspace-${width}`);
      await done(phone);
      const adminPhone = await panelPage(browser, rt.superAdmin.token, '/admin/widget-settings', width);
      await adminPhone.getByRole('tab', { name: say.admin.tab }).click();
      await adminPhone.locator('[data-brand-booking]').scrollIntoViewIfNeeded();
      expect(await sideways(adminPhone)).toBeLessThanOrEqual(0);
      await shot(adminPhone, `booking-brand-${width}`);
      await done(adminPhone);
    }
    await admin('PUT', '/api/admin/widget-booking', { bookingUrl: null });
    expect(await brandRow()).toBeNull();
    await owner('PATCH', `/api/widget-settings/${ws}`, { booking_url: null, widget_template_options: {} });
  });

  test('a message and a file on their way across a change of language: one visitor, one conversation, each once', async ({ browser }) => {
    test.setTimeout(90_000);
    await admin('PUT', '/api/admin/visitor-languages', { enabled: ['fa', 'en', 'de', 'ar'], fallback: 'fa' });
    await owner('PATCH', `/api/widget-settings/${ws}`, { widget_language: 'auto' });
    const v = await visitor(browser);
    const { page } = v;
    await v.open();
    await page.locator('gs-widget .gs-lang-btn').waitFor();
    expect(v.configs[0]).toMatchObject({ language: { id: 'fa', dir: 'rtl' } });
    await pick(page, 'de');
    await expect(panel(page)).toContainText(wordsOf('de', 'core').homeRecentTitle ?? 'Deutsch');

    const input = page.locator('gs-widget [data-msg-input]');
    await page.evaluate(() => (window as unknown as { __gs_runtime: { _instance: { setTab(t: string): void } } }).__gs_runtime._instance.setTab('chat'));
    await expect(input).toBeEnabled();
    const sending = v.hold('/api/widget/message');
    await input.fill('On its way');
    await input.press('Enter');
    await expect.poll(() => sending.waiting.length).toBe(1);
    await input.fill('My draft');
    await home(page);
    await pick(page, 'en');
    await pick(page, 'ar');
    sending.release();
    const messages = async () => (await db.query(
      `SELECT m.body, m.metadata->>'ui_language' AS spoken, c.id AS conversation, c.contact_id FROM public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id
        WHERE c.workspace_id = $1 AND m.sender_type = 'contact' ORDER BY m.created_at`, [ws])).rows as Row[];
    await expect.poll(async () => (await messages()).map((m) => m.body)).toEqual(['On its way']);
    const first = (await messages())[0];
    await page.evaluate(() => (window as unknown as { __gs_runtime: { _instance: { setTab(t: string): void } } }).__gs_runtime._instance.setTab('chat'));
    await expect(page.locator('gs-widget .msg-row').getByText('On its way')).toHaveCount(1);
    await expect(input).toHaveValue('My draft');

    const uploading = v.hold('/api/widget/attachments/init');
    await page.locator('gs-widget [data-attach-input]').setInputFiles(path.join(ROOT, 'public/apple-touch-icon.png'));
    await expect.poll(() => uploading.waiting.length).toBe(1);
    await home(page);
    await pick(page, 'de');
    uploading.release();
    await page.evaluate(() => (window as unknown as { __gs_runtime: { _instance: { setTab(t: string): void } } }).__gs_runtime._instance.setTab('chat'));
    const kept = async () => (await db.query('SELECT file_name, message_id, status FROM public.conversation_attachments WHERE workspace_id = $1', [ws])).rows as Row[];
    await expect.poll(async () => (await kept()).length).toBe(1);
    await expect(async () => {
      await input.press('Enter');
      expect((await messages()).map((m) => m.body)).toEqual(['On its way', 'My draft']);
    }).toPass({ timeout: 15_000 });
    // Each keeps the language the widget spoke as it was sent.
    expect((await messages()).map((m) => m.spoken)).toEqual(['de', 'de']);
    expect((await messages())[1]).toMatchObject({ conversation: first.conversation, contact_id: first.contact_id });
    expect((await kept())[0].message_id).toBeTruthy();
    expect(Number((await db.query('SELECT count(*) FROM public.conversations WHERE workspace_id = $1', [ws])).rows[0].count)).toBe(1);

    // The next page: the server answers in the choice, the same thread in it.
    v.files.length = 0;
    await v.open();
    await expect(panel(page)).toHaveAttribute('lang', 'de');
    expect(v.configs.at(-1)).toMatchObject({ language: { id: 'de', dir: 'ltr' } });
    expect(v.files.filter((f) => /^runtime(-i18n)?(-(en|fa|tr|de|ar))?\.js$/.test(f))).toEqual(['runtime-de.js']);
    await expect(page.locator('gs-widget .msg-row').getByText('My draft')).toHaveCount(1);
    expect(v.errors).toEqual([]);
    await v.context.unrouteAll({ behavior: 'ignoreErrors' });
    await v.context.close();
  });

  test('a German visitor and a Turkish operator: the whole widget in German, each message once and as it was written', async ({ browser }) => {
    test.setTimeout(90_000);
    await admin('PUT', '/api/admin/visitor-languages', { enabled: ['en', 'fa', 'de', 'tr'], fallback: 'en' });
    const v = await visitor(browser, 'de-AT');
    const { page } = v;
    await v.open();
    await page.locator('gs-widget .gs-lang-btn').waitFor();
    expect(v.configs[0]).toMatchObject({ locale: 'de', language: { id: 'de', dir: 'ltr' }, welcomeMessage: wordsOf('de', 'server').welcome });
    await expect(panel(page)).toHaveAttribute('lang', 'de');
    const input = page.locator('gs-widget [data-msg-input]');
    const chat = () => page.evaluate(() => (window as unknown as { __gs_runtime: { _instance: { setTab(t: string): void } } }).__gs_runtime._instance.setTab('chat'));
    await chat();
    await input.fill('Wann kommt meine Bestellung an? Sie kostet 49,90 €.');
    await input.press('Enter');
    const thread = async () => (await db.query(
      `SELECT m.id, m.body, m.sender_type, c.id AS conversation FROM public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id
        WHERE c.workspace_id = $1 AND m.sender_type IN ('contact', 'agent') AND c.contact_id = (SELECT contact_id FROM public.conversations WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1)
        ORDER BY m.created_at`, [ws])).rows as Row[];
    await expect.poll(async () => (await thread()).map((m) => m.body)).toEqual(['Wann kommt meine Bestellung an? Sie kostet 49,90 €.']);
    const conversation = String((await thread())[0].conversation);
    const reply = 'Yarın gelir: https://example.com/takip?no=12';
    const once = { workspace_id: ws, conversation_id: conversation, body: reply, client_message_id: randomUUID() };
    await owner('POST', '/api/conversations/send-message', once);
    await owner('POST', '/api/conversations/send-message', once); // the operator's app tried twice
    const bubble = page.locator('gs-widget .msg-row').getByText('Yarın gelir:');
    await expect(bubble).toHaveCount(1, { timeout: 30_000 });
    for (const id of ['tr', 'fa', 'en', 'de']) {
      await home(page);
      await pick(page, id);
      await chat();
      await expect(bubble).toHaveCount(1);
      await expect(page.locator('gs-widget .msg-row').getByText('49,90 €')).toHaveCount(1);
    }
    expect((await thread()).map((m) => [m.sender_type, m.body])).toEqual([['contact', 'Wann kommt meine Bestellung an? Sie kostet 49,90 €.'], ['agent', reply]]);
    expect(v.errors).toEqual([]);
    await v.context.unrouteAll({ behavior: 'ignoreErrors' });
    await v.context.close();
  });

  test('taken back by the Super Admin: the next page speaks as before, whatever was picked', async ({ browser }) => {
    await admin('PUT', '/api/admin/visitor-languages', { enabled: [], fallback: null });
    const v = await visitor(browser, 'de-DE');
    await v.context.addInitScript((id) => { try { localStorage.setItem(`gs:lang:${id}`, 'de'); } catch { /* none */ } }, ws);
    await v.open();
    await v.page.locator('gs-widget .home-root:not(.wy-skeleton)').waitFor();
    expect(v.configs[0]).toMatchObject({ locale: side.before });
    expect(v.configs[0]).not.toHaveProperty('language');
    await expect(v.page.locator('gs-widget .gs-lang-btn')).toHaveCount(0);
    expect(v.errors).toEqual([]);
    await v.context.unrouteAll({ behavior: 'ignoreErrors' });
    await v.context.close();
  });
});
