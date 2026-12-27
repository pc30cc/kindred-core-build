/**
 * What a visitor can do with their chat, on the real stack (E2E_FULL_STACK=1:
 * e2e/harness/setupFullStack.ts; docs/visitor-widget/P6.md §13): the owner
 * turns the tools on, a visitor uses them in the shipped widget in every
 * template (the menu, "End chat", the look of the rating, the printout, a
 * window of its own), and the team reads who ended the chat. Both editions.
 *
 * This file runs a server of its own, and the visitor's side of the web: the
 * site, the widget's files and its API, each a site of its own on this machine
 * (`*.localhost`, over TLS), so the visitor's cookie is a third party's, as on
 * a customer's site. They are no Playwright routes: what a window asks for
 * first, while the page that opened it is still writing it, leaves before those
 * reach it. Stubbed: the site's page, and the browser's own print window, which
 * a headless browser does not have: the page it was asked for is kept, and
 * printed to a PDF. No mail is part of it: the platform sends visitors none
 * (shared/visitorEmail.ts).
 */
import { test, expect, type Browser, type BrowserContext, type Frame, type Locator, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createTlsServer, type Server as TlsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import type { RatingStyle } from '../shared/widgetControls';
import en from '../src/i18n/locales/en';
import fa from '../src/i18n/locales/fa';
import { buildWidgets, wordsOf, type LanguageBuild } from './harness/languageWidget';
import { resolveChromium } from './harness/widgetHarness';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '../src/lib/widgetEmbed';

// The visitor's web has a certificate made for this run. (The browser's own flag: a page's setting comes too late for a window's first requests.)
test.use({ launchOptions: { executablePath: resolveChromium(), args: ['--ignore-certificate-errors'] } });

const ROOT = process.cwd();
const DSN = (process.env.E2E_PG_SUPERUSER_DSN || 'postgres://app_test:app_test@127.0.0.1:5432/postgres')
  .replace(/\/[^/]*$/, `/${process.env.E2E_DB_NAME || 'gv_e2e_stack'}`);
const PORT = Number(process.env.E2E_CONTROLS_PORT || 24201);
const MANIFEST_PORT = PORT + 1;
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const SLUG = 'chat-controls-e2e';
const EDGE = '173.245.48.1';
/** The widget's files that come only with a part of this. */
const PARTS = /^runtime-(menu|window|print)\.(js|css)$/;
const ON = { chat_menu_enabled: true, chat_window_enabled: true, end_chat_enabled: true, chat_export_enabled: true };
const OFF = { chat_menu_enabled: false, chat_window_enabled: false, end_chat_enabled: false, chat_export_enabled: false, rating_style: 'auto' };
/** For the three templates of an edition, each another one than the template's own (stars, stars, faces). */
const LOOKS: readonly RatingStyle[] = ['faces', 'numbers', 'stars'];
const BY_VISITOR = { status: 'closed', reason: 'visitor', closer: 'visitor', lines: 1, events: 1 };
const LIVE = { status: 'open', reason: null, closer: null, lines: 0, events: 0 };

interface Runtime {
  ports: { gateway: number; proxy: number };
  superAdmin: { token: string };
  workspaceAdmin: { userId: string; token: string };
  serviceRoleKey: string;
  anonKey: string;
}
type Row = Record<string, unknown>;
/** Requests that wait: until so many of them are there, or until they are let go. */
interface Gate { end: string; left: number; all: Promise<void>; open(): void }
interface Asked { path: string; body: Row; status?: number; said?: Row }

/** A key and a certificate for `*.localhost`, for this run only. */
function certificate(): { key: Buffer; cert: Buffer } {
  const dir = mkdtempSync(path.join(tmpdir(), 'chat-controls-tls-'));
  try {
    const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:*.localhost', '-keyout', key, '-out', cert], { stdio: 'pipe' });
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
async function bodyOf(from: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of from) parts.push(part as Buffer);
  return Buffer.concat(parts);
}
function rowOf(json: Buffer): Row {
  try { return JSON.parse(json.toString() || '{}') as Row; } catch { return {}; } // (a file)
}

for (const side of [
  {
    edition: 'international', build: 'respok', region: 'multi', active: ['en', 'tr'], main: 'en', locale: 'en-US', templates: ['intl', 't1-intl', 't2-intl'], words: en,
    text: {
      hello: 'Where is my order?', answer: 'It left our warehouse this morning.', more: 'It will be with you tomorrow.', thanks: 'Thank you, that helps.',
      next: 'I have another question.', typed: 'I am still writing this', note: 'Refund only after the manager agrees',
      row: (n: number) => `Order ORD-${n}: Runner Pro shoes, size 42, black.`, shoe: 'shoes',
    },
  },
  {
    edition: 'iran', build: 'iran', region: 'iran', active: ['fa'], main: 'fa', locale: 'fa-IR', templates: ['default', 't1', 't2'], words: fa,
    text: {
      hello: 'سفارش من کجاست؟', answer: 'امروز صبح از انبار ما فرستاده شد.', more: 'فردا به دستتان می‌رسد.', thanks: 'ممنون، متوجه شدم.',
      next: 'یک پرسش دیگر دارم.', typed: 'هنوز در حال نوشتن هستم', note: 'بازگشت وجه فقط با تأیید مدیر',
      row: (n: number) => `سفارش ORD-${n}: کفش Runner Pro، سایز 42، رنگ مشکی.`, shoe: 'کفش',
    },
  },
] as const) test.describe(`the visitor's chat tools (real stack), ${side.edition}`, () => {
  const { text } = side;
  const words = side.words as typeof en;
  const says = wordsOf(side.main, 'controls');
  /** The line under an ended chat, which names nobody: each template's own words. */
  const endedLine = (template: string) => (template.startsWith('t1') ? wordsOf(side.main, 't1x').convEnded : template.startsWith('t2') ? wordsOf(side.main, 't2x').convClosed : wordsOf(side.main, 'core').wyEnded);
  test.skip(process.env.E2E_FULL_STACK !== '1', 'needs E2E_FULL_STACK=1');
  test.describe.configure({ mode: 'serial', timeout: 150_000 });

  let rt: Runtime;
  let db: Pool;
  let server: ChildProcess;
  let manifest: Server;
  let web: TlsServer;
  let build: LanguageBuild;
  let log = '';
  /** The visitor's web: the customer's site, the widget's files, its API. */
  let [SITE, FILES, API] = ['', '', ''];
  /** The visitor there is now, one at a time: what they asked for, and the page they print. */
  let now: { asked: Asked[]; files: string[]; paper: { html: string }; gate: Gate | null } = { asked: [], files: [], paper: { html: '' }, gate: null };
  let owner: { page: Page; context: BrowserContext; errors: string[] };
  const [plan, ws] = [randomUUID(), randomUUID()];
  const entitlements = {
    chat: true, chat_widget: true, contacts: true, visitor_tracking: true, widget_appearance: true, widget_visitor_languages: true,
    widget_chat_menu: true, widget_chat_window: true, widget_end_chat: true, widget_chat_export: true, widget_rating_styles: true,
  };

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
  /** An operator writes in it. */
  const answers = (conversation: string, body: string) => call('POST', '/api/conversations/send-message', { workspace_id: ws, conversation_id: conversation, body, client_message_id: randomUUID() });
  /** A conversation as the database has it: how it stands, who ended it, and how often that was written down. */
  async function stateOf(conversation: string): Promise<Row> {
    const [row] = await q(
      `SELECT c.status, c.metadata->>'closed_reason' AS reason, c.metadata->>'closed_by' AS closer,
        (SELECT count(*)::int FROM public.conversation_messages m WHERE m.conversation_id = c.id AND m.metadata->>'kind' = 'conversation_closed') AS lines,
        (SELECT count(*)::int FROM public.conversation_events e WHERE e.conversation_id = c.id AND e.payload->>'to' = 'closed') AS events
       FROM public.conversations c WHERE c.id = $1`, [conversation]);
    return row;
  }
  const ratings = async (conversation: string) => (await q('SELECT score FROM public.conversation_ratings WHERE conversation_id = $1 ORDER BY created_at', [conversation])).map((r) => Number(r.score));

  /** The owner's browser on the panel, its API on this file's server. */
  async function panel(browser: Browser) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: side.locale });
    context.setDefaultTimeout(45_000);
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
  /** A request of the visitor's browser, to one of its three sites. */
  async function serves(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, `https://${req.headers.host}`);
    const put = (status: number, type: string, body: string | Buffer) => { res.writeHead(status, { 'content-type': type, 'access-control-allow-origin': '*', 'cache-control': 'no-store' }).end(body); };
    if (url.origin === API) {
      const sent = await bodyOf(req);
      const one: Asked = { path: url.pathname, body: rowOf(sent) };
      // (What the browser asks before it asks is no request of the visitor's.)
      if (req.method !== 'OPTIONS') {
        now.asked.push(one);
        const at = now.gate;
        if (at && url.pathname.endsWith(at.end)) {
          at.left -= 1;
          if (at.left <= 0) { now.gate = null; at.open(); }
          await at.all;
        }
      }
      const answer = await new Promise<IncomingMessage>((ready, failed) => {
        httpRequest({ host: '127.0.0.1', port: PORT, path: req.url, method: req.method, headers: { ...req.headers, 'accept-encoding': 'identity', 'x-forwarded-for': EDGE } }, ready).on('error', failed).end(sent);
      });
      const said = await bodyOf(answer);
      if (/\/conversations\/[^/]+\/(close|csat|export)$/.test(url.pathname)) one.said = rowOf(said);
      one.status = answer.statusCode;
      const { connection: _connection, 'keep-alive': _keep, 'transfer-encoding': _chunks, ...headers } = answer.headers;
      res.writeHead(answer.statusCode!, headers).end(said);
    } else if (url.origin === FILES) {
      now.files.push(path.basename(url.pathname).replace(/\.[0-9a-f]{8,12}(?=\.)/, ''));
      const file = path.join(build.dist, url.pathname);
      if (existsSync(file)) put(200, TYPES[path.extname(file)] || 'application/octet-stream', readFileSync(file));
      else put(404, 'text/plain', '');
    } else if (url.pathname === '/printed') put(200, 'text/html; charset=utf-8', now.paper.html);
    else {
      const snippet = buildWidgetEmbedSnippet(
        resolveWidgetUrls({ widget_loader_base_url: FILES, widget_asset_base_url: FILES, widget_public_base_url: FILES, widget_api_base_url: API }), { variant: 'window', workspaceId: ws });
      put(200, 'text/html; charset=utf-8', `<!doctype html><html lang="${side.main}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Site</title><link rel="icon" href="data:,">${snippet}</head><body><h1>Site</h1></body></html>`);
    }
  }
  const goes = (to: string) => owner.page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}${to}`, { waitUntil: 'domcontentloaded' });
  /** Widget → Chat tools. */
  async function tools(): Promise<Locator> {
    await goes('/widget?tab=tools');
    const section = owner.page.locator('[data-chat-controls]');
    await section.waitFor({ timeout: 45_000 });
    return section;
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
    web = createTlsServer(certificate(), (req, res) => { serves(req, res).catch(() => res.destroy()); });
    await new Promise<void>((ready) => { web.listen(0, '127.0.0.1', ready); });
    [SITE, FILES, API] = ['shop', 'files', 'api'].map((name) => `https://${name}.localhost:${(web.address() as AddressInfo).port}`);
    db = new Pool({ connectionString: DSN, max: 2 });
    // The harness's chain leaves 251 out: the plan and phone checks it holds, as shipped.
    const parity = readFileSync(path.join(ROOT, 'database/migrations/251_production_parity.sql'), 'utf8');
    for (const name of ['check_workspace_entitlement', 'check_module_access', 'workspace_owner_phone_verified']) {
      await q(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\n(\\$\\w*\\$);\\n`).exec(parity)![0]);
    }
    await q('GRANT EXECUTE ON FUNCTION public.check_workspace_entitlement(uuid, text), public.check_module_access(uuid, text), public.workspace_owner_phone_verified(uuid) TO service_role');
    const person = rt.workspaceAdmin.userId;
    await q(`INSERT INTO public.user_phone_verifications (user_id, phone_e164, phone_verified_at) VALUES ($1, '+989120000000', now()) ON CONFLICT (user_id) DO UPDATE SET phone_verified_at = now()`, [person]);
    await q(`INSERT INTO public.billing_plans (id, name, slug, entitlements, limits) VALUES ($1, 'Tools', $2, $3, '{"storage_mb": 100}')`, [plan, SLUG, entitlements]);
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
    const catalog = await admin('GET', '/api/admin/widget-catalog') as { defaultId: string; templates: { id: string }[] };
    await admin('PUT', '/api/admin/widget-catalog', { defaultId: catalog.defaultId, templates: catalog.templates.map(({ id }) => ({ id, enabled: true })) });
    // A second language, so that the menu has one to change to.
    await q(`INSERT INTO public.widget_edition_settings (edition, visitor_languages) VALUES ($1, $2) ON CONFLICT (edition) DO UPDATE SET visitor_languages = EXCLUDED.visitor_languages`,
      [side.edition, { enabled: [side.main, 'de'], fallback: side.main }]);
    await settings({ enabled: true, brand_name: 'Shop', chat_enabled: true, widget_language: 'auto', widget_template_id: side.templates[0] });
    owner = await panel(browser);
  });

  test.afterAll(async () => {
    await owner?.context.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined);
    await owner?.context.close().catch(() => undefined);
    if (server && server.exitCode === null) {
      server.kill('SIGTERM');
      await once(server, 'exit');
    }
    manifest?.close();
    web?.closeAllConnections();
    web?.close();
    build?.cleanup();
    if (!db) return;
    for (const sql of [
      'DROP FUNCTION IF EXISTS public.check_module_access(uuid, text), public.check_workspace_entitlement(uuid, text), public.workspace_owner_phone_verified(uuid)',
      `UPDATE public.widget_edition_settings SET visitor_languages = '{}', chat_templates = '{}'`,
      `UPDATE public.platform_settings SET region_mode = 'multi', active_locales = '{en}'`,
    ]) await q(sql).catch(() => undefined);
    await q('DELETE FROM public.workspaces WHERE id = $1', [ws]).catch(() => undefined);
    await q('DELETE FROM public.billing_plans WHERE id = $1', [plan]).catch(() => undefined);
    await db.end();
  });

  // ─── The visitor ───
  /** A page with the widget in it, at `at`: in the page itself, or in the one frame of the chat's own window. */
  function tabOf(page: Page, at: Page | Frame = page) {
    const w = at.locator('gs-widget');
    const menu = w.locator('[data-chat-menu]');
    const question = w.locator('[data-chat-sheet="end"]');
    const tab = {
      page, w, menu, question,
      input: w.locator('[data-msg-input]'),
      panel: w.locator('.panel.visible'),
      thread: w.locator('[data-chat-messages]'),
      dots: w.locator('[data-chat-menu-toggle]'),
      item: (id: string) => menu.locator(`[data-chat-menu-action="${id}"]`),
      keep: question.locator('[data-sheet-keep]'),
      go: question.locator('[data-sheet-go]'),
      said: question.locator('[data-sheet-say]'),
      note: w.locator('[data-chat-note]'),
      card: w.locator('[data-csat]'),
      rate: (n: number) => w.locator(`[data-csat-rate="${n}"]`),
      send: w.locator('[data-csat-submit]'),
      async load(address = '/') {
        await page.goto(`${SITE}${address}`);
        await w.locator('.launcher:not(.pending)').waitFor();
      },
      async open() {
        await w.locator('.launcher').press('Enter');
        await tab.panel.waitFor();
        await w.locator('.home-root:not(.wy-skeleton), [data-msg-input]').first().waitFor();
        // (The panel places the focus itself, a moment after it opened.)
        await page.waitForTimeout(400);
      },
      view: (name: string) => at.evaluate((to) => (window as unknown as { __gs_runtime: { _instance: { setTab(t: string): void } } }).__gs_runtime._instance.setTab(to), name),
      /** The page is loaded again: back in the chat, where `shown` stands. */
      async returns(shown: string) {
        await tab.load();
        await tab.open();
        // Opened before the list of conversations came, it stands at home and offers the way back.
        const back = w.locator('[data-home-action="chat"]');
        await expect(async () => {
          if (await back.isVisible()) await back.click({ timeout: 1_000 });
          await expect(tab.thread.getByText(shown).last()).toBeVisible({ timeout: 2_000 });
        }).toPass({ timeout: 20_000 });
      },
      /** Writes a message; the conversation it is in. */
      async writes(said: string): Promise<string> {
        const stored = () => q(
          `SELECT c.id FROM public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id
           WHERE c.workspace_id = $1 AND m.sender_type = 'contact' AND m.body = $2 ORDER BY m.created_at DESC`, [ws, said]);
        const before = (await stored()).length;
        await tab.input.fill(said);
        await tab.input.press('Enter');
        await expect.poll(async () => (await stored()).length, `${said} is written once`).toBe(before + 1);
        return String((await stored())[0].id);
      },
      /** The menu, open: its items in their order. */
      async offers(): Promise<string[]> {
        if (!(await menu.isVisible())) await tab.dots.click();
        await menu.waitFor();
        return menu.locator('[data-chat-menu-action]').evaluateAll((all) => all.map((el) => el.getAttribute('data-chat-menu-action') ?? ''));
      },
      /** ⋯ → End chat: the question is up. */
      async asks() {
        await tab.dots.click();
        await tab.item('end').click();
        await question.waitFor();
      },
      async ends(template: string) {
        await tab.asks();
        await tab.go.click();
        await expect(question).toHaveCount(0);
        await expect(tab.thread.getByText(endedLine(template), { exact: true })).toHaveCount(1);
      },
    };
    return tab;
  }
  type Tab = ReturnType<typeof tabOf>;

  /** A visitor's browser on the site, and everything it asked for. */
  async function visitor(browser: Browser, o: { width?: number; blocked?: boolean } = {}) {
    const context = await browser.newContext({ viewport: { width: o.width ?? 1280, height: 820 }, locale: side.locale });
    context.setDefaultTimeout(30_000);
    const [asked, files, errors, elsewhere]: [Asked[], string[], string[], string[]] = [[], [], [], []];
    const paper = { html: '' };
    now = { asked, files, paper, gate: null };
    context.on('weberror', (e) => errors.push(e.error().message));
    context.on('request', (r) => { if (/^https?:/.test(r.url()) && ![SITE, FILES, API].includes(new URL(r.url()).origin)) elsewhere.push(r.url()); });
    await context.addInitScript(() => {
      // The page the print window was asked for (runs in every frame).
      window.print = () => { (window.top as unknown as { __printed?: string }).__printed = document.documentElement.outerHTML; };
    });
    if (o.blocked) await context.addInitScript(() => { window.open = () => null; });
    const hold = (end: string, until = Infinity) => {
      let open = () => { /* set below */ };
      const all = new Promise<void>((ready) => { open = ready; });
      now.gate = { end, left: until, all, open };
      return () => { now.gate = null; open(); };
    };
    const tab = tabOf(await context.newPage());
    return {
      context, errors, elsewhere, asked, files, paper, tab, hold,
      another: async () => tabOf(await context.newPage()),
      ends: () => asked.filter((r) => r.path.endsWith('/close')),
    };
  }
  type Visitor = Awaited<ReturnType<typeof visitor>>;

  /** The page once the server says of the widget what `ready` wants: loaded one time, for a load cut off by the next one is another matter. */
  async function loads(who: Visitor, ready: (config: Row) => boolean) {
    await expect(async () => {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/widget/bootstrap`, {
        method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'x-forwarded-for': EDGE }, body: JSON.stringify({ workspace_id: ws, include_config: true }),
      });
      const { config = {} } = (await res.json()) as { config?: Row };
      expect(ready(config), JSON.stringify({ status: res.status, templateId: config.templateId, controls: config.controls }).slice(0, 400)).toBe(true);
    }).toPass({ timeout: 30_000, intervals: [500, 1_000] });
    await who.tab.load();
  }
  const has = (config: Row, part: string) => (config.controls as Row | undefined)?.[part] === true;

  /** A visitor in a chat an operator answered, in this template with every tool on. */
  async function talking(browser: Browser, template: string, o: { width?: number; blocked?: boolean; look?: RatingStyle } = {}) {
    await settings({ ...ON, rating_style: o.look ?? 'auto', widget_template_id: template });
    const who = await visitor(browser, o);
    await loads(who, (c) => c.templateId === template && has(c, 'end') && ((c.controls as Row).rating ?? 'auto') === (o.look ?? 'auto'));
    await who.tab.open();
    await who.tab.view('chat');
    const conversation = await who.tab.writes(text.hello);
    await answers(conversation, text.answer);
    await who.tab.returns(text.answer);
    return { who, tab: who.tab, conversation };
  }
  /** Nothing broke in any page of theirs, and none asked anybody else for anything. */
  async function done(who: Visitor) {
    expect(who.errors).toEqual([]);
    expect(who.elsewhere).toEqual([]);
    await who.context.close();
  }

  // ─── What it looks like ───
  /** SHOTS_DIR: pictures for the eye. */
  async function shot(name: string, page: Page, widths: readonly number[] = [390, 320, 1440], at?: Locator) {
    const dir = process.env.SHOTS_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const before = page.viewportSize()!;
    for (const width of widths) {
      // (A part of a page is taken in one piece: the page is tall enough for it.)
      await page.setViewportSize({ width, height: at ? 2400 : width > 500 ? 900 : 780 });
      await page.waitForTimeout(350);
      await (at ?? page).screenshot({ path: path.join(dir, `${side.edition}-${name}-${width}.png`) });
    }
    await page.setViewportSize(before);
  }
  /** Nothing in `selector` stands outside the panel or the screen, at 390 and 320 px. */
  async function fits(tab: Tab, selector: string) {
    const before = tab.page.viewportSize()!;
    for (const width of [390, 320]) {
      await tab.page.setViewportSize({ width, height: 780 });
      await expect.poll(() => tab.w.evaluate((host, css) => {
        const root = host.shadowRoot!;
        const hold = root.querySelector('.panel')!.getBoundingClientRect();
        const box = root.querySelector(css);
        if (!box || !box.getBoundingClientRect().width) return ['it is not there'];
        return [box, ...box.querySelectorAll('*')].flatMap((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && (r.left < Math.max(hold.left, 0) - 1 || r.right > Math.min(hold.right, innerWidth) + 1) ? [`${el.tagName} ${el.getAttribute('class')} ${r.left}-${r.right}`] : [];
        });
      }, selector), `${selector} at ${width}px`).toEqual([]);
    }
    await tab.page.setViewportSize(before);
  }
  const focusIs = (tab: Tab, selector: string) => tab.w.evaluate((host, css) => !!host.shadowRoot!.activeElement?.matches(css), selector);
  const focused = (tab: Tab, selector: string) => expect.poll(() => focusIs(tab, selector), `${selector} has the focus`).toBe(true);
  /** Tab until it has the focus: never the mouse. */
  async function tabTo(tab: Tab, selector: string) {
    for (let i = 0; i < 60 && !(await focusIs(tab, selector)); i += 1) await tab.page.keyboard.press('Tab');
    expect(await focusIs(tab, selector), `${selector} is reached with Tab`).toBe(true);
  }

  test('the owner turns the tools on, one by one, and only what is on reaches the widget', async ({ browser }) => {
    const { page } = owner;
    const who = await visitor(browser);
    await loads(who, (c) => c.templateId === side.templates[0] && !('controls' in c));
    const section = await tools();
    // The two mails are not offered: the platform sends visitors none.
    expect(await section.locator('[data-control-part]').evaluateAll((all) => all.map((el) => el.getAttribute('data-control-part')))).toEqual(['menu', 'window', 'end', 'export']);
    for (const part of ['menu', 'window', 'end', 'export']) {
      const knob = section.locator(`[data-control-part="${part}"]`).getByRole('switch');
      await expect(knob).toHaveAttribute('aria-checked', 'false');
      await knob.click();
      await expect(knob).toHaveAttribute('aria-checked', 'true');
      await loads(who, (c) => has(c, part));
    }
    await section.locator('[data-rating-style="numbers"]').click();
    await loads(who, (c) => (c.controls as Row).rating === 'numbers');
    expect((await q('SELECT chat_menu_enabled, chat_window_enabled, end_chat_enabled, chat_export_enabled, rating_style FROM public.widget_settings WHERE workspace_id = $1', [ws]))[0])
      .toEqual({ ...ON, rating_style: 'numbers' });
    await shot('panel-tools', page, [1440, 390, 320], section);
    expect(owner.errors).toEqual([]);
    await done(who);
  });

  test('the menu, the end and the look of the rating, in every template, with the keyboard', async ({ browser }) => {
    test.setTimeout(360_000);
    for (const [n, template] of side.templates.entries()) {
      const { who, tab, conversation } = await talking(browser, template, { look: LOOKS[n] });
      const key = (name: string) => tab.page.keyboard.press(name);
      // Open from the keyboard, the first item has the focus; the arrows go round, Home and End to the ends.
      await tab.dots.focus();
      await key('Enter');
      const first = await tab.offers();
      expect(first.at(-1), template).toBe('end');
      expect(first, template).not.toContain('history');
      await focused(tab, `[data-chat-menu-action="${first[0]}"]`);
      await key('ArrowUp');
      await focused(tab, '[data-chat-menu-action="end"]');
      await key('ArrowDown');
      await focused(tab, `[data-chat-menu-action="${first[0]}"]`);
      await key('End');
      await focused(tab, '[data-chat-menu-action="end"]');
      await shot(`${template}-menu`, tab.page);
      await fits(tab, '[data-chat-menu]');
      // Escape puts the menu away, not the chat.
      await key('Escape');
      await expect(tab.menu).toBeHidden();
      await expect(tab.panel).toBeVisible();
      await focused(tab, '[data-chat-menu-toggle]');

      // The end is asked about; the safe answer has the focus, and Escape is one.
      await key('Enter');
      await key('End');
      await key('Enter');
      await expect(tab.question).toBeVisible();
      await expect(tab.w.getByRole('alertdialog', { name: says.endTitle })).toBeVisible();
      await focused(tab, '[data-sheet-keep]');
      await shot(`${template}-question`, tab.page);
      await fits(tab, '[data-chat-sheet]');
      await key('Escape');
      await expect(tab.question).toHaveCount(0);
      await expect(tab.panel).toBeVisible();
      expect(who.ends()).toEqual([]);
      expect(await stateOf(conversation)).toEqual(LIVE);
      await focused(tab, '[data-chat-menu-toggle]');
      await key('Enter');
      await key('End');
      await key('Enter');
      await key('Tab');
      await focused(tab, '[data-sheet-go]');
      await key('Enter');
      await expect(tab.question).toHaveCount(0);
      // Ended once: by the visitor, in one line that names nobody.
      await expect(tab.thread.getByText(endedLine(template), { exact: true })).toHaveCount(1);
      expect(await stateOf(conversation)).toEqual(BY_VISITOR);
      expect(who.ends().map((r) => [r.status, r.said?.already])).toEqual([[200, false]]);

      // One rating, in the look the workspace chose, from one to five whatever it looks like.
      await expect(tab.card).toHaveCount(1);
      await expect(tab.card.locator('[data-rate-style]')).toHaveAttribute('data-rate-style', LOOKS[n]);
      await expect(tab.card.locator('[data-csat-rate]')).toHaveCount(5);
      await tab.card.scrollIntoViewIfNeeded();
      await shot(`${template}-rating`, tab.page);
      await fits(tab, '[data-csat]');
      await tabTo(tab, '[data-csat-rate="4"]');
      await key('Enter');
      await expect(tab.rate(4)).toHaveAttribute('aria-pressed', 'true');
      await tabTo(tab, '[data-csat-submit]');
      await key('Enter');
      await expect(tab.send).toHaveCount(0);
      await expect.poll(() => ratings(conversation)).toEqual([4]);
      await shot(`${template}-rated`, tab.page);

      // The next message is another chat; this one is in the visitor's list, to be read.
      const second = await tab.writes(text.next);
      expect(second).not.toBe(conversation);
      expect(await stateOf(conversation)).toEqual(BY_VISITOR);
      // Now everything is in the menu, as the owner's page shows it.
      const all = await tab.offers();
      await tools();
      expect(await owner.page.locator('[data-menu-preview] [data-menu-item]').evaluateAll((items) => items.map((el) => el.getAttribute('data-menu-item'))), template).toEqual(all);
      await shot(`${template}-menu-all`, tab.page);
      await fits(tab, '[data-chat-menu]');
      await tab.item('history').click();
      await tab.w.locator(`[data-conversation-open="${conversation}"]`).click();
      await expect(tab.w.locator('[data-past-bar]')).toBeVisible();
      await expect(tab.thread.getByText(text.answer)).toBeVisible();
      expect(await tab.offers(), `${template}, a past chat`).toEqual(all.filter((id) => !['history', 'sound', 'end'].includes(id)));
      await done(who);
    }
  });

  test('on a phone, with the keyboard alone', async ({ browser }) => {
    for (const template of [side.templates[0], side.templates[1]]) {
      const { who, tab, conversation } = await talking(browser, template, { width: 320 });
      const key = (name: string) => tab.page.keyboard.press(name);
      await tabTo(tab, '[data-chat-menu-toggle]');
      await key('Enter');
      // A phone has no second window to open.
      expect(await tab.offers(), template).not.toContain('window');
      await key('End');
      await key('Enter');
      await focused(tab, '[data-sheet-keep]');
      // The question holds the focus: Tab goes round its two answers.
      for (const answer of ['go', 'keep', 'go']) {
        await key('Tab');
        await focused(tab, `[data-sheet-${answer}]`);
      }
      await key('Enter');
      await expect(tab.card).toHaveCount(1);
      expect(await stateOf(conversation)).toEqual(BY_VISITOR);
      await tabTo(tab, '[data-csat-rate="5"]');
      await key(' ');
      await tabTo(tab, '[data-csat-submit]');
      await key('Enter');
      await expect.poll(() => ratings(conversation)).toEqual([5]);
      await done(who);
    }
  });

  test('closing, minimising, Escape, another view, another page and a reload end nothing', async ({ browser }) => {
    test.setTimeout(240_000);
    for (const template of side.templates) {
      const { who, tab, conversation } = await talking(browser, template);
      await tab.w.locator('[data-panel-close]').click();
      await expect(tab.panel).toHaveCount(0);
      await tab.open();
      await tab.page.keyboard.press('Escape');
      await expect(tab.panel).toHaveCount(0);
      await tab.open();
      await tab.view('home');
      await tab.view('chat');
      // Put away with the question still up: that is no answer.
      await tab.asks();
      await tab.w.locator('[data-panel-close]').click();
      await expect(tab.panel).toHaveCount(0);
      await tab.open();
      await expect(tab.question).toHaveCount(0);
      await tab.load('/another-page');
      await tab.returns(text.answer);
      expect(who.ends(), template).toEqual([]);
      expect(await stateOf(conversation), template).toEqual(LIVE);
      // And it goes on where it was.
      expect(await tab.writes(text.thanks)).toBe(conversation);
      await done(who);
    }
  });

  test('a message still on its way is waited for, and what was typed is kept unless the chat is ended', async ({ browser }) => {
    const { who, tab, conversation } = await talking(browser, side.templates[0]);
    await tab.input.fill(text.typed);
    await tab.asks();
    await expect(tab.question.locator('[data-sheet-unsent]')).toHaveText(says.endUnsent);
    await tab.keep.click();
    await expect(tab.input).toHaveValue(text.typed);

    const letGo = who.hold('/message');
    await tab.input.fill(text.thanks);
    await tab.input.press('Enter');
    await tab.asks();
    await tab.go.click();
    await expect(tab.said).toHaveText(says.endSending);
    expect(who.ends()).toEqual([]);
    letGo();
    await expect(tab.question).toHaveCount(0, { timeout: 25_000 });
    expect(await stateOf(conversation)).toEqual(BY_VISITOR);
    // The message stands before the line that ends the chat.
    const rows = await q('SELECT body, sender_type FROM public.conversation_messages WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 2', [conversation]);
    expect(rows.map((r) => r.sender_type)).toEqual(['system', 'contact']);
    expect(rows[1].body).toBe(text.thanks);
    await done(who);
  });

  test('two tabs end one chat at the same moment, and rate it at the same moment: once each', async ({ browser }) => {
    const template = side.templates[1];
    const { who, tab, conversation } = await talking(browser, template);
    const other = await who.another();
    await other.returns(text.answer);
    const tabs = [tab, other];
    for (const one of tabs) { await one.page.bringToFront(); await one.asks(); }
    who.hold('/close', 2);
    for (const one of tabs) { await one.page.bringToFront(); await one.go.click(); }
    for (const one of tabs) {
      await expect(one.question).toHaveCount(0);
      await expect(one.thread.getByText(endedLine(template), { exact: true })).toHaveCount(1);
      await expect(one.card).toHaveCount(1);
    }
    expect(who.ends().map((r) => r.status)).toEqual([200, 200]);
    expect(who.ends().map((r) => r.said?.already).sort()).toEqual([false, true]);
    expect(new Set(who.ends().map((r) => r.said?.closed_id)).size).toBe(1);
    expect(await stateOf(conversation)).toEqual(BY_VISITOR);

    for (const [n, one] of tabs.entries()) { await one.page.bringToFront(); await one.rate(4 + n).click(); }
    who.hold('/csat', 2);
    for (const one of tabs) { await one.page.bringToFront(); await one.send.click(); }
    for (const one of tabs) await expect(one.send).toHaveCount(0);
    const [score, ...more] = await ratings(conversation);
    expect([4, 5]).toContain(score);
    expect(more).toEqual([]);
    await done(who);
  });

  test('an answer after the end brings the chat back, and its next end is written down and rated by itself', async ({ browser }) => {
    const template = side.templates[2];
    const { who, tab, conversation } = await talking(browser, template);
    await tab.ends(template);
    await expect(tab.card).toHaveCount(1);
    await answers(conversation, text.more);
    expect(await stateOf(conversation)).toEqual({ ...LIVE, lines: 1, events: 1 });
    await tab.returns(text.more);
    expect(await tab.writes(text.thanks)).toBe(conversation);
    await tab.asks();
    await tab.go.click();
    await expect(tab.question).toHaveCount(0);
    expect(await stateOf(conversation)).toEqual({ ...BY_VISITOR, lines: 2, events: 2 });
    // One card, under the end that stands.
    await expect(tab.card).toHaveCount(1);
    await tab.rate(3).click();
    await tab.send.click();
    await expect.poll(() => ratings(conversation)).toEqual([3]);
    await expect(tab.send).toHaveCount(0);
    await done(who);
  });

  test('turned off with a chat open, nothing is ended or lost; loaded again, the widget has nothing of it', async ({ browser }) => {
    test.setTimeout(240_000);
    for (const template of side.templates) {
      const { who, tab, conversation } = await talking(browser, template);
      expect(who.files.filter((f) => PARTS.test(f)), template).toContain('runtime-menu.js');
      await tab.input.fill(text.typed);
      await tab.asks();
      await settings(OFF);
      await tab.go.click();
      await expect(tab.said).toHaveText(says.endFailed);
      await tab.keep.click();
      await expect(tab.input).toHaveValue(text.typed);
      await tab.dots.click();
      await tab.item('pdf').click();
      await expect(tab.note).toHaveText(says.pdfFailed);
      expect(who.asked.filter((r) => /\/(close|export)$/.test(r.path)).map((r) => [r.status, r.said?.code])).toEqual([[403, 'END_CHAT_DISABLED'], [403, 'EXPORT_DISABLED']]);
      expect(await stateOf(conversation), template).toEqual(LIVE);

      who.files.length = 0;
      await loads(who, (c) => c.templateId === template && !('controls' in c));
      await tab.returns(text.answer);
      expect(who.files.filter((f) => PARTS.test(f)), template).toEqual([]);
      // t1 and t2 had their own menu before, with the sound in it; the others none.
      if (template === side.templates[0]) await expect(tab.dots).toHaveCount(0);
      else expect(await tab.offers(), template).toEqual(['sound']);
      await done(who);
    }
  });

  test('the team reads who ended it: the Inbox, the contact, the overview and the report', async ({ browser }) => {
    test.setTimeout(240_000);
    const { page } = owner;
    const { who, tab, conversation } = await talking(browser, side.templates[0]);
    await tab.ends(side.templates[0]);
    await done(who);
    // Another one, which the operator closes.
    const { who: second, conversation: closed } = await talking(browser, side.templates[0]);
    await call('PATCH', `/api/conversations/${closed}`, { workspace_id: ws, status: 'closed' });
    await done(second);
    const [{ contact_id: contact }] = await q('SELECT contact_id FROM public.conversations WHERE id = $1', [conversation]);
    const byVisitors = async () => Number((await q(`SELECT count(*)::int AS n FROM public.conversations WHERE workspace_id = $1 AND status = 'closed' AND metadata->>'closed_reason' = 'visitor'`, [ws]))[0].n);
    const count = new Intl.NumberFormat(side.locale).format(await byVisitors());

    await goes(`/inbox?status=closed&c=${conversation}`);
    const row = page.locator(`[data-conv-id="${conversation}"]`);
    await expect(row.locator('[data-inbox="row-closed-visitor"]')).toHaveText(words.inbox.closedVisitor, { timeout: 45_000 });
    await expect(page.locator(`[data-conv-id="${closed}"]`)).toBeVisible();
    await expect(page.locator(`[data-conv-id="${closed}"] [data-inbox="row-closed-visitor"]`)).toHaveCount(0);
    await expect(page.getByText(words.inbox['system.closedByVisitor']).first()).toBeVisible();
    await page.locator('[data-inbox="info-tabs"]').getByRole('button', { name: words.inbox.activity }).click();
    await expect(page.getByRole('listitem').filter({ hasText: words.inbox['timeline.reason.visitor'] })).toHaveCount(1);
    await shot('panel-inbox', page, [1440]);

    // Their contact, beside the chat and on its own page.
    await page.getByTitle(words.inbox.openContact).first().click();
    const drawer = page.getByRole('dialog');
    await drawer.getByRole('tab', { name: words.contacts.tabChats }).click();
    await expect(drawer.locator('[data-ended-by-visitor]')).toHaveText(words.inbox.closedVisitor);
    await shot('panel-contact-drawer', page, [1440]);
    await drawer.getByRole('button', { name: words.contacts.openFullPage }).click();
    await page.waitForURL(`**/${SLUG}/contacts/${contact}`);
    await page.getByRole('tab', { name: words.contacts.tabChats }).click();
    await expect(page.locator('[data-ended-by-visitor]')).toHaveText(words.inbox.closedVisitor);
    await shot('panel-contact', page, [1440, 390]);

    await goes('');
    await expect(page.locator('[data-closed-by-visitor]')).toHaveText(`${words.dashboard.visitorClosedConversations}: ${count}`, { timeout: 45_000 });
    await shot('panel-overview', page, [1440, 390]);
    await goes('/settings/operator-activity');
    await expect(page.locator(`[data-closed-by-visitor="${rt.workspaceAdmin.userId}"]`)).toContainText(count, { timeout: 45_000 });
    await expect(page.locator(`[data-closed-by-visitor="${rt.workspaceAdmin.userId}"]`)).toContainText(words.operatorActivity.col.visitorClosed);
    await shot('panel-report', page, [1440]);
    expect(owner.errors).toEqual([]);
  });

  test('the printout: every message the visitor reads, over several pages, and nothing that is not theirs', async ({ browser }) => {
    const { who, tab, conversation } = await talking(browser, side.templates[1]);
    // A long chat, with a note and a line for the team alone in it.
    for (let n = 1001; n <= 1070; n += 1) {
      await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, sender_id, body) VALUES ($1, $2, $3, $4)`,
        [conversation, n % 2 ? 'contact' : 'agent', n % 2 ? null : rt.workspaceAdmin.userId, text.row(n)]);
    }
    await call('POST', `/api/conversations/${conversation}/notes`, { workspace_id: ws, body: text.note });
    await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body, metadata) VALUES ($1, 'system', $2, '{"kind": "routing_unassigned", "internal": true}')`, [conversation, text.note]);
    await tab.dots.click();
    await tab.item('pdf').click();
    const asked = () => tab.page.evaluate(() => (window as unknown as { __printed?: string }).__printed ?? '');
    await expect.poll(asked, { timeout: 15_000 }).not.toBe('');
    who.paper.html = `<!doctype html>${await asked()}`;
    const paper = await who.context.newPage();
    await paper.goto(`${SITE}/printed`, { waitUntil: 'networkidle' });
    await expect(paper.locator('html')).toHaveAttribute('dir', side.main === 'fa' ? 'rtl' : 'ltr');
    await shot('printout', paper, [1440]);
    const pdf = await paper.pdf({ format: 'A4' });
    const { extractPdfText, PDF_TEXT_LIMITS } = await import('../server/services/ai-agent/files/pdfText');
    const read = await extractPdfText(pdf, { ...PDF_TEXT_LIMITS, maxChars: 200_000 });
    expect(read.pageCount).toBeGreaterThan(1);
    for (let n = 1001; n <= 1070; n += 1) expect(read.text.split(`ORD-${n}`), `ORD-${n}`).toHaveLength(2);
    for (const said of ['Runner Pro', text.shoe, 'Shop']) expect(read.text).toContain(said);
    // No note, no id, no address, no link: in the text, and in the page it was made of.
    for (const where of [read.text, await paper.locator('body').innerHTML()]) {
      expect(where).not.toContain(text.note);
      expect(where).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-|@|https?:/i);
    }
    // The chat is as it was: nothing was written, nothing ended.
    expect(await stateOf(conversation)).toEqual(LIVE);
    expect(who.asked.filter((r) => r.path.endsWith('/export')).map((r) => r.status)).toEqual([200]);
    await done(who);
  });

  test('the chat in a window of its own: the same chat, nothing twice, and every tab knows of its end', async ({ browser }) => {
    const template = side.templates[0];
    const { who, tab, conversation } = await talking(browser, template);
    await tab.dots.click();
    const opens = tab.page.waitForEvent('popup');
    await tab.item('window').click();
    const popup = await opens;
    const own = tabOf(popup, await (await popup.waitForSelector('iframe')).contentFrame() as Frame);
    await expect(own.thread.getByText(text.answer)).toBeVisible({ timeout: 20_000 });
    // Its address says nothing of the visitor or the chat.
    expect(await popup.evaluate(() => [window.name, location.search, location.hash])).toEqual([`gs-chat-${ws}`, '', '']);
    await expect(popup).toHaveTitle(says.windowTitle.replace('{name}', 'Shop'));
    // Once it stands, the page puts its own panel away.
    await expect(tab.panel).toHaveCount(0);
    await shot('window', popup, [420]);

    expect(await own.writes(text.thanks)).toBe(conversation);
    await tab.page.bringToFront();
    await tab.open();
    await expect(tab.thread.getByText(text.thanks)).toHaveCount(1);
    await expect(own.thread.getByText(text.thanks)).toHaveCount(1);
    await tab.dots.click();
    await expect(tab.item('window')).toContainText(says.windowGo);
    await tab.page.keyboard.press('Escape');

    // Ended there, it is ended here, with the one rating; rated here, it is rated there.
    await popup.bringToFront();
    await own.ends(template);
    await expect(tab.thread.getByText(endedLine(template), { exact: true })).toHaveCount(1, { timeout: 15_000 });
    await expect(tab.card).toHaveCount(1);
    await tab.page.bringToFront();
    await tab.rate(5).click();
    await tab.send.click();
    await expect(tab.send).toHaveCount(0);
    await expect(own.send).toHaveCount(0, { timeout: 15_000 });
    expect(await ratings(conversation)).toEqual([5]);
    expect(await stateOf(conversation)).toEqual(BY_VISITOR);
    // Its close is the window's own.
    await popup.bringToFront();
    const gone = popup.waitForEvent('close');
    await own.w.locator('[data-panel-close]').click();
    await gone;
    await done(who);
  });

  test('a browser that blocks the window: the chat says so and goes on where it is', async ({ browser }) => {
    const { who, tab, conversation } = await talking(browser, side.templates[2], { blocked: true });
    await tab.dots.click();
    await tab.item('window').click();
    await expect(tab.note).toHaveText(says.windowBlocked);
    await expect(tab.panel).toBeVisible();
    await shot('window-blocked', tab.page);
    expect(await tab.writes(text.thanks)).toBe(conversation);
    // It can be tried again.
    expect(await tab.offers()).toContain('window');
    await done(who);
  });
});
