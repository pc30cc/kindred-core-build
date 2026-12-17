const path = require('path'); const fs = require('fs');
const { chromium } = require('/home/user/kindred-core-build/node_modules/playwright');
const DIR = path.resolve(__dirname, '..');
(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', args: ['--host-resolver-rules=MAP * ~NOTFOUND'] });
  const page = await browser.newPage({ viewport: { width: 1640, height: 984 } });
  await page.route('**/*', (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p === '/p.html') return r.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0;background:#fff;display:flex;gap:4px"><script src="/scene.js"></script></body>' });
    return r.fulfill({ contentType: p.endsWith('.svg') ? 'image/svg+xml' : 'application/javascript', body: fs.readFileSync(path.join(DIR, p)) });
  });
  await page.goto('https://x.example/p.html');
  await page.waitForFunction(() => window.__f3scene && window.__f3scene.ready());
  const vs = (process.argv[2] || '0.2,0.7,2.4,3.9,5.2,6.4').split(',').map(Number);
  await page.evaluate((vs) => {
    for (const v of vs) {
      window.__f3scene.draw(100 + v - (window.__b = window.__b ?? 100) + 0); // begin is 100 on first call
      const c = document.createElement('canvas'); c.width = 960; c.height = 1280;
      c.getContext('2d').drawImage(window.__f3scene.canvas, 0, 0);
      c.style.cssText = 'width:' + (1640 / vs.length - 4) + 'px;height:auto;transform:scaleX(-1)';
      document.body.appendChild(c);
    }
  }, vs);
  await page.screenshot({ path: path.join(__dirname, 'scene.png') });
  await browser.close();
})();
