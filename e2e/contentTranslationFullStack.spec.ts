/**
 * The workspace's own texts in several languages on the real stack
 * (E2E_FULL_STACK=1: e2e/harness/setupFullStack.ts; docs/visitor-widget/
 * P2D.md): an owner in the built panel, visitors in the shipped widget, the
 * real server, billing and failover, and what PostgreSQL holds. German is
 * written by hand and by AI Translate, reviewed and published; a German
 * visitor reads it, also after a switch in the page; a draft never leaves the
 * server; the original changes and the owner is told, and only what changed is
 * asked and charged again. Both editions.
 *
 * This file runs a server of its own, with its own AI Runtime. Stubbed: the
 * AI provider (e2e/harness/fakeAiRuntime.ts) and the visitor's site.
 */
import { test, expect, type Browser, type BrowserContext, type Page, type Route } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { Pool } from 'pg';
import { contentTranslationEn, contentTranslationFa, contentTranslationTr } from '../src/i18n/contentTranslation';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '../src/lib/widgetEmbed';
import { startFakeAiRuntime, type FakeAiRuntime } from './harness/fakeAiRuntime';
import { API, buildWidgets, FILES, SITE, type LanguageBuild } from './harness/languageWidget';

const ROOT = process.cwd();
const DSN = (process.env.E2E_PG_SUPERUSER_DSN || 'postgres://app_test:app_test@127.0.0.1:5432/postgres')
  .replace(/\/[^/]*$/, `/${process.env.E2E_DB_NAME || 'gv_e2e_stack'}`);
const PORT = Number(process.env.E2E_CONTENT_PORT || 24153);
const MANIFEST_PORT = PORT + 1;
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const MODEL = 'model-one';
const SLUG = 'content-e2e';
const ARTICLE_SLUG = 'shipping';

interface Runtime {
  ports: { gateway: number; proxy: number };
  superAdmin: { token: string };
  workspaceAdmin: { userId: string; token: string };
  serviceRoleKey: string;
  anonKey: string;
}
type Row = Record<string, unknown>;

for (const side of [
  {
    edition: 'international', build: 'respok', region: 'multi', active: ['en', 'tr'], main: 'en', offered: ['en', 'de', 'tr'], other: 'tr', template: 't2-intl', words: contentTranslationEn,
    own: {
      welcome: 'Welcome to our little shop', topic: 'Where is my order', card: 'Ask our team', line: 'We answer in minutes', title: 'How we ship', excerpt: 'Costs and times',
      content: '<h2>Costs</h2><p>Shipping is five euros, see <a href="https://shop.example/costs?a=1">all costs</a>.</p><p>It takes two days.</p>', changed: 'How we ship now',
    },
  },
  {
    edition: 'iran', build: 'iran', region: 'iran', active: ['fa'], main: 'fa', offered: ['fa', 'en', 'de'], other: 'en', template: 't2', words: contentTranslationFa,
    own: {
      welcome: 'به فروشگاه کوچک ما خوش آمدید', topic: 'سفارش من کجاست', card: 'از تیم ما بپرسید', line: 'چنددقیقه‌ای جواب می‌دهیم', title: 'روش ارسال ما', excerpt: 'هزینه و زمان',
      content: '<h2>هزینه</h2><p>ارسال پنج یورو است، <a href="https://shop.example/costs?a=1">همه‌ی هزینه‌ها</a> را ببینید.</p><p>دو روز طول می‌کشد.</p>', changed: 'روش تازه‌ی ارسال ما',
    },
  },
] as const) test.describe(`content in several languages (real stack), ${side.edition}`, () => {
  const { words, own } = side;
  const GERMAN = { welcome: 'Willkommen in unserem kleinen Laden', topic: 'Wo ist meine Bestellung', card: 'Fragen Sie unser Team' };
  test.skip(process.env.E2E_FULL_STACK !== '1', 'needs E2E_FULL_STACK=1');
  test.describe.configure({ mode: 'serial', timeout: 150_000 });

  let rt: Runtime;
  let db: Pool;
  let server: ChildProcess;
  let manifest: Server;
  let build: LanguageBuild;
  let ai: FakeAiRuntime;
  let log = '';
  let owner: { page: Page; context: BrowserContext; errors: string[] };
  let german: Awaited<ReturnType<typeof visitor>> | undefined;
  let article = '';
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
    const person = rt.workspaceAdmin.userId;
    await q(`INSERT INTO public.user_phone_verifications (user_id, phone_e164, phone_verified_at) VALUES ($1, '+989120000000', now()) ON CONFLICT (user_id) DO UPDATE SET phone_verified_at = now()`, [person]);
    await q(`INSERT INTO public.billing_plans (id, name, slug, entitlements, limits) VALUES ($1, 'Content', $2, $3, '{"storage_mb": 100}')`,
      [plan, SLUG, {
        chat: true, chat_widget: true, visitor_tracking: true, widget_appearance: true, widget_welcome_message: true, widget_home_cards: true,
        knowledge_base: true, help_center: true, ai_assistant: true, content_translation: true, widget_visitor_languages: true, widget_quick_topics: true,
      }]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, SLUG, person]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, person]);
    await q('INSERT INTO public.widget_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [ws]);
    await q(
      `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status) VALUES ($1, $2, 'active')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [ws, plan]);
    article = String((await q(
      `INSERT INTO public.knowledge_base_articles (workspace_id, slug, title, excerpt, content, locale, status, visible_in_widget)
       VALUES ($1, $2, $3, $4, $5, $6, 'published', true) RETURNING id`, [ws, ARTICLE_SLUG, own.title, own.excerpt, own.content, side.main]))[0].id);
    // The AI as a platform sells it: priced and enforced.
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
      const [card] = await q(`INSERT INTO public.ai_rate_cards (provider, model_key) VALUES ('openai', $1) RETURNING id`, [MODEL]);
      for (const [type, amount] of [['INPUT_TOKENS', '1'], ['OUTPUT_TOKENS', '2']]) {
        await q(`INSERT INTO public.ai_rate_card_components (rate_card_id, component_type, unit_amount) VALUES ($1, $2, $3)`, [card.id, type, amount]);
      }
    }
    await q(`SELECT public.ai_grant_allowance($1, 1000000, 'c-content', 'plan', now() + interval '1 day', $2)`, [ws, `grant:${randomUUID()}`]);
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
    await admin('PUT', '/api/admin/visitor-languages', { enabled: side.offered, fallback: side.main });
    const catalog = await admin('GET', '/api/admin/widget-catalog') as { defaultId: string; templates: { id: string }[] };
    await admin('PUT', '/api/admin/widget-catalog', { defaultId: catalog.defaultId, templates: catalog.templates.map(({ id }) => ({ id, enabled: true })) });
    await settings({
      enabled: true, brand_name: 'Shop', kb_enabled: true, widget_template_id: side.template, welcome_message: own.welcome,
      widget_template_options: { topics: [{ label: own.topic, icon: 'box' }] },
      home_cards: [
        { id: 'team', type: 'contact', title: { [side.main]: own.card }, text: { [side.main]: own.line } },
        { id: 'ship', type: 'article', slug: ARTICLE_SLUG },
      ],
    });
    owner = await panel(browser);
  });

  test.afterAll(async () => {
    // The panel asks on by itself: a request still under way is nobody's any more.
    for (const who of [owner, german]) await who?.context.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined);
    await owner?.context.close().catch(() => undefined);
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

  const settings = (patch: Row) => admin('PATCH', `/api/widget-settings/${ws}`, patch, rt.workspaceAdmin.token);

  /** The owner's panel, answered by this file's own server. */
  async function panel(browser: Browser) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: side.main === 'fa' ? 'fa-IR' : 'en-US' });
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
        const res = await r.fetch({ url: `http://127.0.0.1:${PORT}${url.pathname}${url.search}` });
        heard.push(await res.text().catch(() => ''));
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
    const home = page.locator('gs-widget .home-root:not(.wy-skeleton)');
    const open = async () => {
      await page.goto(`${SITE}/`);
      await page.locator('gs-widget .launcher:not(.pending)').waitFor();
      await page.locator('gs-widget .launcher').press('Enter');
      await page.locator('gs-widget .panel.visible').waitFor();
      await home.waitFor();
    };
    await open();
    return {
      page, context, errors, heard, home, open,
      panel: page.locator('gs-widget .panel'),
      async pick(language: string) {
        await page.locator('gs-widget .gs-lang-btn').click();
        await page.locator(`gs-widget .gs-lang-list [data-lang="${language}"]`).click();
        await expect(page.locator('gs-widget .panel')).toHaveAttribute('lang', language);
      },
    };
  }

  /** SHOTS_DIR: pictures for the eye. Always: nothing of the page is wider than the screen, at each width. */
  async function seen(name: string, page = owner.page, widths = [1440, 390, 320]) {
    const dir = process.env.SHOTS_DIR;
    if (dir) mkdirSync(dir, { recursive: true });
    const before = page.viewportSize()!;
    for (const width of widths) {
      await page.setViewportSize({ width, height: width > 500 ? 900 : 780 });
      await page.waitForTimeout(300);
      await expect.poll(() => page.evaluate(() => {
        const roots = document.querySelectorAll('[data-page="translations"], [data-article-translations], [role="dialog"], [role="alertdialog"], [data-translate-link]');
        return [...roots].flatMap((root) => [root, ...root.querySelectorAll('button, input, textarea, p, a, h3')])
          .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 1 && (r.left < -1 || r.right > innerWidth + 1); })
          .map((el) => (el.textContent ?? '').slice(0, 40));
      }), `${name} at ${width}px`).toEqual([]);
      if (dir) await page.screenshot({ path: path.join(dir, `${side.edition}-${name}-${width}.png`), fullPage: width > 500 });
    }
    await page.setViewportSize(before);
  }

  const to = (where: string) => owner.page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/${where}`, { waitUntil: 'domcontentloaded' });
  const text = (key: string) => owner.page.locator(`[data-content-text="${key}"]`);
  const status = (key: string) => text(key).locator('[data-status]');
  const dialog = () => owner.page.locator('[data-ai-translate]');
  const rows = () => q(`SELECT kind, field, draft_text, draft_state, published_text FROM public.workspace_content_translations WHERE workspace_id = $1 AND language = 'de' ORDER BY kind, field`, [ws]);
  const estimate = async (name: string) => Number((await dialog().locator(`[data-estimate="${name}"] dd`).innerText()).replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/\D/g, ''));

  test('by hand: from the welcome message’s own screen to its German, and a topic; visitors get them once published', async ({ browser }) => {
    await to('widget?tab=appearance');
    const link = owner.page.locator('[data-translate-link="widget_text"]').first();
    await link.waitFor({ timeout: 45_000 });
    await expect(owner.page.locator('[data-page-hero="widget"] [data-translate-link="all"]')).toBeVisible();
    await link.scrollIntoViewIfNeeded();
    await seen('widget-links');
    await link.click();
    await expect(owner.page).toHaveURL(/\/translations\?kind=widget_text&field=welcome/);
    if (side.offered.indexOf('de') !== 1) await owner.page.locator('[data-language="de"]').click();
    await expect(status('widget_text//welcome')).toHaveAttribute('data-status', 'missing');
    // The owner's own language is known, and asks for nothing.
    await expect(owner.page.locator(`[data-language="${side.main}"]`)).toContainText(words.page.originals);
    await expect(text('widget_text//welcome').locator('[data-original]')).toHaveText(own.welcome);

    await text('widget_text//welcome').getByRole('textbox').fill(GERMAN.welcome);
    await text('widget_text//welcome').locator('[data-action="save"]').click();
    await expect(status('widget_text//welcome')).toHaveAttribute('data-status', 'draft_reviewed');
    german = await visitor(browser, 'de-DE');
    await expect(german.panel).toHaveAttribute('lang', 'de');
    await expect(german.home).toContainText(own.topic);
    expect(german.heard.join('\n')).not.toContain(GERMAN.welcome);

    await text('widget_text//welcome').locator('[data-action="publish"]').click();
    await expect(status('widget_text//welcome')).toHaveAttribute('data-status', 'published');
    await owner.page.locator('[data-kind]').click();
    await owner.page.getByRole('option', { name: words.kinds.topic }).click();
    const topic = owner.page.locator('[data-content-text^="topic/"]').first();
    await topic.getByRole('textbox').fill(GERMAN.topic);
    await topic.locator('[data-action="publish"]').click();
    await expect(topic.locator('[data-status]')).toHaveAttribute('data-status', 'published');
    expect(ai.calls).toEqual([]);

    await expect(async () => {
      await german!.open();
      await expect(german!.home).toContainText(GERMAN.topic, { timeout: 2_000 });
    }).toPass({ timeout: 40_000 });
    expect(german.heard.join('\n')).toContain(GERMAN.welcome);
    await expect(german.home).not.toContainText(own.topic);
    // The card nobody translated reads as its owner wrote it.
    await expect(german.home).toContainText(own.card);
    expect(german.errors).toEqual([]);
  });

  test('AI Translate: counted first and only after its press; drafts stay inside until a person reviewed and published them', async () => {
    await to('translations?language=de&kind=home_card');
    await status('home_card/team/title').waitFor({ timeout: 45_000 });
    await owner.page.locator('[data-action="ai-all"]').click();
    await expect(dialog().locator('[data-ai-start]')).toBeEnabled({ timeout: 20_000 });
    // The card's two texts and the article's three; what was written by hand is not among them.
    expect(await estimate('texts')).toBe(5);
    await expect(dialog().locator('[data-consumption-notice]')).toHaveText(words.ai.notice);
    await expect(dialog().locator('[data-estimate="cost"]')).toBeVisible();
    await seen('ai-ask');
    expect(ai.calls).toEqual([]);
    expect(await settled()).toBe(0);

    await dialog().locator('[data-ai-start]').click();
    await expect(dialog()).toHaveAttribute('data-ai-translate', 'done', { timeout: 40_000 });
    await expect(dialog().locator('[data-result="drafts"]')).toBeVisible();
    await expect(dialog().locator('[data-result="failed"]')).toHaveCount(0);
    await seen('ai-done');
    const asked = ai.calls.length;
    expect(asked).toBeGreaterThanOrEqual(5);
    await expect.poll(settled).toBe(asked);
    // The model saw words, never an address.
    expect(ai.calls.map((call) => call.request.prompt).join('\n')).not.toContain('shop.example');
    await dialog().getByRole('button', { name: words.ai.done }).click();
    await expect(status('home_card/team/title')).toHaveAttribute('data-status', 'draft_generated');
    await expect(text('home_card/team/title').getByRole('textbox')).toHaveValue(`[de] ${own.card}`);
    await seen('drafts');
    await german!.open();
    await expect(german!.home).toContainText(own.card);
    expect(german!.heard.join('\n')).not.toContain('[de] ');

    // Read, corrected in one place, reviewed all together, published all together.
    await text('home_card/team/title').getByRole('textbox').fill(GERMAN.card);
    await text('home_card/team/title').locator('[data-action="save"]').click();
    await expect(status('home_card/team/title')).toHaveAttribute('data-status', 'draft_reviewed');
    await owner.page.locator('[data-action="review-all"]').click();
    const sure = owner.page.getByRole('alertdialog');
    await seen('review-all');
    await sure.getByRole('button', { name: words.page.reviewAll }).click();
    await expect(sure).toHaveCount(0, { timeout: 20_000 });
    await expect(status('home_card/team/text')).toHaveAttribute('data-status', 'draft_reviewed');
    expect((await rows()).filter((row) => row.kind === 'kb_article' && row.published_text !== null)).toEqual([]);
    await owner.page.locator('[data-action="publish-all"]').click();
    await sure.getByRole('button', { name: words.page.publishAll }).click();
    await expect(sure).toHaveCount(0, { timeout: 20_000 });
    await expect(status('home_card/team/title')).toHaveAttribute('data-status', 'published');
    expect((await rows()).filter((row) => row.draft_text !== null || row.published_text === null)).toEqual([]);

    // The article beside itself, whole.
    await to(`translations?language=de&kind=kb_article`);
    await owner.page.locator(`[data-content-text="kb_article/${article}/content"]`).getByRole('link', { name: words.page.openArticle }).click();
    await expect(owner.page.locator('[data-article-translations="de"]')).toContainText('[de] ', { timeout: 20_000 });
    await seen('article');
    expect(ai.calls).toHaveLength(asked);
    expect(owner.errors).toEqual([]);
  });

  test('the German visitor reads all of it, the article too, and after each switch in the page the language they picked', async () => {
    await expect(async () => {
      await german!.open();
      await expect(german!.home).toContainText(GERMAN.card, { timeout: 2_000 });
    }).toPass({ timeout: 40_000 });
    await expect(german!.home).toContainText(`[de] ${own.line}`);
    await expect(german!.home).toContainText(`[de] ${own.title}`);
    await seen('visitor-de', german!.page, [390, 320]);

    await german!.home.locator(`[data-home-article="${ARTICLE_SLUG}"]`).last().click();
    const body = german!.page.locator('gs-widget .kb-article-body:not(.wy-sk-group)');
    await expect(body).toContainText('[de] ', { timeout: 20_000 });
    await expect(body.locator('a').first()).toHaveAttribute('href', 'https://shop.example/costs?a=1');
    await expect(german!.panel).toContainText(`[de] ${own.title}`);
    await seen('visitor-article', german!.page, [390, 320]);

    await german!.open();
    await german!.pick(side.other);
    await expect(german!.home).toContainText(own.card);
    await expect(german!.home).toContainText(own.topic);
    await expect(german!.panel).not.toContainText('[de] ');
    await expect(german!.panel).not.toContainText(GERMAN.topic);
    await german!.pick('de');
    await expect(german!.home).toContainText(GERMAN.card);
    await expect(german!.home).toContainText(GERMAN.topic);
    await expect(german!.home).not.toContainText(own.card);
    expect(german!.errors).toEqual([]);
  });

  test('the original changes: the owner is told, visitors keep the German, and only what changed is asked and charged again', async () => {
    const [asked, charged] = [ai.calls.length, await settled()];
    await admin('PATCH', `/api/knowledge-base/articles/${article}?workspaceId=${ws}`, { title: own.changed }, rt.workspaceAdmin.token);
    await settings({ welcome_message: `${own.welcome}!` });

    await to('widget?tab=appearance');
    await expect(owner.page.locator('[data-page-hero="widget"] [data-translate-link="all"] [data-outdated="2"]')).toBeVisible({ timeout: 45_000 });
    await to('translations?language=de');
    await expect(status('widget_text//welcome')).toHaveAttribute('data-status', 'outdated', { timeout: 30_000 });
    await expect(text('widget_text//welcome').locator('[data-outdated-note]')).toContainText(words.page.outdatedServed);
    await seen('outdated');
    await text('widget_text//welcome').locator('[data-action="still-right"]').click();
    await expect(status('widget_text//welcome')).toHaveAttribute('data-status', 'published');

    await owner.page.locator('[data-action="ai-all"]').click();
    await expect(dialog().locator('[data-ai-start]')).toBeEnabled({ timeout: 20_000 });
    expect(await estimate('texts')).toBe(1);
    await dialog().locator('[data-ai-start]').click();
    await expect(dialog().locator('[data-result="drafts"]')).toBeVisible({ timeout: 30_000 });
    expect(ai.calls).toHaveLength(asked + 1);
    await expect.poll(settled).toBe(charged + 1);
    await dialog().getByRole('button', { name: words.ai.done }).click();

    // Nothing is left to translate: a press would ask nobody, so there is none.
    await owner.page.locator('[data-action="ai-all"]').click();
    await expect(dialog()).toContainText(words.ai.nothing, { timeout: 20_000 });
    await expect(dialog().locator('[data-ai-start]')).toHaveCount(0);
    expect(ai.calls).toHaveLength(asked + 1);
    await german!.open();
    await expect(german!.home).toContainText(`[de] ${own.title}`);
    expect(german!.heard.join('\n')).not.toContain(`[de] ${own.changed}`);
    expect(owner.errors).toEqual([]);
    expect(german!.errors).toEqual([]);
  });

  test('without the plan’s key visitors read the originals and the page is locked with everything kept; with it again, the German is back', async () => {
    const [{ entitlements }] = await q('SELECT entitlements FROM public.billing_plans WHERE id = $1', [plan]);
    const key = (on: boolean) => admin('PUT', `/api/plans/admin/${plan}`, { entitlements: { ...(entitlements as Row), content_translation: on } });
    const [asked, kept] = [ai.calls.length, await rows()];
    await key(false);
    await expect(async () => {
      await german!.open();
      await expect(german!.home).toContainText(own.card, { timeout: 2_000 });
    }).toPass({ timeout: 90_000 });
    await expect(german!.panel).toHaveAttribute('lang', 'de');
    for (const german_ of [GERMAN.topic, GERMAN.card, '[de] ']) await expect(german!.panel).not.toContainText(german_);

    await expect(async () => {
      await to('translations?language=de');
      await expect(owner.page.locator('[data-translations-state="locked"]')).toBeVisible({ timeout: 15_000 });
    }).toPass({ timeout: 60_000 });
    await expect(text('widget_text//welcome').getByRole('textbox')).toHaveValue(GERMAN.welcome);
    await expect(text('widget_text//welcome').getByRole('textbox')).not.toBeEditable();
    await expect(owner.page.locator('[data-action="ai-all"], [data-action="publish"], [data-action="save"]')).toHaveCount(0);
    await seen('locked');
    expect(await rows()).toEqual(kept);

    await key(true);
    await expect(async () => {
      await german!.open();
      await expect(german!.home).toContainText(GERMAN.card, { timeout: 2_000 });
    }).toPass({ timeout: 90_000 });
    expect(ai.calls).toHaveLength(asked);
    expect(german!.errors).toEqual([]);
    if (side.main !== 'en') return;
    // The page in the panel's third language, whose words are the longest.
    await owner.page.evaluate(() => { for (const at of ['app-locale', 'app-locale-choice']) localStorage.setItem(at, 'tr'); });
    await to('translations?language=de');
    await expect(owner.page.getByRole('heading', { name: contentTranslationTr.page.title })).toBeVisible({ timeout: 30_000 });
    await text('widget_text//welcome').waitFor();
    await seen('turkish');
  });

  test('a question of the Q&A, written on a 320 px phone: every button of its form is whole', async () => {
    await q('INSERT INTO public.ai_agent_qna (workspace_id, question, answer, locale) VALUES ($1, $2, $3, $4)', [ws, own.topic, own.line, side.main]);
    const page = owner.page;
    await page.setViewportSize({ width: 320, height: 780 });
    await to('knowledge-base?tab=qna');
    await page.getByText(own.topic).waitFor({ timeout: 45_000 });
    await page.locator('button:has(svg.lucide-pencil)').click();
    const save = page.locator('button:has(svg.lucide-save)');
    await save.scrollIntoViewIfNeeded();
    expect(await save.evaluate((el) => {
      const [button, field] = [el.getBoundingClientRect(), el.closest('.card-elevated')!.querySelector('textarea')!.getBoundingClientRect()];
      return button.left >= field.left - 1 && button.right <= field.right + 1;
    })).toBe(true);
    if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${side.edition}-qna-edit-320.png`) });
    expect(owner.errors).toEqual([]);
  });
});
