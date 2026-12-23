/* f12-prechat stage: the camera, the answers in flight and the mouse cursor, drawn per frame.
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
    var r = document.querySelector('.logo .mk-fill').getBoundingClientRect();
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


  // ─── The answers in flight ───
  // plan.flies: [{ i (the .fly element), t0, t1, text, from: { x, y, w, h, bg, color, font, fs, lh, pad, radius },
  //   to: { x, y, w, h, color, fs } }]: the visitor's bubble, copied, peels off the thread, arcs up
  // and lands as the card row's value (its box, its ink).
  var flyEls = Array.prototype.slice.call(document.querySelectorAll('.fly'));
  var arc = bez(.55, 0, .25, 1);
  function flies(t) {
    var F = (plan && plan.flies) || [];
    for (var i = 0; i < flyEls.length; i++) {
      var el = flyEls[i], f = null;
      for (var j = 0; j < F.length; j++) if (F[j].i === i) f = F[j];
      if (!f || t < f.t0 || t >= f.t1) { el.style.visibility = 'hidden'; continue; }
      var sp = el.firstElementChild;
      var p = prog(t, f.t0, f.t1), k = arc(p);
      var A = f.from, B = f.to;
      // the peel: the copy lifts off the bubble (a small pop and a shadow) before it travels
      var lift = out(prog(t, f.t0, f.t0 + 0.18));
      var s = lerp(1, B.fs / A.fs, k) * (1 + 0.06 * lift * (1 - k));
      // the path: a soft arc, out to the side the line starts on, then up into the row
      var x0 = A.x + A.w, y0 = A.y, x1 = B.x + B.w, y1 = B.y;
      var cx = lerp(x0, x1, k) + Math.sin(Math.PI * k) * (f.bow || 0);
      var cy = lerp(y0, y1, k) - Math.sin(Math.PI * k) * 40;
      sp.textContent = f.text;
      sp.style.font = A.font;
      sp.style.fontSize = A.fs + 'px';
      sp.style.lineHeight = A.lh + 'px';
      sp.style.padding = A.pad;
      sp.style.borderRadius = A.radius;
      sp.style.background = A.bgImage && A.bgImage !== 'none' ? A.bgImage : 'rgb(' + A.bg + ')';
      sp.style.color = A.color;
      sp.style.boxShadow = '0 ' + (18 * lift).toFixed(1) + 'px ' + (36 * lift).toFixed(1) + 'px rgba(11,125,108,' + (0.26 * lift).toFixed(3) + ')';
      var w = sp.offsetWidth;
      el.style.visibility = 'visible';
      // anchored at its right edge (RTL) or as given (f.anchor 'left' for LTR rows)
      var ax = f.anchor === 'left' ? lerp(A.x, B.x, k) + Math.sin(Math.PI * k) * (f.bow || 0) : cx - w * s;
      el.style.transform = 'translate(' + ax.toFixed(2) + 'px,' + cy.toFixed(2) + 'px) scale(' + s.toFixed(4) + ')';
      el.style.opacity = String(1 - prog(p, 0.8, 1));
    }
  }
  function rgb(c) { var m = String(c).match(/[\d.]+/g) || [0, 0, 0]; return [+m[0], +m[1], +m[2]]; }
  function mix(a, b, k) { var A = rgb(a), B = rgb(b); return 'rgb(' + [0, 1, 2].map(function (i) { return Math.round(lerp(A[i], B[i], k)); }).join(',') + ')'; }

  window.__stage = { measure: measure, setup: setup, frame: frame, flight: flight, camera: camera, flies: flies };
})();
