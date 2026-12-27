/**
 * Two-way translation of a conversation on the real stack (E2E_FULL_STACK=1:
 * e2e/harness/setupFullStack.ts; docs/visitor-widget/P2B.md §12): visitors in
 * the shipped widget, an operator in the built panel, the real server, billing
 * and failover, and what PostgreSQL holds afterwards. The operator reads and
 * writes their own language, the visitor theirs; nothing goes out unseen, and
 * nothing of the operator's own words ever reaches the visitor's browser. Both
 * editions, and the visitor's side in each one's three templates.
 *
 * This file runs a server of its own, with its own AI Runtime. Stubbed: the
 * AI provider (e2e/harness/fakeAiRuntime.ts) and the visitor's site.
 */
import { test, expect, type Browser, type BrowserContext, type Locator, type Page, type Route } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { Pool } from 'pg';
import { messageTranslationEn, messageTranslationFa } from '../src/i18n/messageTranslation';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '../src/lib/widgetEmbed';
import { startFakeAiRuntime, type FakeAiRuntime } from './harness/fakeAiRuntime';
import { API, buildWidgets, FILES, SITE, type LanguageBuild } from './harness/languageWidget';

const ROOT = process.cwd();
const DSN = (process.env.E2E_PG_SUPERUSER_DSN || 'postgres://app_test:app_test@127.0.0.1:5432/postgres')
  .replace(/\/[^/]*$/, `/${process.env.E2E_DB_NAME || 'gv_e2e_stack'}`);
const PORT = Number(process.env.E2E_TRANSLATION_PORT || 24143);
const MANIFEST_PORT = PORT + 1;
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const [MODEL, NEXT_MODEL] = ['model-one', 'model-two'];
const SLUG = 'translation-e2e';

interface Runtime {
  ports: { gateway: number; proxy: number };
  superAdmin: { token: string };
  workspaceAdmin: { userId: string; token: string };
  serviceRoleKey: string;
  anonKey: string;
}
type Row = Record<string, unknown>;

for (const side of [
  { edition: 'international', build: 'respok', region: 'multi', active: ['en', 'tr'], main: 'en', offered: ['en', 'de', 'tr'], templates: ['intl', 't1-intl', 't2-intl'], words: messageTranslationEn },
  { edition: 'iran', build: 'iran', region: 'iran', active: ['fa'], main: 'fa', offered: [] as string[], templates: ['default', 't1', 't2'], words: messageTranslationFa },
] as const) test.describe(`two-way translation (real stack), ${side.edition}`, () => {
  const { words } = side;
  test.skip(process.env.E2E_FULL_STACK !== '1', 'needs E2E_FULL_STACK=1');
  test.describe.configure({ mode: 'serial', timeout: 150_000 });

  let rt: Runtime;
  let db: Pool;
  let server: ChildProcess;
  let manifest: Server;
  let build: LanguageBuild;
  let ai: FakeAiRuntime;
  let log = '';
  let operator: { page: Page; context: BrowserContext; errors: string[]; sends: Row[] };
  let german: Awaited<ReturnType<typeof visitor>>;
  let germanChat = '';
  const plan = randomUUID();
  const ws = randomUUID();

  const q = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows as Row[];
  async function admin(method: string, url: string, body?: unknown, token = rt.superAdmin.token): Promise<Row> {
    const res = await fetch(`http://127.0.0.1:${PORT}${url}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: `gs_session=${token}`, origin: `http://localhost:${rt.ports.proxy}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    expect(res.status, `${method} ${url}: ${text.slice(0, 300)}`).toBeLessThan(300);
    return JSON.parse(text || '{}') as Row;
  }
  const credit = (amount: number) => q(
    `SELECT public.ai_grant_allowance($1, $2, $3, 'plan', now() + interval '1 day', $4)`, [ws, amount, `c-${randomUUID().slice(0, 8)}`, `grant:${randomUUID()}`]);
  /** What a conversation holds: who wrote what, as it is stored for the visitor. */
  const thread = async (conversation: string) => (await q(
    `SELECT sender_type, body FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type IN ('contact', 'agent') ORDER BY created_at`, [conversation]))
    .map((m) => [m.sender_type, m.body]);
  const settled = async () => Number((await q(`SELECT count(*)::int AS n FROM public.ai_runs WHERE workspace_id = $1 AND status = 'SETTLED'`, [ws]))[0].n);

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(150_000);
    rt = JSON.parse(readFileSync(path.join(ROOT, 'e2e/harness/.runtime.json'), 'utf8')) as Runtime;
    ai = await startFakeAiRuntime();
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
    await q(`INSERT INTO public.billing_plans (id, name, slug, entitlements, limits) VALUES ($1, 'Translation', $2, $3, '{"storage_mb": 100}')`,
      [plan, SLUG, { chat: true, chat_widget: true, visitor_tracking: true, widget_appearance: true, ai_assistant: true, ai_message_translation: true, widget_visitor_languages: true }]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, SLUG, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, owner]);
    await q('INSERT INTO public.widget_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [ws]);
    await q(
      `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status) VALUES ($1, $2, 'active')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [ws, plan]);
    // The AI as a platform sells it: priced, enforced, one model behind the other.
    for (const [key, value] of [
      ['default_ai_provider', { provider_name: 'openai', config: { api_key: 'fake-key', model: MODEL, fallback_models: [NEXT_MODEL] } }],
      ['ai_billing_mode', { mode: 'ENFORCED' }],
    ] as const) await q(`INSERT INTO public.app_runtime_config (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, value]);
    // (Prices are never deleted: the other edition's are these.)
    const priced = (await q(`SELECT model_key FROM public.ai_rate_cards WHERE provider = 'openai'`)).map((card) => card.model_key);
    if (!priced.includes(MODEL)) {
      await q(`INSERT INTO public.ai_exchange_rates (from_currency, to_currency, rate) VALUES ('USD', 'IRR', 1000000)`);
      await q(`INSERT INTO public.ai_sell_policies (scope, multiplier) VALUES ('GLOBAL', 2)`);
    }
    for (const model of [MODEL, NEXT_MODEL].filter((m) => !priced.includes(m))) {
      const [card] = await q(`INSERT INTO public.ai_rate_cards (provider, model_key) VALUES ('openai', $1) RETURNING id`, [model]);
      for (const [type, amount] of [['INPUT_TOKENS', '1'], ['OUTPUT_TOKENS', '2']]) {
        await q(`INSERT INTO public.ai_rate_card_components (rate_card_id, component_type, unit_amount) VALUES ($1, $2, $3)`, [card.id, type, amount]);
      }
    }
    await credit(1_000_000);
    await q(`NOTIFY pgrst, 'reload schema'`);

    server = spawn(path.join(ROOT, 'node_modules/.bin/tsx'), [path.join(ROOT, 'server/index.ts')], {
      cwd: ROOT,
      env: {
        ...process.env, PORT: String(PORT), SUPABASE_URL: `http://127.0.0.1:${rt.ports.gateway}`, SUPABASE_ANON_KEY: rt.anonKey,
        SUPABASE_SERVICE_ROLE_KEY: rt.serviceRoleKey, CORS_ORIGINS: `http://localhost:${rt.ports.proxy}`, SELF_HOST_BILLING_MODE: '', NODE_ENV: 'development',
        WIDGET_MANIFEST_URL: `http://127.0.0.1:${MANIFEST_PORT}/widget/widget-manifest.json`,
        AI_RUNTIME_URL: ai.url, AI_RUNTIME_INTERNAL_SECRET: ai.secret,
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
      prechat_name_policy: 'force_off', prechat_email_policy: 'force_off',
    });
    await admin('PUT', '/api/admin/management/platform-settings', { region_mode: side.region, active_locales: side.active, default_locale: side.main });
    // (Iran's visitors read Persian unless the Super Admin offers more.)
    if (side.offered.length) await admin('PUT', '/api/admin/visitor-languages', { enabled: side.offered, fallback: 'en' });
    const catalog = await admin('GET', '/api/admin/widget-catalog') as { defaultId: string; templates: { id: string }[] };
    await admin('PUT', '/api/admin/widget-catalog', { defaultId: catalog.defaultId, templates: catalog.templates.map(({ id }) => ({ id, enabled: true })) });
    await admin('PATCH', `/api/widget-settings/${ws}`, { enabled: true, brand_name: 'Shop' }, rt.workspaceAdmin.token);
    operator = await panel(browser);
  });

  test.afterAll(async () => {
    await operator?.context.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined);
    await operator?.context.close().catch(() => undefined);
    await german?.context.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined);
    await german?.context.close().catch(() => undefined);
    if (server && server.exitCode === null) {
      server.kill('SIGTERM');
      await once(server, 'exit');
    }
    manifest?.close();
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

  /** The operator's Inbox, answered by this file's own server; `phone`: the web thread the phones' shell shows. */
  async function panel(browser: Browser, phone = false) {
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 780 } : { width: 1440, height: 900 }, locale: side.main === 'fa' ? 'fa-IR' : 'en-US' });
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
    const sends: Row[] = [];
    await context.route(`http://localhost:${rt.ports.proxy}/api/**`, async (r) => {
      const to = new URL(r.request().url());
      if (to.pathname === '/api/conversations/send-message') sends.push(r.request().postDataJSON() as Row);
      // (A page that is closed takes its last requests along.)
      const res = await r.fetch({ url: `http://127.0.0.1:${PORT}${to.pathname}${to.search}`, headers: { ...r.request().headers(), cookie: `gs_session=${token}` } }).catch(() => null);
      await (res ? r.fulfill({ response: res }) : r.abort()).catch(() => undefined);
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    return { page, context, errors, sends };
  }

  /** A visitor's browser on the site; `heard` is everything the API ever told it. */
  async function visitor(browser: Browser, locale: string) {
    const context = await browser.newContext({ viewport: { width: 390, height: 780 }, locale });
    const page = await context.newPage();
    const errors: string[] = [];
    const heard: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const urls = resolveWidgetUrls({ widget_loader_base_url: FILES, widget_asset_base_url: FILES, widget_public_base_url: FILES, widget_api_base_url: API });
    const snippet = buildWidgetEmbedSnippet(urls, { variant: 'window', workspaceId: ws });
    await context.route('**/*', async (r: Route) => {
      const url = new URL(r.request().url());
      if (url.origin === API) {
        // (A page still open while the server stops takes its request along.)
        const res = await r.fetch({ url: `http://127.0.0.1:${PORT}${url.pathname}${url.search}` }).catch(() => null);
        heard.push(await res?.text().catch(() => '') ?? '');
        return (res ? r.fulfill({ response: res }) : r.abort()).catch(() => undefined);
      }
      if (url.origin === FILES) {
        const file = path.join(build.dist, url.pathname);
        if (!existsSync(file)) return r.fulfill({ status: 404, body: '' });
        return r.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: readFileSync(file) });
      }
      if (url.origin !== SITE) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html><head><meta charset="utf-8"><title>Site</title><link rel="icon" href="data:,">${snippet}</head><body><h1>Site</h1></body></html>` });
    });
    const open = async () => {
      await page.goto(`${SITE}/`);
      await page.locator('gs-widget .launcher:not(.pending)').waitFor();
      await page.locator('gs-widget .launcher').press('Enter');
      await page.locator('gs-widget .panel.visible').waitFor();
    };
    const showChat = () => page.evaluate(() => (window as unknown as { __gs_runtime: { _instance: { setTab(t: string): void } } }).__gs_runtime._instance.setTab('chat'));
    await open();
    await page.locator('gs-widget .home-root:not(.wy-skeleton)').waitFor();
    await showChat();
    const input = page.locator('gs-widget [data-msg-input]');
    return {
      page, context, errors, heard, open, showChat,
      sees: (text: string) => page.locator('gs-widget .msg-row').getByText(text),
      async says(text: string) {
        await expect(input).toBeEnabled();
        await input.fill(text);
        await input.press('Enter');
        await expect.poll(async () => (await q(
          `SELECT c.id FROM public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE c.workspace_id = $1 AND m.body = $2`, [ws, text])).length).toBe(1);
        return String((await q(`SELECT c.id FROM public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE c.workspace_id = $1 AND m.body = $2`, [ws, text]))[0].id);
      },
    };
  }

  const box = () => operator.page.locator('[data-inbox="composer-box"] textarea');
  const card = () => operator.page.locator('[data-translation="preview"]');
  const seen = () => card().getByRole('textbox', { name: words.preview.field });
  const bar = () => operator.page.locator('[data-translation="bar"]:visible');
  const inThread = (text: string) => operator.page.getByRole('log').getByText(text, { exact: true });
  async function openChat(conversation: string) {
    await operator.page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/inbox?c=${conversation}`, { waitUntil: 'domcontentloaded' });
    await operator.page.locator(`[data-conv-id="${conversation}"][data-state="selected"]`).waitFor({ timeout: 45_000 });
    await expect(box()).toBeEnabled();
  }
  async function turnOn() {
    await operator.page.getByRole('button', { name: words.bar.translateTip }).click();
    const dialog = operator.page.getByRole('alertdialog');
    await expect(dialog).toContainText(words.optIn.credit);
    await dialog.getByRole('button', { name: words.optIn.turnOn }).click();
    await expect(bar()).toHaveAttribute('data-translation-state', 'on');
  }
  async function readIn(name: string) {
    await bar().getByRole('button', { name: words.bar.readingMenu }).click();
    await operator.page.getByRole('menuitemradio', { name, exact: true }).click();
    await expect(operator.page.getByRole('menu')).toHaveCount(0);
  }
  /** Both texts of a message at once: the one the operator reads, and the other under it, smaller and quieter, each as its own language. */
  async function bothShown(read: { lang: string; text: string | RegExp }, other: { lang: string; text: string | RegExp }, page = operator.page) {
    const message = page.locator('[data-translation="bubble"]').filter({ has: page.locator(`p[lang="${read.lang}"]`, { hasText: read.text }) });
    const [first, second] = [message.locator('p').first(), message.locator('[data-translation-below] p')];
    await expect(first).toHaveText(read.text, { timeout: 45_000 });
    await expect(second).toHaveText(other.text);
    await expect(second).toHaveAttribute('lang', other.lang);
    await expect(message.getByRole('button')).toHaveCount(0);
    const look = (one: Locator) => one.evaluate((el) => {
      const [style, box] = [getComputedStyle(el), el.getBoundingClientRect()];
      return { size: parseFloat(style.fontSize), color: style.color, direction: style.direction, top: box.top, bottom: box.bottom };
    });
    const [above, below] = [await look(first), await look(second)];
    expect(below.size).toBeLessThan(above.size);
    expect(below.color).not.toBe(above.color);
    expect(below.top).toBeGreaterThanOrEqual(above.bottom);
    expect([above.direction, below.direction]).toEqual([read, other].map(({ lang }) => (lang === 'fa' ? 'rtl' : 'ltr')));
  }
  /** The operator's own choice: both texts at once (as it is from the start), or one at a time. */
  async function together(on: boolean) {
    await bar().getByRole('button', { name: words.bar.readingMenu }).click();
    const choice = operator.page.getByRole('menuitemcheckbox', { name: words.bar.bothTexts });
    await expect(choice).toHaveAttribute('aria-checked', String(!on));
    await choice.click();
    await expect(operator.page.getByRole('menu')).toHaveCount(0);
  }
  /** SHOTS_DIR: pictures for the eye, of the desktop's width and the phones'. */
  async function shot(name: string, page = operator.page, widths = [1440, 390, 320]) {
    const dir = process.env.SHOTS_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const before = page.viewportSize()!;
    for (const width of widths) {
      await page.setViewportSize({ width, height: width > 500 ? 900 : 780 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(dir, `${side.edition}-${name}-${width}.png`) });
    }
    await page.setViewportSize(before);
  }
  /** Nothing of the translation is wider than the screen. */
  const fits = (page: Page) => expect.poll(() => page.evaluate(() => [...document.querySelectorAll('[data-translation], [data-translation] :is(button, textarea, p)')]
    .filter((el) => !el.classList.contains('sr-only'))
    .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.left < -1 || r.right > innerWidth + 1); }).length)).toBe(0);

  /** A message box shows all of its draft, and the thread over it is at its end. */
  const draftWhole = (field: Locator) => expect.poll(() => field.evaluate((el) => {
    let thread = [...document.querySelectorAll('[data-translation="bubble"]')].pop()!.parentElement!;
    while (!/auto|scroll/.test(getComputedStyle(thread).overflowY)) thread = thread.parentElement!;
    return { cut: el.scrollHeight > el.clientHeight + 1, atEnd: thread.scrollHeight - thread.clientHeight - thread.scrollTop <= 1 };
  })).toEqual({ cut: false, atEnd: true });

  /** The panel in a narrow window: what of the translation is on screen stays there, and nothing of it, of the draft or of the top bar's account button is cut off. */
  async function narrow(...shown: Locator[]) {
    for (const width of [390, 320]) {
      await operator.page.setViewportSize({ width, height: 780 });
      for (const one of shown) await expect(one, `${width}px`).toBeVisible();
      await fits(operator.page);
      await draftWhole(box());
      const account = (await operator.page.locator('[data-tour="account"]').boundingBox())!;
      expect(account.x, `${width}px`).toBeGreaterThanOrEqual(0);
      expect(account.x + account.width, `${width}px`).toBeLessThanOrEqual(width);
    }
    await operator.page.setViewportSize({ width: 1440, height: 900 });
  }

  /** The visitor opens the chat again in each of the edition's templates: the reply once, whole, its address a link. */
  async function everyTemplate(who: Awaited<ReturnType<typeof visitor>>, reply: { text: string; dir: 'ltr' | 'rtl'; link: string }) {
    for (const template of side.templates) {
      await admin('PATCH', `/api/widget-settings/${ws}`, { widget_template_id: template }, rt.workspaceAdmin.token);
      await expect(async () => {
        await who.open();
        expect(JSON.parse(who.heard.findLast((answer) => answer.includes('"templateId"')) ?? '{}')).toMatchObject({ config: { templateId: template } });
      }).toPass({ timeout: 30_000 });
      await who.showChat();
      const row = who.sees(reply.text);
      await expect(row, template).toHaveCount(1, { timeout: 20_000 });
      // The thread may still be drawn anew right after it opened: scrolled once it stands.
      await expect(() => row.scrollIntoViewIfNeeded({ timeout: 2_000 })).toPass({ timeout: 10_000 });
      const drawn = await row.evaluate((el) => {
        const bubble = el.closest('.bubble') ?? el;
        const [box, panel] = [bubble.getBoundingClientRect(), (el.getRootNode() as ShadowRoot).querySelector('.panel')!.getBoundingClientRect()];
        // (A template that leaves the paragraph to its own letters says so in CSS.)
        const style = getComputedStyle(el);
        const letters = [...(el.textContent ?? '')].find((c) => /\p{L}/u.test(c)) ?? '';
        const own = /[\u0590-\u08ff]/.test(letters) ? 'rtl' : 'ltr';
        return { dir: style.unicodeBidi === 'plaintext' ? own : style.direction, inside: box.left >= panel.left && box.right <= panel.right, links: [...bubble.querySelectorAll('a')].map((a) => a.href) };
      });
      expect(drawn, template).toEqual({ dir: reply.dir, inside: true, links: [reply.link] });
      await shot(`visitor-${template}`, who.page, [390, 320]);
      expect(who.errors, template).toEqual([]);
    }
  }

  if (side.edition === 'international') {
  test('German visitor, Turkish operator: each reads and writes their own language, and nothing goes out unseen', async ({ browser }) => {
    german = await visitor(browser, 'de-DE');
    germanChat = await german.says('Guten Tag, wo ist meine Bestellung geblieben?');
    await openChat(germanChat);
    // Off: the message as it came, no model asked, the plan's quiet button.
    await expect(inThread('Guten Tag, wo ist meine Bestellung geblieben?')).toBeVisible();
    expect(ai.calls).toEqual([]);

    // The reading language first (the bar is there once it is on), then the visitor's message in it.
    ai.answer({ kind: 'ok', text: 'İyi günler, siparişim nerede kaldı?', source_language: 'de' });
    await turnOn();
    await readIn('Türkçe');
    await bothShown({ lang: 'tr', text: 'İyi günler, siparişim nerede kaldı?' }, { lang: 'de', text: 'Guten Tag, wo ist meine Bestellung geblieben?' });
    await expect(bar()).toContainText('German');
    await expect(bar()).toContainText('Turkish');
    // One at a time, for who wants it so: the other text is a press away.
    await together(false);
    await expect(inThread('Guten Tag, wo ist meine Bestellung geblieben?')).toHaveCount(0);
    await operator.page.getByRole('log').getByRole('button', { name: words.bubble.showOriginal }).click();
    await expect(inThread('Guten Tag, wo ist meine Bestellung geblieben?')).toBeVisible();
    await expect(inThread('İyi günler, siparişim nerede kaldı?')).toHaveCount(0);
    await operator.page.getByRole('log').getByRole('button', { name: words.bubble.showTranslation }).click();
    await together(true);

    // The reply: seen in German first, with its link as it is; the second Enter sends it.
    ai.reset();
    ai.answer({ kind: 'ok', source_language: 'tr' });
    await box().fill('Siparişiniz yolda: https://shop.example/takip?no=12');
    await box().focus();
    await operator.page.keyboard.down('Enter');
    await expect(seen()).toHaveValue('[de] Siparişiniz yolda: https://shop.example/takip?no=12');
    // Still held down (each further "down" is the key's repeat): nothing goes.
    for (let i = 0; i < 3; i += 1) await operator.page.keyboard.down('Enter');
    await operator.page.keyboard.up('Enter');
    await expect(seen()).toBeVisible();
    await expect(seen()).toHaveAttribute('lang', 'de');
    expect(operator.sends).toEqual([]);
    expect(ai.calls).toHaveLength(1);
    expect(ai.calls[0].request.prompt).not.toContain('shop.example');
    await narrow(bar(), seen());
    await shot('preview');
    await box().press('Enter');
    await expect(box()).toHaveValue('');
    await expect(german.sees('[de] Siparişiniz yolda:')).toHaveCount(1, { timeout: 30_000 });
    expect(await thread(germanChat)).toEqual([
      ['contact', 'Guten Tag, wo ist meine Bestellung geblieben?'],
      ['agent', '[de] Siparişiniz yolda: https://shop.example/takip?no=12'],
    ]);
    expect(ai.calls).toHaveLength(1);

    // What the operator wrote stands over what the visitor reads, for the team only.
    await bothShown({ lang: 'tr', text: /^Siparişiniz yolda:/ }, { lang: 'de', text: /^\[de\] Siparişiniz yolda:/ });
    await shot('thread');

    // The visitor's next message comes in Turkish by itself.
    ai.answer({ kind: 'ok', text: 'Teşekkür ederim!', source_language: 'de' });
    await german.says('Vielen Dank, das ist sehr nett von Ihnen!');
    await expect(inThread('Teşekkür ederim!')).toBeVisible({ timeout: 45_000 });
    const heard = german.heard.join('\n');
    for (const own of ['İyi günler', 'Teşekkür ederim', '"translation"', 'message_translation']) expect(heard).not.toContain(own);
    expect(heard.replaceAll('[de] Siparişiniz', '')).not.toContain('Siparişiniz');
    expect(operator.errors).toEqual([]);
    expect(german.errors).toEqual([]);
  });

  test('a reload finds everything as it was, and asks no model again', async () => {
    const [calls, runs] = [ai.calls.length, await settled()];
    await openChat(germanChat);
    await expect(inThread('İyi günler, siparişim nerede kaldı?')).toBeVisible({ timeout: 20_000 });
    await expect(inThread('Teşekkür ederim!')).toBeVisible();
    await expect(bar()).toHaveAttribute('data-translation-state', 'on');
    await operator.page.waitForTimeout(1_500);
    expect(ai.calls).toHaveLength(calls);
    expect(await settled()).toBe(runs);
  });

  test('a correction is what the visitor reads, and costs no second translation', async () => {
    ai.reset();
    const runs = await settled();
    await box().fill('Yarın sizde olur.');
    await box().press('Enter');
    await seen().fill('Morgen ist es bei Ihnen.');
    await card().getByRole('button', { name: words.preview.sendTranslation }).click();
    await expect(german.sees('Morgen ist es bei Ihnen.')).toHaveCount(1, { timeout: 30_000 });
    expect((await thread(germanChat)).at(-1)).toEqual(['agent', 'Morgen ist es bei Ihnen.']);
    expect(ai.calls).toHaveLength(1);
    await expect.poll(settled).toBe(runs + 1);
    const [row] = await q(`SELECT source_text, translated_text, corrected_text, message_id FROM public.message_translations WHERE conversation_id = $1 AND source_text = 'Yarın sizde olur.'`, [germanChat]);
    expect(row).toMatchObject({ translated_text: '[de] Yarın sizde olur.', corrected_text: 'Morgen ist es bei Ihnen.' });
    expect(row.message_id).toBeTruthy();
    expect(german.heard.join('\n')).not.toContain('Yarın sizde');
  });

  test('the visitor reads the translated reply once in every template', async () => {
    await everyTemplate(german, { text: '[de] Siparişiniz yolda:', dir: 'ltr', link: 'https://shop.example/takip?no=12' });
  });

  test('a failed provider: the next model answers; when none does, the draft stays and a person tries again', async () => {
    ai.reset();
    ai.answer({ kind: 'error', providerStatus: 503 }, MODEL);
    await box().fill('Kargo şirketi aradı.');
    await box().press('Enter');
    await expect(seen()).toHaveValue('[de] Kargo şirketi aradı.', { timeout: 30_000 });
    expect(ai.calls.map((c) => c.model)).toEqual([MODEL, NEXT_MODEL]);
    await box().press('Enter');
    await expect(german.sees('[de] Kargo şirketi aradı.')).toHaveCount(1, { timeout: 30_000 });

    const sent = operator.sends.length;
    ai.answer({ kind: 'error', providerStatus: 503 }, NEXT_MODEL);
    await box().fill('Bir sorun var mı?');
    await box().press('Enter');
    await expect(card()).toHaveAttribute('data-translation-state', 'failed', { timeout: 60_000 });
    await expect(card()).toContainText(words.errors.ai_unavailable);
    await box().press('Enter');
    await expect(box()).toHaveValue('Bir sorun var mı?');
    expect(operator.sends).toHaveLength(sent);
    await narrow(bar(), card().getByRole('button', { name: words.preview.sendOriginal }));
    await shot('failed');

    ai.reset();
    // A model that failed rests for a moment; a person's own try asks again until one answers.
    await expect(async () => {
      if (await card().getAttribute('data-translation-state') === 'failed') await card().getByRole('button', { name: words.preview.retry }).click();
      await expect(card()).toHaveAttribute('data-translation-state', 'ready', { timeout: 3_000 });
    }).toPass({ timeout: 90_000, intervals: [35_000] });
    await box().press('Enter');
    await expect(german.sees('[de] Bir sorun var mı?')).toHaveCount(1, { timeout: 30_000 });
  });

  test('exhausted credit: nobody is asked, it says so, and only the operator’s own click sends the original', async () => {
    await q(`UPDATE public.workspace_ai_balance_lots SET remaining_amount = 0 WHERE workspace_id = $1`, [ws]);
    await q(`UPDATE public.workspace_ai_wallets SET available_amount = 0 WHERE workspace_id = $1`, [ws]);
    ai.reset();
    const before = await thread(germanChat);
    await box().fill('Merhaba, hâlâ orada mısınız?');
    await box().press('Enter');
    await expect(card()).toContainText(words.errors.ai_allowance_exhausted, { timeout: 20_000 });
    expect(ai.calls).toEqual([]);
    expect(await thread(germanChat)).toEqual(before);
    await card().getByRole('button', { name: words.preview.sendOriginal }).click();
    await expect(german.sees('Merhaba, hâlâ orada mısınız?')).toHaveCount(1, { timeout: 30_000 });
    expect(operator.sends.at(-1)).not.toHaveProperty('translation');

    // The visitor's message stays readable, says why, and is translated by hand after a top-up.
    await german.says('Ja, ich warte noch auf eine Antwort.');
    await expect(inThread('Ja, ich warte noch auf eine Antwort.')).toBeVisible({ timeout: 45_000 });
    await expect(operator.page.getByRole('log')).toContainText(words.errors.ai_allowance_exhausted, { timeout: 20_000 });
    await credit(1_000_000);
    await operator.page.getByRole('log').getByRole('button', { name: words.bubble.retry }).click();
    await expect(inThread('[tr] Ja, ich warte noch auf eine Antwort.')).toBeVisible({ timeout: 20_000 });
  });

  test('English and Persian: right to left and left to right each as their own, and a late result stays in its own thread', async ({ browser }) => {
    const english = await visitor(browser, 'en-US');
    const chat = await english.says('Hello, can I still change the delivery address?');
    await openChat(chat);
    ai.reset();
    ai.answer({ kind: 'ok', text: 'سلام، هنوز می‌توانم نشانی ارسال را عوض کنم؟', source_language: 'en' });
    await turnOn();
    await readIn('فارسی');
    const persian = inThread('سلام، هنوز می‌توانم نشانی ارسال را عوض کنم؟');
    await expect(persian).toBeVisible({ timeout: 20_000 });
    await expect(persian).toHaveCSS('direction', 'rtl');
    await expect(persian).toHaveAttribute('lang', 'fa');

    // Slow: the operator goes to the other customer meanwhile.
    ai.answer({ kind: 'ok', text: 'Yes, until this evening.', source_language: 'fa', delayMs: 4_000 });
    await box().fill('بله، تا امشب.');
    await box().press('Enter');
    await expect(card()).toHaveAttribute('data-translation-state', 'translating');
    await operator.page.locator(`[data-conv-id="${germanChat}"]`).click();
    await operator.page.locator(`[data-conv-id="${germanChat}"][data-state="selected"]`).waitFor();
    await box().fill('یک لحظه');
    await expect.poll(async () => (await q(`SELECT status FROM public.message_translations WHERE conversation_id = $1 AND source_text = 'بله، تا امشب.'`, [chat]))[0]?.status, { timeout: 20_000 }).toBe('ready');
    await operator.page.waitForTimeout(1_000);
    await expect(card()).toHaveCount(0);
    await expect(box()).toHaveValue('یک لحظه');
    await operator.page.locator(`[data-conv-id="${chat}"]`).click();
    await expect(seen()).toHaveValue('Yes, until this evening.');
    await expect(seen()).toHaveCSS('direction', 'ltr');
    await expect(box()).toHaveCSS('direction', 'rtl');
    await shot('persian');
    await box().press('Enter');
    await expect(english.sees('Yes, until this evening.')).toHaveCount(1, { timeout: 30_000 });
    expect((await thread(chat)).at(-1)).toEqual(['agent', 'Yes, until this evening.']);
    expect((await thread(germanChat)).flat()).not.toContain('Yes, until this evening.');
    expect(english.heard.join('\n')).not.toContain('تا امشب');
    expect(english.errors).toEqual([]);
    expect(operator.errors).toEqual([]);
    await english.context.close();
  });

  test('turned off: the next reply goes at once and as it was written; what was translated stays', async () => {
    ai.reset();
    await operator.page.locator(`[data-conv-id="${germanChat}"]`).click();
    await operator.page.locator(`[data-conv-id="${germanChat}"][data-state="selected"]`).waitFor();
    await bar().getByRole('button', { name: words.bar.turnOff }).click();
    await expect(operator.page.getByRole('button', { name: words.bar.translateTip })).toBeVisible();
    await box().fill('Auf Wiedersehen!');
    await box().press('Enter');
    await expect(german.sees('Auf Wiedersehen!')).toHaveCount(1, { timeout: 30_000 });
    expect(operator.sends.at(-1)).toMatchObject({ body: 'Auf Wiedersehen!' });
    expect(operator.sends.at(-1)).not.toHaveProperty('translation');
    expect(ai.calls).toEqual([]);
    await bothShown({ lang: 'tr', text: /^Siparişiniz yolda:/ }, { lang: 'de', text: /^\[de\] Siparişiniz yolda:/ });
  });
  } else {
  const ASKED = 'Hello, is plan B still $49.90 a month? https://shop.example/plans?id=b';
  /** As the panel shows it: an address without its scheme. */
  const SHOWN = ASKED.replace('https://', '');
  const WRITTEN = 'بله، ۴۹٫۹۰ دلار یا ۳٬۵۰۰٬۰۰۰ تومان است: https://shop.example/pay?id=7';
  let english: Awaited<ReturnType<typeof visitor>>;
  let chat = '';
  test.afterAll(async () => { await english?.context.close().catch(() => undefined); });

  test('a Persian operator in a Persian panel, an English visitor in the Persian widget: both ways, amounts and links as they were, a correction, one bill each', async ({ browser }) => {
    english = await visitor(browser, 'en-US');
    await expect(english.page.locator('gs-widget .panel')).toHaveAttribute('dir', 'rtl');
    chat = await english.says(ASKED);
    await openChat(chat);
    await expect(operator.page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(inThread(SHOWN)).toBeVisible();
    expect(ai.calls).toEqual([]);

    ai.answer({ kind: 'ok', source_language: 'en' });
    await operator.page.getByRole('button', { name: words.bar.translateTip }).click();
    await shot('opt-in');
    await operator.page.keyboard.press('Escape');
    await expect(operator.page.getByRole('alertdialog')).toHaveCount(0);
    expect(ai.calls).toEqual([]);
    await turnOn();
    const read = operator.page.getByRole('log').locator('p[lang="fa"]');
    await expect(read).toHaveText(`[fa] ${SHOWN}`, { timeout: 20_000 });
    await expect(read).toHaveCSS('direction', 'rtl');
    await expect(read.locator('a')).toHaveAttribute('href', 'https://shop.example/plans?id=b');
    await bothShown({ lang: 'fa', text: `[fa] ${SHOWN}` }, { lang: 'en', text: SHOWN });
    expect(ai.calls).toHaveLength(1);

    ai.reset();
    ai.answer({ kind: 'ok', source_language: 'fa' });
    await box().fill(WRITTEN);
    await box().press('Enter');
    // The amounts in digits an English reader knows, the link as it is.
    await expect(seen()).toHaveValue('[en] بله، 49.90 دلار یا 3,500,000 تومان است: https://shop.example/pay?id=7');
    await expect(seen()).toHaveAttribute('dir', 'ltr');
    // A correction that lost the link says so, and one that kept it does not.
    await seen().fill('Yes, it is $49.90 or 3,500,000 Toman.');
    await expect(card().locator('[data-translation-missing]')).toContainText('https://shop.example/pay?id=7');
    await expect(card().locator('[data-translation-missing]')).not.toContainText('۴۹٫۹۰');
    await narrow(bar(), seen());
    await shot('preview');
    await seen().fill('Yes, it is $49.90 or 3,500,000 Toman: https://shop.example/pay?id=7');
    await card().getByRole('button', { name: words.preview.sendTranslation }).click();
    await expect(english.sees('Yes, it is $49.90 or 3,500,000 Toman:')).toHaveCount(1, { timeout: 30_000 });
    expect(await thread(chat)).toEqual([['contact', ASKED], ['agent', 'Yes, it is $49.90 or 3,500,000 Toman: https://shop.example/pay?id=7']]);
    expect(ai.calls).toHaveLength(1);
    await expect.poll(settled).toBe(2);
    await bothShown({ lang: 'fa', text: /^بله، ۴۹٫۹۰ دلار/ }, { lang: 'en', text: /^Yes, it is \$49\.90/ });
    await fits(operator.page);
    await shot('thread');
    const heard = english.heard.join('\n');
    for (const own of ['تومان است', '[fa]', '"translation"', 'message_translation']) expect(heard).not.toContain(own);
    expect(operator.errors).toEqual([]);
    expect(english.errors).toEqual([]);
  });

  test('every provider down: the reply stays unsent in the box until the operator says to send it as written', async () => {
    ai.reset();
    ai.answer({ kind: 'error', providerStatus: 503 });
    const before = await thread(chat);
    await box().fill('همین امروز فعال می‌شود.');
    await box().press('Enter');
    await expect(card()).toHaveAttribute('data-translation-state', 'failed', { timeout: 60_000 });
    await expect(card()).toContainText(words.errors.ai_unavailable);
    await narrow(bar(), card().getByRole('button', { name: words.preview.sendOriginal }));
    await shot('failed');
    await box().press('Enter');
    await expect(box()).toHaveValue('همین امروز فعال می‌شود.');
    expect(await thread(chat)).toEqual(before);
    await card().getByRole('button', { name: words.preview.sendOriginal }).click();
    await expect(english.sees('همین امروز فعال می‌شود.')).toHaveCount(1, { timeout: 30_000 });
    expect(operator.sends.at(-1)).not.toHaveProperty('translation');
  });

  test('the visitor reads the translated reply once in every template', async () => {
    await everyTemplate(english, { text: 'Yes, it is $49.90 or 3,500,000 Toman:', dir: 'ltr', link: 'https://shop.example/pay?id=7' });
  });

  test('the phone’s thread: the same rule, and nothing wider than its screen', async ({ browser }) => {
    ai.reset();
    ai.answer({ kind: 'ok', text: 'Is there anything else?', source_language: 'fa' });
    const phone = await panel(browser, true);
    await phone.page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/inbox/${chat}`, { waitUntil: 'domcontentloaded' });
    await bothShown({ lang: 'fa', text: `[fa] ${SHOWN}` }, { lang: 'en', text: SHOWN }, phone.page);
    await expect(phone.page.locator('[data-translation="bar"]')).toHaveAttribute('data-translation-state', 'on');
    const draft = phone.page.locator('textarea').last();
    await draft.fill('سؤال دیگری دارید؟ اگر نه، گفتگو را می‌بندم و رسید را همین‌جا برایتان می‌فرستم.');
    await phone.page.getByRole('button', { name: words.preview.preview }).last().click();
    const preview = phone.page.locator('[data-translation="preview"]');
    await expect(preview.getByRole('textbox')).toHaveValue('Is there anything else?', { timeout: 20_000 });
    for (const width of [390, 320]) {
      await phone.page.setViewportSize({ width, height: 780 });
      await fits(phone.page);
      await draftWhole(draft);
    }
    await shot('phone', phone.page, [390, 320]);
    expect(phone.sends).toEqual([]);
    await preview.getByRole('button', { name: words.preview.sendTranslation }).click();
    await expect.poll(async () => (await thread(chat)).at(-1)).toEqual(['agent', 'Is there anything else?']);
    expect(phone.sends).toHaveLength(1);
    expect(ai.calls).toHaveLength(1);
    // (The shell's own plugins are not in a browser.)
    expect(phone.errors.filter((e) => !/is not implemented on ios/.test(e))).toEqual([]);
    await phone.context.close();
  });
  }
});
