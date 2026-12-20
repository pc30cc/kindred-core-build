/* rf5-voice-note stage (the RESPOK edition of f5-voice-note): the flying mark (RESPOK's
   Thread symbol), the mouse cursor, and the voice made visible (level bars opening in the
   mark's Question pill, the live captions, the waveform with its badge and the glow behind
   the window), drawn per frame. The lockup and its title line are CSS.
   capture.cjs calls __stage.setup(plan) (geometry measured on the real launcher and
   panel, and the timeline), then before every screenshot __stage.frame(t) (the cursor;
   it returns where the cursor's tip is, so the real mouse follows the drawn arrow and
   the widget gets real hover and clicks), __stage.flight(t, launcherBox) and
   __stage.voice(t, audio) (audio: the team's real voice note as the widget's own
   <audio> reports it, so the captions follow its real playback). No timers here:
   everything is a pure function of t (and of what it is handed). */
(function () {
  'use strict';
  var plan = null;
  var fly = document.querySelector('.flymark');
  var cur = document.querySelector('.cursor');
  var rip = document.querySelector('.ripple');
  var logo = document.querySelector('.logo');
  var flyHoles = Array.prototype.slice.call(document.querySelectorAll('.flymark .fh'));
  var logoHoles = Array.prototype.slice.call(document.querySelectorAll('.logo .hr'));
  var waveEl = document.querySelector('.wave');
  var glow = document.querySelector('.vglow');
  var caps = { v: document.querySelector('.cap.cv'), t: document.querySelector('.cap.ct') };
  var words = {
    v: Array.prototype.slice.call(caps.v.querySelectorAll('.w')),
    t: Array.prototype.slice.call(caps.t.querySelectorAll('.w')),
  };

  var badge = document.querySelector('.vbadge');
  var icV = badge.querySelector('.ic-v'), icT = badge.querySelector('.ic-t');
  // the waveform's bars (static DOM, built once): SIDE on each side of the badge
  var SIDE = 18, NBARS = SIDE * 2;
  var bars = [], barDist = [];
  for (var bi = 0; bi < NBARS; bi++) {
    if (bi === SIDE) waveEl.appendChild(document.createElement('b'));   // the badge's room
    var b = document.createElement('i'); waveEl.appendChild(b); bars.push(b);
    barDist.push(bi < SIDE ? SIDE - 1 - bi : bi - SIDE);                // 0 next to the badge
  }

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
  var soft = bez(.4, 0, .2, 1);
  function cubic(p0, p1, p2, p3, k) {
    var u = 1 - k;
    return {
      x: u * u * u * p0.x + 3 * u * u * k * p1.x + 3 * u * k * k * p2.x + k * k * k * p3.x,
      y: u * u * u * p0.y + 3 * u * u * k * p1.y + 3 * u * k * k * p2.y + k * k * k * p3.y,
    };
  }
  // a smooth glide through waypoints (Catmull-Rom, the whole path on one easing)
  function spline(P, k) {
    var n = P.length - 1, L = [0], i;
    for (i = 0; i < n; i++) L.push(L[i] + Math.hypot(P[i + 1].x - P[i].x, P[i + 1].y - P[i].y));
    var s = k * L[n], j = 0;
    while (j < n - 1 && s > L[j + 1]) j++;
    var u = L[j + 1] > L[j] ? clamp((s - L[j]) / (L[j + 1] - L[j]), 0, 1) : 0;
    var p0 = P[Math.max(0, j - 1)], p1 = P[j], p2 = P[j + 1], p3 = P[Math.min(n, j + 2)];
    function cr(a, b, c, d) { return .5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u * u * u); }
    return { x: cr(p0.x, p1.x, p2.x, p3.x), y: cr(p0.y, p1.y, p2.y, p3.y) };
  }
  // a fade window: 0 before a, up over fa, 1 until b, down over fb
  function win(t, a, fa, b, fb) {
    if (t < a || t >= b + fb) return 0;
    var k = t < a + fa ? out(prog(t, a, a + fa)) : 1;
    if (t > b) k *= 1 - soft(prog(t, b, b + fb));
    return k;
  }

  /** The lockup's symbol box (the Thread glyph's own 104x92 viewBox), where the flight starts. */
  function measure() {
    var mk = document.querySelector('.logo .mk-box');
    var r = mk.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  function setup(p) { plan = p; }

  // ─── The mark's voice: level bars in its Question pill ───
  // RESPOK's Thread has no dots (WebYar's mark had three, which f5 turned into sound bars).
  // Here, while the mark "speaks", three level bars open in its Question pill as white
  // cut-outs (the mask's holes), and close to nothing at rest, so the symbol is exactly
  // RESPOK's. Units: the symbol's own 104x92 (the flying mark's viewBox, and the lockup's
  // symbol group before its scale), the pill's centre (31, 21), 42 tall.
  var DOT_X = [19, 31, 43], DOT_Y = 21, BAR_W = 5.4;
  /** How far the bars are open (0 closed … 1 open) at t. */
  function talk(t) {
    var V = plan && plan.voice;
    if (!V) return 0;
    var m = 0;
    // the intro: from the title's arrival, through the flight; quiet again before landing
    m = Math.max(m, soft(prog(t, V.talkIn, V.talkIn + .32)) * (1 - soft(prog(t, V.quietIn, V.quietIn + .24))));
    // the outro: from leaving the launcher until the mark has settled in the lockup
    if (V.talkOut != null) m = Math.max(m, soft(prog(t, V.talkOut, V.talkOut + .3)) * (1 - soft(prog(t, V.quietOut, V.quietOut + .34))));
    return m;
  }
  /** Each bar's height (symbol units) at t: a lively, speech-like bounce, at most 24 of the pill's 42. */
  function barH(i, t) {
    var f = [3.3, 4.7, 3.9][i], ph = [0, 1.9, 3.7][i];
    var env = .62 + .38 * Math.sin(2 * Math.PI * 1.15 * t + i * .8);
    var v = .5 + .5 * Math.sin(2 * Math.PI * f * t + ph + .9 * Math.sin(2 * Math.PI * 1.7 * t + i));
    return 7 + 17 * env * Math.pow(v, 1.15);
  }
  function shapeHoles(rects, t) {
    var m = talk(t);
    for (var i = 0; i < 3; i++) {
      var r = rects[i];
      if (m <= .002) { r.setAttribute('width', '0'); r.setAttribute('height', '0'); continue; }
      var w = BAR_W * Math.min(1, m * 1.5);
      var h = Math.max(w, barH(i, t) * m);
      r.setAttribute('x', (DOT_X[i] - w / 2).toFixed(3));
      r.setAttribute('y', (DOT_Y - h / 2).toFixed(3));
      r.setAttribute('width', w.toFixed(3));
      r.setAttribute('height', h.toFixed(3));
      r.setAttribute('rx', (w / 2).toFixed(3));
    }
  }
  function holes(t) {
    shapeHoles(flyHoles, t);
    shapeHoles(logoHoles, t);
  }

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
   * The mark's flights, as in rs1-widget. On the way in (plan.fly), from the lockup onto
   * the real launcher's glyph (`L`, the launcher's box this frame: its reveal moves it up);
   * its Question pill's level bars are open on the way and closed again just before it lands,
   * and the pill turns white as on the Ink button. On the way back (plan.back), from the
   * resting launcher's glyph up to the centre, talking again.
   */
  function flight(t, L) {
    holes(t);
    var F = plan.fly, B = plan.back;
    logo.classList.toggle('flying', t >= F.start && !(B && t >= B.arrive));
    if (B && t >= B.start && t < B.arrive) {
      var g = B.from, m = B.to;
      var kb = easeInOut(prog(t, B.lift, B.arrive));
      var cg = { x: g.x + g.w / 2, y: g.y + g.h / 2 }, cm = { x: m.x + m.w / 2, y: m.y + m.h / 2 };
      var cb2 = cubic(cg, { x: cg.x + 10, y: cg.y - 420 }, { x: cm.x + 70, y: cm.y - 90 }, cm, kb);
      place(cb2.x, cb2.y, m.w, m.h, lerp(g.w, m.w, kb) / m.w, Math.sin(kb * Math.PI) * 7,
        out(prog(t, B.start, B.start + .14)), 1 - easeInOut(prog(t, B.tint, B.tint + .2)));
      return;
    }
    if (t < F.start || t >= F.end || !L) { fly.style.visibility = 'hidden'; return; }
    var a = F.from, bb = glyphOf(L);
    var k = easeInOut(prog(t, F.start, F.land));
    var ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, cb = { x: bb.x + bb.w / 2, y: bb.y + bb.h / 2 };
    // RESPOK's symbol lifts off the lockup's left (WebYar's mark was on its right): rs1's path,
    // a little up and right first, then down onto the corner from above, over the hero's
    // sky and sea and the right card's picture, clear of the site's words
    var c = cubic(ca, { x: ca.x + 70, y: ca.y - 90 }, { x: cb.x + 10, y: cb.y - 420 }, cb, k);
    place(c.x, c.y, a.w, a.h, lerp(a.w, bb.w, k) / a.w, Math.sin(k * Math.PI) * -7,
      1 - prog(t, F.end - .08, F.end), out(prog(t, F.whiten, F.whiten + .2)));
  }

  // ─── The voice, seen ───
  // A syllable: a quick rise, then a soft decay.
  function syl(x) { return x < 0 ? 0 : x < .05 ? x / .05 : Math.exp(-(x - .05) / .13); }
  /** Syllable onsets of a caption: each word's onset, then its syllables .13 s apart. */
  function syllables(onsets, counts, gap) {
    var s = [];
    for (var i = 0; i < onsets.length; i++) for (var j = 0; j < counts[i]; j++) s.push({ t: onsets[i] + j * gap, a: .78 + .22 * Math.abs(Math.sin(i * 2.3 + j * 1.7)) });
    return s;
  }
  function level(x, sy, end) {
    if (x < -.05 || x > end + .6) return 0;
    var v = 0;
    for (var i = 0; i < sy.length; i++) v += sy[i].a * syl(x - sy[i].t);
    var breath = .07 * prog(x, -.05, .15) * (1 - prog(x, end, end + .5));
    return clamp(v * .85 + breath, 0, 1);
  }
  var SY = null;
  function ensureSy() {
    if (SY || !plan || !plan.voice) return;
    var V = plan.voice;
    SY = { v: syllables(V.v.words, V.v.syl, .14), t: syllables(V.t.words, V.t.syl, .12) };
  }
  // a word lights up in RESPOK's accent as it is said (Ink → #E8452A, between Signal and Signal Deep)
  var INK = [22, 20, 43], LIT = [232, 69, 42];
  // the bars' gradient (top, bottom): the visitor's Ink (the Question pill's), then the team's Signal (the Answer pill's)
  var BAR_V = [[75, 70, 128], [22, 20, 43]], BAR_T = [[255, 122, 92], [211, 54, 26]];
  var RING_V = [48, 44, 89], RING_T = [255, 90, 60];
  function mix(a, b, k) { return 'rgb(' + a.map(function (c, i) { return Math.round(lerp(c, b[i], k)); }).join(',') + ')'; }
  function paintWords(list, x, onsets) {
    for (var i = 0; i < list.length; i++) {
      var on = onsets[i];
      var e = out(prog(x, on - .03, on + .3));
      var h = out(prog(x, on, on + .1)) * (1 - soft(prog(x, on + .32, on + .85)));
      var w = list[i];
      w.style.opacity = e.toFixed(3);
      w.style.transform = 'translateY(' + ((1 - e) * 16).toFixed(2) + 'px)';
      w.style.color = 'rgb(' + INK.map(function (c, k) { return Math.round(lerp(c, LIT[k], h)); }).join(',') + ')';
    }
  }
  // mt: 0 the visitor's (the microphone), 1 the team's (the speaker), crossfaded between
  function paintWave(lv, t, mt, op) {
    waveEl.style.opacity = op.toFixed(3);
    waveEl.style.setProperty('--wt', mix(BAR_V[0], BAR_T[0], mt));
    waveEl.style.setProperty('--wb', mix(BAR_V[1], BAR_T[1], mt));
    icV.style.opacity = (1 - mt).toFixed(3);
    icT.style.opacity = mt.toFixed(3);
    badge.style.opacity = op.toFixed(3);
    badge.style.transform = 'scale(' + (.86 + .14 * op + .08 * lv).toFixed(4) + ')';
    var ring = mix(RING_V, RING_T, mt).replace('rgb(', '').replace(')', '');
    badge.style.boxShadow = '0 0 0 1.5px rgba(22,20,43,.12), 0 0 0 ' + (lv * 16).toFixed(1) + 'px rgba(' + ring + ',' + (.16 * Math.min(1, lv * 2)).toFixed(3) + '), 0 12px 28px rgba(22,20,43,.14)';
    if (op <= 0) return;
    for (var i = 0; i < NBARS; i++) {
      var d = barDist[i];
      // tallest beside the badge, fading outwards, as sound spreading from it
      var c = d / (SIDE * .62);
      var env = .22 + .78 * Math.exp(-c * c);
      var v = .5 + .5 * Math.sin(d * 1.37 + t * 12.1 + (i < SIDE ? 0 : 2.1) + 1.2 * Math.sin(d * .71 + t * 4.3));
      // at rest a quiet waveform, not a dotted rule: 18 px at the ends, about 40 px
      // beside the badge, a slow breath rippling outwards from it
      var ci = d / (SIDE * .48);
      var rest = 18 + 20 * Math.exp(-ci * ci) * (.78 + .22 * Math.sin(2 * Math.PI * .7 * t - d * .42)) + 9 * (.5 + .5 * Math.sin(d * 2.3 + (i < SIDE ? 0 : 1.7))) * (1 - d / (SIDE * 1.5));
      var hh = rest + (124 - rest) * lv * env * (.35 + .65 * v);
      bars[i].style.height = hh.toFixed(1) + 'px';
      bars[i].style.opacity = (.62 + .38 * Math.min(1, lv * 1.8) * (1 - d / (SIDE * 1.6))).toFixed(3);
    }
  }

  /**
   * The band above the window, and the glow behind it. `aud` is the team's voice note as
   * the widget's own <audio> reports it ({ cur, dur, paused }) or null before it exists.
   */
  function voice(t, aud) {
    if (!plan || !plan.voice) return;
    ensureSy();
    var V = plan.voice;

    // the visitor's words, as they are recorded (story time from the recording's start)
    var xv = t - V.v.at;
    var opV = win(t, V.v.at - .12, .3, V.v.out, .3);
    caps.v.style.opacity = opV.toFixed(3);
    paintWords(words.v, xv, V.v.words);
    var lvV = t < V.v.stop ? level(xv, SY.v, V.v.end) : level(xv, SY.v, V.v.end) * (1 - prog(t, V.v.stop, V.v.stop + .2));

    // the team's words, as its voice note really plays (the widget's <audio>)
    var opT = win(t, V.t.in, .32, V.t.out, .34);
    caps.t.style.opacity = opT.toFixed(3);
    var xt = aud && (aud.cur > 0 || !aud.paused) ? aud.cur : (V.t.playedAt != null && t > V.t.playedAt ? 99 : -1);
    paintWords(words.t, xt, V.t.words);
    var lvT = aud && !aud.paused ? level(aud.cur, SY.t, V.t.end) : 0;

    // the waveform and its badge: perched above the window, quiet, from the website's rise
    // until it sinks away; alive with whoever is speaking. The microphone turns into the
    // team's speaker as the team's note arrives (the visitor's voice has been still since the send).
    var who = t < V.t.in ? 'v' : 't';
    var lv = Math.max(lvV, lvT);
    var D = V.device;
    var wOp = win(t, D.in, D.fade, D.out, .32);
    paintWave(lv, t, soft(prog(t, V.t.in - .12, V.t.in + .3)), wOp);
    glow.className = 'vglow ' + who;
    // the glow only while a voice is on (as before: from the recording until the team's note
    // comes, then until that note has played), so the backdrop stays white between them
    var speaking = Math.max(win(t, V.v.at - .05, .3, V.v.out - .2, .26), win(t, V.t.in, .3, V.t.endedAt, .36));
    var gOp = wOp * speaking * (.08 + .72 * lv);
    glow.style.opacity = gOp.toFixed(3);
    glow.style.transform = 'scale(' + (.95 + .07 * lv).toFixed(4) + ')';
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
        tip = m.via ? spline([m.from].concat(m.via, [m.to]), kk) : cubic(m.from, m.c1, m.c2, m.to, kk);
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

  window.__stage = { measure: measure, setup: setup, frame: frame, flight: flight, voice: voice, holes: holes };
})();
