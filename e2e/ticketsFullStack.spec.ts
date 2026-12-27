/**
 * A visitor's tickets on the real stack (E2E_FULL_STACK=1:
 * e2e/harness/setupFullStack.ts; docs/visitor-widget/P5.md): opened in the
 * shipped widget, answered, resolved, opened again, closed and followed up, in
 * both editions and all six templates; then what goes wrong on the way, whose
 * a ticket is, and what it never is.
 *
 * This file runs a server of its own. Stubbed: the visitor's site, the network
 * where a case cuts it, and the workspace's WHMCS, which only counts its calls.
 */
import { test, expect, type Browser, type BrowserContext, type Locator, type Page, type Route } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { widgetTicketsEn } from '../src/i18n/widgetTickets';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '../src/lib/widgetEmbed';
import { TICKET_REFERENCE } from '../shared/visitorTickets';
import { API, buildWidgets, FILES, SITE, wordsOf, type LanguageBuild } from './harness/languageWidget';

const ROOT = process.cwd();
const DSN = (process.env.E2E_PG_SUPERUSER_DSN || 'postgres://app_test:app_test@127.0.0.1:5432/postgres')
  .replace(/\/[^/]*$/, `/${process.env.E2E_DB_NAME || 'gv_e2e_stack'}`);
const PORT = Number(process.env.E2E_TICKETS_PORT || 24186);
/** Beside it: the widget's manifest, and the WHMCS. */
const SIDE_PORT = PORT + 1;
const WHMCS = 'https://billing.example';
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const SLUG = 'tickets-e2e';
/** The key the server keeps the stores' secrets under, and so does this file. */
const MASTER = 'e2e-tickets-master-key-0123456789abcdef';
/** An address of Cloudflare's: only behind one is the visitor's address believed. */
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
interface Asked { method: string; url: string; path: string; body: Row; sent: string }
interface Ticket { id: string; reference: string; subject: string; source: string; conversation_id: string; follow_up_of: string | null; department_id: string | null; status: string; tags: string[] | null; contact_id: string; said: number }
interface Written { subject?: string; description?: string; email?: string; department?: string; file?: boolean }

for (const side of [
  {
    edition: 'international', build: 'respok', region: 'multi', active: ['en', 'tr'], main: 'en', locale: 'en-US', templates: ['intl', 't1-intl', 't2-intl'],
    text: {
      subject: 'The lamp came broken', what: 'The parcel was open.\nThe glass is cracked.', typed: 'Is anybody there?', hello: 'Hello, one question', reply: 'Please send a photo of it.', sorry: 'We are sorry about that.',
      again: 'It is broken again', second: 'The new lamp', still: 'The one you sent has no bulb.', other: 'Another matter', sales: 'Sales', tech: 'Technical',
      title: 'Write to our workshop', done: 'We read every ticket on the day it comes.', topics: 'What is it about?', broken: 'Something is broken', teams: 'Which team?', write: 'Tell us what happened.',
    },
  },
  {
    edition: 'iran', build: 'iran', region: 'iran', active: ['fa'], main: 'fa', locale: 'fa-IR', templates: ['default', 't1', 't2'],
    text: {
      subject: 'چراغ شکسته رسید', what: 'بسته باز بود.\nشیشه‌ی چراغ ترک دارد.', typed: 'کسی هست؟', hello: 'سلام، یک پرسش دارم', reply: 'لطفاً یک عکس از آن بفرستید.', sorry: 'بابت آن متأسفیم.',
      again: 'دوباره شکست', second: 'چراغ تازه', still: 'چراغی که فرستادید لامپ ندارد.', other: 'موضوع دیگری', sales: 'فروش', tech: 'فنی',
      title: 'برای کارگاه ما بنویسید', done: 'هر تیکت را همان روز می‌خوانیم.', topics: 'درباره‌ی چیست؟', broken: 'چیزی شکسته است', teams: 'کدام بخش؟', write: 'بنویسید چه شده است.',
    },
  },
] as const) test.describe(`visitor tickets (real stack), ${side.edition}`, () => {
  const { text } = side;
  const words = wordsOf(side.main, 'ticket');
  const form = wordsOf(side.main, 'form');
  test.skip(process.env.E2E_FULL_STACK !== '1', 'needs E2E_FULL_STACK=1');
  test.describe.configure({ mode: 'serial', timeout: 150_000 });

  let rt: Runtime;
  let db: Pool;
  let server: ChildProcess;
  let beside: Server;
  let build: LanguageBuild;
  let log = '';
  let files = '';
  /** What the WHMCS was asked. */
  const billing: string[] = [];
  const departments: Record<string, string> = {};
  // (No `advanced_forms`: the ticket's form needs none.)
  const entitlements = {
    chat: true, chat_widget: true, visitor_tracking: true, widget_appearance: true, widget_prechat_form: true, widget_business_hours: true, widget_quick_topics: true, widget_home_cards: true,
    widget_attachments: true, visitor_flows: true, widget_visitor_languages: true, content_translation: true, widget_tickets: true,
  };
  const [plan, ws, branch, support] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];

  const q = async <T = Row>(sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows as T[];
  const count = async (sql: string, params: unknown[] = []) => Number((await q(`SELECT count(*)::int AS n FROM ${sql}`, params))[0].n);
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
  const settings = (patch: Row, at = ws) => call('PATCH', `/api/widget-settings/${at}`, patch);
  /** What the team does with a conversation in its Inbox. */
  const reply = (conversation: string, body: string) => call('POST', '/api/conversations/send-message', { workspace_id: ws, conversation_id: conversation, body, client_message_id: randomUUID() });
  const becomes = (conversation: string, status: string) => call('PATCH', `/api/conversations/${conversation}`, { workspace_id: ws, status });
  const OPEN = { enabled: false };
  const CLOSED = { enabled: true, timezone: 'UTC', weekly: { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] } };

  /** The tickets of a workspace, oldest first, each with its conversation and how many messages of the visitor's are in it. */
  const tickets = (at = ws) => q<Ticket>(
    `SELECT t.id, t.reference, t.subject, t.source, t.conversation_id, t.follow_up_of, t.department_id, c.status, c.tags, c.contact_id,
            (SELECT count(*) FROM public.conversation_messages m WHERE m.conversation_id = c.id AND m.sender_type = 'contact')::int AS said
       FROM public.visitor_tickets t JOIN public.conversations c ON c.id = t.conversation_id AND c.workspace_id = t.workspace_id
      WHERE t.workspace_id = $1 ORDER BY t.created_at`, [at]);
  const written = async (at = ws) => ({ tickets: (await tickets(at)).length, conversations: await count('public.conversations WHERE workspace_id = $1', [at]) });
  const plus = (was: { tickets: number; conversations: number }, more: number, chats = more) => ({ tickets: was.tickets + more, conversations: was.conversations + chats });
  const bodies = async (conversation: string) => (await q('SELECT body FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = $2 ORDER BY created_at, id', [conversation, 'contact'])).map((r) => r.body);

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    rt = JSON.parse(readFileSync(path.join(ROOT, 'e2e/harness/.runtime.json'), 'utf8')) as Runtime;
    build = buildWidgets(side.build);
    beside = createServer((req, res) => {
      const manifest = req.url === '/widget/widget-manifest.json';
      if (!manifest) billing.push(`${req.method} ${req.url}`);
      res.writeHead(manifest ? 200 : 503, { 'content-type': 'application/json' }).end(manifest ? readFileSync(path.join(build.dist, 'widget/widget-manifest.json')) : '{}');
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
    await q(`INSERT INTO public.billing_plans (id, name, slug, entitlements, limits) VALUES ($1, 'Tickets', $2, $3, '{"storage_mb": 100}')`, [plan, SLUG, entitlements]);
    // The shop, another customer of the platform's, and the platform's own support.
    for (const [id, name, slug] of [[ws, 'Shop', SLUG], [branch, 'Branch', `${SLUG}-branch`], [support, 'Support', `${SLUG}-support`]]) {
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, $2, $3, $4)`, [id, name, slug, owner]);
      await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [id, owner]);
      await q('INSERT INTO public.widget_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
      await q(
        `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status) VALUES ($1, $2, 'active')
         ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [id, plan]);
    }
    await q(`INSERT INTO public.platform_support_settings (id, enabled, workspace_id) VALUES (true, true, $1) ON CONFLICT (id) DO UPDATE SET enabled = true, workspace_id = EXCLUDED.workspace_id`, [support]);
    for (const key of ['sales', 'tech'] as const) departments[key] = String((await q('INSERT INTO public.workspace_departments (workspace_id, name) VALUES ($1, $2) RETURNING id', [ws, text[key]]))[0].id);
    // The shop has a WHMCS, connected and allowed to open tickets of its own.
    const [{ id: installation }] = await q(`INSERT INTO public.workspace_plugin_installations (workspace_id, plugin_id, status) VALUES ($1, 'whmcs', 'installed') RETURNING id`, [ws]);
    const { encryptPluginSecret } = await import('../server/lib/pluginCrypto');
    const kept = { installation_id: installation, secret_key: 'commerce_installation_secret', ...encryptPluginSecret('s'.repeat(48), MASTER) } as Row;
    await q(`INSERT INTO public.plugin_secrets (${Object.keys(kept).join(', ')}) VALUES (${Object.keys(kept).map((_, n) => `$${n + 1}`).join(', ')})`, Object.values(kept));
    await q(`INSERT INTO public.commerce_connections (workspace_id, installation_id, provider_type, store_id, approved_origin, health, permissions) VALUES ($1, $2, 'whmcs', $3, $4, 'connected', '{"tickets": true}')`,
      [ws, installation, `${WHMCS}/whmcs`, WHMCS]);
    // Visitors' files, in a folder of this run.
    files = mkdtempSync(path.join(tmpdir(), 'tickets-e2e-files-'));
    await q(`INSERT INTO public.app_runtime_config (key, value) VALUES ('default_storage_provider', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [{ provider_name: 'local', config: { local_path: files, public_url: 'https://files.widget.test' } }]);
    await q(`NOTIFY pgrst, 'reload schema'`);

    const hosts = pathToFileURL(path.join(ROOT, 'e2e/harness/storeHost.mjs')).href;
    server = spawn(path.join(ROOT, 'node_modules/.bin/tsx'), [path.join(ROOT, 'server/index.ts')], {
      cwd: ROOT,
      env: {
        ...process.env, PORT: String(PORT), SUPABASE_URL: `http://127.0.0.1:${rt.ports.gateway}`, SUPABASE_ANON_KEY: rt.anonKey,
        SUPABASE_SERVICE_ROLE_KEY: rt.serviceRoleKey, CORS_ORIGINS: `http://localhost:${rt.ports.proxy}`, SELF_HOST_BILLING_MODE: '', NODE_ENV: 'development',
        WIDGET_MANIFEST_URL: `http://127.0.0.1:${SIDE_PORT}/widget/widget-manifest.json`, PLUGIN_SECRETS_MASTER_KEY: MASTER,
        E2E_STORE_ORIGIN: WHMCS, E2E_STORE_AT: `http://127.0.0.1:${SIDE_PORT}`, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${hosts}`.trim(),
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
    for (const at of [ws, branch]) {
      await settings({ enabled: true, brand_name: 'Shop', attachments_enabled: true, chat_enabled: true, ticket_mode: 'both', ticket_form: { fields: { name: 'hidden' } } }, at);
      await call('PUT', `/api/widget-settings/${at}/prechat`, { prechat_timing: 'never', ask_name: false, ask_email: false, ask_phone: false, require_name: false, require_email: false, require_phone: false });
    }
    for (const id of Object.values(departments)) await call('PUT', `/api/workspace-departments/${ws}/${id}/members`, { user_ids: [owner] });
  });

  test.afterAll(async () => {
    if (server && server.exitCode === null) {
      server.kill('SIGTERM');
      await once(server, 'exit');
    }
    beside?.close();
    build?.cleanup();
    if (files) rmSync(files, { recursive: true, force: true });
    if (!db) return;
    for (const sql of [
      `UPDATE public.platform_support_settings SET enabled = false, workspace_id = NULL`,
      `DELETE FROM public.app_runtime_config WHERE key = 'default_storage_provider'`,
      'DROP FUNCTION IF EXISTS public.check_module_access(uuid, text), public.check_workspace_entitlement(uuid, text), public.workspace_owner_phone_verified(uuid)',
      `UPDATE public.widget_edition_settings SET visitor_languages = '{}', chat_templates = '{}'`,
      `UPDATE public.platform_settings SET region_mode = 'multi', active_locales = '{en}'`,
    ]) await q(sql).catch(() => undefined);
    await q('DELETE FROM public.workspaces WHERE id = ANY($1)', [[ws, branch, support]]).catch(() => undefined);
    await q('DELETE FROM public.billing_plans WHERE id = $1', [plan]).catch(() => undefined);
    await db.end();
  });

  /** One page of a visitor's: the widget in it, with what a ticket shows. */
  function widgetOf(page: Page) {
    const w = page.locator('gs-widget');
    const at = (name: string) => w.locator(`[data-ticket-screen="${name}"]`);
    const field = (id: string) => w.locator(`[data-gs-form="ticket"] [id$="-${id}"]`);
    const input = w.locator('[data-msg-input]');
    const open = async () => {
      await w.locator('.launcher:not(.pending)').press('Enter');
      await w.locator('.panel.visible').waitFor();
      await w.locator('.home-root:not(.wy-skeleton), [data-msg-input], [data-fb="message"], [data-ticket-screen]').first().waitFor();
      // (The panel places the focus itself, a moment after it opened.)
      await page.waitForTimeout(400);
    };
    return {
      page, w, at, field, input, open,
      does: (what: string) => w.locator(`[data-ticket-do="${what}"]`),
      row: (conversation: string) => w.locator(`[data-ticket-row="${conversation}"]`),
      /** The button to them on home, at the composer and under the leave-a-message form. */
      way: (...places: string[]) => w.locator(places.map((p) => `[data-gs-ticket="${p}"] [data-ticket-way]`).join(', ')),
      bar: at('bar'),
      /** What stands in the way of the whole ticket, above its button (what a field needs is said at the field). */
      problem: at('form').locator('.gk-bad[role="alert"]'),
      state: at('bar').locator('[data-ticket-state]'),
      reference: async (screen: string) => String(await at(screen).locator('[data-ticket-ref]').first().textContent()),
      back: () => w.locator('[data-view-back]:visible').first().click(),
      said: (words: string) => w.locator('.messages .msg-row', { hasText: words }),
      /** How much of the thread is out of sight below what is shown of it. */
      below: () => w.evaluate((host) => {
        let box = host.shadowRoot!.querySelector<HTMLElement>('.messages')!;
        while (!/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!;
        return Math.round(box.scrollHeight - box.scrollTop - box.clientHeight);
      }),
      chat: () => page.evaluate(() => (window as unknown as { __gs_runtime: { _instance: { setTab(t: string): void } } }).__gs_runtime._instance.setTab('chat')),
      /** A new chat: it asks for a team first, as every chat of a workspace that has several. */
      async talks() {
        await this.chat();
        await w.getByRole('button', { name: text.sales, exact: true }).click();
      },
      async fill(given: Written) {
        if (given.subject !== undefined) await field('subject').fill(given.subject);
        if (given.department) await field('department').selectOption(given.department);
        if (given.description !== undefined) await field('description').fill(given.description);
        if (given.email) await field('contactemail').fill(given.email);
        if (!given.file) return;
        await w.locator('[data-gs-form="ticket"] input[type="file"]').setInputFiles({ name: 'crack.png', mimeType: 'image/png', buffer: PNG });
        await expect(w.locator('[data-gs-form="ticket"] .gf-fs')).toContainText(form.fileAttached, { timeout: 15_000 });
      },
      /** From home to the form. */
      async starts() {
        await open();
        await w.locator('[data-gs-ticket="home"] [data-ticket-way]').click();
        await expect(at('form')).toBeVisible();
      },
    };
  }

  /** A visitor's browser on the site, and everything it asked for and printed. `/branch` is the other customer's page. */
  async function visitor(browser: Browser, o: { width?: number; locale?: string } = {}) {
    const context: BrowserContext = await browser.newContext({ viewport: { width: o.width ?? 390, height: 780 }, locale: o.locale ?? side.locale });
    const errors: string[] = [];
    const printed: string[] = [];
    const asked: Asked[] = [];
    /** Answers a request itself, once it says so. */
    const cut: Array<(r: Route, request: Asked) => Promise<boolean>> = [];
    /** Headers taken off, or changed, on the way to the server. */
    const over: { headers: (request: Asked) => Record<string, string | undefined> } = { headers: () => ({}) };
    context.on('page', (page) => {
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => printed.push(m.text()));
    });
    const urls = resolveWidgetUrls({ widget_loader_base_url: FILES, widget_asset_base_url: FILES, widget_public_base_url: FILES, widget_api_base_url: API });
    const snippet = (at: string) => buildWidgetEmbedSnippet(urls, { variant: 'window', workspaceId: at });
    const forward = (r: Route, request: Asked) => {
      const url = new URL(request.url);
      const headers = Object.fromEntries(Object.entries({ ...r.request().headers(), 'x-forwarded-for': EDGE, ...over.headers(request) }).filter(([, v]) => v !== undefined)) as Record<string, string>;
      // (A page that left meanwhile takes its request along.)
      return r.fetch({ url: `http://127.0.0.1:${PORT}${url.pathname}${url.search}`, headers }).catch(() => null);
    };
    await context.route('**/*', async (r: Route) => {
      const url = new URL(r.request().url());
      if (url.origin === API || url.origin === FILES) {
        const sent = r.request().postData() || '';
        let body: Row = {};
        try { body = JSON.parse(sent || '{}') as Row; } catch { /* a file */ }
        const request = { method: r.request().method(), url: url.href, path: url.pathname, body, sent };
        asked.push(request);
        for (const one of cut) if (await one(r, request)) return undefined;
        if (url.origin === API) {
          const answer = await forward(r, request);
          return (answer ? r.fulfill({ response: answer }) : r.abort()).catch(() => undefined);
        }
        const file = path.join(build.dist, url.pathname);
        if (!existsSync(file)) return r.fulfill({ status: 404, body: '' });
        return r.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: readFileSync(file) });
      }
      if (url.origin !== SITE) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html lang="${side.main}" dir="${side.main === 'fa' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Site</title><link rel="icon" href="data:,">${snippet(url.pathname === '/branch' ? branch : ws)}</head><body><h1>Shop</h1></body></html>` });
    });
    const page = await context.newPage();
    const first = widgetOf(page);
    const load = async (at = '/', where = page) => {
      await where.goto(`${SITE}${at}`);
      await where.locator('gs-widget .launcher:not(.pending)').waitFor();
    };
    return {
      ...first, context, errors, printed, asked, cut, over, load, forward,
      /** Another tab of the same browser. */
      async tab(at = '/two') {
        const second = await context.newPage();
        await load(at, second);
        return widgetOf(second);
      },
      /** What was asked for tickets: their module, its forms, their routes. */
      ticketed: () => asked.filter((r) => /runtime-(ticket|form)\b|\/widget\/tickets/.test(r.path)).map((r) => r.path),
      posts: () => asked.filter((r) => r.path === '/api/widget/tickets' && r.method === 'POST').map((r) => r.body),
      /** As the page itself asks, with this visitor's credentials. */
      asks: (method: 'GET' | 'POST', url: string, body?: Row): Promise<{ status: number; body: Row }> => page.evaluate(async ({ method, url, body, api }) => {
        const t = (window as unknown as { __gs_token: { get?: () => string; token?: string; vc?: string } }).__gs_token;
        const res = await fetch(`${api}/api/widget/${url}`, {
          method, credentials: 'include', headers: { 'content-type': 'application/json', 'x-widget-token': t.get ? t.get() : String(t.token), ...(t.vc ? { 'x-widget-visitor': t.vc } : {}) },
          body: body && JSON.stringify(body),
        });
        return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, unknown> };
      }, { method, url, body, api: API }),
    };
  }
  type Visitor = Awaited<ReturnType<typeof visitor>>;
  type Widget = ReturnType<typeof widgetOf>;

  /** The page once the server says of the widget what `ready` wants: loaded one time. */
  async function loads(who: Visitor, ready: (config: Row) => boolean, at = '/') {
    await expect(async () => {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/widget/bootstrap`, {
        method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'x-forwarded-for': EDGE }, body: JSON.stringify({ workspace_id: at === '/branch' ? branch : ws, include_config: true }),
      });
      const { config = {} } = (await res.json()) as { config?: Row };
      expect(ready(config), JSON.stringify({ status: res.status, templateId: config.templateId, mode: (config.tickets as Row | undefined)?.mode, availability: config.availability }).slice(0, 400)).toBe(true);
    }).toPass({ timeout: 30_000, intervals: [500, 1_000] });
    await who.load(at);
  }
  /** Tickets as `mode`, in `template`, with the team there or not. */
  const live = (mode: string | undefined, template?: string, there = true) => (c: Row) =>
    (!template || c.templateId === template) && (c.tickets as Row | undefined)?.mode === mode && ((c.availability as Row).state === 'online') === there;

  /** Nothing broke, and nothing of a ticket went anywhere but into it: no address of a page, no console, no storage, no other request. */
  async function done(who: Visitor, ...secret: string[]) {
    expect(who.errors).toEqual([]);
    const kept = JSON.stringify(await who.page.evaluate(() => ({ ...localStorage })));
    const elsewhere = who.asked.filter((r) => !/\/widget\/(tickets|message|offline-messages)$/.test(r.path)).map((r) => r.sent).join('\n');
    const urls = who.asked.map((r) => decodeURIComponent(r.url)).join('\n');
    for (const word of [text.subject, ...secret]) for (const place of [urls, who.printed.join('\n'), kept, elsewhere]) expect(place).not.toContain(word);
    await who.context.close();
  }

  /** The owner's panel, answered by this file's own server. */
  async function panel(browser: Browser) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: side.locale });
    const token = rt.workspaceAdmin.token;
    await context.addCookies([{ name: 'gs_session', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    await context.route(`http://localhost:${rt.ports.proxy}/api/**`, async (r) => {
      const to = new URL(r.request().url());
      await r.fulfill({ response: await r.fetch({ url: `http://127.0.0.1:${PORT}${to.pathname}${to.search}`, headers: { ...r.request().headers(), cookie: `gs_session=${token}` } }) }).catch(() => undefined);
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    return { page, context, errors, open: (at: string) => page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/${at}`, { waitUntil: 'domcontentloaded' }) };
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

  /** Nothing of a ticket runs out of its phone, at 390 and 320 px, and every button of it can be hit. */
  async function fits(who: Widget) {
    const before = who.page.viewportSize()!;
    for (const width of [390, 320]) {
      await who.page.setViewportSize({ width, height: 780 });
      await expect.poll(() => who.w.evaluate((host) => {
        const out: string[] = [];
        host.shadowRoot!.querySelectorAll('[data-gs-ticket], [data-gs-ticket] *').forEach((el) => {
          const r = el.getBoundingClientRect();
          if (!r.width || el.closest('.gf-x')) return;
          if (r.left < -1 || r.right > innerWidth + 1) out.push(`${el.className} ${r.left}-${r.right}`);
          if (el.matches('[data-ticket-do]') && r.height < 44) out.push(`${el.textContent} is ${r.height} high`);
        });
        return out;
      }), `${width}px`).toEqual([]);
    }
    await who.page.setViewportSize(before);
  }

  const focusIs = (who: Widget, selector: string) => who.w.evaluate((host, css) => !!host.shadowRoot!.activeElement?.matches(css), selector);
  /** Tab until it has the focus: never the mouse. */
  async function tabTo(who: Widget, selector: string) {
    for (let i = 0; i < 60 && !(await focusIs(who, selector)); i += 1) await who.page.keyboard.press('Tab');
    expect(await focusIs(who, selector), `${selector} is reached with Tab`).toBe(true);
  }
  const SOON = { timeout: 20_000 }; // (a poll of the open panel, and what it asks for then)

  test('opened from home, answered, resolved, opened again, closed and followed up, in every template', async ({ browser }) => {
    test.setTimeout(360_000);
    for (const [i, template] of side.templates.entries()) {
      await settings({ widget_template_id: template, business_hours: OPEN });
      const who = await visitor(browser);
      await loads(who, live('both', template));
      await who.open();
      // Nothing of it is loaded or asked before it is wanted.
      await expect(who.way('home')).toHaveText(words.create);
      expect(who.ticketed(), template).toEqual([]);
      await shot(`${template}-home`, who.page);
      await fits(who);
      const before = await written();
      await who.way('home').click();
      await expect(who.at('form')).toBeVisible();
      // What is missing is said at its field, and nothing is sent.
      await who.does('send').click();
      await expect(who.field('subject')).toBeFocused();
      expect(who.posts(), template).toEqual([]);
      expect(await written(), `${template}: looking writes nothing`).toEqual(before);
      const [subject, email] = [`${text.subject} ${i}`, `v${i}@mail.example`];
      await who.fill({ subject, description: text.what, email, department: departments.tech, file: true });
      await shot(`${template}-form`, who.page);
      await fits(who);
      await who.does('send').dblclick();
      await expect(who.at('done')).toBeFocused();
      await expect(who.at('done')).toContainText(words.done);
      await shot(`${template}-done`, who.page);
      await fits(who);
      const reference = await who.reference('done');
      expect(reference).toMatch(TICKET_REFERENCE);
      // One ticket, one conversation of this workspace's Inbox, one message that every client can read.
      expect(await written(), template).toEqual(plus(before, 1));
      const ticket = (await tickets()).at(-1)!;
      expect(ticket).toMatchObject({ reference, subject, source: 'home', department_id: departments.tech, follow_up_of: null, status: 'open', said: 1 });
      expect(await bodies(ticket.conversation_id)).toEqual([`${subject}\n\n${text.what}`]);
      expect(await count(`public.conversation_attachments WHERE conversation_id = $1 AND status = 'attached'`, [ticket.conversation_id])).toBe(1);
      expect(JSON.stringify(await call('GET', `/api/conversations?workspace_id=${ws}&scope=all`))).toContain(reference);

      await who.does('open').click();
      await expect(who.bar).toContainText(subject);
      // The button that had the focus is gone with its page: the line above the thread has it, and says it all.
      await expect(who.bar, `${template}: from the confirmation`).toBeFocused();
      await expect(who.bar).toHaveAttribute('aria-label', `${subject}. ${words.stateTeam}`);
      await expect(who.state).toHaveText(words.stateTeam);
      // A short subject keeps its state beside it.
      const [named, stands] = [(await who.bar.locator('.gk-name').boundingBox())!, (await who.state.boundingBox())!];
      expect(stands.y, `${template}: on one line`).toBeLessThan(named.y + named.height);
      await expect(who.said(text.what.split('\n')[1])).toHaveCount(1);
      await shot(`${template}-thread`, who.page);
      await fits(who);
      await reply(ticket.conversation_id, text.reply);
      await expect(who.said(text.reply)).toHaveCount(1, SOON);
      await expect(who.state).toHaveText(words.stateYou);
      // From their list: a reply they have not seen, and none once they have.
      await who.back();
      await expect(who.at('list')).toBeVisible();
      await reply(ticket.conversation_id, text.sorry);
      await expect(who.row(ticket.conversation_id).locator('.gk-new')).toHaveText(words.unread.replace('{n}', side.main === 'fa' ? '۱' : '1'), SOON);
      await shot(`${template}-list`, who.page);
      await fits(who);
      await who.row(ticket.conversation_id).click();
      await expect(who.said(text.sorry)).toHaveCount(1);
      await expect(who.bar, `${template}: from the list`).toBeFocused();

      await becomes(ticket.conversation_id, 'resolved');
      await expect(who.state, template).toHaveText(words.stateResolved, SOON);
      await expect(who.bar).toContainText(words.resolvedHint);
      // Its line is taller now, and covers nothing of what was said last.
      await expect.poll(who.below, `${template}: resolved`).toBeLessThan(2);
      await shot(`${template}-resolved`, who.page);
      await fits(who);
      await who.input.fill(text.again);
      await who.input.press('Enter');
      await expect(who.state, template).toHaveText(words.stateTeam);
      await expect.poll(async () => (await tickets()).at(-1)!.status, template).toBe('open');

      await becomes(ticket.conversation_id, 'closed');
      await expect(who.state, template).toHaveText(words.stateClosed, SOON);
      await expect(who.input).toBeHidden();
      await expect.poll(who.below, `${template}: closed`).toBeLessThan(2);
      await shot(`${template}-closed`, who.page);
      await fits(who);
      await who.does('follow').click();
      await expect(who.at('form')).toContainText(reference);
      // Who they are is known by now.
      await expect(who.field('contactemail')).toHaveCount(0);
      await who.fill({ subject: text.second, description: text.still });
      await shot(`${template}-follow`, who.page);
      await fits(who);
      await who.does('send').click();
      await expect(who.at('done')).toBeFocused();
      const next = (await tickets()).at(-1)!;
      expect(next).toMatchObject({ subject: text.second, source: 'chat', follow_up_of: ticket.id, status: 'open', said: 1 });
      expect(next.conversation_id).not.toBe(ticket.conversation_id);
      expect(await written(), template).toEqual(plus(before, 2));
      // The closed one is as it was: nothing landed in it.
      expect(await bodies(ticket.conversation_id)).toEqual([`${subject}\n\n${text.what}`, text.again]);
      await who.does('open').click();
      await expect(who.bar).toContainText(text.second);
      await who.back();
      await expect(who.row(next.conversation_id).locator('[data-ticket-state]')).toHaveText(words.stateTeam);
      await expect(who.row(ticket.conversation_id).locator('[data-ticket-state]')).toHaveText(words.stateClosed);
      await expect(who.at('list')).toContainText(words.busy);
      await done(who, reference, next.reference, email);
    }
    await settings({ widget_template_id: side.templates[1] });
  });

  test('while nobody is there: beside the message form or in its place, with what was typed, in every template', async ({ browser }) => {
    test.setTimeout(300_000);
    const typed = (who: Widget): Locator => who.w.locator('[data-fb="message"], [data-msg-input]').filter({ visible: true }).first();
    for (const [i, template] of side.templates.entries()) {
      await settings({ widget_template_id: template, business_hours: CLOSED, offline_mode: 'capture_message', ticket_mode: 'both' });
      const who = await visitor(browser);
      await loads(who, live('both', template, false));
      await who.open();
      await who.talks();
      await typed(who).fill(text.typed);
      await shot(`${template}-away-both`, who.page);
      await fits(who);
      const before = await written();
      // Under the message form, or above the composer where a template takes the message in its thread.
      const beside = await who.way('offline').count() > 0;
      await who.way('offline', 'chat').click();
      await expect(who.at('form')).toBeVisible();
      await expect(who.field('description')).toHaveValue(text.typed);
      await who.fill({ subject: text.other, description: text.what, email: `away${i}@mail.example` });
      await who.does('send').click();
      await expect(who.at('done')).toBeFocused();
      expect(await written(), template).toEqual(plus(before, 1));
      const ticket = (await tickets()).at(-1)!;
      expect(ticket).toMatchObject({ subject: text.other, source: beside ? 'offline' : 'chat', said: 1 });
      expect(ticket.tags).toContain('offline');
      await done(who, ticket.reference, text.other, `away${i}@mail.example`);

      await settings({ ticket_mode: 'prefer' });
      const other = await visitor(browser);
      await loads(other, live('prefer', template, false));
      await other.open();
      await other.talks();
      await expect(other.at('form'), template).toBeVisible();
      // (The team they chose is chosen in it.)
      await expect(other.field('department')).toHaveValue(departments.sales);
      await other.fill({ subject: text.other, description: text.what });
      await shot(`${template}-away-prefer`, other.page);
      await fits(other);
      // The leave-a-message form is one press away, with what was written; it makes no ticket.
      await other.does('message').click();
      await expect(typed(other)).toHaveValue(`${text.other}\n\n${text.what}`);
      const quiet = await written();
      const send = other.w.locator('[data-fb-submit]');
      if (await send.isVisible()) {
        await other.w.locator('[data-fb="email"]').fill(`note${i}@mail.example`);
        await send.click();
      } else await typed(other).press('Enter');
      await expect.poll(() => written(), template).toEqual(plus(quiet, 0, 1));
      await done(other);
    }
    await settings({ business_hours: OPEN, ticket_mode: 'both', widget_template_id: side.templates[1] });
  });

  test('an answer that never came, a page loaded in the middle and two tabs: one ticket', async ({ browser }) => {
    const who = await visitor(browser);
    await loads(who, live('both'));
    await who.starts();
    const before = await written();
    await who.fill({ subject: text.subject, description: text.what, email: 'lost@mail.example' });
    // It arrived, the answer did not.
    let lost = 1;
    who.cut.push(async (r, request) => {
      if (request.path !== '/api/widget/tickets' || request.method !== 'POST' || !lost) return false;
      lost -= 1;
      await who.forward(r, request);
      await r.abort('connectionreset');
      return true;
    });
    await who.does('send').click();
    await expect(who.problem).toHaveText(words.failed);
    await expect(who.field('description')).toHaveValue(text.what);
    expect(await written()).toEqual(plus(before, 1));
    await who.does('send').click();
    await expect(who.at('done')).toBeFocused();
    expect(new Set(who.posts().map((b) => b.client_ticket_id)).size).toBe(1);
    expect(who.posts()).toHaveLength(2);
    expect(await written()).toEqual(plus(before, 1));
    const [ticket] = (await tickets()).slice(-1);
    expect(ticket.said).toBe(1);
    await done(who, ticket.reference, 'lost@mail.example');

    // The page is loaded again before the answer: the ticket is there, and no second one can be sent.
    const left = await visitor(browser);
    await left.load();
    await left.starts();
    await left.fill({ subject: text.subject, description: text.what, email: 'left@mail.example' });
    left.cut.push(async (r, request) => {
      if (request.path !== '/api/widget/tickets' || request.method !== 'POST') return false;
      await left.forward(r, request);
      return true; // (nothing comes back)
    });
    await left.does('send').click();
    await expect.poll(() => written()).toEqual(plus(before, 2));
    left.cut.length = 0;
    await left.load();
    await left.open();
    await left.way('home').click();
    await expect(left.at('list')).toContainText(words.busy);
    await expect(left.at('list').locator('[data-ticket-row]')).toHaveCount(1);
    await expect(left.does('create')).toHaveCount(0);
    expect(await written()).toEqual(plus(before, 2));

    // Two tabs with a form each, sent at the same moment.
    const one = await visitor(browser);
    await one.load();
    await one.starts();
    const two = await one.tab();
    await two.starts();
    await one.fill({ subject: text.subject, description: text.what, email: 'tabs@mail.example' });
    await two.fill({ subject: text.other, description: text.still, email: 'tabs@mail.example' });
    await Promise.all([one.does('send').click(), two.does('send').click()]);
    await expect.poll(async () => (await one.at('done').count()) + (await two.at('done').count())).toBe(1);
    const second = await one.at('done').count() ? two : one;
    // The other one is shown the ticket there is, and what was written in it waits in its thread.
    await expect(second.at('list')).toContainText(words.busy);
    expect(await written()).toEqual(plus(before, 3));
    const own = (await tickets()).at(-1)!;
    await second.row(own.conversation_id).click();
    await expect(second.input).toHaveValue(second === two ? `${text.other}\n\n${text.still}` : `${text.subject}\n\n${text.what}`);
    expect(own.said).toBe(1);

    // The same request twice at once, then the same id with other words.
    const same = await visitor(browser);
    await same.load();
    await same.starts();
    const { form: asked } = (await same.asks('GET', `tickets?workspace_id=${ws}&locale=${side.main}`)).body as { form: { revision: number } };
    const request = { workspace_id: ws, client_ticket_id: randomUUID(), revision: asked.revision, source: 'home', locale: side.main, answers: { subject: text.subject, description: text.what, contactemail: 'same@mail.example' } };
    const answers = await Promise.all([same.asks('POST', 'tickets', request), same.asks('POST', 'tickets', request)]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(new Set(answers.map((a) => (a.body.ticket as Row).reference)).size).toBe(1);
    expect(await same.asks('POST', 'tickets', { ...request, answers: { ...request.answers, subject: text.other } })).toEqual({ status: 409, body: { error: 'ticket_key_reused' } });
    expect(await written()).toEqual(plus(before, 4));
    for (const v of [left, one, same]) await done(v);
  });

  test('an answer that never came, then the leave-a-message form: that ticket, not a second conversation', async ({ browser }) => {
    test.setTimeout(240_000);
    for (const [i, template] of side.templates.entries()) {
      await settings({ widget_template_id: template, business_hours: CLOSED, offline_mode: 'capture_message', ticket_mode: 'prefer' });
      const who = await visitor(browser);
      await loads(who, live('prefer', template, false));
      await who.open();
      await who.talks();
      await expect(who.at('form')).toBeVisible();
      const email = `instead${i}@mail.example`;
      await who.fill({ subject: text.subject, description: text.what, email });
      const before = await written();
      let lost = 1;
      who.cut.push(async (r, request) => {
        if (request.path !== '/api/widget/tickets' || request.method !== 'POST' || !lost) return false;
        lost -= 1;
        await who.forward(r, request);
        await r.abort('connectionreset');
        return true;
      });
      await who.does('send').click();
      await expect(who.problem).toHaveText(words.failed);
      await who.does('message').click();
      const submit = who.w.locator('[data-fb-submit]');
      const form = await submit.isVisible();
      if (form) await submit.click(); else await who.input.press('Enter');
      await expect(who.bar, template).toContainText(text.subject, SOON);
      expect(await written(), template).toEqual(plus(before, 1));
      const ticket = (await tickets()).at(-1)!;
      if (form) await expect(who.said(text.what.split('\n')[1])).toHaveCount(1);
      await done(who, ticket.reference, email);
    }
    await settings({ business_hours: OPEN, ticket_mode: 'both', widget_template_id: side.templates[1] });
  });

  test('a reply on its way when the team closes the ticket: in the follow-up, never in another chat', async ({ browser }) => {
    const who = await visitor(browser);
    await loads(who, live('both', side.templates[1]));
    await who.starts();
    await who.fill({ subject: text.subject, description: text.what, email: 'closing@mail.example' });
    await who.does('send').click();
    await expect(who.at('done')).toBeFocused();
    const ticket = (await tickets()).at(-1)!;
    await who.does('open').click();
    await expect(who.input).toBeVisible();
    const before = await written();
    const said = await bodies(ticket.conversation_id);
    who.cut.push(async (_r, request) => {
      if (request.path === '/api/widget/message') await becomes(ticket.conversation_id, 'closed');
      return false;
    });
    await who.input.fill(text.still);
    await who.input.press('Enter');
    await expect(who.at('form')).toContainText(words.closedHint, SOON);
    await expect(who.at('form')).toBeFocused();
    await expect(who.at('form')).toContainText(ticket.reference);
    await expect(who.field('description')).toHaveValue(text.still);
    expect(who.asked.filter((r) => r.path === '/api/widget/message')).toHaveLength(1);
    expect(await written()).toEqual(before);
    expect(await bodies(ticket.conversation_id)).toEqual(said);
    await who.fill({ subject: text.second });
    await who.does('send').click();
    await expect(who.at('done')).toBeFocused();
    const next = (await tickets()).at(-1)!;
    expect(next).toMatchObject({ follow_up_of: ticket.id, said: 1 });
    expect(await bodies(next.conversation_id)).toEqual([`${text.second}\n\n${text.still}`]);
    expect(await written()).toEqual(plus(before, 1));
    await done(who, ticket.reference, 'closing@mail.example');
  });

  test('a chat becomes the ticket where it stands, and the team sees it in its Inbox', async ({ browser }) => {
    const who = await visitor(browser);
    await loads(who, live('both'));
    await who.open();
    await who.talks();
    await who.input.fill(text.hello);
    await who.input.press('Enter');
    await expect(who.said(text.hello)).toHaveCount(1);
    await expect.poll(async () => count('public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE c.workspace_id = $1 AND m.body = $2', [ws, text.hello])).toBe(1);
    const before = await written();
    await who.way('chat').click();
    await expect(who.at('form')).toBeVisible();
    await who.fill({ subject: text.subject, description: text.what, email: 'chat@mail.example' });
    await who.does('send').click();
    await expect(who.at('done')).toBeFocused();
    // No second conversation: theirs goes on, with the ticket's message after what was said in it.
    expect(await written()).toEqual(plus(before, 1, 0));
    const ticket = (await tickets()).at(-1)!;
    expect(ticket.source).toBe('chat');
    expect(await bodies(ticket.conversation_id)).toEqual([text.hello, `${text.subject}\n\n${text.what}`]);
    await who.does('open').click();
    await expect(who.said(text.hello)).toHaveCount(1);
    await expect(who.bar).toContainText(text.subject);

    const team = await panel(browser);
    await team.open(`inbox?c=${ticket.conversation_id}`);
    const row = team.page.locator(`[data-conv-id="${ticket.conversation_id}"][data-state="selected"]`);
    await row.waitFor({ timeout: 45_000 });
    await expect(row.locator('[data-inbox="row-ticket"]')).toContainText(ticket.reference);
    await expect(row.locator('[data-inbox="row-ticket"]')).toContainText(text.subject);
    await expect(team.page.locator('[data-ticket-card]').first()).toContainText(ticket.reference);
    await expect(team.page.locator('[data-ticket-card]').first()).toContainText(text.subject);
    await shot('inbox', team.page, [1440, 390]);
    // Answered there, it is the visitor's turn here.
    await reply(ticket.conversation_id, text.reply);
    await expect(who.said(text.reply)).toHaveCount(1, SOON);
    await expect(who.state).toHaveText(words.stateYou);
    expect(team.errors).toEqual([]);
    await team.context.unrouteAll({ behavior: 'ignoreErrors' });
    await team.context.close();
    await done(who, ticket.reference, 'chat@mail.example');
  });

  test('a session that ended: renewed by itself, or said, and never a second ticket or a lost word', async ({ browser }) => {
    const who = await visitor(browser);
    await loads(who, live('both'));
    await who.starts();
    const before = await written();
    await who.fill({ subject: text.subject, description: text.what, email: 'ended@mail.example' });
    // The page's token is of no use any more: it gets another one and sends the same again.
    let stale = 1;
    who.over.headers = (request) => (request.path === '/api/widget/tickets' && request.method === 'POST' && stale-- > 0 ? { 'x-widget-token': 'gone' } : {});
    await who.does('send').click();
    await expect(who.at('done')).toBeFocused(SOON);
    expect(who.posts()).toHaveLength(2);
    expect(await written()).toEqual(plus(before, 1));
    await done(who, 'ended@mail.example');

    // The browser gives up who they are: nothing is sent as somebody else, and what was written stays.
    const lost = await visitor(browser);
    await lost.load();
    await lost.starts();
    await lost.fill({ subject: text.other, description: text.what, email: 'nobody@mail.example' });
    lost.over.headers = (request) => (request.path === '/api/widget/tickets' ? { cookie: undefined, 'x-widget-visitor': undefined } : {});
    await lost.does('send').click();
    await expect(lost.problem).toHaveText(words.session, SOON);
    await expect(lost.field('subject')).toHaveValue(text.other);
    expect(await written()).toEqual(plus(before, 1));
    await shot('session', lost.page);
    lost.over.headers = () => ({});
    await lost.does('send').click();
    await expect(lost.at('done')).toBeFocused();
    expect(await written()).toEqual(plus(before, 2));
    await done(lost, text.other, 'nobody@mail.example');
  });

  test('nobody else’s: not by its reference, its conversation or the same address, here or at another customer of the platform', async ({ browser }) => {
    const address = 'sara@mail.example';
    const sara = await visitor(browser);
    await loads(sara, live('both'));
    await sara.starts();
    await sara.fill({ subject: text.subject, description: text.what, email: address });
    await sara.does('send').click();
    await expect(sara.at('done')).toBeFocused();
    const theirs = (await tickets()).at(-1)!;
    await becomes(theirs.conversation_id, 'closed');

    // Somebody else on the same site, who types the same address and knows both ids.
    const stranger = await visitor(browser);
    await stranger.load();
    await stranger.starts();
    await stranger.fill({ subject: text.other, description: text.still, email: address });
    await stranger.does('send').click();
    await expect(stranger.at('done')).toBeFocused();
    const mine = (await tickets()).at(-1)!;
    expect(mine.contact_id).not.toBe(theirs.contact_id);
    const listed = async (v: Visitor, at = ws) => ((await v.asks('GET', `tickets?workspace_id=${at}&locale=${side.main}`)).body as { tickets: Row[] }).tickets.map((t) => t.reference);
    expect(await listed(stranger)).toEqual([mine.reference]);
    await becomes(mine.conversation_id, 'closed');
    const ask = { workspace_id: ws, client_ticket_id: randomUUID(), revision: 0, source: 'chat', locale: side.main, answers: { subject: text.other, description: text.still } };
    const denied = { status: 403, body: { error: 'CONVERSATION_ACCESS_DENIED', code: 'CONVERSATION_ACCESS_DENIED' } };
    expect(await stranger.asks('POST', 'tickets', { ...ask, follow_up_of: theirs.conversation_id })).toEqual(denied);
    // One that is nobody's answers the same.
    expect(await stranger.asks('POST', 'tickets', { ...ask, follow_up_of: randomUUID() })).toEqual(denied);
    expect((await stranger.asks('POST', 'tickets', { ...ask, follow_up_of: theirs.reference })).status).toBe(400);
    expect((await stranger.asks('GET', `history?workspace_id=${ws}&conversation_id=${theirs.conversation_id}&ticket=1`)).body).not.toHaveProperty('ticket');
    expect((await stranger.asks('POST', 'message', { workspace_id: ws, message: text.again, client_message_id: randomUUID(), conversation_id: theirs.conversation_id })).body.conversation_id).not.toBe(theirs.conversation_id);
    expect(await bodies(theirs.conversation_id)).toEqual([`${text.subject}\n\n${text.what}`]);

    // The same person with the same address at another customer of the platform: two people, two Inboxes.
    const there = await sara.tab('/branch');
    await there.starts();
    await there.fill({ subject: text.second, description: text.still, email: address });
    const before = await written();
    await there.does('send').click();
    await expect(there.at('done')).toBeFocused();
    const [elsewhere] = await tickets(branch);
    expect(elsewhere).toMatchObject({ subject: text.second, said: 1 });
    expect(elsewhere.contact_id).not.toBe(theirs.contact_id);
    expect(await written()).toEqual(before);
    await there.does('open').click();
    await there.back();
    await expect(there.at('list').locator('[data-ticket-row]')).toHaveCount(1);
    expect(await listed(sara)).toEqual([theirs.reference]);
    for (const [at, own, foreign] of [[ws, theirs, elsewhere], [branch, elsewhere, theirs]] as const) {
      const inbox = JSON.stringify(await call('GET', `/api/conversations?workspace_id=${at}&scope=all&status=all`));
      expect(inbox).toContain(own.reference);
      expect(inbox).not.toContain(foreign.reference);
    }
    await done(stranger, address, mine.reference);
    await done(sara, address, theirs.reference, elsewhere.reference);
  });

  test('by the keyboard alone at 320 px; an answer that comes meanwhile takes neither the focus nor a word', async ({ browser }) => {
    const who = await visitor(browser, { width: 320 });
    await loads(who, live('both'));
    await who.open();
    await who.talks();
    const chat = async () => (await q('SELECT conversation_id FROM public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE c.workspace_id = $1 AND m.body = $2 ORDER BY m.created_at DESC LIMIT 1', [ws, text.hello]))[0]?.conversation_id;
    const last = await chat();
    await who.input.fill(text.hello);
    await who.input.press('Enter');
    await expect(who.said(text.hello)).toHaveCount(1);
    await expect.poll(async () => (await chat()) !== last).toBe(true);
    const conversation = String(await chat());

    const keys = who.page.keyboard;
    const at = async (selector: string) => { await tabTo(who, selector); await keys.press('Enter'); };
    await at('[data-view-back]');
    await at('[data-gs-ticket="home"] button');
    await expect(who.at('form')).toBeFocused();
    await tabTo(who, '[id$="-subject"]');
    await keys.type(text.subject);
    await tabTo(who, '[id$="-description"]');
    await keys.type(text.typed);
    // The team answers in the chat, and the widget hears of it: the visitor writes on.
    const heard = who.page.waitForResponse(async (r) => r.url().startsWith(API) && (await r.text().catch(() => '')).includes(text.reply), SOON);
    await reply(conversation, text.reply);
    await heard;
    await keys.type(` ${text.again}`, { delay: 30 });
    expect(await focusIs(who, '[id$="-description"]')).toBe(true);
    await expect(who.field('description')).toHaveValue(`${text.typed} ${text.again}`);
    await tabTo(who, '[id$="-contactemail"]');
    await keys.type('keys@mail.example');
    await at('[data-ticket-do="send"]');
    await expect(who.at('done')).toBeFocused();
    await at('[data-ticket-do="open"]');
    await expect(who.bar).toContainText(text.subject);
    await expect(who.said(text.reply)).toHaveCount(1);
    const ticket = (await tickets()).at(-1)!;
    expect(ticket).toMatchObject({ conversation_id: conversation, source: 'home' });
    await at('[data-view-back]');
    // Back in the list, at the ticket they were in.
    await expect(who.row(conversation)).toBeFocused();
    await keys.press('Enter');
    await expect(who.input).toBeVisible();
    await tabTo(who, '[data-msg-input]');
    await keys.type(text.still);
    await keys.press('Enter');
    await expect.poll(() => bodies(conversation)).toEqual([text.hello, `${text.subject}\n\n${text.typed} ${text.again}`, text.still]);
    await done(who, ticket.reference, 'keys@mail.example');
  });

  test('at the end of a guided flow, with what was chosen; without tickets that step leads to the team', async ({ browser }) => {
    const goto = (step: string) => ({ type: 'goto', step });
    const made = (await call('POST', `/api/widget-flows/${ws}`, { name: 'Broken', draft: {
      v: 1, start: 'topics01', steps: [
        { id: 'topics01', type: 'choices', style: 'quick', text: text.topics, choices: [{ id: 'broken01', label: text.broken, action: goto('teams001') }, { id: 'broken02', label: text.other, action: goto('ticket01') }] },
        { id: 'teams001', type: 'department', text: text.teams, departments: [], next: 'ticket01' },
        { id: 'ticket01', type: 'ticket', text: text.write, department_id: '' },
      ],
    } })).flow as Row;
    await call('POST', `/api/widget-flows/${ws}/${made.id}/publish`, { expected_version: made.draft_version });
    await settings({ home_cards: [{ id: 'help', type: 'contact', title: { [side.main]: text.topics }, flow_id: made.id }] });
    const chooses = async (who: Visitor) => {
      await who.open();
      await who.w.locator('[data-home-flow]').click();
      await who.w.locator('[data-flow-current] [data-flow-choice="broken01"]').click();
      await who.w.locator(`[data-flow-current] [data-flow-choice="${departments.tech}"]`).click();
    };
    const run = async () => (await q('SELECT status, outcome, conversation_id FROM public.widget_flow_runs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1', [ws]))[0];
    const who = await visitor(browser);
    await loads(who, (c) => live('both')(c) && !!c.flows);
    await chooses(who);
    await expect(who.w.locator('[data-flow-current]')).toContainText(text.write);
    await shot('flow', who.page);
    await who.w.locator('[data-flow-ticket]').click();
    await expect(who.at('form')).toBeVisible();
    await expect(who.field('department')).toHaveValue(departments.tech);
    await who.fill({ subject: text.subject, description: text.what, email: 'flow@mail.example' });
    await who.does('send').click();
    await expect(who.at('done')).toBeFocused();
    const ticket = (await tickets()).at(-1)!;
    expect(ticket).toMatchObject({ source: 'flow', department_id: departments.tech, said: 1 });
    expect(await run()).toEqual({ status: 'ended', outcome: 'ticket', conversation_id: ticket.conversation_id });
    const rows = await q('SELECT sender_type, body, metadata FROM public.conversation_messages WHERE conversation_id = $1 ORDER BY created_at, id', [ticket.conversation_id]);
    const chosen = rows.findIndex((r) => (r.metadata as Row | null)?.kind === 'flow_summary');
    expect(rows[chosen]?.body).toContain(text.broken);
    expect(rows.filter((r) => (r.metadata as Row | null)?.kind === 'flow_summary')).toHaveLength(1);
    await done(who, ticket.reference, 'flow@mail.example');

    await settings({ ticket_mode: 'off' });
    const plain = await visitor(browser);
    await loads(plain, (c) => live(undefined)(c) && !!c.flows);
    await chooses(plain);
    await expect(plain.w.locator('[data-gs-flow] .gs-flow').getByRole('status')).toHaveText(wordsOf(side.main, 'flow').handed);
    await expect(plain.w.locator('[data-flow-ticket]')).toHaveCount(0);
    expect(await run()).toMatchObject({ outcome: 'human' });
    expect(plain.ticketed()).toEqual([]);
    await done(plain);
    await settings({ ticket_mode: 'both', home_cards: [] });
  });

  test('the owner turns it on and words it in the panel; a German visitor reads it in German', async ({ browser }) => {
    const w = widgetTicketsEn;
    await settings({ ticket_mode: 'off' });
    const team = await panel(browser);
    await team.open('widget?tab=tickets');
    const section = team.page.locator('[data-tickets-section]');
    await expect(section).toHaveAttribute('data-tickets-section', 'off');
    if (side.main === 'en') await expect(section).toContainText(w.mode.both);
    await section.locator('[data-ticket-mode="both"]').getByRole('radio').click();
    await section.locator('[data-ticket-text="title"]').getByRole('textbox').fill(text.title);
    await section.locator('[data-ticket-text="done"]').getByRole('textbox').fill(text.done);
    const stored = async () => (await q('SELECT ticket_mode, ticket_form FROM public.widget_settings WHERE workspace_id = $1', [ws]))[0];
    await expect.poll(stored).toMatchObject({ ticket_mode: 'both', ticket_form: { title: text.title, done: text.done, fields: { name: 'hidden' } } });
    for (const width of [390, 1440]) {
      await team.page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await team.page.waitForTimeout(300);
      // Nothing of it runs out of a phone's screen.
      expect(await team.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), String(width)).toBeLessThanOrEqual(1);
    }
    await shot('settings', team.page, [1440, 390]);
    expect(team.errors).toEqual([]);
    await team.context.unrouteAll({ behavior: 'ignoreErrors' });
    await team.context.close();

    await admin('PUT', '/api/admin/visitor-languages', { enabled: [side.main, 'de'], fallback: side.main });
    const { texts } = await call('GET', `/api/content-translations/${ws}/texts?kind=widget_ticket_form&language=de`) as { texts: Row[] };
    const title = texts.find((t) => t.field === 'title')!;
    await call('PUT', `/api/content-translations/${ws}/texts`, { kind: 'widget_ticket_form', item_id: title.item_id, field: 'title', language: 'de', text: 'Schreiben Sie unserer Werkstatt', source_hash: title.source_hash, revision: 0, publish: true });
    const de = wordsOf('de', 'ticket');
    const who = await visitor(browser, { locale: 'de-DE' });
    await loads(who, live('both'));
    await who.open();
    await expect(who.way('home')).toHaveText(de.create);
    await who.way('home').click();
    await expect(who.at('form')).toContainText('Schreiben Sie unserer Werkstatt');
    await expect(who.does('send')).toHaveText(de.send);
    await shot('german', who.page);
    await fits(who);
    await who.fill({ subject: text.subject, description: text.what, email: 'de@mail.example' });
    await who.does('send').click();
    // What the owner has not had translated is theirs, in its place.
    await expect(who.at('done')).toContainText(text.done);
    await who.does('open').click();
    await expect(who.state).toHaveText(de.stateTeam);
    await done(who, 'de@mail.example');
    await admin('PUT', '/api/admin/visitor-languages', { enabled: [side.main], fallback: side.main });
    await settings({ ticket_form: { fields: { name: 'hidden' } } });
  });

  test('turned off: the widget is what it was, and a ticket that is there stays a chat both sides go on in', async ({ browser }) => {
    const who = await visitor(browser);
    await loads(who, live('both'));
    await who.starts();
    await who.fill({ subject: text.subject, description: text.what, email: 'kept@mail.example' });
    await who.does('send').click();
    await expect(who.at('done')).toBeFocused();
    const ticket = (await tickets()).at(-1)!;
    const stored = async () => (await q('SELECT ticket_mode, ticket_form FROM public.widget_settings WHERE workspace_id = $1', [ws]))[0];
    const kept = await stored();
    await admin('PUT', `/api/plans/admin/${plan}`, { entitlements: { ...entitlements, widget_tickets: false } });

    // Open as it is, the page is told and shows the way that is left.
    await who.does('open').click();
    await expect(who.said(text.what.split('\n')[1])).toHaveCount(1);
    await expect.poll(async () => (await who.asks('GET', `tickets?workspace_id=${ws}&locale=${side.main}`)).status, SOON).toBe(403);
    await loads(who, (c) => !('tickets' in c) && !(c.modules as Row).ticket);
    who.asked.length = 0;
    await who.load();
    await who.open();
    await who.chat();
    await expect(who.said(text.what.split('\n')[1])).toHaveCount(1, SOON);
    await expect(who.w.locator('[data-gs-ticket]')).toHaveCount(0);
    await who.input.fill(text.hello);
    await who.input.press('Enter');
    await expect.poll(async () => (await bodies(ticket.conversation_id)).at(-1)).toBe(text.hello);
    await reply(ticket.conversation_id, text.reply);
    await expect(who.said(text.reply)).toHaveCount(1, SOON);
    expect(who.ticketed()).toEqual([]);
    // The team still sees which one it is.
    expect(JSON.stringify(await call('GET', `/api/conversations?workspace_id=${ws}&scope=all`))).toContain(ticket.reference);
    expect(await stored()).toEqual(kept);
    await admin('PUT', `/api/plans/admin/${plan}`, { entitlements });
    await loads(who, live('both'));
    await who.open();
    await who.chat();
    await expect(who.bar).toContainText(text.subject, SOON);
    await done(who, 'kept@mail.example');
  });

  test('none of it was a thread of the platform’s support, a call to the workspace’s WHMCS, or in a mail', async () => {
    expect((await tickets()).length).toBeGreaterThan(10);
    expect(await count('public.platform_support_threads')).toBe(0);
    for (const table of ['conversations', 'contacts', 'visitor_tickets']) expect(await count(`public.${table} WHERE workspace_id = $1`, [support]), table).toBe(0);
    expect(billing).toEqual([]);
    for (const table of ['email_outbox', 'notification_email_jobs', 'visitor_reply_notices']) {
      expect(await count(`public.${table} m WHERE to_jsonb(m)::text LIKE ANY($1)`, [[text.subject, text.what.split('\n')[1]].map((said) => `%${said}%`)]), table).toBe(0);
    }
    // The server's own log says nothing of them either.
    for (const word of [text.subject, '@mail.example', ...(await tickets()).map((t) => t.reference)]) expect(log).not.toContain(word);
  });
});
