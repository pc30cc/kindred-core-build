/**
 * The AI answering in every supported visitor language, on the real stack
 * (E2E_FULL_STACK=1: e2e/harness/setupFullStack.ts; docs/visitor-widget/
 * P2E.md): the owner turns it on in the built panel, a German visitor writes
 * in the shipped widget, and the real server, search, billing and rules do the
 * rest. The knowledge is in the workspace's own language only: the answer is
 * in German with the price and the link as the article has them (a wrong price
 * never leaves the server), and a German request for a person is handed over
 * with a German line. Then all six templates, in Arabic and German: the
 * greeting, the answer and the hand-over in the visitor's language, the last
 * one while the reading of the message fails. And the Super Admin's side: the
 * switch of the reply e-mail and its German text. Both editions.
 *
 * This file runs a server of its own, with its own AI Runtime. Stubbed: the
 * AI provider (e2e/harness/fakeAiRuntime.ts: what a message says, and the
 * German answer, put together from the sources the server sent; it makes no
 * embeddings, so knowledge is found by its words) and the visitor's site.
 */
import { test, expect, type Browser, type BrowserContext, type Page, type Route } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { Pool } from 'pg';
import { aiAnswerLanguagesEn, aiAnswerLanguagesFa } from '../src/i18n/aiAnswerLanguages';
import { visitorLanguagesEn, visitorLanguagesFa } from '../src/i18n/visitorLanguages';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '../src/lib/widgetEmbed';
import { isAgentReply, startFakeAiRuntime, understandingAsked, type FakeAiRuntime } from './harness/fakeAiRuntime';
import { API, buildWidgets, FILES, SITE, wordsOf, type LanguageBuild } from './harness/languageWidget';

const ROOT = process.cwd();
const DSN = (process.env.E2E_PG_SUPERUSER_DSN || 'postgres://app_test:app_test@127.0.0.1:5432/postgres')
  .replace(/\/[^/]*$/, `/${process.env.E2E_DB_NAME || 'gv_e2e_stack'}`);
const PORT = Number(process.env.E2E_ANSWERS_PORT || 24183);
const MANIFEST_PORT = PORT + 1;
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const MODEL = 'model-one';
const SLUG = 'answers-e2e';
const LINK = 'https://shop.example/express?from=help';
const PRICE = '€19.90';

interface Runtime {
  ports: { gateway: number; proxy: number };
  superAdmin: { token: string };
  workspaceAdmin: { userId: string; token: string };
  serviceRoleKey: string;
  anonKey: string;
}
type Row = Record<string, unknown>;

const QUESTION = 'Was kostet der Expressversand und wie lange dauert er?';
const PERSON = 'Ich möchte bitte mit einem echten Menschen aus Ihrem Team reden.';
/** The same talk in the two directions, for the six templates. */
const TALK = {
  de: { locale: 'de-DE', dir: 'ltr', question: QUESTION, answer: (price: string) => `Der Expressversand kostet ${price} pro Bestellung und dauert einen Werktag. Alle Einzelheiten finden Sie hier: ${LINK}`, person: PERSON },
  ar: { locale: 'ar-EG', dir: 'rtl', question: 'كم تكلفة الشحن السريع وكم يستغرق من الوقت؟', answer: (price: string) => `تكلفة الشحن السريع هي ${price} لكل طلب، ويستغرق يوم عمل واحدًا. التفاصيل هنا: ${LINK}`, person: 'أريد التحدث مع شخص حقيقي من فريقكم من فضلك' },
} as const;

for (const side of [
  {
    edition: 'international', build: 'respok', region: 'multi', active: ['en', 'tr'], main: 'en', offered: ['en', 'de', 'tr', 'ar'], template: 't2-intl', words: aiAnswerLanguagesEn, admin: visitorLanguagesEn.admin.mail,
    looks: [['intl', 'de'], ['t1-intl', 'ar'], ['t2-intl', 'ar']],
    own: {
      title: 'Express delivery', excerpt: 'Cost and time', content: `<h2>Cost</h2><p>Express delivery costs ${PRICE} per order and takes one working day. Details: <a href="${LINK}">${LINK}</a></p>`,
      search: 'express delivery cost time', handoff: 'One moment, a colleague of ours takes over.',
    },
  },
  {
    edition: 'iran', build: 'iran', region: 'iran', active: ['fa'], main: 'fa', offered: ['fa', 'en', 'de', 'ar'], template: 't2', words: aiAnswerLanguagesFa, admin: visitorLanguagesFa.admin.mail,
    looks: [['default', 'ar'], ['t1', 'de'], ['t2', 'ar']],
    own: {
      title: 'ارسال فوری', excerpt: 'هزینه و زمان', content: `<h2>هزینه</h2><p>هزینه‌ی ارسال فوری ${PRICE} برای هر سفارش است و یک روز کاری طول می‌کشد. جزئیات: <a href="${LINK}">${LINK}</a></p>`,
      search: 'هزینه ارسال فوری', handoff: 'یک لحظه، همکار ما ادامه می‌دهد.',
    },
  },
] as const) test.describe(`answers in every visitor language (real stack), ${side.edition}`, () => {
  const { words, own } = side;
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
    await q(`INSERT INTO public.billing_plans (id, name, slug, entitlements, limits) VALUES ($1, 'Answers', $2, $3, '{"storage_mb": 100}')`,
      [plan, SLUG, {
        chat: true, chat_widget: true, visitor_tracking: true, widget_appearance: true, knowledge_base: true, help_center: true, ai_assistant: true, ai_multilingual_answers: true, widget_visitor_languages: true, visitor_mail_languages: true,
      }]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, SLUG, person]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, person]);
    await q('INSERT INTO public.widget_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [ws]);
    await q(
      `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status) VALUES ($1, $2, 'active')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [ws, plan]);
    await q(
      `INSERT INTO public.knowledge_base_articles (workspace_id, slug, title, excerpt, content, locale, status, visible_in_widget, used_by_ai)
       VALUES ($1, 'express', $2, $3, $4, $5, 'published', true, true)`, [ws, own.title, own.excerpt, own.content, side.main]);
    await q(
      `INSERT INTO public.ai_agent_settings (workspace_id, enabled, mode, ai_intro_enabled, handoff_message_localized) VALUES ($1, true, 'auto_reply_always', false, $2)
       ON CONFLICT (workspace_id) DO UPDATE SET enabled = true, mode = 'auto_reply_always', ai_intro_enabled = false, handoff_message_localized = EXCLUDED.handoff_message_localized`,
      [ws, { [side.main]: own.handoff }]);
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
    await q(`SELECT public.ai_grant_allowance($1, 1000000, 'c-answers', 'plan', now() + interval '1 day', $2)`, [ws, `grant:${randomUUID()}`]);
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
    await admin('PATCH', `/api/widget-settings/${ws}`, { enabled: true, brand_name: 'Shop', kb_enabled: true, widget_template_id: side.template }, rt.workspaceAdmin.token);
    owner = await panel(browser);
  });

  test.afterAll(async () => {
    await owner?.context.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined);
    await owner?.context.close().catch(() => undefined);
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

  /** The built panel (the owner's, or the Super Admin's), answered by this file's own server. */
  async function panel(browser: Browser, token = rt.workspaceAdmin.token) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: side.main === 'fa' ? 'fa-IR' : 'en-US' });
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
    await page.goto(`${SITE}/`);
    await page.locator('gs-widget .launcher:not(.pending)').waitFor();
    await page.locator('gs-widget .launcher').press('Enter');
    await page.locator('gs-widget .panel.visible').waitFor();
    await page.locator('gs-widget .home-root:not(.wy-skeleton)').waitFor();
    await page.evaluate(() => (window as unknown as { __gs_runtime: { _instance: { setTab(t: string): void } } }).__gs_runtime._instance.setTab('chat'));
    const input = page.locator('gs-widget [data-msg-input]');
    /** This visitor's own conversation, once the server has told their page. */
    const conversation = () => /"conversation_id":"([0-9a-f-]{36})"/.exec(heard.join('\n'))?.[1];
    return {
      page, context, errors, heard,
      panel: page.locator('gs-widget .panel'),
      sees: (text: string) => page.locator('gs-widget .msg-row').getByText(text),
      async says(text: string) {
        await expect(input).toBeEnabled();
        await input.fill(text);
        await input.press('Enter');
        await expect.poll(async () => (conversation() ? await q('SELECT 1 FROM public.conversation_messages WHERE conversation_id = $1 AND body = $2', [conversation(), text]) : []).length).toBe(1);
      },
      conversation,
    };
  }

  /** SHOTS_DIR: pictures for the eye. Always: nothing of the page is wider than the screen, at each width. */
  async function seen(name: string, page = owner.page, part = '[data-answer-languages]') {
    const dir = process.env.SHOTS_DIR;
    if (dir) mkdirSync(dir, { recursive: true });
    const before = page.viewportSize()!;
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: width > 500 ? 900 : 780 });
      await page.waitForTimeout(300);
      await expect.poll(() => page.evaluate((selector) => {
        const roots = document.querySelectorAll(selector);
        return [...roots].flatMap((root) => [root, ...root.querySelectorAll('button, label, p, a, span')])
          .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 1 && (r.left < -1 || r.right > innerWidth + 1); })
          .map((el) => (el.textContent ?? '').slice(0, 40));
      }, part), `${name} at ${width}px`).toEqual([]);
      for (const edge of ['start', 'end'] as const) {
        await page.locator(part).first().evaluate((el, block) => el.scrollIntoView({ block }), edge);
        if (dir) await page.screenshot({ path: path.join(dir, `${side.edition}-${name}-${width}-${edge}.png`) });
      }
    }
    await page.setViewportSize(before);
  }

  const card = () => owner.page.locator('[data-answer-languages]');
  const saved = async () => (await q('SELECT multilingual_answers, answer_languages FROM public.ai_agent_settings WHERE workspace_id = $1', [ws]))[0];
  /** What the visitor's conversations hold beyond their own messages. */
  const said = async () => (await q(
    `SELECT m.sender_type, m.body FROM public.conversation_messages m JOIN public.conversations c ON c.id = m.conversation_id
     WHERE c.workspace_id = $1 AND m.sender_type <> 'contact' ORDER BY m.created_at`, [ws]));

  test('the owner turns it on in the panel, for German', async () => {
    await owner.page.goto(`http://localhost:${rt.ports.proxy}/${SLUG}/ai-agent/behavior`, { waitUntil: 'domcontentloaded' });
    await card().waitFor({ timeout: 45_000 });
    await expect(card()).toHaveAttribute('data-answer-languages', 'edit');
    expect(await saved()).toEqual({ multilingual_answers: false, answer_languages: null });
    await card().scrollIntoViewIfNeeded();
    await card().getByRole('switch', { name: words.switch }).click();
    await card().getByRole('radio', { name: words.some }).click();
    await card().locator('[data-answer-language="ar"]').click();
    await expect(card().locator('[data-answer-language="de"]').getByRole('checkbox')).toBeChecked();
    // The workspace's own languages stay on, whatever is chosen.
    await expect(card().locator(`[data-answer-language="${side.main}"]`).getByRole('checkbox')).toBeDisabled();
    await seen('card');
    await card().getByRole('button', { name: words.save }).click();
    await expect.poll(saved).toEqual({ multilingual_answers: true, answer_languages: side.edition === 'iran' ? ['en', 'de'] : ['de'] });
    await expect(card().getByRole('button', { name: words.save })).toBeDisabled();
    await owner.page.reload({ waitUntil: 'domcontentloaded' });
    await expect(card().getByRole('switch', { name: words.switch })).toBeChecked({ timeout: 45_000 });
    expect(owner.errors).toEqual([]);
  });

  test('a German question is answered in German from the workspace’s own article, its price and link exact', async ({ browser }) => {
    const inGerman = TALK.de.answer;
    let answers = 0;
    ai.agent({
      understand: ({ text, knowledge_languages }) => (text === QUESTION
        ? { language: 'de', english: 'What does express delivery cost and how long does it take?', search: Object.fromEntries(knowledge_languages.map((l) => [l, l === side.main ? own.search : 'express delivery cost'])) }
        : { language: 'de', english: 'I would like to talk to a real person from your team, please.', search: {} }),
      // Its first try gets the price wrong; without the article in its sources it has no answer.
      reply: (request) => {
        answers += 1;
        const found = `${request.prompt}`.includes(PRICE) && `${request.prompt}`.includes(LINK);
        return `${found ? inGerman(answers === 1 ? '€24.90' : PRICE) : 'Dazu liegt mir leider nichts vor.'}\n<ai_control>{"resolution_status":"resolved","reply_language":"de","no_confirmed_answer":${!found}}</ai_control>`;
      },
    });
    german = await visitor(browser, 'de-DE');
    await expect(german.panel).toHaveAttribute('lang', 'de');
    await german.says(QUESTION);
    await expect(german.sees('Der Expressversand kostet')).toHaveCount(1, { timeout: 60_000 });
    const [{ body }] = await said();
    expect(body, log.slice(-3000)).toBe(inGerman(PRICE));
    const drawn = german.sees('Der Expressversand kostet');
    await expect(drawn).toContainText(PRICE);
    await expect(german.page.locator(`gs-widget .msg-row a[href="${LINK}"]`)).toHaveCount(1);
    // One reading of the message, the answer, and the answer again; the wrong price is nowhere the visitor can see.
    expect(ai.calls.filter((c) => understandingAsked(c.request)).map((c) => understandingAsked(c.request)!.text)).toEqual([QUESTION]);
    expect(ai.calls.filter((c) => isAgentReply(c.request))).toHaveLength(2);
    const heard = german.heard.join('\n');
    // The wrong price with its sign: the bare number also turns up in a timestamp's seconds (…:24.901733).
    for (const inner of ['€24.90', 'ai_control', 'What does express delivery']) expect(heard).not.toContain(inner);
    // All of it is one paid turn.
    await expect.poll(async () => (await q(`SELECT status FROM public.ai_runs WHERE workspace_id = $1`, [ws])).map((r) => r.status)).toEqual(['SETTLED']);
    await shot('visitor-answer');
    expect(german.errors).toEqual([]);
  });

  test('asked in German for a person, it hands over in German', async () => {
    const answered = ai.calls.filter((c) => isAgentReply(c.request)).length;
    await german!.says(PERSON);
    const conversation = async () => (await q('SELECT metadata FROM public.conversations WHERE workspace_id = $1', [ws])).map((c) => c.metadata as Row);
    await expect.poll(async () => (await conversation())[0].ai_handoff_requested, { timeout: 60_000, message: 'handed over' }).toBe(true);
    expect((await conversation())[0].ai_state).toBe('needs_human');
    const lines = async () => (await said()).filter((m) => m.sender_type === 'ai').map((m) => String(m.body));
    await expect.poll(async () => (await lines()).length).toBe(2);
    const line = (await lines())[1];
    // One of the pack's own lines: the owner's is in another language, and nobody translated it.
    expect(Object.values(wordsOf('de', 'ai')), line).toContain(line);
    await expect(german!.sees(line)).toHaveCount(1, { timeout: 30_000 });
    expect(german!.heard.join('\n')).not.toContain(own.handoff);
    await expect(german!.panel).not.toContainText('Your message is in the support queue');
    // A rule's own words: no answer was written by the model for it.
    expect(ai.calls.filter((c) => isAgentReply(c.request))).toHaveLength(answered);
    await shot('visitor-handover');
    expect(german!.errors).toEqual([]);
  });

  test('all six templates: the greeting, the answer and the hand-over in the visitor’s language', async ({ browser }) => {
    // Every published language now, those the platform publishes later included; and the assistant greets.
    await admin('PUT', '/api/ai-agent/answer-languages', { workspaceId: ws, enabled: true, languages: null }, rt.workspaceAdmin.token);
    await admin('PUT', '/api/ai-agent/settings', { workspaceId: ws, ai_intro_enabled: true }, rt.workspaceAdmin.token);
    ai.agent({
      // A request for a person: the reading fails, and the phrase itself is enough.
      understand: ({ text, knowledge_languages }) => {
        const asked = (['de', 'ar'] as const).find((l) => TALK[l].question === text);
        return asked
          ? { language: asked, english: 'What does express delivery cost and how long does it take?', search: Object.fromEntries(knowledge_languages.map((l) => [l, l === side.main ? own.search : 'express delivery cost'])) }
          : null;
      },
      reply: (request) => {
        const language = `${request.prompt}`.includes(TALK.ar.question) ? 'ar' : 'de';
        const found = `${request.prompt}`.includes(PRICE) && `${request.prompt}`.includes(LINK);
        return `${TALK[language].answer(found ? PRICE : '€0')}\n<ai_control>{"resolution_status":"resolved","reply_language":"${language}"}</ai_control>`;
      },
    });
    // The template belongs to the workspace: one page after the other is opened in its own, then they talk side by side.
    const guests: { template: string; language: 'de' | 'ar'; guest: Awaited<ReturnType<typeof visitor>>; greeted: string }[] = [];
    try {
      for (const [template, language] of side.looks) {
        await admin('PATCH', `/api/widget-settings/${ws}`, { widget_template_id: template }, rt.workspaceAdmin.token);
        const guest = await visitor(browser, TALK[language].locale);
        await expect(guest.panel).toHaveAttribute('lang', language);
        expect(guest.heard.join('\n')).toContain(`"templateId":"${template}"`);
        // The greeting comes before the visitor writes, and is kept as they read it.
        const hello = guest.page.locator('gs-widget .msg-row').first();
        await expect(hello).toBeVisible({ timeout: 30_000 });
        guests.push({ template, language, guest, greeted: await hello.innerText() });
      }
      await Promise.all(guests.map(async ({ template, language, guest, greeted }) => {
        const talk = TALK[language];
        // One of the pack's own lines, whatever name stands in it.
        const packLine = (text: string) => Object.values(wordsOf(language, 'ai')).some((l) => l.split(/\{\w+\}/).every((part) => text.includes(part)));
        await guest.says(talk.question);
        const answer = guest.sees(talk.answer(PRICE).slice(0, 24));
        await expect(answer, `${template}: ${log.slice(-1500)}`).toHaveCount(1, { timeout: 60_000 });
        await expect(answer).toContainText(PRICE);
        await expect(guest.page.locator(`gs-widget .msg-row a[href="${LINK}"]`)).toHaveCount(1);
        const id = guest.conversation();
        const bodies = async () => (await q(`SELECT body FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'ai' ORDER BY created_at`, [id])).map((m) => String(m.body));
        const [greeting, first] = await bodies();
        expect(packLine(greeting), `${template}: ${greeting}`).toBe(true);
        expect(first).toBe(talk.answer(PRICE));
        expect(greeted).toContain(greeting);
        await expect(guest.sees(greeting)).toHaveCount(1);
        await guest.says(talk.person);
        await expect.poll(async () => ((await q('SELECT metadata FROM public.conversations WHERE id = $1', [id]))[0].metadata as Row).ai_handoff_requested, { timeout: 60_000, message: `${template}: handed over` }).toBe(true);
        await expect.poll(async () => (await bodies()).length).toBe(3);
        const line = (await bodies())[2];
        expect(packLine(line), `${template}: ${line}`).toBe(true);
        await expect(guest.sees(line)).toHaveCount(1, { timeout: 30_000 });
        expect(await answer.evaluate((el) => getComputedStyle(el).direction)).toBe(talk.dir);
        // No message is wider than the panel.
        for (const width of [1440, 390, 320]) {
          await guest.page.setViewportSize({ width, height: width > 500 ? 900 : 780 });
          await guest.page.waitForTimeout(300);
          expect(await guest.page.evaluate(() => {
            const root = document.querySelector('gs-widget')!.shadowRoot!;
            const panel = root.querySelector('.panel')!.getBoundingClientRect();
            return [...root.querySelectorAll('.msg-row, .msg-row *')]
              // (The reply button beside a bubble is drawn on hover only.)
              .filter((el) => !el.closest('.msg-actions'))
              .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 1 && (r.left < panel.left - 1 || r.right > panel.right + 1); })
              .map((el) => `${el.className} ${(el.textContent ?? '').slice(0, 40)}`);
          }), `${template} at ${width}px`).toEqual([]);
          if (process.env.SHOTS_DIR) await guest.page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${side.edition}-chat-${template}-${language}-${width}.png`) });
        }
        expect(guest.errors).toEqual([]);
      }));
    } finally {
      await Promise.all(guests.map(({ guest }) => guest.context.close()));
    }
  });

  test('the Super Admin turns on the reply e-mail in the visitor’s language, and reads its German text', async ({ browser }) => {
    const { page, context, errors } = await panel(browser, rt.superAdmin.token);
    const mailSwitch = async () => (await q('SELECT edition, visitor_mail_languages AS on FROM public.widget_edition_settings ORDER BY edition')).filter((r) => r.on).map((r) => r.edition);
    try {
      await page.goto(`http://localhost:${rt.ports.proxy}/admin/widget-settings`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('tab').nth(1).click({ timeout: 45_000 });
      const toggle = page.locator('[data-visitor-mail]').getByRole('switch', { name: side.admin.label });
      await expect(toggle).not.toBeChecked({ timeout: 30_000 });
      expect(await mailSwitch()).toEqual([]);
      await toggle.click();
      await expect(toggle).toBeChecked();
      // This edition's only.
      expect(await mailSwitch()).toEqual([side.edition]);
      await seen('mail-switch', page, '[data-visitor-mail]');

      await page.goto(`http://localhost:${rt.ports.proxy}/admin/branding`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('tab').nth(2).click({ timeout: 45_000 });
      await page.getByTestId('email-template-visitor_reply_notice').click({ timeout: 30_000 });
      for (const [language, name] of [['de', 'Deutsch'], ['ar', 'العربية']] as const) {
        await page.getByTestId('email-template-more-locales').click();
        await page.getByRole('option', { name }).click();
        const subject = String(wordsOf(language, 'mail').subject).split('{')[0].trim();
        await expect(page.getByTestId('email-template-preview-subject')).toContainText(subject || String(wordsOf(language, 'mail').heading), { timeout: 30_000 });
        await expect(page.getByTestId('email-template-notices')).toBeVisible();
        await seen(`mail-template-${language}`, page, '[data-testid="email-template-notices"]');
      }
      expect(errors).toEqual([]);
    } finally {
      await q('UPDATE public.widget_edition_settings SET visitor_mail_languages = false').catch(() => undefined);
      await context.close();
    }
  });

  async function shot(name: string) {
    const dir = process.env.SHOTS_DIR;
    if (dir) await german!.page.screenshot({ path: path.join(dir, `${side.edition}-${name}-390.png`) });
  }
});
