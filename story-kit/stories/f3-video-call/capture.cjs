#!/usr/bin/env node
// f3-video-call: WebYar's REAL chat widget and its video call, recorded frame by
// frame as a 1080x1920 story. Built on s1-widget's capture (the approved template).
//
// The page is f3-video-call/index.html (the white kit backdrop, the logo build and
// its viewfinder, a home-decor shop's product page, the flying mark, a drawn mouse
// cursor and the frame around the call). Into it the repository's own
// public/widget/loader.js boots exactly as on a customer's site: POST
// /api/widget/boot (answered here, with webyar.ai's look: template t1 and its
// options, the brand colour), the launcher, then on the first intent the registry,
// the t1 renderer, runtime.js, its modules and runtime-call.js (the call engine),
// all served from the local checkout. Every API call is answered in memory and
// everything else is aborted, so nothing leaves the machine and no real
// conversation, visitor or call exists.
//
// The call is the widget's own invitation flow: the team's invitation arrives as
// the server writes it (a system message, metadata.kind 'call_invitation',
// services/calls/invitations.ts), the cursor presses the card's real Join, the
// widget posts /api/widget/call-invitations/:id/join (answered with the shape of
// routes/widgetCallInvitations.ts), runtime-call.js connects through a stand-in for
// the LiveKit SDK (livekit-standin.js: no server can exist offline), and runtime.js
// draws its in-panel video call. The operator's camera is scene.js's canvas (an
// illustrated room with the sofa), a real MediaStreamTrack in the widget's <video>.
// The cursor hangs up with the real button (/end), and the server's 'call_ended'
// row arrives as it would.
//
// Time is virtual (page.clock), as in s1: each frame the clock advances 1/30 s,
// the scripted events due by then run, every CSS animation in the page and in the
// widget's shadow root is set to (now − the moment it began), and the operator's
// camera draws the frame for this moment and waits until the widget's <video> has
// presented it (requestVideoFrameCallback), so the video is frame-exact too.
// During the call the page's clock runs ahead of the story for 1.4 s (a fast-forward
// of WARP seconds, as f2 does), so the widget's own call timer reads a call of over a
// minute while every animation and the operator's camera keep their pace; the stage
// marks it (stage.js: the frame's lamp pulses faster, the timer's digits soften).
//
// Usage: node f3-video-call/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames]
//   outdir defaults to out/f3-video-call (relative to the stories folder).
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
const NAME = 'f3-video-call';
const OUT = path.resolve(STORIES, argv[0] && !argv[0].startsWith('--') ? argv[0] : 'out/' + NAME);
const FPS = Number(opt('fps', 30));
const ONLY = opt('only', '') ? opt('only').split(',').map(Number) : null;

// ─── The site the story pretends to be on (reserved name, never resolves) ───
const ORIGIN = 'https://decor.example';
const DIR = '/' + NAME + '/';
const WS = '5f0c3a2e-8b1d-4c6e-9a7f-2d4b6e8f0a1c';
const CLOCK_START = '2026-12-16T10:41:00Z'; // 14:11 in Tehran
const CONV = 'c-story';
const INVITE = '7d2e4f60-3b1a-4c8e-9f2d-6a5b4c3d2e1f';
const CALL = 'a1c3e5f7-2b4d-4f6a-8c0e-1d3f5b7d9e0a';

// ─── Geometry (story px) ───
const ZOOM = 2.05;                 // the widget at 2.05x: its 14.5px message text reads ~30px
const HOST = { x: 48, y: 326, w: 984, h: 1280 }; // the browser window's page area (stage.css .site .page)
const PANEL_H = 568;               // the panel's own max-height (CSS px): a browser window ~686px tall

// ─── The conversation ───
const Q = 'سلام، می‌شه رنگ واقعی این مبل رو ببینم؟';
const A = 'بله، با تماس تصویری نشانتان می‌دهم.';
// The operator has no profile name, like s1's team rows: their answer shows the
// workspace mark, and the invitation card carries operator_name null
// (invitations.ts loadOperatorName), so t1 writes its own headline
// «به یک تماس تصویری دعوت شده‌اید». Name and card stay consistent.
const OP_NAME = null;

// ─── The timeline (story seconds) ───
// The intro (stage.css): the lockup builds (logo, tagline 1.95 s, title 2.2 s), the
// viewfinder snaps around it (2.85 s), closes in on the mark as the words leave
// (3.45-3.92 s), the mark's dots become the recording dot on the white stage
// (3.92-4.48 s), the mark takes off (4.6 s) and the website rises under it (5.13 s,
// once the mark has passed the gallery's teal sofa photo and thumbnails).
const T = {
  fly: { start: 4.6, land: 5.48 },   // the mark leaves the lockup (after its viewfinder and REC dot) and lands on the launcher's glyph
  enter: 5.42,               // the launcher's own entrance (lk-kit-enter), as the loader plays it on reveal
  ping: 6.05,                // its attention ring
  cursorShow: 5.85,
  move1: [5.9, 6.75],        // to the launcher (real hover on arrival)
  click1: 7.15,              // press; release 0.09 s later → the real widget opens
  move2: [7.78, 8.3],        // to «شروع گفتگو» on the home view
  click2: 8.42,
  move3: [8.62, 9.02],       // into the composer
  click3: 9.1,
  cursorHide: 9.3,
  typeStart: 9.32,
};
const CPS = 28;                  // the visitor's typing speed (chars per second)
const AFTER_SEND_TYPING = 0.35;  // the team starts typing
const TYPING_FOR = 0.8;
const INVITE_AFTER = 0.6;        // the operator presses "video call" after their answer
const JOIN_RTT = 0.3;            // Join's request to the answer: the button reads «در حال باز کردن تماس…» meanwhile
const CONNECT = 0.6;             // livekit-standin.js CONNECT_MS: the call is live this long after the join answer
// The operator's camera, live, until the visitor hangs up: the room (v 0-3.15),
// the push-in to the fabric while the story fast-forwards the call (v 3.15-4.55,
// WARP seconds of call in 1.4 s), the swatch fan (v 4.75-5.85), the poster (v 6.05),
// the hang-up (v 7.0). The widget's 1 Hz ticker started with the panel (the first
// click), a few hundredths of a second after a whole second of the call's clock, so
// the timer turns 01:13 at about v 6.45 and reads it steadily until the hang-up.
const VIDEO_FOR = 7.0;
const WARP_AT = 3.15;            // into the call (v), the fast-forward starts …
const WARP_FOR = 1.4;            // … and lasts this long in the story
const WARP = 66.65;              // seconds of call it adds (the page's clock runs this far ahead)
const easeInOut = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (x * (6 * x - 15) + 10)); // smootherstep, as f2
/** The virtual clock's lead over the story (ms) at story time t. */
function warpMs(t) { return T.warp ? Math.round(WARP * 1000 * easeInOut((t - T.warp[0]) / (T.warp[1] - T.warp[0]))) : 0; }
const END = {
  // hang-up → the 'call_ended' row in the thread. Today the widget's own /end
  // never leaves (see knownIssues): the operator's console sees the visitor
  // leave and ends the call 1.5 s later as 'system_ended'
  // (OperatorCallContext.tsx's visitor-left fallback), which writes the row.
  ended: 1.55,    // the fallback's 1.5 s, plus the request
  read: 0.7,      // that row, before the cursor comes back for the X
  toX: 0.8,       // the cursor's glide to the panel's X
  press: 0.13,    // arrival → press
  beat: 0.95,     // release → the mark leaves the launcher (close, the launcher's return, a calm beat)
  flight: 1.2,    // the hand-over and the flight back to the centre
  focus: 0.3,     // the viewfinder closes in on the landing spot this long before the mark lands
  rebuild: 2.15,  // the lockup builds again: the word, the tagline (1.05-1.95 s), the title (1.3-2.15 s)
  hold: 2.05,     // the final lockup, still in its viewfinder (the halo breathes): SERIES-FIX §2's 2.0-2.5 s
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
  at(T.move3[0] - 0.02, 'measure-input');
  at(T.click3, 'down');
  at(T.click3 + 0.09, 'up');
  at(T.cursorHide + 0.4, 'park');
  // the question, typed into the real composer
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
  T.answer = T.typing + TYPING_FOR;
  T.invite = T.answer + INVITE_AFTER;
  at(T.typing, 'typing');
  at(T.answer, 'answer');
  at(T.invite, 'invite');
  // the card's Join
  T.cursor2Show = T.invite + 0.35;
  T.moveJ = [T.cursor2Show + 0.05, T.cursor2Show + 0.8];
  T.clickJ = T.moveJ[1] + 0.13;
  const upJ = T.clickJ + 0.09;
  T.cursor2Hide = upJ + 0.15;
  at(T.moveJ[0] - 0.02, 'measure-join');
  at(T.clickJ, 'down');
  at(upJ, 'up-join');
  T.joinAnswer = upJ + JOIN_RTT;
  at(T.joinAnswer, 'join-answer');
  at(T.joinAnswer + 0.25, 'invite-joined');  // the server's copy of the card, now 'joined'
  at(T.cursor2Hide + 0.5, 'park');
  // the call: live CONNECT later; the visitor hangs up VIDEO_FOR after that
  T.videoStart = T.joinAnswer + CONNECT;
  T.warp = [T.videoStart + WARP_AT, T.videoStart + WARP_AT + WARP_FOR];
  T.clickH = T.videoStart + VIDEO_FOR;
  T.cursor3Show = T.clickH - 0.9;
  T.moveH = [T.cursor3Show + 0.05, T.clickH - 0.13];
  const upH = T.clickH + 0.09;
  T.cursor3Hide = upH + 0.15;
  at(T.moveH[0] - 0.02, 'measure-hangup');
  at(T.clickH, 'down-hangup');
  at(upH, 'up');
  at(upH, 'story-class', 'released');
  if (has('debug')) at(upH + 0.2, 'probe');
  at(T.cursor3Hide + 0.5, 'park');
  T.ended = upH + END.ended;
  at(T.ended, 'call-ended');
  at(T.ended + 0.05, 'call-ended-event');       // and the same end's realtime 'call:ended' event
  T.poster = T.videoStart + 6.05;  // the swatch fan fully open on the sofa, the timer past a minute, before the cursor comes back
  // ── the ending (s1's): the X, the launcher, the mark back to the centre ──
  T.cursor4Show = T.ended + END.read;
  T.move4 = [T.cursor4Show + 0.05, T.cursor4Show + 0.05 + END.toX];
  T.click4 = T.move4[1] + END.press;
  const up4 = T.click4 + 0.09;
  T.move5 = [up4 + 0.1, up4 + 0.8];                                    // the hand relaxes, the arrow fades
  T.cursor4Hide = up4 + 0.15;
  const b0 = up4 + END.beat;
  T.back = { start: b0, tint: b0 + 0.16, lift: b0 + 0.28, arrive: b0 + END.flight };
  T.end = T.back.arrive + END.rebuild + END.hold;
  at(T.move4[0] - 0.02, 'measure-close');
  at(T.click4, 'down');
  at(up4, 'up');
  at(T.cursor4Hide + 0.5, 'park');
  at(b0 + 0.14, 'launcher-class', 's1-covered');  // the drawn white bubble now covers the real glyph exactly: hide it under it
  at(b0 + 0.18, 'launcher-class', 's1-exit');     // the button shrinks away under the mark (its entrance, reversed)
  at(b0 + 0.15, 'story-class', 'ending');         // the website sinks away (gone by the time .focus snaps in)
  at(T.back.arrive - END.focus, 'story-class', 'focus');  // the viewfinder closes in on the landing spot
  at(T.back.arrive, 'story-class', 'rebuild');    // the lockup's own mark takes over; the word and title return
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
    debugMode: has('debug'),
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
    logoUrl: `${ORIGIN}${DIR}workspace-logo.svg`,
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
    // The vendored SDK's place: here the stand-in (no LiveKit server can exist offline).
    livekitSdkUrl: `${ORIGIN}${DIR}livekit-standin.js`,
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
const OPERATOR = { name: '', avatar: null, online: true };
// A workspace whose plan has voice_video with the video channel on (services/realtime/effectivePolicy.ts's shape).
const POLICY = {
  effective_provider: 'centrifugo', provider_locked: false, degraded_mode: false, force_polling: false, typing_suppressed: false,
  reconnect_backoff_multiplier: 1, throttle_new_conversations: false, slow_mode_messages: false, operator_load_shedding: false,
  priority_only_mode: false, effective_call_provider: 'livekit', call_degraded_mode: false, audio_only_mode: false, video_disabled: false,
  recording_forced: false, call_failover_epoch: '3b9c1d2e4f5a', voice_enabled: true, video_enabled: true, recording_enabled: false,
  queue_enabled: false, visitor_initiated_audio: false, visitor_initiated_video: false, pre_chat_required: false, failover_epoch: '8d7c6b5a4f3e',
};

/** A realtime driver standing in for Centrifugo: it carries the team's typing, seen and the messages the server publishes. */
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
      '--autoplay-policy=no-user-gesture-required'],
  });
  const ctx = await browser.newContext({
    viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1, locale: 'fa-IR', timezoneId: 'Asia/Tehran',
    reducedMotion: 'no-preference', serviceWorkers: 'block',
  });
  const page = await ctx.newPage();
  const errors = [];
  const notes = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text());
    else if (has('debug') && /gs-call\]|stand-in/i.test(m.text())) notes.push(m.type() + ': ' + m.text().slice(0, 300));
  });
  if (has('debug')) {
    page.on('request', (r) => { if (/call-invitations/.test(r.url())) notes.push('request ' + r.method() + ' ' + r.url()); });
    page.on('requestfailed', (r) => notes.push('requestfailed ' + r.url() + ' ' + (r.failure() && r.failure().errorText)));
    page.on('requestfinished', (r) => { if (/call-invitations/.test(r.url())) notes.push('finished ' + r.url()); });
  }

  // ─── Network: everything answered here, the rest aborted and logged ───
  const log = { fulfilled: 0, aborted: [], api: [] };
  let inflight = 0;
  const server = { messages: [], conversation: null, callSeconds: 0 };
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
      if (p.startsWith('/api/')) log.api.push(req.method() + ' ' + p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id'));
      if (p === DIR + 'index.html') {
        // The page as a customer's site carries it: the loader tag, the same one webyar.ai has.
        const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').replace('</body>',
          `<script id="gs-widget-loader" src="${ORIGIN}/widget/loader.js" data-workspace-id="${WS}" data-api-base="${ORIGIN}" data-asset-base="${ORIGIN}" async></script>\n</body>`);
        log.fulfilled++;
        return route.fulfill({ status: 200, contentType: TYPES['.html'], body: html });
      }
      if (p.startsWith(DIR) || p.startsWith('/kit/')) {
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
        return json({ session_token: 'story-token', workspace_id: WS, protocol: 3, is_new_visitor: true, availability: { state: 'online' }, effective_policy: POLICY, config: widgetConfig() });
      }
      if (p === '/api/widget/config') return json(widgetConfig());
      if (p.includes('/api/widget/identity/me')) return json({ identity_state: 'anonymous', contact: null });
      if (p.includes('/api/widget/identity/history')) return json({ conversation_id: null, messages: [] });
      // ── the call invitation (routes/widgetCallInvitations.ts) ──
      const ci = /^\/api\/widget\/call-invitations\/([^/]+)\/(join|decline|end)$/.exec(p);
      if (ci && method === 'POST') {
        if (ci[1] !== INVITE) return json({ error: 'invitation_not_found' }, 404);
        const at = await nowIso();
        if (ci[2] === 'join') {
          // held until the story's moment ('join-answer'): the network's round trip
          inflight--;
          await new Promise((res) => { server.releaseJoin = res; });
          inflight++;
          return json({
            invitation_id: INVITE, call_id: CALL, call_type: 'video', token: 'story-livekit-token',
            expires_at: new Date(Date.parse(at) + 600000).toISOString(),
            ws_url: 'wss://rt.decor.example', rtc_url: 'wss://livekit.decor.example',
            turn: { urls: [], username: null, credential: null }, ice_policy: 'all', warnings: [],
          });
        }
        if (ci[2] === 'end') {
          return json({ ok: true, call_session_id: CALL, conversation_id: CONV, workspace_id: WS, state: 'ended', ended_at: at,
            ended_by: 'visitor', end_reason: 'visitor_ended', duration_seconds: server.callSeconds, was_active: true });
        }
        return json({ invitation: { id: INVITE, status: 'declined' }, status: 'declined' });
      }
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
        const b = req.postDataJSON() || {};
        const id = `v${server.messages.length + 1}-0000-4000-8000-000000000000`;
        const at = await nowIso();
        if (!server.conversation) server.conversation = { id: CONV, at, preview: '' };
        server.conversation.at = at; server.conversation.preview = b.text || b.content || '';
        server.messages.push({ id, role: 'visitor', sender_type: 'contact', text: b.text || b.content || '', time: at, conversation_id: CONV });
        return json({ ok: true, conversation_id: CONV, message_id: id });
      }
      if (p.includes('/api/realtime/connect')) {
        return json({ vendor: 'centrifugo', token: 't', ws_url: 'wss://realtime.decor.example', capabilities: { supportsTyping: true, supportsRealtime: true } });
      }
      if (p.includes('/api/widget/ai-agent/qna-suggestions')) return json({ questions: [] });
      if (p.includes('/api/widget/kb/categories')) return json({ locale: 'fa', categories: [], articles: [] });
      if (p.endsWith('/api/widget/queue')) return json({ position: null, wait_minutes: null });
      if (p === '/api/widget/departments/visible') {
        // routes/widgetDepartments.ts for a workspace with no departments
        const ch = ['chat', 'audio', 'video'].includes(url.searchParams.get('channel')) ? url.searchParams.get('channel') : 'chat';
        return json({ mode: 'general', channel: ch, default_department_id: null, visible_departments: [] });
      }
      if (p.includes('/api/')) { log.aborted.push('unanswered ' + method + ' ' + p); return json({}); }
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
  await page.goto(`${ORIGIN}${DIR}index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!document.querySelector('gs-widget')?.shadowRoot?.querySelector('.launcher.revealed.lk-kit'), undefined, { timeout: 30000, polling: 100 });
  // The visitor's first intent (as a mouse resting on the launcher does): the
  // panel's files load and run, init waits for the click.
  await page.evaluate(() => document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => !!(window.__gs_runtime && window.__gs_presentation_registry && window.__gs_presentation_t1), undefined, { timeout: 30000, polling: 100 });
  // the call engine, loaded by the loader alongside the runtime
  await page.waitForFunction(() => !!(window.__gs_call && window.__gs_call.engine), undefined, { timeout: 30000, polling: 100 });
  await page.waitForFunction(() => !!(window.__f3scene && window.__f3scene.ready()), undefined, { timeout: 30000, polling: 100 });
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
    // --f3-warp-filter: the stage's soft blur on the call timer's digits while the
    // story fast-forwards the call (stage.js sets it on the host; unset, nothing).
    st.textContent = `.shell{zoom:${zoom}!important}.panel{max-height:${panelH}px!important}` +
      '[data-call-timer]{filter:var(--f3-warp-filter,none)}' +
      '.launcher.lk-kit.s1-covered svg.chat-icon.lk-kit-glyph{opacity:0;transition:none}' +
      '.launcher.lk-kit.s1-exit{animation:s1-fab-out .42s cubic-bezier(.5,0,.75,0) forwards;pointer-events:none}' +
      '@keyframes s1-fab-out{from{opacity:1;transform:none}to{opacity:0;transform:translateY(18px) scale(.6)}}';
    sr.appendChild(st);
    // The call host fills the panel (inset:0) and relies on the panel's rounded
    // overflow clip; under the capture's 2.05x zoom Chrome drops that clip for the
    // call's dark backgrounds after a repaint (a square black corner appears when
    // the hang-up is hovered). The same rounded shape as a clip-path on the host
    // keeps it: capture-only, nothing the widget's look changes.
    // (Set once the call opens, from the open panel's own radii: see 'up-join'.)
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
    // seek the stage's own animations to 3.3 s to read the built logo (before its REC dot)
    for (const a of document.getAnimations()) { a.pause(); a.currentTime = 3300; }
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
    fly: { start: T.fly.start, land: T.fly.land, whiten: T.enter + 0.08, end: T.enter + 0.45, from: geo.mark },
    // the way back: from the resting launcher's glyph to the mark alone in the centre
    back: { ...T.back, from: glyph, to: geo.markAlone },
    // the frame's lamp (from the call's frame coming in) and the fast-forward
    lamp: { show: T.joinAnswer, warp: T.warp },
    cursor: {
      windows: [
        { show: T.cursorShow, hide: T.cursorHide, fade: 0.3 },
        { show: T.cursor2Show, hide: T.cursor2Hide, fade: 0.45 },
        { show: T.cursor3Show, hide: T.cursor3Hide, fade: 0.45 },
        { show: T.cursor4Show, hide: T.cursor4Hide, fade: 0.45 },
      ],
      moves: [
        { t0: T.move1[0], t1: T.move1[1], from: start, c1: { x: start.x + 170, y: start.y + 10 }, c2: { x: tipOnLauncher.x - 150, y: tipOnLauncher.y - 120 }, to: tipOnLauncher },
      ],
      clicks: [{ down: T.click1, up: T.click1 + 0.09, x: tipOnLauncher.x, y: tipOnLauncher.y, size: 1.1 }],
    },
  };
  await page.evaluate((p) => window.__stage.setup(p), plan);

  const rectOf = (sel) => page.evaluate((sel) => {
    const sr = document.querySelector('gs-widget').shadowRoot;
    for (const b of sr.querySelectorAll(sel)) {
      const x = b.getBoundingClientRect();
      if (x.width > 0 && x.height > 0) return { x: x.left, y: x.top, w: x.width, h: x.height };
    }
    return null;
  }, sel);
  const lastTo = () => plan.cursor.moves[plan.cursor.moves.length - 1].to;
  const glideTo = async (t0, t1, to, c1d, c2d, clickAt, size) => {
    const from = lastTo();
    plan.cursor.moves.push({ t0, t1, from, c1: { x: from.x + c1d.x, y: from.y + c1d.y }, c2: { x: to.x + c2d.x, y: to.y + c2d.y }, to });
    plan.cursor.clicks.push({ down: clickAt, up: clickAt + 0.09, x: to.x, y: to.y, size });
    await page.evaluate((p) => window.__stage.setup(p), plan);
  };
  // After a click that swaps the widget's view under the arrow («شروع گفتگو», the
  // hang-up), the new view's text would sit under the ripple and the arrow: that
  // click's ripple fades out within 0.2 s, and the hand relaxes about 60 px down-left,
  // off the text (the X's click relaxes down-right the same way: move5).
  const relaxAfter = async (t0, t1) => {
    plan.cursor.clicks[plan.cursor.clicks.length - 1].ripple = 0.2;
    const from = lastTo();
    plan.cursor.moves.push({ t0, t1, from, c1: { x: from.x - 18, y: from.y + 22 }, c2: { x: from.x - 46, y: from.y + 56 }, to: { x: from.x - 60, y: from.y + 60 }, ease: 'out' });
    await page.evaluate((p) => window.__stage.setup(p), plan);
  };

  // ─── The operator's camera: draw this moment's frame and wait until the widget's <video> shows it ───
  let videoFrames = 0, videoWaits = 0, videoSlow = 0;
  const cameraFrame = async (t) => {
    const before = await page.evaluate((t) => {
      if (!window.__f3scene.live()) return null;
      const v = document.querySelector('gs-widget').shadowRoot.querySelector('[data-call-remote-video]');
      let n = -1;
      if (v && v.srcObject) {
        if (!v.__f3cb) {
          v.__f3n = 0;
          const loop = (now, m) => { v.__f3n = m.presentedFrames; v.requestVideoFrameCallback(loop); };
          v.requestVideoFrameCallback(loop);
          v.__f3cb = true;
        }
        n = v.__f3n;
      }
      window.__f3scene.draw(t);
      return n;
    }, t);
    if (before == null) return;
    videoFrames++;
    if (before < 0) return;
    const r0 = Date.now();
    for (;;) {
      const n = await page.evaluate(() => {
        const v = document.querySelector('gs-widget').shadowRoot.querySelector('[data-call-remote-video]');
        return v && v.__f3cb ? v.__f3n : -1;
      });
      if (n > before) { videoWaits++; break; }
      if (Date.now() - r0 > 1500) { videoSlow++; notes.push(`video frame at ${t.toFixed(2)} not presented in 1.5 s`); break; }
      await sleep(3);
    }
  };

  // ─── The frames ───
  const dir = fs.mkdtempSync(path.join(OUT, '.frames-'));
  let ei = 0, vms = 0, mouse = null;
  const vfCheck = [], timerTrace = [];
  const msgRow = (m) => ({
    id: m.id, conversation_id: CONV, role: 'system', sender_type: 'system', text: m.body, body: m.body, time: m.at, created_at: m.at,
    seen_at: null, metadata: m.metadata, sender_id: null, sender_name: null, sender_avatar: null,
  });
  let inviteRow = null;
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
        const r = await rectOf('[data-home-action="chat"]');
        if (!r) { errors.push('no «شروع گفتگو» button on home'); break; }
        const panel = await rectOf('.panel.visible');
        if (panel) plan.callframe = panel; else errors.push('no open panel to frame');
        const to = { x: r.x + r.w * 0.42, y: r.y + r.h * 0.56 };
        await glideTo(T.move2[0], T.move2[1], to, { x: -60, y: -160 }, { x: 120, y: 120 }, T.click2, 0.9);
        // the panel turns to the conversation under the arrow: it relaxes off the welcome text, then glides to the composer
        await relaxAfter(T.click2 + 0.1, T.move3[0]);
        break;
      }
      case 'measure-input': {
        const r = await rectOf('[data-msg-input]');
        if (!r) { errors.push('no composer'); break; }
        const to = { x: r.x + r.w * 0.55, y: r.y + r.h * 0.5 };
        await glideTo(T.move3[0], T.move3[1], to, { x: 40, y: 140 }, { x: 60, y: -120 }, T.click3, 0.7);
        break;
      }
      case 'measure-join': {
        const r = await rectOf('[data-ci-action="join"]');
        if (!r) { errors.push('no Join on the invitation card'); break; }
        const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.58 };
        await glideTo(T.moveJ[0], T.moveJ[1], to, { x: 30, y: -120 }, { x: 140, y: 90 }, T.clickJ, 0.85);
        break;
      }
      case 'measure-hangup': {
        const r = await rectOf('[data-call-action="hangup"]');
        if (!r) { errors.push('no hang-up button in the call'); break; }
        const to = { x: r.x + r.w * 0.56, y: r.y + r.h * 0.6 };
        await glideTo(T.moveH[0], T.moveH[1], to, { x: 120, y: -60 }, { x: 110, y: 150 }, T.clickH, 0.9);
        // the call closes into the conversation under the arrow: it relaxes off the footer's text before it fades
        await relaxAfter(T.clickH + 0.1, T.clickH + 0.5);
        break;
      }
      case 'measure-close': {
        // the X in the conversation's header (the panel's own close button)
        const r = await rectOf('.panel.visible [data-panel-close]');
        if (!r) { errors.push('no close button in the open panel'); break; }
        const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.55 };
        // While hidden, the cursor moves (one step, no glide) to the left of the
        // panel at the header's height, so the glide in to the X crosses no
        // message row (t1 shows its hover actions on a bubble under the mouse).
        const panel = await rectOf('.panel.visible');
        const entry = { x: Math.max(96, (panel ? panel.x : 180) - 70), y: to.y + 100 };
        const from = lastTo();
        plan.cursor.moves.push({ t0: T.cursor4Show - 0.04, t1: T.cursor4Show - 0.02, from, c1: from, c2: entry, to: entry });
        await glideTo(T.move4[0], T.move4[1], to, { x: 70, y: -40 }, { x: -60, y: 50 }, T.click4, 0.8);
        plan.cursor.moves.push({ t0: T.move5[0], t1: T.move5[1], from: to, c1: { x: to.x + 15, y: to.y + 30 }, c2: { x: to.x + 40, y: to.y + 80 }, to: { x: to.x + 50, y: to.y + 95 }, ease: 'out' });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'up-join': {
        await page.mouse.up();
        await settle();
        break;
      }
      case 'join-answer': {
        // answer the held join request, then wait (in real time) for the SDK's script and the room's start
        for (let w = 0; !server.releaseJoin && w < 500; w++) await sleep(10);
        if (!server.releaseJoin) { errors.push('no join request to answer'); break; }
        server.releaseJoin(); server.releaseJoin = null;
        try {
          await page.waitForFunction(() => {
            const sr = document.querySelector('gs-widget').shadowRoot;
            return !!(window.LivekitClient && sr.querySelector('[data-call-surface][data-channel="video"]'));
          }, undefined, { timeout: 10000, polling: 20 });
        } catch (_) { errors.push('the video call surface did not open'); }
        const radii = await page.evaluate(() => {
          const sr = document.querySelector('gs-widget').shadowRoot;
          const cs = getComputedStyle(sr.querySelector('.panel.visible'));
          const r = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].join(' ');
          sr.querySelector('style[data-story]').textContent += `.gs-call-host{clip-path:inset(0 round ${r})}`;
          return r;
        });
        notes.push('call host clipped to the panel radii ' + radii);
        // the call takes the stage as its surface opens: the frame and the glow
        // come in, the shop page blurs, while the call connects
        await page.evaluate(() => document.querySelector('.story').classList.add('calling'));
        await settle();
        break;
      }
      case 'down-hangup': {
        // the visitor's own timer as they hang up (the server's count runs from connected_at to the operator's /end)
        const txt = await page.evaluate(() => {
          const el = document.querySelector('gs-widget').shadowRoot.querySelector('[data-call-timer]');
          return el ? el.textContent : '';
        });
        const m = /(\d+):(\d+)/.exec(String(txt).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
        server.timerAtHangup = m ? Number(m[1]) * 60 + Number(m[2]) : 0;
        await page.mouse.down();
        break;
      }
      case 'call-ended-event': {
        // the same end's realtime 'call:ended' event (endSession.ts publishes it after the row;
        // the realtime driver hands it to window.__gs_call.ended). The surface is already
        // closed, so it only appends its local note, which t1 does not draw.
        const at = await nowIso();
        await page.evaluate((p) => window.__gs_call.ended(p), { kind: 'call:ended', call_session_id: CALL, conversation_id: CONV, ended_by: 'system', end_reason: 'system_ended', duration_seconds: server.callSeconds, ended_at: at });
        await settle();
        break;
      }
      case 'probe': {
        const r = await Promise.race([
          page.evaluate(() => fetch('/api/widget/queue').then((x) => 'status ' + x.status, (e) => 'rejected ' + e.message)),
          sleep(3000).then(() => 'timeout'),
        ]);
        notes.push('probe: ' + r);
        break;
      }
      case 'launcher-class':
        await page.evaluate((c) => document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').classList.add(c), e.data);
        break;
      case 'story-class':
        await page.evaluate((c) => document.querySelector('.story').classList.add(c), e.data);
        break;
      case 'park': await page.mouse.move(20, 1900); mouse = null; break;
      case 'char': await page.keyboard.insertText(e.data); break;
      case 'enter': await page.keyboard.press('Enter'); await settle(); break;
      case 'typing': {
        // The team has read it (the visitor's ticks turn to seen), then types.
        const ids = server.messages.filter((m) => m.role === 'visitor').map((m) => m.id);
        await page.evaluate((ids) => { window.__gsSeen({ conversation_id: 'c-story', message_ids: ids, seen_at: new Date().toISOString() }); window.__gsTyping({ actor: 'agent' }); }, ids);
        await settle();
        break;
      }
      case 'answer': {
        const at = await nowIso();
        const row = { id: 'a1-0000-4000-8000-000000000000', role: 'agent', sender_type: 'agent', sender_name: OPERATOR.name, sender_avatar: null, text: A, time: at, conversation_id: CONV };
        server.messages.push(row);
        await page.evaluate((r) => window.__gsMessage([r]), row);
        await settle();
        break;
      }
      case 'invite': {
        // services/calls/invitations.ts: the card as a system message, published over realtime
        const at = await nowIso();
        inviteRow = {
          id: 'ci000001-0000-4000-8000-000000000000', at, body: 'You have been invited to a video call.',
          metadata: { kind: 'call_invitation', invitation_id: INVITE, channel: 'video', status: 'pending',
            expires_at: new Date(Date.parse(at) + 300000).toISOString(), operator_name: OP_NAME, wait_minutes: 5 },
        };
        const row = msgRow(inviteRow);
        server.messages.push(row);
        await page.evaluate((r) => window.__gsMessage([r]), row);
        await settle();
        break;
      }
      case 'invite-joined': {
        // syncCardForStatus: the same message, its status now 'joined'
        inviteRow.metadata = { ...inviteRow.metadata, status: 'joined' };
        const row = msgRow(inviteRow);
        server.messages = server.messages.map((m) => (m.id === row.id ? row : m));
        await page.evaluate((r) => window.__gsMessage([r]), row);
        await settle();
        break;
      }
      case 'call-ended': {
        // services/calls/endSession.ts, called by the operator console's /end
        // ('system_ended'): the 'call_ended' summary row, published over realtime.
        // Its duration runs from connected_at (the visitor's participant_joined).
        // Its duration runs from connected_at (the visitor's participant_joined, taken here
        // as the moment the stand-in's room connects) to this /end, which the console sends
        // 1.5 s after the visitor left: computeDuration's round((ended − anchor) / 1000).
        const at = await nowIso();
        const anchor = await page.evaluate(() => (window.__lkStandIn ? window.__lkStandIn.connectedAt : 0));
        if (!anchor) errors.push('no connected_at from the stand-in');
        server.callSeconds = Math.max(0, Math.round((Date.parse(at) - anchor) / 1000));
        const mm = String(Math.floor(server.callSeconds / 60)).padStart(2, '0'), ss = String(server.callSeconds % 60).padStart(2, '0');
        const row = msgRow({
          id: 'ce000001-0000-4000-8000-000000000000', at,
          body: `Call ended · ${mm}:${ss}`,
          metadata: { kind: 'call_ended', call_session_id: CALL, call_type: 'video', ended_by: 'system', end_reason: 'system_ended', duration_seconds: server.callSeconds, ended_at: at },
        });
        server.messages.push(row);
        await page.evaluate((r) => window.__gsMessage([r]), row);
        await settle();
        break;
      }
    }
  };
  for (let i = 0; i < total; i++) {
    const t = i / FPS;
    const target = Math.round(t * 1000) + warpMs(t);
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
    // the flying mark follows the launcher's box as its entrance plays
    await page.evaluate((t) => {
      const r = document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').getBoundingClientRect();
      window.__stage.flight(t, { x: r.left, y: r.top, w: r.width, h: r.height });
    }, t);
    await cameraFrame(t);
    // The viewfinder must never lose the mark: while it closes in on it (intro) and
    // from the moment it snaps onto the landing spot until it has opened (ending),
    // the mark's box lies inside the frame's inner edge (its 6 px line inside the box).
    const inIntro = t >= 2.85 + 0.34 && t <= 4.46;
    const inOutro = t >= T.back.arrive - END.focus + 0.32 && t <= T.back.arrive - END.focus + 1.6 + 0.05;
    const inSnap = t >= T.back.arrive - END.focus && t < T.back.arrive - END.focus + 0.32;
    if (inIntro || inOutro || inSnap) {
      const r = await page.evaluate(() => {
        const box = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
        const fm = document.querySelector('.flymark');
        const mk = fm.style.visibility === 'visible' ? box(fm.querySelector('path')) : box(document.querySelector('.logo .mk-fill'));
        const vf = document.querySelector('.vf'), cs = getComputedStyle(vf);
        return { mk, vf: box(vf), op: Number(cs.opacity), w: vf.offsetWidth };
      });
      const k = 6 * (r.vf.r - r.vf.l) / r.w;   // the line's width on screen (the box may be scaled while it snaps in)
      const inside = r.mk.l >= r.vf.l + k && r.mk.r <= r.vf.r - k && r.mk.t >= r.vf.t + k && r.mk.b <= r.vf.b - k;
      const gap = Math.min(r.mk.l - r.vf.l - k, r.vf.r - k - r.mk.r, r.mk.t - r.vf.t - k, r.vf.b - k - r.mk.b);
      vfCheck.push({ t: Math.round(t * 1000) / 1000, phase: inIntro ? 'intro' : inSnap ? 'snap' : 'open', inside, gap: Math.round(gap * 10) / 10, opacity: Math.round(r.op * 100) / 100 });
    }
    if (t >= T.clickH - 1.6 && t <= T.clickH + 0.2) {
      const txt = await page.evaluate(() => { const el = document.querySelector('gs-widget').shadowRoot.querySelector('[data-call-timer]'); return el ? el.textContent : null; });
      if (!timerTrace.length || timerTrace[timerTrace.length - 1].text !== txt) timerTrace.push({ t: Math.round(t * 1000) / 1000, text: txt });
    }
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
    // the poster is the live video call (the sofa on the operator's camera), not the closing logo
    const pi = Math.min(total - 1, Math.round(T.poster * FPS));
    fs.copyFileSync(path.join(dir, `f${String(pi).padStart(5, '0')}.png`), path.join(OUT, `${NAME}.png`));
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, 'f%05d.png'),
      '-map_metadata', '-1', '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.2', '-pix_fmt', 'yuv420p', '-crf', '17', '-preset', 'slow',
      '-movflags', '+faststart', mp4]);
    // one tile every 0.5 s, 4 across; the last row is filled with the final frame (never black)
    const step = Math.round(FPS / 2), tiles = Math.ceil(total / step), rows = Math.ceil(tiles / 4), pad = (rows * 4 - tiles) * step;
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', mp4, '-vf',
      `tpad=stop_mode=clone:stop=${pad},select='not(mod(n\\,${step}))',scale=270:480,tile=4x${rows}`,
      '-frames:v', '1', path.join(OUT, `${NAME}-contact.png`)]);
  }
  if (!has('keep-frames')) fs.rmSync(dir, { recursive: true, force: true });
  await browser.close();
  const r2 = (x) => Math.round(x * 100) / 100;
  console.error('timeline', JSON.stringify({ typing: r2(T.typing), answer: r2(T.answer), invite: r2(T.invite), clickJoin: r2(T.clickJ), videoStart: r2(T.videoStart),
    warp: T.warp.map(r2), poster: r2(T.poster), clickHangup: r2(T.clickH), ended: r2(T.ended), clickX: r2(T.click4), handOver: r2(T.back.start), landCentre: r2(T.back.arrive),
    logoSettled: r2(T.back.arrive + END.rebuild), end: r2(T.end) }));
  const bad = vfCheck.filter((c) => !c.inside && c.opacity > 0.05);
  console.error('viewfinder', JSON.stringify({ frames: vfCheck.length, outside: bad, minGap: vfCheck.filter((c) => c.opacity > 0.05).reduce((m, c) => Math.min(m, c.gap), Infinity) }));
  if (has('vfdump')) console.error(JSON.stringify(vfCheck));
  console.error('timer near the hang-up', JSON.stringify(timerTrace));
  console.log(JSON.stringify({ name: NAME, duration: DURATION, frames: total, fulfilled: log.fulfilled, aborted: log.aborted, apiCalls: [...new Set(log.api)],
    video: { frames: videoFrames, presented: videoWaits, slow: videoSlow }, callSeconds: server.callSeconds, timerAtHangup: server.timerAtHangup, notes, errors }, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
