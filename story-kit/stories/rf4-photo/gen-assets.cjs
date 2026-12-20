#!/usr/bin/env node
// rf4-photo (the RESPOK edition of f4-photo): the illustrations the story uses, drawn as SVG and rasterised here
// (offline: setContent, every request aborted, no host resolves).
//   photo-sneaker.jpg  the visitor's photo (the file fed to the widget's real input)
//   photo-pair42.jpg   the team's photo back (the pair in size 42 on its box)
// Both are JPEGs (quality 88), as a phone's camera writes its photos.
//   tile-*.svg         the other pictures in the stage-drawn photo picker
//   shoe-hero.svg      the website's own product (the page behind the widget): the same model
// Usage: node rf4-photo/gen-assets.cjs (RESPOK: the team's box in Ink, its label in Latin digits, Figtree)
const path = require('path');
const fs = require('fs');
const REPO = process.env.REPO || '/home/user/kindred-core-build';
const PW = process.env.PW || (fs.existsSync(path.join(REPO, 'node_modules/playwright')) ? path.join(REPO, 'node_modules/playwright') : 'playwright');
const { chromium } = require(PW);
const DIR = __dirname;
const FONT = path.join(DIR, '..', 'kit', 'fonts', 'figtree-latin.woff2');

/** A low-top sneaker, toe to the left, in a 900x420 box (sole on y≈400). */
function shoe(c, id = 's') {
  // c: { upper, panel, toe, sole, outsole, lace, collar, tab, line, stay }
  const UP = 'M54 300 C48 252 92 220 160 212 C232 204 282 186 334 160 L556 74 C576 66 596 70 606 86 C626 100 652 112 690 108 C734 104 760 72 800 74 C832 76 850 140 848 300 Z';
  return `
  <g>
    <defs>
      <clipPath id="${id}-up"><path d="${UP}"/></clipPath>
      <linearGradient id="${id}-shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#0B1A2A" stop-opacity=".10"/></linearGradient>
      <linearGradient id="${id}-mid" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.sole}"/><stop offset=".55" stop-color="${c.sole}"/><stop offset="1" stop-color="${c.sole2 || '#E2E6EA'}"/></linearGradient>
    </defs>
    <!-- tongue, behind the upper -->
    <path d="M532 96 C530 58 548 32 580 30 C606 28 620 44 622 70 L626 112 Z" fill="${c.upper}"/>
    <path d="M532 96 C530 58 548 32 580 30 C606 28 620 44 622 70" fill="none" stroke="${c.line}" stroke-opacity=".28" stroke-width="5"/>
    <path d="M560 40 C562 22 590 18 598 36" fill="none" stroke="${c.tab}" stroke-width="10" stroke-linecap="round"/>
    <!-- upper -->
    <path d="${UP}" fill="${c.upper}"/>
    <g clip-path="url(#${id}-up)">
      <!-- toe cap -->
      <path d="M30 320 L30 206 C110 200 178 216 226 252 C252 272 262 298 262 320 Z" fill="${c.toe}"/>
      <path d="M226 252 C252 272 262 298 262 320" fill="none" stroke="${c.line}" stroke-width="3" stroke-dasharray="9 8" stroke-linecap="round" opacity=".35"/>
      <!-- side panel: one broad curve from the midfoot to the heel -->
      <path d="M286 320 C360 240 486 196 640 180 C730 172 800 182 870 206 L870 320 Z" fill="${c.panel}"/>
      <path d="M304 302 C378 232 500 200 640 194 C724 190 790 198 860 220" fill="none" stroke="#fff" stroke-width="4" stroke-dasharray="11 9" stroke-linecap="round" opacity=".7"/>
      <!-- heel counter -->
      <path d="M736 320 C734 238 758 168 812 112 L880 112 L880 320 Z" fill="${c.collar}"/>
      <!-- the eyestay along the throat -->
      <path d="M322 186 L562 94" stroke="${c.stay}" stroke-width="42" stroke-linecap="round"/>
      <!-- a soft shade towards the sole -->
      <rect x="0" y="150" width="900" height="170" fill="url(#${id}-shade)"/>
    </g>
    <!-- collar lining -->
    <path d="M606 86 C626 100 652 112 690 108 C734 104 760 72 800 74" fill="none" stroke="${c.collar}" stroke-width="9" stroke-linecap="round"/>
    <!-- laces across the eyestay -->
    <g stroke="${c.lace}" stroke-width="10" stroke-linecap="round">
      <path d="M352 196 L380 150"/><path d="M398 178 L426 132"/><path d="M444 160 L472 114"/><path d="M490 142 L518 96"/>
    </g>
    <g fill="${c.lace}"><circle cx="340" cy="176" r="5.5"/><circle cx="386" cy="158" r="5.5"/><circle cx="432" cy="140" r="5.5"/><circle cx="478" cy="122" r="5.5"/><circle cx="524" cy="104" r="5.5"/></g>
    <!-- heel pull loop -->
    <path d="M812 78 C840 70 858 96 852 130" fill="none" stroke="${c.tab}" stroke-width="12" stroke-linecap="round"/>
    <!-- midsole, with the toe's spring -->
    <path d="M58 292 L852 292 C866 292 872 304 870 316 L866 342 C864 354 854 362 840 362 L118 362 C82 362 56 350 46 332 C40 318 44 300 58 292 Z" fill="url(#${id}-mid)"/>
    <path d="M58 292 L852 292 C866 292 872 304 870 316 L866 342 C864 354 854 362 840 362 L118 362 C82 362 56 350 46 332 C40 318 44 300 58 292 Z" fill="none" stroke="${c.line}" stroke-opacity=".10" stroke-width="3"/>
    <path d="M90 322 C300 318 560 316 856 318" stroke="${c.line}" stroke-width="3" opacity=".16" fill="none"/>
    <!-- outsole -->
    <path d="M100 356 L844 356 C860 356 866 366 862 376 C856 388 844 392 830 392 L126 392 C100 392 84 382 80 370 C78 362 88 356 100 356 Z" fill="${c.outsole}"/>
  </g>`;
}

const CORAL = { upper: '#FFFFFF', panel: '#FF6B4A', toe: '#F1F3F5', sole: '#FFFFFF', outsole: '#2B3350', lace: '#FFFFFF', collar: '#2B3350', tab: '#FF6B4A', line: '#2B3350', stay: '#2B3350' };
const CORAL_LACE = CORAL;

function photoSneaker() {
  // 1200x900: the widget crops it to a square (the composer's thumb) and to
  // 224:132 (the bubble), both around the centre; the shoe sits in both.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900" viewBox="0 0 1200 900">
    <defs>
      <radialGradient id="bg" cx="50%" cy="42%" r="70%"><stop offset="0" stop-color="#FFF3EA"/><stop offset=".6" stop-color="#FFE4D3"/><stop offset="1" stop-color="#FBD3BD"/></radialGradient>
      <radialGradient id="spot" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#FFFFFF" stop-opacity=".85"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></radialGradient>
      <radialGradient id="sh" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#8A3B22" stop-opacity=".30"/><stop offset="1" stop-color="#8A3B22" stop-opacity="0"/></radialGradient>
    </defs>
    <rect width="1200" height="900" fill="url(#bg)"/>
    <circle cx="600" cy="400" r="380" fill="url(#spot)"/>
    <!-- a podium -->
    <ellipse cx="600" cy="646" rx="430" ry="64" fill="#F7C6AC"/>
    <ellipse cx="600" cy="630" rx="430" ry="64" fill="#FFDCC7"/>
    <ellipse cx="600" cy="622" rx="400" ry="40" fill="url(#sh)"/>
    <g transform="translate(152 222)">${shoe(CORAL_LACE, 'a')}</g>
  </svg>`;
}

function photoPair42() {
  // The team's photo: the same model in size 42, in front of its box with the size label.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900" viewBox="0 0 1200 900">
    <defs>
      <style>@font-face{font-family:IS;src:url(data:font/woff2;base64,${fs.readFileSync(FONT).toString('base64')}) format('woff2');}</style>
      <linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F4F3F8"/><stop offset="1" stop-color="#E7E5F0"/></linearGradient>
      <linearGradient id="box" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2E2A55"/><stop offset="1" stop-color="#16142B"/></linearGradient>
      <linearGradient id="lid" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3D3870"/><stop offset="1" stop-color="#2A2650"/></linearGradient>
      <radialGradient id="sh" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#16142B" stop-opacity=".28"/><stop offset="1" stop-color="#16142B" stop-opacity="0"/></radialGradient>
    </defs>
    <rect width="1200" height="900" fill="url(#wall)"/>
    <!-- lifted by 90 so the sole clears the widget's own caption strip over the bubble's lower edge -->
    <g transform="translate(0 -90)">
    <rect y="676" width="1200" height="320" fill="#DAD8E7"/>
    <!-- the box, behind -->
    <ellipse cx="760" cy="684" rx="300" ry="26" fill="url(#sh)"/>
    <rect x="500" y="330" width="520" height="350" rx="18" fill="url(#box)"/>
    <rect x="484" y="300" width="552" height="74" rx="16" fill="url(#lid)"/>
    <rect x="484" y="358" width="552" height="16" fill="#0E0C1F" opacity=".35"/>
    <!-- its size label -->
    <rect x="800" y="414" width="184" height="118" rx="16" fill="#FFFFFF"/>
    <text x="892" y="500" text-anchor="middle" font-family="IS" font-weight="800" font-size="84" fill="#16142B">42</text>
    <g fill="#FFFFFF" opacity=".5"><rect x="548" y="430" width="200" height="18" rx="9"/><rect x="548" y="466" width="140" height="18" rx="9"/></g>
    <!-- the shoe, in front -->
    <ellipse cx="470" cy="742" rx="360" ry="30" fill="url(#sh)"/>
    <g transform="translate(92 352) scale(.86)">${shoe(CORAL_LACE, 'c')}</g>
    </g>
  </svg>`;
}

/** The website's own product (the page's hero): the very model and colours the
    visitor photographs (CORAL), so "Do you have this one in size 42?" reads at once. */
function shoeHero() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 420">${shoe(CORAL, 'h')}</svg>`;
}

// The picker's other pictures (square, flat illustrations; stage only)
function tileHigh() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="#E9ECFB"/><circle cx="200" cy="190" r="150" fill="#F4F5FE"/>
    <ellipse cx="200" cy="300" rx="150" ry="16" fill="#3B3F8C" opacity=".14"/>
    <g transform="translate(28 120) scale(.38)">${shoe({ upper: '#2E3A78', panel: '#FFFFFF', toe: '#27306A', sole: '#FFFFFF', outsole: '#F2B630', lace: '#FFFFFF', collar: '#F2B630', tab: '#FFFFFF', line: '#FFFFFF', stay: '#F2B630' }, 't1')}</g></svg>`;
}
function tileMug() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="#F6EDE2"/><circle cx="200" cy="200" r="140" fill="#FBF5EE"/>
    <ellipse cx="200" cy="300" rx="110" ry="14" fill="#7A4B2A" opacity=".16"/>
    <path d="M262 170 a42 42 0 0 1 0 84" fill="none" stroke="#E07A4E" stroke-width="20"/>
    <rect x="128" y="140" width="140" height="160" rx="26" fill="#E07A4E"/>
    <rect x="128" y="140" width="140" height="26" rx="13" fill="#F09A72"/>
    <path d="M170 116 c-10 -14 10 -22 0 -40 M206 116 c-10 -14 10 -22 0 -40" fill="none" stroke="#C9B6A3" stroke-width="8" stroke-linecap="round"/></svg>`;
}
function tilePlant() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="#E3F5EC"/><circle cx="200" cy="190" r="140" fill="#F1FBF6"/>
    <ellipse cx="200" cy="318" rx="96" ry="12" fill="#1E5A3E" opacity=".16"/>
    <path d="M200 210 C196 150 150 120 110 128 C120 170 160 200 200 210 Z" fill="#3FB47E"/>
    <path d="M202 214 C206 140 250 104 296 108 C290 160 248 200 202 214 Z" fill="#2E9A68"/>
    <path d="M200 220 C198 170 210 120 236 84 C252 130 236 190 200 220 Z" fill="#58C995"/>
    <path d="M150 216 L250 216 L236 310 Q234 318 226 318 L174 318 Q166 318 164 310 Z" fill="#F2F4F6"/>
    <rect x="144" y="206" width="112" height="22" rx="8" fill="#FFFFFF"/></svg>`;
}
function tileHills() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE8C7"/><stop offset="1" stop-color="#FFD0B0"/></linearGradient></defs>
    <rect width="400" height="400" fill="url(#sky)"/><circle cx="268" cy="150" r="54" fill="#FFF6E6"/>
    <path d="M0 270 C80 210 150 220 220 260 C280 230 340 220 400 246 L400 400 L0 400 Z" fill="#B9B5DD"/>
    <path d="M0 316 C90 280 170 290 250 320 C310 300 360 296 400 306 L400 400 L0 400 Z" fill="#8D88C2"/></svg>`;
}
function tileRunner() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="#EAF2F6"/><circle cx="200" cy="190" r="150" fill="#F5F9FB"/>
    <ellipse cx="200" cy="300" rx="150" ry="16" fill="#123" opacity=".12"/>
    <g transform="translate(28 128) scale(.38)">${shoe({ upper: '#FFFFFF', panel: '#5C6BF0', toe: '#EEF0FB', sole: '#FFFFFF', outsole: '#1B1F3B', lace: '#F3F4FA', collar: '#1B1F3B', tab: '#5C6BF0', line: '#1B1F3B', stay: '#1B1F3B' }, 't2')}</g></svg>`;
}

(async () => {
  const exe = (() => {
    for (const root of ['/opt/pw-browsers', '/opt/ms-playwright']) {
      if (!fs.existsSync(root)) continue;
      for (const d of fs.readdirSync(root).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
        const c = path.join(root, d, 'chrome-linux64', 'chrome');
        if (fs.existsSync(c)) return c;
      }
    }
    return undefined;
  })();
  const browser = await chromium.launch({ executablePath: exe, args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9'] });
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
  await page.route('**/*', (r) => r.abort());
  for (const [name, svg] of [['photo-sneaker.jpg', photoSneaker()], ['photo-pair42.jpg', photoPair42()]]) {
    await page.setContent(`<!doctype html><html><body style="margin:0;background:#fff">${svg}</body></html>`);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(DIR, name), type: 'jpeg', quality: 88, clip: { x: 0, y: 0, width: 1200, height: 900 } });
  }
  await browser.close();
  fs.writeFileSync(path.join(DIR, 'shoe-hero.svg'), shoeHero());
  fs.writeFileSync(path.join(DIR, 'tile-high.svg'), tileHigh());
  fs.writeFileSync(path.join(DIR, 'tile-mug.svg'), tileMug());
  fs.writeFileSync(path.join(DIR, 'tile-plant.svg'), tilePlant());
  fs.writeFileSync(path.join(DIR, 'tile-hills.svg'), tileHills());
  fs.writeFileSync(path.join(DIR, 'tile-runner.svg'), tileRunner());
  for (const f of ['photo-sneaker.jpg', 'photo-pair42.jpg']) console.log(f, fs.statSync(path.join(DIR, f)).size, 'bytes');
})().catch((e) => { console.error(e); process.exit(1); });
