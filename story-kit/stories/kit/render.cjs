#!/usr/bin/env node
// Renders one story page (1080x1920, CSS animations only) to:
//   <out>/<name>.mp4         H.264 video, 30 fps, every animation seeked frame by frame
//   <out>/<name>.png         the poster (static story) at data-poster seconds
//   <out>/<name>-contact.png a 4-column sheet of frames every 0.5 s (needs ffmpeg)
// Usage: node render.cjs <story.html> <outdir> [--name n] [--fps 30] [--duration s]
//        [--poster s] [--no-video] [--guides]
// Env: PW (path to the playwright package), CHROME (browser executable).
const path = require('path');
const fs = require('fs');
const { execFileSync, spawnSync } = require('child_process');
const { chromium } = require(process.env.PW || 'playwright');

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const has = (k) => argv.includes('--' + k);
const html = path.resolve(argv[0]);
const out = path.resolve(argv[1]);
const name = opt('name', path.basename(path.dirname(html)));
const fps = Number(opt('fps', 30));

function which(cmd) { return spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0; }

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('requestfailed', (r) => errors.push('request failed: ' + r.url()));
  await page.goto('file://' + html + (has('guides') ? '?guides' : ''));
  await page.evaluate(() => { if (location.search.includes('guides')) document.documentElement.classList.add('guides'); });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  const meta = await page.evaluate(() => ({
    duration: Number(document.documentElement.dataset.duration || 8),
    poster: document.documentElement.dataset.poster,
    fonts: ['400', '500', '700'].map((w) => document.fonts.check(`${w} 40px IRANSans`)),
  }));
  const duration = Number(opt('duration', meta.duration));
  const posterAt = Number(opt('poster', meta.poster ?? duration - 0.4));
  if (!meta.fonts.every(Boolean)) errors.push('IRANSans not loaded: ' + JSON.stringify(meta.fonts));

  const seek = (t) => page.evaluate((ms) => {
    for (const a of document.getAnimations()) { a.pause(); a.currentTime = ms; }
  }, t * 1000);

  // Poster and the safe-area check ([data-safe] elements must sit between 250 and 1580).
  // Seek twice with a pause between: right after a long jump, desktop Chrome can paint one stale
  // compositor tile (seen on the Mac: a 1 px line under the logo in the poster only).
  await seek(posterAt);
  await page.waitForTimeout(200);
  await seek(posterAt);
  await page.screenshot({ path: path.join(out, `${name}.png`) });
  const unsafe = await page.evaluate(() => [...document.querySelectorAll('[data-safe]')].map((el) => {
    const r = el.getBoundingClientRect();
    return (r.top < 250 || r.bottom > 1920 - 340 || r.left < 0 || r.right > 1080)
      ? `${el.dataset.safe || el.className}: top ${Math.round(r.top)} bottom ${Math.round(r.bottom)} left ${Math.round(r.left)} right ${Math.round(r.right)}` : null;
  }).filter(Boolean));
  const overflow = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && (r.right > 1080.5 || r.left < -0.5) && getComputedStyle(el).position !== 'absolute' && !el.closest('[data-bleed]');
  }).slice(0, 5).map((el) => `${el.tagName.toLowerCase()}.${el.className}`));

  if (!has('no-video')) {
    const dir = fs.mkdtempSync(path.join(out, `.frames-${name}-`));
    const total = Math.round(duration * fps);
    for (let i = 0; i < total; i++) {
      await seek(i / fps);
      await page.screenshot({ path: path.join(dir, `f${String(i).padStart(5, '0')}.png`) });
    }
    const mp4 = path.join(out, `${name}.mp4`);
    if (which('ffmpeg')) {
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(dir, 'f%05d.png'),
        '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.2', '-pix_fmt', 'yuv420p', '-crf', '17', '-preset', 'slow',
        '-movflags', '+faststart', mp4]);
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', mp4, '-vf',
        `select='not(mod(n\\,${Math.round(fps / 2)}))',scale=270:480,tile=4x${Math.ceil(duration * 2 / 4)}`,
        '-frames:v', '1', path.join(out, `${name}-contact.png`)]);
    } else {
      execFileSync('swift', [path.join(__dirname, 'encode.swift'), dir, mp4, String(fps)], { stdio: 'inherit' });
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await browser.close();
  console.log(JSON.stringify({ name, duration, posterAt, unsafe, overflow, errors }, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
