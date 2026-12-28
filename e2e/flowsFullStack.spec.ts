/**
 * The workspace's own guided flows on the real stack (E2E_FULL_STACK=1:
 * e2e/harness/setupFullStack.ts; docs/visitor-widget/P3B.md §10): what a
 * visitor chooses in the shipped widget, what the server keeps of it, and what
 * the team gets. The two flows of the brief in both editions and all six
 * templates; then what goes wrong on the way.
 *
 * This file runs a server of its own. Stubbed: the visitor's site, and the
 * network where a case cuts it.
 */
import { test, expect, type Browser, type Route } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '../src/lib/widgetEmbed';
import { API, buildWidgets, FILES, SITE, wordsOf, type LanguageBuild } from './harness/languageWidget';

const ROOT = process.cwd();
const DSN = (process.env.E2E_PG_SUPERUSER_DSN || 'postgres://app_test:app_test@127.0.0.1:5432/postgres')
  .replace(/\/[^/]*$/, `/${process.env.E2E_DB_NAME || 'gv_e2e_stack'}`);
const PORT = Number(process.env.E2E_FLOWS_PORT || 24173);
const MANIFEST_PORT = PORT + 1;
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const SLUG = 'flows-e2e';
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
    edition: 'international', build: 'respok', region: 'multi', active: ['en', 'tr'], main: 'en', locale: 'en-US', templates: ['intl', 't1-intl', 't2-intl'],
    text: {
      flow: 'Help', topics: 'What is it about?', returns: 'Returns', technical: 'Technical support', shoes: 'Our shoes', reason: 'Why do you send it back?', size: 'Wrong size', other: 'Reason',
      order: 'Your order, please.', number: 'Order number', next: 'What would you like?', support: 'Request support', nothing: 'Nothing else', teams: 'Which team?', sales: 'Sales', tech: 'Technical',
      over: 'We pass you on.', thanks: 'Thank you.', shoe: 'Shoe', act: 'Choice', day: 'Delivery day', photo: 'Photo',
    },
    date: { day: '21', month: '3', year: '2026', iso: '2026-03-21', shown: 'March 21, 2026' },
  },
  {
    edition: 'iran', build: 'iran', region: 'iran', active: ['fa'], main: 'fa', locale: 'fa-IR', templates: ['default', 't1', 't2'],
    text: {
      flow: 'راهنما', topics: 'درباره‌ی چیست؟', returns: 'مرجوعی', technical: 'پشتیبانی فنی', shoes: 'کفش‌ها', reason: 'چرا پس می‌فرستید؟', size: 'اندازه‌ی نادرست', other: 'دلیل',
      order: 'شماره‌ی سفارش را بنویسید.', number: 'شماره‌ی سفارش', next: 'چه کاری برایتان انجام دهیم؟', support: 'درخواست پشتیبانی', nothing: 'چیز دیگری نیست', teams: 'کدام بخش؟', sales: 'فروش', tech: 'فنی',
      over: 'شما را به همکاران می‌سپاریم.', thanks: 'سپاسگزاریم.', shoe: 'کفش', act: 'انتخاب', day: 'روز تحویل', photo: 'عکس',
    },
    date: { day: '۱', month: '1', year: '۱۴۰۵', iso: '2026-03-21', shown: '۱ فروردین ۱۴۰۵' },
  },
] as const) test.describe(`guided flows (real stack), ${side.edition}`, () => {
  const { text } = side;
  const words = wordsOf(side.main, 'flow');
  const form = wordsOf(side.main, 'form');
  test.skip(process.env.E2E_FULL_STACK !== '1', 'needs E2E_FULL_STACK=1');
  test.describe.configure({ mode: 'serial', timeout: 150_000 });

  let rt: Runtime;
  let db: Pool;
  let server: ChildProcess;
  let manifest: Server;
  let build: LanguageBuild;
  let log = '';
  let files = '';
  const departments: Record<string, string> = {};
  let orderForm = '';
  let parcelForm = '';
  let flow = '';
  const entitlements = {
    chat: true, chat_widget: true, visitor_tracking: true, widget_appearance: true, widget_prechat_form: true, widget_business_hours: true, widget_quick_topics: true, widget_home_cards: true,
    widget_attachments: true, advanced_forms: true, visitor_flows: true, widget_visitor_languages: true, content_translation: true,
  };
  const [plan, ws, foreign] = [randomUUID(), randomUUID(), randomUUID()];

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
  const staffed = async (ids: string[]) => { for (const id of Object.values(departments)) await call('PUT', `/api/workspace-departments/${ws}/${id}/members`, { user_ids: ids }); };
  const goto = (step: string) => ({ type: 'goto', step });
  /** Both flows of the brief, a long list, cards, and a step with a date and a file. */
  const flowDocument = (change: { reason?: string } = {}) => ({
    v: 1, start: 'topics01',
    steps: [
      { id: 'topics01', type: 'choices', style: 'quick', text: text.topics, choices: [
        { id: 'returns1', label: text.returns, action: goto('reason01') }, { id: 'techsup1', label: text.technical, action: goto('teams001') }, { id: 'shoes001', label: text.shoes, action: goto('cards001') },
        { id: 'parcel01', label: text.photo, action: goto('parcels1') },
      ] },
      { id: 'reason01', type: 'choices', style: 'quick', text: change.reason ?? text.reason, choices: [
        { id: 'wrongsiz', label: text.size, action: goto('order001') },
        ...Array.from({ length: 11 }, (_, n) => ({ id: `reason${String(n + 2).padStart(2, '0')}`, label: `${text.other} ${n + 2}`, action: goto('thanks01') })),
      ] },
      { id: 'order001', type: 'form', text: text.order, form_id: orderForm, next: 'next0001' },
      { id: 'next0001', type: 'choices', style: 'quick', text: text.next, choices: [{ id: 'support1', label: text.support, action: { type: 'handoff' } }, { id: 'nothing1', label: text.nothing, action: goto('thanks01') }] },
      { id: 'teams001', type: 'department', text: text.teams, departments: [], next: 'over0001' },
      { id: 'over0001', type: 'handoff', text: text.over },
      { id: 'cards001', type: 'cards', text: text.shoes, cards: Array.from({ length: 4 }, (_, c) => ({
        id: `shoe000${c}`, title: `${text.shoe} ${c + 1}`, actions: [0, 1, 2].map((a) => ({ id: `act${c}000${a}`, label: `${text.act} ${a + 1}`, action: a === 2 ? goto('teams001') : goto('thanks01') })),
      })) },
      { id: 'parcels1', type: 'form', text: text.photo, form_id: parcelForm, next: 'thanks01' },
      { id: 'thanks01', type: 'finish', text: text.thanks },
    ],
  });
  /** A flow made and published, as the panel does it. */
  async function live(name: string, draft: Row, at = ws): Promise<string> {
    const made = (await call('POST', `/api/widget-flows/${at}`, { name, draft })).flow as Row;
    await call('POST', `/api/widget-flows/${at}/${made.id}/publish`, { expected_version: made.draft_version });
    return String(made.id);
  }
  /** Its draft saved and published again. */
  async function republish(draft: Row) {
    const { draft_version } = (await call('GET', `/api/widget-flows/${ws}/${flow}`)).flow as Row;
    const saved = (await call('PUT', `/api/widget-flows/${ws}/${flow}`, { expected_version: draft_version, draft })).flow as Row;
    await call('POST', `/api/widget-flows/${ws}/${flow}/publish`, { expected_version: saved.draft_version });
  }
  const OPEN = { enabled: false };
  const CLOSED = { enabled: true, timezone: 'UTC', weekly: { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] } };
  /** Every conversation, message and notification of the workspace. */
  const written = async () => (await q(
    `SELECT (SELECT count(*) FROM public.conversations WHERE workspace_id = $1)::int AS conversations,
            (SELECT count(*) FROM public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE c.workspace_id = $1)::int AS messages,
            (SELECT count(*) FROM public.notification_email_jobs WHERE workspace_id = $1)::int AS notifications`, [ws]))[0];
  const lastRun = async () => (await q('SELECT * FROM public.widget_flow_runs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1', [ws]))[0];
  const messages = (conversation: unknown) => q('SELECT sender_type, body, metadata FROM public.conversation_messages WHERE conversation_id = $1 ORDER BY created_at, id', [conversation]);
  /** The run's own conversation: one summary, before what the visitor said, and the summary says `chosen`. */
  async function said(chosen: string[]) {
    // (The run is told its conversation a moment after it moved.)
    await expect.poll(async () => (await lastRun()).conversation_id).toBeTruthy();
    const run = await lastRun();
    const rows = await messages(run.conversation_id);
    const summary = rows.filter((r) => (r.metadata as Row | null)?.kind === 'flow_summary');
    expect(summary).toHaveLength(1);
    for (const line of chosen) expect(summary[0].body).toContain(line);
    return { run, rows, summary: rows.indexOf(summary[0]) };
  }
  const flowsLive = (template?: string) => (c: Row) => (!template || c.templateId === template) && !!(c.flows as Row | undefined)?.ids;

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
    // The harness's chain leaves 251 out: the plan and phone checks it holds, as shipped.
    const parity = readFileSync(path.join(ROOT, 'database/migrations/251_production_parity.sql'), 'utf8');
    for (const name of ['check_workspace_entitlement', 'check_module_access', 'workspace_owner_phone_verified']) {
      await q(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\n(\\$\\w*\\$);\\n`).exec(parity)![0]);
    }
    await q('GRANT EXECUTE ON FUNCTION public.check_workspace_entitlement(uuid, text), public.check_module_access(uuid, text), public.workspace_owner_phone_verified(uuid) TO service_role');
    const owner = rt.workspaceAdmin.userId;
    await q(`INSERT INTO public.user_phone_verifications (user_id, phone_e164, phone_verified_at) VALUES ($1, '+989120000000', now()) ON CONFLICT (user_id) DO UPDATE SET phone_verified_at = now()`, [owner]);
    await q(`INSERT INTO public.billing_plans (id, name, slug, entitlements, limits) VALUES ($1, 'Flows', $2, $3, '{"storage_mb": 100}')`, [plan, SLUG, entitlements]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, SLUG, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, owner]);
    await q('INSERT INTO public.widget_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [ws]);
    await q(
      `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status) VALUES ($1, $2, 'active')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [ws, plan]);
    for (const key of ['sales', 'tech'] as const) departments[key] = String((await q('INSERT INTO public.workspace_departments (workspace_id, name) VALUES ($1, $2) RETURNING id', [ws, text[key]]))[0].id);
    // Another workspace of the same owner, on the same plan.
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Other', $2, $3)`, [foreign, `${SLUG}-other`, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [foreign, owner]);
    await q(
      `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status) VALUES ($1, $2, 'active')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [foreign, plan]);
    // Visitors' files, in a folder of this run.
    files = mkdtempSync(path.join(tmpdir(), 'flows-e2e-files-'));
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
    await staffed([owner]);
    orderForm = String((await newForm('chat', 'Order', [{ id: 'orderno1', type: 'short_text', label: text.number, state: 'required' }])).id);
    parcelForm = String((await newForm('chat', 'Parcel', [
      { id: 'delivery', type: 'date', label: text.day, state: 'required' }, { id: 'photo001', type: 'attachment', label: text.photo, state: 'optional' },
    ])).id);
    flow = await live(text.flow, flowDocument());
    await settings({ widget_template_options: { topics: [{ label: text.returns, icon: 'box', kind: 'link', flowId: flow, fallback: '' }] }, home_cards: [{ id: 'help', type: 'contact', title: { [side.main]: text.flow }, flow_id: flow }] });
  });

  test.afterAll(async () => {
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
    await q('DELETE FROM public.workspaces WHERE id = ANY($1)', [[ws, foreign]]).catch(() => undefined);
    await q('DELETE FROM public.billing_plans WHERE id = $1', [plan]).catch(() => undefined);
    await db.end();
  });

  /** A visitor's browser on the site, and everything it asked for. */
  async function visitor(browser: Browser, o: { width?: number; locale?: string } = {}) {
    const context = await browser.newContext({
      viewport: { width: o.width ?? 390, height: 780 }, locale: o.locale ?? side.locale,
    });
    const page = await context.newPage();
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
    const open = async () => {
      await w.locator('.launcher').press('Enter');
      await w.locator('.panel.visible').waitFor();
      // (A visitor with a conversation is back in it by themselves.)
      await w.locator('.home-root:not(.wy-skeleton), [data-msg-input]').first().waitFor();
      // (The panel places the focus itself, a moment after it opened.)
      await page.waitForTimeout(400);
    };
    const openChat = async () => { await open(); await showChat(); };
    const input = w.locator('[data-msg-input]');
    const steps = w.locator('[data-gs-flow] .gs-flow');
    const now = w.locator('[data-flow-current]');
    const choice = (id: string) => now.locator(`[data-flow-choice="${id}"]`);
    return {
      page, context, errors, asked, cut, w, load, open, openChat, input, steps, now, choice,
      way: (what: 'back' | 'restart' | 'human') => steps.locator(`[data-flow-do="${what}"]`),
      rows: w.locator('.messages .msg-row:not(.gs-flow-said)'),
      /** The card on the home screen, as a visitor finds it. */
      async starts() {
        await w.locator('[data-home-flow]').click();
        await expect(now).toHaveAttribute('data-flow-step', 'topics01');
      },
      /** Chooses `id` and waits until the flow stands on `step`. */
      async goes(id: string, step: string) {
        await choice(id).click();
        await expect(now).toHaveAttribute('data-flow-step', step);
      },
      acts: () => asked.filter((r) => /\/flows\/runs\/[^/]+\/act$/.test(r.path)).map((r) => r.body),
    };
  }
  type Visitor = Awaited<ReturnType<typeof visitor>>;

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
    return { page, context, errors };
  }

  /** The widget as it is now set: a page load until the config says `ready`. */
  async function loads(who: Visitor, ready: (config: Row) => boolean) {
    await expect(async () => {
      let config: Row = {};
      const heard = who.page.waitForResponse((r) => /\/api\/widget\/(boot|bootstrap)$/.test(new URL(r.url()).pathname));
      await who.load();
      config = ((await (await heard).json()) as { config?: Row }).config ?? {};
      expect(ready(config), JSON.stringify({ templateId: config.templateId, flows: config.flows }).slice(0, 600)).toBe(true);
    }).toPass({ timeout: 30_000 });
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

  /** Nothing of a flow is wider than what holds it, at 390 and 320 px. */
  async function fits(who: Visitor) {
    const before = who.page.viewportSize()!;
    for (const width of [390, 320]) {
      await who.page.setViewportSize({ width, height: 780 });
      await expect.poll(() => who.w.evaluate((host) => {
        const out: string[] = [];
        host.shadowRoot!.querySelectorAll('.gs-flow, .gs-flow *').forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && !el.closest('.gw-cards, .gf-x') && (r.left < -1 || r.right > innerWidth + 1)) out.push(`${el.className} ${r.left}-${r.right}`);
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

  test('Returns to a person, and technical support to a message left for that team, in every template', async ({ browser }) => {
    test.setTimeout(240_000);
    for (const [i, template] of side.templates.entries()) {
      await settings({ widget_template_id: template, business_hours: OPEN });
      const who = await visitor(browser);
      await loads(who, flowsLive(template));
      await who.openChat();
      // The chat asks which team first, as in every chat; then its topic starts the flow.
      await who.w.getByRole('button', { name: text.sales }).click();
      const before = await written();
      await who.w.locator('[data-topic]').first().click();
      await expect(who.now, template).toHaveAttribute('data-flow-step', 'topics01');
      await shot(`${template}-topics`, who.page);
      await fits(who);
      await who.goes('returns1', 'reason01');
      await who.goes('wrongsiz', 'order001');
      expect(await written(), `${template}: choosing writes nothing`).toEqual(before);
      const number = who.steps.locator('[id$="-orderno1"]');
      await number.fill(`A-${i}`);
      await shot(`${template}-order`, who.page);
      await fits(who);
      await number.press('Enter');
      await expect(who.now, template).toHaveAttribute('data-flow-step', 'next0001');
      await who.choice('support1').click();
      await expect(who.steps.getByRole('status'), template).toHaveText(words.handed);
      await expect(who.rows.last()).toContainText(text.support);
      await expect(who.w.locator('.gs-flow-said')).toHaveCount(1);
      await expect(who.input).toBeEnabled();
      await shot(`${template}-handed`, who.page);

      const { run, rows, summary } = await said([text.returns, text.size]);
      expect(run).toMatchObject({ status: 'ended', outcome: 'human' });
      expect(rows.filter((r) => String(r.body).includes(`A-${i}`) && r.sender_type !== 'bot')).toHaveLength(1);
      expect(rows.at(-1)!.body).toBe(text.support);
      expect(summary).toBeLessThan(rows.length - 1);
      const [held] = await q('SELECT ai_state FROM public.conversations WHERE id = $1', [run.conversation_id]);
      expect(['needs_human', 'human_assigned']).toContain(held.ai_state);
      expect(who.errors, template).toEqual([]);
      await who.context.close();

      // Nobody is there: the department chosen goes with the message, and what is missing is asked for.
      await settings({ business_hours: CLOSED, offline_mode: 'capture_message' });
      const late = await visitor(browser);
      await loads(late, (c) => flowsLive(template)(c) && (c.availability as Row).state !== 'online');
      await late.open();
      await late.starts();
      await late.goes('techsup1', 'teams001');
      await late.choice(departments.tech).click();
      const send = late.w.locator('[data-fb-submit]');
      await expect(send, template).toBeVisible();
      await expect(late.steps).toContainText(text.over);
      const quiet = await written();
      await shot(`${template}-away`, late.page);
      await fits(late);
      await late.w.locator('[data-fb="message"]').fill(`dead-${template}`);
      await send.click();
      await expect(late.w.locator('[data-fb="email"]')).toBeVisible();
      expect(await written(), `${template}: no contact, no message`).toEqual(quiet);
      await late.w.locator('[data-fb="email"]').fill(`v${i}@example.com`);
      await send.dblclick();
      await expect.poll(async () => (await lastRun()).status, template).toBe('ended');
      const left = await said([text.technical, text.tech]);
      expect(left.run).toMatchObject({ outcome: 'offline', department_id: departments.tech });
      const mine = left.rows.filter((r) => String(r.body).includes(`dead-${template}`));
      expect(mine).toHaveLength(1);
      expect(left.rows.indexOf(mine[0])).toBeGreaterThan(left.summary);
      expect(JSON.stringify(mine[0].metadata) + JSON.stringify(await q('SELECT * FROM public.conversations WHERE id = $1', [left.run.conversation_id]))).toContain(departments.tech);
      expect(late.errors, template).toEqual([]);
      await late.context.close();
    }
    await settings({ business_hours: OPEN, widget_template_id: side.templates[1] });
  });

  test('browsing writes nothing; two taps, a lost answer and a second tab are one move each', async ({ browser }) => {
    const who = await visitor(browser);
    await loads(who, flowsLive());
    await who.open();
    const before = await written();
    await who.starts();
    for (let n = 0; n < 3; n += 1) {
      await who.goes('returns1', 'reason01');
      await who.way('back').click();
      await expect(who.now).toHaveAttribute('data-flow-step', 'topics01');
      await who.goes('shoes001', 'cards001');
      await who.way('restart').click();
      await expect(who.now).toHaveAttribute('data-flow-step', 'topics01');
    }
    expect((await lastRun()).step).toBe(12);
    expect(await written()).toEqual(before);

    await who.choice('returns1').dblclick();
    await expect(who.now).toHaveAttribute('data-flow-step', 'reason01');
    expect((await lastRun()).step).toBe(13);

    // It arrived, the answer did not: asked for again under the same id.
    let lost = 1;
    who.cut.push(async (r, request) => {
      if (!/\/act$/.test(request.path) || !lost) return false;
      lost -= 1;
      await r.fetch({ url: `http://127.0.0.1:${PORT}${request.path}`, headers: { ...r.request().headers(), 'x-forwarded-for': EDGE } });
      await r.abort('connectionreset');
      return true;
    });
    await who.goes('wrongsiz', 'order001');
    const acts = who.acts();
    expect(acts.at(-1)!.action_id).toBe(acts.at(-2)!.action_id);
    expect((await lastRun()).step).toBe(14);

    // The same visitor in a second tab stands in the same place; the first one is told once it is behind.
    const second = await who.context.newPage();
    await second.goto(`${SITE}/two`);
    const other = second.locator('gs-widget');
    await other.locator('.launcher:not(.pending)').press('Enter');
    await other.locator('.panel.visible').waitFor();
    await second.waitForFunction(() => !!(window as unknown as { __gs_runtime?: { _instance?: unknown } }).__gs_runtime?._instance);
    await second.evaluate((id) => (window as unknown as { __gs_runtime: { _instance: { startFlow(id: string): void } } }).__gs_runtime._instance.startFlow(id), flow);
    await expect(other.locator('[data-flow-current]')).toHaveAttribute('data-flow-step', 'order001');
    await other.locator('[data-flow-do="back"]').click();
    await expect(other.locator('[data-flow-current]')).toHaveAttribute('data-flow-step', 'reason01');
    await who.steps.locator('[id$="-orderno1"]').fill('B-1');
    await who.steps.locator('[id$="-orderno1"]').press('Enter');
    await expect(who.now).toHaveAttribute('data-flow-step', 'reason01');
    await expect(who.steps.getByRole('status')).toHaveText(words.moved);
    expect(await written()).toEqual(before);
    await second.close();
    expect(who.errors).toEqual([]);
    await who.context.close();
  });

  test('published anew while a visitor is inside: they finish what they began; paused: a sentence and the way to a person', async ({ browser }) => {
    const who = await visitor(browser);
    await loads(who, flowsLive());
    await who.open();
    await who.starts();
    await republish(flowDocument({ reason: 'New question' }));
    await who.goes('returns1', 'reason01');
    await expect(who.now).toContainText(text.reason);
    const fresh = await visitor(browser);
    await fresh.load();
    await fresh.open();
    await fresh.starts();
    await fresh.goes('returns1', 'reason01');
    await expect(fresh.now).toContainText('New question');
    await fresh.context.close();
    await republish(flowDocument());

    await call('POST', `/api/widget-flows/${ws}/${flow}/pause`, {});
    await who.choice('wrongsiz').click();
    const gone = who.w.locator('[data-gs-flow]');
    await expect(gone).toContainText(words.gone);
    await expect(who.input).toBeVisible();
    await shot('gone', who.page);
    await gone.getByRole('button', { name: words.human }).click();
    await expect.poll(async () => (await q('SELECT 1 FROM public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE c.workspace_id = $1 AND m.body = $2', [ws, words.human])).length).toBe(1);
    // While it is paused its topic is the ordinary way to the team.
    const next = await visitor(browser);
    await loads(next, (c) => !(c.flows as Row | undefined));
    await next.context.close();
    await call('POST', `/api/widget-flows/${ws}/${flow}/resume`, {});
    expect(who.errors).toEqual([]);
    await who.context.close();
  });

  test('by the keyboard alone: every choice of twelve, a card’s third action, a reload in the middle, a person', async ({ browser }) => {
    const who = await visitor(browser, { width: 320 });
    await loads(who, flowsLive());
    await who.open();
    const keys = who.page.keyboard;
    const at = async (selector: string) => { await tabTo(who, selector); await keys.press('Enter'); };
    await at('[data-home-flow]');
    await expect(who.now).toHaveAttribute('data-flow-step', 'topics01');
    await expect(who.now).toBeFocused();
    await at('[data-flow-choice="returns1"]');
    await expect(who.now).toHaveAttribute('data-flow-step', 'reason01');
    await expect(who.now).toBeFocused();
    await expect(who.now.locator('[data-flow-choice]:visible')).toHaveCount(6);
    await at('.gw-more');
    await expect(who.now.locator('[data-flow-choice]:visible')).toHaveCount(12);
    await expect(who.choice('reason07')).toBeFocused();
    await fits(who);
    await at('[data-flow-do="back"]');
    await expect(who.now).toHaveAttribute('data-flow-step', 'topics01');
    await at('[data-flow-choice="shoes001"]');
    await expect(who.now).toHaveAttribute('data-flow-step', 'cards001');
    await shot('cards', who.page);
    await at('[data-flow-move="next"]');
    await expect(who.steps.locator('[data-flow-move="previous"]')).toHaveAttribute('aria-disabled', 'false');

    // The page is loaded again: the same place, and nothing was started twice.
    await who.load();
    await who.open();
    await expect(who.now).toHaveAttribute('data-flow-step', 'cards001', { timeout: 15_000 });
    expect(await q('SELECT 1 FROM public.widget_flow_runs WHERE workspace_id = $1 AND status = $2 AND id = $3', [ws, 'active', (await lastRun()).id])).toHaveLength(1);
    await who.steps.locator('.gw-cards').focus();
    await at('[data-flow-choice="act10002"]');
    await expect(who.now).toHaveAttribute('data-flow-step', 'teams001');
    await at(`[data-flow-choice="${departments.sales}"]`);
    await expect(who.steps.getByRole('status')).toHaveText(words.handed);
    const { run } = await said([`${text.act} 3`, text.sales]);
    expect(run).toMatchObject({ outcome: 'human', department_id: departments.sales });
    expect(who.errors).toEqual([]);
    await who.context.close();
  });

  test('written in the middle of it: one message, after what was chosen; the flow stands above it', async ({ browser }) => {
    const who = await visitor(browser);
    await loads(who, flowsLive());
    await who.open();
    await who.starts();
    await who.goes('returns1', 'reason01');
    await who.input.fill('It is torn');
    await who.input.press('Enter');
    await expect(who.rows.last()).toContainText('It is torn');
    await expect.poll(async () => (await lastRun()).status).toBe('ended');
    const { run, rows, summary } = await said([text.returns]);
    expect(run.outcome).toBe('message');
    expect(rows.slice(summary + 1).map((r) => r.body)).toContain('It is torn');
    await expect(who.steps.locator('[data-flow-do]')).toHaveCount(0);
    expect(await who.steps.evaluate((el) => !!(el.compareDocumentPosition([...(el.getRootNode() as ShadowRoot).querySelectorAll('.msg-row')].at(-1)!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
    // The panel reads the path too, for this conversation.
    const { runs } = await call('GET', `/api/widget-flows/${ws}/runs?conversation_id=${run.conversation_id}`) as { runs: Row[] };
    expect(runs).toEqual([expect.objectContaining({ flow_name: text.flow, outcome: 'message' })]);
    // In the Inbox: one card in the thread, before the message, and the same choices beside the conversation.
    const team = await panel(browser);
    await team.page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/inbox?c=${run.conversation_id}`, { waitUntil: 'domcontentloaded' });
    await team.page.locator(`[data-conv-id="${run.conversation_id}"][data-state="selected"]`).waitFor({ timeout: 45_000 });
    const card = team.page.locator('[data-flow-summary]');
    await expect(card).toHaveCount(1);
    await expect(card).toContainText(text.returns);
    await expect(card).toContainText(text.flow);
    await expect(team.page.locator(`[data-flow-runs] [data-flow-run="${run.id}"]`)).toContainText(text.returns);
    await shot('inbox', team.page, [1440, 390]);
    expect(team.errors).toEqual([]);
    await team.context.unrouteAll({ behavior: 'ignoreErrors' });
    await team.context.close();
    expect(who.errors).toEqual([]);
    await who.context.close();
  });

  test('a form inside it: the date in the visitor’s calendar, a file whose upload was cut, one submission', async ({ browser }) => {
    const who = await visitor(browser);
    await loads(who, flowsLive());
    await who.open();
    await who.starts();
    await who.goes('parcel01', 'parcels1');
    const at = (id: string) => who.steps.locator(`[id$="-${id}"]`);
    await at('delivery-year').fill(side.date.year);
    await at('delivery-month').selectOption({ index: Number(side.date.month) });
    await at('delivery-day').fill(side.date.day);
    let drops = 1;
    who.cut.push(async (r, request) => {
      if (!/\/attachments\/[^/]+\/upload$/.test(request.path) || !drops) return false;
      drops -= 1;
      await r.abort('connectionreset');
      return true;
    });
    await who.steps.locator('input[type="file"]').setInputFiles({ name: 'crack.png', mimeType: 'image/png', buffer: PNG });
    await expect(who.steps.locator('.gf-fs')).toContainText(form.fileFailed);
    await who.steps.locator('.gf-fl .gf-t').first().click();
    await expect(who.steps.locator('.gf-fs')).toContainText(form.fileAttached, { timeout: 15_000 });
    await shot('form', who.page);
    await fits(who);
    await who.steps.locator('.gf-go').dblclick();
    await expect(who.steps).toContainText(text.thanks);
    const { run } = await said([text.photo]);
    expect(run).toMatchObject({ status: 'ended' });
    const kept = await q('SELECT answers FROM public.widget_form_submissions WHERE conversation_id = $1', [run.conversation_id]);
    expect(kept).toHaveLength(1);
    const answers = Object.fromEntries((kept[0].answers as Row[]).map((a) => [a.field, a.value]));
    expect(answers.delivery).toBe(side.date.iso);
    expect(await q('SELECT status FROM public.conversation_attachments WHERE id = $1', [answers.photo001])).toEqual([{ status: 'attached' }]);
    await expect(who.rows.filter({ hasText: side.date.shown })).toHaveCount(1);
    // It finished: a new start and a person are still offered, and the person gets this conversation.
    expect(run.outcome).toBe('finished');
    await expect(who.way('restart')).toBeVisible();
    await who.way('human').click();
    await expect(who.steps.getByRole('status')).toHaveText(words.handed);
    expect((await said([text.photo])).run).toMatchObject({ id: run.id, outcome: 'human', conversation_id: run.conversation_id });
    await expect(who.steps.locator('[data-flow-do]')).toHaveCount(0);
    expect(who.errors).toEqual([]);
    await who.context.close();
  });

  test('in another language: the translation while it is of this text, else the original in its place', async ({ browser }) => {
    await admin('PUT', '/api/admin/visitor-languages', { enabled: [side.main, 'de'], fallback: side.main });
    const german = async (field: string, words: string) => {
      const { texts } = await call('GET', `/api/content-translations/${ws}/texts?kind=widget_flow&language=de&item=${encodeURIComponent(`${flow}.topics01`)}`) as { texts: Row[] };
      const text = texts.find((t) => t.field === field)!;
      await call('PUT', `/api/content-translations/${ws}/texts`, { kind: 'widget_flow', item_id: text.item_id, field, language: 'de', text: words, source_hash: text.source_hash, revision: 0, publish: true });
    };
    await german('text', 'Worum geht es?');
    await german('c.returns1', 'Retoure');
    const who = await visitor(browser, { locale: 'de-DE' });
    await loads(who, (c) => c.locale === 'de' && flowsLive()(c));
    await who.open();
    await who.w.locator('[data-home-flow]').click();
    await expect(who.now).toContainText('Worum geht es?');
    await expect(who.choice('returns1')).toHaveText('Retoure');
    await expect(who.choice('techsup1')).toHaveText(text.technical);
    await expect(who.way('human')).toHaveText(wordsOf('de', 'flow').human);
    await shot('german', who.page);
    await fits(who);
    await who.context.close();
    // The owner words the question anew: its old translation is not shown for it, the other one stays.
    const draft = flowDocument();
    draft.steps[0].text = 'A new question';
    await republish(draft);
    const later = await visitor(browser, { locale: 'de-DE' });
    await loads(later, (c) => c.locale === 'de' && flowsLive()(c));
    await later.open();
    await later.w.locator('[data-home-flow]').click();
    await expect(later.now).toContainText('A new question');
    await expect(later.choice('returns1')).toHaveText('Retoure');
    expect(later.errors).toEqual([]);
    await later.context.close();
    await republish(flowDocument());
    await admin('PUT', '/api/admin/visitor-languages', { enabled: [side.main], fallback: side.main });
  });

  test('another workspace’s flow and another visitor’s run are refused; without the plan’s key the widget is what it was', async ({ browser }) => {
    const theirs = await live('Other', { v: 1, start: 'bye00001', steps: [{ id: 'bye00001', type: 'finish', text: 'Bye' }] }, foreign);
    const who = await visitor(browser);
    await loads(who, flowsLive());
    await who.open();
    await who.starts();
    const run = (await lastRun()).id;
    /** As the page itself asks, with this visitor's credentials. */
    const asks = (v: Visitor, url: string, body: Row) => v.page.evaluate(async ({ url, body, api }) => {
      const t = (window as unknown as { __gs_token: { get?: () => string; token?: string; vc?: string } }).__gs_token;
      const res = await fetch(`${api}/api/widget/flows/${url}`, {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', 'x-widget-token': t.get ? t.get() : String(t.token), ...(t.vc ? { 'x-widget-visitor': t.vc } : {}) }, body: JSON.stringify(body),
      });
      return [res.status, ((await res.json()) as { error?: string }).error];
    }, { url, body: { workspace_id: ws, locale: side.main, ...body }, api: API });
    expect(await asks(who, 'start', { flow_id: theirs, start_id: randomUUID() })).toEqual([404, 'flow_not_found']);
    const stranger = await visitor(browser);
    await stranger.load();
    await stranger.open();
    expect(await asks(stranger, `runs/${run}/act`, { action_id: randomUUID(), step: 0, node: 'topics01', conversation_id: null, do: 'choose', choice: 'returns1' })).toEqual([404, 'flow_not_found']);
    expect((await lastRun()).step).toBe(0);
    await stranger.context.close();

    await admin('PUT', `/api/plans/admin/${plan}`, { entitlements: { ...entitlements, visitor_flows: false } });
    // Inside it: the next step is a sentence and the way to a person.
    await expect(async () => {
      await who.choice('returns1').click({ timeout: 2_000 });
      await expect(who.w.locator('[data-gs-flow]')).toContainText(words.gone, { timeout: 5_000 });
    }).toPass({ timeout: 20_000 });
    await who.context.close();
    const plain = await visitor(browser);
    await loads(plain, (c) => !('flows' in c) && !(c.modules as Row).flow);
    plain.asked.length = 0;
    await plain.load();
    await plain.openChat();
    await expect(plain.w.getByRole('button', { name: text.sales })).toBeVisible();
    await expect(plain.w.locator('[data-gs-flow]')).toHaveCount(0);
    expect(plain.asked.filter((r) => /runtime-flow|\/widget\/flows/.test(r.path))).toEqual([]);
    await plain.context.close();
    await admin('PUT', `/api/plans/admin/${plan}`, { entitlements });
    const again = await visitor(browser);
    await loads(again, flowsLive());
    await again.context.close();
  });
});
