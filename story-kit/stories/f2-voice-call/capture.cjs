#!/usr/bin/env node
// f2-voice-call: WebYar's REAL chat widget placing a voice call, recorded frame by
// frame as a 1080x1920 story. Built on s1-widget's capture (the same page
// skeleton, routing, virtual clock and frame stepping).
//
// The page is f2-voice-call/index.html (the white kit backdrop, the logo build
// whose mark rings like a phone, the feature's title line, a light website
// skeleton of a beauty clinic's booking page, the sound waves around the widget,
// the flying mark and a drawn mouse cursor). Into it the repository's own
// public/widget/loader.js boots exactly as on a customer's site: POST
// /api/widget/boot (answered here, with webyar.ai's look: template t1 and its
// options, the brand colour), the launcher, then on the first intent the
// registry, the t1 renderer, runtime.js and its modules, and runtime-call.js
// (the real call engine), all served from the local checkout. Every API call
// is answered in memory and everything else is aborted, so nothing leaves the
// machine and no real conversation, visitor or call exists.
//
// The call is the widget's real one: the team's invitation arrives as the
// real system row (metadata.kind 'call_invitation', as
// server/services/calls/invitations.ts writes it), t1 draws its card, the
// cursor clicks its real «پیوستن به تماس», runtime.js posts
// /api/widget/call-invitations/:id/join (answered with the route's real
// bundle shape), opens its in-panel call surface and drives
// runtime-call.js's engine, which loads the LiveKit SDK from the config's
// `livekitSdkUrl`. That one file is a stand-in here (livekit-standin.js:
// signalling, the operator's track and the microphone, all silent and
// offline), so the engine's own states and the surface's own timer, mute,
// minimise and hang-up run unchanged. The hang-up closes the surface and the
// engine as on the site; its POST .../end never leaves the widget there
// (runtime.js closeCallSurface calls postCallInvitationAction, which lives in
// createChatUI's scope: a swallowed ReferenceError), so the call is ended as
// the site ends it today: the operator's console sees the visitor leave and,
// 1.5 s later, posts /api/calls/:id/end with 'system_ended'
// (src/features/calls/OperatorCallContext.tsx), and the server's `call_ended`
// row (services/calls/endSession.ts, ended_by 'system') comes back over the
// stand-in realtime driver. The `call:ended` event endSession also publishes is
// not sent: runtime.js handleServerCallEnded would add a second line for it
// (kind 'call_ended_local', which t1 draws as an operator bubble).
//
// Time is virtual. page.clock freezes the widget's timers; each frame the clock
// advances 1/30 s (the widget's own timers fire on schedule), the scripted
// events due by then run (real mouse moves and clicks, the visitor's keystrokes
// into the real composer, Enter, the team's typing and messages over a
// stand-in realtime driver), and every CSS animation and transition in the
// page and in the widget's shadow root is paused and set to (now − the moment
// it began). From the moment the call connects the clock runs ahead of the
// story for WARP_FOR s (a fast-forward of WARP seconds), so the call's own
// timer reads a believable length while its animations keep their pace; the
// stage marks it (the sound around the panel quickens, the glow swells and the
// timer's digits blur with the clock's speed), so it reads as time passing.
//
// Usage: node f2-voice-call/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames]
//   outdir defaults to out/f2-voice-call (relative to the stories folder).
//   --only renders just those moments as PNGs (stills; the whole timeline still runs).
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
const NAME = 'f2-voice-call';
const OUT = path.resolve(STORIES, argv[0] && !argv[0].startsWith('--') ? argv[0] : 'out/' + NAME);
const FPS = Number(opt('fps', 30));
const ONLY = opt('only', '') ? opt('only').split(',').map(Number) : null;

// ─── The site the story pretends to be on (reserved name, never resolves) ───
const ORIGIN = 'https://clinic.example';
const WS = '5f0c3a2e-8b1d-4c6e-9a7f-2d4b6e8f0a1c';
const CLOCK_START = '2026-12-16T10:41:00Z'; // 14:11 in Tehran

// ─── Geometry (story px) ───
const ZOOM = 2.05;                 // the widget at 2.05x: its 14.5px message text reads ~30px
const HOST = { x: 48, y: 326, w: 984, h: 1280 }; // the browser window's page area (stage.css .site .page)
const PANEL_H = 568;               // the panel's own max-height (CSS px): a browser window ~686px tall

// ─── The conversation ───
const OP_NAME = 'سارا';            // the operator: a plain first name, the silhouette for a face
const Q = 'سلام، می‌شه تلفنی توضیح بدید؟';
const A = 'سلام! حتماً، همین الان تماس می‌گیرم.';
const BOOK = 'نوبتتان پنج‌شنبه ساعت ۱۰:۳۰ ثبت شد.';   // one line at the bubble's width
const CONV = 'c-story';
const INVITE_ID = '3b6f2c1e-7a4d-4e1b-9c2f-1d8e5a7b3c90';
const CALL_ID = '8d2e4f6a-1b3c-4d5e-8f7a-9b0c1d2e3f4a';
const WARP = 76;                   // seconds of call the fast-forward adds
const WARP_FOR = 1.25;             // …in this many story seconds, from the moment the call connects
const MINIMISE_AFTER = 1.45;       // connect → the press on the surface's minimise (the card from ~1.55 s)
const FF_RINGS = 7;                // the sound around the panel: up to 8x as many waves at the fast-forward's peak
const FF_BLUR = 1.2;               // the timer's digits: blur (CSS px, inside the zoomed widget) at its peak
const FF_GLOW = 0.34;              // and the glow's swell

// ─── The timeline (story seconds) ───
const T = {
  fly: { start: 3.95, land: 4.83 },  // the mark leaves the lockup (once it has rung) and lands on the launcher's glyph
  enter: 4.77,               // the launcher's own entrance (lk-kit-enter), as the loader plays it on reveal
  ping: 5.4,                 // its attention ring (on the site 6 s after the entrance; tighter here)
  cursorShow: 5.15,
  move1: [5.2, 6.02],        // to the launcher (real hover on arrival)
  click1: 6.4,               // press; release 0.09 s later → the real widget opens
  move2: [7.0, 7.5],         // to «شروع گفتگو» on the home view
  click2: 7.62,
  move3: [7.8, 8.18],        // into the composer
  click3: 8.26,
  cursorHide: 8.46,
  typeStart: 8.48,
};
const CPS = 23;                  // the visitor's typing speed (chars per second)
const AFTER_SEND_TYPING = 0.35;  // the team has read it and starts typing
const TYPING_FOR = 0.95;
const READ_A = 0.85;             // the answer alone, before the invitation arrives
const RING_FOR = 1.5;            // the invitation rings this long before the click on «پیوستن به تماس»
const JOIN_LATENCY = 0.4;        // the join POST's round trip: «در حال باز کردن تماس…» on the button meanwhile
const CONNECT = 0.4;             // livekit-standin.js CONNECT_MS: «در حال اتصال به تماس…» (kept short: the slashed
                                 // mic of the connecting state must not read as a mute toggle at connect)
const SERVER_END = 0.9;          // the visitor leaves → LiveKit tells the console → its fallback /end (1.5 s on the
                                 // site, tightened here so the ended row follows the hang-up) → the row
// The ending (owner, 2026-12-16): the opening in reverse. The cursor closes the
// panel with its real X, the launcher comes back to its corner, then the mark
// leaves the launcher, flies back up to the centre and the lockup builds again.
const END = {
  read: 0.7,      // the call-ended row, before the cursor heads for the X
  toX: 0.75,      // the cursor's glide to the panel's X
  press: 0.13,    // arrival → press
  beat: 1.45,     // release → the mark leaves the launcher (close, the booking lights up on the site and holds)
  flight: 1.2,    // the hand-over and the flight back to the centre
  rebuild: 2.2,   // the lockup builds again, as it did from 1 s on: the tagline at 1.0 s, the title line at
                  // 1.25 s (settled 2.1 s), its disc's wiggle at 1.5 s (settled 2.16 s), after the landing
  hold: 2.25,     // then the final frame, still but for the halo's breath (SERIES-FIX §2: 2.0–2.5 s; s1 2.3)
};

const easeInOut = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (x * (6 * x - 15) + 10)); // smootherstep
/** The virtual clock's lead over the story (ms) at story time t. */
function warpMs(t) { return T.warp ? Math.round(WARP * 1000 * easeInOut((t - T.warp[0]) / (T.warp[1] - T.warp[0]))) : 0; }
/** The fast-forward's speed at story time t, 0 → 1 (its peak, mid-way) → 0: the slope of easeInOut, normalised. */
function ffSpeed(t) {
  if (!T.warp) return 0;
  const k = (t - T.warp[0]) / (T.warp[1] - T.warp[0]);
  return k <= 0 || k >= 1 ? 0 : 16 * k * k * (1 - k) * (1 - k);
}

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
  at(T.move3[0] - 0.02, 'measure-input');
  at(T.click3, 'down');
  at(T.click3 + 0.09, 'up');
  at(T.cursorHide + 0.4, 'park');
  // ── the visitor asks ──
  let t = T.typeStart;
  const chars = Array.from(Q);
  for (let c = 0; c < chars.length; c++) {
    const jitter = ((c * 37 + 11) % 7 - 3) * 0.006;   // a little human unevenness, deterministic
    at(t, 'char', chars[c]);
    t += 1 / CPS + jitter + (chars[c] === ' ' ? 0.02 : 0) + (chars[c] === '،' ? 0.08 : 0);
  }
  t += 0.22;
  at(t, 'enter');
  T.typing = t + AFTER_SEND_TYPING;
  at(T.typing, 'typing');
  T.answer = T.typing + TYPING_FOR;
  at(T.answer, 'answer');
  // ── the invitation rings; the cursor comes back and joins ──
  T.invite = T.answer + READ_A;
  at(T.invite - 0.02, 'measure-panel');
  at(T.invite, 'invite');
  T.cursor2Show = T.invite + 0.22;
  T.moveJoin = [T.invite + 0.28, T.invite + 1.08];
  T.clickJoin = T.invite + RING_FOR;
  at(T.moveJoin[0] - 0.02, 'measure-join');
  at(T.clickJoin, 'down');
  at(T.clickJoin + 0.09, 'up');
  T.connected = T.clickJoin + 0.09 + JOIN_LATENCY + CONNECT;      // the engine's 'connected' (checked against the page at run time)
  // ── in the call: the fast-forward from the moment it connects, then straight to the card ──
  // The full call surface is on screen only briefly: the timer races up (the clock runs
  // WARP s ahead in WARP_FOR s), and it ends before the press on minimise, so the
  // widget's own timers never jump during a click. Then the white chat carries the call.
  T.warp = [T.connected, T.connected + WARP_FOR];
  T.moveMin = [T.connected + 0.5, T.connected + 1.25];
  T.clickMin = T.connected + MINIMISE_AFTER;
  T.moveRest = [T.clickMin + 0.1, T.clickMin + 0.7];   // straight off the header's X (no hover on it), onto the call card
  at(T.connected + 0.08, 'measure-min');
  at(T.clickMin, 'down'); at(T.clickMin + 0.09, 'up');
  at(T.clickMin + 0.095, 'measure-mini');            // right after the release (the card exists), before the glide
  // the header's X sits under the press point once the surface hides: no hover on it until the hand rests
  at(T.clickMin - 0.01, 'host-class', { add: 'story-nohover' });
  at(T.moveRest[1], 'host-class', { remove: 'story-nohover' });
  // ── the call goes on in its card while the operator writes in the chat ──
  T.typing2 = T.clickMin + 0.4;
  at(T.typing2, 'typing');
  T.book = T.typing2 + 0.8;
  at(T.book, 'book');
  T.moveHang = [T.book + 0.8, T.book + 1.3];
  T.clickHang = T.moveHang[1] + 0.2;
  at(T.moveHang[0] - 0.02, 'measure-hang');
  at(T.clickHang, 'down'); at(T.clickHang + 0.09, 'up');
  const hangUp = T.clickHang + 0.09;
  // the poster: the invitation ringing, the hand on «پیوستن به تماس», rings and glow around the panel
  T.poster = T.invite + 1.05;
  T.moveOff = [hangUp + 0.08, hangUp + 0.6];        // off the thread (its rows show actions under a hovering pointer)
  // the operator's console ends the call after the visitor left (its fallback /end; 1.5 s on the site,
  // SERVER_END here): the server's row
  T.ended = hangUp + SERVER_END;
  at(T.ended, 'server-ended');
  // ── the ending ──
  T.moveX = [T.ended + END.read, T.ended + END.read + END.toX];
  T.clickX = T.moveX[1] + END.press;
  const upX = T.clickX + 0.09;
  T.moveRelax = [upX + 0.1, upX + 0.8];              // the hand relaxes, the arrow fades
  T.cursor2Hide = upX + 0.15;
  const b0 = upX + END.beat;
  T.back = { start: b0, tint: b0 + 0.16, lift: b0 + 0.28, arrive: b0 + END.flight };
  T.end = T.back.arrive + END.rebuild + END.hold;
  at(T.moveX[0] - 0.02, 'measure-close');
  at(T.clickX, 'down');
  at(upX, 'up');
  at(T.cursor2Hide + 0.5, 'park');
  at(upX + 0.42, 'story-class', 'booked');          // the booking the call made shows on the clinic's page
  at(b0 + 0.14, 'launcher-class', 's1-covered');    // the drawn white bubble now covers the real glyph exactly: hide it under it
  at(b0 + 0.18, 'launcher-class', 's1-exit');       // the button shrinks away under the mark (its entrance, reversed)
  at(b0 + 0.3, 'story-class', 'ending');            // the website sinks away
  at(T.back.arrive, 'story-class', 'rebuild');      // the lockup's own mark takes over and rings; the word and lines return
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
    brandName: 'وب‌یار',
    platformName: 'وب‌یار',
    poweredBy: { text: 'قدرت گرفته از', brand: 'وب‌یار', url: 'https://webyar.ai' },
    showPoweredBy: true,
    edition: 'iran',
    platformBrandName: 'وب‌یار',
    calendar: 'persian',
    timeZone: 'Asia/Tehran',
    // The seeded colour: "uncustomised", which the widget reads as the brand's own
    // (shared/widgetColor.ts): the turquoise lk-kit-brand launcher and the brand
    // green #0B7D6C accent with its turquoise→green hero.
    primaryColor: '#3B82F6',
    secondaryColor: '#6366f1',
    // The workspace's own logo (webyar.ai's workspace is WebYar): its mark on a mint tile.
    logoUrl: `${ORIGIN}/${NAME}/workspace-logo.svg`,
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
    // The self-hosted SDK the call engine loads (configSnapshot.ts: livekitSdkName);
    // its route below serves the offline stand-in.
    livekitSdkUrl: w('vendor/livekit-client.umd.min.js'),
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
// configSnapshot.ts names every member (the online ones first): سارا, who takes the chat, is online
const TEAM = [
  { name: OP_NAME, avatar: null, online: true },
  { name: '', avatar: null, online: true },
  { name: '', avatar: null, online: true },
];
const OPERATOR = { name: OP_NAME, avatar: null, online: true };

/** A realtime driver standing in for Centrifugo: it carries the team's typing, messages and events. */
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

const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.html': 'text/html; charset=utf-8', '.png': 'image/png' };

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

  // Belt and braces: no DNS and a dead proxy, so even a request the routes below
  // missed could not leave the machine; and the routes abort whatever they do not answer.
  const browser = await chromium.launch({
    executablePath: chromePath(),
    args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>',
      '--disable-background-networking', '--disable-component-update', '--no-pings', '--hide-scrollbars',
      '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'],
  });
  const ctx = await browser.newContext({
    viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1, locale: 'fa-IR', timezoneId: 'Asia/Tehran',
    reducedMotion: 'no-preference', serviceWorkers: 'block',
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  if (process.env.STORY_DEBUG) page.on('console', (m) => console.error('[page ' + m.type() + '] ' + m.text()));

  // ─── Network: everything answered here, the rest aborted and logged ───
  const log = { fulfilled: 0, aborted: [], api: [] };
  let inflight = 0;
  const server = { messages: [], conversation: null, call: null };
  const deferred = [];               // responses held for a network round trip (fulfilled from the main loop)
  const pendingRT = [];              // what the server publishes after a request (due at a story time)
  let storyT = 0;
  const nowIso = () => page.evaluate(() => new Date().toISOString());
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (url.origin !== ORIGIN) {
      log.aborted.push(req.method() + ' ' + req.url());
      return route.abort('blockedbyclient');
    }
    inflight++;
    try {
      const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      const file = (abs) => route.fulfill({ status: 200, contentType: TYPES[path.extname(abs)] || 'application/octet-stream', body: fs.readFileSync(abs) });
      if (p.startsWith('/api/')) log.api.push(req.method() + ' ' + p.replace(INVITE_ID, ':id'));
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
      if (p === '/widget/vendor/livekit-client.umd.min.js') {
        // No LiveKit server offline: the stand-in SDK (signalling, the operator's track, the mic).
        log.fulfilled++;
        return route.fulfill({ status: 200, contentType: TYPES['.js'], body: fs.readFileSync(path.join(__dirname, 'livekit-standin.js')) });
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
        return json({ session_token: 'story-token', workspace_id: WS, protocol: 3, is_new_visitor: true, availability: { state: 'online' }, config: widgetConfig() });
      }
      if (p === '/api/widget/config') return json(widgetConfig());
      if (p.includes('/api/widget/identity/me')) return json({ identity_state: 'anonymous', contact: null });
      if (p.includes('/api/widget/identity/history')) return json({ conversation_id: null, messages: [] });
      // ── the call invitation (server/routes/widgetCallInvitations.ts) ──
      const ci = /^\/api\/widget\/call-invitations\/([^/]+)\/(join|decline|end)$/.exec(p);
      if (ci && method === 'POST') {
        const at = await nowIso();
        const card = server.messages.find((m) => m.metadata && m.metadata.kind === 'call_invitation' && m.metadata.invitation_id === ci[1]);
        if (!card) return json({ error: 'invitation_not_found' }, 404);
        if (ci[2] === 'join') {
          card.metadata = { ...card.metadata, status: 'joined' };
          server.call = { id: CALL_ID, startedAt: at };
          const exp = await page.evaluate(() => new Date(Date.now() + 600000).toISOString());
          // the route's bundle: the visitor's token for the room it made, the network bundle,
          // answered after a network round trip (story time; the main loop fulfils it)
          const bundle = {
            invitation_id: ci[1], call_id: CALL_ID, call_type: 'audio', token: 'story-room-token', expires_at: exp,
            ws_url: 'wss://rt.clinic.example', rtc_url: 'wss://livekit.clinic.example',
            turn: { urls: [], username: null, credential: null }, ice_policy: 'all', warnings: [],
          };
          deferred.push({ due: storyT + JOIN_LATENCY, fn: () => json(bundle) });
          return;
        }
        if (ci[2] === 'decline') {
          card.metadata = { ...card.metadata, status: 'declined' };
          return json({ ok: true, invitation_id: ci[1], status: 'declined' });
        }
        // end: endCallSession's summary; it writes the call_ended row and publishes it
        const dur = await page.evaluate(() => (window.__lkStandIn ? Math.max(0, Math.floor((Date.now() - window.__lkStandIn.connectedAt) / 1000)) : 0));
        const meta = { kind: 'call_ended', call_session_id: CALL_ID, call_type: 'audio', ended_by: 'visitor', end_reason: 'visitor_ended', duration_seconds: dur, ended_at: at };
        const mm = String(Math.floor(dur / 60)).padStart(2, '0'), ss = String(dur % 60).padStart(2, '0');
        const row = { id: 'e1000000-0000-4000-8000-000000000000', conversation_id: CONV, role: 'system', sender_type: 'system',
          text: `Call ended by visitor · ${mm}:${ss}`, body: `Call ended by visitor · ${mm}:${ss}`, time: at, created_at: at, seen_at: null,
          metadata: meta, sender_id: null, sender_name: null, sender_avatar: null };
        server.messages.push(row);
        server.endedDuration = dur;
        pendingRT.push({ due: storyT + 0.2, kind: 'message', row });
        return json({ ok: true, call_session_id: CALL_ID, conversation_id: CONV, workspace_id: WS, state: 'ended', ended_at: at,
          ended_by: 'visitor', end_reason: 'visitor_ended', duration_seconds: dur, was_active: true });
      }
      if (p.includes('/api/widget/conversations') && p.endsWith('/read')) return json({ ok: true });
      if (p.includes('/api/widget/conversations') && p.endsWith('/csat')) return json({ closed_id: null, rateable: false, rating: null, operator: null, transcript: { available: false, to: null } });
      if (p.includes('/api/widget/conversations') && p.endsWith('/reactions')) return json({ reactions: {}, at: 1 });
      if (p.includes('/api/widget/conversations')) {
        const c = server.conversation;
        const answered = server.messages.some((m) => m.role === 'agent');
        return json({ conversations: c ? [{ id: c.id, status: 'open', preview: c.preview, unreadCount: 0, outbound: false, updatedAt: c.at, lastMessageAt: c.at, attachmentKind: null, operatorName: answered ? OP_NAME : null, operatorAvatar: null, operatorOnline: true }] : [] });
      }
      if (p.includes('/api/widget/history')) {
        const cid = url.searchParams.get('conversation_id') || '';
        return json({ messages: server.conversation && cid === server.conversation.id ? server.messages : [], assigned_operator: server.messages.some((m) => m.role === 'agent') ? OPERATOR : null });
      }
      if (p.includes('/api/widget/poll')) return json({ conversation_id: server.conversation ? server.conversation.id : null, messages: [] });
      if (p.endsWith('/api/widget/message') && method === 'POST') {
        const b = req.postDataJSON() || {};
        const id = `v${server.messages.length + 1}-0000-4000-8000-000000000000`;
        const at = await nowIso();
        if (!server.conversation) server.conversation = { id: CONV, at, preview: '' };
        server.conversation.at = at; server.conversation.preview = b.text || b.content || '';
        server.messages.push({ id, role: 'visitor', sender_type: 'contact', text: b.text || b.content || '', time: at, conversation_id: CONV });
        return json({ ok: true, conversation_id: CONV, message_id: id });
      }
      if (p.includes('/api/realtime/connect')) {
        return json({ vendor: 'centrifugo', token: 't', ws_url: 'wss://realtime.clinic.example', capabilities: { supportsTyping: true, supportsRealtime: true } });
      }
      if (p.includes('/api/widget/ai-agent/qna-suggestions')) return json({ questions: [] });
      if (p.includes('/api/widget/kb/categories')) return json({ locale: 'fa', categories: [], articles: [] });
      if (p.endsWith('/api/widget/queue')) return json({ position: null, wait_minutes: null });
      if (p.includes('/api/')) return json({});
      log.aborted.push('unknown ' + p);
      return route.fulfill({ status: 404, body: '' });
    } finally {
      inflight--;
    }
  });
  const settle = async () => {
    for (let i = 0, quiet = 0; i < 200 && quiet < 2; i++) {
      await page.waitForTimeout(12);
      quiet = inflight === 0 ? quiet + 1 : 0;
    }
  };

  // ─── Boot (real time), then freeze ───
  await page.clock.install({ time: CLOCK_START });
  await page.addInitScript(() => { window.__GS_WIDGET_TEST_HOOKS__ = true; });
  if (process.env.STORY_DEBUG) await page.addInitScript(() => {
    window.__gs_debug = true; const f = window.fetch;
    window.fetch = function (u, o) { console.log('fetch ' + (o && o.method || 'GET') + ' ' + u); return f.apply(this, arguments); };
    window.addEventListener('unhandledrejection', (e) => console.log('rejection ' + (e.reason && e.reason.message)));
  });
  await page.goto(`${ORIGIN}/${NAME}/index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!document.querySelector('gs-widget')?.shadowRoot?.querySelector('.launcher.revealed.lk-kit'), undefined, { timeout: 30000, polling: 100 });
  // The visitor's first intent (as a mouse resting on the launcher does): the
  // panel's files load and run, init waits for the click.
  await page.evaluate(() => document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => !!(window.__gs_runtime && window.__gs_presentation_registry && window.__gs_presentation_t1), undefined, { timeout: 30000, polling: 100 });
  // the call engine (runtime-call.js) is in, as the loader brings it with the runtime
  await page.waitForFunction(() => !!(window.__gs_call && window.__gs_call.engine && typeof window.__gs_call.engine.connect === 'function'), undefined, { timeout: 30000, polling: 100 });
  await settle();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(300);
  const t0ms = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(t0ms + 50);
  // Let every boot timer run out (the loader's own ping 6 s after the reveal, …).
  await page.clock.runFor(11000);
  await settle();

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
    // backwards (stage effects, not something the widget does).
    // --story-ffb: the fast-forward's blur on the call timer's digits (set on the host per frame).
    // The invitation card: no lone word on a line (text-wrap:pretty brings a second word down
    // with the verb), and the joined card no narrower than its own headline (t1's .ci-card
    // max-width:92% inside the shrink-to-fit .msg-row.system wraps «…دعوت» / «کرد» there).
    // story-nohover (host class, from the minimise press until the hand rests on the card):
    // the header's X, under the press point once the surface hides, takes no hover.
    st.textContent = `.shell{zoom:${zoom}!important}.panel{max-height:${panelH}px!important}` +
      '.gs-call-voice-timer{filter:blur(var(--story-ffb,0px))}' +
      '.ci-title,.ci-body,.ci-wait{text-wrap:pretty}' +
      '.ci-card.ci-status-joined{max-width:100%}' +
      ':host(.story-nohover) .panel-close{background:transparent!important;color:var(--ink-2)!important;transition:none!important}' +
      '.launcher.lk-kit.s1-covered svg.chat-icon.lk-kit-glyph{opacity:0;transition:none}' +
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
    // seek the stage's own animations to 3.5 s to read the built logo (the ring is over by then)
    for (const a of document.getAnimations()) { a.pause(); a.currentTime = 3500; }
    const mark = window.__stage.measure();
    // and to 0.95 s: the mark alone, 1.9x, centred (where the flight back ends)
    for (const a of document.getAnimations()) { a.currentTime = 950; }
    const markAlone = window.__stage.measure();
    for (const a of document.getAnimations()) { a.currentTime = 0; }
    const sr = document.querySelector('gs-widget').shadowRoot;
    const l = sr.querySelector('.launcher');
    l.classList.remove('pending'); l.classList.add('revealed');
    const r = l.getBoundingClientRect();
    l.classList.remove('revealed'); l.classList.add('pending');
    return { mark, markAlone, launcher: { x: r.left, y: r.top, w: r.width, h: r.height } };
  });
  // The glyph's mark inside the 60x60 button: (17.40, 13.62)–(42.61, 46.76) (loader.js LOCAL_KIT_CHAT_GLYPH).
  const L = geo.launcher, u = L.w / 60;
  const glyph = { x: L.x + 17.40 * u, y: L.y + 13.62 * u, w: 25.21 * u, h: 33.14 * u };
  const lc = { x: L.x + L.w / 2, y: L.y + L.h / 2 };
  console.error('geometry', JSON.stringify({ ...geo, glyph }));
  // low on the button's right, so the arrow leaves the glyph in view
  const tipOnLauncher = { x: lc.x + 16, y: lc.y + 20 };
  const start = { x: 430, y: 1180 };
  const plan = {
    // on the button the mark turns into the white bubble, then gives way to the real glyph
    // rest: the button's resting box (the flight aims there; its entrance starts small and low)
    fly: { start: T.fly.start, land: T.fly.land, whiten: T.enter + 0.08, end: T.enter + 0.45, from: geo.mark, rest: geo.launcher },
    // the way back: from the resting launcher's glyph to the mark alone in the centre
    back: { ...T.back, from: glyph, to: geo.markAlone },
    cursor: {
      windows: [{ show: T.cursorShow, hide: T.cursorHide, fade: 0.3 }, { show: T.cursor2Show, hide: T.cursor2Hide, fade: 0.45 }],
      moves: [
        { t0: T.move1[0], t1: T.move1[1], from: start, c1: { x: start.x + 170, y: start.y + 10 }, c2: { x: tipOnLauncher.x - 150, y: tipOnLauncher.y - 120 }, to: tipOnLauncher },
      ],
      clicks: [{ down: T.click1, up: T.click1 + 0.09, x: tipOnLauncher.x, y: tipOnLauncher.y, size: 1.1 }],
    },
    waves: null,
  };
  await page.evaluate((p) => window.__stage.setup(p), plan);

  /** A box inside the widget's shadow root (the first visible match), in story px. */
  const boxOf = (sel) => page.evaluate((sel) => {
    const sr = document.querySelector('gs-widget').shadowRoot;
    for (const b of sr.querySelectorAll(sel)) {
      const x = b.getBoundingClientRect();
      if (x.width > 0 && x.height > 0) return { x: x.left, y: x.top, w: x.width, h: x.height };
    }
    return null;
  }, sel);
  const lastTo = () => plan.cursor.moves[plan.cursor.moves.length - 1].to;
  /** The cursor's next glide (a gentle arc) and, optionally, its click there. */
  const glideTo = (t01, to, clickAt, size, bend) => {
    const from = lastTo();
    const b = bend || { x: 60, y: -80 };
    plan.cursor.moves.push({ t0: t01[0], t1: t01[1], from, c1: { x: from.x + b.x, y: from.y + b.y }, c2: { x: to.x + b.x * 0.8, y: to.y - b.y * 0.6 }, to });
    if (clickAt != null) plan.cursor.clicks.push({ down: clickAt, up: clickAt + 0.09, x: to.x, y: to.y, size: size || 0.8 });
  };

  // ─── The frames ───
  const dir = fs.mkdtempSync(path.join(OUT, '.frames-'));
  let ei = 0, vms = 0, mouse = null, lastFfb = 0;
  const checks = {};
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
        const r = await boxOf('[data-home-action="chat"]');
        if (!r) { errors.push('no «شروع گفتگو» button on home'); break; }
        const to = { x: r.x + r.w * 0.42, y: r.y + r.h * 0.56 };
        plan.cursor.moves.push({ t0: T.move2[0], t1: T.move2[1], from: tipOnLauncher, c1: { x: tipOnLauncher.x - 60, y: tipOnLauncher.y - 160 }, c2: { x: to.x + 120, y: to.y + 120 }, to });
        plan.cursor.clicks.push({ down: T.click2, up: T.click2 + 0.09, x: to.x, y: to.y, size: 0.9 });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'measure-input': {
        const r = await boxOf('[data-msg-input]');
        if (!r) { errors.push('no composer'); break; }
        const from = lastTo();
        const to = { x: r.x + r.w * 0.55, y: r.y + r.h * 0.5 };
        plan.cursor.moves.push({ t0: T.move3[0], t1: T.move3[1], from, c1: { x: from.x + 40, y: from.y + 140 }, c2: { x: to.x + 60, y: to.y - 120 }, to });
        plan.cursor.clicks.push({ down: T.click3, up: T.click3 + 0.09, x: to.x, y: to.y, size: 0.7 });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'measure-panel': {
        // the open panel's box and corner, for the sound around it
        const r = await page.evaluate((zoom) => {
          const p = document.querySelector('gs-widget').shadowRoot.querySelector('.panel');
          const x = p.getBoundingClientRect();
          return { x: x.left, y: x.top, w: x.width, h: x.height, r: parseFloat(getComputedStyle(p).borderTopLeftRadius || '0') * zoom };
        }, ZOOM);
        const ring = (tb) => [{ t: tb, life: 1.35, d0: 4, d1: 250, a: 0.78 }, { t: tb + 0.46, life: 1.35, d0: 4, d1: 250, a: 0.78 }];
        // the ringtone's cadence (runtime.js playRingtone: a ~0.9 s ring every 1.9 s)
        const bursts = [];
        for (let tb = T.invite + 0.05; tb < T.clickJoin; tb += 1.9) bursts.push(...ring(tb));
        const glows = [{ t0: T.invite, t1: T.clickJoin + 0.1, fade: 0.35, base: 0.25, kick: 0.6, pulses: bursts.map((b) => b.t), breath: 0, period: 1 }];
        const ringBursts = bursts.length;
        // The call's sound: slow soft waves from the panel while it lasts (cut at the hang-up), one
        // every 1.15 s; while the clock runs fast after connect they come quicker (up to
        // 1 + FF_RINGS times as often) and shorter-lived, and the glow swells with the speed.
        const callEnd = T.clickHang + 0.09, lerp = (a, b, k) => a + (b - a) * k;
        for (let tb = T.connected + 0.05, acc = 1; tb < callEnd; tb += 0.005) {
          const v = ffSpeed(tb);
          if (acc >= 1) { acc -= 1; bursts.push({ t: Math.round(tb * 1000) / 1000, life: lerp(2.3, 0.95, v), d0: 6, d1: lerp(290, 235, v), a: lerp(0.5, 0.62, v) }); }
          acc += 0.005 * (1 + FF_RINGS * v) / 1.15;
        }
        glows.push({ t0: T.connected, t1: callEnd, fade: 0.5, base: 0.42, kick: 0, pulses: [], breath: 0.22, period: 1.15 });
        checks.callWaves = { total: bursts.length - ringBursts, duringFastForward: bursts.filter((b) => b.t >= T.warp[0] && b.t < T.warp[1]).length };
        plan.waves = { rect: r, bursts, streams: [], glows, surge: { t0: T.warp[0], t1: T.warp[1], amp: FF_GLOW } };
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'invite': {
        // The team's invitation (POST /api/call-invitations): its system row, as invitations.ts writes and publishes it.
        const at = await nowIso();
        const exp = await page.evaluate(() => new Date(Date.now() + 300000).toISOString());
        const row = { id: 'ci000000-0000-4000-8000-000000000000', conversation_id: CONV, role: 'system', sender_type: 'system',
          text: 'You have been invited to an audio call.', body: 'You have been invited to an audio call.', time: at, created_at: at, seen_at: null,
          metadata: { kind: 'call_invitation', invitation_id: INVITE_ID, channel: 'audio', status: 'pending', expires_at: exp, operator_name: OP_NAME, wait_minutes: 5 },
          sender_id: null, sender_name: null, sender_avatar: null };
        server.messages.push(row);
        await page.evaluate((r) => window.__gsMessage([r]), row);
        await settle();
        break;
      }
      case 'measure-join': {
        const r = await boxOf('[data-ci-action="join"]');
        if (!r) { errors.push('no «پیوستن به تماس» button'); break; }
        // low on the button, so the arrow leaves its text («در حال باز کردن تماس…» next) in view
        const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.8 };
        // the cursor comes back from where it left the composer
        glideTo(T.moveJoin, to, T.clickJoin, 0.85, { x: -30, y: -150 });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'measure-min': {
        const st = await page.evaluate(() => {
          const s = document.querySelector('gs-widget').shadowRoot.querySelector('[data-call-surface]');
          return s ? s.getAttribute('data-phase') : null;
        });
        checks.phaseAtMinMeasure = st;
        if (st !== 'connected') errors.push('call surface not connected at ' + (T.connected + 0.08).toFixed(2) + ' s (' + st + ')');
        const r = await boxOf('[data-call-host] [data-call-size]');
        if (!r) { errors.push('no minimise button'); break; }
        const to = { x: r.x + r.w * 0.55, y: r.y + r.h * 0.6 };
        // from where it joined (low on the right) up the right side and over the top to the
        // corner: clear of the orb, the timer and its bars while the clock runs fast
        const from = lastTo();
        plan.cursor.moves.push({ t0: T.moveMin[0], t1: T.moveMin[1], from, c1: { x: from.x + 200, y: from.y - 640 }, c2: { x: to.x + 420, y: to.y - 40 }, to });
        // no ripple here: the surface hides on the release, and a ring left at the press point would
        // stand around the header's X (as if the hand were closing the chat); the card's pop-in answers it
        plan.cursor.clicks.push({ down: T.clickMin, up: T.clickMin + 0.09, x: to.x, y: to.y, size: 0.7, ripple: false });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'measure-mini': {
        // after the minimise the hand leaves the header's X and rests on the call card's empty side
        // its resting box: the card's own pop-in has just begun, so read it at the pop-in's end
        const r = await page.evaluate(() => {
          const el = document.querySelector('gs-widget').shadowRoot.querySelector('[data-call-host].is-mini');
          if (!el) return null;
          const anims = el.getAnimations({ subtree: true });
          for (const a of anims) { try { a.pause(); a.currentTime = a.effect.getComputedTiming().endTime; } catch (_) {} }
          const x = el.getBoundingClientRect();
          for (const a of anims) { try { a.currentTime = 0; } catch (_) {} }
          return x.width > 0 ? { x: x.left, y: x.top, w: x.width, h: x.height } : null;
        });
        if (!r) { errors.push('no minimised call card'); break; }
        checks.miniCard = { w: Math.round(r.w), h: Math.round(r.h) };
        const from = lastTo();
        const to = { x: r.x + r.w * 0.8, y: r.y + r.h * 0.44 };
        plan.cursor.moves.push({ t0: T.moveRest[0], t1: T.moveRest[1], from, c1: { x: from.x + 30, y: from.y + 60 }, c2: { x: to.x - 10, y: to.y - 50 }, to, ease: 'out' });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'server-ended': {
        // endCallSession (services/calls/endSession.ts) from the console's /end: ended_by 'system',
        // its duration from the call's connected_at; the row it writes, published to the conversation.
        // Once the widget's own hang-up reaches /end (the route above wrote the row), the session is
        // already ended and the console's /end writes nothing more.
        if (server.endedDuration != null) break;
        const at = await nowIso();
        const dur = await page.evaluate(() => (window.__lkStandIn ? Math.max(0, Math.floor((Date.now() - window.__lkStandIn.connectedAt) / 1000)) : 0));
        const mm = String(Math.floor(dur / 60)).padStart(2, '0'), ss = String(dur % 60).padStart(2, '0');
        const row = { id: 'e1000000-0000-4000-8000-000000000000', conversation_id: CONV, role: 'system', sender_type: 'system',
          text: `Call ended · ${mm}:${ss}`, body: `Call ended · ${mm}:${ss}`, time: at, created_at: at, seen_at: null,
          metadata: { kind: 'call_ended', call_session_id: CALL_ID, call_type: 'audio', ended_by: 'system', end_reason: 'system_ended', duration_seconds: dur, ended_at: at },
          sender_id: null, sender_name: null, sender_avatar: null };
        server.messages.push(row);
        server.endedDuration = dur;
        await page.evaluate((r) => window.__gsMessage([r]), row);
        await settle();
        break;
      }
      case 'measure-hang': {
        const r = await boxOf('[data-call-host].is-mini [data-call-action="hangup"]');
        if (!r) { errors.push('no hang-up button on the call card'); break; }
        const to = { x: r.x + r.w * 0.52, y: r.y + r.h * 0.3 };
        glideTo(T.moveHang, to, T.clickHang, 0.75, { x: 40, y: 60 });
        // then up into the header's empty middle, between «…» and the name
        const hd = await boxOf('.panel.visible [data-panel-close]');
        if (hd) {
          const rest = { x: hd.x + hd.w * 0.5 + 250, y: hd.y + hd.h * 0.5 + 6 };
          plan.cursor.moves.push({ t0: T.moveOff[0], t1: T.moveOff[1], from: to, c1: { x: to.x + 40, y: to.y - 60 }, c2: { x: rest.x - 10, y: rest.y + 60 }, to: rest, ease: 'out' });
        }
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'measure-close': {
        // the X in the conversation's header (the panel's own close button)
        const r = await boxOf('.panel.visible [data-panel-close]');
        if (!r) { errors.push('no close button in the open panel'); break; }
        const from = lastTo();
        const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.55 };
        plan.cursor.moves.push({ t0: T.moveX[0], t1: T.moveX[1], from, c1: { x: from.x + 50, y: from.y - 60 }, c2: { x: to.x + 70, y: to.y + 90 }, to });
        plan.cursor.clicks.push({ down: T.clickX, up: T.clickX + 0.09, x: to.x, y: to.y, size: 0.8 });
        plan.cursor.moves.push({ t0: T.moveRelax[0], t1: T.moveRelax[1], from: to, c1: { x: to.x + 15, y: to.y + 30 }, c2: { x: to.x + 40, y: to.y + 80 }, to: { x: to.x + 50, y: to.y + 95 }, ease: 'out' });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'host-class':
        await page.evaluate((d) => {
          const h = document.querySelector('gs-widget');
          if (d.add) h.classList.add(d.add);
          if (d.remove) h.classList.remove(d.remove);
        }, e.data);
        break;
      case 'launcher-class':
        await page.evaluate((c) => document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').classList.add(c), e.data);
        break;
      case 'story-class':
        await page.evaluate((c) => {
          if (c === 'booked') { for (const el of document.querySelectorAll('.pick')) el.classList.add('on'); return; }
          document.querySelector('.story').classList.add(c);
        }, e.data);
        break;
      case 'park': await page.mouse.move(20, 1900); mouse = null; break;
      case 'char': await page.keyboard.insertText(e.data); break;
      case 'enter': await page.keyboard.press('Enter'); await settle(); break;
      case 'typing': {
        // The team has read it (the visitor's ticks turn to seen), then types (routes/conversations.ts: the name rides along).
        const ids = server.messages.filter((m) => m.role === 'visitor').map((m) => m.id);
        await page.evaluate(({ ids, name }) => { window.__gsSeen({ conversation_id: 'c-story', message_ids: ids, seen_at: new Date().toISOString() }); window.__gsTyping({ actor: 'agent', name }); }, { ids, name: OP_NAME });
        await settle();
        break;
      }
      case 'answer': {
        // Sara's first message: the join line right before it (services/operatorReplyJoin.ts), then the reply.
        const at = await nowIso();
        const join = { id: 'j1000000-0000-4000-8000-000000000000', conversation_id: CONV, role: 'system', sender_type: 'system',
          text: `${OP_NAME} joined the conversation`, body: `${OP_NAME} joined the conversation`, time: at, created_at: at, seen_at: null,
          metadata: { kind: 'routing_agent_joined', agent_name: OP_NAME }, sender_id: null, sender_name: null, sender_avatar: null };
        const row = { id: 'a1000000-0000-4000-8000-000000000000', role: 'agent', sender_type: 'agent', sender_name: OP_NAME, sender_avatar: null, text: A, time: at, conversation_id: CONV };
        server.messages.push(join, row);
        await page.evaluate((r) => window.__gsMessage(r), [join, row]);
        await settle();
        break;
      }
      case 'book': {
        const at = await nowIso();
        const row = { id: 'a2000000-0000-4000-8000-000000000000', role: 'agent', sender_type: 'agent', sender_name: OP_NAME, sender_avatar: null, text: BOOK, time: at, conversation_id: CONV };
        server.messages.push(row);
        await page.evaluate((r) => window.__gsMessage([r]), row);
        await settle();
        break;
      }
    }
  };
  for (let i = 0; i < total; i++) {
    const t = i / FPS;
    storyT = t;
    const target = Math.round(t * 1000) + warpMs(t);
    if (target > vms) { await page.clock.runFor(target - vms); vms = target; }
    while (ei < events.length && events[ei].t <= t + 1e-6) await run(events[ei++]);
    // what the server published in answer to a request (the call_ended row after the hang-up)
    while (deferred.length && deferred[0].due <= t + 1e-6) {
      await deferred.shift().fn();
      await settle();
    }
    while (pendingRT.length && pendingRT[0].due <= t + 1e-6) {
      const r = pendingRT.shift();
      await page.evaluate((row) => window.__gsMessage([row]), r.row);
      await settle();
    }
    if (Math.abs(t - (T.connected + 0.05)) < 0.5 / FPS) {
      checks.connectedAt = await page.evaluate(() => { const s = document.querySelector('gs-widget').shadowRoot.querySelector('[data-call-surface]'); return s && s.getAttribute('data-phase'); });
    }
    const ffb = Math.round(FF_BLUR * ffSpeed(t) * 1000) / 1000;
    if (ffb !== lastFfb) {
      await page.evaluate((b) => document.querySelector('gs-widget').style.setProperty('--story-ffb', b + 'px'), ffb);
      lastFfb = ffb;
    }
    if (Math.abs(t - (T.warp[0] + T.warp[1]) / 2) < 0.5 / FPS) {
      checks.timerAtFastForwardPeak = await page.evaluate(() => { const e = document.querySelector('gs-widget').shadowRoot.querySelector('[data-call-timer]'); return e && e.textContent; });
    }
    if (Math.abs(t - T.warp[1]) < 0.5 / FPS) {
      checks.timerAtFastForwardEnd = await page.evaluate(() => { const e = document.querySelector('gs-widget').shadowRoot.querySelector('[data-call-timer]'); return e && e.textContent; });
    }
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
    // the flying mark follows the launcher's box as its entrance plays
    await page.evaluate((t) => {
      const r = document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').getBoundingClientRect();
      window.__stage.flight(t, { x: r.left, y: r.top, w: r.width, h: r.height });
    }, t);
    const want = !ONLY || ONLY.some((x) => Math.abs(x - t) < 0.5 / FPS);
    if (want) {
      const f = ONLY ? path.join(OUT, `still-${t.toFixed(2)}.png`) : path.join(dir, `f${String(i).padStart(5, '0')}.png`);
      await page.screenshot({ path: f, caret: 'hide' });
    }
    if (ONLY && t > Math.max(...ONLY)) break;
    if (opt('until') && t > Number(opt('until'))) break;
  }

  if (!ONLY && !opt('until')) {
    const mp4 = path.join(OUT, `${NAME}.mp4`);
    // the poster is the invitation ringing, not the closing logo
    const pi = Math.min(total - 1, Math.round(T.poster * FPS));
    fs.copyFileSync(path.join(dir, `f${String(pi).padStart(5, '0')}.png`), path.join(OUT, `${NAME}.png`));
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, 'f%05d.png'),
      '-map_metadata', '-1', '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.2', '-pix_fmt', 'yuv420p', '-crf', '17', '-preset', 'slow',
      '-movflags', '+faststart', mp4]);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', mp4, '-vf',
      `select='not(mod(n\\,${Math.round(FPS / 2)}))',scale=270:480,tile=4x${Math.ceil(DURATION * 2 / 4)}:color=white`,
      '-frames:v', '1', path.join(OUT, `${NAME}-contact.png`)]);
  }
  if (!has('keep-frames')) fs.rmSync(dir, { recursive: true, force: true });
  await browser.close();
  const r2 = (x) => Math.round(x * 100) / 100;
  console.error('timeline', JSON.stringify({ answer: r2(T.answer), invite: r2(T.invite), join: r2(T.clickJoin), connected: r2(T.connected), warp: T.warp.map(r2), minimise: r2(T.clickMin), book: r2(T.book), hangUp: r2(T.clickHang), ended: r2(T.ended), poster: r2(T.poster), clickX: r2(T.clickX), handOver: r2(T.back.start), landCentre: r2(T.back.arrive), logoSettled: r2(T.back.arrive + END.rebuild), end: r2(T.end) }));
  console.log(JSON.stringify({ name: NAME, duration: DURATION, frames: total, fulfilled: log.fulfilled, aborted: log.aborted, apiCalls: [...new Set(log.api)], callDuration: server.endedDuration, checks, errors }, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
