#!/usr/bin/env node
// f1-ai: WebYar's AI agent at 3 a.m., in the REAL chat widget, recorded frame by
// frame as a 1080x1920 story (the s1-widget template: logo → corner launcher →
// the cursor opens the real widget → the feature → its real X → the mark flies
// back → the logo again).
//
// The page is f1-ai/index.html (the white kit backdrop, the logo build and its
// title line, a fashion shop's page on white, a «۳:۱۲ بامداد» clock chip, the
// twinkling stars, the flying mark, a sparkle glint and a drawn mouse cursor). Into it the
// repository's own public/widget/loader.js boots exactly as on a customer's
// site, against an in-memory stand-in of the API:
//   - the workspace's team is away (availability `offline`, back at 9 a.m.),
//     so the loader draws its own night launcher (lk-kit-offline), the home
//     says «الان آفلاین هستیم» and the thread heads with t1's moon banner;
//   - its AI agent answers visitors while the team is away (mode
//     auto_reply_when_offline, provider ready, intro on): config.aiAgent as
//     server/services/widget/configSnapshot.ts builds it, so Core's own
//     deriveChatTabState() puts the visitor straight into AI_CHAT;
//   - POST /api/widget/ai-agent/intro answers the preview greeting
//     (services/ai-agent/intro.ts: sent, preview, body, agentName), and
//     GET /api/widget/ai-agent/qna-suggestions the workspace's Q&A questions,
//     which t1 draws as chips under the greeting;
//   - the visitor taps a chip (Core sends it and shows its AI thinking row),
//     later types a question (real keystrokes); each AI answer arrives as the
//     realtime frame the server publishes (sender_type 'ai'), and Core reveals
//     it word by word (its typewriter, 85 ms a word).
// Nothing leaves the machine: every API call is answered here, everything else
// is aborted, and Chromium resolves no host at all.
//
// Time is virtual (page.clock), as in s1: each frame the clock advances 1/30 s,
// the scripted events due by then run, and every CSS animation in the page and
// in the widget's shadow root is paused and set to (now − the moment it began).
// The page's clock reads 03:12 Tehran time during the conversation and turns
// 03:13 at the moment the stage chip flips (after the X), so the widget's own
// timestamps and the chip agree.
//
// Usage: node f1-ai/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames] [--panel-h 500]
//   outdir defaults to out/f1-ai (relative to the stories folder).
//   --only renders just those moments as PNGs (stills; the whole timeline still runs).
//   --panel-h overrides the panel's max-height (CSS px) for a probe.
// Env: PW (playwright package path), CHROME (browser executable), REPO (the checkout).
const path = require('path');
const fs = require('fs');
const { execFileSync, spawnSync } = require('child_process');

const STORIES = path.resolve(__dirname, '..');
const REPO = process.env.REPO || '/home/user/kindred-core-build';
const PW = process.env.PW || (fs.existsSync(path.join(REPO, 'node_modules/playwright')) ? path.join(REPO, 'node_modules/playwright') : 'playwright');
const { chromium } = require(PW);

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const has = (k) => argv.includes('--' + k);
const NAME = 'f1-ai';
const OUT = path.resolve(STORIES, argv[0] && !argv[0].startsWith('--') ? argv[0] : `out/${NAME}`);
const FPS = Number(opt('fps', 30));
const ONLY = opt('only', '') ? opt('only').split(',').map(Number) : null;

// ─── The site the story pretends to be on (reserved name, never resolves) ───
const ORIGIN = 'https://shop.example';
const WS = '7a3e9c41-2b6d-4f08-8c5a-1e9d3b7f6a20';
// Installed a little before 03:12 Tehran; after the boot the page's clock is set
// so that it reads 03:13:00 exactly when the stage chip flips (T.flip).
const CLOCK_START = '2026-12-15T23:41:20Z';            // 03:11:20 in Tehran (UTC+3:30)
const MINUTE_13 = Date.parse('2026-12-15T23:43:00Z');  // 03:13:00 in Tehran
const NEXT_OPEN = '2026-12-16T05:30:00.000Z';          // the team is back at 09:00 Tehran

// ─── Geometry (story px) ───
const ZOOM = 2.05;                 // the widget at 2.05x, as s1
const HOST = { x: 48, y: 424, w: 984, h: 1182 }; // the browser window's page area (stage.css .site .page)
// The panel's own max-height (CSS px), as calc(100dvh − 118px) gives it in a browser
// window of that height. Chosen so the home view's scroll edge (above its footer)
// falls in the gap between the away card and the help-center search card, not
// through the search field's text (measured: see 'home' in the geometry log).
const PANEL_H = Number(opt('panel-h', 489));

// ─── The workspace's AI agent and its words ───
const AGENT = 'دستیار هوش مصنوعی';  // ai_agent_settings.agent_name
// ai_agent_settings.intro_message_localized.fa (the owner's own greeting)
const INTRO = 'سلام! من دستیار هوش مصنوعی هستم و شبانه‌روز پاسخ می‌دهم. چطور کمکتان کنم؟';
// ai_agent_qna (enabled, fa), oldest first: the chips under the greeting
const QNA = ['سفارشم کی می‌رسد؟', 'هزینه‌ی ارسال چقدر است؟', 'روش‌های پرداخت چیست؟'];
const CHIP = 0;                                    // the one the visitor taps
const TYPED = 'اگه سایزش نشد، می‌شه عوضش کرد؟';     // the second question, typed
const A = [
  'سفارش‌های امشب فردا صبح ارسال می‌شوند و ظرف ۲ تا ۳ روز کاری به دستتان می‌رسند.',
  'بله! تا ۷ روز بعد از تحویل، تعویض سایز رایگان است؛ کافی است از بخش «سفارش‌های من» درخواست بدهید.',
];
// Answer 1 wraps on its own into two full lines in t1's bubble (IRANSans 14.5px, about
// 256 CSS px of text: «سفارش‌های امشب فردا صبح ارسال می‌شوند» / «و ظرف ۲ تا ۳ روز کاری
// به دستتان می‌رسند.», measured), so no word is left alone and no no-break space is
// needed: Core's typewriter splits on \s (U+00A0 too), so a bound phrase hopped to the
// next line as a group while it was typed. Two lines also leave the greeting whole
// above it at the poster moment.
// Core's typewriter (runtime.js startTypewriterFor): one word per 85 ms tick,
// the first already shown; at most 4 s (none of these is long enough to speed up).
const revealOf = (s) => ((s.match(/\S+\s*/g) || [s]).length - 1) * 0.085;

// ─── The timeline (story seconds) ───
// The intro (stage.css): the lockup builds 0–3.05 s, the clock chip leaves for its
// perch at 3.3 s, the lockup (word, tagline, title, halo) fades 3.6–4.0 s, and only
// then, at 4.05 s, the website rises; everything from the flight on is S later than
// in the first round (the site rose at 3.92 s then, under fading lockup text).
const S = 0.13;
const T = {
  fly: { start: 4.15 + S, land: 5.03 + S },  // the mark leaves the lockup and lands on the launcher's glyph
  enter: 4.97 + S,           // the launcher's own entrance (lk-kit-enter), as the loader plays it on reveal
  glint: 5.06 + S,           // the sparkle on the landed mark (stage)
  ping: 5.65 + S,            // its attention ring
  cursorShow: 5.45 + S,
  move1: [5.5 + S, 6.32 + S],  // to the launcher (real hover on arrival)
  click1: 6.7 + S,           // press; release 0.09 s later → the real widget opens on its home
  move2: [7.75 + S, 8.25 + S], // to «پیغام بگذارید» (the team is away)
  click2: 8.37 + S,          // → the chat: Core asks for the AI's greeting
  intro: 8.92 + S,           // the greeting's answer arrives (a network's moment)
  qnaAfter: 0.32,            // and the Q&A chips' answer, that long after their request
  move3: [9.82 + S, 10.32 + S], // to the first chip
  click3: 10.45 + S,         // → the visitor's question; Core's AI thinking row
  think: [1.55, 1.35],       // the AI thinking, from the send to its answer
  read1: 1.05,               // after answer 1 is fully revealed, before the cursor comes back
  composer: 0.5,             // the glide into the composer
  cps: 23,                   // the visitor's typing speed (chars per second)
};
// The ending (s1's): the cursor closes the panel with its real X, the launcher
// comes back to its corner, the chip turns 03:13, then the mark leaves the
// launcher, flies back to the centre (the chip comes down once the site is gone) and the
// lockup builds again.
const END = {
  read: 1.75,     // the last answer alone, before the cursor comes back (the poster is just before)
  toX: 0.8,       // the cursor's glide to the panel's X
  press: 0.13,    // arrival → press
  flip: 0.6,      // release → the chip's minute turns
  beat: 1.3,      // release → the mark leaves the launcher
  flight: 1.2,    // the hand-over and the flight back to the centre
  rebuild: 2.2,   // the lockup builds again, as it did from 1 s on: the tagline at 1.0 s, the title line at
                  // 1.25 s (settled 2.1 s), its disc's twist at 1.5 s (settled 2.2 s), after the landing
  hold: 2.25,     // then the final frame, still but for the halo's breath (SERIES-FIX §2: 2.0–2.5 s; s1 2.3)
};

function buildEvents() {
  const ev = [];
  const at = (t, kind, data) => ev.push({ t: Math.round(t * 1000) / 1000, kind, data });
  at(T.enter, 'classes', { add: ['revealed', 'lk-kit-enter'], remove: ['pending'] });
  at(T.enter + 1.4, 'classes', { add: [], remove: ['lk-kit-enter'] });
  at(T.ping, 'classes', { add: ['lk-kit-pinging'], remove: [] });
  at(T.ping + 3.8, 'classes', { add: [], remove: ['lk-kit-pinging'] });
  at(T.click1, 'down');
  at(T.click1 + 0.09, 'up');
  at(T.move2[0] - 0.02, 'measure-start');
  at(T.click2, 'down');
  at(T.click2 + 0.09, 'up');
  at(T.intro, 'release', 'intro');
  at(T.move3[0] - 0.02, 'measure-chip');
  at(T.click3, 'down');
  at(T.click3 + 0.09, 'up');
  at(T.click3 + 0.22 + 0.32 + 0.04, 'park');      // the arrow has faded: the mouse leaves the panel
  // answer 1
  const send1 = T.click3 + 0.09;
  T.a1 = send1 + T.think[0];
  at(T.a1, 'answer', 0);
  const done1 = T.a1 + revealOf(A[0]);
  // the cursor comes back, clicks into the composer, the visitor types
  T.done1 = done1;
  T.cursor2Show = done1 + T.read1;
  T.move4 = [T.cursor2Show, T.cursor2Show + T.composer];
  T.click4 = T.move4[1] + 0.1;
  T.cursor2Hide = T.click4 + 0.2;
  at(T.move4[0] - 0.02, 'measure-input');
  at(T.click4, 'down');
  at(T.click4 + 0.09, 'up');
  at(T.cursor2Hide + 0.4, 'park');
  let t = T.click4 + 0.28;
  T.typeStart = t;
  const chars = Array.from(TYPED);
  for (let c = 0; c < chars.length; c++) {
    const jitter = ((c * 37 + 11) % 7 - 3) * 0.006;   // a little human unevenness, deterministic
    at(t, 'char', chars[c]);
    t += 1 / T.cps + jitter + (chars[c] === ' ' ? 0.02 : 0) + (chars[c] === '،' ? 0.08 : 0);
  }
  t += 0.22;
  at(t, 'enter');
  T.send2 = t;
  T.a2 = t + T.think[1];
  at(T.a2, 'answer', 1);
  T.lastDone = T.a2 + revealOf(A[1]);
  // ── the ending ──
  T.cursor3Show = T.lastDone + END.read;
  // The poster: the frame just after answer 1 is fully revealed: the AI's greeting,
  // the visitor's tapped question and the AI's whole answer, before the cursor
  // comes back (one complete question and answer; later frames show answer 1 cut
  // off at the top of the thread).
  T.poster = T.done1 + 0.3;
  T.move5 = [T.cursor3Show, T.cursor3Show + END.toX];                 // to the X, around the message rows
  T.click5 = T.move5[1] + END.press;
  const up5 = T.click5 + 0.09;
  T.move6 = [up5 + 0.1, up5 + 0.8];                                    // the hand relaxes, the arrow fades
  T.cursor3Hide = up5 + 0.15;
  T.flip = up5 + END.flip;
  const b0 = up5 + END.beat;
  T.back = { start: b0, lift: b0 + 0.2, arrive: b0 + END.flight };
  T.end = T.back.arrive + END.rebuild + END.hold;
  at(T.move5[0] - 0.02, 'measure-close');
  at(T.click5, 'down');
  at(up5, 'up');
  at(up5, 'one-rise');                            // right after the X's release (same moment, sorted after it)
  at(T.cursor3Hide + 0.5, 'park');
  at(T.flip, 'story-class', 'tick');              // the chip's minute turns 12 → 13
  // the drawn mark fades in over the real glyph in 0.08 s; only once it is fully
  // opaque is the glyph hidden under it (hiding it earlier showed the ink button
  // through the half-faded mark: a one-frame darker glyph)
  at(b0 + 0.1, 'launcher-class', 's1-covered');   // the drawn mark now covers the real glyph exactly: hide it under it
  at(b0 + 0.12, 'launcher-class', 's1-exit');     // the button shrinks away under the mark (its entrance, reversed)
  at(b0 + 0.3, 'story-class', 'ending');          // the website sinks away (siteOut, .75 s)
  // The chip is lockup art: it stays on its perch, above the browser window, until
  // the site has fully gone (siteOut ends at b0 + 1.05; a frame's margin), and only then
  // comes down (chipDown .6 s), landing above the logo as the word slides back in under it
  // (the word from rebuild + .4 s, the chip at rebuild + .5 s).
  at(b0 + 1.1, 'story-class', 'homing');
  at(T.back.arrive, 'story-class', 'rebuild');    // the lockup's own mark takes over; the word and lines return
  ev.sort((a, b) => a.t - b.t);
  return ev;
}

// ─── The workspace's availability (services/widget/availability.ts, wire shape) ───
const AVAILABILITY = {
  state: 'offline',
  reason: 'outside_hours',
  next_open_at: NEXT_OPEN,
  timezone: 'Asia/Tehran',
  offline_mode: 'capture_message',
  labels: { online: 'آنلاین هستیم', offline: 'آفلاین هستیم' },
  offline_message: '',
  liveChatEnabled: true,
};

// ─── The widget's config (server/services/widget/configSnapshot.ts's shape) ───
function widgetConfig() {
  const w = (f) => (f ? `${ORIGIN}/widget/${f}` : null);
  return {
    enabled: true,
    workspaceId: WS,
    apiBase: ORIGIN,
    assetBase: ORIGIN,
    debugMode: false,
    brandName: 'وب‌یار',
    platformName: 'وب‌یار',
    poweredBy: { text: 'قدرت گرفته از', brand: 'وب‌یار', url: 'https://webyar.ai' },
    showPoweredBy: true,
    edition: 'iran',
    platformBrandName: 'وب‌یار',
    calendar: 'persian',
    timeZone: 'Asia/Tehran',
    // The seeded colour: "uncustomised", which the widget reads as the brand's own
    // (shared/widgetColor.ts), as s1.
    primaryColor: '#3B82F6',
    secondaryColor: '#6366f1',
    // The workspace's own logo, as s1 (its mark on a mint tile): the AI, with no
    // logo of its own, answers under it (t1 botPerson → wsAvatar).
    logoUrl: `${ORIGIN}/f1-ai/workspace-logo.svg`,
    launcherText: 'با ما گفتگو کنید',
    welcomeMessage: 'سلام! چطور می‌توانیم کمکتان کنیم؟',
    replyTimeText: null,
    greetingMessage: '',
    placeholderText: '',
    offlineMessage: '',
    position: 'bottom-right',
    locale: 'fa',
    widgetLanguage: 'fa',
    theme: 'modern',
    fab: { icon: 'chat', helpIcon: 'help_circle', shape: 'circle', label: '', chatLabel: '', helpLabel: '', scale: 100, iconColor: '#ffffff', textColor: '#ffffff', animation: false, imageUrl: null },
    features: { chat: true, knowledgeBase: true, visitorTracking: false },
    preChat: null,
    availability: AVAILABILITY,
    attachments: { enabled: true, maxSizeMb: 10, allowedMimes: ['image/png', 'image/jpeg', 'application/pdf'], maxCount: 1, voiceNotesEnabled: true },
    composer: { emojiEnabled: true },
    readReceipts: { enabled: true },
    supportMode: 'ai_first',
    defaultMode: 'chat',
    mobileBehavior: 'bottom_sheet',
    autoOpenDelay: 0,
    showLogo: true,
    showTeamAvatars: true,
    workspaceName: 'وب‌یار',
    teamMembers: TEAM,
    onlineOperators: 0,
    templateId: 't1',
    templateOptions: TEMPLATE_OPTIONS,
    runtimeUrl: w('runtime.js'),
    styleUrl: w('runtime.css'),
    callRuntimeUrl: w('runtime-call.js'),
    presentationRegistryUrl: w('presentation-registry.js'),
    presentationUrl: w('presentation-t1.js'),
    presentationStyleUrl: w('presentation-t1.css'),
    presentationSkinUrl: null,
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
    // A workspace that turned its AI agent on for visitors while the team is
    // away (buildAiAgentInfo: platform allowed, provider resolvable, intro on).
    aiAgent: {
      enabled: true,
      mode: 'auto_reply_when_offline',
      introEnabled: true,
      suppressGreeting: true,
      visitorFacing: true,
      introCapable: true,
      providerReady: true,
      reason: 'ok',
      agentName: AGENT,
      agentLogoUrl: null,
      disabledByPlatform: false,
      disabledMessage: null,
      handoffPrechatMessageLocalized: {},
    },
  };
}
// webyar.ai's options, less the one topic chip (s1's).
const TEMPLATE_OPTIONS = { navStyle: 'vb', navMode: 'active', topics: [], prechatMode: 'card', csat: true, transcriptEmail: false };
// The team (no names, no photos: the silhouette / the workspace's tile), all away at 3 a.m.
const TEAM = [
  { name: '', avatar: null, online: false },
  { name: '', avatar: null, online: false },
  { name: '', avatar: null, online: false },
];

/** A realtime driver standing in for Centrifugo: it only carries the AI's answers. */
const FAKE_DRIVER = `window.__gs_mod_rt_centrifugo = { create: function (ctx, resolved, hooks) {
  window.__gsMessage = function (rows) { hooks.onMessage({ messages: rows }); };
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

const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.html': 'text/html; charset=utf-8', '.png': 'image/png' };
const CID = '3f6b1d2e-9c4a-4e7b-8a15-6d2c9e0b7f31';

function chromePath() {
  if (process.env.CHROME) return process.env.CHROME;
  for (const root of ['/opt/pw-browsers', '/opt/ms-playwright']) {
    if (!fs.existsSync(root)) continue;
    for (const d of fs.readdirSync(root).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
      for (const sub of ['chrome-linux64', 'chrome-linux']) {
        const c = path.join(root, d, sub, 'chrome');
        if (fs.existsSync(c)) return c;
      }
    }
  }
  return undefined;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const events = buildEvents();
  const DURATION = Math.round(T.end * FPS) / FPS;
  const total = Math.round(DURATION * FPS);
  const r2 = (x) => Math.round(x * 100) / 100;
  const timeline = () => JSON.stringify({ siteRises: 4.05, intro: r2(T.intro), chip: r2(T.click3), a1: r2(T.a1), done1: r2(T.done1), typeStart: r2(T.typeStart), send2: r2(T.send2), a2: r2(T.a2), lastDone: r2(T.lastDone), poster: r2(T.poster), clickX: r2(T.click5), flip: r2(T.flip), handOver: r2(T.back.start), homing: r2(T.back.start + 1.1), landCentre: r2(T.back.arrive), logoSettled: r2(T.back.arrive + END.rebuild), end: r2(T.end) });
  // --plan: print the timeline and stop (to aim --only at moments)
  if (has('plan')) { console.log(timeline()); return; }
  // F1_DBG="t0,t1": log the launcher's box, classes and animations each frame in that window
  const DBG = process.env.F1_DBG ? process.env.F1_DBG.split(',').map(Number) : null;

  // Belt and braces: no DNS and a dead proxy, so even a request the routes below
  // missed could not leave the machine; and the routes abort whatever they do not answer.
  const browser = await chromium.launch({
    executablePath: chromePath(),
    args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>',
      '--disable-background-networking', '--disable-component-update', '--no-pings', '--hide-scrollbars'],
  });
  const ctx = await browser.newContext({
    viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1, locale: 'fa-IR', timezoneId: 'Asia/Tehran',
    reducedMotion: 'no-preference', serviceWorkers: 'block',
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  // ─── Network: everything answered here, the rest aborted and logged ───
  const log = { fulfilled: 0, aborted: [], api: [] };
  let inflight = 0;
  const server = { messages: [], conversation: null, introRow: null };
  // Requests whose answer waits for a story moment (a network's latency, in story time).
  const held = { intro: null, qna: null };
  const gate = (name) => new Promise((resolve) => { held[name] = resolve; });
  const nowIso = () => page.evaluate(() => new Date().toISOString());
  let qnaAsked = null;
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (url.origin !== ORIGIN) {
      log.aborted.push(req.method() + ' ' + req.url());
      return route.abort('blockedbyclient');
    }
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const file = (abs) => route.fulfill({ status: 200, contentType: TYPES[path.extname(abs)] || 'application/octet-stream', body: fs.readFileSync(abs) });
    if (p.startsWith('/api/')) log.api.push(req.method() + ' ' + p);
    // ── held answers (not counted as in flight: the frames go on meanwhile) ──
    if (p.endsWith('/api/widget/ai-agent/intro') && req.method() === 'POST') {
      const b = req.postDataJSON() || {};
      if (b.preview !== true) errors.push('intro asked without preview');
      await gate('intro');
      log.fulfilled++;
      // services/ai-agent/intro.ts maybeSendIntro, preview: draw it, write nothing.
      return json({ sent: true, preview: true, conversationId: null, messageId: null, body: INTRO, agentName: AGENT, agentLogoUrl: null });
    }
    if (p.includes('/api/widget/ai-agent/qna-suggestions')) {
      qnaAsked = true;
      await gate('qna');
      log.fulfilled++;
      return json({ questions: QNA.map((q, i) => ({ id: `9b1c${i}e2a-5d4f-4c3b-9e8a-${String(i + 1).padStart(12, '0')}`, question: q })) });
    }
    inflight++;
    try {
      if (p === `/${NAME}/index.html`) {
        // The page as a customer's site carries it: the loader tag, the same one webyar.ai has.
        const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').replace('</body>',
          `<script id="gs-widget-loader" src="${ORIGIN}/widget/loader.js" data-workspace-id="${WS}" data-api-base="${ORIGIN}" data-asset-base="${ORIGIN}" async></script>\n</body>`);
        log.fulfilled++;
        return route.fulfill({ status: 200, contentType: TYPES['.html'], body: html });
      }
      if (p.startsWith(`/${NAME}/`) || p.startsWith('/kit/')) {
        const abs = path.join(STORIES, p);
        if (!abs.startsWith(STORIES) || !fs.existsSync(abs)) { log.aborted.push('404 ' + p); return route.fulfill({ status: 404, body: '' }); }
        log.fulfilled++;
        return file(abs);
      }
      if (p === '/widget/runtime-rt-centrifugo.js') {
        log.fulfilled++;
        return route.fulfill({ status: 200, contentType: TYPES['.js'], body: FAKE_DRIVER });
      }
      if (p.startsWith('/widget/') || p.startsWith('/brand/')) {
        const abs = path.join(REPO, 'public', p);
        if (!fs.existsSync(abs)) { log.aborted.push('404 ' + p); return route.fulfill({ status: 404, body: '' }); }
        log.fulfilled++;
        return file(abs);
      }
      log.fulfilled++;
      const method = req.method();
      if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
        return json({ session_token: 'story-token', workspace_id: WS, protocol: 3, is_new_visitor: true, availability: AVAILABILITY, config: widgetConfig() });
      }
      if (p === '/api/widget/config') return json(widgetConfig());
      if (p === '/api/widget/availability') return json({ availability: AVAILABILITY });
      // widgetDepartments.ts's public shape: no departments, the general mode.
      if (p === '/api/widget/departments/visible') return json({ mode: 'general', channel: url.searchParams.get('channel') || 'chat', default_department_id: null, visible_departments: [] });
      // widget.ts PUT /action: a heartbeat or a page view answers ok.
      if (p === '/api/widget/action' && method === 'PUT') return json({ ok: true, presence_mode: 'realtime' });
      if (p.includes('/api/widget/identity/me')) return json({ identity_state: 'anonymous', contact: null });
      if (p.includes('/api/widget/identity/history')) return json({ conversation_id: null, messages: [] });
      if (p.includes('/api/widget/conversations') && p.endsWith('/read')) return json({ ok: true });
      if (p.includes('/api/widget/conversations') && p.endsWith('/csat')) return json({ closed_id: null, rateable: false, rating: null, operator: null, transcript: { available: false, to: null } });
      if (p.includes('/api/widget/conversations') && p.endsWith('/reactions')) return json({ reactions: {}, at: 1 });
      if (p.includes('/api/widget/conversations')) {
        const c = server.conversation;
        return json({ conversations: c ? [{ id: c.id, status: 'open', preview: c.preview, unreadCount: 0, outbound: c.outbound, updatedAt: c.at, lastMessageAt: c.at, attachmentKind: null, operatorName: null, operatorAvatar: null, operatorOnline: false }] : [] });
      }
      if (p.includes('/api/widget/history')) {
        const cid = url.searchParams.get('conversation_id') || '';
        return json({ messages: server.conversation && cid === server.conversation.id ? server.messages : [], assigned_operator: null });
      }
      if (p.includes('/api/widget/poll')) return json({ conversation_id: server.conversation ? server.conversation.id : null, messages: [] });
      if (p.endsWith('/api/widget/message') && method === 'POST') {
        const b = req.postDataJSON() || {};
        const text = b.message || b.text || b.content || '';
        const id = `5e0a${server.messages.length + 1}c7d-1b2f-4a6e-9d3c-000000000000`;
        const nowAt = await nowIso();
        let introMessage = null;
        if (!server.conversation) {
          server.conversation = { id: CID, at: nowAt, preview: '', outbound: false };
          // POST /message `ai_intro`: the server stores the greeting the visitor
          // saw just before their first message and echoes it (intro_message).
          if (b.ai_intro) {
            const before = new Date(Date.parse(nowAt) - 1).toISOString();
            introMessage = aiRow('7d2c0a9e-4f1b-4e8d-a6c3-5b9e1f0d2a7c', INTRO, before, 'ai_agent_intro');
            server.messages.push(introMessage);
          } else errors.push('first message without ai_intro');
        }
        server.conversation.at = nowAt; server.conversation.preview = text; server.conversation.outbound = true;
        server.messages.push({ id, conversation_id: CID, role: 'visitor', sender_type: 'contact', text, body: text, time: nowAt, created_at: nowAt, seen_at: null, metadata: {}, sender_name: null, sender_avatar: null });
        return json({ conversation_id: CID, message_id: id, status: 'sent', reply: null, reply_to_message_id: null, reply_to: null, ...(introMessage ? { intro_message: introMessage } : {}) });
      }
      if (p.includes('/api/realtime/connect')) {
        return json({ vendor: 'centrifugo', token: 't', ws_url: 'wss://realtime.shop.example', capabilities: { supportsTyping: true, supportsRealtime: true } });
      }
      if (p.includes('/api/widget/kb/categories')) return json({ locale: 'fa', categories: [], articles: [] });
      if (p.endsWith('/api/widget/queue')) return json({ position: null, wait_minutes: null });
      if (p.includes('/api/')) return json({});
      log.aborted.push('unknown ' + p);
      return route.fulfill({ status: 404, body: '' });
    } finally {
      inflight--;
    }
  });
  /** An AI row as the server publishes it (realtime/publish.ts buildMessageEnvelope → visitorMessagePayload). */
  function aiRow(id, body, at, source) {
    return {
      id, conversation_id: CID, role: 'agent', sender_type: 'ai', text: body, body, time: at, created_at: at, seen_at: null,
      metadata: { source, mode: 'auto_reply_when_offline', handoff: false, agent_name: AGENT, kb_article_ids: [], qna_ids: [] },
      sender_name: AGENT, sender_avatar: null,
    };
  }
  const settle = async () => {
    for (let i = 0, quiet = 0; i < 200 && quiet < 2; i++) {
      await page.waitForTimeout(12);
      quiet = inflight === 0 ? quiet + 1 : 0;
    }
  };

  // ─── Boot (real time), then freeze ───
  await page.clock.install({ time: CLOCK_START });
  await page.addInitScript(() => { window.__GS_WIDGET_TEST_HOOKS__ = true; });
  await page.goto(`${ORIGIN}/${NAME}/index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!document.querySelector('gs-widget')?.shadowRoot?.querySelector('.launcher.revealed.lk-kit'), undefined, { timeout: 30000, polling: 100 });
  // The visitor's first intent (as a mouse resting on the launcher does): the
  // panel's files load and run, init waits for the click.
  await page.evaluate(() => document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => !!(window.__gs_runtime && window.__gs_presentation_registry && window.__gs_presentation_t1), undefined, { timeout: 30000, polling: 100 });
  await settle();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(300);
  const t0ms = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(t0ms + 50);
  // Let every boot timer run out (the loader's own ping 6 s after the reveal, …).
  await page.clock.runFor(11000);
  await settle();
  // The story's clock: 03:13:00 Tehran exactly when the chip flips.
  const storyStart = MINUTE_13 - Math.round(T.flip * 1000);
  const before = await page.evaluate(() => Date.now());
  if (before >= storyStart) throw new Error('the boot ran past the story clock (' + new Date(before).toISOString() + ')');
  await page.clock.setSystemTime(storyStart);

  // Pin the widget into the drawn browser window: the page area is its viewport.
  await page.addStyleTag({ content: `gs-widget{position:fixed!important;display:block!important;left:${HOST.x}px!important;top:${HOST.y}px!important;width:${HOST.w}px!important;height:${HOST.h}px!important;contain:strict!important;overflow:clip!important;border-radius:0 0 36px 36px!important;z-index:5!important;}` });
  await page.evaluate(({ zoom, panelH }) => {
    const sr = document.querySelector('gs-widget').shadowRoot;
    const st = document.createElement('style');
    st.setAttribute('data-story', '');
    // zoom: the whole widget enlarged (vector, crisp). max-height: the panel's own
    // calc(100dvh − 118px) as a browser window of that height gives it.
    // s1-covered / s1-exit: at the very end the button's glyph hides under the
    // drawn mark, and the button leaves under it, its own entrance played
    // backwards (stage effects, not something the widget does). f1-one-rise: after
    // the X, only the loader's own rise moves the button (see 'one-rise').
    st.textContent = `.shell{zoom:${zoom}!important}.panel{max-height:${panelH}px!important}` +
      '.launcher.lk-kit.s1-covered svg.chat-icon.lk-kit-glyph{opacity:0;transition:none}' +
      '.launcher.lk-kit.f1-one-rise{transition:none!important}' +
      '.launcher.lk-kit.s1-exit{animation:s1-fab-out .42s cubic-bezier(.5,0,.75,0) forwards;pointer-events:none}' +
      '@keyframes s1-fab-out{from{opacity:1;transform:none}to{opacity:0;transform:translateY(18px) scale(.6)}}';
    sr.appendChild(st);
    // Back to the state before the first reveal: the story plays it.
    const l = sr.querySelector('.launcher');
    l.classList.remove('revealed', 'pulse', 'lk-kit-enter', 'lk-kit-pinging', 'enter', 'lk-kit-nudge', 'lk-kit-typing');
    l.classList.add('pending');
    for (const a of [...document.getAnimations(), ...sr.getAnimations()]) { try { a.finish(); } catch (_) { a.cancel(); } }
    window.__born = new Map();
  }, { zoom: ZOOM, panelH: PANEL_H });

  // ─── Geometry for the stage: the lockup's mark (logo fully built) and the launcher's glyph ───
  const stepAll = (t) => page.evaluate((t) => {
    const sr = document.querySelector('gs-widget').shadowRoot;
    for (const a of new Set([...document.getAnimations(), ...sr.getAnimations()])) {
      if (!window.__born.has(a)) window.__born.set(a, t);
      a.pause();
      a.currentTime = Math.max(0, (t - window.__born.get(a)) * 1000);
    }
  }, t);
  const geo = await page.evaluate(() => {
    // seek the stage's own animations to 3.5 s to read the built logo
    for (const a of document.getAnimations()) { a.pause(); a.currentTime = 3500; }
    const mark = window.__stage.measure();
    const rr = (el) => { const x = el.getBoundingClientRect(); return { l: Math.round(x.left * 10) / 10, t: Math.round(x.top * 10) / 10, w: Math.round(x.width * 10) / 10, h: Math.round(x.height * 10) / 10 }; };
    const lockup = { logo: rr(document.querySelector('.logo svg')), desc: rr(document.querySelector('.desc')), title: rr(document.querySelector('.title')),
      titleText: rr(document.querySelector('.title .tt')), clock: rr(document.querySelector('.clock')),
      titleFont: getComputedStyle(document.querySelector('.title')).fontSize };
    // and to 0.95 s: the mark alone, 1.9x, centred (where the flight back ends)
    for (const a of document.getAnimations()) { a.currentTime = 950; }
    const markAlone = window.__stage.measure();
    for (const a of document.getAnimations()) { a.currentTime = 0; }
    const sr = document.querySelector('gs-widget').shadowRoot;
    const l = sr.querySelector('.launcher');
    l.classList.remove('pending'); l.classList.add('revealed');
    const r = l.getBoundingClientRect();
    const night = l.classList.contains('lk-kit-offline');
    l.classList.remove('revealed'); l.classList.add('pending');
    return { mark, markAlone, lockup, launcher: { x: r.left, y: r.top, w: r.width, h: r.height }, night };
  });
  if (geo.lockup.title.w > 936) errors.push('the title line is ' + geo.lockup.title.w + ' px wide (more than 936)');
  if (!geo.night) errors.push('the launcher is not the away (lk-kit-offline) one');
  // The glyph's mark inside the 60x60 button: (17.40, 13.62)–(42.61, 46.76) (loader.js LOCAL_KIT_CHAT_GLYPH).
  const L = geo.launcher, u = L.w / 60;
  const glyph = { x: L.x + 17.40 * u, y: L.y + 13.62 * u, w: 25.21 * u, h: 33.14 * u };
  const lc = { x: L.x + L.w / 2, y: L.y + L.h / 2 };
  console.error('geometry', JSON.stringify({ ...geo, glyph }));
  // low on the button's right, so the arrow leaves the glyph in view
  const tipOnLauncher = { x: lc.x + 16, y: lc.y + 20 };
  const start = { x: 430, y: 1200 };
  const plan = {
    // on the button the mark closes into the solid bubble, then gives way to the real glyph
    // `zoom`: until its entrance starts the button is still hidden in its resting box, and the
    // flight aims at where lk-kit-fab-in starts it (translateY(18px) scale(.6), zoomed), so the
    // mark does not shrink and drop in the frame the entrance begins
    fly: { start: T.fly.start, land: T.fly.land, close: T.enter + 0.08, end: T.enter + 0.45, glint: T.glint, from: geo.mark, zoom: ZOOM },
    // the way back: from the resting launcher's glyph to the mark alone in the centre
    back: { ...T.back, from: glyph, to: geo.markAlone },
    cursor: {
      windows: [
        { show: T.cursorShow, hide: T.click3 + 0.22, fade: 0.32 },
        { show: T.cursor2Show, hide: T.cursor2Hide, fade: 0.3 },
        { show: T.cursor3Show, hide: T.cursor3Hide, fade: 0.45 },
      ],
      moves: [
        { t0: T.move1[0], t1: T.move1[1], from: start, c1: { x: start.x + 170, y: start.y + 10 }, c2: { x: tipOnLauncher.x - 150, y: tipOnLauncher.y - 120 }, to: tipOnLauncher },
      ],
      clicks: [{ down: T.click1, up: T.click1 + 0.09, x: tipOnLauncher.x, y: tipOnLauncher.y, size: 1.1 }],
    },
  };
  await page.evaluate((p) => window.__stage.setup(p), plan);

  const box = (sel) => page.evaluate((sel) => {
    const sr = document.querySelector('gs-widget').shadowRoot;
    for (const b of sr.querySelectorAll(sel)) {
      const x = b.getBoundingClientRect();
      if (x.width > 0 && x.height > 0) return { x: x.left, y: x.top, w: x.width, h: x.height };
    }
    return null;
  }, sel);
  const lastTo = () => plan.cursor.moves[plan.cursor.moves.length - 1].to;
  /** The box around every message row in the open thread (t1 .msg-line, full width). */
  const rowsBox = () => page.evaluate(() => {
    const sr = document.querySelector('gs-widget').shadowRoot;
    let b = null;
    for (const el of sr.querySelectorAll('.panel.visible .msg-line')) {
      const x = el.getBoundingClientRect();
      if (!(x.width > 0 && x.height > 0)) continue;
      b = b ? { l: Math.min(b.l, x.left), t: Math.min(b.t, x.top), r: Math.max(b.r, x.right), b: Math.max(b.b, x.bottom) } : { l: x.left, t: x.top, r: x.right, b: x.bottom };
    }
    return b;
  });
  /** A planned glide must never pass over a message row (sampled along its curve). */
  const offRows = (what, m, rb) => {
    if (!rb) return;
    for (let i = 0; i <= 100; i++) {
      const k = i / 100, u = 1 - k;
      const x = u * u * u * m.from.x + 3 * u * u * k * m.c1.x + 3 * u * k * k * m.c2.x + k * k * k * m.to.x;
      const y = u * u * u * m.from.y + 3 * u * u * k * m.c1.y + 3 * u * k * k * m.c2.y + k * k * k * m.to.y;
      if (x >= rb.l - 4 && x <= rb.r + 4 && y >= rb.t - 4 && y <= rb.b + 4) { errors.push(`the glide to the ${what} crosses the message rows at (${x.toFixed(0)},${y.toFixed(0)})`); return; }
    }
  };

  // ─── The frames ───
  const dir = fs.mkdtempSync(path.join(OUT, '.frames-'));
  let ei = 0, mouse = null, vms = 0;
  const hoverAt = [];
  const run = async (e) => {
    switch (e.kind) {
      case 'classes':
        await page.evaluate(({ add, remove }) => {
          const l = document.querySelector('gs-widget').shadowRoot.querySelector('.launcher');
          l.classList.remove(...remove); l.classList.add(...add);
        }, e.data);
        break;
      case 'down': await page.mouse.down(); break;
      case 'up': await page.mouse.up(); await settle(); break;
      case 'measure-start': {
        const r = await box('[data-home-action="chat"]');
        if (!r) { errors.push('no «پیغام بگذارید» button on home'); break; }
        // where the home's scroll area ends (the footer's top) and the cards in it
        const home = await page.evaluate(() => {
          const sr = document.querySelector('gs-widget').shadowRoot;
          const sc = sr.querySelector('.panel.visible .wy-home-scroll');
          if (!sc) return null;
          const x = sc.getBoundingClientRect();
          const items = [...sc.children].map((c) => { const y = c.getBoundingClientRect(); return { cls: String(c.className).slice(0, 24), t: Math.round(y.top * 10) / 10, b: Math.round(y.bottom * 10) / 10 }; }).filter((k) => k.b > k.t);
          return { edge: Math.round(x.bottom * 10) / 10, items };
        });
        console.error('home', JSON.stringify(home));
        if (!home) errors.push('no home scroll area');
        else {
          // the edge must fall in a gap between the scroll area's items, not through one
          const cut = home.items.filter((k) => k.t < home.edge && k.b > home.edge);
          if (cut.length) errors.push('the home view\'s scroll edge (' + home.edge + ') cuts through ' + cut.map((k) => k.cls + ' ' + k.t + '–' + k.b).join(', '));
        }
        const to = { x: r.x + r.w * 0.42, y: r.y + r.h * 0.56 };
        plan.cursor.moves.push({ t0: T.move2[0], t1: T.move2[1], from: tipOnLauncher, c1: { x: tipOnLauncher.x - 60, y: tipOnLauncher.y - 160 }, c2: { x: to.x + 120, y: to.y + 120 }, to });
        plan.cursor.clicks.push({ down: T.click2, up: T.click2 + 0.09, x: to.x, y: to.y, size: 0.9 });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'release':
        if (e.data === 'intro') {
          if (!held.intro) { errors.push('the AI greeting was never asked for'); break; }
          held.intro(); held.intro = null;
          await settle();
          // the chips' answer, a moment after the greeting asked for them
          const qt = T.intro + T.qnaAfter;
          events.push({ t: qt, kind: 'release', data: 'qna' });
          events.sort((a, b) => a.t - b.t);
        } else if (e.data === 'qna') {
          if (!held.qna) { errors.push('the Q&A chips were never asked for'); break; }
          held.qna(); held.qna = null;
          await settle();
        }
        break;
      case 'measure-chip': {
        const r = await page.evaluate((q) => {
          const sr = document.querySelector('gs-widget').shadowRoot;
          for (const b of sr.querySelectorAll('[data-qna-question]')) {
            if (b.getAttribute('data-qna-question') !== q) continue;
            const x = b.getBoundingClientRect();
            if (x.width > 0 && x.height > 0) return { x: x.left, y: x.top, w: x.width, h: x.height };
          }
          return null;
        }, QNA[CHIP]);
        if (!r) { errors.push('no Q&A chip'); break; }
        const from = lastTo();
        const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.58 };
        plan.cursor.moves.push({ t0: T.move3[0], t1: T.move3[1], from, c1: { x: from.x + 30, y: from.y - 160 }, c2: { x: to.x + 90, y: to.y + 120 }, to });
        // The chip gives way to the visitor's bubble under the click, and its meta line
        // («ارسال شد · ۰۳:۱۲») lands where the chip was: a short ripple, and the hand
        // leaves at once (right after the release), down and right, clear of the new row.
        plan.cursor.clicks.push({ down: T.click3, up: T.click3 + 0.09, x: to.x, y: to.y, size: 0.7, dur: 0.15 });
        plan.cursor.moves.push({ t0: T.click3 + 0.1, t1: T.click3 + 0.5, from: to, c1: { x: to.x + 40, y: to.y + 40 }, c2: { x: to.x + 90, y: to.y + 110 }, to: { x: to.x + 100, y: to.y + 135 }, ease: 'out' });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'measure-input': {
        const r = await box('[data-msg-input]');
        const pr = await box('.panel.visible');
        if (!r || !pr) { errors.push('no composer'); break; }
        // in from the browser window's margin, left of the panel, at the composer's
        // height: never across the thread (a row under the pointer shows its actions)
        const to = { x: r.x + r.w * 0.55, y: r.y + r.h * 0.5 };
        const from = { x: pr.x - 70, y: to.y + 150 };
        plan.cursor.moves.push({ t0: T.move4[0], t1: T.move4[1], from, c1: { x: from.x + 10, y: to.y + 40 }, c2: { x: to.x - 200, y: to.y + 6 }, to });
        offRows('composer', plan.cursor.moves[plan.cursor.moves.length - 1], await rowsBox());
        plan.cursor.clicks.push({ down: T.click4, up: T.click4 + 0.09, x: to.x, y: to.y, size: 0.7 });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'measure-close': {
        // the X in the conversation's header (the panel's own close button)
        const r = await box('.panel.visible [data-panel-close]');
        const pr = await box('.panel.visible');
        if (!r || !pr) { errors.push('no close button in the open panel'); break; }
        // The way to the X goes around the message rows (a row under the pointer
        // shows its copy and reply actions): the arrow comes back in the browser
        // window's margin, left of the panel, rises there and turns in to the X
        // across the header. After the press the hand relaxes back into the margin.
        const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.55 };
        const gx = pr.x - 66;
        const from = { x: gx - 4, y: pr.y + pr.h * 0.66 };
        plan.cursor.moves.push({ t0: T.move5[0], t1: T.move5[1], from, c1: { x: gx - 16, y: from.y - 360 }, c2: { x: gx - 10, y: to.y + 26 }, to });
        offRows('X', plan.cursor.moves[plan.cursor.moves.length - 1], await rowsBox());
        plan.cursor.clicks.push({ down: T.click5, up: T.click5 + 0.09, x: to.x, y: to.y, size: 0.8 });
        plan.cursor.moves.push({ t0: T.move6[0], t1: T.move6[1], from: to, c1: { x: to.x - 18, y: to.y + 8 }, c2: { x: to.x - 50, y: to.y + 22 }, to: { x: to.x - 64, y: to.y + 30 }, ease: 'out' });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'one-rise':
        // Closing plays two rises of the button at once: the loader's playFabEntry (a
        // 280 ms WAAPI rise, triggerClose) and t1's own transform transition (.44 s
        // spring after .2 s, `.launcher:not(.open):not(:hover)`). The WAAPI one hides the
        // other while it runs; when it ends, the transition, still mid-spring, shows
        // through: the button drops ~28 px and springs back. Keep only the loader's rise.
        await page.evaluate(() => {
          const l = document.querySelector('gs-widget').shadowRoot.querySelector('.launcher');
          l.classList.add('f1-one-rise');
          for (const a of l.getAnimations()) if (a.transitionProperty === 'transform') a.cancel();
        });
        break;
      case 'launcher-class':
        await page.evaluate((c) => document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').classList.add(c), e.data);
        break;
      case 'story-class':
        await page.evaluate((c) => document.querySelector('.story').classList.add(c), e.data);
        if (e.data === 'tick') {
          // the chip and the widget's clock agree: it is 03:13 now in Tehran
          const hm = await page.evaluate(() => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit' }).format(new Date()));
          if (hm !== '03:13') errors.push('the page clock reads ' + hm + ' at the flip');
        }
        break;
      case 'park': await page.mouse.move(20, 1900); mouse = null; break;
      case 'char': await page.keyboard.insertText(e.data); break;
      case 'enter': await page.keyboard.press('Enter'); await settle(); break;
      case 'answer': {
        // The AI's answer, as runAiAfterVisitorMessage publishes it (insertAiMessage → the conversation channel).
        const at = await nowIso();
        const row = aiRow(`c41e${e.data + 1}b8f-2a7d-4e9c-b5a1-0f3d6e8c2b94`, A[e.data], at, 'ai_agent');
        server.messages.push(row);
        server.conversation.at = at; server.conversation.preview = A[e.data]; server.conversation.outbound = false;
        await page.evaluate((r) => window.__gsMessage([r]), row);
        await settle();
        break;
      }
    }
  };
  for (let i = 0; i < total; i++) {
    const t = i / FPS;
    const target = Math.round(t * 1000);
    if (target > vms) { await page.clock.runFor(target - vms); vms = target; }
    while (ei < events.length && events[ei].t <= t + 1e-6) await run(events[ei++]);
    const st = await page.evaluate((t) => window.__stage.frame(t), t);
    if (st && st.cursor) {
      const c = st.cursor;
      if (!mouse || Math.abs(mouse.x - c.x) > 0.01 || Math.abs(mouse.y - c.y) > 0.01) {
        await page.mouse.move(c.x, c.y);
        mouse = c;
      }
    }
    await settle();
    await stepAll(t);
    // the flying mark follows the launcher's box as its entrance plays; and no
    // message row may be under the pointer (t1 shows its copy/reply actions then)
    const hovered = await page.evaluate((t) => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const l = sr.querySelector('.launcher'), r = l.getBoundingClientRect();
      window.__stage.flight(t, { x: r.left, y: r.top, w: r.width, h: r.height, pending: l.classList.contains('pending') });
      return !!sr.querySelector('.msg-line:hover');
    }, t);
    if (hovered) hoverAt.push(Math.round(t * 100) / 100);
    if (DBG && t >= DBG[0] - 1e-6 && t <= DBG[1] + 1e-6) {
      const info = await page.evaluate(() => {
        const sr = document.querySelector('gs-widget').shadowRoot;
        const l = sr.querySelector('.launcher'), r = l.getBoundingClientRect();
        return { top: Math.round(r.top * 10) / 10, cls: l.className, hover: l.matches(':hover'), tf: getComputedStyle(l).transform,
          anims: l.getAnimations().map((a) => ({ k: a.constructor.name, n: a.animationName || a.transitionProperty || 'waapi', ps: a.playState, ct: Math.round(a.currentTime), born: window.__born.get(a) })) };
      });
      console.error('dbg', t.toFixed(3), JSON.stringify(mouse), JSON.stringify(info));
    }
    const want = !ONLY || ONLY.some((x) => Math.abs(x - t) < 0.5 / FPS);
    if (want) {
      const f = ONLY ? path.join(OUT, `still-${t.toFixed(2)}.png`) : path.join(dir, `f${String(i).padStart(5, '0')}.png`);
      await page.screenshot({ path: f, caret: 'hide' });
    }
    if (ONLY && t > Math.max(...ONLY)) break;
    if (opt('until') && t > Number(opt('until'))) break;
  }
  if (qnaAsked === null) errors.push('the Q&A chips were never asked for');
  if (hoverAt.length) errors.push('a message row is hovered (its actions show) at ' + hoverAt.join(', '));

  if (!ONLY && !opt('until')) {
    const mp4 = path.join(OUT, `${NAME}.mp4`);
    // the poster is the open conversation (just after answer 1 completes), not the closing logo
    const pi = Math.min(total - 1, Math.round(T.poster * FPS));
    fs.copyFileSync(path.join(dir, `f${String(pi).padStart(5, '0')}.png`), path.join(OUT, `${NAME}.png`));
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, 'f%05d.png'),
      '-map_metadata', '-1', '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.2', '-pix_fmt', 'yuv420p', '-crf', '17', '-preset', 'slow',
      '-movflags', '+faststart', mp4]);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', mp4, '-vf',
      `select='not(mod(n\\,${Math.round(FPS / 2)}))',scale=270:480,tile=4x${Math.ceil(DURATION * 2 / 4)}`,
      '-frames:v', '1', path.join(OUT, `${NAME}-contact.png`)]);
  }
  if (!has('keep-frames')) fs.rmSync(dir, { recursive: true, force: true });
  await browser.close();
  console.error('timeline', timeline());
  console.log(JSON.stringify({ name: NAME, duration: DURATION, frames: total, fulfilled: log.fulfilled, aborted: log.aborted, apiCalls: [...new Set(log.api)], errors }, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
