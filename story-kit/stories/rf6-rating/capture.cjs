#!/usr/bin/env node
// rf6-rating: the RESPOK edition of f6-rating (RESPOK.md): the rating after the conversation
// (CSAT) in RESPOK's REAL chat widget (International edition, template t1-intl, RESPOK's
// launcher). Everything below that names WebYar's look describes f6, the original.
//
// f6-rating: the rating after the conversation (CSAT) in WebYar's REAL chat widget,
// recorded frame by frame as a 1080x1920 story. Built on s1-widget/capture.cjs (the
// team answers over the stand-in realtime driver) with f1-ai's stage (title line, a
// chip perched over the browser window).
//
// The visitor asks, the team answers, the visitor thanks them, and the operator
// closes the conversation: the server's closed line (a system row, metadata.kind
// 'conversation_closed', server/services/conversationClosedNotice.ts) arrives over
// realtime. Core (runtime.js ctx.rating) then asks GET /api/widget/conversations/:id/csat
// (answered in the route's shape: closed_id, rateable, rating, operator, subject,
// transcript) and t1 draws its real rating card (presentation-t1-x.js csatHtml, the
// template's csat option on). The cursor picks the fifth star and sends: POST …/csat
// is answered {ok, rating}, and the card shows its own thanks. The stage's device:
// the five stars lift off the card and settle into the score chip, “5 out of 5” (rf6).
//
// Usage: node s1-widget/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames]
//   outdir defaults to out/s1-widget (relative to the stories folder).
//   --only renders just those moments as PNGs (stills; the whole timeline still runs).
// Env: PW (playwright package path), CHROME (browser executable), REPO (the checkout).
const kit = require('../kit/widget-story.cjs');
const { opt, has } = kit;
const NAME = 'rf6-rating';

// ─── The site the story pretends to be on (reserved name, never resolves) ───
const ORIGIN = 'https://shop.example';
const WS = '5f0c3a2e-8b1d-4c6e-9a7f-2d4b6e8f0a1c';
const CLOCK_START = '2026-12-16T10:41:00Z'; // 14:11 in Tehran

// ─── Geometry (story px) ───
const ZOOM = 2.05;                 // the widget at 2.05x: its 14.5px message text reads ~30px
const HOST = { x: 48, y: 424, w: 984, h: 1182 }; // the browser window's page area (stage.css .site .page)
const PANEL_H = Number(kit.opt('panel-h', 489)); // f1's window (under the chip)

// ─── The conversation ───
const Q = [
  'Hi, when will my order ship?',
  'Great, thank you!',
];
const A = [
  'Hi! Your order ships today, and we’ll text you the tracking\u00A0code.',
];
const OP_NAME = 'Sara';

// ─── The timeline (story seconds) ───
// The intro is f1's: the lockup builds 0–3.05 s and fades 3.6–4.0 s; the website and the
// chip rise at 4.05 s; so everything from the flight on is s1's, S later.
const S = 0.88;
const T = {
  fly: { start: 3.4 + S, land: 4.28 + S },   // the mark leaves the lockup and lands on the launcher's glyph
  enter: 4.0 + S,            // the launcher's first reveal: the loader's playFabEntry rise (280 ms), done as the mark lands
  cursorShow: 4.65 + S,
  move1: [4.7 + S, 5.55 + S],  // to the launcher (real hover on arrival)
  click1: 5.95 + S,          // press; release 0.09 s later → the real widget opens
  move2: [6.58 + S, 7.1 + S],  // to the home's start-chat button
  click2: 7.22 + S,
  move3: [7.42 + S, 7.82 + S], // into the composer
  click3: 7.9 + S,
  cursorHide: 8.1 + S,
  typeStart: 8.12 + S,
};
const CPS = [22, 17];            // the visitor's typing speed per message (chars per second)
const AFTER_SEND_TYPING = 0.35;  // the team starts typing
const TYPING_FOR = 1.0;
const READ = 1.4;                // after the answer lands, before the visitor writes their thanks
const RATE = {
  close: 1.0,     // the thanks → the operator closes (the closed line arrives)
  csatWait: 0.25, // GET …/csat answered (a network's moment)
  look: 0.9,      // the card alone, then the cursor comes
  toStar: 0.75,   // the glide to the fifth star
  press: 0.12,
  toSend: 0.55,   // the send button shows under the stars; the glide to it
  post: 0.3,      // POST …/csat answered: the card's thanks
  lift: 0.55,     // the thanks → the first star lifts off the card
  gap: 0.12,      // between the stars
  dur: 0.8,       // one star's flight
};
// The ending (s1's): the cursor closes the panel with its real X, the launcher comes
// back, the mark flies back to the centre and the lockup builds again with the title.
const END = {
  read: 1.2,      // the score, before the cursor comes back (the poster is just before)
  toX: 0.8,       // the cursor's glide to the panel's X
  press: 0.13,    // arrival → press
  beat: 1.2,      // release → the mark leaves the launcher
  flight: 1.2,    // the hand-over and the flight back to the centre
  rebuild: 2.2,   // the lockup builds again with the title line (f1's)
  hold: 2.25,     // the final frame, still but for the halo's breath (SERIES-FIX §2)
};

function buildEvents() {
  const ev = [];
  const at = (t, kind, data) => ev.push({ t: Math.round(t * 1000) / 1000, kind, data });
  at(T.enter, 'reveal');     // RESPOK's button has no ping
  // the real glyph waits under the landing mark: one glyph on screen while the button rises (no double image)
  at(T.enter + 0.001, 'launcher-class', 's1-covered');
  at(T.fly.land, 'uncover');
  at(T.click1, 'down');
  at(T.click1 + 0.09, 'up');
  at(T.move2[0] - 0.02, 'measure-start');
  at(T.click2, 'down');
  at(T.click2 + 0.09, 'up');
  at(T.move3[0] - 0.02, 'measure-input');
  at(T.click3, 'down');
  at(T.click3 + 0.09, 'up');
  at(T.cursorHide + 0.4, 'park');
  let t = T.typeStart;
  const type = (i) => {
    const chars = Array.from(Q[i]);
    for (let c = 0; c < chars.length; c++) {
      const jitter = ((c * 37 + i * 11) % 7 - 3) * 0.006;   // a little human unevenness, deterministic
      at(t, 'char', chars[c]);
      t += 1 / CPS[i] + jitter + (chars[c] === ' ' ? 0.02 : 0) + (chars[c] === ',' ? 0.08 : 0);
    }
    t += 0.22;
    at(t, 'enter', i);
  };
  type(0);
  const typingAt = t + AFTER_SEND_TYPING;
  at(typingAt, 'typing', 0);
  T.answer = typingAt + TYPING_FOR;
  at(T.answer, 'answer', 0);
  t = T.answer + READ;
  type(1);
  T.thanks = t;
  at(t + 0.45, 'seen');
  // ── the close and the rating ──
  T.close = t + RATE.close;
  at(T.close, 'close');
  at(T.close + RATE.csatWait, 'release', 'csat-get');
  T.cursor2Show = T.close + RATE.csatWait + RATE.look;
  T.moveStar = [T.cursor2Show + 0.05, T.cursor2Show + 0.05 + RATE.toStar];
  T.clickStar = T.moveStar[1] + RATE.press;
  T.moveSend = [T.clickStar + 0.25, T.clickStar + 0.25 + RATE.toSend];
  T.clickSend = T.moveSend[1] + RATE.press;
  T.rated = T.clickSend + 0.09 + RATE.post;
  T.cursor2Hide = T.clickSend + 0.3;
  at(T.moveStar[0] - 0.02, 'measure-star');
  at(T.clickStar, 'down');
  at(T.clickStar + 0.09, 'up');
  at(T.moveSend[0] - 0.02, 'measure-send');
  at(T.clickSend, 'down');
  at(T.clickSend + 0.09, 'up');
  at(T.rated, 'release', 'csat-post');
  at(T.cursor2Hide + 0.5, 'park');
  T.lift = T.rated + RATE.lift;
  at(T.lift - 0.03, 'measure-stars');
  for (let i = 0; i < 5; i++) at(T.lift + i * RATE.gap + RATE.dur, 'story-class', 'on-' + (i + 1));
  T.scored = T.lift + 4 * RATE.gap + RATE.dur + 0.15;
  at(T.scored, 'story-class', 'scored');
  // ── the ending ──
  T.cursor3Show = T.scored + 0.7 + END.read;
  T.poster = T.scored + 1.0;
  T.move4 = [T.cursor3Show + 0.05, T.cursor3Show + 0.05 + END.toX];   // to the X
  T.click4 = T.move4[1] + END.press;
  const up4 = T.click4 + 0.09;
  T.move5 = [up4 + 0.1, up4 + 0.8];
  T.cursor3Hide = up4 + 0.15;
  const b0 = up4 + END.beat;
  T.back = { start: b0, tint: b0 + 0.16, lift: b0 + 0.28, arrive: b0 + END.flight };
  T.end = T.back.arrive + END.rebuild + END.hold;
  at(T.move4[0] - 0.02, 'measure-close');
  at(T.click4, 'down');
  at(up4, 'up');
  at(T.cursor3Hide + 0.5, 'park');
  at(b0 + 0.14, 'launcher-class', 's1-covered');
  at(b0 + 0.18, 'launcher-class', 's1-exit');
  at(b0 + 0.3, 'story-class', 'ending');
  at(T.back.arrive, 'story-class', 'rebuild');
  ev.sort((a, b) => a.t - b.t);
  return ev;
}

// ─── The widget's config (server/services/widget/configSnapshot.ts's shape) ───
function widgetConfig() {
  const w = (f) => (f ? `${ORIGIN}/widget/${f}` : null);
  return {
    enabled: true,
    workspaceId: WS,
    apiBase: ORIGIN,
    assetBase: ORIGIN,
    debugMode: false,
    brandName: 'RESPOK',
    platformName: 'RESPOK',
    // configSnapshot.ts: the International template credits the platform with its horizontal logo
    poweredBy: { text: 'Powered by', brand: 'RESPOK', url: 'https://respok.app', logo: `${ORIGIN}/brand/intl/respok-thread-horizontal-color.svg` },
    showPoweredBy: true,
    edition: 'international',
    platformBrandName: 'RESPOK',
    // shared/widgetTemplates.ts widgetDateHints('international'): Gregorian in the visitor's zone
    calendar: 'gregorian',
    timeZone: null,
    // The seeded colour: "uncustomised", which the widget reads as the brand's own
    // (shared/widgetColor.ts): RESPOK's Ink rpk-kit-brand launcher and Ink accent.
    primaryColor: '#3B82F6',
    secondaryColor: '#6366f1',
    // The workspace's own logo (respok.app's workspace is RESPOK): the Thread symbol on a Paper tile.
    logoUrl: `${ORIGIN}/rf6-rating/workspace-logo.svg`,
    launcherText: 'Chat with us',
    welcomeMessage: 'Hello! How can we help you?',
    replyTimeText: null,
    greetingMessage: '',
    placeholderText: '',
    offlineMessage: '',
    position: 'bottom-right',
    locale: 'en',
    widgetLanguage: 'en',
    theme: 'modern',
    fab: { icon: 'chat', helpIcon: 'help_circle', shape: 'circle', label: '', chatLabel: '', helpLabel: '', scale: 100, iconColor: '#ffffff', textColor: '#ffffff', animation: false, imageUrl: null },
    features: { chat: true, knowledgeBase: true, visitorTracking: false },
    preChat: null,
    availability: { state: 'online', liveChatEnabled: true, next_open_at: null },
    attachments: { enabled: true, maxSizeMb: 10, allowedMimes: ['image/png', 'image/jpeg', 'application/pdf'], maxCount: 1, voiceNotesEnabled: true },
    composer: { emojiEnabled: true },
    readReceipts: { enabled: true },
    supportMode: 'human_first',
    defaultMode: 'chat',
    mobileBehavior: 'bottom_sheet',
    autoOpenDelay: 0,
    showLogo: true,
    showTeamAvatars: true,
    workspaceName: 'RESPOK',
    teamMembers: TEAM,
    onlineOperators: 0,
    templateId: 't1-intl',
    templateOptions: TEMPLATE_OPTIONS,
    runtimeUrl: w('runtime.js'),
    styleUrl: w('runtime.css'),
    callRuntimeUrl: w('runtime-call.js'),
    presentationRegistryUrl: w('presentation-registry.js'),
    presentationUrl: w('presentation-t1.js'),
    presentationStyleUrl: w('presentation-t1.css'),
    presentationSkinUrl: w('presentation-t1-intl.css'),
    presentationFontsUrl: w('presentation-default-fonts.css'),
    livekitSdkUrl: null,
    modules: {
      chat: w('runtime-chat.js'),
      kb: w('runtime-kb.js'),
      ext: w('runtime-ext.js'),
      emoji: w('runtime-emoji.js'),
      late: w('runtime-late.js'),
      extras: w('presentation-t1-x.js'),
      rt_resolver: w('runtime-rt-resolver.js'),
      rt_centrifugo: w('runtime-rt-centrifugo.js'),
      rt_supabase: w('runtime-rt-supabase.js'),
    },
    smart: { enabled: false, engineUrl: null, rules: [], aiProactive: { enabled: false, mode: 'off' } },
    aiAgent: { visitorFacing: false, providerReady: false, introCapable: false },
  };
}
// webyar.ai's options, less the one topic chip (the visitor writes instead of picking one).
const TEMPLATE_OPTIONS = { navStyle: 'vb', navMode: 'active', topics: [], prechatMode: 'card', csat: true, transcriptEmail: false };
const TEAM = [
  { name: '', avatar: null, online: true },
  { name: '', avatar: null, online: true },
  { name: '', avatar: null, online: true },
];
const OPERATOR = { name: OP_NAME, avatar: null, online: true };   // no photo: the silhouette

/** A realtime driver standing in for Centrifugo: it only carries the team's typing and messages. */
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
const server = { messages: [], conversation: null, closed: null, rating: null };
const CLOSED_ID = 'e7c1d2f3-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const held = { 'csat-get': null, 'csat-post': null };
const gate = (name) => new Promise((resolve) => { held[name] = resolve; });
const asked = { get: 0, post: 0 };
/** GET /api/widget/conversations/:id/csat (routes/widget.ts: conversationRatings.ts csatState + the transcript). */
function csatAnswer() {
  if (!server.closed) return { closed_id: null, rateable: false, rating: null, operator: null, subject: null, transcript: { available: false, to: null } };
  return { closed_id: server.closed, rateable: !server.rating, rating: server.rating, operator: { name: OP_NAME, avatar: null }, subject: 'operator', transcript: { available: false, to: null } };
}
/** The first GET after the close and the POST are held until their story moment (a network's round trip). */
async function early({ p, method, json, body }, k) {
  if (!p.includes('/api/widget/conversations') || !p.endsWith('/csat') || !server.closed) return undefined;
  if (method === 'POST') {
    const b = body();
    asked.post++;
    if (b.closed_id !== server.closed || Number(b.rating) !== 5) k.errors.push('csat POST ' + JSON.stringify(b));
    await gate('csat-post');
    k.log.fulfilled++;
    server.rating = { score: 5, comment: b.comment || null, rated_at: await k.nowIso() };
    return json({ ok: true, rating: server.rating });
  }
  if (asked.get++ === 0) { await gate('csat-get'); k.log.fulfilled++; return json(csatAnswer()); }
  return undefined;
}

async function api({ p, url, method, json, body }, k) {
  if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
    return json({ session_token: 'story-token', workspace_id: WS, protocol: 3, is_new_visitor: true, availability: { state: 'online' }, config: widgetConfig() });
  }
  if (p === '/api/widget/config') return json(widgetConfig());
  if (p.includes('/api/widget/identity/me')) return json({ identity_state: 'anonymous', contact: null });
  if (p.includes('/api/widget/identity/history')) return json({ conversation_id: null, messages: [] });
  if (p.includes('/api/widget/conversations') && p.endsWith('/read')) return json({ ok: true });
  if (p.includes('/api/widget/conversations') && p.endsWith('/csat')) return json(csatAnswer());
  if (p.includes('/api/widget/conversations') && p.endsWith('/reactions')) return json({ reactions: {}, at: 1 });
  if (p.includes('/api/widget/conversations')) {
    const c = server.conversation;
    return json({ conversations: c ? [{ id: c.id, status: server.closed ? 'closed' : 'open', preview: c.preview, unreadCount: 0, outbound: false, updatedAt: c.at, lastMessageAt: c.at, attachmentKind: null, operatorName: null, operatorAvatar: null, operatorOnline: true }] : [] });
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
  if (p.includes('/api/realtime/connect')) {
    return json({ vendor: 'centrifugo', token: 't', ws_url: 'wss://realtime.shop.example', capabilities: { supportsTyping: true, supportsRealtime: true } });
  }
  if (p.includes('/api/widget/ai-agent/qna-suggestions')) return json({ questions: [] });
  if (p.includes('/api/widget/kb/categories')) return json({ locale: 'en', categories: [], articles: [] });
  if (p.endsWith('/api/widget/queue')) return json({ position: null, wait_minutes: null });
}

// ─── The cursor plan (story px) ───
function plan(geo) {
  const { tipOnLauncher, glyph } = geo;
  const start = { x: 430, y: 1180 };
  return {
    // on the button the mark turns into the white bubble, then gives way to the real glyph
    // (the Question pill whitens as it comes over the Ink button; the drawn mark leaves once the real glyph is fully in)
    fly: { start: T.fly.start, land: T.fly.land, whiten: T.fly.land - 0.2, end: T.fly.land + 0.27, from: geo.mark },
    // the way back: from the resting launcher's glyph to the mark alone in the centre
    back: { ...T.back, from: glyph, to: geo.markAlone },
    cursor: {
      windows: [{ show: T.cursorShow, hide: T.cursorHide, fade: 0.3 }, { show: T.cursor2Show, hide: T.cursor2Hide, fade: 0.35 }, { show: T.cursor3Show, hide: T.cursor3Hide, fade: 0.45 }],
      moves: [
        { t0: T.move1[0], t1: T.move1[1], from: start, c1: { x: start.x + 170, y: start.y + 10 }, c2: { x: tipOnLauncher.x - 150, y: tipOnLauncher.y - 120 }, to: tipOnLauncher },
      ],
      clicks: [{ down: T.click1, up: T.click1 + 0.09, x: tipOnLauncher.x, y: tipOnLauncher.y, size: 1.1 }],
    },
  };
}

/** The first element matching sel in the widget (visible or not), in story px. */
const firstBox = (page, sel) => page.evaluate((sel) => {
  const b = document.querySelector('gs-widget').shadowRoot.querySelector(sel);
  if (!b) return null;
  const x = b.getBoundingClientRect();
  return { x: x.left, y: x.top, w: x.width, h: x.height };
}, sel);

// ─── This story's events ───
const handlers = {
  // The launcher's first reveal, as RESPOK's loader plays it (applyFabConfig → playFabEntry) (rs1's).
  uncover: async (e, k) => {
    await k.page.evaluate(() => document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').classList.remove('s1-covered'));
  },
  reveal: async (e, k) => {
    await k.page.evaluate(() => {
      const l = document.querySelector('gs-widget').shadowRoot.querySelector('.launcher');
      l.classList.remove('pending', 'enter'); l.classList.add('revealed');
      l.animate([{ transform: 'translateY(var(--gs-fab-exit,112px))' }, { transform: 'translateY(0)' }],
        { duration: 280, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'none' });
    });
  },
  release: async (e, k) => {
    if (!held[e.data]) { k.errors.push(e.data + ' was never asked for'); return; }
    held[e.data](); held[e.data] = null;
    await k.settle();
  },
  seen: async (e, k) => {
    const ids = server.messages.filter((m) => m.role === 'visitor').map((m) => m.id);
    await k.page.evaluate((ids) => window.__gsSeen({ conversation_id: 'c-story', message_ids: ids, seen_at: new Date().toISOString() }), ids);
    await k.settle();
  },
  // The operator closes it (the inbox PATCH to closed): the closed line, as conversationClosedNotice.ts
  // writes it and realtime/publish.ts sends it to the visitor (no ids in the metadata).
  close: async (e, k) => {
    const at = await k.nowIso();
    server.closed = CLOSED_ID;
    const row = { id: CLOSED_ID, role: 'system', sender_type: 'system', text: OP_NAME + ' closed the conversation', body: OP_NAME + ' closed the conversation',
      time: at, created_at: at, conversation_id: 'c-story', sender_name: null, sender_avatar: null,
      metadata: { kind: 'conversation_closed', by: 'agent', agent_name: OP_NAME, operator_name: OP_NAME, status: 'closed' } };
    server.messages.push(row);
    await k.page.evaluate((r) => window.__gsMessage([r]), row);
    await k.settle();
  },
  'measure-star': async (e, k) => {
    const r = await k.boxOf('[data-csat] [data-csat-rate="5"]');
    if (!r) { k.errors.push('no fifth star on the rating card'); return; }
    const from = { x: 600, y: 1500 };
    const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.55 };
    k.plan.cursor.moves.push({ t0: T.moveStar[0], t1: T.moveStar[1], from, c1: { x: from.x + 40, y: from.y - 60 }, c2: { x: to.x - 60, y: to.y + 140 }, to });
    k.plan.cursor.clicks.push({ down: T.clickStar, up: T.clickStar + 0.09, x: to.x, y: to.y, size: 0.7 });
    await k.setup();
  },
  'measure-send': async (e, k) => {
    const r = await k.boxOf('[data-csat] [data-csat-submit]');
    if (!r) { k.errors.push('no send button on the rating card'); return; }
    const from = k.lastTo();
    const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.55 };
    k.plan.cursor.moves.push({ t0: T.moveSend[0], t1: T.moveSend[1], from, c1: { x: from.x + 20, y: from.y + 60 }, c2: { x: to.x + 60, y: to.y - 60 }, to });
    k.plan.cursor.clicks.push({ down: T.clickSend, up: T.clickSend + 0.09, x: to.x, y: to.y, size: 0.8 });
    await k.setup();
  },
  'measure-stars': async (e, k) => {
    const from = await k.page.evaluate(() => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      return Array.prototype.map.call(sr.querySelectorAll('[data-csat] .stars i'), (el) => { const x = el.getBoundingClientRect(); return { x: x.left, y: x.top, w: x.width, h: x.height }; });
    });
    if (from.length !== 5) { k.errors.push('the rated card shows ' + from.length + ' stars'); return; }
    // in LTR the card's star 1 is the leftmost, and so is the chip's first slot
    from.sort((a, b) => a.x - b.x);
    const to = await k.page.evaluate(() => window.__stage.slots());
    k.plan.stars = { from, to, t0: [0, 1, 2, 3, 4].map((i) => T.lift + i * RATE.gap), dur: RATE.dur };
    await k.setup();
  },
  'measure-start': async (e, k) => {
    const { plan } = k, tipOnLauncher = k.geo.tipOnLauncher;
    const r = await firstBox(k.page, '[data-home-action="chat"]');
    if (!r) { k.errors.push('no start-chat button on home'); return; }
    const to = { x: r.x + r.w * 0.42, y: r.y + r.h * 0.56 };
    plan.cursor.moves.push({ t0: T.move2[0], t1: T.move2[1], from: tipOnLauncher, c1: { x: tipOnLauncher.x - 60, y: tipOnLauncher.y - 160 }, c2: { x: to.x + 120, y: to.y + 120 }, to });
    plan.cursor.clicks.push({ down: T.click2, up: T.click2 + 0.09, x: to.x, y: to.y, size: 0.9 });
    await k.setup();
  },
  'measure-input': async (e, k) => {
    const { plan } = k;
    const r = await firstBox(k.page, '[data-msg-input]');
    if (!r) { k.errors.push('no composer'); return; }
    const from = k.lastTo();
    const to = { x: r.x + r.w * 0.55, y: r.y + r.h * 0.5 };
    plan.cursor.moves.push({ t0: T.move3[0], t1: T.move3[1], from, c1: { x: from.x + 40, y: from.y + 140 }, c2: { x: to.x + 60, y: to.y - 120 }, to });
    plan.cursor.clicks.push({ down: T.click3, up: T.click3 + 0.09, x: to.x, y: to.y, size: 0.7 });
    await k.setup();
  },
  'measure-close': async (e, k) => {
    const { plan } = k;
    // the X in the conversation's header (the panel's own close button)
    const r = await k.boxOf('.panel.visible [data-panel-close]');
    if (!r) { k.errors.push('no close button in the open panel'); return; }
    const from = k.lastTo();
    const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.55 };
    plan.cursor.moves.push({ t0: T.move4[0], t1: T.move4[1], from, c1: { x: from.x - 40, y: from.y - 120 }, c2: { x: to.x + 110, y: to.y + 170 }, to });
    plan.cursor.clicks.push({ down: T.click4, up: T.click4 + 0.09, x: to.x, y: to.y, size: 0.8 });
    plan.cursor.moves.push({ t0: T.move5[0], t1: T.move5[1], from: to, c1: { x: to.x + 15, y: to.y + 30 }, c2: { x: to.x + 40, y: to.y + 80 }, to: { x: to.x + 50, y: to.y + 95 }, ease: 'out' });
    await k.setup();
  },
  typing: async (e, k) => {
    // The team has read it (the visitor's ticks turn to seen), then types.
    const ids = server.messages.filter((m) => m.role === 'visitor').map((m) => m.id);
    await k.page.evaluate((ids) => { window.__gsSeen({ conversation_id: 'c-story', message_ids: ids, seen_at: new Date().toISOString() }); window.__gsTyping({ actor: 'agent' }); }, ids);
    await k.settle();
  },
  answer: async (e, k) => {
    const at = await k.nowIso();
    const row = { id: `a${e.data + 1}-0000-4000-8000-000000000000`, role: 'agent', sender_type: 'agent', sender_name: OPERATOR.name, sender_avatar: null, text: A[e.data], time: at, conversation_id: 'c-story' };
    server.messages.push(row);
    await k.page.evaluate((r) => window.__gsMessage([r]), row);
    await k.settle();
  },
};

const r2 = kit.r2;
kit.main({
  name: NAME, dir: __dirname, origin: ORIGIN, ws: WS, clockStart: CLOCK_START,
  zoom: ZOOM, host: HOST, panelH: PANEL_H, T, events: buildEvents(), server,
  fakeDriver: FAKE_DRIVER, early, api, plan, handlers,
  launcherKit: 'rpk-kit',
  contextOptions: { locale: 'en-US', timezoneId: 'Europe/London' },
  // the poster (T.poster) is the open conversation (just before the cursor heads for the X), not the closing logo
  timeline: () => ({ answer: r2(T.answer), close: r2(T.close), clickStar: r2(T.clickStar), clickSend: r2(T.clickSend), rated: r2(T.rated), scored: r2(T.scored), poster: r2(T.poster), cursorBack: r2(T.cursor3Show), clickX: r2(T.click4), handOver: r2(T.back.start), landCentre: r2(T.back.arrive), logoSettled: r2(T.back.arrive + END.rebuild), end: r2(T.end) }),
});
