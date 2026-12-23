/* rf8-offline stage (f8-offline's, the clock in English): the camera (one transform on .story and the widget), the sky (moon,
   sun, stars, clock) and the envelope, drawn per frame.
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


  // ─── The sky: the moon, the sun, the stars, the clock chip, and the envelope ───
  // plan.sky: { night: [t0, t1], dawn, from, to (minutes of the clock) }; plan.env: { from
  // (the visitor's bubble), park, land, seal, lift, drop, open } once measured.
  var ARC = { cx: 540, cy: 480, rx: 380, ry: 190 };
  function onArc(deg) { var r = deg * Math.PI / 180; return { x: ARC.cx + ARC.rx * Math.cos(r), y: ARC.cy - ARC.ry * Math.sin(r) }; }
  var nightEase = bez(.55, 0, .35, 1);
  var moonEl = document.querySelector('.sky .moon');
  var sunEl = document.querySelector('.sky .sun');
  var rays = document.querySelector('.sky .sun .rays');
  var stars = Array.prototype.slice.call(document.querySelectorAll('.sky .star'));
  var ct = document.querySelector('.clock .ct');
  var env = document.querySelector('.env');
  var flap = document.querySelector('.env .flapg');
  var seal = document.querySelector('.env .seal');
  // the clock as the visitor reads it in English: 11:40 PM, 9:00 AM
  function hm(min) { var m = Math.round(min) % 1440; var h = Math.floor(m / 60), mm = m % 60; var h12 = h % 12 || 12; return h12 + ':' + (mm < 10 ? '0' : '') + mm + (h < 12 ? ' AM' : ' PM'); }
  function place(el, p, size, extra) { el.style.transform = 'translate(' + (p.x - size / 2).toFixed(2) + 'px,' + (p.y - size / 2).toFixed(2) + 'px)' + (extra || ''); }
  function sky(t) {
    var S = plan && plan.sky;
    if (!S) return;
    var p = nightEase(prog(t, S.night[0], S.night[1]));
    // the moon goes down behind the window (left), the sun comes up from behind it (right)
    var mp = onArc(lerp(124, 196, p));
    place(moonEl, { x: mp.x, y: mp.y + 3 * Math.sin(t * 1.6) * (1 - p) }, 72, ' rotate(' + lerp(-8, 14, p).toFixed(2) + 'deg)');
    var sp = onArc(lerp(-16, 66, p));
    place(sunEl, sp, 96);
    sunEl.style.opacity = p > 0 ? '1' : '0';
    rays.style.transform = 'rotate(' + (t * 18).toFixed(2) + 'deg) scale(' + (0.7 + 0.3 * prog(t, S.night[1] - 0.6, S.night[1] + 0.4)).toFixed(4) + ')';
    for (var i = 0; i < stars.length; i++) {
      var tw = 0.55 + 0.45 * Math.sin(t * 2.3 + i * 1.7);
      stars[i].style.opacity = String(Math.max(0, (1 - p * 1.6)) * tw);
    }
    ct.textContent = hm(lerp(S.from, S.to, p));

    // ---- the envelope ----
    var E = plan.env;
    if (!E || t < E.seal[0] || t >= E.open[1]) { env.style.visibility = 'hidden'; return; }
    env.style.visibility = 'visible';
    var W = 120, Hh = 84, pos, sc, op = 1, fl = 0, sl = 1;
    if (t < E.lift[0]) {
      var k1 = out(prog(t, E.seal[0], E.seal[1]));
      pos = { x: E.from.x, y: E.from.y };
      sc = lerp(0.6, 1.05, k1);
      op = prog(t, E.seal[0], E.seal[0] + 0.08);
      fl = 1 - prog(t, E.seal[0] + 0.12, E.seal[1] - 0.05);   // the flap closes
      sl = out(prog(t, E.seal[1] - 0.12, E.seal[1] + 0.1));    // the seal pops on
    } else if (t < E.lift[1] || !E.land || t < E.drop[0]) {
      var k2 = easeInOut(prog(t, E.lift[0], E.lift[1]));
      // up the right side, over the window's corner, and in above the clock chip (never across it)
      pos = cubic(E.from, { x: E.from.x + 150, y: E.from.y - 420 }, { x: E.park.x + 420, y: E.park.y - 60 }, E.park, k2);
      sc = lerp(1.05, 0.92, k2);
      // waiting: a slow breath
      var w = prog(t, E.lift[1], E.lift[1] + 0.4);
      pos.y += w * 4 * Math.sin((t - E.lift[1]) * 2.2);
    } else {
      var k3 = easeInOut(prog(t, E.drop[0], E.drop[1]));
      var pk = { x: E.park.x, y: E.park.y + 4 * Math.sin((E.drop[0] - E.lift[1]) * 2.2) };
      // down the left side of the chip, then straight into the thread
      pos = cubic(pk, { x: pk.x - 420, y: pk.y - 40 }, { x: E.land.x - 60, y: E.land.y - 420 }, E.land, k3);
      sc = lerp(0.92, 0.8, k3);
      var k4 = prog(t, E.open[0], E.open[1]);
      fl = out(prog(t, E.open[0], E.open[0] + 0.25));
      sl = 1 - prog(t, E.open[0], E.open[0] + 0.12);
      op = 1 - prog(t, E.open[0] + 0.12, E.open[1]);
      sc *= lerp(1, 1.12, out(k4));
    }
    env.style.opacity = String(op);
    env.style.transform = 'translate(' + (pos.x - W / 2).toFixed(2) + 'px,' + (pos.y - Hh / 2).toFixed(2) + 'px) scale(' + sc.toFixed(4) + ')';
    // the flap: closed (1) points down, open (−1) folds up over the top edge
    flap.style.transform = 'scaleY(' + lerp(1, -1, fl).toFixed(4) + ')';
    seal.style.transform = 'translate(-50%,-50%) scale(' + sl.toFixed(4) + ')';
  }

  window.__stage = { measure: measure, setup: setup, frame: frame, flight: flight, camera: camera, sky: sky };
})();
