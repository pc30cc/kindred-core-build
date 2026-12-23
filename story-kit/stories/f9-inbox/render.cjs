#!/usr/bin/env node
// f9-inbox / rf9-inbox: the story's own recorder (a copy of kit/render.cjs with the checks
// this story needs). The page is CSS only: every animation is paused and seeked per frame.
// Hermetic: only file:// is served, every other request is aborted and reported.
// Usage: node render.cjs <story.html> <outdir> [--only 3.2,6.4] [--check] [--fps 30]
//   --only   stills at those seconds, no video
//   --check  every visible text box against the safe area (y 250–1580, x 72–1008), every frame
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const REPO = '/tmp/claude-0/s/578811589358/scratchpad/main-new';
const { chromium } = require(process.env.PW || path.join(REPO, 'node_modules/playwright'));

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const has = (k) => argv.includes('--' + k);
const html = path.resolve(argv[0]);
const out = path.resolve(argv[1]);
const name = path.basename(path.dirname(html));
const fps = Number(opt('fps', 30));
const ONLY = opt('only', '') ? opt('only').split(',').map(Number) : null;
const CHECK = has('check');

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const exe = process.env.CHROME || ['/opt/pw-browsers/chromium-1243/chrome-linux/chrome', '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome'].find((p) => fs.existsSync(p));
  const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : {}), args: ['--proxy-server=http://127.0.0.1:9', '--host-resolver-rules=MAP * ~NOTFOUND'] });
  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
  const errors = []; const aborted = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.route('**/*', (r) => { const u = r.request().url(); if (u.startsWith('file://')) return r.continue(); aborted.push(u); return r.abort(); });
  await page.goto('file://' + html);
  await page.evaluate(async () => { for (const f of ['400 40px IRANSans', '500 40px IRANSans', '700 40px IRANSans', '500 40px Figtree', '700 40px Figtree']) await document.fonts.load(f); await document.fonts.ready; });
  await page.waitForTimeout(400);
  const meta = await page.evaluate(() => ({ duration: Number(document.documentElement.dataset.duration), poster: Number(document.documentElement.dataset.poster),
    fonts: [document.fonts.check('700 40px IRANSans'), document.fonts.check('500 40px IRANSans'), document.fonts.check('700 40px Figtree')] }));
  if (!meta.fonts.every(Boolean)) errors.push('fonts not loaded: ' + JSON.stringify(meta.fonts));
  const seek = (t) => page.evaluate((ms) => { for (const a of document.getAnimations()) { a.pause(); a.currentTime = ms; } }, t * 1000);
  await page.evaluate(() => {
    window.__textCheck = () => {
      const bad = [];
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const s = n.textContent.trim(); if (!s) continue;
        let el = n.parentElement, op = 1, vis = getComputedStyle(el).visibility !== 'hidden';
        let clip = { t: -1e9, b: 1e9, l: -1e9, r: 1e9 };
        for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
          const cs = getComputedStyle(e); op *= Number(cs.opacity); if (cs.display === 'none') op = 0;
          if (cs.overflow !== 'visible' || cs.clipPath !== 'none') { const q = e.getBoundingClientRect(); clip = { t: Math.max(clip.t, q.top), b: Math.min(clip.b, q.bottom), l: Math.max(clip.l, q.left), r: Math.min(clip.r, q.right) }; }
        }
        if (!vis || op < 0.02) continue;
        const rg = document.createRange(); rg.selectNodeContents(n);
        for (const q of rg.getClientRects()) {
          const t = Math.max(q.top, clip.t), b = Math.min(q.bottom, clip.b), l = Math.max(q.left, clip.l), r = Math.min(q.right, clip.r);
          if (b - t < 1 || r - l < 1) continue;
          if (t < 250 || b > 1580 || l < 72 || r > 1008) bad.push(`${s.slice(0, 30)} [${Math.round(t)},${Math.round(b)} x ${Math.round(l)},${Math.round(r)}]`);
        }
      }
      return bad;
    };
  });
  const textOutside = new Map();
  const shot = async (t, file) => { await seek(t); await page.screenshot({ path: file }); };
  if (ONLY) {
    for (const t of ONLY) { await seek(t); await page.waitForTimeout(80); await shot(t, path.join(out, `${name}-${t}.png`));
      if (CHECK) for (const b of await page.evaluate(() => window.__textCheck())) textOutside.set(b, t); }
  } else {
    await seek(meta.poster); await page.waitForTimeout(200); await shot(meta.poster, path.join(out, `${name}.png`));
    const dir = path.join(out, 'frames'); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir);
    const total = Math.round(meta.duration * fps);
    for (let i = 0; i < total; i++) {
      await shot(i / fps, path.join(dir, `f${String(i).padStart(5, '0')}.png`));
      if (CHECK) for (const b of await page.evaluate(() => window.__textCheck())) { const k = b.replace(/\[.*/, ''); if (!textOutside.has(k)) textOutside.set(k, `${(i / fps).toFixed(2)}s ${b}`); }
    }
    const mp4 = path.join(out, `${name}.mp4`);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(dir, 'f%05d.png'),
      '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.2', '-pix_fmt', 'yuv420p', '-crf', '17', '-preset', 'slow',
      '-map_metadata', '-1', '-movflags', '+faststart', mp4]);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', mp4, '-vf',
      `select='not(mod(n\\,${Math.round(fps / 2)}))',scale=270:480,tile=6x${Math.ceil(meta.duration * 2 / 6)}`,
      '-frames:v', '1', path.join(out, `${name}-contact.png`)]);
  }
  await browser.close();
  console.log(JSON.stringify({ name, duration: meta.duration, poster: meta.poster, errors, aborted, textOutside: [...textOutside.entries()].map(([k, v]) => `${k} @ ${v}`) }, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
