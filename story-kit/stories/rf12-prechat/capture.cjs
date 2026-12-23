#!/usr/bin/env node
// rf12-prechat: the RESPOK edition of f12-prechat (RESPOK.md): the pre-chat form in RESPOK's
// REAL chat widget (International edition, template t1-intl, RESPOK's launcher), in English,
// left to right, name and email. A 1080x1920 story. One idea: an anonymous visitor becomes a known customer.
//   1. The cold hook: the operator's side, alone and big: a contact card that reads
//      “Anonymous visitor”, every row a blank.
//   2. The card goes up to its place and the shop's page rises under it, the real widget open
//      on its chat: t1's pre-chat one question at a time (template option prechatMode 'steps',
//      runtime-late.js `prechatSteps`), asked by the team in the thread.
//   3. The visitor answers the name; the real step says “Saved”, and a copy of the answer
//      peels off the bubble and lands in the card's “Name” row; the card takes the name.
//   4. The email the same way (the widget asks it by the first name); the details go to the
//      server (POST /api/widget/identity/prechat) and the card turns “Identified”.
//   5. The chat opens; the visitor asks, and the team answers by name.
//   6. The page and the card leave; the lockup with the title line (the series' final hold).
//
// Usage: node rf12-prechat/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames] [--check]
const kit = require('../kit/widget-story.cjs');
const NAME = 'rf12-prechat';

const ORIGIN = 'https://shop.example';
const WS = '5f0c3a2e-8b1d-4c6e-9a7f-2d4b6e8f0a1c';
const CLOCK_START = '2026-12-16T10:41:00Z'; // 14:11 in Tehran

const ZOOM = 2.05;
// the browser window at y 600 (under the card); its page area from 664 to 1560
const HOST = { x: 48, y: 664, w: 984, h: 896 };
const PANEL_H = Number(kit.opt('panel-h', 424));

// ─── The words ───
const NAME_V = 'Maya Collins';
const PHONE_V = 'maya@example.com';
const Q = 'Hi, when will my order arrive?';
const OP_NAME = 'Sara';
const A = 'Hi Maya, welcome! Your order will arrive tomorrow.';

// ─── The timeline (story seconds) ───
const T = { open: 0, typeName: 3.45 };
function buildEvents() {
  const ev = [];
  const at = (t, kind, data) => ev.push({ t: Math.round(t * 1000) / 1000, kind, data });
  at(T.open, 'open');
  const type = (s, t, cps) => {
    const chars = Array.from(s);
    for (let c = 0; c < chars.length; c++) {
      at(t, 'char', chars[c]);
      t += 1 / cps + ((c * 37) % 7 - 3) * 0.006 + (chars[c] === ' ' ? 0.03 : 0) + (chars[c] === '،' ? 0.08 : 0);
    }
    return t;
  };
  let t = type(NAME_V, T.typeName, 11);
  T.enterName = t + 0.3;
  at(T.enterName, 'enter');
  T.fly1 = [T.enterName + 0.55, T.enterName + 1.55];
  at(T.fly1[0] - 0.02, 'measure-fly', { i: 0 });
  at(T.fly1[1] - 0.06, 'story-class', 'got-name');
  T.typePhone = T.fly1[1] + 0.2;
  t = type(PHONE_V, T.typePhone, 14);
  T.enterPhone = t + 0.3;
  at(T.enterPhone, 'enter');
  // the details are on their way to the server (held, a network's moment) while the phone flies
  T.fly2 = [T.enterPhone + 0.3, T.enterPhone + 1.3];
  at(T.fly2[0] - 0.12, 'measure-fly', { i: 1 });
  at(T.fly2[1] - 0.1, 'release');
  at(T.fly2[1] - 0.06, 'story-class', 'got-phone');
  T.known = T.fly2[1] + 0.25;
  at(T.known, 'story-class', 'known');
  T.typeQ = T.known + 0.6;
  t = type(Q, T.typeQ, 17);
  T.send = t + 0.25;
  at(T.send, 'enter');
  T.typing = T.send + 0.4;
  at(T.typing, 'typing');
  T.answer = T.typing + 1.1;
  at(T.answer, 'answer');
  at(T.answer + 0.35, 'story-class', 'named');
  T.poster = T.answer + 1.0;
  T.ending = T.answer + 2.6;
  T.rebuild = T.ending + 0.85;
  T.end = T.rebuild + 2.2 + 2.3;
  at(T.ending, 'story-class', 'ending');
  at(T.rebuild, 'story-class', 'rebuild');
  ev.sort((a, b) => a.t - b.t);
  return ev;
}

// ─── The widget's config (configSnapshot.ts's shape), as f7-help's, the pre-chat asked in steps ───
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
    features: { chat: true, knowledgeBase: false, visitorTracking: false },
    // configSnapshot.ts buildPreChatConfig: the platform leaves the fields to the workspace
    preChat: { name: { enabled: true, mode: 'workspace' }, email: { enabled: true, mode: 'workspace' }, phone: { enabled: false, mode: 'workspace' } },
    availability: { state: 'online', liveChatEnabled: true, next_open_at: null },
    attachments: { enabled: true, maxSizeMb: 10, allowedMimes: ['image/png', 'image/jpeg', 'application/pdf'], maxCount: 1, voiceNotesEnabled: true },
    composer: { emojiEnabled: true }, readReceipts: { enabled: true },
    supportMode: 'human_first', defaultMode: 'chat', mobileBehavior: 'bottom_sheet', autoOpenDelay: 0,
    showLogo: true, showTeamAvatars: true, workspaceName: 'RESPOK', teamMembers: TEAM, onlineOperators: 1,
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
const TEMPLATE_OPTIONS = { navStyle: 'vb', navMode: 'active', topics: [], prechatMode: 'steps', csat: true, transcriptEmail: false };
const OPERATOR = { name: OP_NAME, avatar: null, online: true };
const TEAM = [OPERATOR, { name: 'Alex', avatar: null, online: true }, { name: 'Nora', avatar: null, online: false }];

/** The stand-in for Centrifugo: the team's typing and messages, pushed from the recorder. */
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
// routes/widgetIdentity.ts: GET /identity/me → { visitor_id, is_new_visitor, identity_state, contact, prechat }
// (prechat: services/widget/prechatEffective.ts, shared/prechatPolicy.ts EffectivePrechat)
const PRECHAT = { ask_name: true, ask_email: true, ask_phone: false, require_name: true, require_email: true, require_phone: false, verify_email: false, verify_phone: false, timing: 'always' };
const VISITOR = 'b3f1c2d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const CONTACT = 'c8a2e4f6-1b3d-4c5e-9f7a-2b4d6e8f0a1c';
const server = { messages: [], conversation: null, contact: null, posted: [] };
let releasePost = null;
async function early({ p, method }, k) {
  if (!(p.endsWith('/api/widget/identity/prechat') && method === 'POST')) return undefined;
  await new Promise((r) => { releasePost = r; });
  k.log.fulfilled++;
  return undefined;
}
async function api({ p, url, method, json, body }, k) {
  if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
    return json({ session_token: 'story-token', workspace_id: WS, protocol: 3, is_new_visitor: true, availability: { state: 'online' }, config: widgetConfig() });
  }
  if (p === '/api/widget/config') return json(widgetConfig());
  if (p.includes('/api/widget/identity/me')) {
    const c = server.contact;
    return json({ visitor_id: VISITOR, is_new_visitor: !c, identity_state: c ? 'identified' : 'anonymous', contact: c ? { id: CONTACT, name: c.name, email: c.email, phone: null, avatar_url: null } : null, prechat: PRECHAT });
  }
  if (p.endsWith('/api/widget/identity/prechat') && method === 'GET') return json(PRECHAT);
  // POST /identity/prechat → { success, visitor_id, contact_id, conversations_merged, is_new_contact }
  if (p.endsWith('/api/widget/identity/prechat') && method === 'POST') {
    const b = body();
    server.posted.push(b);
    if (b.workspace_id !== WS || !b.name) return json({ error: 'name_required', field: 'name' }, 400);
    if (!b.email) return json({ error: 'email_required', field: 'email' }, 400);
    server.contact = { name: b.name, email: b.email };
    return json({ success: true, visitor_id: VISITOR, contact_id: CONTACT, conversations_merged: 0, is_new_contact: true });
  }
  if (p.includes('/api/widget/identity/history')) return json({ conversation_id: null, messages: [] });
  if (p.includes('/api/widget/conversations') && p.endsWith('/read')) return json({ ok: true });
  if (p.includes('/api/widget/conversations') && p.endsWith('/reactions')) return json({ reactions: {}, at: 1 });
  if (p.includes('/api/widget/conversations') && p.endsWith('/csat')) return json({ closed_id: null, rateable: false, rating: null, operator: null, subject: null, transcript: { available: false, to: null } });
  if (p.includes('/api/widget/conversations')) {
    const c = server.conversation;
    return json({ conversations: c ? [{ id: c.id, status: 'open', preview: c.preview, unreadCount: 0, outbound: false, updatedAt: c.at, lastMessageAt: c.at, attachmentKind: null, operatorName: null, operatorAvatar: null, operatorOnline: true }] : [] });
  }
  if (p.includes('/api/widget/history')) {
    const cid = url.searchParams.get('conversation_id') || '';
    return json({ messages: server.conversation && cid === server.conversation.id ? server.messages : [], assigned_operator: server.messages.some((m) => m.role === 'agent') ? OPERATOR : null });
  }
  if (p.includes('/api/widget/poll')) return json({ conversation_id: server.conversation ? server.conversation.id : null, messages: [] });
  if (p.endsWith('/api/widget/message') && method === 'POST') {
    const b = body();
    const id = `v${server.messages.length + 1}-0000-4000-8000-000000000000`;
    const at = await k.nowIso();
    if (!server.conversation) server.conversation = { id: 'c-story', at, preview: '' };
    server.conversation.at = at; server.conversation.preview = b.text || b.content || '';
    server.messages.push({ id, role: 'visitor', sender_type: 'contact', text: b.text || b.content || '', time: at, conversation_id: 'c-story' });
    return json({ ok: true, conversation_id: 'c-story', message_id: id });
  }
  if (p.includes('/api/realtime/connect')) return json({ vendor: 'centrifugo', token: 't', ws_url: 'wss://realtime.shop.example', capabilities: { supportsTyping: true, supportsRealtime: true } });
  if (p.includes('/api/widget/ai-agent/qna-suggestions')) return json({ questions: [] });
  if (p.endsWith('/api/widget/queue')) return json({ position: null, wait_minutes: null });
  // routes/widgetDepartments.ts: no departments → mode general
  if (p.endsWith('/api/widget/departments/visible')) return json({ mode: 'general', channel: url.searchParams.get('channel') || 'chat', default_department_id: null, visible_departments: [] });
}

function plan() {
  return {
    cam: [{ t: 0, s: 1, fx: 540, fy: 960, cx: 540, cy: 960 }],
    flies: [],
    cursor: { windows: [], moves: [], clicks: [] },
  };
}

const SHADOW = kit.COVERED_RPK;

const handlers = {
  open: async (e, k) => {
    await k.page.evaluate(() => document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').click());
    await k.settle();
    // the lazy modules (runtime-late.js: the steps) in before the chat starts
    for (let i = 0; i < 20; i++) { await k.page.clock.runFor(100); await k.settle(); }
    const st = await k.page.evaluate(() => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const home = sr.querySelector('[data-home-action="chat"]');
      if (home && home.getBoundingClientRect().width) home.click();
      return !!home;
    });
    await k.settle();
    await k.page.clock.runFor(60); k.vms += 60;
    await k.settle();
    const ok = await k.page.evaluate(() => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const f = sr.querySelector('[data-prechat-step-input]');
      if (f) f.focus();
      return !!f;
    });
    console.error('open', JSON.stringify({ home: st, step: ok }));
    if (!ok) k.errors.push('no pre-chat step on screen');
  },
  'measure-fly': async (e, k) => {
    const i = e.data.i;
    const f = await k.page.evaluate((i) => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const bs = [...sr.querySelectorAll('.panel.visible .msg.visitor')].filter((b) => b.getBoundingClientRect().width > 0);
      const b = bs[bs.length - 1];
      if (!b) return null;
      const r = b.getBoundingClientRect(), z = r.width / b.offsetWidth, cs = getComputedStyle(b);
      const v = document.querySelectorAll('.ccard .cc-row .v b')[i];
      const vr = v.getBoundingClientRect(), vs = getComputedStyle(v);
      const bg = (cs.backgroundColor.match(/[\d.]+/g) || [11, 138, 120]).slice(0, 3).join(',');
      return {
        text: b.textContent.trim(),
        from: { x: r.left, y: r.top, w: r.width, h: r.height, bg, color: cs.color, font: cs.fontWeight + ' ' + cs.fontFamily, fs: parseFloat(cs.fontSize) * z, lh: parseFloat(cs.lineHeight) * z,
          pad: (parseFloat(cs.paddingTop) * z) + 'px ' + (parseFloat(cs.paddingRight) * z) + 'px ' + (parseFloat(cs.paddingBottom) * z) + 'px ' + (parseFloat(cs.paddingLeft) * z) + 'px', radius: (parseFloat(cs.borderTopLeftRadius) * z) + 'px', bgImage: cs.backgroundImage },
        to: { x: vr.left, y: vr.top, w: vr.width, h: vr.height, color: vs.color, fs: parseFloat(vs.fontSize), text: v.textContent },
      };
    }, i);
    if (!f) { k.errors.push('no visitor bubble to fly'); return; }
    console.error('fly', JSON.stringify(f));
    const T0 = i === 0 ? T.fly1 : T.fly2;
    k.plan.flies.push({ i, t0: T0[0], t1: T0[1], text: f.text, from: f.from, to: f.to, bow: 60, anchor: 'left' });
    await k.setup();
  },
  release: async (e, k) => {
    if (!releasePost) { k.errors.push('the pre-chat was never posted'); return; }
    releasePost(); releasePost = null;
    await k.settle();
  },
  typing: async (e, k) => {
    const ids = server.messages.filter((m) => m.role === 'visitor').map((m) => m.id);
    await k.page.evaluate((ids) => { window.__gsSeen({ conversation_id: 'c-story', message_ids: ids, seen_at: new Date().toISOString() }); window.__gsTyping({ actor: 'agent' }); }, ids);
    await k.settle();
  },
  answer: async (e, k) => {
    const at = await k.nowIso();
    const row = { id: 'a1-0000-4000-8000-000000000000', role: 'agent', sender_type: 'agent', sender_name: OPERATOR.name, sender_avatar: null, text: A, time: at, conversation_id: 'c-story' };
    server.messages.push(row);
    await k.push([row]);
    await k.settle();
  },
};

/** Per frame: the widget fades in with the page and out with it; the answers in flight. */
async function flight(t, k) {
  const inK = Math.max(0, Math.min(1, (t - 2.45) / 0.55));
  const outK = Math.max(0, Math.min(1, (t - T.ending) / 0.35));
  const ss = (x) => x * x * (3 - 2 * x);
  const op = Math.min(ss(inK), 1 - ss(outK));
  const bad = await k.page.evaluate(([t, op, check]) => {
    window.__stage.camera(t);
    const w = document.querySelector('gs-widget');
    w.style.opacity = op < 1 ? String(op) : '';
    window.__stage.flies(t);
    return check ? window.__textCheck() : null;
  }, [t, op, CHECK]);
  if (bad && bad.length) for (const b of bad) {
    const c = checked.get(b.text) || { text: b.text, frames: 0, first: t, last: t, minY: 1e9, maxY: -1e9, minX: 1e9, maxX: -1e9 };
    c.frames++; c.last = t; c.minY = Math.min(c.minY, b.y0); c.maxY = Math.max(c.maxY, b.y1); c.minX = Math.min(c.minX, b.x0); c.maxX = Math.max(c.maxX, b.x1);
    checked.set(b.text, c);
  }
}

// ─── --check: every visible text's ink box against the safe area, every frame (f7-help's) ───
const CHECK = kit.has('check');
const checked = new Map();
const textCheck = require('./textcheck.cjs');

const r2 = kit.r2;
kit.main({
  name: NAME, dir: __dirname, origin: ORIGIN, ws: WS, clockStart: CLOCK_START,
  zoom: ZOOM, host: HOST, panelH: PANEL_H, T, events: buildEvents(), server,
  launcherKit: 'rpk-kit', contextOptions: { locale: 'en-US', timezoneId: 'Europe/London' },
  contact: 'white-tiles', resetLauncher: false, shadowCss: SHADOW, fakeDriver: FAKE_DRIVER,
  initScripts: [textCheck],
  afterFreeze: (k) => k.page.evaluate(() => { window.__born = new Map(); }),
  early, api, plan, handlers, flight,
  timeline: () => ({ enterName: r2(T.enterName), fly1: T.fly1.map(r2), enterPhone: r2(T.enterPhone), fly2: T.fly2.map(r2), known: r2(T.known), send: r2(T.send), answer: r2(T.answer), poster: r2(T.poster), ending: r2(T.ending), rebuild: r2(T.rebuild), end: r2(T.end) }),
  report: () => ({ posted: server.posted, ...(CHECK ? { textOutside: [...checked.values()].map((c) => ({ ...c, first: r2(c.first), last: r2(c.last), minY: Math.round(c.minY), maxY: Math.round(c.maxY), minX: Math.round(c.minX), maxX: Math.round(c.maxX) })) } : {}) }),
});
