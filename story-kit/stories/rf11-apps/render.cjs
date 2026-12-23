#!/usr/bin/env node
// The f11/rf11 renderer: kit/render.cjs (CSS-only stories, every animation seeked per frame),
// plus what f7-help's capture checks: a hermetic page (only file:// is served, anything else
// aborted and reported), --only stills, and with --check a per-frame safe-area check of every
// visible text run (y 250..1580, x 72..1008; ancestors' opacity and visibility counted).
// Usage: node f11-apps/render.cjs <story.html> <outdir> [--only 3.2,6.4] [--check] [--no-video] [--keep-frames]
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { chromium } = require(process.env.PW || 'playwright');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const has = (k) => argv.includes('--' + k);
const html = path.resolve(argv[0]);
const out = path.resolve(argv[1]);
const name = path.basename(path.dirname(html));
const fps = 30;
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
  const errors = []; const aborted = [];
  await page.route('**/*', (r) => (r.request().url().startsWith('file://') ? r.continue() : (aborted.push(r.request().url()), r.abort())));
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('requestfailed', (r) => errors.push('request failed: ' + r.url()));
  await page.goto('file://' + html);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  const meta = await page.evaluate(() => ({
    duration: Number(document.documentElement.dataset.duration), poster: Number(document.documentElement.dataset.poster),
    fonts: (document.documentElement.lang === 'en' ? [['500', 'Figtree'], ['700', 'Figtree']] : [['400', 'IRANSans'], ['700', 'IRANSans'], ['500', 'Figtree']]).map(([w, f]) => document.fonts.check(`${w} 40px ${f}`)),
  }));
  const seek = (t) => page.evaluate((ms) => { for (const a of document.getAnimations()) { a.pause(); a.currentTime = ms; } }, t * 1000);
  const check = () => page.evaluate(() => {
    const bad = [];
    const vis = (el) => { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const s = getComputedStyle(e); if (s.display === 'none') return 0; o *= Number(s.opacity); } return getComputedStyle(el).visibility === 'hidden' ? 0 : o; };
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) {
      if (!n.textContent.trim()) continue;
      const el = n.parentElement; if (el.closest('script,style')) continue;
      if (vis(el) < 0.04) continue;
      const rg = document.createRange(); rg.selectNodeContents(n);
      for (const r of rg.getClientRects()) {
        if (r.width < 1) continue;
        if (r.top < 250 || r.bottom > 1580 || r.left < 72 || r.right > 1008) bad.push(`${n.textContent.trim().slice(0, 24)} [${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)}]`);
      }
    }
    return bad;
  });
  if (!meta.fonts.every(Boolean)) errors.push('fonts not loaded: ' + JSON.stringify(meta.fonts));
  const shot = async (t, file) => { await seek(t); await page.waitForTimeout(250); await seek(t); await page.waitForTimeout(100); await page.screenshot({ path: file }); };
  const unsafe = [];
  if (opt('only')) {
    for (const t of opt('only').split(',').map(Number)) { await shot(t, path.join(out, `${name}-${t.toFixed(2)}.png`)); const b = await check(); if (b.length) unsafe.push({ t, b }); }
  } else {
    await shot(meta.poster, path.join(out, `${name}.png`));
    if (!has('no-video')) {
      const dir = path.join(out, 'frames'); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir);
      const total = Math.round(meta.duration * fps);
      for (let i = 0; i < total; i++) {
        await seek(i / fps);
        if (has('check')) { const b = await check(); if (b.length) unsafe.push({ t: +(i / fps).toFixed(3), b }); }
        await page.screenshot({ path: path.join(dir, `f${String(i).padStart(5, '0')}.png`) });
      }
      const mp4 = path.join(out, `${name}.mp4`);
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(dir, 'f%05d.png'),
        '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.2', '-pix_fmt', 'yuv420p', '-crf', '17', '-preset', 'slow',
        '-map_metadata', '-1', '-movflags', '+faststart', mp4]);
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', mp4, '-vf',
        `select='not(mod(n\\,15))',scale=270:480,tile=4x${Math.ceil(meta.duration * 2 / 4)}`, '-frames:v', '1', path.join(out, `${name}-contact.png`)]);
      if (!has('keep-frames')) fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  await browser.close();
  console.log(JSON.stringify({ name, duration: meta.duration, poster: meta.poster, unsafeFrames: unsafe.length, unsafe: unsafe.slice(0, 12), errors, aborted }, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
