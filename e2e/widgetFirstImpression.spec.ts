/**
 * The first impression (docs/visitor-widget/P1.md) on the real stack
 * (E2E_FULL_STACK=1: e2e/harness/setupFullStack.ts): what the panel saves goes
 * through the real routes into PostgreSQL, and a visitor who was never there
 * opens a public page with the Install tab's own snippet, whose boot, help
 * center and first message are the real server's. Both editions, all six chat
 * templates.
 *
 *   · a full home: topics, an article, an uploaded picture, a video and the
 *     contact card; coming into view sends nothing, a topic sends one message;
 *   · an article appears when it is published and goes when it is taken back;
 *   · an empty workspace, an AI that does not answer, a demo without a page, a
 *     team that is away and a plan that lost it all: each still has a way on.
 *
 * This file runs a server of its own: the harness's is an unlimited
 * self-hosted one, and here plans decide. The widget's files are the ones that
 * brand's build ships. Stubbed: the site, the file host (the folder the server
 * writes uploads to) and the video. SHOTS_DIR=<folder> keeps pictures.
 */
import { test, expect, type Browser, type BrowserContext, type Page, type Route } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { transformWidgetAsset } from '../scripts/build/widgetBrand.mjs';
import type { Edition } from '../shared/edition';
import { widgetStarterPreset } from '../shared/widgetStarterPresets';
import { EDITION_CHAT_WIDGET_TEMPLATES } from '../shared/widgetTemplates';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '../src/lib/widgetEmbed';

const ROOT = process.cwd();
const RUNTIME_FILE = path.join(ROOT, 'e2e/harness/.runtime.json');
const DSN = (process.env.E2E_PG_SUPERUSER_DSN || 'postgres://app_test:app_test@127.0.0.1:5432/postgres')
  .replace(/\/[^/]*$/, `/${process.env.E2E_DB_NAME || 'gv_e2e_stack'}`);
const PORT = Number(process.env.E2E_FIRST_IMPRESSION_PORT || Number(process.env.E2E_PORT_BASE || 24120) + 12);
const FILES = 'https://app.widget.test';
const API = 'https://api.widget.test';
const UPLOADS = 'https://files.widget.test';
const SITE = 'https://site.test';
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' };
const PICTURE = readFileSync(path.join(ROOT, 'public/apple-touch-icon.png'));

interface Runtime {
  ports: { gateway: number; proxy: number };
  superAdmin: { token: string };
  workspaceAdmin: { userId: string; token: string; workspaceId: string };
  serviceRoleKey: string;
  anonKey: string;
}
type Row = Record<string, unknown>;

const BRANDS = [
  { edition: 'iran', region: 'iran', build: 'iran', locale: 'fa', name: 'فروشگاه نمونه', article: { slug: 'nasb', title: 'نصب ویجت در سه قدم', body: 'کد را پیش از بسته شدن body بگذارید.' }, contact: 'سؤال دیگری دارید؟', picture: 'نشان فروشگاه', video: 'معرفی کوتاه', offer: 'پیشنهاد این هفته' },
  { edition: 'international', region: 'multi', build: 'respok', locale: 'en', name: 'Sample store', article: { slug: 'install', title: 'Install the widget in three steps', body: 'Put the code before the closing body tag.' }, contact: 'Still have a question?', picture: 'The store mark', video: 'A short introduction', offer: 'This week only' },
] as const satisfies ReadonlyArray<{ edition: Edition } & Row>;
type Brand = (typeof BRANDS)[number];

test.describe('first impression (real stack)', () => {
  test.skip(process.env.E2E_FULL_STACK !== '1', 'needs E2E_FULL_STACK=1');
  test.describe.configure({ mode: 'serial' });

  let rt: Runtime;
  let db: Pool;
  let server: ChildProcess;
  let log = '';
  let uploads = '';
  let stored: Row[] = [];
  let platform: Row = {};
  const plan = randomUUID();
  const ws: Record<'full' | 'empty', string> = { full: randomUUID(), empty: randomUUID() };
  const FEATURES = { chat: true, knowledge_base: true, chat_widget: true, visitor_tracking: true, widget_appearance: true, widget_home_cards: true, widget_reply_time_text: true, widget_business_hours: true, widget_quick_topics: true, widget_booking_page: true, widget_help_search: true, widget_reply_estimate: true, widget_queue_place: true };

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
  const settings = (id: string, body: Row) => owner('PATCH', `/api/widget-settings/${id}`, body);
  /** Does a visitor give a name and an e-mail before the first message? */
  const contactForm = (policy: 'force_on' | 'force_off') => admin('PATCH', '/api/widget-settings/platform/config', { id: platform.id, prechat_name_policy: policy, prechat_email_policy: policy });
  const planFeatures = (entitlements: Row) => admin('PUT', `/api/plans/admin/${plan}`, { entitlements });

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    rt = JSON.parse(readFileSync(RUNTIME_FILE, 'utf8')) as Runtime;
    db = new Pool({ connectionString: DSN, max: 2 });
    uploads = mkdtempSync(path.join(tmpdir(), 'widget-uploads-'));
    // The harness's chain leaves 251 out: the plan and phone checks it holds, as shipped.
    const parity = readFileSync(path.join(ROOT, 'database/migrations/251_production_parity.sql'), 'utf8');
    for (const name of ['check_workspace_entitlement', 'check_module_access', 'workspace_owner_phone_verified']) {
      const sql = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\n(\\$\\w*\\$);\\n`).exec(parity)?.[0];
      expect(sql, name).toBeTruthy();
      await db.query(sql!);
    }
    await db.query('GRANT EXECUTE ON FUNCTION public.check_workspace_entitlement(uuid, text), public.check_module_access(uuid, text), public.workspace_owner_phone_verified(uuid) TO service_role');
    // (In Iran the owner's phone is verified before the widget can be changed.)
    await db.query(`INSERT INTO public.user_phone_verifications (user_id, phone_e164, phone_verified_at) VALUES ($1, '+989120000000', now()) ON CONFLICT (user_id) DO UPDATE SET phone_verified_at = now()`, [rt.workspaceAdmin.userId]);
    await db.query(`INSERT INTO public.billing_plans (id, name, slug, entitlements, limits) VALUES ($1, 'First impression', 'first-impression', $2, '{"storage_mb": 100, "max_kb_articles": 100}')`, [plan, FEATURES]);
    for (const [kind, id] of Object.entries(ws)) {
      await db.query(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, $2, $2, $3)`, [id, `first-impression-${kind}`, rt.workspaceAdmin.userId]);
      await db.query(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [id, rt.workspaceAdmin.userId]);
      await db.query('INSERT INTO public.widget_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
      await db.query(
        `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status) VALUES ($1, $2, 'active')
         ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [id, plan]);
    }
    // The harness's own server runs on this database with every plan feature on: it would see automatic
    // assignment here, and its 30 s ticker would take the visitor out of the queue this server put them in.
    await db.query(`UPDATE public.widget_settings SET assignment_mode = 'manual' WHERE workspace_id = $1`, [ws.full]);
    stored = (await db.query(`SELECT value FROM public.app_runtime_config WHERE key = 'default_storage_provider'`)).rows as Row[];
    await db.query(
      `INSERT INTO public.app_runtime_config (key, value) VALUES ('default_storage_provider', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [{ provider: 'local', config: { local_path: uploads, public_url: UPLOADS } }]);
    await db.query(`NOTIFY pgrst, 'reload schema'`);

    server = spawn(path.join(ROOT, 'node_modules/.bin/tsx'), [path.join(ROOT, 'server/index.ts')], {
      cwd: ROOT,
      env: {
        ...process.env, PORT: String(PORT), SUPABASE_URL: `http://127.0.0.1:${rt.ports.gateway}`, SUPABASE_ANON_KEY: rt.anonKey,
        SUPABASE_SERVICE_ROLE_KEY: rt.serviceRoleKey, CORS_ORIGINS: `http://localhost:${rt.ports.proxy}`, SELF_HOST_BILLING_MODE: '', NODE_ENV: 'development',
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
    });
  });

  test.afterAll(async () => {
    server?.kill('SIGTERM');
    if (db) {
      await db.query('DELETE FROM public.workspaces WHERE id = ANY($1)', [Object.values(ws)]).catch(() => undefined);
      await db.query('DELETE FROM public.billing_plans WHERE id = $1', [plan]).catch(() => undefined);
      await db.query('DROP FUNCTION IF EXISTS public.check_module_access(uuid, text), public.check_workspace_entitlement(uuid, text), public.workspace_owner_phone_verified(uuid)').catch(() => undefined);
      await db.query(`DELETE FROM public.app_runtime_config WHERE key = 'default_storage_provider'`).catch(() => undefined);
      if (stored[0]) await db.query(`INSERT INTO public.app_runtime_config (key, value) VALUES ('default_storage_provider', $1)`, [stored[0].value]).catch(() => undefined);
      await db.query(`UPDATE public.platform_settings SET region_mode = 'multi', active_locales = '{en}'`).catch(() => undefined);
      await db.end();
    }
    if (uploads) rmSync(uploads, { recursive: true, force: true });
  });

  interface Visit { page: Page; context: BrowserContext; config: Row; posts: string[]; messages: Row[]; errors: string[] }

  /** Someone who was never there opens the site, and the widget on it. */
  async function visit(browser: Browser, brand: Brand, id: string, viewport = { width: 390, height: 780 }): Promise<Visit> {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const posts: string[] = [];
    const messages: Row[] = [];
    const errors: string[] = [];
    let config: Row = {};
    page.on('pageerror', (e) => errors.push(e.message));
    const urls = resolveWidgetUrls({ widget_loader_base_url: FILES, widget_asset_base_url: FILES, widget_public_base_url: FILES, widget_api_base_url: API });
    const snippet = buildWidgetEmbedSnippet(urls, { variant: brand.build === 'iran' ? 'window' : 'script', workspaceId: id });
    await context.route('**/*', async (r: Route) => {
      const req = r.request();
      const url = new URL(req.url());
      if (url.origin === API) {
        if (req.method() === 'POST') posts.push(url.pathname);
        if (url.pathname === '/api/widget/message') messages.push(JSON.parse(req.postData() || '{}') as Row);
        const res = await r.fetch({ url: `http://127.0.0.1:${PORT}${url.pathname}${url.search}` });
        if (/\/widget\/(boot|bootstrap)$/.test(url.pathname) && res.ok()) config = ((await res.json()) as { config: Row }).config;
        return r.fulfill({ response: res });
      }
      if (url.origin === FILES || url.origin === UPLOADS) {
        const file = url.origin === FILES ? path.join(ROOT, 'public', url.pathname) : path.join(uploads, decodeURIComponent(url.pathname));
        if (!existsSync(file)) return r.fulfill({ status: 404, body: '' });
        const ext = path.extname(file);
        const bytes = readFileSync(file);
        const own = url.pathname.startsWith('/widget/') && !url.pathname.includes('/vendor/') && (ext === '.js' || ext === '.css');
        return r.fulfill({ status: 200, contentType: TYPES[ext] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: own ? transformWidgetAsset(path.basename(file), bytes, brand.build) : bytes });
      }
      if (url.origin !== SITE) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({
        status: 200, contentType: 'text/html',
        body: `<!doctype html><html lang="${brand.locale}" dir="${brand.locale === 'fa' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Site</title><link rel="icon" href="data:,">${snippet}</head><body><main><h1>${brand.name}</h1></main></body></html>`,
      });
    });
    await page.goto(`${SITE}/`);
    // By the keyboard: a mouse click would wait for the button's entrance to end.
    await page.locator('gs-widget .launcher:not(.pending)').waitFor();
    await page.locator('gs-widget .launcher').press('Enter');
    await page.locator('gs-widget .home-root').waitFor();
    return { page, context, get config() { return config; }, posts, messages, errors };
  }

  /** The visitor goes; what is still on its way is dropped. */
  const leave = async (v: Visit) => { await v.context.unrouteAll({ behavior: 'ignoreErrors' }); await v.context.close(); };
  const cards = (page: Page) => page.locator('gs-widget [data-home-cards] .wy-hc:visible');
  const topic = (page: Page, label: string) => page.locator(`gs-widget [data-topic="${label}"]`);
  /** What starts or adds to a conversation. */
  const sent = (v: Visit) => v.posts.filter((p) => /\/api\/widget\/(message|offline-messages|conversations|identity|ai-agent)\b/.test(p));
  const conversations = async (id: string) => Number((await db.query('SELECT count(*) FROM public.conversations WHERE workspace_id = $1', [id])).rows[0].count);
  async function shot(page: Page, name: string) {
    if (!process.env.SHOTS_DIR) return;
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
  }

  for (const brand of BRANDS) {
    test.describe(brand.edition, () => {
      const preset = widgetStarterPreset(brand.edition, brand.locale);
      const [plans, ai, guide, demo] = preset.topics;
      const { offered } = EDITION_CHAT_WIDGET_TEMPLATES[brand.edition];
      const rich = offered.find((id) => id.startsWith('t2'))!;
      const say = (text: string) => ({ [brand.locale]: text });
      /** t1 keeps its topics for a new conversation, unless the workspace puts them on the home. */
      const onHome = (template: string) => (template.startsWith('t1') ? { homeTopics: true } : {});
      let article = '';

      test('the workspace fills its home in the panel', async () => {
        await planFeatures(FEATURES);
        await contactForm('force_off');
        await admin('PUT', '/api/admin/management/platform-settings', { region_mode: brand.region, active_locales: [brand.locale] });
        await admin('PUT', '/api/admin/widget-catalog', { defaultId: offered[0], templates: offered.map((id) => ({ id, enabled: true })) });
        for (const id of Object.values(ws)) {
          await settings(id, { enabled: true, locale: brand.locale, brand_name: brand.name, home_cards: [], widget_template_id: null, widget_template_options: {} });
        }
        await db.query('DELETE FROM public.knowledge_base_articles WHERE workspace_id = $1', [ws.full]);
        const made = await owner('POST', `/api/knowledge-base/articles?workspace_id=${ws.full}`, {
          workspace_id: ws.full, title: brand.article.title, slug: brand.article.slug, content: brand.article.body, locale: brand.locale, status: 'published',
        }) as { article: { id: string } };
        article = made.article.id;
        const picture = await owner('POST', `/api/widget-settings/${ws.full}/home-image`, { contentType: 'image/png', data: PICTURE.toString('base64') }) as { key: string; url: string };
        expect(picture.url).toBe(`${UPLOADS}/${picture.key}`);
        const saved = await settings(ws.full, {
          home_cards: [
            { id: 'guide', type: 'article', slug: brand.article.slug },
            { id: 'picture', type: 'image', image_key: picture.key, alt: say(brand.picture), title: say(brand.offer), href: `${SITE}/offer` },
            { id: 'film', type: 'video', video_url: `${SITE}/film.mp4`, title: say(brand.video) },
            { id: 'contact', type: 'contact', title: say(brand.contact) },
          ],
        }) as { settings: { home_cards: Row[] } };
        expect(saved.settings.home_cards.map((c) => c.type)).toEqual(['article', 'image', 'video', 'contact']);
        await settings(ws.empty, { home_cards: [{ id: 'guide', type: 'article', slug: brand.article.slug }, { id: 'contact', type: 'contact', title: say(brand.contact) }] });
      });

      for (const template of offered) {
        test(`${template}: a full home sends nothing for being seen, an article opens, a topic is one message`, async ({ browser }) => {
          const hasAsk = template.startsWith('t2');
          await settings(ws.full, { widget_template_id: template, widget_template_options: { topics: preset.topics, ...onHome(template), ...(hasAsk ? { askExamples: preset.askExamples } : {}), ...(template.startsWith('t1') ? {} : { queuePlace: true }) } });
          const before = await conversations(ws.full);
          const v = await visit(browser, brand, ws.full);
          const { page } = v;
          expect(v.config).toMatchObject({ templateId: template, edition: brand.edition, locale: brand.locale });
          await expect(cards(page)).toHaveCount(4);
          await expect(cards(page).first()).toContainText(brand.article.title);
          await expect(cards(page).last()).toContainText(brand.contact);
          for (const label of [plans.label, ai.fallback!, guide.label, demo.fallback!]) await expect(topic(page, label)).toHaveCount(1);
          // No AI and no booking page here: neither is promised.
          for (const label of [ai.label, demo.label]) await expect(topic(page, label)).toHaveCount(0);
          await shot(page, `${template}-390-home`);

          // Every card comes into view, the uploaded picture with it.
          for (const card of await cards(page).all()) await card.scrollIntoViewIfNeeded();
          await expect.poll(() => cards(page).nth(1).locator('img').evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
          await shot(page, `${template}-390-home-end`);
          await page.waitForTimeout(700);
          expect(sent(v)).toEqual([]);
          expect(await conversations(ws.full)).toBe(before);

          await cards(page).first().click();
          await expect(page.locator('gs-widget [data-body]')).toContainText(brand.article.body);
          await page.locator('gs-widget').evaluate((host) => {
            const back = host.shadowRoot!.querySelector<HTMLElement>('[data-kb-back], [data-view-back]');
            back?.click();
          });
          expect(sent(v)).toEqual([]);
          await leave(v);

          const second = await visit(browser, brand, ws.full);
          await topic(second.page, demo.fallback!).click();
          await expect(second.page.locator('gs-widget [data-body]')).toContainText(demo.fallback!);
          await expect.poll(() => conversations(ws.full)).toBe(before + 1);
          const written = async () => (await db.query(
            `SELECT m.body FROM public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id
              WHERE c.workspace_id = $1 AND m.sender_type = 'contact'`, [ws.full])).rows.map((r: Row) => r.body);
          await expect.poll(written).toEqual([demo.fallback]);
          // Waiting, first in line: the server's own place (t1 has always said it).
          await expect(second.page.locator('gs-widget [data-body]')).toContainText(template.startsWith('t1')
            ? (brand.locale === 'fa' ? 'نفر ۱ در صف' : '1st in line')
            : (brand.locale === 'fa' ? 'نوبت شما در صف: ۱' : 'Your place in the queue: 1'));
          await shot(second.page, `${template}-390-topic`);
          expect([...v.errors, ...second.errors]).toEqual([]);
          await leave(second);
          await db.query('DELETE FROM public.conversations WHERE workspace_id = $1', [ws.full]);
        });

        test(`${template}: an empty workspace offers no help, and its contact card starts the chat`, async ({ browser }) => {
          await settings(ws.empty, { widget_template_id: template });
          const v = await visit(browser, brand, ws.empty);
          await expect(cards(v.page)).toHaveCount(1);
          await expect(v.page.locator('gs-widget [data-home-action="help"], gs-widget [data-home-article], gs-widget [data-view="help"]:visible')).toHaveCount(0);
          await shot(v.page, `${template}-390-empty`);
          await cards(v.page).click();
          await expect(v.page.locator('gs-widget [data-msg-input]')).toBeVisible();
          expect(sent(v)).toEqual([]);
          await leave(v);
        });
      }

      test('"book a time": the workspace\'s page opens; without one, one message to the department it names', async ({ browser }) => {
        // Two departments, so that neither is every conversation's anyway.
        const [sales, support] = await Promise.all(['Sales', 'Support'].map(async (name) => {
          const { department } = await owner('POST', `/api/workspace-departments/${ws.full}`, { name }) as { department: { id: string } };
          await owner('PUT', `/api/workspace-departments/${ws.full}/${department.id}/members`, { user_ids: [rt.workspaceAdmin.userId] });
          return department.id;
        }));
        const topics = preset.topics.map((t) => (t.booking ? { ...t, departmentId: sales } : t));
        for (const template of offered) {
          const link = `${SITE}/book?from=${template}`;
          await settings(ws.full, { widget_template_id: template, widget_template_options: { topics, ...onHome(template) }, booking_url: link });
          const v = await visit(browser, brand, ws.full);
          await expect(topic(v.page, demo.fallback!)).toHaveCount(0);
          const opened = v.context.waitForEvent('page');
          await topic(v.page, demo.label).click();
          const page = await opened;
          await page.waitForLoadState();
          expect(page.url()).toBe(link);
          expect(await page.evaluate(() => window.opener)).toBeNull();
          expect(sent(v)).toEqual([]);
          await leave(v);

          await settings(ws.full, { booking_url: null });
          const asks = await visit(browser, brand, ws.full);
          await expect(topic(asks.page, demo.label)).toHaveCount(0);
          await topic(asks.page, demo.fallback!).click();
          await expect.poll(() => asks.messages).toHaveLength(1);
          expect(asks.messages[0]).toMatchObject({ department_id: sales });
          await expect.poll(async () => (await db.query(`SELECT metadata->>'department_id' AS department FROM public.conversations WHERE workspace_id = $1`, [ws.full])).rows).toEqual([{ department: sales }]);
          expect([...v.errors, ...asks.errors]).toEqual([]);
          await leave(asks);
          await db.query('DELETE FROM public.conversations WHERE workspace_id = $1', [ws.full]);
        }
        for (const id of [sales, support]) await owner('DELETE', `/api/workspace-departments/${ws.full}/${id}`);
        // Not an address a page can open: refused, and nothing changes.
        const refused = await fetch(`http://127.0.0.1:${PORT}/api/widget-settings/${ws.full}`, {
          method: 'PATCH', headers: { 'content-type': 'application/json', cookie: `gs_session=${rt.workspaceAdmin.token}`, origin: `http://localhost:${rt.ports.proxy}` }, body: JSON.stringify({ booking_url: 'http://insecure.example.test/' }),
        });
        expect(refused.status).toBe(400);
        expect(JSON.stringify(await refused.json())).toContain('invalid_booking_url');
      });

      if (brand.edition === 'iran') {
        test('t1: topics saved for a new conversation are not on the home by themselves', async ({ browser }) => {
          await settings(ws.full, { widget_template_id: 't1', widget_template_options: { topics: preset.topics } });
          const v = await visit(browser, brand, ws.full);
          expect(v.config.templateOptions).not.toHaveProperty('homeTopics');
          await expect(cards(v.page)).toHaveCount(4);
          await v.page.waitForTimeout(700);
          await expect(v.page.locator('gs-widget .home-root [data-topic]')).toHaveCount(0);
          await leave(v);
        });
      }

      test('with the contact form on, the words of a topic are in the composer after it', async ({ browser }) => {
        await contactForm('force_on');
        for (const template of offered) {
          await settings(ws.full, { widget_template_id: template, widget_template_options: { topics: preset.topics, ...onHome(template) } });
          const v = await visit(browser, brand, ws.full);
          await topic(v.page, plans.label).click();
          await v.page.locator('gs-widget [data-body] input[type="email"]').waitFor();
          expect(sent(v).filter((p) => p.endsWith('/message'))).toEqual([]);
          await v.page.locator('gs-widget [data-body] input[type="text"]').first().fill('Test');
          await v.page.locator('gs-widget [data-body] input[type="email"]').fill('visitor@example.test');
          await shot(v.page, `${template}-390-form`);
          await v.page.locator('gs-widget [data-prechat-submit]').click();
          await v.page.locator('gs-widget [data-msg-input]').waitFor();
          // Kept in the composer for them to send, not lost and not sent by itself.
          await expect(v.page.locator('gs-widget [data-msg-input]')).toHaveValue(plans.label);
          expect(await conversations(ws.full)).toBe(0);
          await shot(v.page, `${template}-390-form-after`);
          await leave(v);
        }
        await contactForm('force_off');
        await db.query('DELETE FROM public.conversations WHERE workspace_id = $1', [ws.full]);
      });

      test('an article taken back is gone for the next visitor, and back once published', async ({ browser }) => {
        await settings(ws.full, { widget_template_id: rich });
        for (const [status, shown] of [['draft', 3], ['published', 4]] as const) {
          await owner('PATCH', `/api/knowledge-base/articles/${article}?workspace_id=${ws.full}`, { workspace_id: ws.full, status });
          const v = await visit(browser, brand, ws.full);
          await expect(cards(v.page)).toHaveCount(shown);
          if (status === 'draft') await expect(v.page.locator('gs-widget [data-home-article], gs-widget [data-home-action="help"]')).toHaveCount(0);
          const open = await v.page.evaluate(async ([api, id, slug, locale]) => (await fetch(`${api}/api/widget/kb/article?workspace_id=${id}&slug=${slug}&locale=${locale}`)).status, [API, ws.full, brand.article.slug, brand.locale]);
          expect(open).toBe(status === 'draft' ? 404 : 200);
          await leave(v);
        }
        // Another workspace's article is nobody else's, whatever its card asks for.
        const other = await fetch(`http://127.0.0.1:${PORT}/api/widget/kb/categories?workspace_id=${ws.empty}&featured=${brand.article.slug}`, { headers: { origin: SITE } });
        expect(await other.json()).toMatchObject({ articles: [], featured: [] });
      });

      test('outside the opening hours the contact card takes a message, in every template', async ({ browser }) => {
        await settings(ws.full, { offline_mode: 'capture_message', business_hours: { enabled: true, timezone: 'UTC', weekly: {} } });
        for (const template of offered) {
          await settings(ws.full, { widget_template_id: template });
          const v = await visit(browser, brand, ws.full);
          expect((v.config.availability as Row).state).not.toBe('online');
          await expect(v.page.locator('gs-widget .home-root')).not.toContainText(brand.locale === 'fa' ? 'چند دقیقه' : 'a few minutes');
          await shot(v.page, `${template}-390-away-home`);
          await cards(v.page).last().click();
          await expect(v.page.locator('gs-widget [data-msg-input]:visible, gs-widget [data-fb-submit]:visible').first()).toBeVisible();
          await shot(v.page, `${template}-390-away`);
          await leave(v);
        }
        // Closed now, open each day from a quarter past an hour to come (t2 leaves ":00" out): the time the team is back, and no other promise.
        const back = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 + 2.25 * 3_600_000);
        const hour = String(back.getUTCHours()).padStart(2, '0');
        const day = [{ from: `${hour}:15`, to: `${hour}:59` }];
        await settings(ws.full, { business_hours: { enabled: true, timezone: 'UTC', weekly: Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, day])) } });
        const clock = (hour12: boolean) => new Intl.DateTimeFormat(brand.locale === 'fa' ? 'fa-IR' : 'en-US', { hour: 'numeric', minute: '2-digit', hour12, timeZone: brand.locale === 'fa' ? 'Asia/Tehran' : 'UTC' })
          .formatToParts(back).filter((p) => p.type === 'hour' || p.type === 'minute').map((p) => p.value).join(':');
        for (const template of offered) {
          await settings(ws.full, { widget_template_id: template });
          const v = await visit(browser, brand, ws.full);
          expect((v.config.availability as Row).next_open_at).toBe(back.toISOString());
          await expect(v.page.locator('gs-widget .home-root')).toContainText(new RegExp(`${clock(true)}|${clock(false)}`));
          await shot(v.page, `${template}-390-away-until`);
          await leave(v);
        }
        await settings(ws.full, { business_hours: { enabled: false } });
      });

      test('online with nothing measured: the team is said to be online, and no reply time is promised', async ({ browser }) => {
        for (const template of offered) {
          await settings(ws.full, { widget_template_id: template });
          const v = await visit(browser, brand, ws.full);
          expect((v.config.availability as Row).state).toBe('online');
          expect(v.config).not.toHaveProperty('replyEstimate');
          const home = v.page.locator('gs-widget .home-root');
          await expect(home).toContainText(brand.locale === 'fa' ? /آنلاین/ : /online/i);
          await expect(home).not.toContainText(brand.locale === 'fa' ? /دقیقه|به‌زودی|سریع/ : /minute|shortly|soon|fast/i);
          await shot(v.page, `${template}-390-online`);
          await leave(v);
        }
      });

      test('the reply time said is the one measured, once there is enough to measure', async ({ browser }) => {
        const line = brand.locale === 'fa' ? 'معمولاً در حدود ۵ دقیقه پاسخ می‌دهیم' : 'Usually replies in about 5 minutes';
        // 24 conversations of the last days at this hour, each answered by a person after four minutes.
        await db.query(
          `WITH c AS (
             INSERT INTO public.conversations (workspace_id, status, created_at)
             SELECT $1, 'closed', now() - make_interval(days => 1 + g % 12, mins => g) FROM generate_series(1, 24) g RETURNING id, created_at)
           INSERT INTO public.conversation_messages (conversation_id, sender_type, body, created_at)
           SELECT id, 'contact'::public.sender_type, 'x', created_at FROM c UNION ALL SELECT id, 'agent', 'x', created_at + interval '4 minutes' FROM c`, [ws.full]);
        const stats = await owner('GET', `/api/widget-settings/${ws.full}/reply-estimate`);
        expect(stats).toMatchObject({ sample: 24, minSample: 20, windowDays: 28, minutes: 5, reason: 'ok' });
        await settings(ws.full, { widget_template_id: offered[0], reply_time_estimate_enabled: true });
        // Said to the first visitor too, unless its read takes longer than the page waits.
        await expect(async () => {
          const v = await visit(browser, brand, ws.full);
          try {
            expect(v.config.replyEstimate).toMatchObject({ minutes: 5 });
            await expect(v.page.locator('gs-widget [data-body]')).toContainText(line);
            await shot(v.page, `${offered[0]}-390-estimate`);
          } finally { await leave(v); }
        }).toPass({ timeout: 20_000 });
        // The owner's own words win; the empty workspace promises no time.
        await settings(ws.full, { reply_time_text: brand.contact });
        const own = await visit(browser, brand, ws.full);
        expect(own.config).not.toHaveProperty('replyEstimate');
        await leave(own);
        await settings(ws.empty, { reply_time_estimate_enabled: true });
        expect(await owner('GET', `/api/widget-settings/${ws.empty}/reply-estimate`)).toMatchObject({ minutes: null, reason: 'too_few' });
        await settings(ws.full, { reply_time_text: null, reply_time_estimate_enabled: false });
        await db.query('DELETE FROM public.conversations WHERE workspace_id = $1', [ws.full]);
      });

      test('a plan that lost it all: the default template, no cards, no topics, a conversation as ever', async ({ browser }) => {
        await planFeatures({ ...FEATURES, widget_appearance: false, widget_home_cards: false, widget_quick_topics: false, widget_reply_estimate: false });
        const v = await visit(browser, brand, ws.full);
        expect(v.config.templateId).toBe(offered[0]);
        for (const key of ['homeCards', 'homeStyleUrl', 'replyEstimate']) expect(v.config).not.toHaveProperty(key);
        await expect(v.page.locator('gs-widget [data-home-cards], gs-widget [data-topic]')).toHaveCount(0);
        await v.page.locator('gs-widget [data-home-action="chat"]').first().click();
        await expect(v.page.locator('gs-widget [data-msg-input]')).toBeVisible();
        await leave(v);
        // Nothing of the workspace's is lost: the plan is back, and so are the cards.
        await planFeatures(FEATURES);
        const back = await visit(browser, brand, ws.full);
        await expect(cards(back.page)).toHaveCount(4);
        await leave(back);
      });
    });
  }
});
