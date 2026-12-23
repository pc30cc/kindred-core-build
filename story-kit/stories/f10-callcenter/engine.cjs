'use strict';
// f10-callcenter / rf10-callcenter: the recorder of the call center story.
//
// The REAL call center widget (public/call-widget: l.js, presentation-registry.js,
// runtime.js, presentation-default.js + the brand skin, the lazy panel module and its
// stylesheet, the fonts stylesheet) booted on a drawn shop page, recorded frame by
// frame as a 1080x1920 story. Everything is hermetic: no DNS, a dead proxy, and every
// request is answered here (the story's page and the kit, the widget's own files from
// $REPO/public, an in-memory call API answering server/routes/callWidget.ts's routes
// in their real shape: bootstrap, calls/request, calls/:id/status, calls/:id/join-token)
// or aborted and logged. LiveKit is a stand-in window.LivekitClient (the surface
// runtime.js drives: Room, on, connect, remoteParticipants, setMicrophoneEnabled),
// as e2e/harness/callSession.ts fakes it.
//
// The page's clock is Playwright's virtual clock, advanced 1/30 s per frame; every CSS
// animation and transition, in the page and in the widget's shadow root, is paused and
// seeked to its own age on that clock, so the widget's real motion plays frame-exact.
//
// Usage: node <story>/capture.cjs [outdir] [--only 3.2,6.4] [--until 8] [--check] [--keep-frames]
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const STORIES = path.resolve(__dirname, '..');
const REPO = process.env.REPO || '/home/user/kindred-core-build';
const PW = process.env.PW || path.join(REPO, 'node_modules/playwright');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const has = (k) => argv.includes('--' + k);
const FPS = 30;
const ONLY = opt('only', '') ? opt('only').split(',').map(Number) : null;
const CHECK = has('check');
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

// ─── The LiveKit stand-in (runs in the page before any script) ───
function installLiveKit() {
  const EV = {
    Disconnected: 'disconnected', Reconnecting: 'reconnecting', Reconnected: 'reconnected',
    TrackSubscribed: 'trackSubscribed', TrackUnsubscribed: 'trackUnsubscribed',
    ParticipantConnected: 'participantConnected', ParticipantDisconnected: 'participantDisconnected',
    ConnectionQualityChanged: 'connectionQualityChanged',
  };
  let n = 0;
  let ac = null;
  function voice() {
    try {
      ac = ac || new AudioContext();
      const dst = ac.createMediaStreamDestination();
      return dst.stream;
    } catch (_) { return null; }
  }
  function track(kind) {
    const stream = voice();
    return {
      sid: 'TR_' + kind + '_' + (++n), kind, mediaStreamTrack: stream ? stream.getTracks()[0] : undefined,
      attach() { const el = document.createElement('audio'); el.autoplay = false; if (stream) el.srcObject = stream; return el; },
      detach() {},
    };
  }
  function participant(id) {
    const pubs = new Map();
    const a = track('audio');
    pubs.set(a.sid, { track: a });
    return { identity: id, isLocal: false, trackPublications: pubs };
  }
  const rooms = [];
  class Room {
    constructor() {
      this.handlers = {}; this.remoteParticipants = new Map(); this.connected = false;
      this.localParticipant = {
        identity: 'visitor', isLocal: true, trackPublications: new Map(), videoTrackPublications: new Map(),
        setMicrophoneEnabled: () => Promise.resolve({ track: null }),
        setCameraEnabled: () => Promise.resolve(null),
      };
      rooms.push(this);
    }
    on(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); return this; }
    emit(ev, ...a) { for (const fn of this.handlers[ev] || []) fn(...a); }
    connect() { this.connected = true; return Promise.resolve(); }
    disconnect() { if (!this.connected) return; this.connected = false; Promise.resolve().then(() => this.emit(EV.Disconnected, 'CLIENT_INITIATED')); }
  }
  window.LivekitClient = { Room, RoomEvent: EV };
  window.__lk = {
    room: () => rooms[rooms.length - 1] || null,
    join(id) { const r = rooms[rooms.length - 1]; const p = participant(id); r.remoteParticipants.set(id, p); r.emit(EV.ParticipantConnected, p); },
  };
}

async function run(S) {
  const NAME = S.name;
  const OUT = path.resolve(argv[0] && !argv[0].startsWith('--') ? argv[0] : `/tmp/claude-0/s/578811589358/scratchpad/rout/${NAME}`);
  fs.mkdirSync(OUT, { recursive: true });
  const ORIGIN = 'https://' + S.host;
  const T = S.T;
  const total = Math.round(T.end * FPS);
  const { chromium } = require(PW);
  const browser = await chromium.launch({
    executablePath: chromePath(),
    args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>',
      '--disable-background-networking', '--disable-component-update', '--no-pings', '--hide-scrollbars',
      '--autoplay-policy=no-user-gesture-required'],
  });
  const ctx = await browser.newContext({
    viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1, locale: S.locale, timezoneId: S.zone,
    reducedMotion: 'no-preference', serviceWorkers: 'block',
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); if (process.env.STORY_DEBUG) console.error('[page]', m.text()); });

  // ─── The in-memory call server (server/routes/callWidget.ts's answers, their shapes) ───
  const srv = { call: null, api: [] };
  const CALL_ID = '7f3c2a10-4d5e-4b6a-9c8d-1e2f3a4b5c6d';
  const AGENT_REF = '9c41d2e8a07b6f35';   // the opaque per-call operator reference (D27)
  function answer(method, p, body) {
    if (p === '/api/call-widget/bootstrap') return S.bootstrap(ORIGIN);
    if (method === 'POST' && p === '/api/call-widget/calls/request') {
      const type = body && body.call_type === 'video' ? 'video' : 'voice';
      // routing rings the team's free operator straight away (the story's operator, S.operator)
      srv.call = { state: 'ringing', call_type: type, agent: AGENT_REF, name: S.operator, started_at: null, position: null, eta: null };
      return { call_id: CALL_ID, session: 'sess-call', call_type: type, call_state: 'ringing', queue_position: null };
    }
    if (/\/calls\/[^/]+\/status$/.test(p)) {
      const c = srv.call;
      if (!c) return { call: null };
      return {
        call: { id: CALL_ID, state: c.state, call_type: c.call_type, assigned_agent_id: c.agent, started_at: c.started_at, recording_state: null },
        operator_name: c.name,
        ...(c.position != null ? { position: c.position } : {}),
        ...(c.eta != null ? { eta_seconds: c.eta } : {}),
      };
    }
    if (/\/calls\/[^/]+\/join-token$/.test(p)) {
      return { token: 'story-token', provider: 'livekit', connect: { supported: true, provider: 'livekit', server_url: 'wss://media.' + S.host } };
    }
    if (/\/calls\/[^/]+\/cancel$/.test(p)) { if (srv.call) srv.call.state = 'cancelled'; return { ok: true }; }
    return null;
  }

  const log = { fulfilled: 0, aborted: [] };
  let inflight = 0;
  const settle = async () => {
    for (let i = 0, quiet = 0; i < 300 && quiet < 2; i++) {
      await page.waitForTimeout(10);
      quiet = inflight === 0 ? quiet + 1 : 0;
    }
  };
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (url.origin !== ORIGIN) { log.aborted.push(req.method() + ' ' + req.url()); return route.abort('blockedbyclient'); }
    inflight++;
    try {
      if (p === `/${NAME}/index.html`) {
        const html = fs.readFileSync(path.join(S.dir, 'index.html'), 'utf8').replace('</body>',
          `<script async src="${ORIGIN}/call-widget/l.js" workspace-id="${S.ws}"></script>\n</body>`);
        log.fulfilled++;
        return route.fulfill({ status: 200, contentType: TYPES['.html'], body: html });
      }
      if (p.startsWith(`/${NAME}/`) || p.startsWith('/kit/') || p.startsWith(`/${S.shared || NAME}/`)) {
        const abs = path.join(STORIES, p);
        if (!abs.startsWith(STORIES) || !fs.existsSync(abs)) { log.aborted.push('404 ' + p); return route.fulfill({ status: 404, body: '' }); }
        log.fulfilled++;
        return route.fulfill({ status: 200, contentType: TYPES[path.extname(abs)] || 'application/octet-stream', body: fs.readFileSync(abs) });
      }
      if (p.startsWith('/api/')) {
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, body: '' });
        let body = null; try { body = req.postDataJSON(); } catch (_) {}
        srv.api.push(req.method() + ' ' + p.replace(CALL_ID, ':id'));
        const a = answer(req.method(), p, body);
        if (a == null) { log.aborted.push('api 404 ' + p); return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }); }
        log.fulfilled++;
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' }, body: JSON.stringify(a) });
      }
      if (p.startsWith('/call-widget/') || p.startsWith('/widget/') || p.startsWith('/brand/')) {
        const abs = path.join(REPO, 'public', p);
        if (!abs.startsWith(path.join(REPO, 'public')) || !fs.existsSync(abs)) { log.aborted.push('404 ' + p); return route.fulfill({ status: 404, body: '' }); }
        log.fulfilled++;
        return route.fulfill({ status: 200, contentType: TYPES[path.extname(abs)] || 'application/octet-stream', body: fs.readFileSync(abs) });
      }
      log.aborted.push('404 ' + p);
      return route.fulfill({ status: 404, body: '' });
    } finally { inflight--; }
  });

  // ─── Boot (real time on the virtual clock), then freeze ───
  await page.clock.install({ time: S.clockStart });
  await page.addInitScript(installLiveKit);
  await page.goto(`${ORIGIN}/${NAME}/index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!document.querySelector('#call-center-widget-host')?.shadowRoot?.querySelector('.ccw-launcher-wrap button, .ccw-launcher-wrap [role=button], .ccw-launcher-wrap a'), undefined, { timeout: 30000, polling: 100 });
  // the visitor's first intent (a pointer resting on the launcher): the panel's files load
  const W = S.widget;   // { x, y, w, h, zoom }: the widget's viewport on the screen
  await page.addStyleTag({ content: `#call-center-widget-host{position:fixed!important;left:${W.x / W.zoom}px!important;top:${W.y / W.zoom}px!important;width:${W.w / W.zoom}px!important;height:${W.h / W.zoom}px!important;zoom:${W.zoom}!important;contain:strict!important;overflow:clip!important;z-index:50!important;}` });
  if (S.shadowCss) await page.evaluate((css) => { const st = document.createElement('style'); st.textContent = css; document.querySelector('#call-center-widget-host').shadowRoot.appendChild(st); }, S.shadowCss);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle();
  await page.waitForTimeout(400);
  const t0 = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(t0 + 50);
  await page.clock.runFor(8000);
  await settle();
  // The stage's spread origin (presentation-default.js stageOrigin) mixes the panel's
  // computed left/top (CSS px) with getBoundingClientRect (screen px); with the story's
  // zoom and offset host the two disagree. Re-measure it in one space, right after the
  // widget's own click handler ran (a bubbling listener on the shadow root: after it).
  await page.evaluate(() => {
    const sr = document.querySelector('#call-center-widget-host').shadowRoot;
    sr.addEventListener('click', (ev) => {
      const node = ev.target && ev.target.closest && ev.target.closest('[data-action]');
      if (!node) return;
      {
        const panel = sr.querySelector('.ccw-panel'), dk = sr.querySelector('.dk.stage-bg');
        if (!panel || !dk) return;
        const p = panel.getBoundingClientRect(), r = node.getBoundingClientRect();
        dk.style.setProperty('--cx', ((r.left + r.width / 2 - p.left) / p.width * 100).toFixed(1) + '%');
        dk.style.setProperty('--cy', ((r.top + r.height / 2 - p.top) / p.height * 100).toFixed(1) + '%');
      }
    });
  });
  // the launcher back to before its reveal: the story plays it (born at its moment)
  await page.evaluate(() => {
    const sr = document.querySelector('#call-center-widget-host').shadowRoot;
    for (const a of [...document.getAnimations(), ...sr.getAnimations()]) { try { a.finish(); } catch (_) { a.cancel(); } }
    window.__born = new Map();
  });

  const k = { page, srv, errors, settle, T, AGENT_REF, vms: 0, mouse: null };
  k.sr = (fn, arg) => page.evaluate(fn, arg);
  k.box = (sel) => page.evaluate((sel) => {
    const sr = document.querySelector('#call-center-widget-host').shadowRoot;
    for (const b of sr.querySelectorAll(sel)) { const x = b.getBoundingClientRect(); if (x.width > 0 && x.height > 0) return { x: x.left, y: x.top, w: x.width, h: x.height }; }
    return null;
  }, sel);
  // geometry for the stage plan
  k.geo = { launcher: await k.box(S.launcherSel) };
  console.error('geo', JSON.stringify(k.geo));
  k.plan = S.plan(k.geo);
  await page.evaluate((p) => window.__stage.setup(p), k.plan);

  const dir = path.join(OUT, 'frames');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const events = S.events.slice().sort((a, b) => a.t - b.t);
  let ei = 0;
  const checked = new Map();
  for (let i = 0; i < total; i++) {
    const t = i / FPS;
    const target = Math.round(t * 1000);
    if (target > k.vms) { await page.clock.runFor(target - k.vms); k.vms = target; }
    while (ei < events.length && events[ei].t <= t + 1e-6) {
      const e = events[ei++];
      await S.handlers[e.kind](e, k);
      await settle();
    }
    const st = await page.evaluate((t) => window.__stage.frame(t), t);
    if (st && st.cursor) {
      const c = st.cursor;
      if (!k.mouse || Math.abs(k.mouse.x - c.x) > 0.01 || Math.abs(k.mouse.y - c.y) > 0.01) { await page.mouse.move(c.x, c.y); k.mouse = c; }
    }
    await settle();
    await page.evaluate((t) => {
      const sr = document.querySelector('#call-center-widget-host').shadowRoot;
      for (const a of new Set([...document.getAnimations(), ...sr.getAnimations()])) {
        if (!window.__born.has(a)) window.__born.set(a, t);
        a.pause();
        a.currentTime = Math.max(0, (t - window.__born.get(a)) * 1000);
      }
      if (window.__stage.after) window.__stage.after(t);
    }, t);
    if (CHECK) {
      const bad = await page.evaluate(() => window.__textCheck());
      for (const b of bad) {
        const c = checked.get(b.text) || { text: b.text, frames: 0, first: t, last: t, minY: 1e9, maxY: -1e9, minX: 1e9, maxX: -1e9 };
        c.frames++; c.last = t; c.minY = Math.min(c.minY, b.y0); c.maxY = Math.max(c.maxY, b.y1); c.minX = Math.min(c.minX, b.x0); c.maxX = Math.max(c.maxX, b.x1);
        checked.set(b.text, c);
      }
    }
    const want = !ONLY || ONLY.some((x) => Math.abs(x - t) < 0.5 / FPS);
    if (want && process.env.STORY_ANIM) console.error(t.toFixed(2), JSON.stringify(await page.evaluate(() => {
      const sr = document.querySelector('#call-center-widget-host').shadowRoot;
      return sr.getAnimations().map((a) => [a.constructor.name, a.animationName || a.transitionProperty, a.effect && a.effect.target && a.effect.target.className, Math.round(a.currentTime), a.effect.getComputedTiming().activeDuration, a.playState]);
    })));
    if (want) await page.screenshot({ path: ONLY ? path.join(OUT, `still-${t.toFixed(2)}.png`) : path.join(dir, `f${String(i).padStart(5, '0')}.png`), caret: 'hide' });
    if (ONLY && t > Math.max(...ONLY)) break;
    if (opt('until') && t > Number(opt('until'))) break;
  }
  if (!ONLY && !opt('until')) {
    const mp4 = path.join(OUT, `${NAME}.mp4`);
    const pi = Math.min(total - 1, Math.round(T.poster * FPS));
    fs.copyFileSync(path.join(dir, `f${String(pi).padStart(5, '0')}.png`), path.join(OUT, `${NAME}.png`));
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, 'f%05d.png'),
      '-map_metadata', '-1', '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.2', '-pix_fmt', 'yuv420p', '-crf', '17', '-preset', 'slow',
      '-movflags', '+faststart', mp4]);
    const step = FPS / 2;
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', mp4, '-vf', `select='not(mod(n\\,${step}))',scale=270:480,tile=6x${Math.ceil(total / step / 6)}:color=white`, '-frames:v', '1', path.join(OUT, `${NAME}-contact.png`)]);
  }
  if (!has('keep-frames')) fs.rmSync(dir, { recursive: true, force: true });
  await browser.close();
  console.log(JSON.stringify({ name: NAME, duration: T.end, frames: total, fulfilled: log.fulfilled, aborted: log.aborted, api: [...new Set(srv.api)], textOutside: CHECK ? [...checked.values()] : undefined, errors }, null, 1));
}

module.exports = { run, has, opt };
