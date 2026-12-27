/**
 * The chat widget in its visitor languages (docs/visitor-widget/P2A.md), as a
 * customer's page gets it: the files one brand's build makes
 * (scripts/widget-hash.js and scripts/call-widget-hash.js on a scratch tree,
 * so nothing is written in this one), the real loader from the Install tab's
 * snippet, and the widget's API answered in memory. `config.language` is what
 * the server says (P2A.md §5.2), its words read out of the packs.
 */
import type { BrowserContext, Page, Route } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readPack, readWidgetWords } from '../../scripts/build/widgetLocales.mjs';
import { visitorLanguage } from '../../shared/visitorLanguages';
import { shopMeta, type CartRequest, type ShopProductCard } from '../../shared/widgetShop';
import { chatWidgetTemplate } from '../../shared/widgetTemplates';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '../../src/lib/widgetEmbed';
import { StandInStore } from '../../src/test/widget/shop/standInStore';
import { TicketServer } from '../../src/test/widget/tickets/ticketServer';

const ROOT = process.cwd();
export const FILES = 'https://app.widget.test';
export const API = 'https://api.widget.test';
export const SITE = 'https://site.test';
export const WS = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

export interface LanguageBuild {
  /** The scratch tree's dist/ (widget/, call-widget/). */
  dist: string;
  /** widget-manifest.json: logical name → hashed name. */
  manifest: Record<string, string>;
  cleanup(): void;
}

/** Both widgets as `brand`'s image ships them. */
export function buildWidgets(brand: 'iran' | 'respok'): LanguageBuild {
  const dir = mkdtempSync(path.join(tmpdir(), `widget-languages-${brand}-`));
  for (const part of ['scripts', 'shared']) cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true });
  // (The availability's own words, which the packs are checked against.)
  cpSync(path.join(ROOT, 'server/services/widget'), path.join(dir, 'server/services/widget'), { recursive: true });
  cpSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  for (const part of ['public', 'node_modules']) symlinkSync(path.join(ROOT, part), path.join(dir, part));
  mkdirSync(path.join(dir, 'dist'));
  cpSync(path.join(ROOT, 'public/call-widget'), path.join(dir, 'dist/call-widget'), { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, VITE_BRAND: brand };
  delete env.VITE_API_BASE_URL;
  for (const script of ['widget-hash.js', 'call-widget-hash.js']) {
    execFileSync(process.execPath, [path.join(dir, 'scripts', script)], { cwd: dir, env, stdio: 'pipe' });
  }
  const dist = path.join(dir, 'dist');
  return {
    dist,
    manifest: JSON.parse(readFileSync(path.join(dist, 'widget/widget-manifest.json'), 'utf8')) as Record<string, string>,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const reference = readWidgetWords() as Record<string, Record<string, Record<string, string>>>;
/** A section's words in a language: the pack's, or the widget's own files' (en, fa, tr). */
export function wordsOf(id: string, section: string): Record<string, string> {
  const pack = readPack(id) as Record<string, Record<string, string>> | null;
  return pack ? pack[section] : reference[section][id];
}
/** A core word in every language's own file. */
export const word = (id: string, key: string) => wordsOf(id, 'core')[key];

/** `each` for every one of `items`, a few at a time: every one has its own browser context. */
export async function atOnce<T>(items: readonly T[], each: (item: T) => Promise<void>, workers = 5): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: workers }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await each(item);
  }));
}

export interface Hold { release(): void; readonly waiting: number }

export interface SiteOptions {
  template: string;
  /** The Super Admin's list, in its order; [] = not set up (today's widget). */
  offered: string[];
  /** The language answered when the visitor picked none (default the first). */
  spoken?: string;
  /** No choice for the visitor (the workspace fixed the language). */
  fixed?: boolean;
  config?: Record<string, unknown>;
  conversations?: Array<Record<string, unknown>>;
  threads?: Record<string, Array<Record<string, unknown>>>;
  csat?: Record<string, unknown>;
  identity?: Record<string, unknown>;
  /** What a workspace may put on home (docs/visitor-widget/P1.md): a card of each kind and topics; and the visitor's place in the queue. */
  home?: boolean;
  /** Over the availability the server answers (`{ unknown: true }`). */
  availability?: Record<string, unknown>;
  /** The workspace's own form (DEMO_FIELDS) before a chat, with a message left and in a thread's `form_request` of DEMO_FORM. */
  forms?: boolean;
  /** A guided flow, DEMO_FLOW: a long list of choices, then cards. */
  flows?: boolean;
  /** The cards of a message that carries DEMO_SHOP, on the pages of a store with a cart (standInStore.ts). */
  shop?: boolean;
  /** The visitor's tickets, which answer for their conversations too, and how tickets are offered. */
  tickets?: { server: TicketServer; mode: 'both' | 'prefer' };
  /** The call center's calls in the chat, and a screen shown in the chat's own (docs/visitor-widget/P7.md §5.1): `calls` of /config. */
  calls?: { actions?: boolean; share?: boolean };
  /** The pages are a running store's own (e2e/shopRealStore.spec.ts), with the script tag its plugin writes; only Web Yar's side is answered here. */
  store?: {
    origin: string;
    /** Web Yar's addresses in that tag: /api/… is the API, the rest are the files. */
    web: string[];
    products: ShopProductCard[];
    authorize(product: string): string;
  };
}

/** `metadata` of a message that names products and a coupon. */
export const DEMO_SHOP = { shop: shopMeta({ connectionId: 'b0d6c1de-0000-4000-8000-000000000002', products: ['101', '102', '105'].map((id) => ({ id, name: `Product ${id}` })), couponId: 'b0d6c1de-0000-4000-8000-000000000003' }) };
const demoProducts = (store: StandInStore): ShopProductCard[] => store.products.filter((p) => ['101', '102', '105'].includes(p.id)).map((p, n) => ({
  id: p.id, name: p.name, image: null, url: p.url, price: { amount: String(p.price), currency: 'USD', text: store.money(p.price) }, stock: (['in_stock', 'backorder', 'out_of_stock'] as const)[n],
  ...(p.variants ? { from: true as const } : { was: { amount: String(p.price + 5), currency: 'USD', text: store.money(p.price + 5) } }),
}));

export const DEMO_FLOW = '7a1c5e2d-3f64-4b8a-9d20-1e5b7c9f0a34';
const DEMO_CHOICES = Array.from({ length: 12 }, (_, n) => ({ id: `choice${n}`, label: n ? `Option number ${n + 1}` : 'I would like to send something back' }));
/** What the run shows after `step` acts; the texts are the workspace's own. */
const demoFlow = (step: number, notice = false) => {
  const first = { step: 'topic1', text: 'What is it about?', type: 'choices', style: 'quick', choices: DEMO_CHOICES };
  const cards = Array.from({ length: 4 }, (_, c) => ({ id: `card0${c}`, title: `Running shoe ${c + 1}`, body: 'Light, for the road.', actions: [0, 1, 2].map((a) => ({ id: `act${c}${a}`, label: ['The size was wrong', 'It is damaged', 'Another reason'][a] })) }));
  return {
    run_id: 'b0d6c1de-0000-4000-8000-000000000001', flow_id: DEMO_FLOW, step: notice ? 9 : step, node: step ? 'cards1' : 'topic1', status: 'active', outcome: null,
    blocks: step ? [{ ...first, chosen: DEMO_CHOICES[0].label }, { step: 'cards1', text: 'Which one is it?', type: 'cards', cards }] : [first],
    can_back: step > 0, conversation_id: null, department_id: null,
  };
};

const DEMO_CARDS = [
  { id: 'a', type: 'article', slug: 'a1', title: 'Article 1' },
  { id: 'v', type: 'video', kind: 'file', src: `${SITE}/tour.mp4`, title: 'About it', poster: `${SITE}/tour.png` },
  { id: 'i', type: 'image', src: `${SITE}/new.png`, alt: 'Delivery', title: 'Delivery', href: `${SITE}/new` },
  { id: 'c', type: 'contact', title: 'Orders', text: 'About it' },
];
const DEMO_TOPICS = [{ label: 'Orders', icon: 'box' }, { label: 'Delivery', icon: 'clock', url: `${SITE}/delivery` }];
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

export const DEMO_FORM = '5d1f0c3a-8b52-4b0e-9a51-0c7e6f1a2b3c';
/** One of every kind of field; the labels are the workspace's own text. */
export const DEMO_FIELDS = [
  { id: 'line', type: 'short_text', label: 'Company', required: true, editable: true },
  { id: 'text', type: 'long_text', label: 'Your project', required: false, help: 'A few lines are enough.' },
  { id: 'mail', type: 'email', label: 'Work address', required: false, contact: true },
  { id: 'tel', type: 'phone', label: 'Work number', required: true, contact: true },
  { id: 'drop', type: 'dropdown', label: 'Size', required: false, options: [{ id: 's', label: 'Small' }, { id: 'l', label: 'Large' }] },
  { id: 'one', type: 'radio', label: 'Plan', required: true, options: [{ id: 'a', label: 'Monthly' }, { id: 'b', label: 'Yearly' }] },
  { id: 'many', type: 'multi_select', label: 'Topics', required: false, options: [{ id: 'a', label: 'Prices' }, { id: 'b', label: 'Delivery' }] },
  { id: 'tick', type: 'checkbox', label: 'We already work together', required: false },
  { id: 'day', type: 'date', label: 'Start', required: true, range: 'future' },
  { id: 'file', type: 'attachment', label: 'Brief', required: false },
  { id: 'dept', type: 'department', label: 'Team', required: false, options: [{ id: 'd1', label: 'Sales' }, { id: 'd2', label: 'Support' }] },
  { id: 'how', type: 'contact_preference', label: 'Reply', required: false },
  { id: 'news', type: 'agreement', label: 'Send me your news once a month', required: false, purpose: 'marketing', url: 'https://site.test/privacy' },
];
export const demoForm = () => ({ id: DEMO_FORM, revision: 1, title: 'About your project', intro: 'It takes one minute.', fields: DEMO_FIELDS });

const NOW = () => new Date().toISOString();

/** A customer's site with the widget on it: what it asked for, and what is held or refused. */
export class LanguageSite {
  readonly requests: string[] = [];
  readonly boots: Array<Record<string, unknown>> = [];
  readonly messages: Array<Record<string, unknown>> = [];
  readonly submissions: Array<Record<string, unknown>> = [];
  readonly errors: string[] = [];
  /** What the API and the store said: the workspace's and people's own words, and the server's in the visitor's language. */
  readonly told = new Set<string>();
  /** Requests to a host that is neither the site, the files nor the API. */
  readonly foreign: string[] = [];
  /** A path (part) → its answer waits until released. */
  private readonly held = new Map<string, Array<() => void>>();
  /** A path (part) → it fails: a status, or 'network'. */
  readonly failing = new Map<string, number | 'network'>();

  constructor(readonly page: Page, readonly build: LanguageBuild, readonly options: SiteOptions) {
    page.on('pageerror', (e) => this.errors.push(e.message));
  }

  hold(part: string): Hold {
    const waiting: Array<() => void> = [];
    this.held.set(part, waiting);
    return {
      release: () => { this.held.delete(part); for (const go of waiting.splice(0)) go(); },
      get waiting() { return waiting.length; },
    };
  }
  /** The widget's files asked for, by their logical names (`runtime-de.js`). */
  files(): string[] {
    return this.requests.filter((u) => u.startsWith(FILES)).map((u) => path.basename(new URL(u).pathname).replace(/\.[0-9a-f]{8,12}(?=\.)/, ''));
  }

  url(name: string | null | undefined): string | null {
    const hashed = name ? this.build.manifest[name] : null;
    return hashed ? `${FILES}/widget/${hashed}` : null;
  }

  /** The bootstrap's config, as the server words it for the visitor's pick. */
  config(pick?: unknown): Record<string, unknown> {
    const { template, offered, fixed } = this.options;
    const t = chatWidgetTemplate(template)!;
    const id = !fixed && offered.includes(String(pick)) ? String(pick) : this.options.spoken ?? offered[0] ?? 'fa';
    const row = visitorLanguage(id)!;
    const pack = !['en', 'fa', 'tr'].includes(id);
    const server = wordsOf(id, 'server');
    const choice = !fixed && offered.length > 1;
    const intl = template.includes('intl');
    return {
      enabled: true, workspaceId: WS, edition: intl ? 'international' : 'iran', templateId: t.id, locale: id, widgetLanguage: id,
      // As /config on a plan with the help search: only a template that had none asks.
      ...(t.coreFeatures ? {} : { helpSearch: true }),
      ...(offered.length ? { language: {
        id, dir: row.dir, intl: row.intl,
        ...(pack ? { loader: wordsOf(id, 'loader') } : {}),
        ...(choice ? {
          options: offered.map((o) => { const { name, dir } = visitorLanguage(o)!; return { id: o, name, dir }; }),
          packUrl: this.url(`runtime-i18n-${row.file}.js`), styleUrl: this.url('runtime-lang.css'),
        } : {}),
      } } : {}),
      ...(this.options.home ? { homeCards: DEMO_CARDS, homeStyleUrl: this.url('runtime-home.css'), templateOptions: { queuePlace: true, homeTopics: true, topics: DEMO_TOPICS } } : {}),
      primaryColor: '#3B82F6', workspaceName: 'Nilufar', brandName: 'Nilufar', welcomeMessage: server.welcome, launcherText: server.launcher,
      teamMembers: [], timeZone: 'Asia/Tehran', calendar: intl ? 'gregorian' : 'persian',
      poweredBy: { text: '', brand: intl ? 'RESPOK' : 'WebYar', url: 'https://webyar.ai' },
      availability: { state: 'online', liveChatEnabled: true, next_open_at: null, labels: { online: server.availOnline, offline: server.availOffline }, ...this.options.availability },
      features: { chat: true, knowledgeBase: true },
      attachments: { enabled: true, maxSizeMb: 10, allowedMimes: ['image/png'], voiceNotesEnabled: true }, composer: { emojiEnabled: true },
      aiAgent: { visitorFacing: false, providerReady: false, introCapable: false }, prechatEnabled: false, position: 'bottom-right',
      runtimeUrl: this.url(offered.length || pack ? `runtime-${row.file}.js` : 'runtime.js'), styleUrl: this.url('runtime.css'), callRuntimeUrl: this.url('runtime-call.js'),
      presentationRegistryUrl: this.url('presentation-registry.js'), presentationUrl: this.url(t.script), presentationStyleUrl: this.url(t.style),
      presentationSkinUrl: this.url(t.skin), presentationFontsUrl: this.url(t.fonts), loaderVersion: this.build.manifest.loaderVersion,
      modules: {
        // (As /config: only a template without Core's features asks for the place in the queue through this module.)
        ...(this.options.home ? { home: this.url('runtime-home.js'), ...(t.coreFeatures ? {} : { queue: this.url('runtime-queue.js') }) } : {}),
        chat: this.url('runtime-chat.js'), kb: this.url('runtime-kb.js'), late: this.url('runtime-late.js'), extras: this.url(t.extras),
        ...(t.coreFeatures ? { ext: this.url('runtime-ext.js') } : {}), ...(choice ? { lang: this.url('runtime-lang.js') } : {}),
        ...(this.options.forms || this.options.tickets ? { form: this.url('runtime-form.js') } : {}), ...(this.options.tickets ? { ticket: this.url('runtime-ticket.js') } : {}), ...(this.options.flows ? { flow: this.url('runtime-flow.js') } : {}), ...(this.options.shop ? { shop: this.url('runtime-shop.js') } : {}),
        ...(this.options.calls?.actions ? { calls: this.url('runtime-calls.js') } : {}), ...(this.options.calls?.share ? { share: this.url('runtime-share.js') } : {}),
        // Core's parts, each with its option, as /config names them.
        ...this.parts({ home: this.options.home, forms: this.options.forms || this.options.tickets, flows: this.options.flows, shop: this.options.shop, tickets: this.options.tickets, controls: this.options.tickets || (this.options.calls && t.coreFeatures), lang: choice, calls: this.options.calls }),
      },
      ...(this.options.forms ? { forms: { words: wordsOf(id, 'form'), styleUrl: this.url('runtime-form.css'), prechat: demoForm(), offline: demoForm() } } : {}),
      ...(this.options.flows ? { flows: { ids: [DEMO_FLOW], words: wordsOf(id, 'flow'), styleUrl: this.url('runtime-flow.css') } } : {}),
      ...(this.options.shop ? { shop: { products: true, cart: true, coupons: true, words: wordsOf(id, 'shop'), styleUrl: this.url('runtime-shop.css') } } : {}),
      ...(this.options.tickets ? { tickets: { mode: this.options.tickets.mode, words: wordsOf(id, 'ticket'), formWords: wordsOf(id, 'form'), styleUrl: this.url('runtime-ticket.css'), formStyleUrl: this.url('runtime-form.css') } } : {}),
      ...(this.options.calls ? { calls: {
        actions: !!this.options.calls.actions, share: !!this.options.calls.share, words: wordsOf(id, 'callx'),
        styleUrl: this.options.calls.actions ? this.url('runtime-calls.css') : null, shareStyleUrl: this.options.calls.share ? this.url('runtime-share.css') : null,
      } } : {}),
      ...this.options.config,
    };
  }

  /** `modules['part-<id>']` for each option that is on. */
  protected parts(on: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.keys(on).filter((id) => on[id]).map((id) => [`part-${id}`, this.url(`runtime-part-${id}.js`)]));
  }

  /** The page keeps the widget's test hooks and starts where the tab was left: home, or a conversation. */
  async startAt(conversation: string | null): Promise<void> {
    await this.page.addInitScript(([ws, cid]) => {
      (window as unknown as Record<string, unknown>).__GS_WIDGET_TEST_HOOKS__ = true;
      try { sessionStorage.setItem(`gs:view:${ws}`, JSON.stringify({ tab: cid ? 'chat' : 'home', conversationId: cid })); } catch (_) { /* storage refused */ }
    }, [WS, conversation] as const);
  }
  /** Runs `js` with the mounted widget as `i` (`i.setTab('help')`, `i.__test.startNew()`). */
  inst(js: string): Promise<unknown> {
    return this.page.evaluate(`(function(i){ ${js} })(window.__gs_runtime._instance)`);
  }
  /** Another page of the same visitor (its storage is the context's). */
  async visit(): Promise<void> {
    await this.page.goto(`${SITE}/`);
    await this.page.locator('gs-widget .launcher:not(.pending)').waitFor();
  }
  async open(): Promise<void> {
    await this.page.locator('gs-widget .launcher').press('Enter');
    await this.page.locator('gs-widget .panel.visible').waitFor();
  }

  async route(context: BrowserContext): Promise<void> {
    const urls = resolveWidgetUrls({ widget_loader_base_url: FILES, widget_asset_base_url: FILES, widget_public_base_url: FILES, widget_api_base_url: API });
    const embed = buildWidgetEmbedSnippet(urls, { variant: 'script', workspaceId: WS });
    const snippet = this.options.shop ? embed.replace('<script', '<script data-commerce-cart-url="/cart-of-the-store"') : embed;
    const store = new StandInStore(SITE);
    const { store: real } = this.options;
    const cors = { 'access-control-allow-origin': real?.origin ?? SITE, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': '*, content-type, x-widget-token, x-widget-visitor, authorization', 'access-control-allow-methods': '*' };
    await context.route('**/*', async (r: Route) => {
      const req = r.request();
      let url = new URL(req.url());
      const p = url.pathname;
      if (url.origin === real?.origin) return r.continue().catch(() => undefined);
      if (real?.web.includes(url.origin)) url = new URL(p + url.search, p.startsWith('/api/') ? API : FILES);
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
      if (url.origin === FILES || url.origin === API) this.requests.push(url.href);
      if (url.origin === SITE && p === '/cart-of-the-store') {
        const answer = store.answer('visitor', JSON.parse(req.postData() || '{}') as CartRequest);
        textsOf(answer, this.told);
        return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) });
      }
      if (url.origin === SITE && p.endsWith('.png')) return r.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
      if (url.origin === SITE) {
        return r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Site</title><link rel="icon" href="data:,">${snippet}</head><body><main><h1>Nilufar</h1></main></body></html>` });
      }
      for (const [part, how] of this.failing) {
        if (req.url().includes(part)) return how === 'network' ? r.abort() : r.fulfill({ status: how, contentType: 'application/json', headers: cors, body: '{"error":"x"}' });
      }
      for (const [part, waiting] of this.held) {
        if (req.url().includes(part)) { await new Promise<void>((go) => { waiting.push(go); }); break; }
      }
      const json = (body: unknown, status = 200) => {
        textsOf(body, this.told);
        return r.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(body) }).catch(() => undefined);
      };
      if (url.origin === FILES) {
        const file = path.join(this.build.dist, p);
        if (!existsSync(file)) return r.fulfill({ status: 404, headers: cors, body: '' });
        return r.fulfill({ status: 200, contentType: TYPES[path.extname(p)] || 'application/octet-stream', headers: cors, body: readFileSync(file) });
      }
      if (url.origin !== API) { this.foreign.push(req.url()); return r.abort(); }
      const { conversations = [], threads = {}, csat, identity } = this.options;
      if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
        const body = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
        this.boots.push(body);
        const config = this.config(body.ui_language);
        return json({ session_token: 't', workspace_id: WS, protocol: 3, availability: config.availability, config });
      }
      if (p === '/api/widget/config') return json(this.config(url.searchParams.get('ui_language')));
      const theirs = await this.options.tickets?.server.answer(req.url(), { method: req.method(), body: req.postData() ?? undefined });
      if (theirs) return json(theirs.body, theirs.status);
      if (p === '/api/widget/message' && req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
        this.messages.push(body);
        return json({ ok: true, conversation_id: body.conversation_id || 'c-new', message_id: `m-${this.messages.length}` });
      }
      if (p.endsWith('/submissions')) {
        this.submissions.push(JSON.parse(req.postData() || '{}') as Record<string, unknown>);
        return json({ submission: { id: 's1', revision: 1, answers: [], editable: true }, message_id: 'm-form' });
      }
      if (p.startsWith('/api/widget/forms/')) return json({ form: demoForm(), submission: null });
      if (p.endsWith('/flows/start')) return json({ state: demoFlow(0) });
      // (The second act on the cards is told that the visitor had moved on, as another tab does.)
      if (p.endsWith('/act')) {
        const again = p.includes('/flows/') && (JSON.parse(req.postData() || '{}') as { step: number }).step > 0;
        return again ? json({ error: 'flow_stale', state: demoFlow(1, true) }, 409) : json({ state: demoFlow(1) });
      }
      if (p.endsWith('/shop/products')) return json({ products: real?.products ?? demoProducts(store), cart: true });
      if (p.endsWith('/shop/cart/authorize')) return json({ authorization: real?.authorize((JSON.parse(req.postData() || '{}') as { product_id: string }).product_id) ?? 'a', expires_at: new Date(Date.now() + 120_000).toISOString() });
      if (p.endsWith('/shop/coupon')) return json({ state: 'on', code: 'WINTER-2026-FREE-DELIVERY', title: 'Winter offer', terms: 'Once for each customer.', success: '', ends_at: '2027-01-31T18:00:00Z' });
      if (p.endsWith('/attachments/init')) return json({ attachment_id: 'att-1' });
      if (p.endsWith('/upload')) return json({ ok: true });
      if (p.endsWith('/csat')) return json(csat || { closed_id: null, rateable: false, rating: null, operator: null, transcript: { available: false, to: null } });
      if (p.endsWith('/read')) return json({ ok: true });
      if (p.endsWith('/reactions')) return json({ reactions: {}, at: 1 });
      if (p.endsWith('/queue') && this.options.home) return json({ position: 12, wait_minutes: 35 });
      if (p.includes('/api/widget/conversations')) return json({ conversations });
      if (p.includes('/identity/history')) return json({ conversation_id: null, messages: [] });
      if (p.includes('/identity/me')) return json(identity || { identity_state: 'anonymous', contact: null });
      if (p.includes('/api/widget/history')) return json({ messages: threads[url.searchParams.get('conversation_id') || ''] || [], assigned_operator: null });
      if (p.includes('/api/widget/poll')) return json({ conversation_id: null, messages: [] });
      if (p.includes('/kb/categories')) {
        return json({ locale: 'en', categories: [{ id: 'k1', name: 'Orders', slug: 'orders', description: 'Delivery', icon: 'box', sort_order: 1 }], articles: [1, 2, 3].map((n) => ({ id: `a${n}`, slug: `a${n}`, title: `Article ${n}`, excerpt: 'About it', category_id: 'k1' })), total: 3, article_total: 3, ...(url.searchParams.has('featured') ? { featured: [{ slug: 'a1', title: 'Article 1', excerpt: 'About it' }] } : {}) });
      }
      if (p.includes('/api/realtime/connect')) return json({ vendor: 'polling_builtin' });
      return json({});
    });
  }
}

/** A person's thread, with a day behind it, an answer, a queue line and an unseen message; `closed` by the operator (row `d5`). */
export function demoThread(closed = false): Array<Record<string, unknown>> {
  const back = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  return [
    { id: 'd1', role: 'visitor', sender_type: 'contact', text: 'Hello, where is my order?', time: back(26 * 60), seen_at: back(25 * 60) },
    { id: 'd2', role: 'agent', sender_type: 'agent', sender_name: 'Sara', text: 'It left this morning.', time: back(24) },
    { id: 'd3', role: 'system', sender_type: 'system', text: 'Your message is in the support queue.', time: back(10), metadata: { kind: 'routing_in_queue' } },
    { id: 'd4', role: 'visitor', sender_type: 'contact', text: 'Thank you', time: back(1), seen_at: null },
    ...(closed ? [{ id: 'd5', role: 'system', sender_type: 'system', text: 'Conversation closed by Sara', time: NOW(), metadata: { kind: 'conversation_closed', by: 'agent', agent_name: 'Sara', operator_name: 'Sara', status: 'closed' } }] : []),
  ];
}

/** Every text of an answer, but a system row's: that one the widget says itself, in the visitor's language. */
function textsOf(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') into.add(value.trim());
  else if (value && typeof value === 'object') {
    const system = (value as { sender_type?: unknown }).sender_type === 'system';
    for (const [key, one] of Object.entries(value)) if (!system || key !== 'text') textsOf(one, into);
  }
}

export interface Cut { view: string; what: string; text: string; over: number }

/**
 * Words cut off anywhere in the panel: hidden by their own box (an ellipsis
 * included), running out of the button or label they are on, past the panel's
 * edge, or a field's hint longer than the field.
 */
export async function cutWords(page: Page, view: string, [host, frame]: [string, string] = ['gs-widget', '.panel']): Promise<Cut[]> {
  return page.evaluate(({ view, host, frame }) => {
    const panel = document.querySelector(host)!.shadowRoot!.querySelector<HTMLElement>(frame)!;
    const edge = panel.getBoundingClientRect();
    const out: Cut[] = [];
    interface Cut { view: string; what: string; text: string; over: number }
    const shown = (el: HTMLElement) => {
      const box = el.getBoundingClientRect();
      return box.width > 1 && box.height > 1 && (el as HTMLElement & { checkVisibility(o: object): boolean }).checkVisibility({ opacityProperty: true, visibilityProperty: true });
    };
    const controls = 'button, label, a, h1, h2, h3, [role="tab"], [role="button"], [role="option"]';
    const named = (el: Element) => `${el.tagName.toLowerCase()}.${String(el.getAttribute('class') || '').trim().split(/\s+/).join('.')}`;
    for (const el of panel.querySelectorAll<HTMLElement>('*')) {
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
      if (!own || el.tagName === 'STYLE' || el.tagName === 'TEXTAREA' || !shown(el) || el.closest('.gs-sr, .sr-only, .wy-sr')) continue;
      const control = el.closest<HTMLElement>(controls);
      const style = getComputedStyle(el);
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      // What its box hides (one line, or the lines it is held to), what runs out
      // of a control that hides nothing, and what is past the panel.
      const hides = style.display !== 'inline' && style.overflowX !== 'visible' && style.overflowX !== 'auto';
      const over = hides ? Math.max(el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight > 4 ? el.scrollHeight - el.clientHeight : 0)
        : control ? Math.max(box.left - text.left, text.right - box.right, control.getBoundingClientRect().left - text.left, text.right - control.getBoundingClientRect().right) : 0;
      // Under the close button, which stands over the header (a thread's own content scrolls away behind it).
      const shut = panel.querySelector('.panel-close')?.getBoundingClientRect();
      const inHead = shut && !el.closest('.panel-close, .gs-lang-list, .wel, .msg-row, .gs-form, .gs-flow, .gs-shop, [data-gs-ticket="page"]') && Math.min(text.right, box.right, shut.right) - Math.max(text.left, box.left, shut.left) > 1 && Math.min(text.bottom, shut.bottom) - Math.max(text.top, shut.top) > 1;
      if (inHead) out.push({ view, what: `${named(el)} under the close button`, text: el.textContent!.trim().slice(0, 60), over: Math.round(Math.min(text.right, shut.right) - Math.max(text.left, shut.left)) });
      // (A row that scrolls sideways goes past the panel on purpose.)
      let rail = el.parentElement;
      while (rail && rail !== panel && !(rail.scrollWidth > rail.clientWidth && getComputedStyle(rail).overflowX === 'auto')) rail = rail.parentElement;
      const past = hides || (rail && rail !== panel) ? 0 : Math.max(edge.left - text.left, text.right - edge.right);
      if (over > 1 || past > 1) out.push({ view, what: control && control !== el ? `${named(control)} ${named(el)}` : named(el), text: el.textContent!.trim().slice(0, 60), over: Math.round(Math.max(over, past)) });
    }
    // An empty field's own hint: on one line in an input, on as many as the box shows in a textarea.
    for (const field of panel.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) {
      if (!field.placeholder || field.value || !shown(field)) continue;
      const style = getComputedStyle(field);
      const room = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const lines = field instanceof HTMLTextAreaElement;
      const probe = document.createElement('div');
      probe.textContent = field.placeholder;
      probe.style.cssText = `position:absolute;visibility:hidden;white-space:${lines ? 'pre-wrap' : 'nowrap'};${lines ? `width:${room}px;overflow-wrap:break-word;` : ''}font:${style.font};line-height:${style.lineHeight};letter-spacing:${style.letterSpacing}`;
      field.parentElement!.appendChild(probe);
      const box = probe.getBoundingClientRect();
      const over = lines ? box.height - (field.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) : box.width - room;
      probe.remove();
      if (over > 1) out.push({ view, what: `${field.tagName.toLowerCase()}.${field.className} placeholder`, text: field.placeholder, over: Math.round(over) });
    }
    return out;
  }, { view, host, frame });
}
