#!/usr/bin/env node
// rf3-video-call: the RESPOK edition of f3-video-call (RESPOK.md): RESPOK's REAL chat
// widget (the International edition, template t1-intl, RESPOK's launcher) and its video
// call, recorded frame by frame as a 1080x1920 story. Built on rs1-widget's RESPOK base;
// everything below that names WebYar's look (template t1, Persian) describes f3, the original.
//
// The page is rf3-video-call/index.html (the white backdrop, the logo build and
// its viewfinder, a home-decor shop's product page, the flying mark, a drawn mouse
// cursor and the frame around the call). Into it the repository's own
// public/widget/loader.js boots exactly as on a customer's site: POST
// /api/widget/boot (answered here, with respok.app's look: template t1-intl and its
// options, the brand colour), the launcher, then on the first intent the registry,
// the t1 renderer with RESPOK's skin, runtime.js, its modules and runtime-call.js (the call engine),
// all served from the local checkout. Every API call is answered in memory and
// everything else is aborted, so nothing leaves the machine and no real
// conversation, visitor or call exists.
//
// The call is the widget's own invitation flow: the team's invitation arrives as
// the server writes it (a system message, metadata.kind 'call_invitation',
// services/calls/invitations.ts), the cursor presses the card's real Join, the
// widget posts /api/widget/call-invitations/:id/join (answered with the shape of
// routes/widgetCallInvitations.ts), runtime-call.js connects through a stand-in for
// the LiveKit SDK (livekit-standin.js: no server can exist offline), and runtime.js
// draws its in-panel video call. The operator's camera is scene.js's canvas (an
// illustrated room with the sofa), a real MediaStreamTrack in the widget's <video>.
// The cursor hangs up with the real button (/end), and the server's 'call_ended'
// row arrives as it would.
//
// Time is virtual (page.clock), as in s1: each frame the clock advances 1/30 s,
// the scripted events due by then run, every CSS animation in the page and in the
// widget's shadow root is set to (now − the moment it began), and the operator's
// camera draws the frame for this moment and waits until the widget's <video> has
// presented it (requestVideoFrameCallback), so the video is frame-exact too.
// During the call the page's clock runs ahead of the story for 1.4 s (a fast-forward
// of WARP seconds, as f2 does), so the widget's own call timer reads a call of over a
// minute while every animation and the operator's camera keep their pace; the stage
// marks it (stage.js: the frame's lamp pulses faster, the timer's digits soften).
//
// Usage: node rf3-video-call/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames]
//   outdir defaults to out/rf3-video-call (relative to the stories folder).
//   --only renders just those moments as PNGs (stills; the whole timeline still runs).
// Env: PW (playwright package path), CHROME (browser executable), REPO (the checkout).
const path = require('path');
const fs = require('fs');
const kit = require('../kit/widget-story.cjs');
const { opt, has, FPS } = kit;
const NAME = 'rf3-video-call';

// ─── The site the story pretends to be on (reserved name, never resolves) ───
const ORIGIN = 'https://decor.example';
const DIR = '/' + NAME + '/';
const WS = '5f0c3a2e-8b1d-4c6e-9a7f-2d4b6e8f0a1c';
const CLOCK_START = '2026-12-16T10:41:00Z'; // 10:41 AM in London (the visitor's zone, contextOptions)
const CONV = 'c-story';
const INVITE = '7d2e4f60-3b1a-4c8e-9f2d-6a5b4c3d2e1f';
const CALL = 'a1c3e5f7-2b4d-4f6a-8c0e-1d3f5b7d9e0a';

// ─── Geometry (story px) ───
const ZOOM = 2.05;                 // the widget at 2.05x: its 14.5px message text reads ~30px
const HOST = { x: 48, y: 326, w: 984, h: 1280 }; // the browser window's page area (stage.css .site .page)
const PANEL_H = 568;               // the panel's own max-height (CSS px): a browser window ~686px tall

// ─── The conversation ───
// (the last two words bound with a no-break space, so no word sits alone on a bubble's last line)
const Q = 'Hi, can I see this sofa’s real\u00A0color?';
const A = 'Sure, I’ll show you on a video\u00A0call.';
// The operator has no profile name, like s1's team rows: their answer shows the
// workspace mark, and the invitation card carries operator_name null
// (invitations.ts loadOperatorName), so t1 writes its own headline (in English here).
// Name and card stay consistent.
const OP_NAME = null;

// ─── The timeline (story seconds) ───
// The intro (stage.css): the lockup builds (logo, tagline 1.95 s, title 2.2 s), the
// viewfinder snaps around it (2.85 s), closes in on the mark as the words leave
// (3.45-3.92 s), the mark's dots become the recording dot on the white stage
// (3.92-4.48 s), the mark takes off (4.6 s) and the website rises under it (5.13 s,
// once the mark has passed the gallery's teal sofa photo and thumbnails).
const T = {
  fly: { start: 4.6, land: 5.48 },   // the mark leaves the lockup (after its viewfinder and REC dot) and lands on the launcher's glyph
  enter: 5.2,                // the launcher's first reveal: the loader's playFabEntry rise (280 ms), done as the mark lands
  cursorShow: 5.85,
  move1: [5.9, 6.75],        // to the launcher (real hover on arrival)
  click1: 7.15,              // press; release 0.09 s later → the real widget opens
  move2: [7.78, 8.3],        // to "Start a conversation" on the home view
  click2: 8.42,
  move3: [8.62, 9.02],       // into the composer
  click3: 9.1,
  cursorHide: 9.3,
  typeStart: 9.32,
};
const CPS = 28;                  // the visitor's typing speed (chars per second)
const AFTER_SEND_TYPING = 0.35;  // the team starts typing
const TYPING_FOR = 0.8;
const INVITE_AFTER = 0.6;        // the operator presses "video call" after their answer
const JOIN_RTT = 0.3;            // Join's request to the answer: the button reads its "opening the call" state meanwhile
const CONNECT = 0.6;             // livekit-standin.js CONNECT_MS: the call is live this long after the join answer
// The operator's camera, live, until the visitor hangs up: the room (v 0-3.15),
// the push-in to the fabric while the story fast-forwards the call (v 3.15-4.55,
// WARP seconds of call in 1.4 s), the swatch fan (v 4.75-5.85), the poster (v 6.05),
// the hang-up (v 7.0). The widget's 1 Hz ticker started with the panel (the first
// click), a few hundredths of a second after a whole second of the call's clock, so
// the timer turns 01:13 at about v 6.45 and reads it steadily until the hang-up.
const VIDEO_FOR = 7.0;
const WARP_AT = 3.15;            // into the call (v), the fast-forward starts …
const WARP_FOR = 1.4;            // … and lasts this long in the story
const WARP = 66.65;              // seconds of call it adds (the page's clock runs this far ahead)
const easeInOut = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (x * (6 * x - 15) + 10)); // smootherstep, as f2
/** The virtual clock's lead over the story (ms) at story time t. */
function warpMs(t) { return T.warp ? Math.round(WARP * 1000 * easeInOut((t - T.warp[0]) / (T.warp[1] - T.warp[0]))) : 0; }
const END = {
  // hang-up → the 'call_ended' row in the thread. Today the widget's own /end
  // never leaves (see knownIssues): the operator's console sees the visitor
  // leave and ends the call 1.5 s later as 'system_ended'
  // (OperatorCallContext.tsx's visitor-left fallback), which writes the row.
  ended: 1.55,    // the fallback's 1.5 s, plus the request
  read: 0.7,      // that row, before the cursor comes back for the X
  toX: 0.8,       // the cursor's glide to the panel's X
  press: 0.13,    // arrival → press
  beat: 0.95,     // release → the mark leaves the launcher (close, the launcher's return, a calm beat)
  flight: 1.2,    // the hand-over and the flight back to the centre
  focus: 0.3,     // the viewfinder closes in on the landing spot this long before the mark lands
  rebuild: 2.15,  // the lockup builds again: the word, the tagline (1.05-1.95 s), the title (1.3-2.15 s)
  hold: 2.05,     // the final lockup, still in its viewfinder (the halo breathes): SERIES-FIX §2's 2.0-2.5 s
};

function buildEvents() {
  const ev = [];
  const at = (t, kind, data) => ev.push({ t: Math.round(t * 1000) / 1000, kind, data });
  at(T.enter, 'reveal');     // RESPOK's button has no ping
  at(T.click1, 'down');
  at(T.click1 + 0.09, 'up');
  at(T.move2[0] - 0.02, 'measure-start');
  at(T.click2, 'down');
  at(T.click2 + 0.09, 'up');
  at(T.move3[0] - 0.02, 'measure-input');
  at(T.click3, 'down');
  at(T.click3 + 0.09, 'up');
  at(T.cursorHide + 0.4, 'park');
  // the question, typed into the real composer
  let t = T.typeStart;
  const chars = Array.from(Q);
  for (let c = 0; c < chars.length; c++) {
    const jitter = ((c * 37 + 11) % 7 - 3) * 0.006;   // a little human unevenness, deterministic
    at(t, 'char', chars[c]);
    t += 1 / CPS + jitter + (chars[c] === ' ' ? 0.02 : 0) + (chars[c] === ',' ? 0.08 : 0);
  }
  t += 0.22;
  at(t, 'enter');
  T.typing = t + AFTER_SEND_TYPING;
  T.answer = T.typing + TYPING_FOR;
  T.invite = T.answer + INVITE_AFTER;
  at(T.typing, 'typing');
  at(T.answer, 'answer');
  at(T.invite, 'invite');
  // the card's Join
  T.cursor2Show = T.invite + 0.35;
  T.moveJ = [T.cursor2Show + 0.05, T.cursor2Show + 0.8];
  T.clickJ = T.moveJ[1] + 0.13;
  const upJ = T.clickJ + 0.09;
  T.cursor2Hide = upJ + 0.15;
  at(T.moveJ[0] - 0.02, 'measure-join');
  at(T.clickJ, 'down');
  at(upJ, 'up-join');
  T.joinAnswer = upJ + JOIN_RTT;
  at(T.joinAnswer, 'join-answer');
  at(T.joinAnswer + 0.25, 'invite-joined');  // the server's copy of the card, now 'joined'
  at(T.cursor2Hide + 0.5, 'park');
  // the call: live CONNECT later; the visitor hangs up VIDEO_FOR after that
  T.videoStart = T.joinAnswer + CONNECT;
  T.warp = [T.videoStart + WARP_AT, T.videoStart + WARP_AT + WARP_FOR];
  T.clickH = T.videoStart + VIDEO_FOR;
  T.cursor3Show = T.clickH - 0.9;
  T.moveH = [T.cursor3Show + 0.05, T.clickH - 0.13];
  const upH = T.clickH + 0.09;
  T.cursor3Hide = upH + 0.15;
  at(T.moveH[0] - 0.02, 'measure-hangup');
  at(T.clickH, 'down-hangup');
  at(upH, 'up');
  at(upH, 'story-class', 'released');
  if (has('debug')) at(upH + 0.2, 'probe');
  at(T.cursor3Hide + 0.5, 'park');
  T.ended = upH + END.ended;
  at(T.ended, 'call-ended');
  at(T.ended + 0.05, 'call-ended-event');       // and the same end's realtime 'call:ended' event
  T.poster = T.videoStart + 6.05;  // the swatch fan fully open on the sofa, the timer past a minute, before the cursor comes back
  // ── the ending (s1's): the X, the launcher, the mark back to the centre ──
  T.cursor4Show = T.ended + END.read;
  T.move4 = [T.cursor4Show + 0.05, T.cursor4Show + 0.05 + END.toX];
  T.click4 = T.move4[1] + END.press;
  const up4 = T.click4 + 0.09;
  T.move5 = [up4 + 0.1, up4 + 0.8];                                    // the hand relaxes, the arrow fades
  T.cursor4Hide = up4 + 0.15;
  const b0 = up4 + END.beat;
  T.back = { start: b0, tint: b0 + 0.16, lift: b0 + 0.28, arrive: b0 + END.flight };
  T.end = T.back.arrive + END.rebuild + END.hold;
  at(T.move4[0] - 0.02, 'measure-close');
  at(T.click4, 'down');
  at(up4, 'up');
  at(T.cursor4Hide + 0.5, 'park');
  at(b0 + 0.14, 'launcher-class', 's1-covered');  // the drawn white bubble now covers the real glyph exactly: hide it under it
  at(b0 + 0.18, 'launcher-class', 's1-exit');     // the button shrinks away under the mark (its entrance, reversed)
  at(b0 + 0.15, 'story-class', 'ending');         // the website sinks away (gone by the time .focus snaps in)
  at(T.back.arrive - END.focus, 'story-class', 'focus');  // the viewfinder closes in on the landing spot
  at(T.back.arrive, 'story-class', 'rebuild');    // the lockup's own mark takes over; the word and title return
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
    debugMode: has('debug'),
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
    attachments: { enabled: true, maxSizeMb: 10, allowedMimes: ['image/png', 'image/jpeg', 'application/pdf'], maxCount: 1, voiceNotesEnabled: true },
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
    // The vendored SDK's place: here the stand-in (no LiveKit server can exist offline).
    livekitSdkUrl: `${ORIGIN}${DIR}livekit-standin.js`,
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
// webyar.ai's options, less the one topic chip (the visitor writes instead of picking one); t1-intl reads the
// same options (its logoDirection left out: Thread, the launcher's own).
const TEMPLATE_OPTIONS = { navStyle: 'vb', navMode: 'active', topics: [], prechatMode: 'card', csat: true, transcriptEmail: false };
const TEAM = [
  { name: '', avatar: null, online: true },
  { name: '', avatar: null, online: true },
  { name: '', avatar: null, online: true },
];
const OPERATOR = { name: '', avatar: null, online: true };
// A workspace whose plan has voice_video with the video channel on (services/realtime/effectivePolicy.ts's shape).
const POLICY = {
  effective_provider: 'centrifugo', provider_locked: false, degraded_mode: false, force_polling: false, typing_suppressed: false,
  reconnect_backoff_multiplier: 1, throttle_new_conversations: false, slow_mode_messages: false, operator_load_shedding: false,
  priority_only_mode: false, effective_call_provider: 'livekit', call_degraded_mode: false, audio_only_mode: false, video_disabled: false,
  recording_forced: false, call_failover_epoch: '3b9c1d2e4f5a', voice_enabled: true, video_enabled: true, recording_enabled: false,
  queue_enabled: false, visitor_initiated_audio: false, visitor_initiated_video: false, pre_chat_required: false, failover_epoch: '8d7c6b5a4f3e',
};

/** A realtime driver standing in for Centrifugo: it carries the team's typing, seen and the messages the server publishes. */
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── The in-memory API: the chat and the video call's invitation ───
const server = { messages: [], conversation: null, callSeconds: 0 };
const notes = [];

async function api({ p, url, method, json, body }, k) {
  const nowIso = k.nowIso;
  if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
    return json({ session_token: 'story-token', workspace_id: WS, protocol: 3, is_new_visitor: true, availability: { state: 'online' }, effective_policy: POLICY, config: widgetConfig() });
  }
  if (p === '/api/widget/config') return json(widgetConfig());
  if (p.includes('/api/widget/identity/me')) return json({ identity_state: 'anonymous', contact: null });
  if (p.includes('/api/widget/identity/history')) return json({ conversation_id: null, messages: [] });
  // ── the call invitation (routes/widgetCallInvitations.ts) ──
  const ci = /^\/api\/widget\/call-invitations\/([^/]+)\/(join|decline|end)$/.exec(p);
  if (ci && method === 'POST') {
    if (ci[1] !== INVITE) return json({ error: 'invitation_not_found' }, 404);
    const at = await nowIso();
    if (ci[2] === 'join') {
      // held until the story's moment ('join-answer'): the network's round trip
      await k.outOfFlight(() => new Promise((res) => { server.releaseJoin = res; }));
      return json({
        invitation_id: INVITE, call_id: CALL, call_type: 'video', token: 'story-livekit-token',
        expires_at: new Date(Date.parse(at) + 600000).toISOString(),
        ws_url: 'wss://rt.decor.example', rtc_url: 'wss://livekit.decor.example',
        turn: { urls: [], username: null, credential: null }, ice_policy: 'all', warnings: [],
      });
    }
    if (ci[2] === 'end') {
      return json({ ok: true, call_session_id: CALL, conversation_id: CONV, workspace_id: WS, state: 'ended', ended_at: at,
        ended_by: 'visitor', end_reason: 'visitor_ended', duration_seconds: server.callSeconds, was_active: true });
    }
    return json({ invitation: { id: INVITE, status: 'declined' }, status: 'declined' });
  }
  if (p.includes('/api/widget/conversations') && p.endsWith('/read')) return json({ ok: true });
  if (p.includes('/api/widget/conversations') && p.endsWith('/csat')) return json({ closed_id: null, rateable: false, rating: null, operator: null, transcript: { available: false, to: null } });
  if (p.includes('/api/widget/conversations') && p.endsWith('/reactions')) return json({ reactions: {}, at: 1 });
  if (p.includes('/api/widget/conversations')) {
    const c = server.conversation;
    return json({ conversations: c ? [{ id: c.id, status: 'open', preview: c.preview, unreadCount: 0, outbound: false, updatedAt: c.at, lastMessageAt: c.at, attachmentKind: null, operatorName: null, operatorAvatar: null, operatorOnline: true }] : [] });
  }
  if (p.includes('/api/widget/history')) {
    const cid = url.searchParams.get('conversation_id') || '';
    return json({ messages: server.conversation && cid === server.conversation.id ? server.messages : [], assigned_operator: server.messages.some((m) => m.role === 'agent') ? OPERATOR : null });
  }
  if (p.includes('/api/widget/poll')) return json({ conversation_id: server.conversation ? server.conversation.id : null, messages: [] });
  if (p.endsWith('/api/widget/message') && method === 'POST') {
    const b = body();
    const id = `v${server.messages.length + 1}-0000-4000-8000-000000000000`;
    const at = await nowIso();
    if (!server.conversation) server.conversation = { id: CONV, at, preview: '' };
    server.conversation.at = at; server.conversation.preview = b.text || b.content || '';
    server.messages.push({ id, role: 'visitor', sender_type: 'contact', text: b.text || b.content || '', time: at, conversation_id: CONV });
    return json({ ok: true, conversation_id: CONV, message_id: id });
  }
  if (p.includes('/api/realtime/connect')) {
    return json({ vendor: 'centrifugo', token: 't', ws_url: 'wss://realtime.decor.example', capabilities: { supportsTyping: true, supportsRealtime: true } });
  }
  if (p.includes('/api/widget/ai-agent/qna-suggestions')) return json({ questions: [] });
  if (p.includes('/api/widget/kb/categories')) return json({ locale: 'en', categories: [], articles: [] });
  if (p.endsWith('/api/widget/queue')) return json({ position: null, wait_minutes: null });
  if (p === '/api/widget/departments/visible') {
    // routes/widgetDepartments.ts for a workspace with no departments
    const ch = ['chat', 'audio', 'video'].includes(url.searchParams.get('channel')) ? url.searchParams.get('channel') : 'chat';
    return json({ mode: 'general', channel: ch, default_department_id: null, visible_departments: [] });
  }
  if (p.includes('/api/')) { k.log.aborted.push('unanswered ' + method + ' ' + p); return json({}); }
}

// ─── The cursor plan (story px) ───
function plan(geo) {
  const { tipOnLauncher, glyph } = geo;
  const start = { x: 430, y: 1180 };
  return {
    // on the button the mark turns into the white bubble, then gives way to the real glyph
    fly: { start: T.fly.start, land: T.fly.land, whiten: T.enter + 0.08, end: T.enter + 0.45, from: geo.mark },
    // the way back: from the resting launcher's glyph to the mark alone in the centre
    back: { ...T.back, from: glyph, to: geo.markAlone },
    // the frame's lamp (from the call's frame coming in) and the fast-forward
    lamp: { show: T.joinAnswer, warp: T.warp },
    cursor: {
      windows: [
        { show: T.cursorShow, hide: T.cursorHide, fade: 0.3 },
        { show: T.cursor2Show, hide: T.cursor2Hide, fade: 0.45 },
        { show: T.cursor3Show, hide: T.cursor3Hide, fade: 0.45 },
        { show: T.cursor4Show, hide: T.cursor4Hide, fade: 0.45 },
      ],
      moves: [
        { t0: T.move1[0], t1: T.move1[1], from: start, c1: { x: start.x + 170, y: start.y + 10 }, c2: { x: tipOnLauncher.x - 150, y: tipOnLauncher.y - 120 }, to: tipOnLauncher },
      ],
      clicks: [{ down: T.click1, up: T.click1 + 0.09, x: tipOnLauncher.x, y: tipOnLauncher.y, size: 1.1 }],
    },
  };
}

const glideTo = async (k, t0, t1, to, c1d, c2d, clickAt, size) => {
  const { plan } = k;
  const from = k.lastTo();
  plan.cursor.moves.push({ t0, t1, from, c1: { x: from.x + c1d.x, y: from.y + c1d.y }, c2: { x: to.x + c2d.x, y: to.y + c2d.y }, to });
  plan.cursor.clicks.push({ down: clickAt, up: clickAt + 0.09, x: to.x, y: to.y, size });
  await k.setup();
};
// After a click that swaps the widget's view under the arrow ("Start a conversation", the
// hang-up), the new view's text would sit under the ripple and the arrow: that
// click's ripple fades out within 0.2 s, and the hand relaxes about 60 px down-left,
// off the text (the X's click relaxes down-right the same way: move5).
const relaxAfter = async (k, t0, t1) => {
  const { plan } = k;
  plan.cursor.clicks[plan.cursor.clicks.length - 1].ripple = 0.2;
  const from = k.lastTo();
  plan.cursor.moves.push({ t0, t1, from, c1: { x: from.x - 18, y: from.y + 22 }, c2: { x: from.x - 46, y: from.y + 56 }, to: { x: from.x - 60, y: from.y + 60 }, ease: 'out' });
  await k.setup();
};

// ─── The operator's camera: draw this moment's frame and wait until the widget's <video> shows it ───
let videoFrames = 0, videoWaits = 0, videoSlow = 0;
const cameraFrame = async (t, page) => {
  const before = await page.evaluate((t) => {
    if (!window.__f3scene.live()) return null;
    const v = document.querySelector('gs-widget').shadowRoot.querySelector('[data-call-remote-video]');
    let n = -1;
    if (v && v.srcObject) {
      if (!v.__f3cb) {
        v.__f3n = 0;
        const loop = (now, m) => { v.__f3n = m.presentedFrames; v.requestVideoFrameCallback(loop); };
        v.requestVideoFrameCallback(loop);
        v.__f3cb = true;
      }
      n = v.__f3n;
    }
    window.__f3scene.draw(t);
    return n;
  }, t);
  if (before == null) return;
  videoFrames++;
  if (before < 0) return;
  const r0 = Date.now();
  for (;;) {
    const n = await page.evaluate(() => {
      const v = document.querySelector('gs-widget').shadowRoot.querySelector('[data-call-remote-video]');
      return v && v.__f3cb ? v.__f3n : -1;
    });
    if (n > before) { videoWaits++; break; }
    if (Date.now() - r0 > 1500) { videoSlow++; notes.push(`video frame at ${t.toFixed(2)} not presented in 1.5 s`); break; }
    await sleep(3);
  }
};

const vfCheck = [], timerTrace = [];
const msgRow = (m) => ({
  id: m.id, conversation_id: CONV, role: 'system', sender_type: 'system', text: m.body, body: m.body, time: m.at, created_at: m.at,
  seen_at: null, metadata: m.metadata, sender_id: null, sender_name: null, sender_avatar: null,
});
let inviteRow = null;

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
  'measure-start': async (e, k) => {
    const r = await k.boxOf('[data-home-action="chat"]');
    if (!r) { k.errors.push('no "Start a conversation" button on home'); return; }
    const panel = await k.boxOf('.panel.visible');
    if (panel) k.plan.callframe = panel; else k.errors.push('no open panel to frame');
    const to = { x: r.x + r.w * 0.42, y: r.y + r.h * 0.56 };
    await glideTo(k, T.move2[0], T.move2[1], to, { x: -60, y: -160 }, { x: 120, y: 120 }, T.click2, 0.9);
    // the panel turns to the conversation under the arrow: it relaxes off the welcome text, then glides to the composer
    await relaxAfter(k, T.click2 + 0.1, T.move3[0]);
  },
  'measure-input': async (e, k) => {
    const r = await k.boxOf('[data-msg-input]');
    if (!r) { k.errors.push('no composer'); return; }
    const to = { x: r.x + r.w * 0.55, y: r.y + r.h * 0.5 };
    await glideTo(k, T.move3[0], T.move3[1], to, { x: 40, y: 140 }, { x: 60, y: -120 }, T.click3, 0.7);
  },
  'measure-join': async (e, k) => {
    const r = await k.boxOf('[data-ci-action="join"]');
    if (!r) { k.errors.push('no Join on the invitation card'); return; }
    const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.58 };
    await glideTo(k, T.moveJ[0], T.moveJ[1], to, { x: 30, y: -120 }, { x: 140, y: 90 }, T.clickJ, 0.85);
  },
  'measure-hangup': async (e, k) => {
    const r = await k.boxOf('[data-call-action="hangup"]');
    if (!r) { k.errors.push('no hang-up button in the call'); return; }
    const to = { x: r.x + r.w * 0.56, y: r.y + r.h * 0.6 };
    await glideTo(k, T.moveH[0], T.moveH[1], to, { x: 120, y: -60 }, { x: 110, y: 150 }, T.clickH, 0.9);
    // the call closes into the conversation under the arrow: it relaxes off the footer's text before it fades
    await relaxAfter(k, T.clickH + 0.1, T.clickH + 0.5);
  },
  'measure-close': async (e, k) => {
    const { plan } = k;
    // the X in the conversation's header (the panel's own close button)
    const r = await k.boxOf('.panel.visible [data-panel-close]');
    if (!r) { k.errors.push('no close button in the open panel'); return; }
    const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.55 };
    // While hidden, the cursor moves (one step, no glide) to the left of the
    // panel at the header's height, so the glide in to the X crosses no
    // message row (t1 shows its hover actions on a bubble under the mouse).
    const panel = await k.boxOf('.panel.visible');
    const entry = { x: Math.max(96, (panel ? panel.x : 180) - 70), y: to.y + 100 };
    const from = k.lastTo();
    plan.cursor.moves.push({ t0: T.cursor4Show - 0.04, t1: T.cursor4Show - 0.02, from, c1: from, c2: entry, to: entry });
    await glideTo(k, T.move4[0], T.move4[1], to, { x: 70, y: -40 }, { x: -60, y: 50 }, T.click4, 0.8);
    plan.cursor.moves.push({ t0: T.move5[0], t1: T.move5[1], from: to, c1: { x: to.x + 15, y: to.y + 30 }, c2: { x: to.x + 40, y: to.y + 80 }, to: { x: to.x + 50, y: to.y + 95 }, ease: 'out' });
    await k.setup();
  },
  'up-join': async (e, k) => {
    await k.page.mouse.up();
    await k.settle();
  },
  'join-answer': async (e, k) => {
    const { page, errors } = k;
    // answer the held join request, then wait (in real time) for the SDK's script and the room's start
    for (let w = 0; !server.releaseJoin && w < 500; w++) await sleep(10);
    if (!server.releaseJoin) { errors.push('no join request to answer'); return; }
    server.releaseJoin(); server.releaseJoin = null;
    try {
      await page.waitForFunction(() => {
        const sr = document.querySelector('gs-widget').shadowRoot;
        return !!(window.LivekitClient && sr.querySelector('[data-call-surface][data-channel="video"]'));
      }, undefined, { timeout: 10000, polling: 20 });
    } catch (_) { errors.push('the video call surface did not open'); }
    // The call host fills the panel (inset:0) and relies on the panel's rounded
    // overflow clip; under the capture's 2.05x zoom Chrome drops that clip for the
    // call's dark backgrounds after a repaint (a square black corner appears when
    // the hang-up is hovered). The same rounded shape as a clip-path on the host
    // keeps it: capture-only, nothing the widget's look changes.
    const radii = await page.evaluate(() => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const cs = getComputedStyle(sr.querySelector('.panel.visible'));
      const r = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].join(' ');
      sr.querySelector('style[data-story]').textContent += `.gs-call-host{clip-path:inset(0 round ${r})}`;
      return r;
    });
    notes.push('call host clipped to the panel radii ' + radii);
    // the call takes the stage as its surface opens: the frame and the glow
    // come in, the shop page blurs, while the call connects
    await page.evaluate(() => document.querySelector('.story').classList.add('calling'));
    await k.settle();
  },
  'down-hangup': async (e, k) => {
    // the visitor's own timer as they hang up (the server's count runs from connected_at to the operator's /end)
    const txt = await k.page.evaluate(() => {
      const el = document.querySelector('gs-widget').shadowRoot.querySelector('[data-call-timer]');
      return el ? el.textContent : '';
    });
    const m = /(\d+):(\d+)/.exec(String(txt));
    server.timerAtHangup = m ? Number(m[1]) * 60 + Number(m[2]) : 0;
    await k.page.mouse.down();
  },
  'call-ended-event': async (e, k) => {
    // the same end's realtime 'call:ended' event (endSession.ts publishes it after the row;
    // the realtime driver hands it to window.__gs_call.ended). The surface is already
    // closed, so it only appends its local note, which t1 does not draw.
    const at = await k.nowIso();
    await k.page.evaluate((p) => window.__gs_call.ended(p), { kind: 'call:ended', call_session_id: CALL, conversation_id: CONV, ended_by: 'system', end_reason: 'system_ended', duration_seconds: server.callSeconds, ended_at: at });
    await k.settle();
  },
  probe: async (e, k) => {
    const r = await Promise.race([
      k.page.evaluate(() => fetch('/api/widget/queue').then((x) => 'status ' + x.status, (e) => 'rejected ' + e.message)),
      sleep(3000).then(() => 'timeout'),
    ]);
    notes.push('probe: ' + r);
  },
  typing: async (e, k) => {
    // The team has read it (the visitor's ticks turn to seen), then types.
    const ids = server.messages.filter((m) => m.role === 'visitor').map((m) => m.id);
    await k.page.evaluate((ids) => { window.__gsSeen({ conversation_id: 'c-story', message_ids: ids, seen_at: new Date().toISOString() }); window.__gsTyping({ actor: 'agent' }); }, ids);
    await k.settle();
  },
  answer: async (e, k) => {
    const at = await k.nowIso();
    const row = { id: 'a1-0000-4000-8000-000000000000', role: 'agent', sender_type: 'agent', sender_name: OPERATOR.name, sender_avatar: null, text: A, time: at, conversation_id: CONV };
    server.messages.push(row);
    await k.page.evaluate((r) => window.__gsMessage([r]), row);
    await k.settle();
  },
  invite: async (e, k) => {
    // services/calls/invitations.ts: the card as a system message, published over realtime
    const at = await k.nowIso();
    inviteRow = {
      id: 'ci000001-0000-4000-8000-000000000000', at, body: 'You have been invited to a video call.',
      metadata: { kind: 'call_invitation', invitation_id: INVITE, channel: 'video', status: 'pending',
        expires_at: new Date(Date.parse(at) + 300000).toISOString(), operator_name: OP_NAME, wait_minutes: 5 },
    };
    const row = msgRow(inviteRow);
    server.messages.push(row);
    await k.page.evaluate((r) => window.__gsMessage([r]), row);
    await k.settle();
  },
  'invite-joined': async (e, k) => {
    // syncCardForStatus: the same message, its status now 'joined'
    inviteRow.metadata = { ...inviteRow.metadata, status: 'joined' };
    const row = msgRow(inviteRow);
    server.messages = server.messages.map((m) => (m.id === row.id ? row : m));
    await k.page.evaluate((r) => window.__gsMessage([r]), row);
    await k.settle();
  },
  'call-ended': async (e, k) => {
    // services/calls/endSession.ts, called by the operator console's /end
    // ('system_ended'): the 'call_ended' summary row, published over realtime.
    // Its duration runs from connected_at (the visitor's participant_joined, taken here
    // as the moment the stand-in's room connects) to this /end, which the console sends
    // 1.5 s after the visitor left: computeDuration's round((ended − anchor) / 1000).
    const at = await k.nowIso();
    const anchor = await k.page.evaluate(() => (window.__lkStandIn ? window.__lkStandIn.connectedAt : 0));
    if (!anchor) k.errors.push('no connected_at from the stand-in');
    server.callSeconds = Math.max(0, Math.round((Date.parse(at) - anchor) / 1000));
    const mm = String(Math.floor(server.callSeconds / 60)).padStart(2, '0'), ss = String(server.callSeconds % 60).padStart(2, '0');
    const row = msgRow({
      id: 'ce000001-0000-4000-8000-000000000000', at,
      body: `Call ended · ${mm}:${ss}`,
      metadata: { kind: 'call_ended', call_session_id: CALL, call_type: 'video', ended_by: 'system', end_reason: 'system_ended', duration_seconds: server.callSeconds, ended_at: at },
    });
    server.messages.push(row);
    await k.page.evaluate((r) => window.__gsMessage([r]), row);
    await k.settle();
  },
};

const r2 = kit.r2;
kit.main({
  name: NAME, dir: __dirname, origin: ORIGIN, ws: WS, clockStart: CLOCK_START,
  launcherKit: 'rpk-kit',
  contextOptions: { locale: 'en-US', timezoneId: 'Europe/London' },
  zoom: ZOOM, host: HOST, panelH: PANEL_H, T, events: buildEvents(), server,
  fakeDriver: FAKE_DRIVER, api, plan, handlers, warpMs,
  chromeArgs: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'],
  apiLogName: (p) => p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id'),
  onPage: ({ page }) => {
    page.on('console', (m) => {
      if (m.type() !== 'error' && has('debug') && /gs-call\]|stand-in/i.test(m.text())) notes.push(m.type() + ': ' + m.text().slice(0, 300));
    });
    if (has('debug')) {
      page.on('request', (r) => { if (/call-invitations/.test(r.url())) notes.push('request ' + r.method() + ' ' + r.url()); });
      page.on('requestfailed', (r) => notes.push('requestfailed ' + r.url() + ' ' + (r.failure() && r.failure().errorText)));
      page.on('requestfinished', (r) => { if (/call-invitations/.test(r.url())) notes.push('finished ' + r.url()); });
    }
  },
  // the call engine, loaded by the loader alongside the runtime; and the operator's camera scene
  bootReady: async ({ page }) => {
    await page.waitForFunction(() => !!(window.__gs_call && window.__gs_call.engine), undefined, { timeout: 30000, polling: 100 });
    await page.waitForFunction(() => !!(window.__f3scene && window.__f3scene.ready()), undefined, { timeout: 30000, polling: 100 });
  },
  // --f3-warp-filter: the stage's soft blur on the call timer's digits while the
  // story fast-forwards the call (stage.js sets it on the host; unset, nothing).
  // The call host's clip-path is added once the call opens ('join-answer').
  shadowCss: '[data-call-timer]{filter:var(--f3-warp-filter,none)}' + kit.COVERED_RPK + kit.EXIT_RPK,
  // the built logo is read at 3.3 s (before its REC dot)
  markAt: 3300,
  afterFlight: async (t, k) => {
    const { page } = k;
    await cameraFrame(t, page);
    // The viewfinder must never lose the mark: while it closes in on it (intro) and
    // from the moment it snaps onto the landing spot until it has opened (ending),
    // the mark's box lies inside the frame's inner edge (its 6 px line inside the box).
    const inIntro = t >= 2.85 + 0.34 && t <= 4.46;
    const inOutro = t >= T.back.arrive - END.focus + 0.32 && t <= T.back.arrive - END.focus + 1.6 + 0.05;
    const inSnap = t >= T.back.arrive - END.focus && t < T.back.arrive - END.focus + 0.32;
    if (inIntro || inOutro || inSnap) {
      const r = await page.evaluate(() => {
        const box = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
        const fm = document.querySelector('.flymark');
        // the mark: the flying Thread symbol (its whole 104x92 box), else the lockup's own (.mk-box)
        const mk = fm.style.visibility === 'visible' ? box(fm) : box(document.querySelector('.logo .mk-box'));
        const vf = document.querySelector('.vf'), cs = getComputedStyle(vf);
        return { mk, vf: box(vf), op: Number(cs.opacity), w: vf.offsetWidth };
      });
      const kk = 6 * (r.vf.r - r.vf.l) / r.w;   // the line's width on screen (the box may be scaled while it snaps in)
      const inside = r.mk.l >= r.vf.l + kk && r.mk.r <= r.vf.r - kk && r.mk.t >= r.vf.t + kk && r.mk.b <= r.vf.b - kk;
      const gap = Math.min(r.mk.l - r.vf.l - kk, r.vf.r - kk - r.mk.r, r.mk.t - r.vf.t - kk, r.vf.b - kk - r.mk.b);
      vfCheck.push({ t: Math.round(t * 1000) / 1000, phase: inIntro ? 'intro' : inSnap ? 'snap' : 'open', inside, gap: Math.round(gap * 10) / 10, opacity: Math.round(r.op * 100) / 100 });
    }
    if (t >= T.clickH - 1.6 && t <= T.clickH + 0.2) {
      const txt = await page.evaluate(() => { const el = document.querySelector('gs-widget').shadowRoot.querySelector('[data-call-timer]'); return el ? el.textContent : null; });
      if (!timerTrace.length || timerTrace[timerTrace.length - 1].text !== txt) timerTrace.push({ t: Math.round(t * 1000) / 1000, text: txt });
    }
  },
  // the poster (T.poster) is the live video call (the sofa on the operator's camera), not the closing logo
  // one tile every 0.5 s, 4 across; the last row is filled with the final frame (never black)
  contact: 'pad',
  timeline: () => ({ typing: r2(T.typing), answer: r2(T.answer), invite: r2(T.invite), clickJoin: r2(T.clickJ), videoStart: r2(T.videoStart),
    warp: T.warp.map(r2), poster: r2(T.poster), clickHangup: r2(T.clickH), ended: r2(T.ended), clickX: r2(T.click4), handOver: r2(T.back.start), landCentre: r2(T.back.arrive),
    logoSettled: r2(T.back.arrive + END.rebuild), end: r2(T.end) }),
  report: () => {
    const bad = vfCheck.filter((c) => !c.inside && c.opacity > 0.05);
    console.error('viewfinder', JSON.stringify({ frames: vfCheck.length, outside: bad, minGap: vfCheck.filter((c) => c.opacity > 0.05).reduce((m, c) => Math.min(m, c.gap), Infinity) }));
    if (has('vfdump')) console.error(JSON.stringify(vfCheck));
    console.error('timer near the hang-up', JSON.stringify(timerTrace));
    return { video: { frames: videoFrames, presented: videoWaits, slow: videoSlow }, callSeconds: server.callSeconds, timerAtHangup: server.timerAtHangup, notes };
  },
});
