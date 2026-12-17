#!/usr/bin/env node
// Records the real WebYar chat widget's opening animation (the live loader on
// webyar.ai, the same tag the site uses) as a 1080x1920 story, frame by frame:
// the button springs in, the bubble grows and its three dots appear one by
// one, it breathes, then the attention ring spreads twice. The widget's own
// CSS animations are paused and seeked per frame, so the video is smooth
// whatever the machine's speed; its own timers are frozen and its class
// changes replayed on a story's schedule.
// Usage: node capture-launcher.cjs <outdir> [--variant light|dark] [--fps 30] [--size 420]
// Env: PW (playwright package path), CHROME (browser executable).
const path = require('path');
const fs = require('fs');
const { execFileSync, spawnSync } = require('child_process');
const { chromium } = require(process.env.PW || 'playwright');

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const out = path.resolve(argv[0]);
const variant = opt('variant', 'light');
const fps = Number(opt('fps', 30));
const size = Number(opt('size', 420)); // launcher diameter on the story, px
const name = `widget-opening-${variant}`;
const CENTER = { x: 540, y: 900 };     // middle of Instagram's safe area
// On the site the ping comes 6 s after the entrance; a story keeps it tighter (3.6 s).
const START = 0.5, ENTER_END = START + 1.4, PING = START + 3.6, PING_END = PING + 3.8, DURATION = PING_END + 0.2;

const LOADER = '<script id="gs-widget-loader" src="https://app.webyar.ai/widget/loader.js" data-workspace-id="6ee40d07-32a3-4594-8a5f-d439f81afa5b" data-api-base="https://api.webyar.ai" data-asset-base="https://app.webyar.ai" async></script>';
const BACKDROPS = {
  light: `background:
      radial-gradient(900px 760px at 12% 18%, rgba(139,92,246,.16), transparent 62%),
      radial-gradient(900px 800px at 92% 84%, rgba(22,199,168,.16), transparent 62%),
      linear-gradient(180deg, #FBFAFF 0%, #F6F7FB 55%, #F2FAF8 100%);`,
  dark: `background:
      radial-gradient(900px 760px at 85% 10%, rgba(22,199,168,.22), transparent 60%),
      radial-gradient(900px 800px at 10% 90%, rgba(139,92,246,.22), transparent 60%),
      linear-gradient(180deg, #0B0E17 0%, #10131D 55%, #0A0C14 100%);`,
};
const GRID = variant === 'dark' ? 'rgba(255,255,255,.035)' : 'rgba(18,20,31,.045)';
const PAGE = `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><style>
  html,body{margin:0;width:1080px;height:1920px;overflow:hidden}
  body{${BACKDROPS[variant]}}
  body::before{content:'';position:fixed;inset:0;pointer-events:none;
    background-image:linear-gradient(${GRID} 1px,transparent 1px),linear-gradient(90deg,${GRID} 1px,transparent 1px);
    background-size:72px 72px;mask-image:radial-gradient(ellipse 70% 50% at 50% 47%,#000 25%,transparent 80%)}
  </style></head><body>${LOADER}</body></html>`;

function which(cmd) { return spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0; }

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const ctx = await browser.newContext({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1, locale: 'fa-IR', reducedMotion: 'no-preference' });
  const page = await ctx.newPage();
  await page.clock.install();
  await page.route('https://webyar.ai/__wy-story', (r) => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: PAGE }));
  await page.goto('https://webyar.ai/__wy-story', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const sr = document.querySelector('gs-widget')?.shadowRoot;
    return !!sr?.querySelector('.launcher.revealed.lk-kit');
  }, undefined, { timeout: 30000, polling: 100 });
  // Freeze the widget's own timers (no ping, no nudge, no teaser behind our back).
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 50);

  // Put the button in the middle of the story, enlarged with CSS zoom (crisp: it is vector).
  const zoom = size / 60;
  const place = async (left, top) => page.evaluate(({ zoom, left, top }) => {
    const sr = document.querySelector('gs-widget').shadowRoot;
    let st = sr.querySelector('style[data-story]');
    if (!st) { st = document.createElement('style'); st.setAttribute('data-story', ''); sr.appendChild(st); }
    st.textContent = `.shell{right:auto!important;bottom:auto!important;left:${left}px!important;top:${top}px!important;zoom:${zoom}!important}`;
    const r = sr.querySelector('.launcher').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
  }, { zoom, left, top });
  let left = 0, top = 0, r = await place(left, top);
  for (let i = 0; i < 4 && (Math.abs(r.x - CENTER.x) > 0.5 || Math.abs(r.y - CENTER.y) > 0.5); i++) {
    // offsets inside a zoomed box are scaled by the zoom, so correct in its own units
    left += (CENTER.x - r.x) / zoom; top += (CENTER.y - r.y) / zoom;
    r = await place(left, top);
  }
  console.error('launcher at', r);

  // Back to the state before the first reveal.
  const classes = (add, remove) => page.evaluate(({ add, remove }) => {
    const l = document.querySelector('gs-widget').shadowRoot.querySelector('.launcher');
    l.classList.remove(...remove); l.classList.add(...add);
  }, { add, remove });
  await classes(['pending'], ['revealed', 'pulse', 'lk-kit-enter', 'lk-kit-pinging', 'enter', 'lk-kit-nudge']);
  await page.evaluate(() => {
    const sr = document.querySelector('gs-widget').shadowRoot;
    for (const a of [...document.getAnimations(), ...sr.getAnimations()]) { try { a.finish(); } catch { a.cancel(); } }
    window.__seen = new Map();
  });

  const dir = fs.mkdtempSync(path.join(out, `.frames-${name}-`));
  const total = Math.round(DURATION * fps);
  // The kit's designed arrival (loader.js: "it springs in, the bubble grows, then the three
  // dots appear one by one"), then the breathing pulse, then the ping (PING above).
  // On the site the pulse class is set with the reveal and, being more specific, replaces
  // the spring-in; here it follows the entrance so the spring-in shows.
  const events = [[START, ['revealed', 'lk-kit-enter'], ['pending']], [ENTER_END, ['pulse'], ['lk-kit-enter']], [PING, ['lk-kit-pinging'], []], [PING_END, [], ['lk-kit-pinging']]];
  for (let i = 0; i < total; i++) {
    const t = i / fps;
    for (const [at, add, remove] of events) if (Math.abs(at - t) < 0.5 / fps) await classes(add, remove);
    await page.evaluate((t) => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      for (const a of new Set([...document.getAnimations(), ...sr.getAnimations()])) {
        if (!window.__seen.has(a)) window.__seen.set(a, t);
        a.pause();
        a.currentTime = (t - window.__seen.get(a)) * 1000;
      }
    }, t);
    await page.screenshot({ path: path.join(dir, `f${String(i).padStart(5, '0')}.png`) });
  }
  // The static story: the button at rest with its dots, mid-ring.
  fs.copyFileSync(path.join(dir, `f${String(Math.round((PING + 0.5) * fps)).padStart(5, '0')}.png`), path.join(out, `${name}.png`));

  const mp4 = path.join(out, `${name}.mp4`);
  if (which('ffmpeg')) {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(dir, 'f%05d.png'),
      '-map_metadata', '-1', '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.2', '-pix_fmt', 'yuv420p', '-crf', '16', '-preset', 'slow',
      '-movflags', '+faststart', mp4]);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', mp4, '-vf',
      `select='not(mod(n\\,${Math.round(fps / 4)}))',crop=1080:1080:0:360,scale=240:240,tile=8x6`, '-frames:v', '1', path.join(out, `${name}-contact.png`)]);
  } else {
    execFileSync('swift', [path.join(__dirname, 'encode.swift'), dir, mp4, String(fps)], { stdio: 'inherit' });
  }
  fs.rmSync(dir, { recursive: true, force: true });
  await browser.close();
  console.log(JSON.stringify({ name, frames: total, launcher: r }));
})().catch((e) => { console.error(e); process.exit(1); });
