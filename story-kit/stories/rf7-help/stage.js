/* rf7-help stage (f7-help's, the same file but for the lockup's measure): the camera (one transform on .story and the widget), the opening's big field,
   the marker strokes, the field's caret and the mouse cursor, drawn per frame.
   capture.cjs calls __stage.setup(plan) once (geometry measured on the real
   launcher and panel, and the timeline), then __stage.frame(t) before every
   screenshot; frame() returns where the cursor's tip is, so the real mouse
   (page.mouse) follows the drawn arrow and the widget gets real hover and
   clicks. No timers here: everything is a pure function of t. */
(function () {
  'use strict';
  var plan = null;
  var cur = document.querySelector('.cursor');
  var rip = document.querySelector('.ripple');

  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function lerp(a, b, k) { return a + (b - a) * k; }
  function prog(t, t0, t1) { return clamp((t - t0) / (t1 - t0), 0, 1); }
  // cubic-bezier easing (x1,y1,x2,y2), solved by Newton + bisection
  function bez(x1, y1, x2, y2) {
    function a(p1, p2) { return 1 - 3 * p2 + 3 * p1; }
    function b(p1, p2) { return 3 * p2 - 6 * p1; }
    function c(p1) { return 3 * p1; }
    function at(s, p1, p2) { return ((a(p1, p2) * s + b(p1, p2)) * s + c(p1)) * s; }
    function slope(s, p1, p2) { return 3 * a(p1, p2) * s * s + 2 * b(p1, p2) * s + c(p1); }
    return function (x) {
      if (x <= 0) return 0; if (x >= 1) return 1;
      var s = x;
      for (var i = 0; i < 8; i++) {
        var d = at(s, x1, x2) - x, sl = slope(s, x1, x2);
        if (Math.abs(d) < 1e-6) break;
        if (Math.abs(sl) < 1e-6) break;
        s -= d / sl;
      }
      if (s < 0 || s > 1 || Math.abs(at(s, x1, x2) - x) > 1e-4) {
        var lo = 0, hi = 1; s = x;
        for (var j = 0; j < 40; j++) { var v = at(s, x1, x2); if (Math.abs(v - x) < 1e-6) break; if (v < x) lo = s; else hi = s; s = (lo + hi) / 2; }
      }
      return at(s, y1, y2);
    };
  }
  var easeInOut = bez(.6, 0, .3, 1);      // the flight: lift off, then settle into the corner
  var glide = bez(.45, 0, .2, 1);         // a hand moving a mouse: quick start, long soft landing
  var out = bez(.16, 1, .3, 1);
  function cubic(p0, p1, p2, p3, k) {
    var u = 1 - k;
    return {
      x: u * u * u * p0.x + 3 * u * u * k * p1.x + 3 * u * k * k * p2.x + k * k * k * p3.x,
      y: u * u * u * p0.y + 3 * u * u * k * p1.y + 3 * u * k * k * p2.y + k * k * k * p3.y,
    };
  }

  /** The lockup's mark (the kit measures it; this story has no flight). */
  function measure() {
    var r = document.querySelector('.logo .mk-box').getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  function setup(p) { plan = p; }
  function flight() {}

  /**
   * The camera: one transform on .story and the same on <gs-widget>, so the page, the
   * real widget pinned in it and the chip move as one picture. plan.cam is a list of keys
   * { t, s, fx, fy, cx, cy }: at time t the story point (fx, fy) sits on the screen
   * point (cx, cy) at scale s. Between two keys the scale and the screen position of
   * the focus are eased together (log-scale, so a zoom reads even). Identity = s 1.
   */
  var camEase = bez(.65, 0, .25, 1);
  function camAt(t) {
    var K = plan && plan.cam;
    if (!K || !K.length) return { s: 1, x: 0, y: 0 };
    function m(k) { return { s: k.s, x: k.cx - k.s * k.fx, y: k.cy - k.s * k.fy }; }
    if (t <= K[0].t) return m(K[0]);
    for (var i = 1; i < K.length; i++) {
      if (t > K[i].t) continue;
      var A = K[i - 1], B = K[i];
      if (B.hold) return m(A);
      var k = camEase(prog(t, A.t, B.t));
      var s = Math.exp(lerp(Math.log(A.s), Math.log(B.s), k));
      // the focus point moves in story space, its screen point in screen space
      var fx = lerp(A.fx, B.fx, k), fy = lerp(A.fy, B.fy, k), cx = lerp(A.cx, B.cx, k), cy = lerp(A.cy, B.cy, k);
      return { s: s, x: cx - s * fx, y: cy - s * fy };
    }
    return m(K[K.length - 1]);
  }
  var story = document.querySelector('.story');
  function camera(t) {
    var c = camAt(t);
    var id = Math.abs(c.s - 1) < 1e-4 && Math.abs(c.x) < .01 && Math.abs(c.y) < .01;
    var tf = id ? '' : 'translate(' + c.x.toFixed(2) + 'px,' + c.y.toFixed(2) + 'px) scale(' + c.s.toFixed(5) + ')';
    // the stage and the widget (fixed, outside .story) get the same picture transform: the
    // widget's origin is put on the viewport's 0 0, so both scale about one point
    story.style.transformOrigin = '0 0';
    story.style.transform = tf;
    var w = document.querySelector('gs-widget');
    if (w) {
      var cs = getComputedStyle(w);
      w.style.transformOrigin = (-parseFloat(cs.left)) + 'px ' + (-parseFloat(cs.top)) + 'px';
      w.style.transform = tf;
    }
    // a focused field scrolls its scrollable ancestors to its caret; the camera alone frames the picture
    var se = document.scrollingElement || document.documentElement;
    se.scrollTop = 0; se.scrollLeft = 0; document.body.scrollTop = 0; document.body.scrollLeft = 0;
    return c;
  }

  function frame(t) {
    if (!plan) return null;
    var P = plan;

    // ---- the cursor ----
    var C = P.cursor;
    var tip = null, visible = false, scale = 1, opacity = 1;
    for (var i = 0; i < C.moves.length; i++) {
      var m = C.moves[i];
      if (t < m.t0) { if (!tip) tip = m.from; break; }
      if (t <= m.t1) {
        var kk = (m.ease === 'out' ? out : glide)(prog(t, m.t0, m.t1));
        tip = cubic(m.from, m.c1, m.c2, m.to, kk);
        break;
      }
      tip = m.to;
    }
    // the cursor appears once per window: fades in, works, fades out
    var wins = C.windows || [{ show: C.show, hide: C.hide, fade: C.fade }];
    for (var w = 0; w < wins.length; w++) {
      var W = wins[w];
      if (t < W.show || t >= W.hide + W.fade) continue;
      visible = true;
      opacity = t < W.show + .25 ? out(prog(t, W.show, W.show + .25)) : 1;
      if (t > W.hide) opacity = 1 - prog(t, W.hide, W.hide + W.fade);
    }
    for (var j = 0; j < C.clicks.length; j++) {
      var ck = C.clicks[j];
      if (t >= ck.down && t < ck.up + .2) {
        scale = t < ck.up ? lerp(1, .84, out(prog(t, ck.down, ck.down + .07))) : lerp(.84, 1, out(prog(t, ck.up, ck.up + .2)));
      }
    }
    if (visible && tip) {
      cur.style.visibility = 'visible';
      cur.style.opacity = String(opacity);
      // the arrow's tip is at (3.2, 2.6) of its 30x44 box, drawn 46x67
      cur.style.transform = 'translate(' + (tip.x - 4.9).toFixed(2) + 'px,' + (tip.y - 4).toFixed(2) + 'px) scale(' + scale.toFixed(4) + ')';
    } else {
      cur.style.visibility = 'hidden';
    }

    // ---- the click ripple (after each release) ----
    var shown = false;
    for (var r = 0; r < C.clicks.length; r++) {
      var cr = C.clicks[r];
      if (t >= cr.up && t < cr.up + .45) {
        var rq = prog(t, cr.up, cr.up + .45);
        rip.style.visibility = 'visible';
        rip.style.opacity = String(.85 * (1 - rq));
        rip.style.transform = 'translate(' + cr.x.toFixed(1) + 'px,' + cr.y.toFixed(1) + 'px) scale(' + lerp(.2, cr.size || 1, out(rq)).toFixed(4) + ')';
        shown = true;
      }
    }
    if (!shown) rip.style.visibility = 'hidden';

    return { cursor: visible && tip ? { x: tip.x, y: tip.y } : null };
  }


  // ─── The opening's big field, the world's entrance, the marker strokes and the field's caret ───
  // plan.hook: { big: { cx, cy, w, u }, real: { cx, cy, w, u } (the real label.sr at the
  // landing, story px, camera at rest), m: [t0, t1] (the shrink), world: [t0, t1] (the page
  // and the widget fade in), swap: [t0, t1] (big field out, real field in), chars: [{ t, s }]
  // (the text typed by t), placeholder, font: { family, weight }, line, halo (colours) }
  var pill = document.querySelector('.qpill');
  var psr = pill && pill.querySelector('.qsr');
  var pIcon = pill && pill.querySelector('.qi');
  var pTx = pill && pill.querySelector('.qtx');
  var pT = pill && pill.querySelector('.qt');
  var pPh = pill && pill.querySelector('.qph');
  var pC = pill && pill.querySelector('.qc');
  var veil = document.querySelector('.veil');
  var shrink = bez(.7, 0, .2, 1);
  var revealEase = bez(.4, 0, .2, 1);
  function typedAt(t) {
    var H = plan.hook, s = '', last = -1;
    for (var i = 0; i < H.chars.length; i++) { if (H.chars[i].t <= t + 1e-6) { s = H.chars[i].s; last = H.chars[i].t; } else break; }
    return { s: s, last: last };
  }
  /** A caret that stays lit while typing and blinks (0.53 s) once idle. */
  function caretOn(t, last) {
    if (last < 0) return Math.floor(t / 0.53) % 2 === 0;
    var idle = t - last;
    return idle < 0.5 || Math.floor((idle - 0.5) / 0.53) % 2 === 1;
  }
  function hook(t) {
    var H = plan && plan.hook;
    if (!H || !pill) return { world: 1 };
    // the world is revealed from the field outwards: the veil (the backdrop) opens a soft circle
    var world = 1;
    if (veil) {
      var rv = prog(t, H.world[0], H.world[1]);
      if (rv >= 1) veil.style.visibility = 'hidden';
      else {
        var R = 1700 * revealEase(rv), F = 220 + 260 * rv;
        var mx = H.real.cx.toFixed(1) + 'px ' + H.real.cy.toFixed(1) + 'px';
        var g = rv <= 0 ? 'none' : 'radial-gradient(circle at ' + mx + ', transparent ' + R.toFixed(1) + 'px, #000 ' + (R + F).toFixed(1) + 'px)';
        veil.style.visibility = 'visible';
        veil.style.webkitMaskImage = g; veil.style.maskImage = g;
      }
    }
    if (t >= H.swap[1]) { pill.style.visibility = 'hidden'; return { world: world, qop: 1 }; }
    var k = shrink(prog(t, H.m[0], H.m[1]));
    // the scale eases in log space, so the shrink reads even
    var u = Math.exp(lerp(Math.log(H.big.u), Math.log(H.real.u), k));
    var w = lerp(H.big.w, H.real.w, k);
    var cx = lerp(H.big.cx, H.real.cx, k), cy = lerp(H.big.cy, H.real.cy, k);
    // the opening's own small gesture: the field settles from 96 % in the first 0.5 s
    var pop = 0.96 + 0.04 * out(prog(t, 0, 0.5));
    var h = 44 * u;
    pill.style.visibility = 'visible';
    pill.style.width = w.toFixed(2) + 'px';
    pill.style.height = h.toFixed(2) + 'px';
    pill.style.transform = 'translate(' + (cx - w / 2).toFixed(2) + 'px,' + (cy - h / 2).toFixed(2) + 'px) scale(' + pop.toFixed(4) + ')';
    pill.style.transformOrigin = '50% 50%';
    pill.style.opacity = String(1 - prog(t, H.swap[0], H.swap[1]));
    psr.style.borderRadius = (14 * u).toFixed(2) + 'px';
    psr.style.padding = '0 ' + (14 * u).toFixed(2) + 'px';
    psr.style.gap = (10 * u).toFixed(2) + 'px';
    // focused, as the real one: an inset accent line and a soft halo; a card shadow while big
    var lift = 1 - k;
    psr.style.boxShadow = 'inset 0 0 0 ' + (1.5 * u).toFixed(2) + 'px ' + H.line + ', 0 0 0 ' + (4 * u).toFixed(2) + 'px ' + H.halo +
      ', 0 ' + (34 * lift).toFixed(1) + 'px ' + (80 * lift).toFixed(1) + 'px rgba(11,125,108,' + (0.16 * lift).toFixed(3) + ')';
    pIcon.style.width = pIcon.style.height = (18 * u).toFixed(2) + 'px';
    pTx.style.fontSize = (14 * u).toFixed(2) + 'px';
    pTx.style.height = h.toFixed(2) + 'px';
    if (H.font) { pTx.style.fontFamily = H.font.family; pTx.style.fontWeight = H.font.weight; }
    var ty = typedAt(t);
    pT.textContent = ty.s;
    pPh.textContent = ty.s ? '' : H.placeholder;
    // the caret: at the end of the text (its left, in RTL), gone once the field starts to shrink
    var showC = t < H.m[0] + 0.15 && caretOn(t, ty.last);
    pC.style.visibility = showC ? 'visible' : 'hidden';
    pC.style.width = Math.max(2, 1.6 * u).toFixed(2) + 'px';
    pC.style.height = (14 * u * 1.25).toFixed(2) + 'px';
    pC.style[H.dir === 'ltr' ? 'marginLeft' : 'marginRight'] = (ty.s ? 1.2 * u : 0).toFixed(2) + 'px';
    var side = H.dir === 'ltr' ? 'left' : 'right';
    if (!ty.s) { pC.style.position = 'absolute'; pC.style[side] = (-3 * u).toFixed(2) + 'px'; } else { pC.style.position = ''; pC.style[side] = ''; }
    return { world: world, qop: prog(t, H.swap[0] - 0.02, H.swap[1]) };
  }

  var markEls = Array.prototype.slice.call(document.querySelectorAll('.marks i'));
  var fcaret = document.querySelector('.fcaret');
  /** The on-screen boxes of `word` inside the first visible element matching sel (shadow root). */
  function wordBoxes(sel, word) {
    var host = document.querySelector('gs-widget');
    var sr = host && host.shadowRoot;
    if (!sr) return null;
    var els = sr.querySelectorAll(sel);
    for (var e = 0; e < els.length; e++) {
      var el = els[e], br = el.getBoundingClientRect();
      if (!(br.width > 0 && br.height > 0)) continue;
      var tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), n;
      while ((n = tw.nextNode())) {
        var i = n.nodeValue.indexOf(word);
        if (i < 0) continue;
        var r = document.createRange();
        r.setStart(n, i); r.setEnd(n, i + word.length);
        var b = r.getBoundingClientRect();
        if (b.width > 0) return { x: b.left, y: b.top, w: b.width, h: b.height };
      }
    }
    return null;
  }
  function marks(t) {
    var M = (plan && plan.marks) || [];
    for (var i = 0; i < markEls.length; i++) {
      var el = markEls[i], m = M[i];
      var p = m ? prog(t, m.t0, m.t1) : 0;
      var b = p > 0 && t < (m.until || 1e9) ? wordBoxes(m.sel, m.word) : null;
      if (!b) { el.style.visibility = 'hidden'; continue; }
      var k = glide(p);
      var padX = b.h * 0.16, top = b.y + b.h * 0.14, hh = b.h * 0.74;
      var w = b.w + 2 * padX;
      el.style.visibility = 'visible';
      el.style.width = w.toFixed(2) + 'px';
      el.style.height = hh.toFixed(2) + 'px';
      el.style.borderRadius = (hh * 0.22).toFixed(2) + 'px';
      // the stroke runs the way the line reads (right to left in Persian, plan.dir)
      el.style.transformOrigin = (m.dir === 'ltr' ? '0' : '100%') + ' 50%';
      el.style.transform = 'translate(' + (b.x - padX).toFixed(2) + 'px,' + top.toFixed(2) + 'px) scaleX(' + k.toFixed(4) + ')';
      el.style.opacity = m.fade ? String(1 - prog(t, m.fade[0], m.fade[1])) : '';
    }
    // the real field's caret: the visitor is still typing there
    var C = plan && plan.fieldCaret;
    var host = document.querySelector('gs-widget');
    var f = C && t >= C.t0 && t < C.t1 && host && host.shadowRoot && host.shadowRoot.querySelector('input[data-kb-search]');
    if (!f) { if (fcaret) fcaret.style.visibility = 'hidden'; return; }
    var fr = f.getBoundingClientRect(), z = fr.width / (f.offsetWidth || 1);
    var cs = getComputedStyle(f);
    var cv = marks.cv || (marks.cv = document.createElement('canvas').getContext('2d'));
    cv.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    var tw = cv.measureText(f.value).width * z;
    var fs = parseFloat(cs.fontSize) * z;
    var rtl = cs.direction === 'rtl';
    var x = rtl ? fr.right - parseFloat(cs.paddingRight) * z - tw - 1.4 * z - 1.5 : fr.left + parseFloat(cs.paddingLeft) * z + tw + 1.4 * z;
    var ch = fs * 1.25;
    fcaret.style.visibility = caretOn(t, typedAt(t).last) ? 'visible' : 'hidden';
    fcaret.style.height = ch.toFixed(2) + 'px';
    fcaret.style.width = Math.max(2, 1.6 * z).toFixed(2) + 'px';
    fcaret.style.transform = 'translate(' + x.toFixed(2) + 'px,' + (fr.top + fr.height / 2 - ch / 2).toFixed(2) + 'px)';
  }

  window.__stage = { measure: measure, setup: setup, frame: frame, flight: flight, camera: camera, hook: hook, marks: marks };
})();
