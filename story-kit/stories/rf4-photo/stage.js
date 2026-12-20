/* rf4-photo stage (the RESPOK edition of f4-photo): the instant print (the shutter's flash, the white print, the
   picture developing), the OS file chooser, the photo's flight into the widget,
   the flying mark (RESPOK's Thread symbol) and the mouse cursor, drawn per frame.
   capture.cjs calls __stage.setup(plan) (geometry measured on the real launcher,
   panel and composer, and the timeline), then __stage.frame(t) before every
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

  /** The lockup's symbol box (the Thread glyph's own 104x92 viewBox), where the flight starts. */
  function measure() {
    var mk = document.querySelector('.logo .mk-box');
    var r = mk.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  function setup(p) { plan = p; }

  var body = fly.querySelector('.fm-body');
  
  /** RESPOK's glyph inside the launcher's current box (svg.rpk-kit-glyph: centred, 50% x 44.23%). */
  function glyphOf(L) {
    var u = L.w / 60, gh = 60 * 0.4423;
    return { x: L.x + 15 * u, y: L.y + (60 - gh) / 2 * u, w: 30 * u, h: gh * u };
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
   * it up), so the mark lands on the button as it rises in, its Question pill turns
   * white as on the Ink button, and it gives way to the real glyph. On the way back
   * (plan.back), the same in reverse: the mark covers the resting launcher's glyph
   * with its white Question pill, which turns Ink while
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
    // on the button: the Ink Question pill turns white, then the mark hands over
    place(c.x, c.y, a.w, a.h, lerp(a.w, b.w, k) / a.w, Math.sin(k * Math.PI) * -7,
      1 - prog(t, F.end - .08, F.end), out(prog(t, F.whiten, F.whiten + .2)));
  }


  // ─────────────────────────── the photo's world ───────────────────────────
  var printEl = document.querySelector('.print');
  var veil = document.querySelector('.veil');
  var flashEl = document.querySelector('.flash');
  var shutter = document.querySelector('.shutter');
  var halo = document.querySelector('.halo');
  var developing = [logo, document.querySelector('.desc'), document.querySelector('.title'), printEl.querySelector('.pr-img')];
  var dlg = document.querySelector('.osdlg');
  var pickCell = dlg.querySelector('.od-cell.pick');
  var pickImg = pickCell.querySelector('img');
  var photo = document.querySelector('.flyphoto');
  var trails = [document.querySelector('.trail.t1'), document.querySelector('.trail.t2'), document.querySelector('.trail.t3'), document.querySelector('.trail.t4')];
  var ring = document.querySelector('.landring');
  var upglow = document.querySelector('.upglow');
  var teamGlow = document.querySelector('.teamglow');
  var sine = bez(.37, 0, .63, 1);
  var easeIn = bez(.42, 0, 1, 1);    // CSS ease-in
  var fly2 = bez(.55, 0, .35, 1);    // the photo's trip: one eased progress for its place AND its size

  function rl(a, b, k) { return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), w: lerp(a.w, b.w, k), h: lerp(a.h, b.h, k) }; }
  function sr(r, f) { return { x: r.x + r.w / 2 - r.w * f / 2, y: r.y + r.h / 2 - r.h * f / 2, w: r.w * f, h: r.h * f }; }

  // The shutter's rise: 2–3 frames, never a single-frame wash (SPEC: no flashing, no strobe).
  var RISE = .08;
  /** The shutter's flash at s: up over RISE, then a soft .5 s fall (0..1). */
  function flashAt(t, s) {
    if (s == null || t < s || t > s + RISE + .5) return 0;
    return t < s + RISE ? sine(prog(t, s, s + RISE)) : 1 - sine(prog(t, s + RISE, s + RISE + .5));
  }

  /**
   * The instant print (plan.print): at each shot the frame flashes white and, under
   * the flash, the lockup becomes the picture of a white print; the picture then
   * develops, pale and grey first, its colour last. In the intro the print is laid
   * away before the website comes in (the mark stays, to fly to the corner); in the
   * ending it stays, the story's last image.
   */
  function polaroid(t) {
    var Pr = plan.print;
    if (!Pr) return;
    var S1 = Pr.shot1, S2 = Pr.shot2, A = Pr.rebuild;
    // the flash: a soft white wash over the whole frame (half strength at its peak),
    // and a bloom from the print's centre; both come up over RISE, then fall
    var fl = Math.max(flashAt(t, S1), flashAt(t, S2));
    if (fl > 0) {
      shutter.style.visibility = 'visible';
      shutter.style.opacity = (.5 * fl).toFixed(4);
    } else shutter.style.visibility = 'hidden';
    var bs = null;
    [S1, S2].forEach(function (s) { if (s != null && t >= s && t < s + .75) bs = s; });
    if (bs != null) {
      var q = prog(t, bs, bs + .75);
      var bk = t < bs + RISE ? sine(prog(t, bs, bs + RISE)) : 1 - sine(prog(t, bs + RISE, bs + .75));
      flashEl.style.visibility = 'visible';
      flashEl.style.opacity = (.55 * bk).toFixed(4);
      flashEl.style.transform = 'translate(540px,908px) scale(' + lerp(.45, 1.2, out(q)).toFixed(4) + ')';
    } else flashEl.style.visibility = 'hidden';

    // which print is up: the intro's (until it is laid away) or the ending's
    var S = null, op = 1, dy = 0;
    if (S2 != null && t >= S2) S = S2;
    else if (t >= S1 && t < Pr.leave[1]) {
      S = S1;
      // laid away with the word, the tagline and the title, on their very curve (stage.css: leave .32s ease-in)
      if (t >= Pr.leave[0]) { var lq = easeIn(prog(t, Pr.leave[0], Pr.leave[1])); op = 1 - lq; dy = -16 * lq; }
    }
    // the lockup's halo gives way to the print's own light as the flash rises; it is back for the rebuild
    // (filter: opacity, since the halo's own animations hold its opacity)
    var hs = null;
    if (S2 != null && t >= S2) hs = S2;
    else if (t >= S1 && !(A != null && t >= A)) hs = S1;
    var hv = hs == null ? 1 : 1 - sine(prog(t, hs, hs + RISE));
    halo.style.visibility = hv > .001 ? '' : 'hidden';
    halo.style.filter = hv < .999 ? 'opacity(' + hv.toFixed(4) + ')' : '';
    if (S == null) {
      printEl.style.visibility = 'hidden'; veil.style.visibility = 'hidden';
      developing.forEach(function (el) { el.style.filter = ''; });
      return;
    }
    // the print comes up under the rising flash (with the flash, not in one frame)
    var fin = sine(prog(t, S, S + RISE));
    printEl.style.visibility = 'visible';
    printEl.style.opacity = (op * fin).toFixed(4);
    printEl.style.transform = dy ? 'translateY(' + dy.toFixed(3) + 'px)' : '';
    // developing: the milky veil thins, then the colour comes in
    var v = .9 * fin * (1 - sine(prog(t, S + RISE, S + .9)));
    var sat = 1 - fin * (1 - sine(prog(t, S + .22, S + 1)));
    if (v > 0.001) {
      veil.style.visibility = 'visible';
      veil.style.opacity = (v * op).toFixed(4);
    } else veil.style.visibility = 'hidden';
    var f = sat < .9999 ? 'saturate(' + sat.toFixed(4) + ')' : '';
    developing.forEach(function (el) { el.style.filter = f; });
  }

  /** The chooser's photo at rest (for the cursor and the flight): its picture, without the white mount. */
  function measurePick() {
    var keep = [dlg.style.visibility, dlg.style.transform, dlg.style.opacity];
    dlg.style.visibility = 'visible'; dlg.style.transform = 'none'; dlg.style.opacity = '1';
    var r = pickImg.getBoundingClientRect();
    dlg.style.visibility = keep[0]; dlg.style.transform = keep[1]; dlg.style.opacity = keep[2];
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  /**
   * The operating system's file chooser (plan.pk): it opens over the browser window
   * as a system window does (in a frame, settling from a hair smaller; no dim: the
   * page and the widget stay white, SERIES-FIX §6), the photo is hovered, clicked
   * (selected: its name fills the name field and "Open" wakes up) and clicked
   * again (a double-click opens it): the photo lifts off and travels over the open
   * chooser, which closes at once (in one frame) behind it once it has arrived, so
   * the photo never crosses the widget's own text.
   */
  function chooser(t) {
    var K = plan.pk;
    if (!K || t < K.in || t >= K.out0) {
      dlg.style.visibility = 'hidden';
      pickCell.classList.remove('hover', 'sel', 'gone'); dlg.classList.remove('chosen');
      return;
    }
    var o = out(prog(t, K.in, K.in + .05));
    var sc = lerp(.975, 1, out(prog(t, K.in, K.in + .2)));
    dlg.style.visibility = 'visible';
    dlg.style.opacity = o.toFixed(4);
    dlg.style.transform = 'scale(' + sc.toFixed(5) + ')';
    pickCell.classList.toggle('hover', t >= K.hover && t < K.down);
    pickCell.classList.toggle('sel', t >= K.down);
    pickCell.classList.toggle('gone', t >= K.lift);
    dlg.classList.toggle('chosen', t >= K.down);
  }

  /** The chosen photo leaves the chooser and lands on the composer's own thumbnail. */
  function placePhoto(el, R, rot, border, radius, shadow, op) {
    el.style.visibility = 'visible';
    el.style.width = R.w.toFixed(2) + 'px';
    el.style.height = R.h.toFixed(2) + 'px';
    el.style.borderRadius = radius.toFixed(2) + 'px';
    el.style.opacity = op.toFixed(4);
    el.style.boxShadow = '0 0 0 ' + border.toFixed(2) + 'px #fff, 0 ' + (shadow * 26).toFixed(1) + 'px ' + (shadow * 60).toFixed(1) + 'px rgba(22,20,43,' + (shadow * .28).toFixed(3) + ')';
    el.style.transform = 'translate(' + R.x.toFixed(2) + 'px,' + R.y.toFixed(2) + 'px) rotate(' + rot.toFixed(3) + 'deg)';
  }
  function photoAt(t) {
    var K = plan.pk;
    if (!K || !K.thumb || t < K.lift) return null;
    var A = K.tile, B = K.thumb;
    var Al = sr({ x: A.x, y: A.y - 10, w: A.w, h: A.h }, 1.12);
    // chosen: it lifts off its thumbnail as an instant print (its white mount grows, a
    // tilt); the trip starts while the lift is still finishing, from where the lift is
    var k = out(prog(t, K.lift, K.lift + .3));
    var A0 = rl(A, Al, k), rot0 = lerp(0, -4, k), border0 = lerp(3, 12, k), shadow0 = lerp(.3, 1, k);
    if (t < K.fly0) return { R: A0, rot: rot0, border: border0, radius: 2, shadow: shadow0, op: 1, k: 0 };
    // the trip: place, size, mount and tilt all follow ONE eased progress, so the
    // photo shrinks as it travels and settles into the composer's slot as it slows
    // (all of it over the open chooser, which reaches below the slot's top)
    var kf = prog(t, K.fly0, K.land);
    var kk = fly2(kf);
    var ca = { x: A0.x + A0.w / 2, y: A0.y + A0.h / 2 }, cb = { x: B.x + B.w / 2, y: B.y + B.h / 2 };
    var c = cubic(ca, { x: ca.x + 60, y: ca.y - 60 }, { x: cb.x - 10, y: cb.y - 260 }, cb, kk);
    var w = lerp(A0.w, B.w, kk), h = lerp(A0.h, B.h, kk);
    return {
      R: { x: c.x - w / 2, y: c.y - h / 2, w: w, h: h },
      rot: lerp(rot0, 0, kk) - 5 * Math.sin(kk * Math.PI),
      border: border0 * (1 - kk),
      radius: lerp(2, B.r || 16, kk), shadow: lerp(shadow0, .15, kk), op: 1, k: kf,
    };
  }
  function flyPhoto(t) {
    var K = plan.pk;
    var P = photoAt(t);
    if (!P || t > K.land + .2) {
      photo.style.visibility = 'hidden';
      trails.forEach(function (el) { el.style.visibility = 'hidden'; });
    } else {
      var op = t <= K.land + .07 ? 1 : 1 - prog(t, K.land + .07, K.land + .2);
      if (t >= K.land) { var B = K.thumb; P = { R: B, rot: 0, border: 0, radius: B.r || 16, shadow: 0, op: op }; }
      placePhoto(photo, P.R, P.rot, P.border, P.radius, P.shadow, op);
      trails.forEach(function (el, i) {
        var tt = t - .03 * (i + 1);
        var Q = tt >= K.fly0 && tt < K.land ? photoAt(tt) : null;
        if (!Q || t >= K.land) { el.style.visibility = 'hidden'; return; }
        placePhoto(el, Q.R, Q.rot, Q.border, Q.radius, 0, [.24, .15, .09, .045][i] * Math.sin(Q.k * Math.PI));
      });
    }
    // the ring where it lands: a small one, round the thumbnail inside the preview row
    // (never out over the row's name, status line or progress bar)
    if (K && K.thumb && t >= K.land && t < K.land + .55) {
      var q = prog(t, K.land, K.land + .55), g = lerp(2, 9, out(q)), T = K.thumb;
      ring.style.visibility = 'visible';
      ring.style.opacity = (.9 * (1 - sine(q))).toFixed(4);
      ring.style.width = (T.w + 2 * g).toFixed(2) + 'px';
      ring.style.height = (T.h + 2 * g).toFixed(2) + 'px';
      ring.style.borderRadius = ((T.r || 16) + g).toFixed(2) + 'px';
      ring.style.transform = 'translate(' + (T.x - g).toFixed(2) + 'px,' + (T.y - g).toFixed(2) + 'px)';
    } else ring.style.visibility = 'hidden';
  }

  /** A soft Signal glow around the real preview row while it uploads (outside
      the row: the row itself is the widget's own), and a pulse when it is ready. */
  function glow(t, pv) {
    var G = plan && plan.glow;
    if (!G || !pv || t < G.t0 || t >= G.t1) { upglow.style.visibility = 'hidden'; return; }
    var pad = 11, a;
    if (t < G.ready) {
      var breath = .5 - .5 * Math.cos(2 * Math.PI * (t - G.t0) / 1.1);
      a = out(prog(t, G.t0, G.t0 + .3)) * (.5 + .32 * breath);
    } else {
      // ready: a brighter, wider pulse, then gone
      var q = prog(t, G.ready, G.t1);
      a = q < .15 ? lerp(.82, 1, out(q / .15)) : 1 - sine(prog(q, .15, 1));
      pad += 14 * out(q);
    }
    upglow.style.visibility = 'visible';
    upglow.style.opacity = a.toFixed(4);
    upglow.style.width = (pv.w + 2 * pad).toFixed(2) + 'px';
    upglow.style.height = (pv.h + 2 * pad).toFixed(2) + 'px';
    upglow.style.borderRadius = ((pv.r || 24) + pad).toFixed(2) + 'px';
    upglow.style.transform = 'translate(' + (pv.x - pad).toFixed(2) + 'px,' + (pv.y - pad).toFixed(2) + 'px)';
  }

  /** The team's photo comes in: one soft Signal glow inside its own box (the
      landing ring's echo), up and gone. It stays within the image: the reply bubble
      above, the avatar beside and the time below are only a few px away. */
  function teamRing(t) {
    var R = plan.teamRing;
    var t0 = R ? R.t : 0, D = .7;
    if (!R || t < t0 || t >= t0 + D) { teamGlow.style.visibility = 'hidden'; return; }
    var q = prog(t, t0, t0 + D);
    teamGlow.style.visibility = 'visible';
    teamGlow.style.opacity = (q < .16 ? sine(q / .16) : 1 - sine(prog(q, .16, 1))).toFixed(4);
    teamGlow.style.width = R.w.toFixed(2) + 'px';
    teamGlow.style.height = R.h.toFixed(2) + 'px';
    teamGlow.style.borderRadius = (R.r || 36).toFixed(2) + 'px';
    teamGlow.style.transform = 'translate(' + R.x.toFixed(2) + 'px,' + R.y.toFixed(2) + 'px)';
  }

  function frame(t) {
    if (!plan) return null;
    var P = plan;
    polaroid(t); chooser(t); flyPhoto(t); teamRing(t);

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
        rip.classList.toggle('sys', !!cr.sys);
        rip.style.opacity = String(.85 * (1 - rq));
        rip.style.transform = 'translate(' + cr.x.toFixed(1) + 'px,' + cr.y.toFixed(1) + 'px) scale(' + lerp(.2, cr.size || 1, out(rq)).toFixed(4) + ')';
        shown = true;
      }
    }
    if (!shown) rip.style.visibility = 'hidden';

    return { cursor: visible && tip ? { x: tip.x, y: tip.y } : null };
  }

  window.__stage = { measure: measure, setup: setup, frame: frame, flight: flight, measurePick: measurePick, glow: glow, photoAt: function (t) { return photoAt(t); } };
})();
