#!/usr/bin/env node
// Builds out/s9-highlights/s9-highlights-preview.png: the five covers cropped to the
// circle Instagram shows (about 820 px of the 1080 px width, centred on the story's
// middle), large, then at profile size on a light and a dark profile, with the names
// Instagram writes under them. Run from the stories dir: node s9-highlights/preview.cjs
const path = require('path');
const fs = require('fs');
const { chromium } = require(process.env.PW || 'playwright');

const root = path.resolve(__dirname, '..');
// Optional args (for trying variants): <dir with s9-highlight-N.png> <output png>
const srcDir = path.resolve(process.argv[2] || path.join(root, 'out', 's9-highlights'));
const outFile = path.resolve(process.argv[3] || path.join(root, 'out', 's9-highlights', 's9-highlights-preview.png'));
const names = ['امکانات', 'قیمت‌ها', 'آموزش نصب', 'نظر مشتریان', 'پشتیبانی'];
const CROP = 820;

const circle = (n, d) => {
  const w = (d * 1080) / CROP;
  const h = (d * 1920) / CROP;
  return `<span class="c" style="width:${d}px;height:${d}px;background-image:url('file://${path.join(srcDir, `s9-highlight-${n}.png`)}');background-size:${w}px ${h}px"></span>`;
};
const row = (d, cls) => `<div class="row ${cls}">${names.map((nm, i) =>
  `<figure><span class="ig">${circle(i + 1, d)}</span><figcaption>${nm}</figcaption></figure>`).join('')}</div>`;

const html = `<!doctype html><html lang="fa"><head><meta charset="utf-8">
<link rel="stylesheet" href="../kit/kit.css">
<style>
  html, body { width: 1840px; height: 1320px; }
  body { background: #F4F6F8; color: #12141F; padding: 64px 72px; }
  h1 { font: 700 34px IRANSans; margin-bottom: 8px; }
  p { font: 400 24px IRANSans; color: #6B7280; margin-bottom: 44px; }
  .row { display: flex; justify-content: space-between; direction: rtl; }
  figure { display: flex; flex-direction: column; align-items: center; gap: 18px; }
  .c { display: block; border-radius: 50%; background-position: center; background-repeat: no-repeat; }
  .big figcaption { font: 500 28px IRANSans; }
  .big .c { box-shadow: 0 0 0 1px rgba(18,20,31,.10), 0 18px 40px rgba(18,20,31,.10); }
  .strip { display: flex; flex-direction: column; gap: 28px; margin-top: 56px; }
  .ph { flex: 1; border-radius: 28px; padding: 36px 40px 30px; }
  .ph.light { background: #fff; box-shadow: 0 0 0 1px rgba(18,20,31,.08); }
  .ph.dark { background: #000; color: #F5F5F5; }
  .ph .row { justify-content: center; gap: 72px; }
  .ph figure { gap: 10px; }
  .ph .ig { padding: 5px; border-radius: 50%; box-shadow: inset 0 0 0 2px #DBDBDB; }
  .ph.dark .ig { box-shadow: inset 0 0 0 2px #363636; }
  .ph figcaption { font: 400 22px IRANSans; }
  .ph .lbl { font: 400 20px IRANSans; color: #8E8E8E; margin-bottom: 22px; }
</style></head><body>
<h1>کاورهای هایلایت وب‌یار</h1>
<p>برش دایره‌ای اینستاگرام (حدود ۸۲۰ پیکسل از وسط استوری)، بزرگ و در اندازه‌ی پروفایل</p>
${row(300, 'big')}
<div class="strip">
  <div class="ph light"><div class="lbl">پروفایل روشن</div>${row(128, '')}</div>
  <div class="ph dark"><div class="lbl">پروفایل تیره</div>${row(128, '')}</div>
</div>
</body></html>`;

(async () => {
  const file = path.join(__dirname, '.preview.html');
  fs.writeFileSync(file, html);
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1840, height: 1320 }, deviceScaleFactor: 1 });
  await page.goto('file://' + file);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: outFile });
  await browser.close();
  fs.rmSync(file, { force: true });
  console.log(outFile);
})().catch((e) => { console.error(e); process.exit(1); });
