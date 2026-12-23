/* f10-callcenter / rf10-callcenter stage: the line (the story's device), the site's
   entrance, the launcher's landing, the cursor and its ripple, the hand-over to the
   lockup. capture (engine.cjs) calls __stage.setup(plan) once and again when it adds a
   cursor move, then __stage.frame(t) before every screenshot and __stage.after(t) once
   the page's animations are seeked. Pure functions of t: no timers.

   The line. One stroke across the screen, the whole story long:
     hook      a heartbeat: a flat line with a beat travelling along it (a visitor who
               would rather ask out loud);
     landing   the beat lets go of the line as a dot and drops into the corner of the
               site, where the real call button appears;
     waiting   above the site, the line beats like a ring (one beat per ring);
     live      the operator answers and the beat turns into the call's voice: a live
               waveform, moving with the conversation;
     outro     the waveform calms into a flat line that draws itself into the title. */
(function () {
  'use strict';
  var plan = null;
  var B = window.__brand || {};
  var cur = document.querySelector('.cursor');
  var rip = document.querySelector('.ripple');
  var line = document.querySelector('.line path.ln');
  var glow = document.querySelector('.line path.gl');
  var lineBox = document.querySelector('.line');
  var dot = document.querySelector('.drop');
  var host = function () { return document.querySelector('#call-center-widget-host'); };

  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function lerp(a, b, k) { return a + (b - a) * k; }
  function prog(t, t0, t1) { return clamp((t - t0) / (t1 - t0), 0, 1); }
  function bez(x1, y1, x2, y2) {
    function a(p1, p2) { return 1 - 3 * p2 + 3 * p1; }
    function b(p1, p2) { return 3 * p2 - 6 * p1; }
    function c(p1) { return 3 * p1; }
    function at(s, p1, p2) { return ((a(p1, p2) * s + b(p1, p2)) * s + c(p1)) * s; }
    return function (x) {
      if (x <= 0) return 0; if (x >= 1) return 1;
      var lo = 0, hi = 1, s = x;
      for (var j = 0; j < 50; j++) { var v = at(s, x1, x2); if (Math.abs(v - x) < 1e-7) break; if (v < x) lo = s; else hi = s; s = (lo + hi) / 2; }
      return at(s, y1, y2);
    };
  }
  var glide = bez(.45, 0, .2, 1);
  var out = bez(.16, 1, .3, 1);
  var inOut = bez(.65, 0, .35, 1);
  function cubic(p0, p1, p2, p3, k) {
    var u = 1 - k;
    return {
      x: u * u * u * p0.x + 3 * u * u * k * p1.x + 3 * u * k * k * p2.x + k * k * k * p3.x,
      y: u * u * u * p0.y + 3 * u * u * k * p1.y + 3 * u * k * k * p2.y + k * k * k * p3.y,
    };
  }

  // ─── the line's shapes (x in 0..1 along the line, returns y offset in px, up < 0) ───
  // one heartbeat (a PQRST-like blip, centred on c, width w)
  function beat(x, c, w, h) {
    var u = (x - c) / w;
    if (u < -1 || u > 1) return 0;
    // a small dip, the tall spike, a deep dip, a soft hump
    return h * (
      -0.10 * Math.exp(-Math.pow((u + 0.55) / 0.12, 2)) +
       1.00 * Math.exp(-Math.pow((u + 0.08) / 0.07, 2)) +
      -0.42 * Math.exp(-Math.pow((u - 0.10) / 0.07, 2)) +
       0.16 * Math.exp(-Math.pow((u - 0.62) / 0.16, 2)));
  }
  // the call's voice: a band of sines under a speech-like envelope (two voices taking turns)
  function voice(x, t) {
    var env = 0.55 + 0.45 * Math.sin(t * 2.1 + Math.sin(t * 0.7) * 1.4);
    env *= 0.6 + 0.4 * Math.sin(t * 5.3 + 1.1) * Math.sin(t * 1.7);
    env = Math.max(0.18, Math.abs(env));
    var edge = Math.sin(Math.PI * clamp(x, 0, 1));          // pinned at both ends
    var w = Math.sin(x * 38 - t * 9.0) * 0.55 + Math.sin(x * 71 + t * 13.0) * 0.30 + Math.sin(x * 17 - t * 4.0) * 0.45;
    var bump = Math.exp(-Math.pow((x - (0.5 + 0.18 * Math.sin(t * 0.9))) / 0.28, 2));
    return -w * env * edge * (0.35 + 0.65 * bump);
  }

  // where the line is at time t: { y (screen), x0, x1, amp, mode weights }
  function lineAt(t) {
    var P = plan.line;
    var y = P.hookY, x0 = 72, x1 = 1008;
    if (t > P.rise0) y = lerp(P.hookY, P.topY, inOut(prog(t, P.rise0, P.rise1)));
    if (t > P.title0) {
      // the outro: down to the title's place and in to its width
      var k = inOut(prog(t, P.title0, P.title1));
      y = lerp(P.topY, P.endY, k);
      x0 = lerp(72, P.endX0, k); x1 = lerp(1008, P.endX1, k);
    }
    return { y: y, x0: x0, x1: x1 };
  }

  function shape(t) {
    var P = plan.line;
    var L = lineAt(t);
    var N = 220;
    var pts = [];
    // the weights of each mode
    var wBeat = 1 - prog(t, P.live0, P.live0 + 0.6);
    var wVoice = prog(t, P.live0, P.live0 + 0.6) * (1 - prog(t, P.calm0, P.calm1));
    for (var i = 0; i <= N; i++) {
      var x = i / N;
      var yy = 0;
      if (t < P.drop0) {
        // the hook: beats travel right to left (RTL reads from the right) or left to right
        var per = 1.05, sp = (t % per) / per;
        var c = B.rtl ? 1.15 - sp * 1.3 : -0.15 + sp * 1.3;
        yy += beat(x, c, 0.16, -P.hookAmp * out(prog(t, 0.15, 0.6)));
      } else if (t < P.rise1) {
        // the beat has let go (the dot carries it): the line is flat while it rises
      } else if (wBeat > 0) {
        // waiting: one beat per ring, from the centre
        var rp = P.ringPer;
        var ph = ((t - P.rise1) % rp) / rp;
        var cc = 0.5;
        var a = (1 - prog(ph, 0.0, 0.9)) * out(prog(ph, 0, 0.12));
        yy += beat(x, cc, 0.12, -P.ringAmp * a) * wBeat * prog(t, P.rise1, P.rise1 + 0.3);
      }
      if (wVoice > 0) yy += voice(x, t) * P.voiceAmp * wVoice;
      pts.push([lerp(L.x0, L.x1, x), L.y + yy]);
    }
    var d = 'M' + pts.map(function (p) { return p[0].toFixed(1) + ' ' + p[1].toFixed(1); }).join('L');
    return d;
  }

  function setup(p) { plan = p; }

  function frame(t) {
    if (!plan) return null;
    var P = plan;

    // ---- the line ----
    var d = shape(t);
    line.setAttribute('d', d); glow.setAttribute('d', d);
    // drawn in at the start (dash), gone into the title at the end
    var Lp = P.line;
    var draw = out(prog(t, 0.05, 0.75));
    var len = 1400;
    line.style.strokeDasharray = len + ' ' + len;
    line.style.strokeDashoffset = String(len * (1 - draw) * (B.rtl ? -1 : 1));
    glow.style.strokeDasharray = line.style.strokeDasharray;
    glow.style.strokeDashoffset = line.style.strokeDashoffset;
    lineBox.style.opacity = String(1 - prog(t, Lp.title1 - 0.05, Lp.title1 + 0.25));

    // ---- the drop: the beat as a dot, from the line into the launcher ----
    var G = P.launcher;
    if (t >= Lp.drop0 && t < Lp.drop1 + 0.12) {
      var k = prog(t, Lp.drop0, Lp.drop1);
      var from = { x: 540, y: Lp.hookY - Lp.hookAmp * 0.9 };
      var to = { x: G.x + G.w / 2, y: G.y + G.h / 2 };
      var c1 = { x: from.x + (to.x - from.x) * 0.15, y: from.y - 140 };
      var c2 = { x: to.x, y: to.y - 420 };
      var q = cubic(from, c1, c2, to, inOut(k));
      var s = lerp(1, G.w / 44, inOut(k));
      dot.style.visibility = 'visible';
      dot.style.opacity = String(1 - prog(t, Lp.drop1, Lp.drop1 + 0.12));
      dot.style.transform = 'translate(' + (q.x - 22).toFixed(2) + 'px,' + (q.y - 22).toFixed(2) + 'px) scale(' + s.toFixed(4) + ')';
    } else dot.style.visibility = 'hidden';

    // ---- the cursor ----
    var C = P.cursor;
    var tip = null, visible = false, scale = 1, opacity = 1;
    for (var i = 0; i < C.moves.length; i++) {
      var m = C.moves[i];
      if (t < m.t0) { if (!tip) tip = m.from; break; }
      if (t <= m.t1) { tip = cubic(m.from, m.c1, m.c2, m.to, glide(prog(t, m.t0, m.t1))); break; }
      tip = m.to;
    }
    if (t >= C.show && t < C.hide + C.fade) {
      visible = true;
      opacity = t < C.show + .25 ? out(prog(t, C.show, C.show + .25)) : 1;
      if (t > C.hide) opacity = 1 - prog(t, C.hide, C.hide + C.fade);
    }
    for (var j = 0; j < C.clicks.length; j++) {
      var ck = C.clicks[j];
      if (t >= ck.down && t < ck.up + .2) scale = t < ck.up ? lerp(1, .84, out(prog(t, ck.down, ck.down + .07))) : lerp(.84, 1, out(prog(t, ck.up, ck.up + .2)));
    }
    if (visible && tip) {
      cur.style.visibility = 'visible';
      cur.style.opacity = String(opacity);
      cur.style.transform = 'translate(' + (tip.x - 4.9).toFixed(2) + 'px,' + (tip.y - 4).toFixed(2) + 'px) scale(' + scale.toFixed(4) + ')';
    } else cur.style.visibility = 'hidden';
    var shown = false;
    for (var r = 0; r < C.clicks.length; r++) {
      var cr = C.clicks[r];
      if (t >= cr.up && t < cr.up + .45) {
        var rq = prog(t, cr.up, cr.up + .45);
        rip.style.visibility = 'visible';
        rip.style.opacity = String(.85 * (1 - rq));
        rip.style.transform = 'translate(' + cr.x.toFixed(1) + 'px,' + cr.y.toFixed(1) + 'px) scale(' + lerp(.2, 1, out(rq)).toFixed(4) + ')';
        shown = true;
      }
    }
    if (!shown) rip.style.visibility = 'hidden';

    // ---- classes on the story (their CSS animations are born when they appear) ----
    var st = document.querySelector('.story');
    for (var n = 0; n < P.classes.length; n++) st.classList.toggle(P.classes[n].c, t >= P.classes[n].t);
    return { cursor: visible && tip ? { x: tip.x, y: tip.y } : null };
  }

  // after the seek: the widget's own opacity and the launcher's landing (host variables
  // the stage rules in the shadow root read)
  function after(t) {
    if (!plan) return;
    var h = host(); if (!h) return;
    var P = plan;
    var L = P.line;
    // the launcher appears where the dot lands: a pop
    var k = prog(t, L.drop1 - 0.04, L.drop1 + 0.42);
    var s = t < L.drop1 - 0.04 ? 0 : (k < 1 ? 0.6 + 0.4 * bez(.3, 1.6, .5, 1)(k) : 1);
    h.style.setProperty('--story-lo', t < L.drop1 - 0.04 ? '0' : String(Math.min(1, prog(t, L.drop1 - 0.04, L.drop1 + 0.1))));
    h.style.setProperty('--story-ls', s.toFixed(4));
    // the widget leaves before the site at the end
    var e = prog(t, P.end0, P.end0 + 0.4);
    h.style.opacity = e > 0 ? String(1 - e * e * (3 - 2 * e)) : '';
    // the waiting/live label beside the line
    var lb = P.labels;
    for (var i = 0; i < lb.length; i++) {
      var el = document.querySelector('.state .' + lb[i].c);
      var o = prog(t, lb[i].t0, lb[i].t0 + .35) * (1 - prog(t, lb[i].t1, lb[i].t1 + .3));
      el.style.opacity = String(o);
      el.style.transform = 'translateY(' + ((1 - out(prog(t, lb[i].t0, lb[i].t0 + .45))) * 18 + out(prog(t, lb[i].t1, lb[i].t1 + .3)) * -14).toFixed(2) + 'px)';
    }
  }

  window.__stage = { setup: setup, frame: frame, after: after };
})();
