#!/usr/bin/env node
// rf7-help: the RESPOK edition of f7-help (RESPOK.md): the help center in RESPOK's REAL chat
// widget (International edition, template t1-intl, RESPOK's launcher). What follows is f7's
// description: the help center (knowledge base) in the REAL chat widget, recorded
// frame by frame as a 1080x1920 story. A different shape from f1–f6: no logo intro and
// no flying mark. The story opens cold, the camera already deep inside the widget's own
// help search (runtime-ext.js `kbSearch`, t1's kbSearchBarHtml), so the field reads as one
// giant search bar, and the visitor's question types there in big letters. Halfway
// through the question the real search-as-you-type has already listed the answer
// (GET /api/widget/kb/search, match=words, answered in the route's shape). Only then does
// the camera pull back: the field is the widget's, the widget is on a shop's page, and a
// chip above the window shows the support queue at zero. The cursor opens the answer
// (GET /api/widget/kb/article, meta=1: the real article view with its author), the camera
// leans in to read it, and the lockup with the title line is built only at the end (the
// series' final hold).
//
// Usage: node f7-help/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames]
const kit = require('../kit/widget-story.cjs');
const NAME = 'rf7-help';

const ORIGIN = 'https://shop.example';
const WS = '5f0c3a2e-8b1d-4c6e-9a7f-2d4b6e8f0a1c';
const CLOCK_START = '2026-12-16T10:41:00Z'; // 14:11 in Tehran

const ZOOM = 2.05;
const HOST = { x: 48, y: 424, w: 984, h: 1182 };
const PANEL_H = Number(kit.opt('panel-h', 489));

// ─── The visitor's question, in two breaths (the answer is listed in the pause) ───
const Q = ['Return policy', ', how many days?'];
const CPS = [13, 16];
const OP_NAME = 'Sara';

// ─── The help center: a fashion shop's four articles in two categories ───
const CAT_ORDERS = '0a6c1f52-3b7d-4e19-9c2a-5d8e7f601a01';
const CAT_RETURNS = '0a6c1f52-3b7d-4e19-9c2a-5d8e7f601a02';
const ARTICLES = [
  { id: '7d2e0c41-1a5b-4f3c-8e6d-9b0a1c2d3e01', slug: 'return-policy', category_id: CAT_RETURNS, sort_order: 1,
    title: 'Returns and exchanges',
    excerpt: 'You can return or exchange an item within 30 days of delivery.',
    content: '<p>You can return or exchange an item within <strong>30 days</strong> of delivery.</p>' +
      '<ul><li>Items must be unworn, with the original tags.</li><li>Start a return from “My orders”.</li><li>Return shipping is on us.</li></ul>' +
      '<p>Your refund reaches your account within 3 business days.</p>',
    words: ['return', 'returns', 'refund', 'exchange', 'policy', 'days', 'back'] },
  { id: '7d2e0c41-1a5b-4f3c-8e6d-9b0a1c2d3e02', slug: 'shipping-time', category_id: CAT_ORDERS, sort_order: 2,
    title: 'Shipping times',
    excerpt: 'Orders arrive in 2 to 4 business days.',
    content: '<p>Orders arrive in 2 to 4 business days.</p>',
    words: ['shipping', 'ship', 'delivery', 'days', 'when'] },
  { id: '7d2e0c41-1a5b-4f3c-8e6d-9b0a1c2d3e03', slug: 'size-guide', category_id: CAT_RETURNS, sort_order: 3,
    title: 'Finding your size',
    excerpt: 'Every product page has its own size chart.',
    content: '<p>Every product page has its own size chart.</p>',
    words: ['size', 'fit', 'exchange'] },
  { id: '7d2e0c41-1a5b-4f3c-8e6d-9b0a1c2d3e04', slug: 'order-tracking', category_id: CAT_ORDERS, sort_order: 4,
    title: 'Tracking your order',
    excerpt: 'We text you a tracking code once your order ships.',
    content: '<p>We text you a tracking code once your order ships.</p>',
    words: ['track', 'tracking', 'order', 'code'] },
];
const CATEGORIES = [
  { id: CAT_ORDERS, name: 'Orders and shipping', slug: 'orders', description: null, icon: 'truck', sort_order: 1 },
  { id: CAT_RETURNS, name: 'Returns and exchanges', slug: 'returns', description: null, icon: 'refresh', sort_order: 2 },
];
const UPDATED_AT = '2026-12-13T08:20:00Z';

// ─── The timeline (story seconds) ───
const T = {
  open: 0,             // the panel opens on Help under the white veil (gone 0.3–0.75)
  measure: 0.27,       // the field, measured once the panel has settled
  type1: 0.95,
};
function buildEvents() {
  const ev = [];
  const at = (t, kind, data) => ev.push({ t: Math.round(t * 1000) / 1000, kind, data });
  at(T.open, 'open');
  at(T.measure, 'measure-field');
  let t = T.type1;
  const type = (i) => {
    const chars = Array.from(Q[i]);
    for (let c = 0; c < chars.length; c++) {
      const jitter = ((c * 37 + i * 11) % 7 - 3) * 0.006;
      at(t, 'char', chars[c]);
      t += 1 / CPS[i] + jitter + (chars[c] === ' ' ? 0.03 : 0);
    }
  };
  type(0);
  T.pauseStart = t;
  t += 1.15;                       // the pause: the search (300 ms) lists the answer meanwhile
  T.type2 = t;
  type(1);
  T.typed = t;
  // the camera pulls back once the question is complete and its answer is on top
  T.pull = [T.typed + 0.55, T.typed + 1.95];
  T.chipIn = T.pull[1] - 0.15;
  T.cursorShow = T.pull[1] + 0.35;
  T.moveRes = [T.cursorShow + 0.05, T.cursorShow + 0.9];
  T.clickRes = T.moveRes[1] + 0.13;
  T.cursorHide = T.clickRes + 0.3;
  T.answered = T.clickRes + 0.5;
  T.push = [T.clickRes + 0.75, T.clickRes + 1.85];      // lean in on the article
  T.leave = [T.push[1] + 2.4, T.push[1] + 3.3];          // back out
  T.poster = T.push[1] + 0.8;
  T.ending = T.leave[1] + 0.35;
  T.rebuild = T.ending + 0.8;
  T.end = T.rebuild + 2.2 + 2.3;
  at(T.chipIn, 'story-class', 'chip-in');
  at(T.moveRes[0] - 0.02, 'measure-result');
  at(T.clickRes, 'down');
  at(T.clickRes + 0.09, 'up');
  at(T.cursorHide + 0.5, 'park');
  at(T.answered, 'story-class', 'answered');
  at(T.push[0] - 0.02, 'measure-article');
  at(T.ending, 'story-class', 'ending');
  at(T.rebuild, 'story-class', 'rebuild');
  ev.sort((a, b) => a.t - b.t);
  return ev;
}

// ─── The widget's config (configSnapshot.ts's shape), as f6-rating's ───
function widgetConfig() {
  const w = (f) => (f ? `${ORIGIN}/widget/${f}` : null);
  return {
    enabled: true, workspaceId: WS, apiBase: ORIGIN, assetBase: ORIGIN, debugMode: false,
    brandName: 'RESPOK', platformName: 'RESPOK',
    // configSnapshot.ts: the International template credits the platform with its horizontal logo
    poweredBy: { text: 'Powered by', brand: 'RESPOK', url: 'https://respok.app', logo: `${ORIGIN}/brand/intl/respok-thread-horizontal-color.svg` },
    showPoweredBy: true, edition: 'international', platformBrandName: 'RESPOK', calendar: 'gregorian', timeZone: null,
    primaryColor: '#3B82F6', secondaryColor: '#6366f1',
    logoUrl: `${ORIGIN}/${NAME}/workspace-logo.svg`,
    launcherText: 'Chat with us', welcomeMessage: 'Hello! How can we help you?',
    replyTimeText: null, greetingMessage: '', placeholderText: '', offlineMessage: '',
    position: 'bottom-right', locale: 'en', widgetLanguage: 'en', theme: 'modern',
    fab: { icon: 'chat', helpIcon: 'help_circle', shape: 'circle', label: '', chatLabel: '', helpLabel: '', scale: 100, iconColor: '#ffffff', textColor: '#ffffff', animation: false, imageUrl: null },
    features: { chat: true, knowledgeBase: true, visitorTracking: false },
    preChat: null,
    availability: { state: 'online', liveChatEnabled: true, next_open_at: null },
    attachments: { enabled: true, maxSizeMb: 10, allowedMimes: ['image/png', 'image/jpeg', 'application/pdf'], maxCount: 1, voiceNotesEnabled: true },
    composer: { emojiEnabled: true }, readReceipts: { enabled: true },
    supportMode: 'human_first', defaultMode: 'chat', mobileBehavior: 'bottom_sheet', autoOpenDelay: 0,
    showLogo: true, showTeamAvatars: true, workspaceName: 'RESPOK', teamMembers: TEAM, onlineOperators: 0,
    templateId: 't1-intl', templateOptions: TEMPLATE_OPTIONS,
    runtimeUrl: w('runtime.js'), styleUrl: w('runtime.css'), callRuntimeUrl: w('runtime-call.js'),
    presentationRegistryUrl: w('presentation-registry.js'), presentationUrl: w('presentation-t1.js'),
    presentationStyleUrl: w('presentation-t1.css'), presentationSkinUrl: w('presentation-t1-intl.css'),
    presentationFontsUrl: w('presentation-default-fonts.css'), livekitSdkUrl: null,
    modules: {
      chat: w('runtime-chat.js'), kb: w('runtime-kb.js'), ext: w('runtime-ext.js'), emoji: w('runtime-emoji.js'),
      late: w('runtime-late.js'), extras: w('presentation-t1-x.js'), rt_resolver: w('runtime-rt-resolver.js'),
      rt_centrifugo: w('runtime-rt-centrifugo.js'), rt_supabase: w('runtime-rt-supabase.js'),
    },
    smart: { enabled: false, engineUrl: null, rules: [], aiProactive: { enabled: false, mode: 'off' } },
    aiAgent: { visitorFacing: false, providerReady: false, introCapable: false },
  };
}
const TEMPLATE_OPTIONS = { navStyle: 'vb', navMode: 'active', topics: [], prechatMode: 'card', csat: true, transcriptEmail: false };
const TEAM = [{ name: '', avatar: null, online: true }, { name: '', avatar: null, online: true }, { name: '', avatar: null, online: true }];

// ─── The in-memory API ───
const list = (a) => ({ id: a.id, title: a.title, slug: a.slug, excerpt: a.excerpt, category_id: a.category_id, sort_order: a.sort_order, locale: 'en' });
/** services/knowledge-base/widgetSearch.ts's words: split on spaces and punctuation, 2+ letters. */
const words = (q) => String(q).toLowerCase().replace(/[?!.,;:“”]/g, ' ').split(/\s+/).filter((w) => w.length >= 2);
function search(q) {
  const ws = words(q);
  const rows = [];
  for (const a of ARTICLES) {
    const m = ws.filter((w) => a.words.some((x) => x.startsWith(w) || (w.length >= 4 && w.startsWith(x))) || a.title.toLowerCase().includes(w + ' '));
    if (m.length) rows.push({ a, m });
  }
  rows.sort((x, y) => y.m.length - x.m.length || x.a.sort_order - y.a.sort_order);
  return rows.slice(0, 8).map(({ a, m }) => ({ id: a.id, title: a.title, slug: a.slug, excerpt: a.excerpt, locale: 'en', snippet: a.excerpt, matches: m }));
}
const asked = { search: [], article: [] };

async function api({ p, url, json }) {
  if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
    return json({ session_token: 'story-token', workspace_id: WS, protocol: 3, is_new_visitor: true, availability: { state: 'online' }, config: widgetConfig() });
  }
  if (p === '/api/widget/config') return json(widgetConfig());
  if (p.includes('/api/widget/identity/me')) return json({ identity_state: 'anonymous', contact: null });
  if (p.includes('/api/widget/identity/history')) return json({ conversation_id: null, messages: [] });
  if (p.includes('/api/widget/conversations')) return json({ conversations: [] });
  if (p.includes('/api/widget/history')) return json({ messages: [], assigned_operator: null });
  if (p.includes('/api/widget/poll')) return json({ conversation_id: null, messages: [] });
  if (p.includes('/api/realtime/connect')) return json({ vendor: 'centrifugo', token: 't', ws_url: 'wss://realtime.shop.example', capabilities: { supportsTyping: true, supportsRealtime: true } });
  if (p.includes('/api/widget/ai-agent/qna-suggestions')) return json({ questions: [] });
  if (p.endsWith('/api/widget/queue')) return json({ position: null, wait_minutes: null });
  // routes/kb.ts: GET /categories → { locale, categories (+ article_count), articles, article_total }
  if (p === '/api/widget/kb/categories') {
    return json({ locale: 'en', categories: CATEGORIES.map((c) => ({ ...c, article_count: ARTICLES.filter((a) => a.category_id === c.id).length })), articles: ARTICLES.map(list), article_total: ARTICLES.length });
  }
  if (p === '/api/widget/kb/articles') {
    const cid = url.searchParams.get('category_id');
    return json({ articles: ARTICLES.filter((a) => !cid || a.category_id === cid).map(list), next_offset: null });
  }
  // GET /search?q&match=words → { locale, q, results: [{ id, title, slug, excerpt, locale, snippet, matches }] }
  if (p === '/api/widget/kb/search') {
    const q = url.searchParams.get('q') || '';
    asked.search.push(q);
    return json({ locale: 'en', q, results: search(q) });
  }
  // GET /article?slug(&meta=1) → { article: { id, title, slug, excerpt, content, locale, updated_at, category_id, author_name? } }
  if (p === '/api/widget/kb/article') {
    const slug = url.searchParams.get('slug');
    asked.article.push(slug);
    const a = ARTICLES.find((x) => x.slug === slug);
    if (!a) return json({ error: 'not_found' }, 404);
    const art = { id: a.id, title: a.title, slug: a.slug, excerpt: a.excerpt, content: a.content, locale: 'en', updated_at: UPDATED_AT, category_id: a.category_id };
    if (url.searchParams.get('meta') === '1') art.author_name = OP_NAME;
    return json({ article: art });
  }
  if (p.startsWith('/api/widget/kb/articles/') && p.endsWith('/feedback')) return json({ ok: true });
}

// ─── The stage plan: the camera keys (set once the field is measured) and the cursor ───
function plan() {
  return {
    cam: [{ t: 0, s: 1, fx: 540, fy: 960, cx: 540, cy: 960 }],
    cursor: { windows: [{ show: T.cursorShow, hide: T.cursorHide, fade: 0.35 }], moves: [], clicks: [] },
  };
}

/** Run fn in the page with the camera off (boxes in story px), then put it back. */
const unzoomed = (k, fn, arg) => k.page.evaluate(([src, arg]) => {
  const els = [document.querySelector('.story'), document.querySelector('gs-widget')];
  const keep = els.map((e) => e.style.transform);
  els.forEach((e) => { e.style.transform = ''; });
  try { return (0, eval)(src)(arg); } finally { els.forEach((e, i) => { e.style.transform = keep[i]; }); }
}, [fn.toString(), arg]);

const handlers = {
  open: async (e, k) => {
    await k.page.evaluate(() => document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').click());
    await k.settle();
    await k.page.evaluate(() => document.querySelector('gs-widget').shadowRoot.querySelector('.wy-tab[data-view="help"]').click());
    await k.settle();
    await k.page.clock.runFor(60); k.vms += 60;
    await k.settle();
    const ok = await k.page.evaluate(() => {
      const f = document.querySelector('gs-widget').shadowRoot.querySelector('input[data-kb-search]');
      if (!f) return false;
      f.focus();
      return true;
    });
    if (!ok) k.errors.push('no help search field');
  },
  'measure-field': async (e, k) => {
    const g = await unzoomed(k, (all) => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const f = sr.querySelector('input[data-kb-search]');
      const r = f.getBoundingClientRect();
      const wrap = f.closest('.kb-search-wrap') || f;
      const w = wrap.getBoundingClientRect();
      const cs = getComputedStyle(f);
      // the question's width as the field will draw it (story px: the widget's zoom included)
      const c = document.createElement('canvas').getContext('2d');
      c.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
      const z = r.width / f.offsetWidth;
      return { field: { x: r.left, y: r.top, w: r.width, h: r.height }, wrap: { x: w.left, y: w.top, w: w.width, h: w.height }, textW: c.measureText(all).width * z * 1.12, padR: parseFloat(cs.paddingRight) * z };
    }, Q.join(''));
    if (!g || !g.field.w) { k.errors.push('the field measured empty'); return; }
    k.geo.field = g;
    // The cold open (left to right): the field's rounded start, its search icon, on the
    // left edge; the camera eases back as the question grows so it all stays in view.
    const S0 = 2.7;
    const fy = g.wrap.y + g.wrap.h / 2;
    const left = g.field.x;                              // the text starts here (LTR)
    const wrapL = g.wrap.x;
    const S1 = Math.min(2.3, 860 / (g.textW * 0.5 + 60));
    const S2 = Math.min(1.9, 900 / (g.textW + 90));
    const mid1 = left + (g.textW * 0.5) / 2 + 20;
    const mid2 = left + g.textW / 2 + 25;
    const SY = 700;
    k.plan.cam = [
      { t: 0, s: S0, fx: wrapL, fy, cx: 28, cy: SY },
      { t: T.type1, s: S0, fx: wrapL, fy, cx: 28, cy: SY },
      { t: T.pauseStart + 0.25, s: S1, fx: mid1, fy: fy + 40, cx: 540, cy: SY },
      { t: T.type2, s: S1, fx: mid1, fy: fy + 40, cx: 540, cy: SY, hold: true },
      { t: T.typed + 0.1, s: S2, fx: mid2, fy: fy + 120, cx: 540, cy: SY + 40 },
      { t: T.pull[0], s: S2, fx: mid2, fy: fy + 120, cx: 540, cy: SY + 40 },
      { t: T.pull[1], s: 1, fx: 540, fy: 960, cx: 540, cy: 960 },
      { t: 999, s: 1, fx: 540, fy: 960, cx: 540, cy: 960 },
    ];
    console.error('field', JSON.stringify({ g, S1, S2 }));
    await k.setup();
  },
  'measure-result': async (e, k) => {
    const r = await k.boxOf('[data-kb-results] [data-kb-action="open"]');
    if (!r) { k.errors.push('no search result to open'); return; }
    const from = { x: 640, y: 1500 };
    const to = { x: r.x + r.w * 0.38, y: r.y + r.h * 0.55 };
    k.plan.cursor.moves.push({ t0: T.moveRes[0], t1: T.moveRes[1], from, c1: { x: from.x - 60, y: from.y - 80 }, c2: { x: to.x + 120, y: to.y + 160 }, to });
    k.plan.cursor.clicks.push({ down: T.clickRes, up: T.clickRes + 0.09, x: to.x, y: to.y, size: 0.9 });
    await k.setup();
  },
  'measure-article': async (e, k) => {
    const r = await k.boxOf('.kb-article-body');
    const h = await k.boxOf('.art h1');
    const pn = await k.boxOf('.panel.visible');
    if (!r || !h || !pn) { k.errors.push('no article on screen'); return; }
    // x from the panel (the article view may still be sliding in), y from the article
    const fx = pn.x + pn.w / 2, fy = (h.y + r.y + r.h) / 2;
    const cam = k.plan.cam.filter((c) => c.t < T.push[0]);
    cam.push({ t: T.push[0], s: 1, fx: 540, fy: 960, cx: 540, cy: 960 });
    cam.push({ t: T.push[1], s: 1.32, fx, fy, cx: 540, cy: 930 });
    cam.push({ t: T.leave[0], s: 1.32, fx, fy, cx: 540, cy: 930 });
    cam.push({ t: T.leave[1], s: 1, fx: 540, fy: 960, cx: 540, cy: 960 });
    cam.push({ t: T.ending, s: 1, fx: 540, fy: 960, cx: 540, cy: 960 });
    cam.push({ t: T.ending + 0.8, s: 0.94, fx: 540, fy: 960, cx: 540, cy: 960 });
    cam.push({ t: T.rebuild - 0.01, s: 0.94, fx: 540, fy: 960, cx: 540, cy: 960 });
    cam.push({ t: T.rebuild, s: 1, fx: 540, fy: 960, cx: 540, cy: 960, hold: true });
    cam.push({ t: 999, s: 1, fx: 540, fy: 960, cx: 540, cy: 960 });
    k.plan.cam = cam;
    await k.setup();
  },
};

/** Per frame, after the widget's animations are seeked: the camera, and the widget's fade at the end. */
async function flight(t, k) {
  const fade = Math.max(0, Math.min(1, (t - T.ending) / 0.6));
  await k.page.evaluate(([t, op]) => {
    window.__stage.camera(t);
    document.querySelector('gs-widget').style.opacity = op < 1 ? String(op) : '';
  }, [t, 1 - fade * fade]);
}

const r2 = kit.r2;
kit.main({
  name: NAME, dir: __dirname, origin: ORIGIN, ws: WS, clockStart: CLOCK_START,
  zoom: ZOOM, host: HOST, panelH: PANEL_H, T, events: buildEvents(),
  launcherKit: 'rpk-kit',
  contextOptions: { locale: 'en-US', timezoneId: 'Europe/London' },
  contact: 'white-tiles',
  resetLauncher: false,
  // the launcher stays as the boot left it (shown); the animation seek's birth book still starts empty
  afterFreeze: (k) => k.page.evaluate(() => { window.__born = new Map(); }),
  api, plan, handlers, flight,
  timeline: () => ({ pause: r2(T.pauseStart), typed: r2(T.typed), pull: T.pull.map(r2), clickRes: r2(T.clickRes), push: T.push.map(r2), leave: T.leave.map(r2), poster: r2(T.poster), ending: r2(T.ending), rebuild: r2(T.rebuild), end: r2(T.end) }),
  report: () => ({ searched: asked.search, opened: asked.article }),
});
