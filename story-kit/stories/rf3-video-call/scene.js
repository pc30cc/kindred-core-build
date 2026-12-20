/* f3-video-call: what the operator's camera sees, as an illustration.
   The story has no camera and no LiveKit server, so the operator's video is a
   canvas: a bright living room with the shop's sofa (sofa.svg, the same artwork
   as the product page), a slow handheld pan, then a close-up of the fabric with
   a swatch fan opening beside the cushion (the push-in happens while the story
   fast-forwards the call, capture.cjs's warp at v 3.15-4.55; the fan opens after
   it, at normal speed). livekit-standin.js publishes
   canvas.captureStream(0)'s track as the operator's camera, and the REAL widget
   shows it in its own <video data-call-remote-video>. No person, no face, no hands.

   Deterministic: capture.cjs calls __f3scene.draw(t) once per story frame with
   the story time, then requestFrame() pushes exactly that frame into the track.
   The widget mirrors remote video (style="transform:scaleX(-1)"), so the frame
   is drawn mirrored here and reads the right way round on screen. */
(function () {
  'use strict';
  var W = 960, H = 1280;
  var out = document.createElement('canvas'); out.width = W; out.height = H;
  var g = out.getContext('2d');
  var world = document.createElement('canvas'); world.width = W; world.height = H;
  var w = world.getContext('2d');
  var sofa = new Image();
  var sofaReady = false;
  sofa.onload = function () { sofaReady = true; };
  sofa.src = 'sofa.svg';
  var track = null;
  var begin = null;

  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function lerp(a, b, k) { return a + (b - a) * k; }
  function prog(t, a, b) { return clamp((t - a) / (b - a), 0, 1); }
  function sine(k) { return 0.5 - 0.5 * Math.cos(Math.PI * k); }
  function cubicIO(k) { return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; }
  function back(k) { var c1 = 1.5, c3 = c1 + 1; return 1 + c3 * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2); }

  // ── the room, in world units (the frame is 960x1280 at zoom 1) ──
  function roundRect(c, x, y, ww, hh, r) {
    c.beginPath();
    c.moveTo(x + r, y); c.lineTo(x + ww - r, y); c.quadraticCurveTo(x + ww, y, x + ww, y + r);
    c.lineTo(x + ww, y + hh - r); c.quadraticCurveTo(x + ww, y + hh, x + ww - r, y + hh);
    c.lineTo(x + r, y + hh); c.quadraticCurveTo(x, y + hh, x, y + hh - r);
    c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y); c.closePath();
  }
  function ellipse(c, x, y, rx, ry) { c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); }

  function wall(c) {
    var wg = c.createLinearGradient(0, -200, 0, 900);
    wg.addColorStop(0, '#F7F3EC'); wg.addColorStop(1, '#EAE2D5');
    c.fillStyle = wg; c.fillRect(-500, -400, W + 1000, 1300);
    // wall panelling below a picture rail
    c.strokeStyle = 'rgba(160,140,110,.16)'; c.lineWidth = 3;
    c.beginPath(); c.moveTo(-500, 196); c.lineTo(W + 500, 196); c.stroke();
    c.strokeStyle = 'rgba(160,140,110,.10)'; c.lineWidth = 2.5;
    for (var i = -3; i < 7; i++) { roundRect(c, 40 + i * 300, 236, 250, 560, 6); c.stroke(); }
    // daylight from a window on the left: a soft slanted beam
    c.save();
    var lg = c.createLinearGradient(-200, 0, 700, 600);
    lg.addColorStop(0, 'rgba(255,252,244,.85)'); lg.addColorStop(.55, 'rgba(255,250,238,.25)'); lg.addColorStop(1, 'rgba(255,250,238,0)');
    c.fillStyle = lg;
    c.beginPath(); c.moveTo(-500, -400); c.lineTo(380, -400); c.lineTo(760, 900); c.lineTo(-500, 900); c.closePath(); c.fill();
    c.restore();
  }

  function floor(c) {
    var fg = c.createLinearGradient(0, 900, 0, 1500);
    fg.addColorStop(0, '#D9B88E'); fg.addColorStop(1, '#C49A6A');
    c.fillStyle = fg; c.fillRect(-500, 896, W + 1000, 700);
    // planks, converging a little towards the room's far wall
    c.strokeStyle = 'rgba(120,80,40,.16)'; c.lineWidth = 2;
    for (var i = -12; i <= 12; i++) {
      c.beginPath(); c.moveTo(480 + i * 70, 900); c.lineTo(480 + i * 70 * 1.9, 1500); c.stroke();
    }
    c.strokeStyle = 'rgba(120,80,40,.08)';
    [960, 1040, 1150, 1290].forEach(function (y, k) {
      for (var j = -6; j < 8; j++) {
        var x = 480 + (j + (k % 2) * 0.5) * 70 * (1 + (y - 900) / 600 * 0.9);
        c.beginPath(); c.moveTo(x, y - 18); c.lineTo(x, y + 18); c.stroke();
      }
    });
    // skirting board
    c.fillStyle = '#FCFAF6'; c.fillRect(-500, 872, W + 1000, 28);
    c.fillStyle = 'rgba(120,90,50,.16)'; c.fillRect(-500, 898, W + 1000, 4);
    // rug
    ellipse(c, 480, 1002, 520, 92); c.fillStyle = '#EFE8DC'; c.fill();
    c.lineWidth = 8; c.strokeStyle = '#D8C9B1'; c.stroke();
    ellipse(c, 480, 1002, 470, 74); c.lineWidth = 3; c.strokeStyle = 'rgba(190,168,132,.55)'; c.stroke();
  }

  function art(c) {
    // a framed print above the sofa: oak frame, white mat, an abstract arch and sun
    c.save();
    c.shadowColor = 'rgba(80,60,30,.22)'; c.shadowBlur = 24; c.shadowOffsetY = 10;
    roundRect(c, 330, 246, 300, 224, 6); c.fillStyle = '#B98A5C'; c.fill();
    c.restore();
    roundRect(c, 344, 260, 272, 196, 3); c.fillStyle = '#FBF9F5'; c.fill();
    c.save(); roundRect(c, 376, 286, 208, 144, 2); c.clip();
    c.fillStyle = '#F1E8DA'; c.fillRect(376, 286, 208, 144);
    c.fillStyle = '#B8B3D6'; c.beginPath(); c.moveTo(396, 430); c.lineTo(396, 380); c.arc(446, 380, 50, Math.PI, 0); c.lineTo(496, 430); c.closePath(); c.fill();
    c.fillStyle = '#D9774F'; c.beginPath(); c.arc(530, 340, 30, 0, Math.PI * 2); c.fill();
    c.strokeStyle = '#4A4577'; c.lineWidth = 4; c.beginPath(); c.moveTo(470, 430); c.quadraticCurveTo(520, 384, 584, 404); c.stroke();
    c.restore();
  }

  function lamp(c) {
    // a floor lamp on the right, its shade lit
    var gl = c.createRadialGradient(895, 400, 10, 895, 420, 300);
    gl.addColorStop(0, 'rgba(255,226,160,.55)'); gl.addColorStop(1, 'rgba(255,226,160,0)');
    c.fillStyle = gl; c.fillRect(560, 100, 700, 700);
    c.strokeStyle = '#2B2B2E'; c.lineWidth = 7; c.lineCap = 'round';
    c.beginPath(); c.moveTo(895, 380); c.lineTo(895, 948); c.stroke();
    ellipse(c, 895, 952, 40, 9); c.fillStyle = '#2B2B2E'; c.fill();
    c.beginPath(); c.moveTo(852, 296); c.lineTo(938, 296); c.lineTo(968, 392); c.lineTo(822, 392); c.closePath();
    var sg = c.createLinearGradient(0, 296, 0, 392); sg.addColorStop(0, '#FFF6E4'); sg.addColorStop(1, '#F3E2C2');
    c.fillStyle = sg; c.fill();
    ellipse(c, 895, 392, 73, 8); c.fillStyle = 'rgba(255,214,140,.9)'; c.fill();
  }

  function plant(c) {
    // a potted plant on the left
    var leaves = [
      [96, 640, 44, 120, -0.55, '#2F6B4F'], [140, 600, 40, 128, -0.15, '#3E8A62'], [60, 700, 40, 104, -0.95, '#3E8A62'],
      [178, 660, 38, 112, 0.35, '#2F6B4F'], [120, 700, 36, 96, -0.3, '#4C9A70'], [196, 720, 32, 90, 0.7, '#3E8A62'],
    ];
    c.strokeStyle = '#2C5A44'; c.lineWidth = 4;
    leaves.forEach(function (l) { c.beginPath(); c.moveTo(118, 840); c.quadraticCurveTo(l[0] + 6, l[1] + 120, l[0], l[1] + l[3] * 0.6); c.stroke(); });
    leaves.forEach(function (l) {
      c.save(); c.translate(l[0], l[1]); c.rotate(l[4]);
      ellipse(c, 0, 0, l[2], l[3]); c.fillStyle = l[5]; c.fill();
      c.strokeStyle = 'rgba(255,255,255,.22)'; c.lineWidth = 3; c.beginPath(); c.moveTo(0, l[3] * 0.85); c.lineTo(0, -l[3] * 0.8); c.stroke();
      c.restore();
    });
    c.beginPath(); c.moveTo(62, 828); c.lineTo(176, 828); c.lineTo(162, 952); c.lineTo(76, 952); c.closePath();
    var pg = c.createLinearGradient(62, 0, 176, 0); pg.addColorStop(0, '#D88762'); pg.addColorStop(1, '#B9623F');
    c.fillStyle = pg; c.fill();
    c.fillStyle = 'rgba(255,255,255,.18)'; c.fillRect(64, 828, 110, 10);
  }

  function sofaAndShadow(c) {
    c.save();
    c.filter = 'blur(10px)';
    ellipse(c, 480, 958, 410, 22); c.fillStyle = 'rgba(70,45,20,.28)'; c.fill();
    c.restore();
    if (sofaReady) c.drawImage(sofa, 80, 560, 800, 400);
  }

  // the swatch fan, leaning on the right back cushion, its pivot on the seat
  var CHIPS = [
    { c1: '#5E7487', c2: '#4A5E70' },   // slate
    { c1: '#D57A57', c2: '#BC6040' },   // terracotta
    { c1: '#E3D0AE', c2: '#CDB690' },   // sand
    { c1: '#E2B455', c2: '#C69434' },   // mustard
    { c1: '#4C4689', c2: '#342E69' },   // the sofa's own velvet (indigo), on top
  ];
  function swatches(c, v) {
    var px = 664, py = 838;
    for (var i = 0; i < CHIPS.length; i++) {
      var k = back(prog(v, 4.75 + i * 0.1, 5.45 + i * 0.1));
      var open = (i - 2) * 0.27;                 // -0.54 … +0.54 rad
      var a = lerp((i - 2) * 0.07 - 0.12, open, k);   // closed: the edges of every colour peek out
      c.save(); c.translate(px, py); c.rotate(a);
      c.shadowColor = 'rgba(40,30,20,.28)'; c.shadowBlur = 10; c.shadowOffsetX = 3; c.shadowOffsetY = 4;
      roundRect(c, -24, -176, 48, 186, 14);
      var cg = c.createLinearGradient(-24, 0, 24, 0); cg.addColorStop(0, CHIPS[i].c1); cg.addColorStop(1, CHIPS[i].c2);
      c.fillStyle = cg; c.fill();
      c.shadowColor = 'transparent';
      // woven texture and a stitched edge
      c.save(); roundRect(c, -24, -176, 48, 186, 14); c.clip();
      c.strokeStyle = 'rgba(255,255,255,.10)'; c.lineWidth = 1.4;
      for (var y = -190; y < 20; y += 6) { c.beginPath(); c.moveTo(-30, y); c.lineTo(30, y + 22); c.stroke(); }
      c.restore();
      c.setLineDash([5, 5]); c.strokeStyle = 'rgba(255,255,255,.35)'; c.lineWidth = 1.5;
      roundRect(c, -18, -170, 36, 150, 10); c.stroke(); c.setLineDash([]);
      c.restore();
    }
    // the screw that holds the fan
    ellipse(c, px, py, 11, 11); c.fillStyle = '#D9DEE4'; c.fill();
    ellipse(c, px, py, 5, 5); c.fillStyle = '#9AA3AE'; c.fill();
  }

  function drawWorld(c, v) {
    wall(c); art(c); lamp(c); floor(c); plant(c); sofaAndShadow(c); swatches(c, v);
  }

  // ── the camera: a slow handheld pan, then a push-in to the fabric ──
  var KEYS = [
    { v: 0.0, cx: 548, cy: 706, z: 1.02 },
    { v: 3.15, cx: 452, cy: 694, z: 1.13 },
    { v: 4.55, cx: 626, cy: 748, z: 1.88 },
    { v: 11.0, cx: 640, cy: 758, z: 1.98 },
  ];
  function camera(v) {
    var a = KEYS[0], b = KEYS[1], k = 0;
    if (v <= KEYS[0].v) { a = b = KEYS[0]; }
    else if (v >= KEYS[KEYS.length - 1].v) { a = b = KEYS[KEYS.length - 1]; }
    else {
      for (var i = 0; i < KEYS.length - 1; i++) { if (v >= KEYS[i].v && v <= KEYS[i + 1].v) { a = KEYS[i]; b = KEYS[i + 1]; break; } }
      k = prog(v, a.v, b.v);
      k = a === KEYS[1] ? cubicIO(k) : a === KEYS[0] ? sine(k) : k;
    }
    return {
      // a hand holding a phone: small, slow, never quite still
      cx: lerp(a.cx, b.cx, k) + 4 * Math.sin(v * 1.3) + 2 * Math.sin(v * 2.9 + 1),
      cy: lerp(a.cy, b.cy, k) + 3 * Math.sin(v * 1.7 + 0.5) + 1.5 * Math.sin(v * 3.3),
      z: lerp(a.z, b.z, k),
      rot: 0.004 * Math.sin(v * 1.1 + 0.3),
    };
  }

  function draw(t) {
    if (begin == null) begin = t;
    var v = t - begin;
    var cam = camera(v);
    w.setTransform(1, 0, 0, 1, 0, 0);
    w.fillStyle = '#0d0d0f'; w.fillRect(0, 0, W, H);
    w.save();
    w.translate(W / 2, H / 2); w.rotate(cam.rot); w.scale(cam.z, cam.z); w.translate(-cam.cx, -cam.cy);
    drawWorld(w, v);
    w.restore();
    // a lens: soft vignette
    var vg = w.createRadialGradient(W / 2, H / 2, H * 0.32, W / 2, H / 2, H * 0.78);
    vg.addColorStop(0, 'rgba(30,20,10,0)'); vg.addColorStop(1, 'rgba(30,20,10,.22)');
    w.fillStyle = vg; w.fillRect(0, 0, W, H);

    // the stream opening: exposure comes up, focus hunts once, then locks
    var blur = v < 0.5 ? lerp(12, 0, sine(prog(v, 0, 0.5))) : v < 0.62 ? lerp(0, 2.4, prog(v, 0.5, 0.62)) : lerp(2.4, 0, sine(prog(v, 0.62, 0.86)));
    var dark = 1 - sine(prog(v, 0.05, 0.45));
    g.setTransform(-1, 0, 0, 1, W, 0);      // mirrored: the widget flips it back
    g.filter = blur > 0.05 ? 'blur(' + blur.toFixed(2) + 'px)' : 'none';
    g.drawImage(world, 0, 0);
    g.filter = 'none';
    if (dark > 0.001) { g.fillStyle = 'rgba(13,13,15,' + dark.toFixed(3) + ')'; g.fillRect(0, 0, W, H); }
    if (track && track.readyState === 'live') track.requestFrame();
  }

  window.__f3scene = {
    /** The operator's camera track (canvas.captureStream(0): a frame only when draw() asks). */
    track: function () {
      if (!track) track = out.captureStream(0).getVideoTracks()[0];
      return track;
    },
    draw: draw,
    live: function () { return !!track && track.readyState === 'live'; },
    ready: function () { return sofaReady; },
    canvas: out,
  };
})();
