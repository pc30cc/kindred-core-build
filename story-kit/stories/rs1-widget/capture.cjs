#!/usr/bin/env node
// rs1-widget: the RESPOK edition of s1-widget (RESPOK.md): RESPOK's REAL chat widget (the
// International edition, template t1-intl, RESPOK's launcher), recorded frame by frame as a
// 1080x1920 story. Everything below that names WebYar's look describes s1, the original.
//
// The page is s1-widget/index.html (the white kit backdrop, the logo build, a
// light website skeleton, the flying mark and a drawn mouse cursor). Into it
// the repository's own public/widget/loader.js boots exactly as on a customer's
// site: POST /api/widget/boot (answered here, with webyar.ai's look: template
// t1 and its options, the brand colour), the launcher, then on the first intent
// the registry, the t1 renderer, runtime.js and its modules, all served from the
// local checkout. Every API call is answered in memory and everything else is
// aborted, so nothing leaves the machine and no real conversation exists.
//
// The ending is the opening in reverse: the cursor closes the panel with its real
// X (the panel's and the launcher's own close and return), then the drawn mark
// leaves the launcher, flies back to the centre and the lockup builds again.
// The poster (<name>.png) is the open conversation just before that.
//
// Time is virtual. page.clock freezes the widget's timers; each frame the clock
// advances 1/30 s (the widget's own timers fire on schedule), the scripted
// events due by then run (real mouse moves over the launcher, a real click, the
// visitor's keystrokes into the real composer, Enter, the team's typing and
// answers over a stand-in realtime driver), and every CSS animation and
// transition in the page and in the widget's shadow root is paused and set to
// (now − the moment it began). So the motion is the widget's own, frame-exact,
// whatever the machine's speed.
//
// Usage: node s1-widget/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames]
//   outdir defaults to out/s1-widget (relative to the stories folder).
//   --only renders just those moments as PNGs (stills; the whole timeline still runs).
// Env: PW (playwright package path), CHROME (browser executable), REPO (the checkout).
const kit = require('../kit/widget-story.cjs');
const { opt, has } = kit;
const NAME = 'rs1-widget';

// ─── The site the story pretends to be on (reserved name, never resolves) ───
const ORIGIN = 'https://shop.example';
const WS = '5f0c3a2e-8b1d-4c6e-9a7f-2d4b6e8f0a1c';
const CLOCK_START = '2026-12-16T10:41:00Z'; // 14:11 in Tehran

// ─── Geometry (story px) ───
const ZOOM = 2.05;                 // the widget at 2.05x: its 14.5px message text reads ~30px
const HOST = { x: 48, y: 326, w: 984, h: 1280 }; // the browser window's page area (stage.css .site .page)
const PANEL_H = 568;               // the panel's own max-height (CSS px): a browser window ~686px tall

// ─── The conversation (SPEC.md, s1) ───
const Q = [
  'Hi, what is RESPOK?',
  'What about my Telegram and Instagram\u00A0messages?',
  'Is it on mobile too?',
];
const A = [
  'Hi! RESPOK is online customer support, all in one place: live chat on your site, voice and video calls, and a 24/7 AI agent.',
  'All in one inbox: Telegram, WhatsApp and Instagram.',
  'Yes! iPhone, Android, Windows and Mac apps, plus the web\u00A0panel\u00A0at\u00A0respok.app.',
];

// ─── The timeline (story seconds) ───
const T = {
  fly: { start: 3.4, land: 4.28 },   // the mark leaves the lockup and lands on the launcher's glyph
  enter: 4.0,                // the launcher's first reveal: the loader's playFabEntry rise (280 ms), done as the mark lands
  cursorShow: 4.65,
  move1: [4.7, 5.55],        // to the launcher (real hover on arrival)
  click1: 5.95,              // press; release 0.09 s later → the real widget opens
  move2: [6.58, 7.1],        // to «شروع گفتگو» on the home view
  click2: 7.22,
  move3: [7.42, 7.82],       // into the composer
  click3: 7.9,
  cursorHide: 8.1,
  typeStart: 8.12,
};
const CPS = [20, 30, 22];        // the visitor's typing speed per question (chars per second)
const AFTER_SEND_TYPING = 0.35;  // the team starts typing
const TYPING_FOR = [1.0, 0.85, 0.85];
const READ = [1.5, 0.9];         // after an answer lands, before the visitor starts the next question
// The ending (owner, 2026-12-16): the opening in reverse. The cursor closes the
// panel with its real X, the launcher comes back to its corner, then the mark
// leaves the launcher, flies back up to the centre and the lockup builds again.
const END = {
  read: 1.7,      // the last answer alone, before the cursor comes back (the poster is just before)
  toX: 0.8,       // the cursor's glide to the panel's X
  press: 0.13,    // arrival → press
  beat: 1.2,      // release → the mark leaves the launcher (close, the launcher's return, a calm beat)
  flight: 1.2,    // the hand-over and the flight back to the centre
  rebuild: 1.95,  // the lockup builds again, as it did from 1 s to 2.95 s
  hold: 2.3,      // the final logo, still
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
  for (let i = 0; i < Q.length; i++) {
    const chars = Array.from(Q[i]);
    const dt = 1 / CPS[i];
    for (let c = 0; c < chars.length; c++) {
      // a little human unevenness, deterministic
      const jitter = ((c * 37 + i * 11) % 7 - 3) * 0.006;
      at(t, 'char', chars[c]);
      t += dt + jitter + (chars[c] === ' ' ? 0.02 : 0) + (chars[c] === ',' ? 0.08 : 0);
    }
    t += 0.22;
    at(t, 'enter', i);
    const typingAt = t + AFTER_SEND_TYPING;
    at(typingAt, 'typing', i);
    const answerAt = typingAt + TYPING_FOR[i];
    at(answerAt, 'answer', i);
    t = answerAt + (READ[i] ?? 0);
    if (i === Q.length - 1) T.lastAnswer = answerAt;
  }
  // ── the ending ──
  T.cursor2Show = T.lastAnswer + END.read;
  T.poster = T.cursor2Show - 0.05;
  T.move4 = [T.cursor2Show + 0.05, T.cursor2Show + 0.05 + END.toX];   // to the X
  T.click4 = T.move4[1] + END.press;
  const up4 = T.click4 + 0.09;
  T.move5 = [up4 + 0.1, up4 + 0.8];                                    // the hand relaxes, the arrow fades
  T.cursor2Hide = up4 + 0.15;
  const b0 = up4 + END.beat;
  T.back = { start: b0, tint: b0 + 0.16, lift: b0 + 0.28, arrive: b0 + END.flight };
  T.end = T.back.arrive + END.rebuild + END.hold;
  at(T.move4[0] - 0.02, 'measure-close');
  at(T.click4, 'down');
  at(up4, 'up');
  at(T.cursor2Hide + 0.5, 'park');
  at(b0 + 0.14, 'launcher-class', 's1-covered');  // the drawn white bubble now covers the real glyph exactly: hide it under it
  at(b0 + 0.18, 'launcher-class', 's1-exit');     // the button shrinks away under the mark (its entrance, reversed)
  at(b0 + 0.3, 'story-class', 'ending');        // the website sinks away
  at(T.back.arrive, 'story-class', 'rebuild');  // the lockup's own mark takes over; the word and line return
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
    logoUrl: `${ORIGIN}/rs1-widget/workspace-logo.svg`,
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
// webyar.ai's options, less the one topic chip (the visitor writes instead of picking one); t1-intl reads the
// same options (its logoDirection left out: Thread, the launcher's own).
const TEMPLATE_OPTIONS = { navStyle: 'vb', navMode: 'active', topics: [], prechatMode: 'card', csat: true, transcriptEmail: false };
const TEAM = [
  { name: '', avatar: null, online: true },
  { name: '', avatar: null, online: true },
  { name: '', avatar: null, online: true },
];
const OPERATOR = { name: '', avatar: null, online: true };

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
const server = { messages: [], conversation: null };

async function api({ p, url, method, json, body }, k) {
  if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
    return json({ session_token: 'story-token', workspace_id: WS, protocol: 3, is_new_visitor: true, availability: { state: 'online' }, config: widgetConfig() });
  }
  if (p === '/api/widget/config') return json(widgetConfig());
  if (p.includes('/api/widget/identity/me')) return json({ identity_state: 'anonymous', contact: null });
  if (p.includes('/api/widget/identity/history')) return json({ conversation_id: null, messages: [] });
  if (p.includes('/api/widget/conversations') && p.endsWith('/read')) return json({ ok: true });
  if (p.includes('/api/widget/conversations') && p.endsWith('/csat')) return json({ closed_id: null, rateable: false, rating: null, operator: null, transcript: { available: false, to: null } });
  if (p.includes('/api/widget/conversations') && p.endsWith('/reactions')) return json({ reactions: {}, at: 1 });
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
      windows: [{ show: T.cursorShow, hide: T.cursorHide, fade: 0.3 }, { show: T.cursor2Show, hide: T.cursor2Hide, fade: 0.45 }],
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
  // The launcher's first reveal, as RESPOK's loader plays it (applyFabConfig on the first
  // reveal → playFabEntry): revealed, then a Web Animation up from below its resting place.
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
  'measure-start': async (e, k) => {
    const { plan } = k, tipOnLauncher = k.geo.tipOnLauncher;
    const r = await firstBox(k.page, '[data-home-action="chat"]');
    if (!r) { k.errors.push('no «شروع گفتگو» button on home'); return; }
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
    plan.cursor.moves.push({ t0: T.move4[0], t1: T.move4[1], from, c1: { x: from.x - 40, y: from.y - 220 }, c2: { x: to.x + 110, y: to.y + 170 }, to });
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
  fakeDriver: FAKE_DRIVER, api, plan, handlers,
  launcherKit: 'rpk-kit',
  contextOptions: { locale: 'en-US', timezoneId: 'Europe/London' },
  // the poster (T.poster) is the open conversation (just before the cursor heads for the X), not the closing logo
  timeline: () => ({ lastAnswer: r2(T.lastAnswer), poster: r2(T.poster), cursorBack: r2(T.cursor2Show), clickX: r2(T.click4), handOver: r2(T.back.start), landCentre: r2(T.back.arrive), logoSettled: r2(T.back.arrive + END.rebuild), end: r2(T.end) }),
});
