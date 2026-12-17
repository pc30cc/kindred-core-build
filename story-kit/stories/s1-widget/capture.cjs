#!/usr/bin/env node
// s1-widget: WebYar's REAL chat widget, recorded frame by frame as a 1080x1920 story.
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
const OUT = path.resolve(STORIES, argv[0] && !argv[0].startsWith('--') ? argv[0] : 'out/s1-widget');
const FPS = Number(opt('fps', 30));
const ONLY = opt('only', '') ? opt('only').split(',').map(Number) : null;
const NAME = 's1-widget';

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
  'سلام، وب‌یار چیست؟',
  'پیام‌های تلگرام و اینستاگرام چطور؟',
  'روی موبایل هم هست؟',
];
const A = [
  'سلام! وب‌یار پشتیبانی آنلاین مشتریان است، همه در یک پنل: چت زنده روی سایت، تماس صوتی و تصویری و ایجنت هوش\u00A0مصنوعی\u00A0۲۴\u00A0ساعته.',
  'همه در یک صندوق: تلگرام، واتس‌اپ، اینستاگرام و بله.',
  'بله! اپ آیفون، اندروید، ویندوز و مک، و\u00A0پنل\u00A0تحت\u00A0وب در webyar.ai.',
];

// ─── The timeline (story seconds) ───
const T = {
  fly: { start: 3.4, land: 4.28 },   // the mark leaves the lockup and lands on the launcher's glyph
  enter: 4.22,               // the launcher's own entrance (lk-kit-enter), as the loader plays it on reveal
  ping: 4.85,                // its attention ring (on the site 6 s after the entrance; tighter here)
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
const CPS = [20, 27, 22];        // the visitor's typing speed per question (chars per second)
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
  let t = T.typeStart;
  for (let i = 0; i < Q.length; i++) {
    const chars = Array.from(Q[i]);
    const dt = 1 / CPS[i];
    for (let c = 0; c < chars.length; c++) {
      // a little human unevenness, deterministic
      const jitter = ((c * 37 + i * 11) % 7 - 3) * 0.006;
      at(t, 'char', chars[c]);
      t += dt + jitter + (chars[c] === ' ' ? 0.02 : 0) + (chars[c] === '،' ? 0.08 : 0);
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
    logoUrl: `${ORIGIN}/s1-widget/workspace-logo.svg`,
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

const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.html': 'text/html; charset=utf-8', '.png': 'image/png' };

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
  const server = { messages: [], conversation: null };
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
      if (p.startsWith('/api/')) log.api.push(req.method() + ' ' + p);
      if (p === '/s1-widget/index.html') {
        // The page as a customer's site carries it: the loader tag, the same one webyar.ai has.
        const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').replace('</body>',
          `<script id="gs-widget-loader" src="${ORIGIN}/widget/loader.js" data-workspace-id="${WS}" data-api-base="${ORIGIN}" data-asset-base="${ORIGIN}" async></script>\n</body>`);
        log.fulfilled++;
        return route.fulfill({ status: 200, contentType: TYPES['.html'], body: html });
      }
      if (p.startsWith('/s1-widget/') || p.startsWith('/kit/')) {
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
        const b = req.postDataJSON() || {};
        const id = `v${server.messages.length + 1}-0000-4000-8000-000000000000`;
        const at = await nowIso();
        if (!server.conversation) server.conversation = { id: 'c-story', at, preview: '' };
        server.conversation.at = at; server.conversation.preview = b.text || b.content || '';
        server.messages.push({ id, role: 'visitor', sender_type: 'contact', text: b.text || b.content || '', time: at, conversation_id: 'c-story' });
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

  // ─── Boot (real time), then freeze ───
  await page.clock.install({ time: CLOCK_START });
  await page.addInitScript(() => { window.__GS_WIDGET_TEST_HOOKS__ = true; });
  await page.goto(`${ORIGIN}/s1-widget/index.html`, { waitUntil: 'load' });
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
    // s1-covered / s1-exit: at the very end the button's glyph hides under the
    // drawn mark, and the button leaves under it, its own entrance played
    // backwards (stage effects, not something the widget does).
    st.textContent = `.shell{zoom:${zoom}!important}.panel{max-height:${panelH}px!important}` +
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
    // seek the stage's own animations to 3.5 s to read the built logo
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
    fly: { start: T.fly.start, land: T.fly.land, whiten: T.enter + 0.08, end: T.enter + 0.45, from: geo.mark },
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
  await page.evaluate((p) => window.__stage.setup(p), plan);

  // ─── The frames ───
  const dir = fs.mkdtempSync(path.join(OUT, '.frames-'));
  let ei = 0, vms = 0, mouse = null, typedAnswer = -1;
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
      case 'measure-input': {
        const r = await page.evaluate(() => {
          const b = document.querySelector('gs-widget').shadowRoot.querySelector('[data-msg-input]');
          if (!b) return null;
          const x = b.getBoundingClientRect();
          return { x: x.left, y: x.top, w: x.width, h: x.height };
        });
        if (!r) { errors.push('no composer'); break; }
        const from = plan.cursor.moves[plan.cursor.moves.length - 1].to;
        const to = { x: r.x + r.w * 0.55, y: r.y + r.h * 0.5 };
        plan.cursor.moves.push({ t0: T.move3[0], t1: T.move3[1], from, c1: { x: from.x + 40, y: from.y + 140 }, c2: { x: to.x + 60, y: to.y - 120 }, to });
        plan.cursor.clicks.push({ down: T.click3, up: T.click3 + 0.09, x: to.x, y: to.y, size: 0.7 });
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
        plan.cursor.moves.push({ t0: T.move4[0], t1: T.move4[1], from, c1: { x: from.x - 40, y: from.y - 220 }, c2: { x: to.x + 110, y: to.y + 170 }, to });
        plan.cursor.clicks.push({ down: T.click4, up: T.click4 + 0.09, x: to.x, y: to.y, size: 0.8 });
        plan.cursor.moves.push({ t0: T.move5[0], t1: T.move5[1], from: to, c1: { x: to.x + 15, y: to.y + 30 }, c2: { x: to.x + 40, y: to.y + 80 }, to: { x: to.x + 50, y: to.y + 95 }, ease: 'out' });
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
        const row = { id: `a${e.data + 1}-0000-4000-8000-000000000000`, role: 'agent', sender_type: 'agent', sender_name: OPERATOR.name, sender_avatar: null, text: A[e.data], time: at, conversation_id: 'c-story' };
        server.messages.push(row);
        await page.evaluate((r) => window.__gsMessage([r]), row);
        typedAnswer = e.data;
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
    // the poster is the open conversation (just before the cursor heads for the X), not the closing logo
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
  console.error('timeline', JSON.stringify({ lastAnswer: r2(T.lastAnswer), poster: r2(T.poster), cursorBack: r2(T.cursor2Show), clickX: r2(T.click4), handOver: r2(T.back.start), landCentre: r2(T.back.arrive), logoSettled: r2(T.back.arrive + END.rebuild), end: r2(T.end) }));
  console.log(JSON.stringify({ name: NAME, duration: DURATION, frames: total, fulfilled: log.fulfilled, aborted: log.aborted, apiCalls: [...new Set(log.api)], errors }, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
