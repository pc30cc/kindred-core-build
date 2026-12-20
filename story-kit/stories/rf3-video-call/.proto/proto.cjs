// Prototype: is a canvas.captureStream(0) track shown deterministically in a <video> under page.clock?
const path = require('path');
const fs = require('fs');
const { chromium } = require('/home/user/kindred-core-build/node_modules/playwright');
const OUT = __dirname;
const html = `<!doctype html><html><body style="margin:0;background:#fff">
<video id="v" autoplay playsinline style="width:400px;height:480px;object-fit:cover;transform:scaleX(-1);background:#000"></video>
<script>
  var c = document.createElement('canvas'); c.width = 960; c.height = 1280;
  var g = c.getContext('2d');
  var s = c.captureStream(0); var tr = s.getVideoTracks()[0];
  window.__presented = 0;
  var v = document.getElementById('v');
  function loop(now, meta) { window.__presented = meta.presentedFrames; window.__meta = { w: meta.width, h: meta.height }; v.requestVideoFrameCallback(loop); }
  v.requestVideoFrameCallback(loop);
  window.draw = function (n) {
    g.fillStyle = 'hsl(' + (n * 37 % 360) + ',70%,60%)'; g.fillRect(0, 0, 960, 1280);
    g.fillStyle = '#000'; g.font = 'bold 400px sans-serif'; g.fillText(String(n), 100, 700);
    tr.requestFrame();
  };
  window.attach = function () { v.srcObject = new MediaStream([tr]); return v.play().then(function(){return 'ok'}, function (e) { return 'play failed: ' + e.message; }); };
</script></body></html>`;
(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 420, height: 500 } });
  await page.route('**/*', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: html }));
  await page.clock.install({ time: '2026-12-16T10:41:00Z' });
  console.log('goto'); await page.goto('https://proto.example/', { waitUntil: 'domcontentloaded' });
  await page.clock.pauseAt(Date.parse('2026-12-16T10:41:05Z'));
  console.log('loaded'); console.log(await Promise.race([page.evaluate(() => window.attach()), new Promise(r => setTimeout(() => r('play timeout'), 3000))]));
  const results = [];
  for (let n = 1; n <= 12; n++) {
    await page.clock.runFor(33);
    const before = await page.evaluate(() => window.__presented);
    await page.evaluate((n) => window.draw(n), n);
    const t0 = Date.now();
    let after = before;
    while (Date.now() - t0 < 2000) { after = await page.evaluate(() => window.__presented); if (after > before) break; await new Promise((r) => setTimeout(r, 4)); }
    const waited = Date.now() - t0;
    await page.screenshot({ path: path.join(OUT, `p${n}.png`) });
    results.push({ n, before, after, waited, meta: await page.evaluate(() => window.__meta) });
  }
  console.log(JSON.stringify(results));
  await browser.close();
})();
