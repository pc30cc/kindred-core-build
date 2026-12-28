/**
 * Calls from the chat and screens shown in calls, on the real stack
 * (E2E_FULL_STACK=1: e2e/harness/setupFullStack.ts; docs/visitor-widget/P7.md
 * §11), in both editions: the shipped chat and the shipped call widget on one
 * customer's page, the team in the panel, and this file's own server behind
 * them, over the database.
 *
 * Always: the chat offers the call center's calls and nothing else, and the
 * call center makes them, with its own rules.
 *
 * With LIVEKIT_REAL=1 (harness/livekitServer.ts), which CI has not: the same
 * pages in rooms of the media server production runs. Real there: the rooms,
 * the rights, the tracks, what leaves one browser and is played in another,
 * and the media server's webhooks. Not: the camera, microphone and screen are
 * Chromium's own test pictures, its picker answers by itself, the browser's
 * own "Stop sharing" is told to the page as the browser tells it, and no
 * recorder runs, so a recording is a state of the call in the database.
 *
 * Stubbed: the visitor's site.
 */
import { test, expect, type Browser, type BrowserContext, type Locator, type Page, type Route } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { Pool } from 'pg';
import en from '../src/i18n/locales/en';
import fa from '../src/i18n/locales/fa';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '../src/lib/widgetEmbed';
import { API, buildWidgets, FILES, SITE, wordsOf, type LanguageBuild } from './harness/languageWidget';
import { MEDIA_ARGS, MediaServer, REAL_MEDIA } from './harness/livekitServer';
import { resolveChromium } from './harness/widgetHarness';

test.use({ launchOptions: { executablePath: resolveChromium(), args: MEDIA_ARGS } });

const ROOT = process.cwd();
const DSN = (process.env.E2E_PG_SUPERUSER_DSN || 'postgres://app_test:app_test@127.0.0.1:5432/postgres')
  .replace(/\/[^/]*$/, `/${process.env.E2E_DB_NAME || 'gv_e2e_stack'}`);
const PORT = Number(process.env.E2E_CALLS_PORT || 24206);
const MANIFEST_PORT = PORT + 1;
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const SLUG = 'calls-e2e';

interface Runtime {
  ports: { gateway: number; proxy: number };
  superAdmin: { token: string };
  workspaceAdmin: { userId: string; token: string };
  serviceRoleKey: string;
  anonKey: string;
}
type Row = Record<string, unknown>;
/** What the page was given by the browser, and whether each was asked for inside a press of the visitor's. */
interface Given { asked: { kind: 'devices' | 'screen'; pressed: boolean }[]; screens: MediaStreamTrack[] }
type MediaPage = Window & { __given: Given };

/** Runs before the page's own scripts: keeps what the browser hands over. The browser's own answer is not touched. */
function keepWhatIsGiven(): void {
  const given: Given = { asked: [], screens: [] };
  Object.assign(window, { __given: given });
  const devices = MediaDevices.prototype;
  const [user, display] = [devices.getUserMedia, devices.getDisplayMedia];
  devices.getUserMedia = function (o) { given.asked.push({ kind: 'devices', pressed: navigator.userActivation.hasBeenActive }); return user.call(this, o); };
  devices.getDisplayMedia = function (o) {
    given.asked.push({ kind: 'screen', pressed: navigator.userActivation.isActive });
    return display.call(this, o).then((stream) => { given.screens.push(...stream.getVideoTracks()); return stream; });
  };
}

for (const side of [
  { edition: 'international', build: 'respok', region: 'multi', active: ['en', 'tr'], main: 'en', locale: 'en-US', words: en, templates: ['intl', 't1-intl', 't2-intl'], callTemplate: 'intl' },
  { edition: 'iran', build: 'iran', region: 'iran', active: ['fa'], main: 'fa', locale: 'fa-IR', words: fa, templates: ['default', 't1', 't2'], callTemplate: 'default' },
] as const) test.describe(`calls from the chat (real stack), ${side.edition}`, () => {
  test.skip(process.env.E2E_FULL_STACK !== '1', 'needs E2E_FULL_STACK=1');
  test.describe.configure({ mode: 'serial', timeout: 120_000 });
  const words = side.words as typeof en;
  const callx = wordsOf(side.main, 'callx');
  const [plan, ws, colleague] = [randomUUID(), randomUUID(), randomUUID()];
  const colleagueToken = randomBytes(32).toString('base64url');
  const EVERYTHING = {
    chat: true, chat_widget: true, visitor_tracking: true, widget_appearance: true, voice_video: true, call_center: true, voice: true, video: true,
    call_queue: true, call_callbacks: true, call_recording: true, team_calls: true, widget_call_actions: true, call_screen_share: true,
  };

  let rt: Runtime;
  let db: Pool;
  let server: ChildProcess;
  let manifest: Server;
  let media: MediaServer;
  let build: LanguageBuild;
  let log = '';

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
    expect(res.status, `${method} ${url}: ${JSON.stringify(res.body).slice(0, 300)}${res.status < 500 ? '' : `\n${log.slice(-1500)}`}`).toBeLessThan(300);
    return res.body;
  }
  const admin = (method: string, url: string, body?: unknown) => call(method, url, body, rt.superAdmin.token);
  const settings = (patch: Row) => call('PATCH', `/api/widget-settings/${ws}`, patch);
  const center = (patch: Row) => call('PUT', `/api/call-center/settings?workspaceId=${ws}`, patch);
  const presence = (status: string, token?: string) => call('PUT', `/api/call-center/agents/me/presence?workspaceId=${ws}`, { status }, token);
  const calls = () => q(`SELECT id, entry_source, call_type, state, page_url FROM public.call_sessions WHERE workspace_id = $1 ORDER BY created_at`, [ws]);
  async function shot(page: Page, name: string) {
    if (!process.env.SHOTS_DIR) return;
    mkdirSync(process.env.SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `stack-${side.main}-${name}.png`) });
  }

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    rt = JSON.parse(readFileSync(path.join(ROOT, 'e2e/harness/.runtime.json'), 'utf8')) as Runtime;
    build = buildWidgets(side.build);
    manifest = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(readFileSync(path.join(build.dist, 'widget/widget-manifest.json')));
    });
    await new Promise<void>((ready) => { manifest.listen(MANIFEST_PORT, '127.0.0.1', ready); });
    media = new MediaServer(PORT + 2, `http://127.0.0.1:${PORT}`);
    await media.start();
    db = new Pool({ connectionString: DSN, max: 2 });
    // The harness's chain leaves 251 out: the plan and phone checks it holds, and what it takes off the call center's settings, as shipped.
    const parity = readFileSync(path.join(ROOT, 'database/migrations/251_production_parity.sql'), 'utf8');
    for (const name of ['check_workspace_entitlement', 'check_module_access', 'check_channel_access', 'workspace_owner_phone_verified']) {
      await q(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\n(\\$\\w*\\$);\\n`).exec(parity)![0]);
    }
    for (const sql of parity.match(/^ALTER TABLE public\.call_center_settings DROP CONSTRAINT .*;$/gm)!) await q(sql);
    await q('GRANT EXECUTE ON FUNCTION public.check_workspace_entitlement(uuid, text), public.check_module_access(uuid, text), public.check_channel_access(uuid, text), public.workspace_owner_phone_verified(uuid) TO service_role');
    // (What a run that was cut off may have left.)
    await q('DELETE FROM public.workspaces WHERE slug = $1', [SLUG]);
    await q('DELETE FROM public.billing_plans WHERE slug = $1', [SLUG]);
    const owner = rt.workspaceAdmin.userId;
    await q(`INSERT INTO public.user_phone_verifications (user_id, phone_e164, phone_verified_at) VALUES ($1, '+989120000000', now()) ON CONFLICT (user_id) DO UPDATE SET phone_verified_at = now()`, [owner]);
    // A colleague, signed in on a browser of their own.
    const mail = `colleague-${colleague}@e2e.test`;
    await q('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [colleague, mail]);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'E2E Colleague')`, [colleague, mail]);
    await q('INSERT INTO public.user_credentials (user_id, email_verified_at) VALUES ($1, now())', [colleague]);
    await q(`INSERT INTO public.user_onboarding (user_id, tour_outcome) VALUES ($1, 'preexisting') ON CONFLICT (user_id) DO NOTHING`, [colleague]);
    await q(`INSERT INTO public.auth_sessions (user_id, email, token_hash, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')`, [colleague, mail, createHash('sha256').update(colleagueToken).digest('hex')]);
    await q(`INSERT INTO public.billing_plans (id, name, slug, entitlements, limits) VALUES ($1, 'Calls', $2, $3, '{"storage_mb": 100}')`, [plan, SLUG, EVERYTHING]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, SLUG, owner]);
    for (const [id, role] of [[owner, 'owner'], [colleague, 'agent']]) {
      await q('INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [ws, id, role]);
    }
    await q('INSERT INTO public.widget_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [ws]);
    await q(
      `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status) VALUES ($1, $2, 'active')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [ws, plan]);
    // The website the account registered: the call widget runs there.
    await q('INSERT INTO public.workspace_domains (workspace_id, domain, verified, is_primary) VALUES ($1, $2, true, true)', [ws, new URL(SITE).hostname]);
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
    // The media server and the call center, as the Super Admin and the owner turn them on.
    await admin('PUT', '/api/admin/calls/livekit', { enabled: true, api_key: media.key, api_secret: media.secret, rtc_url: media.http, ws_url: media.ws,
      egress_enabled: true, recording_storage: { vendor: 's3', bucket: 'calls', access_key: 'e2e', secret_key: 'e2e' } });
    await admin('PUT', '/api/admin/calls/rtc-endpoints', { rtc_url: media.http, ws_url: media.ws });
    await admin('PUT', '/api/admin/calls/control-plane', { enabled: true, primary_provider: 'livekit', voice_calls_enabled_global: true, video_calls_enabled_global: true, call_recording_enabled_global: true });
    await call('PUT', `/api/workspace-calls/${ws}/settings`, { call_recording_enabled: true, allow_recording: true });
    await admin('PUT', '/api/call-center/admin/platform', {
      call_center_enabled: true, voice_calls_enabled: true, video_calls_enabled: true, callback_requests_enabled: true, call_recording_enabled: true, call_transfer_enabled: true, ringback_enabled: false,
      widget_default_locale: side.main, widget_available_locales: [side.main], callback_min_form_seconds: 0,
    });
    await center({ enabled: true, voice_enabled: true, video_enabled: true, callback_enabled: true, pre_call_form_enabled: false, recording_consent_required: false, widget_template_id: side.callTemplate, widget_default_locale: side.main });
    await settings({ enabled: true, brand_name: 'Shop', chat_enabled: true });
    await presence('available');
  });

  test.afterAll(async () => {
    if (server && server.exitCode === null) {
      const gone = once(server, 'exit');
      server.kill('SIGTERM');
      const hard = setTimeout(() => server.kill('SIGKILL'), 5000);
      await gone;
      clearTimeout(hard);
    }
    await media?.stop();
    manifest?.close();
    build?.cleanup();
    if (!db) return;
    for (const sql of [
      'DROP FUNCTION IF EXISTS public.check_module_access(uuid, text), public.check_workspace_entitlement(uuid, text), public.workspace_owner_phone_verified(uuid)',
      `UPDATE public.widget_edition_settings SET visitor_languages = '{}', chat_templates = '{}'`,
      `UPDATE public.platform_settings SET region_mode = 'multi', active_locales = '{en}'`,
      `DELETE FROM public.app_runtime_config WHERE key IN ('livekit_config', 'call_control_plane', 'call_rtc_endpoints')`,
      'UPDATE public.platform_call_center_settings SET call_center_enabled = false, screen_share_enabled = false',
    ]) await q(sql).catch(() => undefined);
    await q('DELETE FROM public.workspaces WHERE id = $1', [ws]).catch(() => undefined);
    await q('DELETE FROM public.profiles WHERE id = $1', [colleague]).catch(() => undefined);
    await q('DELETE FROM auth.users WHERE id = $1', [colleague]).catch(() => undefined);
    await q('DELETE FROM public.billing_plans WHERE id = $1', [plan]).catch(() => undefined);
    await db.end();
  });

  /** A visitor's browser on the site, both widgets of the workspace on it. */
  async function visitor(browser: Browser, o: { width?: number; callWidget?: boolean } = {}) {
    const context = await browser.newContext({ viewport: { width: o.width ?? 1440, height: (o.width ?? 1440) < 500 ? 780 : 900 }, locale: side.locale, reducedMotion: 'reduce' });
    context.setDefaultTimeout(20_000);
    const urls = resolveWidgetUrls({ widget_loader_base_url: FILES, widget_asset_base_url: FILES, widget_public_base_url: FILES, widget_api_base_url: API });
    const chat = buildWidgetEmbedSnippet(urls, { variant: 'window', workspaceId: ws });
    const own = o.callWidget === false ? '' : `<script async src="${FILES}/call-widget/l.js" api-base="${API}" workspace-id="${ws}"></script>`;
    await context.addInitScript(keepWhatIsGiven);
    /** What the server said last to the two widgets. */
    const told: Record<string, string> = {};
    await context.route('**/*', async (r: Route) => {
      const url = new URL(r.request().url());
      if (url.origin === API) {
        // (A page that left meanwhile takes its request along.)
        const answer = await r.fetch({ url: `http://127.0.0.1:${PORT}${url.pathname}${url.search}` }).catch(() => null);
        const part = { '/api/widget/boot': 'config', '/api/widget/config': 'config', '/api/call-widget/bootstrap': 'bootstrap' }[url.pathname];
        if (answer && part) told[part] = await answer.text().catch(() => '');
        return (answer ? r.fulfill({ response: answer }) : r.abort()).catch(() => undefined);
      }
      if (url.origin === FILES) {
        const file = path.join(build.dist, url.pathname);
        if (!existsSync(file)) return r.fulfill({ status: 404, body: '' });
        return r.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: readFileSync(file) });
      }
      if (url.origin === media.http) return r.continue();
      if (url.origin !== SITE) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html lang="${side.main}" dir="${side.main === 'fa' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Site</title><link rel="icon" href="data:,">${chat}</head><body><h1>Shop</h1>${own}</body></html>` });
    });
    return { ...await tab(context), context, told };
  }
  /** One tab of it, on the site. */
  async function tab(context: BrowserContext) {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${SITE}/`);
    const chat = (selector: string): Locator => page.locator('gs-widget').locator(selector);
    const desk = (selector: string): Locator => page.locator('#call-center-widget-host').locator(selector);
    await chat('.launcher:not(.pending)').waitFor();
    return {
      page, errors, chat, desk,
      screen: (name: string) => desk(`.ccw-panel .scr.on[data-screen="${name}"]`),
      press: (kind: string) => chat(`[data-gs-calls]:not([hidden]) [data-calls-do="${kind}"]`),
      async openChat() {
        if (!await chat('.panel.visible').count()) {
          await chat('.launcher').press('Enter');
          await chat('.panel.visible').waitFor();
        }
        await chat('.home-root:not(.wy-skeleton), [data-msg-input]').first().waitFor();
        await page.evaluate(() => (window as unknown as { __gs_runtime: { _instance: { setTab(t: string): void } } }).__gs_runtime._instance.setTab('chat'));
        await chat('[data-msg-input]').waitFor();
      },
      asked: () => page.evaluate(() => (window as unknown as MediaPage).__given.asked),
      /** The screens the browser is still handing over. */
      captured: () => page.evaluate(() => (window as unknown as MediaPage).__given.screens.filter((t) => t.readyState === 'live').length),
      /** The browser's own "Stop sharing", as it tells the page. */
      nativeStop: () => page.evaluate(() => (window as unknown as MediaPage).__given.screens.forEach((t) => { if (t.readyState === 'live') { t.stop(); t.dispatchEvent(new Event('ended')); } })),
    };
  }
  type Tab = Awaited<ReturnType<typeof tab>>;
  const done = async (v: { context: BrowserContext; errors: string[] }) => {
    expect(v.errors).toEqual([]);
    await v.context.unrouteAll({ behavior: 'ignoreErrors' });
    await v.context.close();
  };
  async function chatSends(v: Tab, text: string) {
    await v.openChat();
    await v.chat('[data-msg-input]').fill(text);
    await v.chat('[data-msg-input]').press('Enter');
    await expect.poll(async () => (await q(
      'SELECT count(*)::int AS n FROM public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE c.workspace_id = $1 AND m.body = $2', [ws, text]))[0].n).toBe(1);
  }

  test('everything off: the chat, the call widget and their server say nothing of it, and the chat works', async ({ browser }) => {
    const v = await visitor(browser);
    await v.desk('.ccw-root').waitFor({ state: 'attached' });
    await v.openChat();
    const { config, bootstrap } = v.told;
    expect(config).toContain(ws);
    expect(config).not.toMatch(/"calls":|runtime-calls|runtime-share/);
    expect(bootstrap).toContain('"status":"ok"');
    expect(bootstrap).not.toMatch(/screen_share|share_script/);
    await chatSends(v, `off ${side.main}`);
    await expect(v.chat('[data-gs-calls]')).toHaveCount(0);
    expect(await v.asked()).toEqual([]);
    await done(v);
  });

  test('turned on: a call asked for in the chat is the call center\'s, one for all the visitor\'s tabs, in every look', async ({ browser }) => {
    await settings({ call_actions_enabled: true });
    const v = await visitor(browser);
    await v.openChat();
    for (const kind of ['voice', 'video', 'callback']) await expect(v.press(kind)).toHaveText(callx[kind]);
    await shot(v.page, 'row-1440');
    // To look costs nothing: no device was asked for, and no call is there.
    expect(await v.asked()).toEqual([]);
    expect(await calls()).toEqual([]);

    await v.press('voice').click();
    await v.screen('queue').waitFor();
    await expect(v.chat('.panel.visible')).toHaveCount(0);
    expect(await calls()).toMatchObject([{ entry_source: 'call_widget', call_type: 'audio', page_url: `${SITE}/` }]);

    // Another tab of the same visitor leads into that call, and makes no second one.
    const other = await tab(v.context);
    await other.openChat();
    await expect(other.press('resume')).toHaveText(callx.resume);
    await expect(other.press('voice')).toHaveCount(0);
    await other.press('resume').click();
    await other.screen('queue').waitFor();
    expect(await calls()).toHaveLength(1);
    // The keyboard follows into the call; and the chat goes on beside a call that waits.
    await expect.poll(() => other.page.evaluate(() => document.activeElement?.id)).toBe('call-center-widget-host');
    await chatSends(other, `beside ${side.main}`);
    // It is taken up there: the first tab knows it is open elsewhere.
    await other.desk('.ccw-panel [data-action="cancel"]:visible').click();
    await expect.poll(async () => (await calls())[0].state).toMatch(/^(cancelled|missed|ended|abandoned)$/);
    expect(other.errors).toEqual([]);
    await done(v);

    for (const template of side.templates.slice(1)) {
      await settings({ widget_template_id: template });
      const look = await visitor(browser, { width: 390 });
      await look.openChat();
      await expect(look.press('voice')).toBeVisible();
      await shot(look.page, `row-${template}-390`);
      await done(look);
    }
    await settings({ widget_template_id: side.templates[0] });
  });

  test('nobody to answer: the chat says so, and the callback asked for is the call center\'s', async ({ browser }) => {
    await settings({ call_actions_enabled: true });
    await presence('offline');
    const v = await visitor(browser, { width: 390 });
    await v.openChat();
    await expect(v.press('callback')).toBeVisible();
    await expect(v.press('voice')).toHaveCount(0);
    await expect(v.chat('[data-calls-say]')).toHaveText(callx.away);
    await v.press('callback').click();
    const form = v.screen('callback');
    await form.waitFor();
    await form.locator('[data-action="continue"]').click();
    await form.locator('input[type="tel"]').fill('+905551112233');
    await shot(v.page, 'callback-390');
    await form.locator('[data-action="submit"]').click();
    await v.screen('scheduled').waitFor();
    expect(await q('SELECT channel, status FROM public.callback_requests WHERE workspace_id = $1', [ws])).toMatchObject([{ channel: 'audio' }]);
    expect(await v.asked(), 'a callback needs no device').toEqual([]);
    await done(v);
    await presence('available');
  });

  test('no call widget on the page, or one that may not run on this site: the chat offers no call, and works', async ({ browser }) => {
    const without = await visitor(browser, { callWidget: false });
    await chatSends(without, `alone ${side.main}`);
    await expect(without.chat('[data-calls-do]')).toHaveCount(0);
    await done(without);

    await q(`UPDATE public.workspace_domains SET domain = 'elsewhere.test' WHERE workspace_id = $1`, [ws]);
    // (Another save of the owner's drops what the server remembers.)
    await center({ display_name: 'Shop' });
    try {
      const v = await visitor(browser);
      await chatSends(v, `elsewhere ${side.main}`);
      await expect(v.chat('[data-calls-do]')).toHaveCount(0);
      await done(v);
    } finally {
      await q('UPDATE public.workspace_domains SET domain = $2 WHERE workspace_id = $1', [ws, new URL(SITE).hostname]);
      await center({ display_name: 'Support' });
    }
  });

  // ── In a room of the real media server ──────────────────────────────────
  test.describe('in a real room', () => {
    test.skip(!REAL_MEDIA, 'needs LIVEKIT_REAL=1 and LIVEKIT_BIN (e2e/harness/livekitServer.ts)');

    /** One of the team's browsers on the panel. */
    async function panel(browser: Browser, token = rt.workspaceAdmin.token) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: side.locale });
      context.setDefaultTimeout(20_000);
      await context.addInitScript(keepWhatIsGiven);
      await context.addCookies([{ name: 'gs_session', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
      await context.route(`http://localhost:${rt.ports.proxy}/api/**`, async (r) => {
        const to = new URL(r.request().url());
        // (A page that left meanwhile takes its request along.)
        const answer = await r.fetch({ url: `http://127.0.0.1:${PORT}${to.pathname}${to.search}`, headers: { ...r.request().headers(), cookie: `gs_session=${token}` } }).catch(() => null);
        await (answer ? r.fulfill({ response: answer }) : r.abort()).catch(() => undefined);
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      return {
        page, context, errors,
        go: (to: string) => page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/${to}`, { waitUntil: 'domcontentloaded' }),
        share: (what: string) => page.locator(`[data-screen-share-${what}]`).first(),
        async answers() { await page.getByRole('button', { name: words.callCenter.desk.answer }).first().click(); },
        captured: () => page.evaluate(() => (window as unknown as MediaPage).__given.screens.filter((t) => t.readyState === 'live').length),
        asked: () => page.evaluate(() => (window as unknown as MediaPage).__given.asked),
      };
    }
    type Panel = Awaited<ReturnType<typeof panel>>;
    /** The newest call: its room, and what its row says of a screen. */
    const theCall = async () => (await q('SELECT id, state, provider_room_id AS room, screen_share, recording_state FROM public.call_sessions WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1', [ws]))[0] as Row & { id: string; room: string; screen_share: Row | null };
    const inRoom = async () => {
      const seats = await media.seats((await theCall()).room);
      return { visitor: seats.find((s) => s.identity.startsWith('visitor')), team: seats.filter((s) => !s.identity.startsWith('visitor')), all: seats };
    };
    const SCREEN = 'SCREEN_SHARE';
    /** Nobody shows: not in the room, not by right, not in the call's row. */
    async function nobodyShows() {
      await expect.poll(async () => {
        const { all } = await inRoom();
        return { shown: all.filter((s) => s.sources.includes(SCREEN)).length, may: all.filter((s) => s.canPublish.includes(SCREEN) || !s.canPublish.length).length, row: (await theCall()).screen_share };
      }, { timeout: 15_000 }).toEqual({ shown: 0, may: 0, row: null });
    }
    /** A picture that moves: one still frame is no screen. */
    async function plays(video: Locator) {
      await expect.poll(() => video.evaluate((el) => (el as HTMLVideoElement).videoWidth), { timeout: 15_000 }).toBeGreaterThan(0);
      const at = await video.evaluate((el) => (el as HTMLVideoElement).currentTime);
      await expect.poll(() => video.evaluate((el) => (el as HTMLVideoElement).currentTime)).toBeGreaterThan(at);
    }
    const ends = async () => (await q(`SELECT payload->>'reason' AS reason FROM public.call_events WHERE call_session_id = $1 AND event_type = 'screen_share_stopped' ORDER BY created_at`, [(await theCall()).id])).map((r) => r.reason);
    const showsScreen = async (v: Tab, on = v.desk) => {
      const before = (await v.asked()).filter((a) => a.kind === 'screen').length;
      expect(await v.captured()).toBe(0);
      await on('[data-share-start]').first().click();
      await expect(on('[data-gs-share]')).toHaveAttribute('data-mine', 'live');
      const asked = (await v.asked()).filter((a) => a.kind === 'screen');
      expect(asked).toHaveLength(before + 1);
      expect(asked.at(-1)).toEqual({ kind: 'screen', pressed: true });
    };
    /** Visitor and operator in one call of the call center, begun in the chat. */
    async function together(browser: Browser, kind: 'voice' | 'video', o: { width?: number } = {}) {
      const v = await visitor(browser, o);
      await v.openChat();
      await v.press(kind).click();
      await v.screen('queue').waitFor();
      const op = await panel(browser);
      await op.go('call-center/queue');
      await op.answers();
      await expect(v.desk('[data-share-start]')).toBeVisible();
      await expect(op.share('start')).toBeVisible();
      return { v, op };
    }
    const leave = async (...all: Array<{ context: BrowserContext; errors: string[] }>) => { for (const one of all) await done(one); };

    test.beforeAll(async () => {
      await admin('PUT', '/api/call-center/admin/platform', { screen_share_enabled: true });
      await settings({ call_actions_enabled: true, call_screen_share_enabled: true });
    });

    test('a call of the call center: each side shows, one at a time, and only while it may', async ({ browser }) => {
      test.setTimeout(240_000);
      const { v, op } = await together(browser, 'voice');
      // Microphones are in the room, and nobody may publish a screen before asking.
      await expect.poll(async () => { const { visitor: one, team } = await inRoom(); return [one?.sources, one?.canPublish, team.map((s) => s.sources), team.map((s) => s.canPublish)]; })
        .toEqual([['MICROPHONE'], ['CAMERA', 'MICROPHONE'], [['MICROPHONE']], [['CAMERA', 'MICROPHONE']]]);
      const { id } = await theCall();
      for (const page of [v, op]) expect((await page.asked()).every((a) => a.kind === 'devices' && a.pressed)).toBe(true);

      // The visitor's, seen by the operator as it plays.
      await showsScreen(v);
      await plays(op.page.locator('[data-screen-share-view="visitor"] video'));
      expect((await inRoom()).visitor).toMatchObject({ sources: ['MICROPHONE', SCREEN] });
      expect((await theCall()).screen_share).toMatchObject({ side: 'visitor' });
      await expect(v.desk('[data-gs-share-bar]')).toHaveAttribute('data-mode', 'live');
      await shot(v.page, 'visitor-shows-1440');
      await shot(op.page, 'operator-sees-1440');
      // While it is shown the call cannot be recorded, and the operator cannot show theirs.
      await center({ recording_enabled: true });
      expect(await ask('POST', `/api/call-center/calls/${id}/recording/start?workspaceId=${ws}`, {})).toMatchObject({ status: 409, body: { error: 'screen_share_active' } });
      await center({ recording_enabled: false });
      expect(await ask('POST', `/api/calls/${id}/screen-share`, { sid: 'PA_other' })).toMatchObject({ status: 409 });
      await expect(op.share('start')).toHaveAttribute('aria-disabled', 'true');
      expect((await inRoom()).team[0].canPublish).not.toContain(SCREEN);

      // Stop, then the browser's own stop: nothing is captured, sent or allowed after either.
      await v.desk('[data-share-stop]').first().click();
      await nobodyShows();
      expect(await v.captured()).toBe(0);
      await showsScreen(v);
      await v.nativeStop();
      await expect(v.desk('[data-gs-share]')).toHaveAttribute('data-mine', 'off');
      await nobodyShows();
      expect(await ends()).toEqual(['stopped', 'source_ended']);

      // The operator asks: the question alone captures nothing.
      await op.share('ask').click();
      await expect(v.desk('[data-gs-share-bar]')).toHaveAttribute('data-mode', 'asked');
      await v.page.waitForTimeout(500);
      expect(await v.captured()).toBe(0);
      expect((await theCall()).screen_share).toBeNull();
      await shot(v.page, 'visitor-asked-1440');
      await v.desk('[data-share-accept]').click();
      await expect(v.desk('[data-gs-share]')).toHaveAttribute('data-mine', 'live');
      // The operator ends it, and a page that does not listen any more is taken off by the media server all the same.
      await v.page.evaluate(() => {
        const room = (window as unknown as { CallCenterWidget: { lkRoom: { removeAllListeners(e: string): void; localParticipant: { removeAllListeners(e: string): void; hasPermissionsToPublish: unknown } } } }).CallCenterWidget.lkRoom;
        room.removeAllListeners('participantPermissionsChanged');
        room.removeAllListeners('localTrackUnpublished');
        room.localParticipant.hasPermissionsToPublish = () => true;
      });
      await op.share('end').click();
      await expect(op.page.locator('[data-screen-share-view]')).toHaveCount(0);
      await nobodyShows();

      // The operator's, seen by the visitor; the visitor's page may not add its own, whatever it tries.
      await expect(op.share('start')).not.toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 });
      await op.share('start').click();
      await expect(op.page.locator('[data-screen-share-live]')).toBeVisible();
      expect((await op.asked()).filter((a) => a.kind === 'screen')).toEqual([{ kind: 'screen', pressed: true }]);
      await plays(v.desk('[data-share-shown] video'));
      await shot(v.page, 'visitor-sees-1440');
      await shot(op.page, 'operator-shows-1440');
      const tried = await v.page.evaluate(async () => {
        const lk = (window as unknown as { CallCenterWidget: { lkRoom: { localParticipant: { publishTrack(t: MediaStreamTrack, o: unknown): Promise<unknown> } } } }).CallCenterWidget.lkRoom;
        const canvas = document.createElement('canvas');
        canvas.getContext('2d')!.fillRect(0, 0, 9, 9);
        return lk.localParticipant.publishTrack(canvas.captureStream(5).getVideoTracks()[0], { source: 'screen_share' }).then(() => 'published', () => 'refused');
      });
      expect(tried).toBe('refused');
      expect((await inRoom()).visitor!.sources).toEqual(['MICROPHONE']);
      await op.share('stop').click();
      await nobodyShows();
      expect(await op.captured()).toBe(0);
      await leave(v, op);
    });

    test('recorded, cut off, or taken up in another tab: a screen ends there, and never comes back by itself', async ({ browser }) => {
      test.setTimeout(240_000);
      const { v, op } = await together(browser, 'video');
      const { id } = await theCall();
      // Camera and microphone of both sides go out beside the rights a screen needs.
      await expect.poll(async () => (await inRoom()).all.map((s) => s.sources.filter((one) => one === 'CAMERA' || one === 'MICROPHONE'))).toContainEqual(['CAMERA', 'MICROPHONE']);

      // A recorded call shows none.
      await q(`UPDATE public.call_sessions SET recording_state = 'recording' WHERE id = $1`, [id]);
      const before = (await v.asked()).length;
      await v.desk('[data-share-start]').first().click();
      await expect(v.desk('[data-gs-share]')).toContainText(callx.call_recording, { timeout: 15_000 });
      expect(await v.captured()).toBe(0);
      await nobodyShows();
      expect((await v.asked()).length - before).toBeLessThanOrEqual(1);
      // Stopped: the room tells every page at once, while the recording is still being saved. So it is still no, and nobody has to do anything for its end.
      await q(`UPDATE public.call_sessions SET recording_state = 'finalizing' WHERE id = $1`, [id]);
      await v.page.evaluate(() => { (window as unknown as { CallCenterWidget: { lkRoom: { emit(e: string, on: boolean): void } } }).CallCenterWidget.lkRoom.emit('recordingStatusChanged', false); });
      await v.page.waitForTimeout(1500);
      await expect(v.desk('[data-share-start]')).toHaveAttribute('aria-disabled', 'true');
      await expect(v.desk('[data-gs-share]')).toContainText(callx.call_recording);
      await q(`UPDATE public.call_sessions SET recording_state = 'available' WHERE id = $1`, [id]);
      await expect(v.desk('[data-share-start]')).not.toHaveAttribute('aria-disabled', 'true', { timeout: 45_000 });

      // The connection is lost and made anew while a screen is shown.
      await showsScreen(v);
      await v.page.evaluate(() => { void (window as unknown as { CallCenterWidget: { lkRoom: { simulateScenario(s: string): Promise<void> } } }).CallCenterWidget.lkRoom.simulateScenario('full-reconnect'); });
      await expect.poll(() => v.captured()).toBe(0);
      await expect.poll(async () => (await inRoom()).visitor?.sources.includes('MICROPHONE'), { timeout: 20_000 }).toBe(true);
      await nobodyShows();
      await v.page.waitForTimeout(1500);
      expect(await v.captured()).toBe(0);
      await nobodyShows();
      expect(await ends()).toEqual(['interrupted']);

      // Another tab takes the call up: what this one showed is gone, and the new one shows nothing.
      await showsScreen(v);
      const other = await tab(v.context);
      await other.openChat();
      await other.press('resume').click();
      await expect(other.desk('[data-share-start]')).toBeVisible();
      await expect.poll(() => v.captured()).toBe(0);
      await nobodyShows();
      expect(await other.captured()).toBe(0);
      expect(await ends()).toHaveLength(2);

      // The tab is closed while it shows: the room and the call are clean.
      await showsScreen(other);
      expect(other.errors).toEqual([]);
      await other.page.close();
      await nobodyShows();
      expect(await ends()).toHaveLength(3);
      await leave(v, op);
    });

    test('handed to a colleague, who is then taken out of the team: the screen of each ends with it', async ({ browser }) => {
      test.setTimeout(240_000);
      await presence('available', colleagueToken);
      const { v, op } = await together(browser, 'voice');
      const { id } = await theCall();
      await op.share('start').click();
      await plays(v.desk('[data-share-shown] video'));
      await call('POST', `/api/call-center/calls/${id}/transfer?workspaceId=${ws}`, { to_agent_id: colleague });
      await nobodyShows();
      await expect.poll(() => op.captured()).toBe(0);
      expect(await ends()).toEqual(['handed_over']);

      const mate = await panel(browser, colleagueToken);
      await mate.go('call-center/queue');
      await mate.answers();
      await expect(mate.share('start')).toBeVisible();
      await expect(mate.share('start')).not.toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 });
      await mate.share('start').click();
      await plays(v.desk('[data-share-shown] video'));
      const member = (await q('SELECT id FROM public.workspace_members WHERE workspace_id = $1 AND user_id = $2', [ws, colleague]))[0].id;
      await call('DELETE', `/api/workspace-members/${member}?workspaceId=${ws}`);
      await nobodyShows();
      await expect.poll(() => mate.captured()).toBe(0);
      expect(await ends()).toEqual(['handed_over', 'left']);
      expect(await ask('POST', `/api/calls/${id}/screen-share`, { sid: 'PA_x' }, colleagueToken)).toMatchObject({ status: 403 });
      // The visitor is still in their call.
      expect((await inRoom()).visitor?.sources).toContain('MICROPHONE');
      await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'agent') ON CONFLICT DO NOTHING`, [ws, colleague]);
      await leave(v, op, mate);
    });

    test('a call of the chat itself: the operator invites from the Inbox, both show, and the chat goes on', async ({ browser }) => {
      test.setTimeout(240_000);
      const v = await visitor(browser, { callWidget: false });
      await chatSends(v, `invite ${side.main}`);
      const conversation = (await q('SELECT id FROM public.conversations WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1', [ws]))[0].id as string;
      const op = await panel(browser);
      await op.go(`inbox?c=${conversation}`);
      await op.page.getByRole('button', { name: words.inbox['callInvite.videoAria'] }).first().click();
      await op.page.getByRole('dialog').getByRole('button', { name: words.inbox['callInvite.dialogConfirmVideo'] }).click();
      await v.chat('[data-ci-action="join"]').click({ timeout: 40_000 });
      await v.chat('[data-call-host] [data-call-surface][data-phase="connected"]').waitFor({ timeout: 40_000 });
      await expect.poll(async () => (await inRoom()).all.map((s) => s.sources), { timeout: 20_000 }).toEqual([['CAMERA', 'MICROPHONE'], ['CAMERA', 'MICROPHONE']]);
      await expect(op.share('start')).toBeVisible();

      await showsScreen(v, v.chat);
      await plays(op.page.locator('[data-screen-share-view="visitor"] video').first());
      await shot(v.page, 'chat-visitor-shows-1440');
      await shot(op.page, 'inbox-operator-sees-1440');
      await v.chat('[data-share-stop]').first().click();
      await nobodyShows();
      await expect(op.share('start')).not.toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 });
      await op.share('start').click();
      await plays(v.chat('[data-share-shown] video'));
      await shot(v.page, 'chat-visitor-sees-1440');
      await shot(op.page, 'inbox-operator-shows-1440');
      await op.page.locator('[data-screen-share-live] [data-screen-share-stop]').click();
      await nobodyShows();
      await v.chat('[data-call-action="hangup"]').first().click();
      await expect.poll(async () => (await theCall()).state).toMatch(/^(ended|completed)$/);
      await done(op);
      await done(v);
    });

    test('a colleague call: microphone and camera as before, and no screen by any way', async ({ browser }) => {
      await presence('available', colleagueToken);
      // (The two are free: the calls of the tests above, left by closing the page, are over.)
      await q(`UPDATE public.call_sessions SET state = 'ended', ended_at = now() WHERE workspace_id = $1 AND ended_at IS NULL`, [ws]);
      const placed = await call('POST', '/api/team-calls', { workspace_id: ws, callee_id: colleague, channel: 'video' });
      const id = (placed.call as { id: string }).id;
      const accepted = await call('POST', `/api/team-calls/${id}/accept`, {}, colleagueToken);
      expect(JSON.stringify([placed, accepted])).not.toContain('screen_share');
      const ticket = await call('POST', `/api/team-calls/${id}/token`, {}, colleagueToken);
      expect(JSON.stringify(ticket)).not.toMatch(/screen/);
      const token = ticket.token as string;
      const v = await visitor(browser, { callWidget: false });
      const { ['vendor/livekit-client.umd.min.js']: sdk } = JSON.parse(readFileSync(path.join(build.dist, 'widget/widget-manifest.json'), 'utf8')) as Record<string, string>;
      await v.page.addScriptTag({ url: `${FILES}/widget/${sdk}` });
      type Mate = { connect(u: string, t: string): Promise<void>; localParticipant: { enableCameraAndMicrophone(): Promise<void>; hasPermissionsToPublish: unknown; publishTrack(t: MediaStreamTrack, o: unknown): Promise<unknown> } };
      await v.page.evaluate(async ({ url, token }) => {
        const w = window as unknown as { LivekitClient: { Room: new () => Mate }; __mate: Mate };
        w.__mate = new w.LivekitClient.Room();
        await w.__mate.connect(url, token);
        await w.__mate.localParticipant.enableCameraAndMicrophone();
      }, { url: media.ws, token });
      const both = async () => expect.poll(async () => (await inRoom()).all.map(({ sources, canPublish }) => ({ sources, canPublish })), { timeout: 20_000 })
        .toEqual([{ sources: ['CAMERA', 'MICROPHONE'], canPublish: ['CAMERA', 'MICROPHONE'] }]);
      await both();
      const tried = await v.page.evaluate(async () => {
        const me = (window as unknown as { __mate: Mate }).__mate.localParticipant;
        me.hasPermissionsToPublish = () => true;
        const canvas = document.createElement('canvas');
        canvas.getContext('2d')!.fillRect(0, 0, 9, 9);
        return me.publishTrack(canvas.captureStream(5).getVideoTracks()[0], { source: 'screen_share' }).then(() => 'published', () => 'refused');
      });
      expect(tried).toBe('refused');
      await both();
      expect(await ask('GET', `/api/calls/${id}/screen-share`)).toMatchObject({ status: 404 });
      await done(v);
    });
  });
});
