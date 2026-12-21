/* f6-rating stage (s1-widget's, plus the five stars' flight into the score chip): the flying mark and the mouse cursor, drawn per frame.
   capture.cjs calls __stage.setup(plan) once (geometry measured on the real
   launcher and panel, and the timeline), then __stage.frame(t) before every
   screenshot; frame() returns where the cursor's tip is, so the real mouse
   (page.mouse) follows the drawn arrow and the widget gets real hover and
   clicks. No timers here: everything is a pure function of t. */
(function () {
  'use strict';
  var plan = null;
  var fly = document.querySelector('.flymark');
  var cur = document.querySelector('.cursor');
  var rip = document.querySelector('.ripple');
  var logo = document.querySelector('.logo');
  var fstars = Array.prototype.slice.call(document.querySelectorAll('.fstar'));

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

  /** The lockup's mark, where the flight starts (the logo fully built). */
  function measure() {
    var mk = document.querySelector('.logo .mk-fill');
    var r = mk.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  function setup(p) { plan = p; }

  var body = fly.querySelector('.fm-body');
  
  /** The glyph's mark inside the launcher's current box (it springs in with a scale). */
  function glyphOf(L) {
    var u = L.w / 60;
    return { x: L.x + 17.40 * u, y: L.y + 13.62 * u, w: 25.21 * u, h: 33.14 * u };
  }

  function place(cx, cy, w, h, s, rot, op, bodyOp) {
    fly.style.visibility = 'visible';
    fly.style.width = w + 'px';
    fly.style.height = h + 'px';
    fly.style.opacity = String(op);
    body.setAttribute('opacity', bodyOp.toFixed(4));
    fly.style.transform = 'translate(' + (cx - w * s / 2).toFixed(2) + 'px,' + (cy - h * s / 2).toFixed(2) + 'px) ' +
      'rotate(' + rot.toFixed(3) + 'deg) scale(' + s.toFixed(4) + ')';
  }

  /**
   * The mark's flights. On the way in (plan.fly), from the lockup onto the real
   * launcher's glyph: `L` is the launcher's box this frame (its own entrance moves
   * and scales it), so the mark lands on the button as it springs in, turns into
   * its white bubble, and gives way to the real glyph, whose three dots then
   * appear one by one. On the way back (plan.back), the same in reverse: the mark
   * covers the resting launcher's glyph as its white bubble, turns turquoise while
   * the button shrinks away under it, and flies back up to the centre of the
   * frame, where the lockup's own mark (alone, 1.9x, as at 1 s) takes over.
   */
  function flight(t, L) {
    var F = plan.fly, B = plan.back;
    logo.classList.toggle('flying', t >= F.start && !(B && t >= B.arrive));
    if (B && t >= B.start && t < B.arrive) {
      var g = B.from, m = B.to;
      var kb = easeInOut(prog(t, B.lift, B.arrive));
      var cg = { x: g.x + g.w / 2, y: g.y + g.h / 2 }, cm = { x: m.x + m.w / 2, y: m.y + m.h / 2 };
      // the landing's curve run backwards: up from the corner, then into the centre from above right
      var cb2 = cubic(cg, { x: cg.x + 10, y: cg.y - 420 }, { x: cm.x + 70, y: cm.y - 90 }, cm, kb);
      place(cb2.x, cb2.y, m.w, m.h, lerp(g.w, m.w, kb) / m.w, Math.sin(kb * Math.PI) * 7,
        out(prog(t, B.start, B.start + .14)), 1 - easeInOut(prog(t, B.tint, B.tint + .2)));
      return;
    }
    if (t < F.start || t >= F.end || !L) { fly.style.visibility = 'hidden'; return; }
    var a = F.from, b = glyphOf(L);
    var k = easeInOut(prog(t, F.start, F.land));
    var ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    // lift a little up and right first, then come down onto the corner from above
    var c = cubic(ca, { x: ca.x + 70, y: ca.y - 90 }, { x: cb.x + 10, y: cb.y - 420 }, cb, k);
    // on the button: the turquoise mark becomes the white bubble, then hands over
    place(c.x, c.y, a.w, a.h, lerp(a.w, b.w, k) / a.w, Math.sin(k * Math.PI) * -7,
      1 - prog(t, F.end - .08, F.end), out(prog(t, F.whiten, F.whiten + .2)));
  }

  /** The chip's five slots (story px), measured once the chip has settled. */
  function slots() {
    return Array.prototype.map.call(document.querySelectorAll('.chip .sl'), function (el) {
      var r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
  }

  /**
   * The stars: each lifts off the real card's star (plan.stars.from[i]), rises in an
   * arc, grows a little at the top of it, and settles on its slot in the chip
   * (plan.stars.to[i]), where the slot fills as it lands (capture: .on-N).
   */
  function starsAt(t) {
    var S = plan.stars;
    for (var i = 0; i < fstars.length; i++) {
      var el = fstars[i];
      if (!S || !S.from || t < S.t0[i] || t >= S.t0[i] + S.dur + .02) { el.style.visibility = 'hidden'; continue; }
      var a = S.from[i], b = S.to[i];
      var k = easeInOut(prog(t, S.t0[i], S.t0[i] + S.dur));
      var ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
      var c = cubic(ca, { x: ca.x - 40 + i * 20, y: ca.y - 260 }, { x: cb.x + (i - 2) * 30, y: cb.y + 260 }, cb, k);
      var w = lerp(a.w, b.w, k) * (1 + .45 * Math.sin(k * Math.PI));
      el.style.visibility = 'visible';
      el.style.opacity = String(out(prog(t, S.t0[i], S.t0[i] + .1)));
      el.style.width = w + 'px'; el.style.height = w + 'px';
      el.style.transform = 'translate(' + (c.x - w / 2).toFixed(2) + 'px,' + (c.y - w / 2).toFixed(2) + 'px) rotate(' + (k * 144).toFixed(2) + 'deg)';
      el.style.transformOrigin = '50% 50%';
    }
  }

  function frame(t) {
    if (!plan) return null;
    var P = plan;
    starsAt(t);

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

  window.__stage = { slots: slots, measure: measure, setup: setup, frame: frame, flight: flight };
})();
