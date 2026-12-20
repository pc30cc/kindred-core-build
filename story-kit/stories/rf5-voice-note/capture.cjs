#!/usr/bin/env node
// rf5-voice-note: the RESPOK edition of f5-voice-note (RESPOK.md): a voice message in
// RESPOK's REAL chat widget (the International edition, template t1-intl, RESPOK's launcher),
// recorded frame by frame as a 1080x1920 story. Its RESPOK parts follow rs1-widget (the RESPOK
// base); everything below that names WebYar's look or Persian words describes f5, the original.
//
// The page is rf5-voice-note/index.html (the white kit backdrop, the logo build with
// its tagline and title line, a travel agency's website, the live captions and the
// waveform of each voice, the flying mark whose dots become sound bars, and a drawn
// mouse cursor). Into it the repository's own public/widget/loader.js boots exactly as on
// a customer's site: POST /api/widget/boot (answered here, with webyar.ai's look:
// template t1 and its options, the brand colour, voice notes on as a workspace that
// enabled them has them), the launcher, then on the first intent the registry, the
// t1 renderer, runtime.js and its modules, all served from the local checkout.
// Every API call is answered in memory and everything else is aborted, so nothing
// leaves the machine and no real conversation exists.
//
// The voice note goes through the widget's own path: the cursor clicks the real
// microphone (navigator.mediaDevices.getUserMedia, Chromium's fake microphone), the
// composer turns into t1's recording bar (its red dot, its clock, its bars), and the
// cursor clicks its real send (the `recSend` feature: stop and send in one tap).
// runtime.js then uploads the recording as an attachment: POST
// /api/widget/attachments/init and /attachments/:id/upload (base64 JSON), and sends
// it with POST /api/widget/message; the bubble's player reads it back from GET
// /api/widget/attachments/:id (answered here with the same bytes). The team answers
// with a voice note of its own (a message row with an audio attachment, over a
// stand-in realtime driver), and the cursor presses that bubble's real play button.
//
// Two stand-ins, for exactly the media APIs the widget calls, because real media
// runs on the wall clock and this recording runs on a virtual one:
//   MediaRecorder: start() notes the (virtual) time, stop() hands back a blob of
//     exactly the recorded length through the real BlobEvent and stop events. It
//     reports 'audio/mp4', the type Safari's (and so an iPhone visitor's) recorder
//     gives a `new MediaRecorder(stream)` with no options, which is what runtime.js
//     constructs; the widget names it after its own voice-message label, .m4a (AUDIO_EXT_BY_MIME).
//   HTMLMediaElement: src, play(), pause(), paused, currentTime, duration, buffered,
//     readyState and the media events, driven by the page's (virtual) timers.
//   The bytes inside are a small PCM WAV (the stand-ins' own payload: the stand-in
//   <audio> reads its length from that header); neither the widget nor the server
//   route looks inside the bytes (widgetAttachments.ts sends them back `nosniff`).
//
// Time is virtual. page.clock freezes the widget's timers; each frame the clock
// advances to the next scripted event (which runs at its own moment: a click lands
// when it lands, not on the next frame), then to the frame, and every CSS animation
// and transition in the page and in the widget's shadow root is paused and set to
// (now − the moment it began: the event that started it, or the frame it first
// showed in). So the motion is the widget's own, frame-exact, whatever the
// machine's speed.
//
// Usage: node rf5-voice-note/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames]
//   outdir defaults to out/rf5-voice-note (relative to the stories folder).
//   --only renders just those moments as PNGs (stills; the whole timeline still runs).
// Env: PW (playwright package path), CHROME (browser executable), REPO (the checkout).
const path = require('path');
const fs = require('fs');
const kit = require('../kit/widget-story.cjs');
const { opt, has, FPS } = kit;
const NAME = 'rf5-voice-note';
const DIR = '/rf5-voice-note/';

// ─── The site the story pretends to be on (reserved name, never resolves) ───
const ORIGIN = 'https://travel.example';
const WS = '5f0c3a2e-8b1d-4c6e-9a7f-2d4b6e8f0a1c';
const CLOCK_START = '2026-12-16T10:41:00Z'; // 10:41 AM in London (the visitor's zone, contextOptions)
const ATT_VISITOR = '3c9d2b7e-41a6-4f0b-9e2d-6a8c5f1e7b40';
const ATT_TEAM = 'a7e41c2d-5b3f-4e8a-9c6d-2f1b8e0a4d93';
// The team's voice note, seconds: just over 3, so the player's floored label shows
// "0:03 / 0:03" only in its last tenth, not while the note still plays.
const TEAM_NOTE_S = 3.1;
const HOLD = 0.07;                 // a click: press → release (the first frame after it is 30 ms into what it starts)

// ─── Geometry (story px) ───
const ZOOM = 2.05;                 // the widget at 2.05x: its 14.5px message text reads ~30px
const HOST = { x: 48, y: 554, w: 984, h: 1052 }; // the browser window's page area (stage.css .site .page)
const PANEL_H = 456;               // the panel's own max-height (CSS px): a browser window ~574px tall

// ─── What each voice says (the stage's captions; seconds from the voice's start) ───
// English words and syllables (f5's Persian re-timed): the visitor casual, the team polite.
const VOICE = {
  v: { words: [0.25, 0.82, 1.08, 1.3, 1.48, 1.84, 2.0, 2.18, 2.62], syl: [1, 2, 1, 1, 1, 1, 1, 2, 1], end: 3.05 }, // "Hi! Any room for two on the Bali tour?"
  t: { words: [0.12, 0.62, 1.04, 1.22, 1.46, 1.88, 2.05, 2.26], syl: [1, 1, 1, 1, 1, 1, 1, 2], end: 2.8 },        // "Hi! Yes, we have two for the weekend."
};

// ─── The timeline (story seconds; the moments a click lands are on frames) ───
const F = (x) => Math.round(x * 30) / 30;
// The site comes in only once the lockup's word, tagline and title line have gone
// (all fade 3.3 → 3.62 s; stage.css .site rises from 3.62 s), and the mark leaves the
// lockup as they fade, as in s1 (3.4 → 4.28), so it never rests on the website.
const T = {
  talkIn: 2.55,              // the lockup's dots start to speak as the title arrives (2.2 → 3.05)
  device: 3.75,              // the voice's badge and its quiet waveform perch above the window as the site rises
  fly: { start: 3.4, land: 4.28 },    // the mark leaves the lockup and lands on the launcher's glyph
  quietIn: 3.95,             // its bars are dots again before it lands
  enter: 4.0,                // the launcher's first reveal: the loader's playFabEntry rise (280 ms), done as the mark lands (rs1)
  cursorShow: 4.6,
  move1: [4.65, 5.5],        // to the launcher (real hover on arrival)
  click1: F(5.9),            // press; release HOLD later → the real widget opens
  move2: [6.53, 7.05],       // to the home view's start-a-conversation button
  click2: F(7.17),
  move3: [7.4, 8.0],         // to the microphone
  click3: F(8.15),           // press; release → recording
};
T.rec = T.click3 + HOLD;              // the release: the recording starts (getUserMedia answers at once)
T.sendDown = F(T.rec + 4.1);          // the press on the recording bar's send
T.send = T.sendDown + HOLD;           // its release: stop, upload, send
T.seen = T.send + 0.65;               // the team has heard it
T.team = F(T.send + 1.2);             // the team's voice note arrives
T.playDown = F(T.send + 2.4);
T.play = T.playDown + HOLD;           // the release on its play button: it plays
T.played = T.play + TEAM_NOTE_S;      // and ends
const END = {
  read: 0.32,     // the end of the team's note → the cursor heads for the X
  toX: 0.95,      // the cursor's glide to the panel's X (round the two notes)
  press: 0.13,    // arrival → press
  beat: 1.2,      // release → the mark leaves the launcher (close, the launcher's return, a calm beat)
  flight: 1.2,    // the hand-over and the flight back to the centre
  rebuild: 2.3,   // the lockup builds again: the tagline by 1.95, the title line by 2.15, its microphone's wiggle by 2.3
  hold: 2.3,      // the final lockup and title, still (s1 holds 2.3 s; SERIES-FIX §2: 2.0–2.5)
};

function buildEvents() {
  const ev = [];
  const at = (t, kind, data) => ev.push({ t: Math.round(t * 1000) / 1000, kind, data });
  at(T.enter, 'reveal');     // RESPOK's button has no ping
  at(T.click1, 'down');
  at(T.click1 + HOLD, 'up');
  at(T.move2[0] - 0.02, 'measure-start');
  at(T.click2, 'down');
  at(T.click2 + HOLD, 'up');
  at(T.move3[0] - 0.02, 'measure-mic');
  at(T.click3, 'down');
  at(T.rec, 'up');
  at(T.rec + 3.25, 'measure-send');
  at(T.sendDown, 'down');
  at(T.send, 'up');
  at(T.send + 0.25, 'release', 'media:' + ATT_VISITOR);
  at(T.seen, 'seen');
  at(T.team, 'team-voice');
  at(T.team + 0.28, 'release', 'media:' + ATT_TEAM);
  at(T.team + 0.3, 'measure-play');
  at(T.playDown, 'down');
  at(T.play, 'up');
  // ── the ending ──
  T.cursor2 = T.played + END.read;
  T.poster = F(T.play + 2.66);         // the team's note playing, every word said, "weekend." lit, the wave at its peak
  T.move4 = [T.cursor2, T.cursor2 + END.toX];   // to the X
  T.click4 = F(T.move4[1] + END.press);
  const up4 = T.click4 + HOLD;
  T.move5 = [up4 + 0.1, up4 + 0.8];               // the hand relaxes, the arrow fades
  T.cursorHide = up4 + 0.15;
  const b0 = up4 + END.beat;
  T.back = { start: b0, tint: b0 + 0.16, lift: b0 + 0.28, arrive: b0 + END.flight };
  T.end = T.back.arrive + END.rebuild + END.hold;
  at(T.move4[0] - 0.02, 'measure-close');
  at(T.click4, 'down');
  at(up4, 'up');
  at(T.cursorHide + 0.5, 'park');
  at(b0 + 0.14, 'launcher-class', 's1-covered');  // the drawn white Question pill now covers the real glyph exactly: hide it under it (kit.COVERED_RPK)
  at(b0 + 0.18, 'launcher-class', 's1-exit');     // the button shrinks away under the mark (kit.EXIT_RPK)
  at(b0 + 0.2, 'story-class', 'ending');        // the website sinks away (gone before the mark, growing, crosses its words)
  at(T.back.arrive, 'story-class', 'rebuild');  // the lockup's own mark takes over; the word and line return
  ev.sort((a, b) => a.t - b.t);
  return ev;
}

// ─── The widget's config (server/services/widget/configSnapshot.ts's shape) ───
function widgetConfig() {
  const w = (f) => (f ? `${ORIGIN}/widget/${f}` : null);
  return {
    enabled: true,
    workspaceId: WS,
    apiBase: ORIGIN,
    assetBase: ORIGIN,
    debugMode: false,
    brandName: 'RESPOK',
    platformName: 'RESPOK',
    // configSnapshot.ts: the International template credits the platform with its horizontal logo
    poweredBy: { text: 'Powered by', brand: 'RESPOK', url: 'https://respok.app', logo: `${ORIGIN}/brand/intl/respok-thread-horizontal-color.svg` },
    showPoweredBy: true,
    edition: 'international',
    platformBrandName: 'RESPOK',
    // shared/widgetTemplates.ts widgetDateHints('international'): Gregorian in the visitor's zone
    calendar: 'gregorian',
    timeZone: null,
    // The seeded colour: "uncustomised", which the widget reads as the brand's own
    // (shared/widgetColor.ts): RESPOK's Ink rpk-kit-brand launcher and Ink accent.
    primaryColor: '#3B82F6',
    secondaryColor: '#6366f1',
    // The workspace's own logo (respok.app's workspace is RESPOK): the Thread symbol on a Paper tile.
    logoUrl: `${ORIGIN}${DIR}workspace-logo.svg`,
    launcherText: 'Chat with us',
    welcomeMessage: 'Hello! How can we help you?',
    replyTimeText: null,
    greetingMessage: '',
    placeholderText: '',
    offlineMessage: '',
    position: 'bottom-right',
    locale: 'en',
    widgetLanguage: 'en',
    theme: 'modern',
    fab: { icon: 'chat', helpIcon: 'help_circle', shape: 'circle', label: '', chatLabel: '', helpLabel: '', scale: 100, iconColor: '#ffffff', textColor: '#ffffff', animation: false, imageUrl: null },
    features: { chat: true, knowledgeBase: true, visitorTracking: false },
    preChat: null,
    availability: { state: 'online', liveChatEnabled: true, next_open_at: null },
    // configSnapshot.ts: attachments as the workspace set them, and voice notes
    // (ws.voice_notes_enabled), the independent toggle this story is about.
    attachments: { enabled: true, maxSizeMb: 10, allowedMimes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf', 'text/plain'], maxCount: 1, voiceNotesEnabled: true },
    composer: { emojiEnabled: true },
    readReceipts: { enabled: true },
    supportMode: 'human_first',
    defaultMode: 'chat',
    mobileBehavior: 'bottom_sheet',
    autoOpenDelay: 0,
    showLogo: true,
    showTeamAvatars: true,
    workspaceName: 'RESPOK',
    teamMembers: TEAM,
    onlineOperators: 0,
    templateId: 't1-intl',
    templateOptions: TEMPLATE_OPTIONS,
    runtimeUrl: w('runtime.js'),
    styleUrl: w('runtime.css'),
    callRuntimeUrl: w('runtime-call.js'),
    presentationRegistryUrl: w('presentation-registry.js'),
    presentationUrl: w('presentation-t1.js'),
    presentationStyleUrl: w('presentation-t1.css'),
    presentationSkinUrl: w('presentation-t1-intl.css'),
    presentationFontsUrl: w('presentation-default-fonts.css'),
    livekitSdkUrl: null,
    modules: {
      chat: w('runtime-chat.js'),
      kb: w('runtime-kb.js'),
      ext: w('runtime-ext.js'),
      emoji: w('runtime-emoji.js'),
      late: w('runtime-late.js'),
      extras: w('presentation-t1-x.js'),
      rt_resolver: w('runtime-rt-resolver.js'),
      rt_centrifugo: w('runtime-rt-centrifugo.js'),
      rt_supabase: w('runtime-rt-supabase.js'),
    },
    smart: { enabled: false, engineUrl: null, rules: [], aiProactive: { enabled: false, mode: 'off' } },
    aiAgent: { visitorFacing: false, providerReady: false, introCapable: false },
  };
}
// webyar.ai's options, less the one topic chip (the visitor speaks instead of picking one); t1-intl reads the
// same options (its logoDirection left out: Thread, the launcher's own).
const TEMPLATE_OPTIONS = { navStyle: 'vb', navMode: 'active', topics: [], prechatMode: 'card', csat: true, transcriptEmail: false };
const TEAM = [
  { name: '', avatar: null, online: true },
  { name: '', avatar: null, online: true },
  { name: '', avatar: null, online: true },
];
const OPERATOR = { name: '', avatar: null, online: true };

/** A realtime driver standing in for Centrifugo: it only carries the team's messages and its read mark. */
const FAKE_DRIVER = `window.__gs_mod_rt_centrifugo = { create: function (ctx, resolved, hooks) {
  window.__gsTyping = function (p) { hooks.onTyping({ payload: p || { actor: 'agent' } }); };
  window.__gsMessage = function (rows) { hooks.onMessage({ messages: rows }); };
  window.__gsSeen = function (p) { hooks.onSeen && hooks.onSeen(p); };
  return {
    connect: function () { hooks.onConnectionState('online'); },
    disconnect: function () {},
    subscribeConversation: function (cid) { setTimeout(function () { hooks.onSubscribed && hooks.onSubscribed({ conversationId: cid }); }, 0); },
    unsubscribeConversation: function () {},
    sendTyping: function () {},
    getCapabilities: function () { return { supportsTyping: true, supportsRealtime: true }; },
    hasCapability: function (k) { return k === 'supportsTyping' || k === 'supportsRealtime'; },
    getDriverName: function () { return 'centrifugo'; }
  };
} };`;

/**
 * The media stand-ins (see the header): installed before the page's own scripts.
 * A function, serialised into the page by addInitScript.
 */
function mediaStandIns() {
  const RATE = 8000;
  // The recording's bytes: a small PCM WAV (8 kHz mono, a soft voiced hum in
  // syllable-like pulses), the stand-ins' own payload, handed over as the recorder's type.
  const TYPE = 'audio/mp4';
  function wav(ms) {
    const n = Math.max(1, Math.round(RATE * ms / 1000));
    const buf = new ArrayBuffer(44 + n * 2);
    const v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      const t = i / RATE;
      const env = Math.max(0, Math.sin(2 * Math.PI * 3.1 * t)) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 0.7 * t));
      const s = Math.sin(2 * Math.PI * 165 * t) + 0.5 * Math.sin(2 * Math.PI * 330 * t) + 0.25 * Math.sin(2 * Math.PI * 495 * t);
      v.setInt16(44 + i * 2, Math.round(3000 * env * s), true);
    }
    return new Blob([buf], { type: TYPE });
  }

  // ── MediaRecorder ──
  class StoryMediaRecorder extends EventTarget {
    constructor(stream) {
      super();
      this.stream = stream; this.state = 'inactive'; this.mimeType = TYPE;
      this.audioBitsPerSecond = RATE * 16; this._t0 = 0;
    }
    static isTypeSupported(type) { return /^audio\/mp4\b/.test(String(type)); }
    start() {
      if (this.state !== 'inactive') throw new DOMException('recording', 'InvalidStateError');
      this.state = 'recording'; this._t0 = Date.now();
      setTimeout(() => this.dispatchEvent(new Event('start')), 0);
    }
    stop() {
      if (this.state === 'inactive') return;
      this.state = 'inactive';
      const blob = wav(Date.now() - this._t0);
      setTimeout(() => {
        this.dispatchEvent(new BlobEvent('dataavailable', { data: blob }));
        this.dispatchEvent(new Event('stop'));
      }, 0);
    }
    pause() {} resume() {} requestData() {}
  }
  Object.defineProperty(window, 'MediaRecorder', { value: StoryMediaRecorder, configurable: true, writable: true });

  // ── HTMLMediaElement ──
  const blobs = new Map();
  const createObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = function (obj) { const u = createObjectURL(obj); if (obj instanceof Blob) blobs.set(u, obj); return u; };
  const P = HTMLMediaElement.prototype;
  const S = new WeakMap();
  const st = (el) => { let s = S.get(el); if (!s) { s = { src: '', dur: NaN, cur: 0, paused: true, ended: false, ready: 0, t0: 0, c0: 0, timer: null, gen: 0 }; S.set(el, s); } return s; };
  const fire = (el, type) => el.dispatchEvent(new Event(type));
  const pos = (el, s) => (s.paused ? s.cur : Math.min(s.dur, s.c0 + ((Date.now() - s.t0) / 1000) * (el.playbackRate || 1)));
  const stopTimer = (s) => { if (s.timer) { clearInterval(s.timer); s.timer = null; } };
  function wavSeconds(ab) {
    const v = new DataView(ab);
    const tag = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
    if (ab.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return NaN;
    let o = 12, byteRate = 0;
    while (o + 8 <= ab.byteLength) {
      const id = tag(o), size = v.getUint32(o + 4, true);
      if (id === 'fmt ') byteRate = v.getUint32(o + 16, true);
      if (id === 'data') return byteRate ? size / byteRate : NaN;
      o += 8 + size + (size & 1);
    }
    return NaN;
  }
  Object.defineProperty(P, 'src', {
    configurable: true,
    get() { return st(this).src; },
    set(value) {
      const s = st(this), el = this;
      stopTimer(s);
      s.src = String(value || ''); s.gen++; s.dur = NaN; s.cur = 0; s.paused = true; s.ended = false; s.ready = 0;
      if (!s.src) return;
      const g = s.gen;
      const b = blobs.get(s.src);
      (b ? b.arrayBuffer() : fetch(s.src).then((r) => r.arrayBuffer())).then((ab) => {
        if (g !== s.gen) return;
        const d = wavSeconds(ab);
        if (!isFinite(d)) { fire(el, 'error'); return; }
        s.dur = d; s.ready = 4;
        ['loadstart', 'durationchange', 'loadedmetadata', 'loadeddata', 'canplay', 'canplaythrough'].forEach((x) => fire(el, x));
      }).catch(() => { if (g === s.gen) fire(el, 'error'); });
    },
  });
  Object.defineProperty(P, 'currentSrc', { configurable: true, get() { return st(this).src; } });
  Object.defineProperty(P, 'duration', { configurable: true, get() { return st(this).dur; } });
  Object.defineProperty(P, 'paused', { configurable: true, get() { return st(this).paused; } });
  Object.defineProperty(P, 'ended', { configurable: true, get() { return st(this).ended; } });
  Object.defineProperty(P, 'readyState', { configurable: true, get() { return st(this).ready; } });
  Object.defineProperty(P, 'buffered', {
    configurable: true,
    get() { const d = st(this).dur; const ok = isFinite(d); return { length: ok ? 1 : 0, start() { return 0; }, end() { return d; } }; },
  });
  Object.defineProperty(P, 'currentTime', {
    configurable: true,
    get() { return pos(this, st(this)); },
    set(value) {
      const s = st(this);
      s.cur = Math.max(0, Math.min(isFinite(s.dur) ? s.dur : 0, Number(value) || 0));
      s.ended = false;
      if (!s.paused) { s.c0 = s.cur; s.t0 = Date.now(); }
      fire(this, 'seeking'); fire(this, 'timeupdate'); fire(this, 'seeked');
    },
  });
  P.play = function () {
    const s = st(this), el = this;
    if (!s.src || !s.ready) return Promise.reject(new DOMException('not ready', 'NotSupportedError'));
    if (!s.paused) return Promise.resolve();
    if (s.cur >= s.dur) s.cur = 0;
    s.paused = false; s.ended = false; s.c0 = s.cur; s.t0 = Date.now();
    fire(el, 'play'); fire(el, 'playing');
    // timeupdate as a browser fires it while playing (the spec allows 15–250 ms)
    s.timer = setInterval(() => {
      const c = pos(el, s);
      if (c >= s.dur) {
        stopTimer(s); s.cur = s.dur; s.paused = true; s.ended = true;
        fire(el, 'timeupdate'); fire(el, 'pause'); fire(el, 'ended');
        return;
      }
      fire(el, 'timeupdate');
    }, 40);
    return Promise.resolve();
  };
  P.pause = function () {
    const s = st(this);
    if (s.paused) return;
    s.cur = pos(this, s); s.paused = true; stopTimer(s);
    fire(this, 'timeupdate'); fire(this, 'pause');
  };
  P.load = function () { const s = st(this); stopTimer(s); s.cur = 0; s.paused = true; s.ended = false; };
  window.__storyMedia = { state: (el) => { const s = st(el); return { cur: pos(el, s), dur: s.dur, paused: s.paused }; } };
}

/** A WAV file (Node side): the team's voice note, made the same way the stand-in records. */
function wavBytes(seconds) {
  const RATE = 8000, n = Math.round(RATE * seconds);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const env = Math.max(0, Math.sin(2 * Math.PI * 3.4 * t)) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 0.8 * t));
    const s = Math.sin(2 * Math.PI * 140 * t) + 0.5 * Math.sin(2 * Math.PI * 280 * t) + 0.25 * Math.sin(2 * Math.PI * 420 * t);
    b.writeInt16LE(Math.round(3000 * env * s), 44 + i * 2);
  }
  return b;
}

// ─── The in-memory API: the chat and the voice notes' attachments ───
const server = { messages: [], conversation: null, attachments: {} };
const gates = {};
const gate = (name) => {
  const g = gates[name] || (gates[name] = { open: false, waiters: [] });
  return g.open ? Promise.resolve() : new Promise((r) => g.waiters.push(r));
};
const release = (name) => {
  const g = gates[name] || (gates[name] = { open: false, waiters: [] });
  g.open = true;
  g.waiters.splice(0).forEach((r) => r());
};
const bytesOf = { [ATT_TEAM]: wavBytes(TEAM_NOTE_S) };
// The server's own name rule (server/routes/widgetAttachments.ts safeFileName).
const safeFileName = (name, mime) => String(name || '').replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').replace(/^[._]+|[._]+$/g, '').slice(0, 80) || `file.${mime.split('/')[1]}`;
// PublicAttachmentMeta (widgetAttachments.ts): no storage path, no provider URL.
const publicMeta = (a) => ({ id: a.id, file_name: a.file_name, mime_type: a.mime_type, size_bytes: a.size_bytes, kind: a.mime_type.startsWith('image/') ? 'image' : a.mime_type.startsWith('audio/') ? 'audio' : 'file' });
// widgetAttachments.ts AUDIO_MIMES: voice notes, gated by voice_notes_enabled, not by allowedMimes.
const AUDIO_MIMES = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav'];
// The team's note as the operator apps send it (ios VoiceRecorder.swift, Android's
// RecordedVoice): «voice-note.m4a», audio/mp4.
server.attachments[ATT_TEAM] = { id: ATT_TEAM, file_name: 'voice-note.m4a', mime_type: 'audio/mp4', size_bytes: bytesOf[ATT_TEAM].length, status: 'attached' };

// the held answers (before they count as in flight)
async function early({ p, method }) {
  if (/^\/api\/widget\/attachments\/[^/]+$/.test(p) && method === 'GET') await gate('media:' + decodeURIComponent(p.split('/').pop()));
}

async function api({ p, url, method, json, body, fulfill }, k) {
  if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
    return json({ session_token: 'story-token', workspace_id: WS, protocol: 3, is_new_visitor: true, availability: { state: 'online' }, config: widgetConfig() });
  }
  if (p === '/api/widget/config') return json(widgetConfig());
  // ── attachments (server/routes/widgetAttachments.ts: the same checks and answers) ──
  if (p === '/api/widget/attachments/init' && method === 'POST') {
    const b = body();
    const cfg = widgetConfig().attachments;
    const isVoice = AUDIO_MIMES.includes(b.mime_type);
    if (isVoice && !cfg.voiceNotesEnabled) return json({ error: 'Voice notes not enabled for this workspace' }, 403);
    if (!isVoice && !cfg.allowedMimes.includes(b.mime_type)) return json({ error: 'File type not allowed', mime_type: b.mime_type }, 415);
    if (b.size_bytes > cfg.maxSizeMb * 1024 * 1024) return json({ error: 'File too large', max_bytes: cfg.maxSizeMb * 1024 * 1024 }, 413);
    const row = { id: ATT_VISITOR, file_name: safeFileName(b.file_name, b.mime_type), mime_type: b.mime_type, size_bytes: b.size_bytes, status: 'uploading' };
    server.attachments[row.id] = row;
    return json({ attachment_id: row.id, file_name: row.file_name, mime_type: row.mime_type, size_bytes: row.size_bytes });
  }
  if (/^\/api\/widget\/attachments\/[^/]+\/upload$/.test(p) && method === 'POST') {
    const id = decodeURIComponent(p.split('/')[4]);
    const row = server.attachments[id];
    if (!row) return json({ error: 'Attachment not found' }, 404);
    if (row.status !== 'uploading') return json({ error: 'Attachment not in uploading state' }, 409);
    const b = body();
    const buf = Buffer.from(String(b.data || ''), 'base64');
    if (buf.length > row.size_bytes + 4) return json({ error: 'Uploaded size exceeds declared size' }, 413);
    bytesOf[id] = buf;  // what comes back is what went up
    row.status = 'uploaded';
    return json({ attachment_id: row.id, status: 'uploaded' });
  }
  if (/^\/api\/widget\/attachments\/[^/]+$/.test(p) && method === 'GET') {
    const id = decodeURIComponent(p.split('/').pop());
    const row = server.attachments[id];
    if (!row || (row.status !== 'uploaded' && row.status !== 'attached')) return json({ error: 'Attachment not available' }, 404);
    return fulfill({ status: 200, contentType: row.mime_type, body: bytesOf[id],
      headers: { 'Cache-Control': 'private, max-age=300', 'Content-Disposition': `inline; filename="${row.file_name}"` } });
  }
  // server/routes/widgetDepartments.ts, a workspace with no departments
  // (services/calls/departments.ts resolveWidgetDepartmentMode → 'general').
  if (p === '/api/widget/departments/visible') {
    const ch = url.searchParams.get('channel');
    return json({ mode: 'general', channel: ['chat', 'audio', 'video'].includes(ch) ? ch : 'chat', default_department_id: null, visible_departments: [] });
  }
  if (p.includes('/api/widget/identity/me')) return json({ identity_state: 'anonymous', contact: null });
  if (p.includes('/api/widget/identity/history')) return json({ conversation_id: null, messages: [] });
  if (p.includes('/api/widget/conversations') && p.endsWith('/read')) return json({ ok: true });
  if (p.includes('/api/widget/conversations') && p.endsWith('/csat')) return json({ closed_id: null, rateable: false, rating: null, operator: null, transcript: { available: false, to: null } });
  if (p.includes('/api/widget/conversations') && p.endsWith('/reactions')) return json({ reactions: {}, at: 1 });
  if (p.includes('/api/widget/conversations')) {
    const c = server.conversation;
    return json({ conversations: c ? [{ id: c.id, status: 'open', preview: c.preview, unreadCount: 0, outbound: false, updatedAt: c.at, lastMessageAt: c.at, attachmentKind: c.attachmentKind || null, operatorName: null, operatorAvatar: null, operatorOnline: true }] : [] });
  }
  if (p.includes('/api/widget/history')) {
    const cid = url.searchParams.get('conversation_id') || '';
    return json({ messages: server.conversation && cid === server.conversation.id ? server.messages : [], assigned_operator: server.messages.some((m) => m.role === 'agent') ? OPERATOR : null });
  }
  if (p.includes('/api/widget/poll')) return json({ conversation_id: server.conversation ? server.conversation.id : null, messages: [] });
  if (p.endsWith('/api/widget/message') && method === 'POST') {
    const b = body();
    const id = `v${server.messages.length + 1}-0000-4000-8000-000000000000`;
    const at = await k.nowIso();
    if (!server.conversation) server.conversation = { id: 'c-story', at, preview: '' };
    const att = b.attachment_id && server.attachments[b.attachment_id];
    if (att) { att.status = 'attached'; server.conversation.attachmentKind = 'audio'; }
    const text = b.message || b.body || '';
    server.conversation.at = at; server.conversation.preview = text;
    server.messages.push({ id, role: 'visitor', sender_type: 'contact', text, time: at, conversation_id: 'c-story', attachment: att ? publicMeta(att) : null });
    return json({ ok: true, conversation_id: 'c-story', message_id: id });
  }
  if (p.includes('/api/realtime/connect')) {
    return json({ vendor: 'centrifugo', token: 't', ws_url: 'wss://realtime.travel.example', capabilities: { supportsTyping: true, supportsRealtime: true } });
  }
  if (p.includes('/api/widget/ai-agent/qna-suggestions')) return json({ questions: [] });
  if (p.includes('/api/widget/kb/categories')) return json({ locale: 'en', categories: [], articles: [] });
  if (p.endsWith('/api/widget/queue')) return json({ position: null, wait_minutes: null });
}

// ─── The cursor plan (story px) ───
function plan(geo) {
  const { tipOnLauncher, glyph } = geo;
  const start = { x: 430, y: 1240 };
  return {
    // on the button the mark turns into the white bubble, then gives way to the real glyph
    fly: { start: T.fly.start, land: T.fly.land, whiten: T.enter + 0.08, end: T.enter + 0.45, from: geo.mark },
    // the way back: from the resting launcher's glyph to the mark alone in the centre
    back: { ...T.back, from: glyph, to: geo.markAlone },
    cursor: {
      windows: [{ show: T.cursorShow, hide: T.cursorHide, fade: 0.45 }],
      moves: [
        { t0: T.move1[0], t1: T.move1[1], from: start, c1: { x: start.x + 170, y: start.y + 10 }, c2: { x: tipOnLauncher.x - 150, y: tipOnLauncher.y - 120 }, to: tipOnLauncher },
      ],
      clicks: [{ down: T.click1, up: T.click1 + HOLD, x: tipOnLauncher.x, y: tipOnLauncher.y, size: 1.1 }],
    },
    voice: {
      talkIn: T.talkIn, quietIn: T.quietIn,
      talkOut: T.back.start + 0.22, quietOut: T.back.arrive + 0.62,
      device: { in: T.device, fade: 0.55, out: T.back.start + 0.05 },
      v: { at: T.rec, words: VOICE.v.words, syl: VOICE.v.syl, end: VOICE.v.end, stop: T.send, out: T.team },
      t: { in: T.team + 0.12, words: VOICE.t.words, syl: VOICE.t.syl, end: VOICE.t.end, out: T.played + 0.45, playedAt: T.play, endedAt: T.played },
    },
  };
}

/** The last visible element matching sel in the widget, in story px. */
const rectOf = (page, sel) => page.evaluate((sel) => {
  const sr = document.querySelector('gs-widget').shadowRoot;
  const all = [...sr.querySelectorAll(sel)].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
  const b = all[all.length - 1];
  if (!b) return null;
  const x = b.getBoundingClientRect();
  return { x: x.left, y: x.top, w: x.width, h: x.height };
}, sel);
// where the hand rests after the mic and the send: up over the thread, never in the bottom 340 px
const REST = { x: 70, y: -150 };

// ─── This story's events ───
const handlers = {
  // The launcher's first reveal, as RESPOK's loader plays it (applyFabConfig on the first
  // reveal → playFabEntry): revealed, then a Web Animation up from below its resting place.
  reveal: async (e, k) => {
    await k.page.evaluate(() => {
      const l = document.querySelector('gs-widget').shadowRoot.querySelector('.launcher');
      l.classList.remove('pending', 'enter'); l.classList.add('revealed');
      l.animate([{ transform: 'translateY(var(--gs-fab-exit,112px))' }, { transform: 'translateY(0)' }],
        { duration: 280, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'none' });
    });
  },
  release: async (e, k) => { release(e.data); await k.settle(); },
  'measure-start': async (e, k) => {
    const { plan } = k, tipOnLauncher = k.geo.tipOnLauncher;
    const r = await rectOf(k.page, '[data-home-action="chat"]');
    if (!r) { k.errors.push('no start-a-conversation button on home'); return; }
    const to = { x: r.x + r.w * 0.42, y: r.y + r.h * 0.56 };
    plan.cursor.moves.push({ t0: T.move2[0], t1: T.move2[1], from: tipOnLauncher, c1: { x: tipOnLauncher.x - 60, y: tipOnLauncher.y - 160 }, c2: { x: to.x + 120, y: to.y + 120 }, to });
    plan.cursor.clicks.push({ down: T.click2, up: T.click2 + HOLD, x: to.x, y: to.y, size: 0.9 });
    await k.setup();
  },
  'measure-mic': async (e, k) => {
    const { plan } = k;
    // the composer's microphone (t1: the round action at the end of the box)
    const r = await rectOf(k.page, '[data-mic-btn]');
    if (!r) { k.errors.push('no microphone in the composer'); return; }
    const from = k.lastTo();
    const to = { x: r.x + r.w * 0.56, y: r.y + r.h * 0.6 };
    plan.cursor.moves.push({ t0: T.move3[0], t1: T.move3[1], from, c1: { x: from.x + 40, y: from.y + 160 }, c2: { x: to.x + 140, y: to.y - 90 }, to });
    plan.cursor.clicks.push({ down: T.click3, up: T.rec, x: to.x, y: to.y, size: 0.8 });
    // then the hand rests above the bar, over the thread's empty space (clear of
    // Instagram's bottom band), while the visitor speaks
    const rest = { x: to.x + REST.x, y: to.y + REST.y };
    plan.cursor.moves.push({ t0: T.rec + 0.12, t1: T.rec + 0.8, from: to, c1: { x: to.x + 14, y: to.y - 40 }, c2: { x: rest.x - 16, y: rest.y + 34 }, to: rest, ease: 'out' });
    await k.setup();
  },
  'measure-send': async (e, k) => {
    const { plan } = k;
    // the recording bar's send (feature recSend: stop and send in one tap)
    const r = await rectOf(k.page, '[data-rec-send]');
    if (!r) { k.errors.push('no send on the recording bar'); return; }
    const from = k.lastTo();
    const to = { x: r.x + r.w * 0.55, y: r.y + r.h * 0.58 };
    plan.cursor.moves.push({ t0: T.rec + 3.32, t1: T.sendDown - 0.14, from, c1: { x: from.x + 20, y: from.y + 30 }, c2: { x: to.x + 50, y: to.y - 80 }, to });
    plan.cursor.clicks.push({ down: T.sendDown, up: T.send, x: to.x, y: to.y, size: 0.8 });
    const rest = { x: to.x + REST.x, y: to.y + REST.y };
    plan.cursor.moves.push({ t0: T.send + 0.1, t1: T.send + 0.75, from: to, c1: { x: to.x + 14, y: to.y - 40 }, c2: { x: rest.x - 16, y: rest.y + 34 }, to: rest, ease: 'out' });
    await k.setup();
  },
  'measure-play': async (e, k) => {
    const { plan } = k;
    // the team's voice note: its player's real play button
    const r = await rectOf(k.page, '.msg-row.operator [data-audio-toggle]');
    if (!r) { k.errors.push('no play button on the team voice note'); return; }
    const from = k.lastTo();
    const to = { x: r.x + r.w * 0.6, y: r.y + r.h * 0.62 };
    plan.cursor.moves.push({ t0: T.team + 0.36, t1: T.playDown - 0.13, from, c1: { x: from.x + 30, y: from.y - 200 }, c2: { x: to.x - 40, y: to.y + 150 }, to });
    plan.cursor.clicks.push({ down: T.playDown, up: T.play, x: to.x, y: to.y, size: 0.8 });
    // then off the bubble, so the playing note is seen whole
    const rest = { x: to.x + 70, y: to.y + 120 };
    plan.cursor.moves.push({ t0: T.play + 0.12, t1: T.play + 0.85, from: to, c1: { x: to.x + 18, y: to.y + 40 }, c2: { x: rest.x - 10, y: rest.y - 24 }, to: rest, ease: 'out' });
    await k.setup();
  },
  'measure-close': async (e, k) => {
    const { plan } = k;
    // the X in the conversation's header (the panel's own close button)
    const r = await rectOf(k.page, '.panel.visible [data-panel-close]');
    if (!r) { k.errors.push('no close button in the open panel'); return; }
    const from = k.lastTo();
    const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.55 };
    // round the two voice notes, not across them (no hover on their play buttons):
    // up beside the team's note, left through the gap between the two, up past the
    // visitor's note on its left, to the X
    const vb = await k.page.evaluate(() => [...document.querySelector('gs-widget').shadowRoot.querySelectorAll('.msg.att-voice')].map((b) => { const x = b.getBoundingClientRect(); return { x: x.left, y: x.top, w: x.width, h: x.height }; }));
    if (vb.length < 2) { k.errors.push('expected two voice notes before the close'); return; }
    const vis = vb[0], team = vb[vb.length - 1], gapY = (vis.y + vis.h + team.y) / 2;
    const via = [
      { x: team.x + team.w + 48, y: gapY + 20 },
      { x: team.x + team.w * 0.6, y: gapY + 8 },
      { x: vis.x - 70, y: vis.y + vis.h * 0.35 },
    ];
    plan.cursor.moves.push({ t0: T.move4[0], t1: T.move4[1], from, via, to });
    plan.cursor.clicks.push({ down: T.click4, up: T.click4 + HOLD, x: to.x, y: to.y, size: 0.8 });
    plan.cursor.moves.push({ t0: T.move5[0], t1: T.move5[1], from: to, c1: { x: to.x + 15, y: to.y + 30 }, c2: { x: to.x + 40, y: to.y + 80 }, to: { x: to.x + 50, y: to.y + 95 }, ease: 'out' });
    await k.setup();
  },
  seen: async (e, k) => {
    // The team has heard it: the visitor's ticks turn to seen.
    const ids = server.messages.filter((m) => m.role === 'visitor').map((m) => m.id);
    await k.page.evaluate((ids) => window.__gsSeen({ conversation_id: 'c-story', message_ids: ids, seen_at: new Date().toISOString() }), ids);
    await k.settle();
  },
  'team-voice': async (e, k) => {
    // The team's answer: a voice note (a message row with an audio attachment, as the
    // operator's recorder makes it), over realtime (server/services/realtime/publish.ts
    // carries `attachment` on the row).
    const at = await k.nowIso();
    const row = { id: 'a1-0000-4000-8000-000000000000', role: 'agent', sender_type: 'agent', sender_name: OPERATOR.name, sender_avatar: null, text: '', time: at, conversation_id: 'c-story', attachment: publicMeta(server.attachments[ATT_TEAM]) };
    server.messages.push(row);
    await k.page.evaluate((r) => window.__gsMessage([r]), row);
    await k.settle();
  },
};

const probe = [];
let frameNo = 0;
const r2 = kit.r2;
kit.main({
  name: NAME, dir: __dirname, origin: ORIGIN, ws: WS, clockStart: CLOCK_START,
  zoom: ZOOM, host: HOST, panelH: PANEL_H, T, events: buildEvents(), server,
  fakeDriver: FAKE_DRIVER, early, api, plan, handlers,
  chromeArgs: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  launcherKit: 'rpk-kit',
  contextOptions: { permissions: ['microphone'], locale: 'en-US', timezoneId: 'Europe/London' },
  apiLogName: (p) => p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id'),
  initScripts: [mediaStandIns],
  markAt: 3300,
  // each event at its own moment on the clock; what it started (a click's new view, a
  // class's animation) began at the event's own moment, not at the next frame: note
  // that birth and hold it there
  eventClock: true,
  afterEvent: async (e, et, k) => {
    if (/^measure-|^park$/.test(e.kind)) return;
    await k.page.evaluate((et) => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      for (const a of new Set([...document.getAnimations(), ...sr.getAnimations()])) {
        if (window.__born.has(a)) continue;
        window.__born.set(a, et);
        a.pause();
        a.currentTime = 0;
      }
    }, et / 1000);
  },
  // the flying mark follows the launcher's box as its entrance plays; the band follows the real voice note
  flight: async (t, k) => {
    const pr = await k.page.evaluate((t) => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const r = sr.querySelector('.launcher').getBoundingClientRect();
      window.__stage.flight(t, { x: r.left, y: r.top, w: r.width, h: r.height });
      const els = sr.querySelectorAll('.msg-row.operator [data-audio-el]');
      const aud = els.length ? window.__storyMedia.state(els[els.length - 1]) : null;
      window.__stage.voice(t, aud);
      const bar = sr.querySelector('[data-input-bar]');
      return { aud, rec: !!(bar && bar.classList.contains('is-recording')), timer: (sr.querySelector('[data-rec-timer]') || {}).textContent || '' };
    }, t);
    if (has('probe') && frameNo % 6 === 0) probe.push({ t: Math.round(t * 100) / 100, ...pr });
    if (frameNo === 0) {
      // the stage's English lines must keep the 72 px side margins (at most 936 px wide)
      const widths = await k.page.evaluate(() => {
        const wOf = (el) => { const r = document.createRange(); r.selectNodeContents(el); return Math.round(r.getBoundingClientRect().width); };
        return { desc: wOf(document.querySelector('.desc')), title: Math.round(document.querySelector('.title').getBoundingClientRect().width),
          capV: wOf(document.querySelector('.cap.cv .line')), capT: wOf(document.querySelector('.cap.ct .line')) };
      });
      console.error('widths', JSON.stringify(widths));
      for (const [n, w] of Object.entries(widths)) if (w > 936) k.errors.push(`${n} is ${w} px wide (over 936)`);
    }
    frameNo++;
  },
  // the poster (T.poster) is the team's voice note playing, not the closing logo
  contact: 'white-tiles',
  timeline: () => ({ rec: r2(T.rec), send: r2(T.send), team: r2(T.team), play: r2(T.play), played: r2(T.played), poster: r2(T.poster), clickX: r2(T.click4), handOver: r2(T.back.start), landCentre: r2(T.back.arrive), logoSettled: r2(T.back.arrive + END.rebuild), end: r2(T.end) }),
  report: () => {
    if (probe.length) console.error('probe', JSON.stringify(probe));
    return {};
  },
});
