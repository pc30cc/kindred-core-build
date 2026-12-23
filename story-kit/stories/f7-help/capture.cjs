#!/usr/bin/env node
// f7-help: the help center (knowledge base) in WebYar's REAL chat widget, recorded
// frame by frame as a 1080x1920 story. One idea: the question meets its answer.
//   1. The hook: the brand backdrop and one big search field (t1's own field, label.sr,
//      drawn larger by the stage), where the visitor's question types itself, big.
//   2. The field shrinks into its place in the real widget (Help, runtime-ext.js `kbSearch`),
//      open on a shop's page that fades in and settles around it (the one camera settle).
//      The real search-as-you-type (GET /api/widget/kb/search, match=words) has already
//      listed the answer under half a question; the words that matched light up in it
//      (marker strokes the stage draws on the measured words), and the visitor types on.
//   3. Above the window a big counter holds the support queue at «۰».
//   4. The cursor opens the answer (GET /api/widget/kb/article, meta=1), the camera leans
//      in, and «۷ روز», the answer to «چند روز»، lights up; the counter's line turns into
//      «پاسخ پیدا شد».
//   5. One pull-back: the page leaves and the lockup with the title line is built (the
//      series' final hold).
//
// Usage: node f7-help/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames]
const kit = require('../kit/widget-story.cjs');
const NAME = 'f7-help';

const ORIGIN = 'https://shop.example';
const WS = '5f0c3a2e-8b1d-4c6e-9a7f-2d4b6e8f0a1c';
const CLOCK_START = '2026-12-16T10:41:00Z'; // 14:11 in Tehran

const ZOOM = 2.05;
// the browser window sits at y 430 (under the counter); the page area (the widget's viewport) from 494
const HOST = { x: 48, y: 494, w: 984, h: 1060 };
const PANEL_H = Number(kit.opt('panel-h', 460));

// ─── The visitor's question, in two breaths (the answer is listed in the pause) ───
const Q = ['مرجوعی کالا', ' چند روز مهلت داره؟'];
const CPS = [12, 14];
const OP_NAME = 'سارا';
// the words of the first breath the answer's title holds, and the answer itself in the article
const MATCH = ['مرجوعی', 'کالا'];
const ANSWER = '۷ روز';

// ─── The help center: a fashion shop's four articles in two categories ───
const CAT_ORDERS = '0a6c1f52-3b7d-4e19-9c2a-5d8e7f601a01';
const CAT_RETURNS = '0a6c1f52-3b7d-4e19-9c2a-5d8e7f601a02';
const ARTICLES = [
  { id: '7d2e0c41-1a5b-4f3c-8e6d-9b0a1c2d3e01', slug: 'return-policy', category_id: CAT_RETURNS, sort_order: 1,
    title: 'شرایط مرجوعی و تعویض کالا',
    excerpt: 'تا ۷ روز پس از تحویل سفارش می‌توانید کالا را مرجوع یا تعویض کنید.',
    content: '<p>تا <strong>۷ روز</strong> پس از تحویل سفارش می‌توانید کالا را مرجوع یا تعویض کنید.</p>' +
      '<ul><li>کالا استفاده‌نشده و با برچسب اصلی باشد.</li><li>درخواست را از بخش «سفارش‌های من» ثبت کنید.</li><li>هزینهٔ ارسال مرجوعی با فروشگاه است.</li></ul>' +
      '<p>مبلغ کالا ظرف ۳ روز کاری به حساب شما بازمی‌گردد.</p>',
    words: ['مرجوعی', 'مرجوع', 'تعویض', 'پس', 'روز', 'مهلت', 'کالا', 'برگشت'] },
  { id: '7d2e0c41-1a5b-4f3c-8e6d-9b0a1c2d3e02', slug: 'shipping-time', category_id: CAT_ORDERS, sort_order: 2,
    title: 'زمان ارسال سفارش',
    excerpt: 'سفارش‌های تهران ۱ تا ۲ روز کاری و سایر شهرها ۲ تا ۴ روز کاری می‌رسند.',
    content: '<p>سفارش‌های تهران ۱ تا ۲ روز کاری و سایر شهرها ۲ تا ۴ روز کاری می‌رسند.</p>',
    words: ['ارسال', 'روز', 'زمان', 'کی', 'سفارش'] },
  { id: '7d2e0c41-1a5b-4f3c-8e6d-9b0a1c2d3e03', slug: 'size-guide', category_id: CAT_RETURNS, sort_order: 3,
    title: 'راهنمای انتخاب سایز',
    excerpt: 'جدول سایز هر کالا در صفحهٔ همان کالا آمده است.',
    content: '<p>جدول سایز هر کالا در صفحهٔ همان کالا آمده است.</p>',
    words: ['سایز', 'اندازه', 'کالا', 'تعویض'] },
  { id: '7d2e0c41-1a5b-4f3c-8e6d-9b0a1c2d3e04', slug: 'order-tracking', category_id: CAT_ORDERS, sort_order: 4,
    title: 'پیگیری سفارش با کد رهگیری',
    excerpt: 'کد رهگیری پس از ارسال برایتان پیامک می‌شود.',
    content: '<p>کد رهگیری پس از ارسال برایتان پیامک می‌شود.</p>',
    words: ['پیگیری', 'رهگیری', 'سفارش', 'کد'] },
];
const CATEGORIES = [
  { id: CAT_ORDERS, name: 'سفارش و ارسال', slug: 'orders', description: null, icon: 'truck', sort_order: 1 },
  { id: CAT_RETURNS, name: 'مرجوعی و تعویض', slug: 'returns', description: null, icon: 'refresh', sort_order: 2 },
];
const UPDATED_AT = '2026-12-13T08:20:00Z';

// ─── The timeline (story seconds) ───
const T = {
  open: 0,             // the panel opens on Help, hidden; the big field is on screen from the first frame
  type1: 0.5,          // the first breath, typed big
  measure: 1.0,        // the real field, measured once the panel has settled
};
function buildEvents() {
  const ev = [];
  const at = (t, kind, data) => ev.push({ t: Math.round(t * 1000) / 1000, kind, data });
  at(T.open, 'open');
  at(T.measure, 'measure-field');
  let t = T.type1;
  T.chars = [];
  let typed = '';
  const type = (i) => {
    const chars = Array.from(Q[i]);
    for (let c = 0; c < chars.length; c++) {
      const jitter = ((c * 37 + i * 11) % 7 - 3) * 0.006;
      at(t, 'char', chars[c]);
      typed += chars[c];
      T.chars.push({ t: Math.round(t * 1000) / 1000, s: typed });
      t += 1 / CPS[i] + jitter + (chars[c] === ' ' ? 0.03 : 0);
    }
  };
  type(0);
  T.typed1 = t;
  T.m = [t + 0.3, t + 1.25];               // the big field shrinks into the real one
  T.world = [T.m[0] + 0.1, T.m[1] + 0.3];   // the page and the widget are revealed from the field outwards
  T.swap = [T.m[1], T.m[1] + 0.14];         // the big field gives way to the real one
  T.chipIn = T.m[1] + 0.1;                  // the counter drops in
  T.mark1 = [T.m[1] + 0.35, T.m[1] + 0.7];  // the matched words light up in the listed answer, 0.2 s apart
  t = T.mark1[1] + 0.2 * (MATCH.length - 1) + 0.25;
  T.type2 = t;
  type(1);
  T.typed = t;
  T.cursorShow = T.typed + 0.5;
  T.moveRes = [T.cursorShow + 0.05, T.cursorShow + 0.9];
  T.clickRes = T.moveRes[1] + 0.16;         // pressed for 0.18 s, the row's press state
  T.upRes = T.clickRes + 0.18;
  T.cursorHide = T.upRes + 0.28;
  T.push = [T.upRes + 0.45, T.upRes + 1.65]; // lean in on the article
  T.mark3 = [T.push[1] + 0.2, T.push[1] + 0.6]; // «۷ روز»: the answer
  T.answered = T.mark3[1] - 0.05;
  T.poster = T.answered + 1.6;
  T.pull = [T.answered + 3.6, T.answered + 5.0]; // one pull-back, into the ending
  T.ending = T.pull[0] + 0.55;
  T.rebuild = T.pull[1] + 0.1;
  T.end = T.rebuild + 2.2 + 2.3;
  at(T.chipIn, 'story-class', 'chip-in');
  at(T.swap[0], 'host-class', { remove: 'q-hidden' });
  at(T.moveRes[0] - 0.02, 'measure-result');
  at(T.clickRes, 'down');
  at(T.upRes, 'up-open');
  at(T.cursorHide + 0.5, 'park');
  at(T.push[0] - 0.02, 'measure-article');
  at(T.answered, 'story-class', 'answered');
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
    brandName: 'وب‌یار', platformName: 'وب‌یار',
    poweredBy: { text: 'قدرت گرفته از', brand: 'وب‌یار', url: 'https://webyar.ai' },
    showPoweredBy: true, edition: 'iran', platformBrandName: 'وب‌یار', calendar: 'persian', timeZone: 'Asia/Tehran',
    primaryColor: '#3B82F6', secondaryColor: '#6366f1',
    logoUrl: `${ORIGIN}/${NAME}/workspace-logo.svg`,
    launcherText: 'با ما گفتگو کنید', welcomeMessage: 'سلام! چطور می‌توانیم کمکتان کنیم؟',
    replyTimeText: null, greetingMessage: '', placeholderText: '', offlineMessage: '',
    position: 'bottom-right', locale: 'fa', widgetLanguage: 'fa', theme: 'modern',
    fab: { icon: 'chat', helpIcon: 'help_circle', shape: 'circle', label: '', chatLabel: '', helpLabel: '', scale: 100, iconColor: '#ffffff', textColor: '#ffffff', animation: false, imageUrl: null },
    features: { chat: true, knowledgeBase: true, visitorTracking: false },
    preChat: null,
    availability: { state: 'online', liveChatEnabled: true, next_open_at: null },
    attachments: { enabled: true, maxSizeMb: 10, allowedMimes: ['image/png', 'image/jpeg', 'application/pdf'], maxCount: 1, voiceNotesEnabled: true },
    composer: { emojiEnabled: true }, readReceipts: { enabled: true },
    supportMode: 'human_first', defaultMode: 'chat', mobileBehavior: 'bottom_sheet', autoOpenDelay: 0,
    showLogo: true, showTeamAvatars: true, workspaceName: 'وب‌یار', teamMembers: TEAM, onlineOperators: 0,
    templateId: 't1', templateOptions: TEMPLATE_OPTIONS,
    runtimeUrl: w('runtime.js'), styleUrl: w('runtime.css'), callRuntimeUrl: w('runtime-call.js'),
    presentationRegistryUrl: w('presentation-registry.js'), presentationUrl: w('presentation-t1.js'),
    presentationStyleUrl: w('presentation-t1.css'), presentationSkinUrl: null,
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
const list = (a) => ({ id: a.id, title: a.title, slug: a.slug, excerpt: a.excerpt, category_id: a.category_id, sort_order: a.sort_order, locale: 'fa' });
/** services/knowledge-base/widgetSearch.ts's words: split on spaces and punctuation, 2+ letters. */
const words = (q) => String(q).replace(/[؟?!.،,؛:«»]/g, ' ').split(/\s+/).filter((w) => w.length >= 2);
function search(q) {
  const ws = words(q);
  const rows = [];
  for (const a of ARTICLES) {
    const m = ws.filter((w) => a.words.some((x) => x.startsWith(w) || w.startsWith(x)) || a.title.includes(w));
    if (m.length) rows.push({ a, m });
  }
  rows.sort((x, y) => y.m.length - x.m.length || x.a.sort_order - y.a.sort_order);
  return rows.slice(0, 8).map(({ a, m }) => ({ id: a.id, title: a.title, slug: a.slug, excerpt: a.excerpt, locale: 'fa', snippet: a.excerpt, matches: m }));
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
    return json({ locale: 'fa', categories: CATEGORIES.map((c) => ({ ...c, article_count: ARTICLES.filter((a) => a.category_id === c.id).length })), articles: ARTICLES.map(list), article_total: ARTICLES.length });
  }
  if (p === '/api/widget/kb/articles') {
    const cid = url.searchParams.get('category_id');
    return json({ articles: ARTICLES.filter((a) => !cid || a.category_id === cid).map(list), next_offset: null });
  }
  // GET /search?q&match=words → { locale, q, results: [{ id, title, slug, excerpt, locale, snippet, matches }] }
  if (p === '/api/widget/kb/search') {
    const q = url.searchParams.get('q') || '';
    asked.search.push(q);
    return json({ locale: 'fa', q, results: search(q) });
  }
  // GET /article?slug(&meta=1) → { article: { id, title, slug, excerpt, content, locale, updated_at, category_id, author_name? } }
  if (p === '/api/widget/kb/article') {
    const slug = url.searchParams.get('slug');
    asked.article.push(slug);
    const a = ARTICLES.find((x) => x.slug === slug);
    if (!a) return json({ error: 'not_found' }, 404);
    const art = { id: a.id, title: a.title, slug: a.slug, excerpt: a.excerpt, content: a.content, locale: 'fa', updated_at: UPDATED_AT, category_id: a.category_id };
    if (url.searchParams.get('meta') === '1') art.author_name = OP_NAME;
    return json({ article: art });
  }
  if (p.startsWith('/api/widget/kb/articles/') && p.endsWith('/feedback')) return json({ ok: true });
}

// ─── The stage plan: the camera keys, the big field, the marks and the cursor (set once measured) ───
function plan() {
  return {
    cam: [{ t: 0, s: 1, fx: 540, fy: 960, cx: 540, cy: 960 }],
    // until the real field is measured, the big field alone (its landing is filled in then)
    hook: { big: BIG, real: { ...BIG }, m: [99, 100], world: [T.world[0], T.world[1]], swap: [99, 100], chars: T.chars, dir: DIR, placeholder: '', line: '#0B7D6C', halo: 'rgba(22,199,168,.19)', font: null },
    marks: [],
    fieldCaret: { t0: T.swap[0], t1: T.clickRes },
    cursor: { windows: [{ show: T.cursorShow, hide: T.cursorHide, fade: 0.35 }], moves: [], clicks: [] },
  };
}
// the big field of the opening: t1's label.sr at 4.4 px a unit (62 px text), 936 px wide
const BIG = { cx: 540, cy: 900, w: 936, u: 4.4 };
const DIR = 'rtl';

/** Run fn in the page with the camera off (boxes in story px), then put it back. */
const unzoomed = (k, fn, arg) => k.page.evaluate(([src, arg]) => {
  const els = [document.querySelector('.story'), document.querySelector('gs-widget')];
  const keep = els.map((e) => e.style.transform);
  els.forEach((e) => { e.style.transform = ''; });
  try { return (0, eval)(src)(arg); } finally { els.forEach((e, i) => { e.style.transform = keep[i]; }); }
}, [fn.toString(), arg]);

const SHADOW = '.launcher.lk-kit.s1-covered svg.chat-icon.lk-kit-glyph{opacity:0;transition:none}' +
  // the real field, hidden while the big one flies into its place (host class q-hidden), then
  // faded in under it frame by frame (--q-op, set by flight below)
  ':host(.q-hidden) .kb-search-wrap .sr{opacity:0!important}.kb-search-wrap .sr{opacity:var(--q-op,1)}';

const handlers = {
  open: async (e, k) => {
    await k.page.evaluate(() => document.querySelector('gs-widget').classList.add('q-hidden'));
    await k.page.evaluate(() => document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').click());
    await k.settle();
    await k.page.evaluate(() => document.querySelector('gs-widget').shadowRoot.querySelector('.wy-tab[data-view="help"]').click());
    await k.settle();
    await k.page.clock.runFor(60); k.vms += 60;
    await k.settle();
    const st = await k.page.evaluate(() => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const f = sr.querySelector('input[data-kb-search]');
      if (!f) return null;
      f.focus();
      const cs = getComputedStyle(f), lb = getComputedStyle(f.closest('.sr'));
      return { placeholder: f.getAttribute('placeholder') || '', family: cs.fontFamily, weight: cs.fontWeight, color: cs.color, shadow: lb.boxShadow };
    });
    if (!st) { k.errors.push('no help search field'); return; }
    Object.assign(k.plan.hook, { placeholder: st.placeholder, font: { family: st.family, weight: st.weight } });
    console.error('field style', JSON.stringify(st));
    await k.setup();
  },
  'measure-field': async (e, k) => {
    const g = await unzoomed(k, () => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const f = sr.querySelector('input[data-kb-search]');
      const lb = f.closest('.sr');
      const r = lb.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height, u: r.height / 44, shadow: getComputedStyle(lb).boxShadow };
    });
    if (!g || !g.w) { k.errors.push('the field measured empty'); return; }
    const real = { cx: g.x + g.w / 2, cy: g.y + g.h / 2, w: g.w, u: g.u };
    // the focused field's own colours (its inset accent line, its halo), for the big one
    const cols = (g.shadow || '').match(/(rgba?|oklab|oklch|lab|lch|color)\([^)]*\)/g) || [];
    if (cols.length >= 2) { k.plan.hook.line = cols[0]; k.plan.hook.halo = cols[1]; }
    Object.assign(k.plan.hook, { real, m: T.m, swap: T.swap });
    // the one settle: the page and the widget arrive 8 % large and settle around the landing field
    k.plan.cam = [
      { t: 0, s: 1.08, fx: real.cx, fy: real.cy, cx: real.cx, cy: real.cy },
      { t: T.m[0], s: 1.08, fx: real.cx, fy: real.cy, cx: real.cx, cy: real.cy },
      { t: T.m[1], s: 1, fx: real.cx, fy: real.cy, cx: real.cx, cy: real.cy },
      { t: 999, s: 1, fx: 540, fy: 960, cx: 540, cy: 960 },
    ];
    // the words of the first breath that the listed answer holds
    const RES = '[data-kb-results] [data-kb-action="open"]';
    k.plan.marks = [
      ...MATCH.map((word, i) => ({ sel: RES, word, t0: T.mark1[0] + 0.2 * i, t1: T.mark1[1] + 0.2 * i, until: T.upRes, dir: DIR })),
      { sel: '.kb-article-body strong', word: ANSWER, t0: T.mark3[0], t1: T.mark3[1], dir: DIR },
    ];
    console.error('field', JSON.stringify(g));
    await k.setup();
  },
  'measure-result': async (e, k) => {
    const r = await k.boxOf('[data-kb-results] [data-kb-action="open"]');
    if (!r) { k.errors.push('no search result to open'); return; }
    // in from the left, beside the panel, straight onto the answer (no other row under the way)
    const to = { x: r.x + r.w * 0.3, y: r.y + r.h * 0.58 };
    const from = { x: 96, y: to.y + 330 };
    const m = { t0: T.moveRes[0], t1: T.moveRes[1], from, c1: { x: 84, y: to.y + 60 }, c2: { x: 130, y: to.y + 2 }, to };
    k.plan.cursor.moves.push(m);
    const other = await k.page.evaluate(() => {
      const els = [...document.querySelector('gs-widget').shadowRoot.querySelectorAll('[data-kb-results] [data-kb-action="open"]')].slice(1);
      if (!els.length) return null;
      const a = els[0].getBoundingClientRect(), b = els[els.length - 1].getBoundingClientRect();
      return { l: a.left, t: a.top, r: a.right, b: b.bottom };
    });
    k.offRows('answer', m, other);
    k.plan.cursor.clicks.push({ down: T.clickRes, up: T.upRes, x: to.x, y: to.y, size: 0.9 });
    await k.setup();
  },
  // the release opens the article; the in-memory answer is painted before the next frame
  'up-open': async (e, k) => {
    await k.page.mouse.up();
    await k.settle();
    await k.page.clock.runFor(4); k.vms += 4;
    await k.settle();
  },
  'measure-article': async (e, k) => {
    const pn = await k.boxOf('.panel.visible');
    const h = await k.boxOf('.art h1');
    if (!pn || !h) { k.errors.push('no article on screen'); return; }
    // lean in: the panel 1.2x, its top under the counter, centred
    const S = 1.2, top = 424;
    const fx = pn.x + pn.w / 2, fy = pn.y;
    const cam = k.plan.cam.filter((c) => c.t < T.push[0]);
    cam.push({ t: T.push[0], s: 1, fx: 540, fy: 960, cx: 540, cy: 960 });
    cam.push({ t: T.push[1], s: S, fx, fy, cx: 540, cy: top });
    cam.push({ t: T.pull[0], s: S, fx, fy, cx: 540, cy: top });
    cam.push({ t: T.pull[1], s: 0.94, fx: 540, fy: 960, cx: 540, cy: 960 });
    cam.push({ t: T.rebuild - 0.01, s: 0.94, fx: 540, fy: 960, cx: 540, cy: 960 });
    cam.push({ t: T.rebuild, s: 1, fx: 540, fy: 960, cx: 540, cy: 960, hold: true });
    cam.push({ t: 999, s: 1, fx: 540, fy: 960, cx: 540, cy: 960 });
    k.plan.cam = cam;
    console.error('article', JSON.stringify({ pn, h }));
    await k.setup();
  },
};

/** Per frame, after the widget's animations are seeked: the camera, the big field, the marks, the fades. */
async function flight(t, k) {
  // at the end the panel goes first (0.35 s), then the page leaves under it
  const fade = Math.max(0, Math.min(1, (t - T.ending) / 0.35));
  const bad = await k.page.evaluate(([t, endOp, check, SAFE_TOP]) => {
    window.__stage.camera(t);
    const h = window.__stage.hook(t);
    const w = document.querySelector('gs-widget');
    const op = Math.min(h.world, endOp);
    w.style.opacity = op < 1 ? String(op) : '';
    w.style.setProperty('--q-op', String(h.qop == null ? 0 : h.qop));
    window.__stage.marks(t);
    document.querySelector('.marks').style.opacity = op < 1 ? String(op) : '';
    window.__safeTop = SAFE_TOP;
    return check ? window.__textCheck() : null;
  }, [t, 1 - fade * fade * (3 - 2 * fade), CHECK, Number(kit.opt('safe-top', 250))]);
  if (bad && bad.length) for (const b of bad) {
    const key = b.text;
    const c = checked.get(key) || { text: key, frames: 0, first: t, last: t, minY: 1e9, maxY: -1e9, minX: 1e9, maxX: -1e9 };
    c.frames++; c.last = t; c.minY = Math.min(c.minY, b.y0); c.maxY = Math.max(c.maxY, b.y1); c.minX = Math.min(c.minX, b.x0); c.maxX = Math.max(c.maxX, b.x1);
    checked.set(key, c);
  }
}

// ─── --check: every visible text's box against the safe area (y 250–1580, x 72–1008), every frame ───
const CHECK = kit.has('check');
const checked = new Map();
function textCheck() {
  window.__textCheck = function () {
    const out = [];
    const cv = window.__tcv || (window.__tcv = document.createElement('canvas').getContext('2d'));
    const vis = (el) => {
      // opacity and visibility up the tree (into the host for the shadow root); the clip boxes
      let op = 1, clip = { l: -1e9, t: -1e9, r: 1e9, b: 1e9 }, e = el;
      const cs0 = getComputedStyle(el);
      if (cs0.visibility === 'hidden') return null;
      while (e) {
        const cs = getComputedStyle(e);
        if (cs.display === 'none') return null;
        op *= parseFloat(cs.opacity);
        if (e !== el && /(hidden|clip|auto|scroll)/.test(cs.overflow + cs.overflowX + cs.overflowY)) {
          const r = e.getBoundingClientRect();
          clip = { l: Math.max(clip.l, r.left), t: Math.max(clip.t, r.top), r: Math.min(clip.r, r.right), b: Math.min(clip.b, r.bottom) };
        }
        e = e.parentElement || (e.getRootNode && e.getRootNode().host) || null;
      }
      return op > 0.04 ? clip : null;
    };
    const scan = (root) => {
      const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = tw.nextNode())) {
        if (!n.nodeValue.trim()) continue;
        const el = n.parentElement;
        if (!el || /^(SCRIPT|STYLE|TITLE)$/.test(el.tagName)) continue;
        const clip = vis(el);
        if (!clip) continue;
        const r = document.createRange(); r.selectNodeContents(n);
        for (const b of r.getClientRects()) {
          const x0 = Math.max(b.left, clip.l, 0), x1 = Math.min(b.right, clip.r, 1080), y0 = Math.max(b.top, clip.t, 0), y1 = Math.min(b.bottom, clip.b, 1920);
          if (x1 - x0 < 1 || y1 - y0 < 1) continue;   // clipped away or off screen
          // the ink, not the font's box: the text's own ascent and descent (canvas metrics),
          // placed on the font box the range reports (its scale includes zoom and camera)
          const cs = getComputedStyle(el);
          cv.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
          const mt = cv.measureText(n.nodeValue.trim());
          const fb = mt.fontBoundingBoxAscent + mt.fontBoundingBoxDescent;
          const k = (b.bottom - b.top) / (fb || 1);
          const it = b.top + (mt.fontBoundingBoxAscent - mt.actualBoundingBoxAscent) * k;
          const ib = b.top + (mt.fontBoundingBoxAscent + mt.actualBoundingBoxDescent) * k;
          const iy0 = Math.max(it, clip.t), iy1 = Math.min(ib, clip.b);
          if (iy1 - iy0 < 1) continue;
          if (iy0 < (window.__safeTop || 250) || iy1 > 1580 || x0 < 72 || x1 > 1008) out.push({ text: n.nodeValue.trim().slice(0, 40), x0, x1, y0: iy0, y1: iy1 });
        }
      }
    };
    scan(document.body);
    const sr = document.querySelector('gs-widget') && document.querySelector('gs-widget').shadowRoot;
    if (sr) scan(sr);
    // the inputs' values and placeholders are not text nodes
    for (const f of [...document.querySelectorAll('input'), ...(sr ? sr.querySelectorAll('input') : [])]) {
      if (!vis(f)) continue;
      const b = f.getBoundingClientRect();
      if (b.width < 1 || !(f.value || f.placeholder)) continue;
      if (b.top < 250 || b.bottom > 1580 || b.left < 72 || b.right > 1008) out.push({ text: 'input:' + (f.value || f.placeholder).slice(0, 30), x0: b.left, x1: b.right, y0: b.top, y1: b.bottom });
    }
    return out;
  };
}

const r2 = kit.r2;
kit.main({
  name: NAME, dir: __dirname, origin: ORIGIN, ws: WS, clockStart: CLOCK_START,
  zoom: ZOOM, host: HOST, panelH: PANEL_H, T, events: buildEvents(),
  contact: 'white-tiles',
  resetLauncher: false,
  shadowCss: SHADOW,
  initScripts: [textCheck],
  // the launcher stays as the boot left it (shown); the animation seek's birth book still starts empty
  afterFreeze: (k) => k.page.evaluate(() => { window.__born = new Map(); }),
  api, plan, handlers, flight,
  timeline: () => ({ typed1: r2(T.typed1), m: T.m.map(r2), type2: r2(T.type2), typed: r2(T.typed), clickRes: r2(T.clickRes), push: T.push.map(r2), mark3: T.mark3.map(r2), poster: r2(T.poster), pull: T.pull.map(r2), ending: r2(T.ending), rebuild: r2(T.rebuild), end: r2(T.end) }),
  report: () => ({ searched: asked.search, opened: asked.article, ...(CHECK ? { textOutside: [...checked.values()].map((c) => ({ ...c, first: r2(c.first), last: r2(c.last), minY: Math.round(c.minY), maxY: Math.round(c.maxY), minX: Math.round(c.minX), maxX: Math.round(c.maxX) })) } : {}) }),
});
