#!/usr/bin/env node
/**
 * Draws the WordPress.org directory art of the live chat plugin, both brands:
 * banners (1544x500, 772x250; WebYar's also right to left, in Persian) and
 * icons (256, 128). Written to `.wordpress-org/` beside each edition's files,
 * which go to the directory's `assets/` and never into the package.
 *
 * Run by hand after a change (needs Playwright's Chromium):
 *   node scripts/build-live-chat-plugin-art.mjs
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = createRequire(import.meta.url)('playwright');
const data = (file, type) => `data:${type};base64,${readFileSync(join(ROOT, file)).toString('base64')}`;
const face = (family, weight, file) => `@font-face{font-family:${family};font-weight:${weight};src:url(${data(`public/widget/fonts/${file}`, 'font/woff2')})}`;

const EDITIONS = [
  {
    out: 'plugins/webyar-live-chat/.wordpress-org',
    icon: 'public/brand/webyar/icon-512.png',
    fonts: face('IRANSansArt', 400, 'iransans-400.woff2') + face('IRANSansArt', 700, 'iransans-700.woff2') + face('InterArt', 500, 'inter-500-latin.woff2'),
    ground: 'radial-gradient(90% 170% at 80% 0%,#16c7a8 0%,#0b7d6c 45%,#07443b 100%)',
    main: '#0b7d6c', soft: '#e6f6f2', launcher: '#ffc83d', onLauncher: '#07443b', muted: '#d5f3ec',
    banners: [
      { suffix: '', dir: 'ltr', font: 'InterArt', name: 'WebYar', title: 'Live chat for your<br>WordPress site', line: 'Connect once. Answer every visitor.', store: 'Your store', texts: ['Hello! How can we help?', 'Do you ship to my city?', 'Yes, in two days.'] },
      { suffix: '-rtl', dir: 'rtl', font: 'IRANSansArt', name: 'وب‌یار', title: 'گفتگوی آنلاین<br>برای سایت وردپرسی شما', line: 'یک بار وصل کنید، به همهٔ بازدیدکننده‌ها پاسخ دهید.', store: 'فروشگاه شما', texts: ['سلام! چه کمکی از ما برمی‌آید؟', 'به شهر من هم ارسال دارید؟', 'بله، دو روزه می‌رسد.'] },
    ],
  },
  {
    out: 'plugins/editions/respok/live-chat-wordpress-org',
    icon: 'public/brand/intl/android-chrome-512x512.png',
    fonts: `${face('FigtreeArt', '300 900', 'figtree-latin.woff2')}`,
    ground: 'radial-gradient(70% 150% at 84% 0%,#3a3568 0%,#16142b 62%)',
    main: '#16142b', soft: '#f3f1ea', launcher: '#ff5a3c', onLauncher: '#fff', muted: '#cfcce2',
    banners: [
      { suffix: '', dir: 'ltr', font: 'FigtreeArt', name: 'RESPOK', title: 'Live chat for your<br>WordPress site', line: 'Connect once. Answer every visitor.', store: 'Your store', texts: ['Hello! How can we help?', 'Do you ship to my city?', 'Yes, in two days.'] },
    ],
  },
];

const banner = (e, b) => `<!doctype html><html dir="${b.dir}"><meta charset="utf-8"><style>${e.fonts}
*{box-sizing:border-box;margin:0}body{width:772px;height:250px;overflow:hidden;position:relative;background:${e.ground};color:#fff;font-family:${b.font},sans-serif}
.t{position:absolute;inset-inline-start:44px;top:0;height:250px;display:flex;flex-direction:column;justify-content:center}
.n{display:flex;align-items:center;gap:10px;font-size:16px;font-weight:700}.n img{width:36px;height:36px;border-radius:10px;box-shadow:0 0 0 1px #ffffff40}
h1{margin:18px 0 10px;font-size:${b.dir === 'rtl' ? 26 : 32}px;line-height:${b.dir === 'rtl' ? 1.55 : 1.18};letter-spacing:${b.dir === 'rtl' ? 0 : '-.02em'};font-weight:700}
.l{font-size:14.5px;color:${e.muted}}
.s{position:absolute;inset-inline-end:44px;top:34px;width:322px;height:240px;border-radius:12px 12px 0 0;background:#fff;box-shadow:0 20px 50px -14px #0009;overflow:hidden}
.s div{height:26px;background:#f0f1f3;display:flex;gap:5px;align-items:center;padding:0 11px}.s div i{width:7px;height:7px;border-radius:9px;background:#ccd0d5}
.s p{height:9px;margin:9px 16px 0;width:36%;border-radius:5px;background:#eceef0}.s p+p{width:27%}.s .h{height:14px;width:32%;margin-top:18px;background:#dfe2e6}
.s b{position:absolute;inset-inline-start:16px;top:106px;width:104px;height:84px;border-radius:9px;background:${e.soft}}
.c{position:absolute;inset-inline-end:62px;top:52px;width:184px;border-radius:14px;background:#fff;color:#1d2327;box-shadow:0 14px 34px -10px #0008;overflow:hidden;font-size:11px;padding-bottom:11px}
.c header{display:flex;gap:7px;align-items:center;background:${e.main};color:#fff;padding:8px 10px;font-weight:700}.c header img{width:20px;height:20px;border-radius:6px;box-shadow:0 0 0 1px #ffffff55}
.c p{width:fit-content;max-width:86%;margin:7px 9px 0;padding:6px 9px;border-radius:11px;line-height:1.5;background:#f0f1f3;border-end-start-radius:3px}
.c p.o{margin-inline-start:auto;background:${e.main};color:#fff;border-radius:11px;border-end-end-radius:3px}
.f{position:absolute;inset-inline-end:62px;top:196px;width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:${e.launcher};color:${e.onLauncher};box-shadow:0 8px 18px -6px #000a}
</style><div class="t"><div class="n"><img src="${data(e.icon, 'image/png')}">${b.name}</div><h1>${b.title}</h1><div class="l">${b.line}</div></div>
<div class="s"><div><i></i><i></i><i></i></div><p class="h"></p><p></p><p></p><b></b></div>
<div class="c"><header><img src="${data(e.icon, 'image/png')}">${b.store}</header><p>${b.texts[0]}</p><p class="o">${b.texts[1]}</p><p>${b.texts[2]}</p></div>
<div class="f"><svg viewBox="0 0 24 24" width="21" height="21"><path fill="currentColor" d="M12 3c5 0 9 3.4 9 7.7s-4 7.7-9 7.7c-.9 0-1.8-.1-2.6-.3L5 20.6l.7-3.7C4 15.4 3 13.2 3 10.7 3 6.4 7 3 12 3Z"/></svg></div></html>`;

const browser = await chromium.launch();
for (const e of EDITIONS) {
  const out = join(ROOT, e.out);
  mkdirSync(out, { recursive: true });
  const shot = async (html, width, height, scale, file) => {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(out, file), omitBackground: true });
    await page.close();
  };
  for (const b of e.banners) {
    await shot(banner(e, b), 772, 250, 2, `banner-1544x500${b.suffix}.png`);
    await shot(banner(e, b), 772, 250, 1, `banner-772x250${b.suffix}.png`);
  }
  for (const size of [256, 128]) {
    await shot(`<body style="margin:0"><img src="${data(e.icon, 'image/png')}" style="display:block;width:${size}px">`, size, size, 1, `icon-${size}x${size}.png`);
  }
}
await browser.close();
