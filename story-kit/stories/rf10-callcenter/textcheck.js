/* f10-callcenter: the per-frame safe-area check (f7-help's, for the call widget's shadow root). */
(function () {
  window.__textCheck = function () {
    const out = [];
    const cv = window.__tcv || (window.__tcv = document.createElement('canvas').getContext('2d'));
    const vis = (el) => {
      // opacity and visibility up the tree (into the host for the shadow root); the clip boxes
      let op = 1, clip = { l: -1e9, t: -1e9, r: 1e9, b: 1e9 }, e = el;
      const cs0 = getComputedStyle(el);
      if (cs0.visibility === 'hidden') return null;
      while (e) {
        const cs = getComputedStyle(e);
        if (cs.display === 'none') return null;
        op *= parseFloat(cs.opacity);
        if (e !== el && /(hidden|clip|auto|scroll)/.test(cs.overflow + cs.overflowX + cs.overflowY)) {
          const r = e.getBoundingClientRect();
          clip = { l: Math.max(clip.l, r.left), t: Math.max(clip.t, r.top), r: Math.min(clip.r, r.right), b: Math.min(clip.b, r.bottom) };
        }
        e = e.parentElement || (e.getRootNode && e.getRootNode().host) || null;
      }
      return op > 0.04 ? clip : null;
    };
    const scan = (root) => {
      const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = tw.nextNode())) {
        if (!n.nodeValue.trim()) continue;
        const el = n.parentElement;
        if (!el || /^(SCRIPT|STYLE|TITLE)$/.test(el.tagName)) continue;
        if (el.closest('.ccw-live')) continue;   // the screen readers' live region (visually hidden)
        const clip = vis(el);
        if (!clip) continue;
        const r = document.createRange(); r.selectNodeContents(n);
        for (const b of r.getClientRects()) {
          const x0 = Math.max(b.left, clip.l, 0), x1 = Math.min(b.right, clip.r, 1080), y0 = Math.max(b.top, clip.t, 0), y1 = Math.min(b.bottom, clip.b, 1920);
          if (x1 - x0 < 1 || y1 - y0 < 1) continue;   // clipped away or off screen
          // the ink, not the font's box: the text's own ascent and descent (canvas metrics),
          // placed on the font box the range reports (its scale includes zoom and camera)
          const cs = getComputedStyle(el);
          cv.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
          const mt = cv.measureText(n.nodeValue.trim());
          const fb = mt.fontBoundingBoxAscent + mt.fontBoundingBoxDescent;
          const k = (b.bottom - b.top) / (fb || 1);
          const it = b.top + (mt.fontBoundingBoxAscent - mt.actualBoundingBoxAscent) * k;
          const ib = b.top + (mt.fontBoundingBoxAscent + mt.actualBoundingBoxDescent) * k;
          const iy0 = Math.max(it, clip.t), iy1 = Math.min(ib, clip.b);
          if (iy1 - iy0 < 1) continue;
          if (iy0 < (window.__safeTop || 250) || iy1 > 1580 || x0 < 72 || x1 > 1008) out.push({ text: n.nodeValue.trim().slice(0, 40), x0, x1, y0: iy0, y1: iy1 });
        }
      }
    };
    scan(document.body);
    const sr = document.querySelector('#call-center-widget-host') && document.querySelector('#call-center-widget-host').shadowRoot;
    if (sr) scan(sr);
    // the inputs' values and placeholders are not text nodes
    for (const f of [...document.querySelectorAll('input'), ...(sr ? sr.querySelectorAll('input') : [])]) {
      if (!vis(f)) continue;
      const b = f.getBoundingClientRect();
      if (b.width < 1 || !(f.value || f.placeholder)) continue;
      if (b.top < 250 || b.bottom > 1580 || b.left < 72 || b.right > 1008) out.push({ text: 'input:' + (f.value || f.placeholder).slice(0, 30), x0: b.left, x1: b.right, y0: b.top, y1: b.bottom });
    }
    return out;
  };
})();
