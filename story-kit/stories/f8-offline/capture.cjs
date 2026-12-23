#!/usr/bin/env node
// f8-offline: the message left while the team is away, in WebYar's REAL chat widget,
// recorded frame by frame as a 1080x1920 story. One idea: night turns to morning.
//   1. Cold open, 23:40: the widget is already open on a fashion shop's page, and the team
//      is away (availability `offline`, offline_mode `capture_message`, back at 09:00). Above
//      the browser window a sky arc holds the moon and a clock chip («۲۳:۴۰ · خارج از ساعت
//      کاری»). The visitor types a question into the open composer (t1's away thread,
//      runtime-late.js `awayThread`) and sends it: POST /api/widget/offline-messages is
//      answered in the route's shape and t1 draws the bubble («ارسال شد») and the automated
//      reply under it (presentation-t1-x.js awayReplyHtml; visitor email is off on the
//      platform, so it says the answer will appear here, in this chat).
//   2. A sealed envelope lifts off the visitor's bubble and waits at the top of the sky arc.
//   3. The night passes: the moon sets behind the window, the sun rises, the clock runs to
//      09:00. The page's own clock jumps there too (page.clock.fastForward): the widget's due
//      timer asks GET /api/widget/availability again, which now answers `online`, and the
//      widget's header turns online by itself.
//   4. The envelope comes down into the thread and opens; the operator types and the team's
//      answer arrives over realtime in the same conversation, timed 9:00.
//   5. The page leaves and the lockup with the title line is built (the series' final hold).
//
// Usage: node f8-offline/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames] [--check]
const kit = require('../kit/widget-story.cjs');
const NAME = 'f8-offline';

const ORIGIN = 'https://shop.example';
const WS = '5f0c3a2e-8b1d-4c6e-9a7f-2d4b6e8f0a1c';
const CLOCK_START = '2026-12-16T20:05:00Z';           // installed at 23:35 Tehran
const STORY_START = Date.parse('2026-12-16T20:09:57Z'); // story t=0 is 23:39:57 Tehran
const NEXT_OPEN = '2026-12-17T05:30:00.000Z';           // the team is back at 09:00 Tehran
// the morning: 31 s after the opening (the widget's due timer waits up to 30 s past it)
const MORNING = Date.parse(NEXT_OPEN) + 31000;

const ZOOM = 2.05;
// the browser window sits at y 480 (under the sky); the page area (the widget's viewport) from 544
const HOST = { x: 48, y: 544, w: 984, h: 1010 };
const PANEL_H = Number(kit.opt('panel-h', 436));

// ─── The words ───
const Q = 'سلام، این پالتو سایز L هم دارید؟';
const CPS = 14;
const OP_NAME = 'سارا';
const A = 'صبح بخیر! بله، سایز L این پالتو موجود است و همین حالا می‌توانید سفارش دهید.';

// ─── The timeline (story seconds) ───
const T = { open: 0, type: 0.55 };
function buildEvents() {
  const ev = [];
  const at = (t, kind, data) => ev.push({ t: Math.round(t * 1000) / 1000, kind, data });
  at(T.open, 'open');
  let t = T.type;
  const chars = Array.from(Q);
  T.chars = [];
  for (let c = 0; c < chars.length; c++) {
    const jitter = ((c * 37) % 7 - 3) * 0.006;
    at(t, 'char', chars[c]);
    t += 1 / CPS + jitter + (chars[c] === ' ' ? 0.03 : 0) + (chars[c] === '،' ? 0.1 : 0);
  }
  T.typed = t;
  T.send = t + 0.3;
  T.env = { seal: [T.send + 0.75, T.send + 1.2], lift: [T.send + 1.3, T.send + 2.3] }; // over the bubble, then up to the arc
  T.night = [T.env.lift[1] + 0.25, T.env.lift[1] + 3.35];   // moon down, sun up, clock 23:40 → 09:00
  T.dawn = T.night[1];
  T.drop = [T.dawn + 0.55, T.dawn + 1.4];                    // the envelope comes down into the thread
  T.openEnv = [T.drop[1], T.drop[1] + 0.45];
  T.typing = T.drop[1] + 0.15;
  T.answer = T.typing + 1.15;
  T.poster = T.answer + 1.3;
  T.pull = [T.answer + 2.9, T.answer + 4.3];
  T.ending = T.pull[0] + 0.55;
  T.rebuild = T.pull[1] + 0.1;
  T.end = T.rebuild + 2.2 + 2.3;
  at(T.send, 'enter');
  at(T.env.seal[0] - 0.03, 'measure-bubble');
  at(T.night[0], 'story-class', 'night-run');
  at(T.dawn, 'morning');
  at(T.dawn, 'story-class', 'day');
  at(T.drop[0] - 0.03, 'measure-land');
  at(T.typing, 'typing');
  at(T.answer, 'answer');
  at(T.ending, 'story-class', 'ending');
  at(T.rebuild, 'story-class', 'rebuild');
  ev.sort((a, b) => a.t - b.t);
  return ev;
}

// ─── The workspace's availability (services/widget/availability.ts, wire shape) ───
const AWAY = {
  state: 'offline', reason: 'outside_hours', next_open_at: NEXT_OPEN, timezone: 'Asia/Tehran',
  offline_mode: 'capture_message', labels: { online: 'آنلاین هستیم', offline: 'آفلاین هستیم' }, offline_message: '', liveChatEnabled: true,
};
const OPEN = { ...AWAY, state: 'online', reason: 'within_hours', next_open_at: null };
const avail = () => (server.morning ? OPEN : AWAY);

// ─── The widget's config (configSnapshot.ts's shape), as f7-help's ───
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
    availability: avail(),
    visitorEmail: false,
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
// the team's three members (no photos: the silhouette); Sara answers in the morning
const TEAM = [{ name: OP_NAME, avatar: null, online: true }, { name: '', avatar: null, online: true }, { name: '', avatar: null, online: true }];
const OPERATOR = { name: OP_NAME, avatar: null, online: true };

/** The stand-in realtime driver: the team's typing and messages (f6-rating's). */
const FAKE_DRIVER = `window.__gs_mod_rt_centrifugo = { create: function (ctx, resolved, hooks) {
  window.__gsTyping = function (p) { hooks.onTyping({ payload: p || { actor: 'agent' } }); };
  window.__gsMessage = function (rows) { hooks.onMessage({ messages: rows }); };
  window.__gsSeen = function (p) { hooks.onSeen && hooks.onSeen(p); };
  return {
    connect: function () { hooks.onConnectionState('online'); },
    disconnect: function () {},
    subscribeConversation: function (cid) { setTimeout(function () { hooks.onSubscribed && hooks.onSubscribed({ conversationId: cid }); }, 0); },
    unsubscribeConversation: function () {},
    sendTyping: function () {},
    getCapabilities: function () { return { supportsTyping: true, supportsRealtime: true }; },
    hasCapability: function (k) { return k === 'supportsTyping' || k === 'supportsRealtime'; },
    getDriverName: function () { return 'centrifugo'; }
  };
} };`;

// ─── The in-memory API ───
const CID = 'c3f1a2b4-5d6e-4f70-8a9b-0c1d2e3f4a5b';
const server = { messages: [], conversation: null, morning: false };
const asked = { offline: [], availability: [] };

async function api({ p, url, method, json, body }, k) {
  if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
    return json({ session_token: 'story-token', workspace_id: WS, protocol: 3, is_new_visitor: true, availability: avail(), config: widgetConfig() });
  }
  if (p === '/api/widget/config') return json(widgetConfig());
  // routes/widget.ts GET /availability → { availability }
  if (p === '/api/widget/availability') { asked.availability.push(server.morning ? 'online' : 'offline'); return json({ availability: avail() }); }
  if (p.includes('/api/widget/identity/me')) return json({ identity_state: 'anonymous', contact: null });
  if (p.includes('/api/widget/identity/history')) return json({ conversation_id: server.conversation ? CID : null, messages: [] });
  if (p.includes('/api/widget/conversations') && p.endsWith('/read')) return json({ ok: true });
  if (p.includes('/api/widget/conversations') && p.endsWith('/csat')) return json({ closed_id: null, rateable: false, rating: null, operator: null, subject: null, transcript: { available: false, to: null } });
  if (p.includes('/api/widget/conversations') && p.endsWith('/reactions')) return json({ reactions: {}, at: 1 });
  if (p.includes('/api/widget/conversations')) {
    const c = server.conversation;
    return json({ conversations: c ? [{ id: CID, status: 'open', preview: c.preview, unreadCount: 0, outbound: false, updatedAt: c.at, lastMessageAt: c.at, attachmentKind: null, operatorName: null, operatorAvatar: null, operatorOnline: server.morning }] : [] });
  }
  if (p.includes('/api/widget/history')) {
    const cid = url.searchParams.get('conversation_id') || '';
    return json({ messages: cid === CID ? server.messages : [], assigned_operator: server.messages.some((m) => m.role === 'agent') ? OPERATOR : null });
  }
  if (p.includes('/api/widget/poll')) return json({ conversation_id: server.conversation ? CID : null, messages: [] });
  // POST /offline-messages → { ok, captured, conversation_id, transitioning, message_id } (routes/widget.ts)
  if (p === '/api/widget/offline-messages' && method === 'POST') {
    const b = body();
    asked.offline.push(b.message);
    if (b.message !== Q) k.errors.push('offline message ' + JSON.stringify(b));
    const at = await k.nowIso();
    const id = 'f8a1b2c3-0000-4000-8000-000000000001';
    server.conversation = { at, preview: b.message };
    server.messages.push({ id, role: 'visitor', sender_type: 'contact', text: b.message, time: at, created_at: at, conversation_id: CID, client_message_id: b.client_message_id, metadata: { source: 'offline_capture' } });
    return json({ ok: true, captured: true, conversation_id: CID, transitioning: false, message_id: id });
  }
  if (p.endsWith('/api/widget/message') && method === 'POST') { k.errors.push('a /message POST while away'); return json({ error: 'no' }, 400); }
  if (p.includes('/api/realtime/connect')) return json({ vendor: 'centrifugo', token: 't', ws_url: 'wss://realtime.shop.example', capabilities: { supportsTyping: true, supportsRealtime: true } });
  if (p.includes('/api/widget/ai-agent/qna-suggestions')) return json({ questions: [] });
  if (p.includes('/api/widget/kb/categories')) return json({ locale: 'fa', categories: [], articles: [], article_total: 0 });
  if (p.endsWith('/api/widget/queue')) return json({ position: null, wait_minutes: null });
}

// ─── The stage plan ───
function plan() {
  return {
    cam: [{ t: 0, s: 1, fx: 540, fy: 960, cx: 540, cy: 960 }],
    sky: { night: T.night, dawn: T.dawn, from: 23 * 60 + 40, to: 24 * 60 + 9 * 60 },
    env: null,
    cursor: { windows: [], moves: [], clicks: [] },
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
    await k.page.clock.runFor(600); k.vms += 600;
    await k.settle();
    const ok = await k.page.evaluate(() => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const b = sr.querySelector('[data-home-action="chat"]') || sr.querySelector('.wy-tab[data-view="chat"]');
      if (!b) return false;
      b.click();
      return true;
    });
    await k.settle();
    await k.page.clock.runFor(400); k.vms += 400;
    await k.settle();
    let f = null;
    for (let i = 0; i < 20 && !f; i++) {
      if (i) {
        await k.page.evaluate(() => {
          const sr = document.querySelector('gs-widget').shadowRoot;
          if (!sr.querySelector('.panel.visible')) sr.querySelector('.launcher').click();
          // the leave-a-message form, drawn before the away thread was ready: back home, then the chat again
          const back = sr.querySelector('.panel.visible [data-fb="message"]') && sr.querySelector('.panel.visible [data-view-back]');
          if (back) { back.click(); return; }
          const b = sr.querySelector('[data-home-action="chat"]');
          if (b && !sr.querySelector('[data-msg-input]')) b.click();
        });
        await k.page.clock.runFor(100); k.vms += 100; await k.settle();
      }
      f = await k.page.evaluate(() => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const i = sr.querySelector('[data-msg-input]');
      if (!i || i.disabled) return null;
      i.focus();
      const r = i.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
      });
    }
    if (!f) { k.errors.push('the composer is not open while away'); return; }
    // the story opens on the open widget: everything the opening played is already finished
    await k.page.evaluate(() => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      for (const a of new Set([...document.getAnimations(), ...sr.getAnimations()])) {
        if (a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('.story')) continue;
        try { a.finish(); } catch (_) {}
        window.__born.set(a, -100);
      }
    });
    // the one settle: the page arrives 4 % large, centred on the composer, and settles by 1.3 s
    const real = await unzoomed(k, () => {
      const r = document.querySelector('gs-widget').shadowRoot.querySelector('[data-msg-input]').getBoundingClientRect();
      return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    });
    k.plan.cam = [
      { t: 0, s: 1.04, fx: real.cx, fy: real.cy, cx: real.cx, cy: real.cy },
      { t: 1.3, s: 1, fx: real.cx, fy: real.cy, cx: real.cx, cy: real.cy },
      { t: T.pull[0], s: 1, fx: 540, fy: 960, cx: 540, cy: 960 },
      { t: T.pull[1], s: 0.94, fx: 540, fy: 960, cx: 540, cy: 960 },
      { t: T.rebuild - 0.01, s: 0.94, fx: 540, fy: 960, cx: 540, cy: 960 },
      { t: T.rebuild, s: 1, fx: 540, fy: 960, cx: 540, cy: 960, hold: true },
      { t: 999, s: 1, fx: 540, fy: 960, cx: 540, cy: 960 },
    ];
    await k.setup();
  },
  'measure-bubble': async (e, k) => {
    const b = await k.boxOf('.panel.visible .msg-row.visitor .msg');
    if (!b) { k.errors.push('no visitor bubble'); return; }
    const sent = await k.page.evaluate(() => !!document.querySelector('gs-widget').shadowRoot.querySelector('.panel.visible .away-reply'));
    if (!sent) k.errors.push('no automated reply under the message');
    k.plan.env = { from: { x: b.x + b.w / 2, y: b.y + b.h / 2, w: b.w, h: b.h }, park: { x: 540, y: 300 }, seal: T.env.seal, lift: T.env.lift, drop: T.drop, open: T.openEnv };
    await k.setup();
  },
  // the morning: the page's clock jumps to 09:00:31; the widget's own due timer asks for the availability again
  morning: async (e, k) => {
    server.morning = true;
    const now = await k.page.evaluate(() => Date.now());
    await k.page.clock.fastForward(MORNING - now);
    await k.settle();
    await k.page.clock.runFor(50); k.vms += 50;
    await k.settle();
    const st = await k.page.evaluate(() => !!document.querySelector('gs-widget').shadowRoot.querySelector('.panel.visible .away'));
    if (st) k.errors.push('the header still says away after the morning');
  },
  'measure-land': async (e, k) => {
    const r = await k.boxOf('.panel.visible .away-reply .msg');
    if (!r) { k.errors.push('no automated reply to land under'); return; }
    // under the automated reply, on the team's side (left), where the team's answer will be
    // (the typing row that follows scrolls the thread up by about its own height: it takes this place)
    k.plan.env.land = { x: r.x + 70, y: r.y + r.h - 20 };
    await k.setup();
  },
  typing: async (e, k) => {
    const ids = server.messages.filter((m) => m.role === 'visitor').map((m) => m.id);
    await k.page.evaluate((ids) => { window.__gsSeen({ conversation_id: 'c3f1a2b4-5d6e-4f70-8a9b-0c1d2e3f4a5b', message_ids: ids, seen_at: new Date().toISOString() }); window.__gsTyping({ actor: 'agent', name: 'سارا' }); }, ids);
    await k.settle();
  },
  answer: async (e, k) => {
    const at = await k.nowIso();
    const row = { id: 'f8a1b2c3-0000-4000-8000-000000000002', role: 'agent', sender_type: 'agent', sender_name: OP_NAME, sender_avatar: null, text: A, time: at, created_at: at, conversation_id: CID };
    server.messages.push(row);
    await k.page.evaluate((r) => window.__gsMessage([r]), row);
    await k.settle();
  },
};

/** Per frame: the camera, the sky, the envelope, the end fade, the safe-area check. */
async function flight(t, k) {
  const fade = Math.max(0, Math.min(1, (t - T.ending) / 0.35));
  const bad = await k.page.evaluate(([t, endOp, check]) => {
    window.__stage.camera(t);
    window.__stage.sky(t);
    const w = document.querySelector('gs-widget');
    w.style.opacity = endOp < 1 ? String(endOp) : '';
    return check ? window.__textCheck() : null;
  }, [t, 1 - fade * fade * (3 - 2 * fade), CHECK]);
  if (bad && bad.length) for (const b of bad) {
    const key = b.text;
    const c = checked.get(key) || { text: key, frames: 0, first: t, last: t, minY: 1e9, maxY: -1e9, minX: 1e9, maxX: -1e9 };
    c.frames++; c.last = t; c.minY = Math.min(c.minY, b.y0); c.maxY = Math.max(c.maxY, b.y1); c.minX = Math.min(c.minX, b.x0); c.maxX = Math.max(c.maxX, b.x1);
    checked.set(key, c);
  }
}

// ─── --check: every visible text's box against the safe area (y 250–1580, x 72–1008), every frame (f7-help's) ───
const CHECK = kit.has('check');
const checked = new Map();
function textCheck() {
  window.__textCheck = function () {
    const out = [];
    const cv = window.__tcv || (window.__tcv = document.createElement('canvas').getContext('2d'));
    const vis = (el) => {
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
          if (x1 - x0 < 1 || y1 - y0 < 1) continue;
          const cs = getComputedStyle(el);
          cv.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
          const mt = cv.measureText(n.nodeValue.trim());
          const fb = mt.fontBoundingBoxAscent + mt.fontBoundingBoxDescent;
          const k = (b.bottom - b.top) / (fb || 1);
          const it = b.top + (mt.fontBoundingBoxAscent - mt.actualBoundingBoxAscent) * k;
          const ib = b.top + (mt.fontBoundingBoxAscent + mt.actualBoundingBoxDescent) * k;
          const iy0 = Math.max(it, clip.t), iy1 = Math.min(ib, clip.b);
          if (iy1 - iy0 < 1) continue;
          if (iy0 < 250 || iy1 > 1580 || x0 < 72 || x1 > 1008) out.push({ text: n.nodeValue.trim().slice(0, 40), x0, x1, y0: iy0, y1: iy1 });
        }
      }
    };
    scan(document.body);
    const sr = document.querySelector('gs-widget') && document.querySelector('gs-widget').shadowRoot;
    if (sr) scan(sr);
    for (const f of [...document.querySelectorAll('input,textarea'), ...(sr ? sr.querySelectorAll('input,textarea') : [])]) {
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
  zoom: ZOOM, host: HOST, panelH: PANEL_H, T, events: buildEvents(), server,
  fakeDriver: FAKE_DRIVER,
  contact: 'white-tiles',
  resetLauncher: false,
  shadowCss: '',
  initScripts: [textCheck],
  afterFreeze: async (k) => {
    const before = await k.page.evaluate(() => Date.now());
    if (before >= STORY_START) throw new Error('the boot ran past the story clock');
    await k.page.clock.setSystemTime(STORY_START);
    await k.page.evaluate(() => { window.__born = new Map(); });
  },
  api, plan, handlers, flight,
  timeline: () => ({ typed: r2(T.typed), send: r2(T.send), lift: T.env.lift.map(r2), night: T.night.map(r2), dawn: r2(T.dawn), drop: T.drop.map(r2), typing: r2(T.typing), answer: r2(T.answer), poster: r2(T.poster), pull: T.pull.map(r2), ending: r2(T.ending), rebuild: r2(T.rebuild), end: r2(T.end) }),
  report: () => ({ offline: asked.offline, availability: asked.availability, ...(CHECK ? { textOutside: [...checked.values()].map((c) => ({ ...c, first: r2(c.first), last: r2(c.last), minY: Math.round(c.minY), maxY: Math.round(c.maxY), minX: Math.round(c.minX), maxX: Math.round(c.maxX) })) } : {}) }),
});
