#!/usr/bin/env node
// f4-photo: sending a photo in WebYar's REAL chat widget, recorded frame by frame
// as a 1080x1920 story. Built on s1-widget/capture.cjs (the approved template).
//
// The page is f4-photo/index.html (the white kit backdrop, the logo shot as an
// instant print that develops, a sneaker shop's product page, the operating
// system's file chooser the paperclip opens, the photo that flies from it, the
// flying mark and a drawn mouse cursor). Into it the repository's own public/widget/loader.js boots
// exactly as on a customer's site: POST /api/widget/boot (answered here, with
// webyar.ai's look: template t1 and its options, the brand colour, attachments
// on as a workspace that enabled them has them), the launcher, then on the
// first intent the registry, the t1 renderer, runtime.js and its modules, all
// served from the local checkout. Every API call is answered in memory and
// everything else is aborted, so nothing leaves the machine and no real
// conversation exists.
//
// The photo goes through the widget's own path: the cursor clicks the real
// paperclip (its <input type=file> opens the browser's file chooser, which
// Playwright intercepts), the stage draws that chooser (a neutral OS dialog; the
// photo is double-clicked in it) and the photo's flight, and as it lands the file (photo-sneaker.jpg, drawn by gen-assets.cjs) is set on
// that real input. runtime.js then shows its own preview in the composer and
// uploads it: POST /api/widget/attachments/init (10 %, then 40 % when answered)
// and /attachments/:id/upload (base64 JSON; ready when answered), the answers
// held here until their moment so the real progress is seen. Enter sends the
// caption with the attachment id; the bubble's image is read back by Core from
// GET /api/widget/attachments/:id (answered here with the same bytes). The
// team answers over a stand-in realtime driver, then sends a photo of its own
// (a message row with an attachment, as the operator panel's upload makes).
//
// Time is virtual. page.clock freezes the widget's timers; each frame the clock
// advances 1/30 s, the scripted events due by then run, and every CSS animation
// and transition in the page and in the widget's shadow root is paused and set
// to (now − the moment it began). So the motion is the widget's own,
// frame-exact, whatever the machine's speed.
//
// Usage: node f4-photo/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames] [--probe]
//   outdir defaults to out/f4-photo (relative to the stories folder).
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
const OUT = path.resolve(STORIES, argv[0] && !argv[0].startsWith('--') ? argv[0] : 'out/f4-photo');
const FPS = Number(opt('fps', 30));
const ONLY = opt('only', '') ? opt('only').split(',').map(Number) : null;
const NAME = 'f4-photo';

// ─── The site the story pretends to be on (reserved name, never resolves) ───
const ORIGIN = 'https://shop.example';
const WS = '5f0c3a2e-8b1d-4c6e-9a7f-2d4b6e8f0a1c';
const CLOCK_START = '2026-12-16T10:41:00Z'; // 14:11 in Tehran

// ─── Geometry (story px) ───
const ZOOM = 2.05;                 // the widget at 2.05x: its 14.5px message text reads ~30px
const HOST = { x: 48, y: 326, w: 984, h: 1280 }; // the browser window's page area (stage.css .site .page)
const PANEL_H = 568;               // the panel's own max-height (CSS px): a browser window ~686px tall

// ─── The conversation ───
const CAPTION = 'این مدل رو سایز ۴۲ دارید؟';
const ANSWER = 'بله، سایز ۴۲ موجود است.\nهمین امروز ارسال می‌شود.';   // the series' written register, no emoji (SERIES-FIX §5)
// The files: the visitor's photo (picked in the stage's OS file chooser) and the team's.
// Names as a phone's camera writes them (the server keeps [A-Za-z0-9_.-] only).
// Both are JPEGs, as a phone's camera writes its photos (image/jpeg is in allowedMimes).
const PHOTO = { path: path.join(__dirname, 'photo-sneaker.jpg'), name: 'IMG_4207.jpg', mime: 'image/jpeg' };
const TEAM_PHOTO = { path: path.join(__dirname, 'photo-pair42.jpg'), name: 'IMG_5126.jpg', mime: 'image/jpeg' };
const ATT_VISITOR = '6b1f3c2a-4d5e-4f60-8a71-92b3c4d5e6f7';
const ATT_TEAM = '7c2a4d3b-5e6f-4071-9b82-a3c4d5e6f708';

// ─── The timeline (story seconds) ───
const T = {
  // the intro: the lockup builds (as s1's), the title rises; the shutter fires and the
  // lockup is the picture of a white print, developing pale → full colour; the print
  // is laid away (the lockup is gone by 4.64 s), then the site develops in at 4.7 s
  // (stage.css) and the mark flies to the corner
  shot1: 3.2,
  leave: [4.32, 4.64],       // the print, the word, the tagline and the title go (stage.css has the same times)
  fly: { start: 4.85, land: 5.73 },   // the mark leaves the lockup and lands on the launcher's glyph
  enter: 5.67,               // the launcher's own entrance (lk-kit-enter), as the loader plays it on reveal
  ping: 6.3,                 // its attention ring
  cursorShow: 6.1,
  move1: [6.15, 7.0],        // to the launcher (real hover on arrival)
  click1: 7.37,              // press; release 0.09 s later → the real widget opens
  move2: [8.0, 8.52],        // to «شروع گفتگو» on the home view
  click2: 8.65,
  move3: [8.87, 9.47],       // to the paperclip
  click3: 9.61,              // → the browser's file chooser (intercepted): the stage's OS dialog
  pkIn: 9.75,
  move4: [10.17, 10.83],     // to the sneaker photo (hover)
  click4: 11.07,             // a double-click: select …
  click4b: 11.27,            // … and open
  // the photo's flight into the composer: it lifts off its thumbnail as a print and
  // sets off at once (0.08 s, no hold), one 1.13 s trip that stays over the open
  // chooser (it reaches y 1305, under the slot's top); the chooser closes in one frame
  // behind the photo once it has settled, 0.1 s before the file lands in the widget.
  // So no frame has the print over the widget's header, a bubble or its text.
  lift: 11.39, fly0: 11.47, pkOut: 12.5, land: 12.6,
  move5: [12.6, 13.18],      // down to the text box
  click5: 13.3,
  cursorHide: 13.5,
  typeStart: 13.57,
  init: 13.2,                // /attachments/init answered → 40 %
  upload: 14.53,             // /upload answered → ready (held so the real progress can be read)
};
const CPS = 19;                  // the caption's typing speed (chars per second)
const MEDIA_WAIT = 0.32;         // a bubble's image comes back from GET /attachments/:id
const AFTER_SEND_TYPING = 0.42;  // the team has read it and starts typing
const TYPING_FOR = 0.95;
const PHOTO_AFTER = 1.3;         // the answer alone, then the team's photo (an upload from the panel: no typing row, so the thread steps once)
// The ending (owner, 2026-12-16, s1): the opening in reverse. The cursor closes the
// panel with its real X, the launcher comes back to its corner, then the mark
// leaves the launcher, flies back up to the centre and the lockup builds again
// with the title; the shutter fires once more and the lockup develops in its
// print, which stays (the final hold).
const END = {
  read: 1.4,      // the team's photo, before the cursor comes back
  toX: 0.8,       // the cursor's glide to the panel's X
  press: 0.13,    // arrival → press
  beat: 1.2,      // release → the mark leaves the launcher (close, the launcher's return, a calm beat)
  flight: 1.2,    // the hand-over and the flight back to the centre
  snapAt: 2.2,    // the last shot, once the title has settled (1.3 + .85 s after the landing)
  develop: 1.0,   // the print's picture develops (its colour is in 1.0 s after the shot)
  hold: 2.3,      // the final print, still (SERIES-FIX §2: 2.0–2.5 s)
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
  at(T.move3[0] - 0.02, 'measure-attach');
  at(T.click3, 'down');
  at(T.click3 + 0.09, 'up');           // the real paperclip: its file input opens the chooser
  at(T.move4[0] - 0.02, 'measure-pick');
  at(T.click4, 'down');                // a double-click on the photo, on the stage's dialog
  at(T.click4 + 0.08, 'up');           // (it lies over the page: nothing of the widget gets these)
  at(T.click4b, 'down');
  at(T.click4b + 0.08, 'up');
  at(T.lift - 0.1, 'measure-preview');  // where the photo will land, known before it lifts off its tile
  at(T.land, 'pick');                  // the file is set on the widget's own input as the photo lands
  at(T.init, 'release', 'init');
  at(T.upload, 'release', 'upload');
  at(T.move5[0] - 0.02, 'measure-input');
  at(T.click5, 'down');
  at(T.click5 + 0.09, 'up');
  at(T.cursorHide + 0.4, 'park');
  let t = T.typeStart;
  const chars = Array.from(CAPTION);
  for (let c = 0; c < chars.length; c++) {
    const jitter = ((c * 37 + 11) % 7 - 3) * 0.006;   // a little human unevenness, deterministic
    at(t, 'char', chars[c]);
    t += 1 / CPS + jitter + (chars[c] === ' ' ? 0.02 : 0) + (chars[c] === '،' ? 0.08 : 0);
  }
  t += 0.22;
  if (t < T.upload + 0.3) t = T.upload + 0.3;  // Enter only once the upload is ready (the real send waits for it)
  T.send = t;
  at(t, 'enter');
  at(t + MEDIA_WAIT, 'release', 'media:' + ATT_VISITOR);
  const typingAt = t + AFTER_SEND_TYPING;
  at(typingAt, 'typing');
  T.answer = typingAt + TYPING_FOR;
  at(T.answer, 'answer');
  T.teamPhoto = T.answer + PHOTO_AFTER;
  at(T.teamPhoto, 'team-photo');
  at(T.teamPhoto + MEDIA_WAIT * 0.8, 'release', 'media:' + ATT_TEAM);
  // ── the ending ──
  T.cursor2Show = T.teamPhoto + END.read;
  T.poster = Number(opt('poster', 0)) || (T.answer + 0.9);   // the visitor's photo and the team's answer, both whole (later the thread scrolls)
  T.move6 = [T.cursor2Show + 0.05, T.cursor2Show + 0.05 + END.toX];   // to the X
  T.click6 = T.move6[1] + END.press;
  const up6 = T.click6 + 0.09;
  T.move7 = [up6 + 0.1, up6 + 0.8];                                    // the hand relaxes, the arrow fades
  T.cursor2Hide = up6 + 0.15;
  const b0 = up6 + END.beat;
  T.back = { start: b0, tint: b0 + 0.16, lift: b0 + 0.28, arrive: b0 + END.flight };
  T.snap2 = T.back.arrive + END.snapAt;
  T.end = T.snap2 + END.develop + END.hold;
  at(T.move6[0] - 0.02, 'measure-close');
  at(T.click6, 'down');
  at(up6, 'up');
  at(T.cursor2Hide + 0.5, 'park');
  at(b0 + 0.14, 'launcher-class', 'f4-covered');  // the drawn white bubble now covers the real glyph exactly: hide it under it
  at(b0 + 0.18, 'launcher-class', 'f4-exit');     // the button shrinks away under the mark (its entrance, reversed)
  at(b0 + 0.3, 'story-class', 'ending');        // the website fades back to a blank page, as it developed in
  at(T.back.arrive, 'story-class', 'rebuild');  // the lockup's own mark takes over; the word, line and title return (then the shot)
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
    logoUrl: `${ORIGIN}/f4-photo/workspace-logo.svg`,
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
    attachments: { enabled: true, maxSizeMb: 10, allowedMimes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf', 'text/plain'], maxCount: 1, voiceNotesEnabled: true },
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

const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg' };

function which(cmd) { return spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0; }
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
  const server = { messages: [], conversation: null, attachments: {} };
  const nowIso = () => page.evaluate(() => new Date().toISOString());
  // Gates: an answer held until its moment on the story's clock (the upload's
  // progress, an image read back). A held request is not "in flight" for settle().
  const gates = {};
  const gate = (name) => {
    const g = gates[name] || (gates[name] = { open: false, waiters: [] });
    return g.open ? Promise.resolve() : new Promise((r) => g.waiters.push(r));
  };
  const release = (name) => {
    const g = gates[name] || (gates[name] = { open: false, waiters: [] });
    g.open = true;
    g.waiters.splice(0).forEach((r) => r());
  };
  const bytesOf = { [ATT_VISITOR]: fs.readFileSync(PHOTO.path), [ATT_TEAM]: fs.readFileSync(TEAM_PHOTO.path) };
  // The server's own name rule (server/routes/widgetAttachments.ts safeFileName).
  const safeFileName = (name, mime) => String(name || '').replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').replace(/^[._]+|[._]+$/g, '').slice(0, 80) || `file.${mime.split('/')[1]}`;
  const publicMeta = (a) => ({ id: a.id, file_name: a.file_name, mime_type: a.mime_type, size_bytes: a.size_bytes, kind: a.mime_type.startsWith('image/') ? 'image' : a.mime_type.startsWith('audio/') ? 'audio' : 'file' });
  server.attachments[ATT_TEAM] = { id: ATT_TEAM, file_name: TEAM_PHOTO.name, mime_type: TEAM_PHOTO.mime, size_bytes: bytesOf[ATT_TEAM].length, status: 'attached' };
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (url.origin !== ORIGIN) {
      log.aborted.push(req.method() + ' ' + req.url());
      return route.abort('blockedbyclient');
    }
    const method = req.method();
    // the held answers
    if (p === '/api/widget/attachments/init' && method === 'POST') await gate('init');
    else if (/^\/api\/widget\/attachments\/[^/]+\/upload$/.test(p) && method === 'POST') await gate('upload');
    else if (/^\/api\/widget\/attachments\/[^/]+$/.test(p) && method === 'GET') await gate('media:' + decodeURIComponent(p.split('/').pop()));
    inflight++;
    try {
      const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      const file = (abs) => route.fulfill({ status: 200, contentType: TYPES[path.extname(abs)] || 'application/octet-stream', body: fs.readFileSync(abs) });
      if (p.startsWith('/api/')) log.api.push(method + ' ' + p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id'));
      if (p === '/f4-photo/index.html') {
        // The page as a customer's site carries it: the loader tag, the same one webyar.ai has.
        const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').replace('</body>',
          `<script id="gs-widget-loader" src="${ORIGIN}/widget/loader.js" data-workspace-id="${WS}" data-api-base="${ORIGIN}" data-asset-base="${ORIGIN}" async></script>\n</body>`);
        log.fulfilled++;
        return route.fulfill({ status: 200, contentType: TYPES['.html'], body: html });
      }
      if (p.startsWith('/f4-photo/') || p.startsWith('/kit/')) {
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
      if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
        return json({ session_token: 'story-token', workspace_id: WS, protocol: 3, is_new_visitor: true, availability: { state: 'online' }, config: widgetConfig() });
      }
      if (p === '/api/widget/config') return json(widgetConfig());
      // ── attachments (server/routes/widgetAttachments.ts: the same answers) ──
      if (p === '/api/widget/attachments/init' && method === 'POST') {
        const b = req.postDataJSON() || {};
        const cfg = widgetConfig().attachments;
        if (!cfg.allowedMimes.includes(b.mime_type)) return json({ error: 'File type not allowed', mime_type: b.mime_type }, 415);
        if (b.size_bytes > cfg.maxSizeMb * 1024 * 1024) return json({ error: 'File too large', max_bytes: cfg.maxSizeMb * 1024 * 1024 }, 413);
        const row = { id: ATT_VISITOR, file_name: safeFileName(b.file_name, b.mime_type), mime_type: b.mime_type, size_bytes: b.size_bytes, status: 'uploading' };
        server.attachments[row.id] = row;
        return json({ attachment_id: row.id, file_name: row.file_name, mime_type: row.mime_type, size_bytes: row.size_bytes });
      }
      if (/^\/api\/widget\/attachments\/[^/]+\/upload$/.test(p) && method === 'POST') {
        const id = decodeURIComponent(p.split('/')[4]);
        const row = server.attachments[id];
        if (!row) return json({ error: 'Attachment not found' }, 404);
        if (row.status !== 'uploading') return json({ error: 'Attachment not in uploading state' }, 409);
        const b = req.postDataJSON() || {};
        const buf = Buffer.from(String(b.data || ''), 'base64');
        if (buf.length > row.size_bytes + 4) return json({ error: 'Uploaded size exceeds declared size' }, 413);
        bytesOf[id] = buf;  // what comes back is what went up
        row.status = 'uploaded';
        return json({ attachment_id: row.id, status: 'uploaded' });
      }
      if (/^\/api\/widget\/attachments\/[^/]+$/.test(p) && method === 'GET') {
        const id = decodeURIComponent(p.split('/').pop());
        const row = server.attachments[id];
        if (!row || (row.status !== 'uploaded' && row.status !== 'attached')) return json({ error: 'Attachment not available' }, 404);
        return route.fulfill({ status: 200, contentType: row.mime_type, body: bytesOf[id],
          headers: { 'Cache-Control': 'private, max-age=300', 'Content-Disposition': `inline; filename="${row.file_name}"`, 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'cross-origin' } });
      }
      if (p.includes('/api/widget/identity/me')) return json({ identity_state: 'anonymous', contact: null });
      if (p.includes('/api/widget/identity/history')) return json({ conversation_id: null, messages: [] });
      if (p.includes('/api/widget/conversations') && p.endsWith('/read')) return json({ ok: true });
      if (p.includes('/api/widget/conversations') && p.endsWith('/csat')) return json({ closed_id: null, rateable: false, rating: null, operator: null, transcript: { available: false, to: null } });
      if (p.includes('/api/widget/conversations') && p.endsWith('/reactions')) return json({ reactions: {}, at: 1 });
      if (p.includes('/api/widget/conversations')) {
        const c = server.conversation;
        return json({ conversations: c ? [{ id: c.id, status: 'open', preview: c.preview, unreadCount: 0, outbound: false, updatedAt: c.at, lastMessageAt: c.at, attachmentKind: c.attachmentKind || null, operatorName: null, operatorAvatar: null, operatorOnline: true }] : [] });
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
        if (!server.conversation) server.conversation = { id: 'c-story', at, preview: '' };
        const att = b.attachment_id && server.attachments[b.attachment_id];
        if (att) { att.status = 'attached'; server.conversation.attachmentKind = 'image'; }
        server.conversation.at = at; server.conversation.preview = b.text || b.content || '';
        server.messages.push({ id, role: 'visitor', sender_type: 'contact', text: b.text || b.content || '', time: at, conversation_id: 'c-story', attachment: att ? publicMeta(att) : null });
        return json({ ok: true, conversation_id: 'c-story', message_id: id });
      }
      if (p.includes('/api/realtime/connect')) {
        return json({ vendor: 'centrifugo', token: 't', ws_url: 'wss://realtime.shop.example', capabilities: { supportsTyping: true, supportsRealtime: true } });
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
  // An image the widget just got (a blob: URL) decodes before the frame is taken.
  const waitImages = () => page.evaluate(() => Promise.all([...document.querySelector('gs-widget').shadowRoot.querySelectorAll('img')]
    .filter((im) => im.src && !im.complete).map((im) => new Promise((r) => { im.addEventListener('load', r, { once: true }); im.addEventListener('error', r, { once: true }); setTimeout(r, 0); }))));
  // The browser's file chooser (the widget's own <input type=file>): intercepted, kept for the landing.
  let chooser = null;
  page.on('filechooser', (fc) => { chooser = fc; });

  // ─── Boot (real time), then freeze ───
  await page.clock.install({ time: CLOCK_START });
  await page.addInitScript(() => { window.__GS_WIDGET_TEST_HOOKS__ = true; });
  await page.goto(`${ORIGIN}/f4-photo/index.html`, { waitUntil: 'load' });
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

  // Pin the widget into the drawn browser window: the page area is its viewport.
  await page.addStyleTag({ content: `gs-widget{position:fixed!important;display:block!important;left:${HOST.x}px!important;top:${HOST.y}px!important;width:${HOST.w}px!important;height:${HOST.h}px!important;contain:strict!important;overflow:clip!important;border-radius:0 0 36px 36px!important;z-index:5!important;}` });
  await page.evaluate(({ zoom, panelH }) => {
    const sr = document.querySelector('gs-widget').shadowRoot;
    const st = document.createElement('style');
    st.setAttribute('data-story', '');
    // zoom: the whole widget enlarged (vector, crisp). max-height: the panel's own
    // calc(100dvh − 118px) as a browser window of that height gives it.
    // f4-covered / f4-exit: at the very end the button's glyph hides under the
    // drawn mark, and the button leaves under it, its own entrance played
    // backwards (stage effects, not something the widget does).
    st.textContent = `.shell{zoom:${zoom}!important}.panel{max-height:${panelH}px!important}` +
      '.launcher.lk-kit.f4-covered svg.chat-icon.lk-kit-glyph{opacity:0;transition:none}' +
      '.launcher.lk-kit.f4-exit{animation:f4-fab-out .42s cubic-bezier(.5,0,.75,0) forwards;pointer-events:none}' +
      '@keyframes f4-fab-out{from{opacity:1;transform:none}to{opacity:0;transform:translateY(18px) scale(.6)}}';
    sr.appendChild(st);
    // Back to the state before the first reveal: the story plays it.
    const l = sr.querySelector('.launcher');
    l.classList.remove('revealed', 'pulse', 'lk-kit-enter', 'lk-kit-pinging', 'enter', 'lk-kit-nudge', 'lk-kit-typing');
    l.classList.add('pending');
    for (const a of [...document.getAnimations(), ...sr.getAnimations()]) { try { a.finish(); } catch (_) { a.cancel(); } }
    window.__born = new Map();
  }, { zoom: ZOOM, panelH: PANEL_H });

  // ─── Geometry for the stage: the lockup's mark (logo fully built) and the launcher's glyph ───
  // An animation first seen at frame t is taken as born half a frame before it, so
  // its first painted frame shows it about 16 ms in, as a real browser's first
  // paint would (a view's or a row's fade-in never shows as an empty frame).
  const stepAll = (t) => page.evaluate(({ t, half }) => {
    const sr = document.querySelector('gs-widget').shadowRoot;
    for (const a of new Set([...document.getAnimations(), ...sr.getAnimations()])) {
      if (!window.__born.has(a)) window.__born.set(a, t > 0 ? t - half : 0);
      a.pause();
      a.currentTime = Math.max(0, (t - window.__born.get(a)) * 1000);
    }
  }, { t, half: 0.5 / FPS });
  const geo = await page.evaluate(() => {
    // seek the stage's own animations to 3.5 s to read the built logo
    for (const a of document.getAnimations()) { a.pause(); a.currentTime = 3500; }
    const mark = window.__stage.measure();
    // the lockup's pieces, built (logged: they sit where s1 puts them)
    const box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
    const ti = [...document.querySelector('.title').children].map((c) => c.getBoundingClientRect());
    const lockup = { logo: box('.logo svg'), desc: box('.desc'), title: box('.title'), titleRow: { x: Math.round(Math.min(...ti.map((r) => r.left))), w: Math.round(Math.max(...ti.map((r) => r.right)) - Math.min(...ti.map((r) => r.left))) } };
    // and to 0.95 s: the mark alone, 1.9x, centred (where the flight back ends)
    for (const a of document.getAnimations()) { a.currentTime = 950; }
    const markAlone = window.__stage.measure();
    for (const a of document.getAnimations()) { a.currentTime = 0; }
    const sr = document.querySelector('gs-widget').shadowRoot;
    const l = sr.querySelector('.launcher');
    l.classList.remove('pending'); l.classList.add('revealed');
    const r = l.getBoundingClientRect();
    l.classList.remove('revealed'); l.classList.add('pending');
    return { mark, markAlone, lockup, launcher: { x: r.left, y: r.top, w: r.width, h: r.height } };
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
    // the instant print: the two shots, the intro's print laid away, the ending's rebuild
    print: { shot1: T.shot1, shot2: T.snap2, leave: T.leave, rebuild: T.back.arrive },
    // the OS file chooser and the photo's flight (the photo and the composer's thumbnail are measured later)
    pk: { in: T.pkIn, hover: T.move4[1], down: T.click4, lift: T.lift, fly0: T.fly0, land: T.land, out0: T.pkOut, tile: null, thumb: null },
    // a soft glow around the real preview row while it uploads, a pulse when it is ready
    glow: { t0: T.land + 0.22, ready: T.upload, t1: T.upload + 0.6 },
    teamRing: null,
    cursor: {
      windows: [{ show: T.cursorShow, hide: T.cursorHide, fade: 0.3 }, { show: T.cursor2Show, hide: T.cursor2Hide, fade: 0.45 }],
      moves: [
        { t0: T.move1[0], t1: T.move1[1], from: start, c1: { x: start.x + 170, y: start.y + 10 }, c2: { x: tipOnLauncher.x - 150, y: tipOnLauncher.y - 120 }, to: tipOnLauncher },
      ],
      clicks: [{ down: T.click1, up: T.click1 + 0.09, x: tipOnLauncher.x, y: tipOnLauncher.y, size: 1.1 }],
    },
  };
  await page.evaluate((p) => window.__stage.setup(p), plan);

  // ─── The frames ───
  const dir = fs.mkdtempSync(path.join(OUT, '.frames-'));
  let ei = 0, vms = 0, mouse = null;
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
        const r = await page.evaluate(() => {
          const b = document.querySelector('gs-widget').shadowRoot.querySelector('[data-home-action="chat"]');
          if (!b) return null;
          const x = b.getBoundingClientRect();
          return { x: x.left, y: x.top, w: x.width, h: x.height };
        });
        if (!r) { errors.push('no «شروع گفتگو» button on home'); break; }
        const to = { x: r.x + r.w * 0.42, y: r.y + r.h * 0.56 };
        plan.cursor.moves.push({ t0: T.move2[0], t1: T.move2[1], from: tipOnLauncher, c1: { x: tipOnLauncher.x - 60, y: tipOnLauncher.y - 160 }, c2: { x: to.x + 120, y: to.y + 120 }, to });
        plan.cursor.clicks.push({ down: T.click2, up: T.click2 + 0.09, x: to.x, y: to.y, size: 0.9 });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'measure-attach': {
        // the real paperclip in the composer
        const r = await page.evaluate(() => {
          const b = document.querySelector('gs-widget').shadowRoot.querySelector('[data-attach-btn]');
          if (!b || b.disabled) return null;
          const x = b.getBoundingClientRect();
          return { x: x.left, y: x.top, w: x.width, h: x.height };
        });
        if (!r) { errors.push('no enabled paperclip in the composer'); break; }
        const from = plan.cursor.moves[plan.cursor.moves.length - 1].to;
        const to = { x: r.x + r.w * 0.52, y: r.y + r.h * 0.56 };
        plan.cursor.moves.push({ t0: T.move3[0], t1: T.move3[1], from, c1: { x: from.x + 120, y: from.y - 60 }, c2: { x: to.x - 40, y: to.y - 170 }, to });
        plan.cursor.clicks.push({ down: T.click3, up: T.click3 + 0.09, x: to.x, y: to.y, size: 0.7 });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'measure-pick': {
        // the photo in the stage's OS dialog (the file chooser the paperclip opened)
        if (!chooser) errors.push('the paperclip opened no file chooser');
        const tile = await page.evaluate(() => window.__stage.measurePick());
        plan.pk.tile = tile;
        const from = plan.cursor.moves[plan.cursor.moves.length - 1].to;
        const to = { x: tile.x + tile.w * 0.58, y: tile.y + tile.h * 0.62 };
        plan.cursor.moves.push({ t0: T.move4[0], t1: T.move4[1], from, c1: { x: from.x - 40, y: from.y - 220 }, c2: { x: to.x + 120, y: to.y + 180 }, to });
        plan.cursor.clicks.push({ down: T.click4, up: T.click4 + 0.08, x: to.x, y: to.y, size: 0.6, sys: true });
        plan.cursor.clicks.push({ down: T.click4b, up: T.click4b + 0.08, x: to.x, y: to.y, size: 0.75, sys: true });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'measure-preview': {
        // Where the composer's own thumbnail will be: its preview row, shown for a
        // moment with lines of the height it will carry, measured, hidden again
        // (runtime.js fills and shows it itself once the file is set).
        const r = await page.evaluate(() => {
          const sr = document.querySelector('gs-widget').shadowRoot;
          const pv = sr.querySelector('[data-attach-preview]');
          if (!pv) return null;
          const nm = sr.querySelector('[data-attach-name]'), sb = sr.querySelector('[data-attach-sub]'), tr = sr.querySelector('[data-attach-track]');
          const keep = [pv.hidden, nm.textContent, sb.textContent, tr.hidden];
          pv.hidden = false; nm.textContent = 'x'; sb.textContent = 'x'; tr.hidden = false;
          const th = sr.querySelector('[data-attach-thumb]').getBoundingClientRect();
          const rad = parseFloat(getComputedStyle(sr.querySelector('[data-attach-thumb]')).borderTopLeftRadius) || 8;
          pv.hidden = keep[0]; nm.textContent = keep[1]; sb.textContent = keep[2]; tr.hidden = keep[3];
          return { x: th.left, y: th.top, w: th.width, h: th.height, r: rad * 2.05 };
        });
        if (!r) { errors.push('no attachment preview in the composer'); break; }
        plan.pk.thumb = r;
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'pick': {
        // The photo lands: the file goes into the widget's own <input type=file>.
        if (!chooser) { errors.push('no file chooser to set the photo on'); break; }
        await chooser.setFiles({ name: PHOTO.name, mimeType: PHOTO.mime, buffer: fs.readFileSync(PHOTO.path) });
        chooser = null;
        await settle();
        // the preview's <img> is a blob: URL; let it decode before the frame is taken
        await page.evaluate(() => {
          const im = document.querySelector('gs-widget').shadowRoot.querySelector('[data-attach-thumb-img]');
          return im && im.src && !im.complete ? new Promise((r) => { im.onload = im.onerror = () => r(); }) : null;
        });
        break;
      }
      case 'release': {
        release(e.data); await settle(); await waitImages();
        if (e.data === 'media:' + ATT_TEAM) {
          // the team's photo has come in: a ring answers the visitor's landing ring (stage)
          const r = await page.evaluate((id) => {
            const b = document.querySelector('gs-widget').shadowRoot.querySelector('[data-att-preview="' + id + '"]');
            if (!b) return null;
            const x = b.getBoundingClientRect();
            return { x: x.left, y: x.top, w: x.width, h: x.height, r: (parseFloat(getComputedStyle(b).borderTopLeftRadius) || 18) * 2.05, loading: b.classList.contains('is-loading') };
          }, ATT_TEAM);
          if (!r) { errors.push("no team image bubble"); break; }
          if (r.loading) errors.push('the team image was still loading when measured');
          plan.teamRing = { t: e.t + 0.07, ...r };   // once its own fade-in shows the picture
          await page.evaluate((p) => window.__stage.setup(p), plan);
        }
        break;
      }
      case 'measure-input': {
        const r = await page.evaluate(() => {
          const b = document.querySelector('gs-widget').shadowRoot.querySelector('[data-msg-input]');
          if (!b) return null;
          const x = b.getBoundingClientRect();
          return { x: x.left, y: x.top, w: x.width, h: x.height };
        });
        if (!r) { errors.push('no composer'); break; }
        const from = plan.cursor.moves[plan.cursor.moves.length - 1].to;
        const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.5 };
        plan.cursor.moves.push({ t0: T.move5[0], t1: T.move5[1], from, c1: { x: from.x - 30, y: from.y + 220 }, c2: { x: to.x + 90, y: to.y - 160 }, to });
        plan.cursor.clicks.push({ down: T.click5, up: T.click5 + 0.09, x: to.x, y: to.y, size: 0.7 });
        await page.evaluate((p) => window.__stage.setup(p), plan);
        break;
      }
      case 'measure-close': {
        // the X in the conversation's header (the panel's own close button)
        const r = await page.evaluate(() => {
          const sr = document.querySelector('gs-widget').shadowRoot;
          for (const b of sr.querySelectorAll('.panel.visible [data-panel-close]')) {
            const x = b.getBoundingClientRect();
            if (x.width > 0 && x.height > 0) return { x: x.left, y: x.top, w: x.width, h: x.height };
          }
          return null;
        });
        if (!r) { errors.push('no close button in the open panel'); break; }
        const from = plan.cursor.moves[plan.cursor.moves.length - 1].to;
        const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.55 };
        plan.cursor.moves.push({ t0: T.move6[0], t1: T.move6[1], from, c1: { x: from.x - 40, y: from.y - 220 }, c2: { x: to.x + 110, y: to.y + 170 }, to });
        plan.cursor.clicks.push({ down: T.click6, up: T.click6 + 0.09, x: to.x, y: to.y, size: 0.8 });
        plan.cursor.moves.push({ t0: T.move7[0], t1: T.move7[1], from: to, c1: { x: to.x + 15, y: to.y + 30 }, c2: { x: to.x + 40, y: to.y + 80 }, to: { x: to.x + 50, y: to.y + 95 }, ease: 'out' });
        await page.evaluate((p) => window.__stage.setup(p), plan);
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
        const row = { id: 'a1-0000-4000-8000-000000000000', role: 'agent', sender_type: 'agent', sender_name: OPERATOR.name, sender_avatar: null, text: ANSWER, time: at, conversation_id: 'c-story' };
        server.messages.push(row);
        await page.evaluate((r) => window.__gsMessage([r]), row);
        await settle();
        break;
      }
      case 'team-photo': {
        // The team's photo: a message row carrying an attachment (no text), as an
        // upload from the operator panel delivers it (public metadata only).
        const at = await nowIso();
        const row = { id: 'a2-0000-4000-8000-000000000000', role: 'agent', sender_type: 'agent', sender_name: OPERATOR.name, sender_avatar: null, text: '', time: at, conversation_id: 'c-story', attachment: publicMeta(server.attachments[ATT_TEAM]) };
        server.messages.push(row);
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
    // the flying mark follows the launcher's box as its entrance plays; the glow
    // follows the real preview row (its width follows its own status line)
    const wantPv = t >= plan.glow.t0 && t < plan.glow.t1;
    await page.evaluate(({ t, wantPv }) => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const r = sr.querySelector('.launcher').getBoundingClientRect();
      window.__stage.flight(t, { x: r.left, y: r.top, w: r.width, h: r.height });
      let pv = null;
      if (wantPv) {
        const el = sr.querySelector('[data-attach-preview]');
        const x = el && !el.hidden ? el.getBoundingClientRect() : null;
        if (x && x.width > 0) pv = { x: x.left, y: x.top, w: x.width, h: x.height, r: (parseFloat(getComputedStyle(el).borderTopLeftRadius) || 12) * 2.05 };
      }
      window.__stage.glow(t, pv);
    }, { t, wantPv });
    const want = !ONLY || ONLY.some((x) => Math.abs(x - t) < 0.5 / FPS);
    if (want) {
      const f = ONLY ? path.join(OUT, `still-${t.toFixed(2)}.png`) : path.join(dir, `f${String(i).padStart(5, '0')}.png`);
      await page.screenshot({ path: f, caret: 'hide' });
    }
    if (ONLY && t > Math.max(...ONLY)) break;
    if (opt('until') && t > Number(opt('until'))) break;
  }

  if (has('probe')) {
    const g = await page.evaluate(() => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const out = {};
      for (const [k, s] of Object.entries({ panel: '.panel.visible', attach: '[data-attach-btn]', input: '[data-msg-input]', cbox: '[data-input-wrap]', inputBar: '[data-input-bar]', preview: '[data-attach-preview]', thumb: '[data-attach-thumb]', emoji: '[data-emoji-btn]', mic: '[data-mic-btn]', messages: '[data-chat-messages]', header: '[data-chat-header]', launcher: '.launcher' })) {
        const el = sr.querySelector(s);
        if (!el) { out[k] = null; continue; }
        const r = el.getBoundingClientRect();
        out[k] = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), disabled: el.disabled, hidden: el.hidden };
      }
      return out;
    });
    console.error('probe ' + JSON.stringify(g));
  }
  if (!ONLY && !opt('until')) {
    const mp4 = path.join(OUT, `${NAME}.mp4`);
    // the poster is the open conversation (the photo and the answer), not the closing logo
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
  const r2 = (x) => Math.round(x * 100) / 100;
  console.error('photo', JSON.stringify({ tile: plan.pk.tile, thumb: plan.pk.thumb, teamPhoto: plan.teamRing }));
  console.error('timeline', JSON.stringify({ shot1: T.shot1, siteIn: 4.7, land: T.land, send: r2(T.send), answer: r2(T.answer), teamPhoto: r2(T.teamPhoto), poster: r2(T.poster), cursorBack: r2(T.cursor2Show), clickX: r2(T.click6), handOver: r2(T.back.start), landCentre: r2(T.back.arrive), snap2: r2(T.snap2), settled: r2(T.snap2 + END.develop), end: r2(T.end) }));
  console.log(JSON.stringify({ name: NAME, duration: DURATION, frames: total, fulfilled: log.fulfilled, aborted: log.aborted, apiCalls: [...new Set(log.api)], errors }, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
