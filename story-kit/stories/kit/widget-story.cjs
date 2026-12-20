'use strict';
// kit/widget-story.cjs: the shared recorder of the widget stories (s1-widget, f1–f5).
//
// A widget story is the repository's real chat widget (public/widget) booted on a
// drawn website, recorded frame by frame as a 1080x1920 story. Everything every
// story did the same lives here:
//   - the hermetic browser: no DNS, a dead proxy, and every request either answered
//     here (the story's page and the kit, the widget's own files from $REPO, the
//     in-memory API) or aborted;
//   - the boot (real time), then the freeze onto a virtual clock (page.clock);
//   - the widget pinned into the drawn browser window, zoomed;
//   - the geometry the stage needs (the lockup's mark, the launcher's glyph);
//   - the frame loop: advance the clock 1/30 s, run the due events, move the real
//     mouse along the stage's drawn cursor, seek every CSS animation in the page and
//     in the widget's shadow root, screenshot;
//   - the encode (H.264 High, yuv420p, crf 17, no metadata), the poster and the
//     contact sheet.
// A story's capture.cjs is its config: the words, the timeline T and its events,
// the API answers its feature needs, the cursor plan, and hooks for its own device.
//
// Usage of a story: node <id>/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames] [--plan]
// Env: REPO (the checkout, default /home/user/kindred-core-build), PW (playwright), CHROME (browser).
//
// The hooks (all optional unless said; `k` is the run's context, see makeContext below):
//   name, dir (required)             the story's id and folder (__dirname)
//   origin, ws, clockStart (required) the fake site, the workspace id, the clock at install
//   zoom, host (required)            the widget's zoom and the browser window's page area
//   panelH (required)                the panel's max-height (CSS px)
//   T (required)                     the timeline; T.end and T.poster are read here
//   events (required)                [{ t, kind, data }], sorted
//   types                            extra MIME types by extension
//   launcherKit                      the loader's button kit: 'lk-kit' (WebYar, default) or 'rpk-kit' (RESPOK)
//   glyphBox                         the chat glyph's box inside the 60x60 button (default by launcherKit)
//   chromeArgs                       extra Chromium flags
//   contextOptions                   extra browser-context options (e.g. permissions; locale and timezoneId
//                                    override the default fa-IR / Asia/Tehran)
//   debugConsole                     true: STORY_DEBUG=1 echoes the page's console
//   onPage(k)                        after the page exists (more listeners)
//   markAt                           the stage time (ms) the built logo is measured at (default 3500)
//   initScripts                      functions (or [fn, arg]) added with page.addInitScript after the test hooks
//   fakeDriver                       the stand-in realtime driver (default FAKE_DRIVER below)
//   early(r, k)                      requests answered later (a held network): not counted in flight
//   serve(r, k)                      extra static files, before the widget's own
//   api(r, k)                        the API; answer with r.json / r.file / r.fulfill, return kit.HELD to answer
//                                    later, or do nothing for "not mine" (the kit then answers {} or 404)
//   bootReady(k)                     after the runtime and presentation are in, before the freeze
//   afterFreeze(k)                   after the boot timers ran out (e.g. set the story clock)
//   shadowCss                        the stage rules put in the widget's shadow root after zoom/panel
//   resetLauncher                    true (default): the launcher back to `pending`, animations finished
//   geoExtra(k)                      more geometry, merged into geo (run after the base measure)
//   plan(geo, k)                     returns the stage plan (window.__stage.setup)
//   handlers                         { kind: async (e, k) => … }, before the kit's own
//   stepAll(t, k)                    replaces the kit's animation seek
//   eventClock                       true: each event runs at its own moment on the clock (f5)
//   afterEvent(e, et, k)             with eventClock, after each event
//   warpMs(t)                        extra virtual ms at story second t (a fast-forward)
//   beforeStage(t, k)                after the events, before the stage's frame
//   flight(t, k)                     replaces the per-frame launcher → stage hand-over
//   afterFlight(t, k)                after it, before the screenshot
//   afterLoop(k)                     after the last frame, before the encode
//   contact                          'plain' | 'white' | 'pad' | 'white-tiles' (the contact sheet's tiling)
//   timeline()                       the moments to print (--plan prints and stops)
//   report(k)                        extra fields for the final JSON (and its own console lines)

const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const STORIES = path.resolve(__dirname, '..');
const REPO = process.env.REPO || '/home/user/kindred-core-build';
const PW = process.env.PW || (fs.existsSync(path.join(REPO, 'node_modules/playwright')) ? path.join(REPO, 'node_modules/playwright') : 'playwright');

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const has = (k) => argv.includes('--' + k);
const FPS = Number(opt('fps', 30));
const ONLY = opt('only', '') ? opt('only').split(',').map(Number) : null;
const r2 = (x) => Math.round(x * 100) / 100;

// The stand-in realtime driver: the server's frames are pushed in from the recorder.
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

/** Returned by a hook that will answer the request later (a held network round trip). */
const HELD = Symbol('held');

const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.html': 'text/html; charset=utf-8', '.png': 'image/png' };

// The stage's rules in the widget's shadow root, as s1 wrote them. COVERED: at the very
// end the button's glyph hides under the drawn mark. EXIT: the button leaves under it,
// its own entrance played backwards (stage effects, not something the widget does).
const COVERED = '.launcher.lk-kit.s1-covered svg.chat-icon.lk-kit-glyph{opacity:0;transition:none}';
const EXIT = '.launcher.lk-kit.s1-exit{animation:s1-fab-out .42s cubic-bezier(.5,0,.75,0) forwards;pointer-events:none}' +
  '@keyframes s1-fab-out{from{opacity:1;transform:none}to{opacity:0;transform:translateY(18px) scale(.6)}}';
// The same two for RESPOK's button (the International edition's kit, class rpk-kit).
const COVERED_RPK = '.launcher.rpk-kit.s1-covered svg.chat-icon.rpk-kit-glyph{opacity:0;transition:none}';
const EXIT_RPK = '.launcher.rpk-kit.s1-exit{animation:s1-fab-out .42s cubic-bezier(.5,0,.75,0) forwards;pointer-events:none}' +
  '@keyframes s1-fab-out{from{opacity:1;transform:none}to{opacity:0;transform:translateY(18px) scale(.6)}}';

// Where the chat glyph's art sits inside the 60x60 button (button units).
// WebYar's kit: the mark (17.40, 13.62)–(42.61, 46.76) (loader.js LOCAL_KIT_CHAT_GLYPH).
const GLYPH_LK = { x: 17.40, y: 13.62, w: 25.21, h: 33.14 };
// RESPOK's kit: svg.rpk-kit-glyph is centred at 50% x 44.23% (viewBox 0 0 104 92, the Thread pills).
const GLYPH_RPK = { x: 15, y: (60 - 60 * 0.4423) / 2, w: 30, h: 60 * 0.4423 };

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

/** The outdir argument (relative to the stories folder), default out/<name>. */
function outDir(name) {
  return path.resolve(STORIES, argv[0] && !argv[0].startsWith('--') ? argv[0] : `out/${name}`);
}

/** A cubic glide's points never cross a box (sampled along the curve); returns the first crossing or null. */
function crossing(m, rb) {
  if (!rb) return null;
  for (let i = 0; i <= 100; i++) {
    const k = i / 100, u = 1 - k;
    const x = u * u * u * m.from.x + 3 * u * u * k * m.c1.x + 3 * u * k * k * m.c2.x + k * k * k * m.to.x;
    const y = u * u * u * m.from.y + 3 * u * u * k * m.c1.y + 3 * u * k * k * m.c2.y + k * k * k * m.to.y;
    if (x >= rb.l - 4 && x <= rb.r + 4 && y >= rb.t - 4 && y <= rb.b + 4) return { x, y };
  }
  return null;
}

async function run(S) {
  const NAME = S.name;
  const OUT = outDir(NAME);
  const T = S.T;
  if (has('plan')) { console.log(JSON.stringify(S.timeline ? S.timeline() : T)); return; }
  const { chromium } = require(PW);
  const ORIGIN = S.origin;
  const types = { ...TYPES, ...(S.types || {}) };
  fs.mkdirSync(OUT, { recursive: true });
  const events = S.events;
  const DURATION = Math.round(T.end * FPS) / FPS;
  const total = Math.round(DURATION * FPS);

  // Belt and braces: no DNS and a dead proxy, so even a request the routes below
  // missed could not leave the machine; and the routes abort whatever they do not answer.
  const browser = await chromium.launch({
    executablePath: chromePath(),
    args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>',
      '--disable-background-networking', '--disable-component-update', '--no-pings', '--hide-scrollbars', ...(S.chromeArgs || [])],
  });
  const ctx = await browser.newContext({
    viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1, locale: 'fa-IR', timezoneId: 'Asia/Tehran',
    reducedMotion: 'no-preference', serviceWorkers: 'block', ...(S.contextOptions || {}),
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  if (S.debugConsole && process.env.STORY_DEBUG) page.on('console', (m) => console.error('[page ' + m.type() + '] ' + m.text()));

  const log = { fulfilled: 0, aborted: [], api: [] };
  let inflight = 0;
  const settle = async () => {
    for (let i = 0, quiet = 0; i < 200 && quiet < 2; i++) {
      await page.waitForTimeout(12);
      quiet = inflight === 0 ? quiet + 1 : 0;
    }
  };
  /** A box inside the widget's shadow root (the first visible match), in story px. */
  const boxOf = (sel) => page.evaluate((sel) => {
    const sr = document.querySelector('gs-widget').shadowRoot;
    for (const b of sr.querySelectorAll(sel)) {
      const x = b.getBoundingClientRect();
      if (x.width > 0 && x.height > 0) return { x: x.left, y: x.top, w: x.width, h: x.height };
    }
    return null;
  }, sel);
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

  // The run's context, handed to every hook.
  const k = {
    S, NAME, OUT, T, FPS, ONLY, opt, has, REPO, STORIES, ORIGIN, events, page, ctx, browser, errors, log, settle, boxOf, rowsBox,
    server: S.server || {}, plan: null, geo: null, t: 0, vms: 0, mouse: null, total, DURATION,
    nowIso: () => page.evaluate(() => new Date().toISOString()),
    /** Re-send the plan to the stage. */
    setup: () => page.evaluate((p) => window.__stage.setup(p), k.plan),
    lastTo: () => k.plan.cursor.moves[k.plan.cursor.moves.length - 1].to,
    /** A planned glide must never pass over a message row (a row under the pointer shows its actions). */
    offRows: (what, m, rb) => { const c = crossing(m, rb); if (c) errors.push(`the glide to the ${what} crosses the message rows at (${c.x.toFixed(0)},${c.y.toFixed(0)})`); },
    /** Insert an event later in the run (kept sorted). */
    schedule: (t, kind, data) => { events.push({ t, kind, data }); events.sort((a, b) => a.t - b.t); },
    push: (rows) => page.evaluate((r) => window.__gsMessage(r), rows),
    /** Run fn (a request waiting for a story moment) without counting it as in flight. */
    outOfFlight: async (fn) => { inflight--; try { return await fn(); } finally { inflight++; } },
  };
  if (S.onPage) await S.onPage(k);

  // ─── Network: everything answered here, the rest aborted and logged ───
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (url.origin !== ORIGIN) {
      log.aborted.push(req.method() + ' ' + req.url());
      return route.abort('blockedbyclient');
    }
    // A hook answers with r.json / r.file / r.fulfill (or returns kit.HELD when it answers later).
    const r = { route, req, url, p, method: req.method(), body: () => req.postDataJSON() || {}, done: false };
    r.fulfill = (o) => { r.done = true; return route.fulfill(o); };
    r.json = (body, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    r.file = (abs) => r.fulfill({ status: 200, contentType: types[path.extname(abs)] || 'application/octet-stream', body: fs.readFileSync(abs) });
    const { json, file, method } = r;
    if (p.startsWith('/api/')) log.api.push(method + ' ' + (S.apiLogName ? S.apiLogName(p) : p));
    // ── held answers (not counted as in flight: the frames go on meanwhile) ──
    if (S.early) { const h = await S.early(r, k); if (r.done || h === HELD) return; }
    inflight++;
    try {
      if (p === `/${NAME}/index.html`) {
        // The page as a customer's site carries it: the loader tag, the same one webyar.ai has.
        const html = fs.readFileSync(path.join(S.dir, 'index.html'), 'utf8').replace('</body>',
          `<script id="gs-widget-loader" src="${ORIGIN}/widget/loader.js" data-workspace-id="${S.ws}" data-api-base="${ORIGIN}" data-asset-base="${ORIGIN}" async></script>\n</body>`);
        log.fulfilled++;
        return route.fulfill({ status: 200, contentType: types['.html'], body: html });
      }
      if (p.startsWith(`/${NAME}/`) || p.startsWith('/kit/')) {
        const abs = path.join(STORIES, p);
        if (!abs.startsWith(STORIES) || !fs.existsSync(abs)) { log.aborted.push('404 ' + p); return route.fulfill({ status: 404, body: '' }); }
        log.fulfilled++;
        return file(abs);
      }
      if (p === '/widget/runtime-rt-centrifugo.js') {
        log.fulfilled++;
        return route.fulfill({ status: 200, contentType: types['.js'], body: S.fakeDriver || FAKE_DRIVER });
      }
      if (S.serve) { const h = await S.serve(r, k); if (r.done || h === HELD) { log.fulfilled++; return; } }
      if (p.startsWith('/widget/') || p.startsWith('/brand/')) {
        const abs = path.join(REPO, 'public', p);
        if (!fs.existsSync(abs)) { log.aborted.push('404 ' + p); return route.fulfill({ status: 404, body: '' }); }
        log.fulfilled++;
        return file(abs);
      }
      log.fulfilled++;
      if (S.api) { const h = await S.api(r, k); if (r.done || h === HELD) return; }
      if (p.includes('/api/')) return json({});
      log.aborted.push('unknown ' + p);
      return route.fulfill({ status: 404, body: '' });
    } finally {
      inflight--;
    }
  });

  // ─── Boot (real time), then freeze ───
  await page.clock.install({ time: S.clockStart });
  await page.addInitScript(() => { window.__GS_WIDGET_TEST_HOOKS__ = true; });
  for (const s of S.initScripts || []) await (Array.isArray(s) ? page.addInitScript(s[0], s[1]) : page.addInitScript(s));
  await page.goto(`${ORIGIN}/${NAME}/index.html`, { waitUntil: 'load' });
  const KIT = S.launcherKit || 'lk-kit';
  await page.waitForFunction((kit) => !!document.querySelector('gs-widget')?.shadowRoot?.querySelector('.launcher.revealed.' + kit), KIT, { timeout: 30000, polling: 100 });
  // The visitor's first intent (as a mouse resting on the launcher does): the
  // panel's files load and run, init waits for the click.
  await page.evaluate(() => document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => !!(window.__gs_runtime && window.__gs_presentation_registry && window.__gs_presentation_t1), undefined, { timeout: 30000, polling: 100 });
  if (S.bootReady) await S.bootReady(k);
  await settle();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(300);
  const t0ms = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(t0ms + 50);
  // Let every boot timer run out (the loader's own ping 6 s after the reveal, …).
  await page.clock.runFor(11000);
  await settle();
  if (S.afterFreeze) await S.afterFreeze(k);

  // Pin the widget into the drawn browser window: the page area is its viewport.
  const H = S.host;
  await page.addStyleTag({ content: `gs-widget{position:fixed!important;display:block!important;left:${H.x}px!important;top:${H.y}px!important;width:${H.w}px!important;height:${H.h}px!important;contain:strict!important;overflow:clip!important;border-radius:0 0 36px 36px!important;z-index:5!important;}` });
  await page.evaluate(({ zoom, panelH, css, reset }) => {
    const sr = document.querySelector('gs-widget').shadowRoot;
    const st = document.createElement('style');
    st.setAttribute('data-story', '');
    // zoom: the whole widget enlarged (vector, crisp). max-height: the panel's own
    // calc(100dvh − 118px) as a browser window of that height gives it.
    st.textContent = `.shell{zoom:${zoom}!important}.panel{max-height:${panelH}px!important}` + css;
    sr.appendChild(st);
    if (!reset) return;
    // Back to the state before the first reveal: the story plays it.
    const l = sr.querySelector('.launcher');
    l.classList.remove('revealed', 'pulse', 'lk-kit-enter', 'lk-kit-pinging', 'enter', 'lk-kit-nudge', 'lk-kit-typing', 'rpk-kit-arrive');
    l.classList.add('pending');
    for (const a of [...document.getAnimations(), ...sr.getAnimations()]) { try { a.finish(); } catch (_) { a.cancel(); } }
    window.__born = new Map();
  }, { zoom: S.zoom, panelH: S.panelH, css: S.shadowCss != null ? S.shadowCss : (KIT === 'rpk-kit' ? COVERED_RPK + EXIT_RPK : COVERED + EXIT), reset: S.resetLauncher !== false });

  // ─── Geometry for the stage: the lockup's mark (logo fully built) and the launcher's glyph ───
  const stepAll = S.stepAll ? (t) => S.stepAll(t, k) : (t) => page.evaluate((t) => {
    const sr = document.querySelector('gs-widget').shadowRoot;
    for (const a of new Set([...document.getAnimations(), ...sr.getAnimations()])) {
      if (!window.__born.has(a)) window.__born.set(a, t);
      a.pause();
      a.currentTime = Math.max(0, (t - window.__born.get(a)) * 1000);
    }
  }, t);
  k.stepAll = stepAll;
  const geo = await page.evaluate((markAt) => {
    // seek the stage's own animations to 3.5 s (or the story's markAt) to read the built logo
    for (const a of document.getAnimations()) { a.pause(); a.currentTime = markAt; }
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
  }, S.markAt || 3500);
  if (S.geoExtra) Object.assign(geo, await S.geoExtra(k));
  // The glyph's art inside the 60x60 button (GLYPH_LK for WebYar's kit, GLYPH_RPK for RESPOK's).
  const L = geo.launcher, u = L.w / 60;
  const G = S.glyphBox || (KIT === 'rpk-kit' ? GLYPH_RPK : GLYPH_LK);
  geo.glyph = { x: L.x + G.x * u, y: L.y + G.y * u, w: G.w * u, h: G.h * u };
  geo.lc = { x: L.x + L.w / 2, y: L.y + L.h / 2 };
  // low on the button's right, so the arrow leaves the glyph in view
  geo.tipOnLauncher = { x: geo.lc.x + 16, y: geo.lc.y + 20 };
  k.geo = geo;
  const { glyph, lc, tipOnLauncher, ...shown } = geo;
  console.error('geometry', JSON.stringify({ ...shown, glyph }));
  k.plan = S.plan(geo, k);
  await k.setup();

  // ─── The frames ───
  const dir = fs.mkdtempSync(path.join(OUT, '.frames-'));
  k.framesDir = dir;
  let ei = 0;
  const handlers = S.handlers || {};
  const runEvent = async (e) => {
    if (handlers[e.kind]) return handlers[e.kind](e, k);
    switch (e.kind) {
      case 'classes':
        await page.evaluate(({ add, remove }) => {
          const l = document.querySelector('gs-widget').shadowRoot.querySelector('.launcher');
          l.classList.remove(...remove); l.classList.add(...add);
        }, e.data);
        break;
      case 'down': await page.mouse.down(); break;
      case 'up': await page.mouse.up(); await settle(); break;
      case 'launcher-class':
        await page.evaluate((c) => document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').classList.add(c), e.data);
        break;
      case 'story-class':
        await page.evaluate((c) => document.querySelector('.story').classList.add(c), e.data);
        break;
      case 'host-class':
        await page.evaluate((d) => {
          const h = document.querySelector('gs-widget');
          if (d.add) h.classList.add(d.add);
          if (d.remove) h.classList.remove(d.remove);
        }, e.data);
        break;
      case 'park': await page.mouse.move(20, 1900); k.mouse = null; break;
      case 'char': await page.keyboard.insertText(e.data); break;
      case 'enter': await page.keyboard.press('Enter'); await settle(); break;
      default: errors.push('no handler for event ' + e.kind);
    }
  };
  k.runEvent = runEvent;
  for (let i = 0; i < total; i++) {
    const t = i / FPS;
    k.t = t;
    const target = Math.round(t * 1000) + (S.warpMs ? S.warpMs(t) : 0);
    if (S.eventClock) {
      // each event at its own moment on the clock, then on to the frame
      while (ei < events.length && events[ei].t <= t + 1e-6) {
        const e = events[ei++];
        const et = Math.min(target, Math.round(e.t * 1000));
        if (et > k.vms) { await page.clock.runFor(et - k.vms); k.vms = et; }
        await runEvent(e);
        if (S.afterEvent) await S.afterEvent(e, et, k);
      }
      if (target > k.vms) { await page.clock.runFor(target - k.vms); k.vms = target; }
    } else {
      if (target > k.vms) { await page.clock.runFor(target - k.vms); k.vms = target; }
      while (ei < events.length && events[ei].t <= t + 1e-6) await runEvent(events[ei++]);
    }
    if (S.beforeStage) await S.beforeStage(t, k);
    const st = await page.evaluate((t) => window.__stage.frame(t), t);
    if (st && st.cursor) {
      const c = st.cursor, m = k.mouse;
      if (!m || Math.abs(m.x - c.x) > 0.01 || Math.abs(m.y - c.y) > 0.01) {
        await page.mouse.move(c.x, c.y);
        k.mouse = c;
      }
    }
    await settle();
    await stepAll(t);
    if (S.flight) await S.flight(t, k);
    else {
      // the flying mark follows the launcher's box as its entrance plays
      await page.evaluate((t) => {
        const r = document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').getBoundingClientRect();
        window.__stage.flight(t, { x: r.left, y: r.top, w: r.width, h: r.height });
      }, t);
    }
    if (S.afterFlight) await S.afterFlight(t, k);
    const want = !ONLY || ONLY.some((x) => Math.abs(x - t) < 0.5 / FPS);
    if (want) {
      const f = ONLY ? path.join(OUT, `still-${t.toFixed(2)}.png`) : path.join(dir, `f${String(i).padStart(5, '0')}.png`);
      await page.screenshot({ path: f, caret: 'hide' });
    }
    if (ONLY && t > Math.max(...ONLY)) break;
    if (opt('until') && t > Number(opt('until'))) break;
  }
  if (S.afterLoop) await S.afterLoop(k);

  if (!ONLY && !opt('until')) {
    const mp4 = path.join(OUT, `${NAME}.mp4`);
    const pi = Math.min(total - 1, Math.round(T.poster * FPS));
    fs.copyFileSync(path.join(dir, `f${String(pi).padStart(5, '0')}.png`), path.join(OUT, `${NAME}.png`));
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, 'f%05d.png'),
      '-map_metadata', '-1', '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.2', '-pix_fmt', 'yuv420p', '-crf', '17', '-preset', 'slow',
      '-movflags', '+faststart', mp4]);
    // one tile every 0.5 s, 4 across
    const step = Math.round(FPS / 2);
    let vf;
    if (S.contact === 'pad') {
      // the last row is filled with the final frame (never black)
      const tiles = Math.ceil(total / step), rows = Math.ceil(tiles / 4), pad = (rows * 4 - tiles) * step;
      vf = `tpad=stop_mode=clone:stop=${pad},select='not(mod(n\\,${step}))',scale=270:480,tile=4x${rows}`;
    } else if (S.contact === 'white-tiles') {
      vf = `select='not(mod(n\\,${step}))',scale=270:480,tile=4x${Math.ceil(Math.ceil(total / step) / 4)}:color=white`;
    } else {
      vf = `select='not(mod(n\\,${step}))',scale=270:480,tile=4x${Math.ceil(DURATION * 2 / 4)}` + (S.contact === 'white' ? ':color=white' : '');
    }
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', mp4, '-vf', vf, '-frames:v', '1', path.join(OUT, `${NAME}-contact.png`)]);
  }
  if (!has('keep-frames')) fs.rmSync(dir, { recursive: true, force: true });
  await browser.close();
  if (S.timeline) console.error('timeline', JSON.stringify(S.timeline()));
  const extra = S.report ? S.report(k) : {};
  console.log(JSON.stringify({ name: NAME, duration: DURATION, frames: total, fulfilled: log.fulfilled, aborted: log.aborted, apiCalls: [...new Set(log.api)], ...extra, errors }, null, 1));
}

/** Run a story and exit non-zero on a crash. */
function main(S) {
  run(S).catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { main, run, HELD, FAKE_DRIVER, TYPES, COVERED, EXIT, COVERED_RPK, EXIT_RPK, GLYPH_LK, GLYPH_RPK, crossing, r2, opt, has, FPS, ONLY, REPO, STORIES };
