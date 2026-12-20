#!/usr/bin/env node
// rf1-ai: the RESPOK edition of f1-ai (RESPOK.md): RESPOK's AI agent at 3 a.m., in the
// REAL chat widget (the International edition, template t1-intl, RESPOK's launcher),
// recorded frame by frame as a 1080x1920 story (the rs1-widget template: logo → corner
// launcher → the cursor opens the real widget → the feature → its real X → the mark
// flies back → the logo again). Everything below that names WebYar's look describes
// f1, the original.
//
// The page is rf1-ai/index.html (the white backdrop, RESPOK's lockup build and its
// title line, a fashion shop's page on white, a “3:12 AM” clock chip, the
// twinkling stars, the flying mark, a sparkle glint and a drawn mouse cursor). Into it the
// repository's own public/widget/loader.js boots exactly as on a customer's
// site, against an in-memory stand-in of the API:
//   - the workspace's team is away (availability `offline`, back at 9 a.m.),
//     so the loader draws its own away launcher (rpk-kit-away: the Answer pill an
//     outline in Away #A9A7BC), the home says the team is offline and the thread
//     heads with t1's moon banner;
//   - its AI agent answers visitors while the team is away (mode
//     auto_reply_when_offline, provider ready, intro on): config.aiAgent as
//     server/services/widget/configSnapshot.ts builds it, so Core's own
//     deriveChatTabState() puts the visitor straight into AI_CHAT;
//   - POST /api/widget/ai-agent/intro answers the preview greeting
//     (services/ai-agent/intro.ts: sent, preview, body, agentName), and
//     GET /api/widget/ai-agent/qna-suggestions the workspace's Q&A questions,
//     which t1 draws as chips under the greeting;
//   - the visitor taps a chip (Core sends it and shows its AI thinking row),
//     later types a question (real keystrokes); each AI answer arrives as the
//     realtime frame the server publishes (sender_type 'ai'), and Core reveals
//     it word by word (its typewriter, 85 ms a word).
// Nothing leaves the machine: every API call is answered here, everything else
// is aborted, and Chromium resolves no host at all.
//
// Time is virtual (page.clock), as in s1: each frame the clock advances 1/30 s,
// the scripted events due by then run, and every CSS animation in the page and
// in the widget's shadow root is paused and set to (now − the moment it began).
// The page's clock reads 3:12 AM London time (the browser's zone, Europe/London, which
// the International widget shows its times in: calendar gregorian, timeZone null)
// during the conversation and turns 3:13 AM at the moment the stage chip flips (after
// the X), so the widget's own timestamps and the chip agree.
//
// Usage: node rf1-ai/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames] [--panel-h 500]
//   outdir defaults to out/rf1-ai (relative to the stories folder).
//   --only renders just those moments as PNGs (stills; the whole timeline still runs).
//   --panel-h overrides the panel's max-height (CSS px) for a probe.
// Env: PW (playwright package path), CHROME (browser executable), REPO (the checkout).
const kit = require('../kit/widget-story.cjs');
const { opt, has } = kit;
const NAME = 'rf1-ai';

// ─── The site the story pretends to be on (reserved name, never resolves) ───
const ORIGIN = 'https://shop.example';
const WS = '7a3e9c41-2b6d-4f08-8c5a-1e9d3b7f6a20';
// Installed a little before 3:12 AM London; after the boot the page's clock is set
// so that it reads 3:13:00 AM exactly when the stage chip flips (T.flip).
const CLOCK_START = '2026-12-16T03:11:20Z';            // 3:11:20 AM in London (GMT, UTC+0 in December)
const MINUTE_13 = Date.parse('2026-12-16T03:13:00Z');  // 3:13:00 AM in London
const NEXT_OPEN = '2026-12-16T09:00:00.000Z';          // the team is back at 9 AM London

// ─── Geometry (story px) ───
const ZOOM = 2.05;                 // the widget at 2.05x, as s1
const HOST = { x: 48, y: 424, w: 984, h: 1182 }; // the browser window's page area (stage.css .site .page)
// The panel's own max-height (CSS px), as calc(100dvh − 118px) gives it in a browser
// window of that height. Chosen so the home view's scroll edge (above its footer)
// falls in the gap between the away card and the help-center search card, not
// through the search field's text (measured: see 'home' in the geometry log).
const PANEL_H = Number(opt('panel-h', 489));

// ─── The workspace's AI agent and its words ───
const AGENT = 'AI assistant';  // ai_agent_settings.agent_name
// ai_agent_settings.intro_message_localized.en (the owner's own greeting)
const INTRO = 'Hi! I’m the AI assistant, and I answer around the clock. How can I help you?';
// ai_agent_qna (enabled, en), oldest first: the chips under the greeting
const QNA = ['When will my order arrive?', 'How much is shipping?', 'What payment methods do you accept?'];
const CHIP = 0;                                    // the one the visitor taps
const TYPED = 'If it doesn’t fit, can I exchange it?';   // the second question, typed
const A = [
  'Orders placed tonight ship tomorrow morning and arrive within 2 to 3 business days.',
  'Yes! Size exchanges are free for up to 7 days after delivery. Just request one from “My orders”.',
];
// No no-break spaces in the AI's answers: Core's typewriter splits on \s (U+00A0 too),
// so a bound phrase hops to the next line as a group while it is typed (f1). The words
// are chosen so that no single word sits alone on a bubble's last line (checked in the
// stills).
// Core's typewriter (runtime.js startTypewriterFor): one word per 85 ms tick,
// the first already shown; at most 4 s (none of these is long enough to speed up).
const revealOf = (s) => ((s.match(/\S+\s*/g) || [s]).length - 1) * 0.085;

// ─── The timeline (story seconds) ───
// The intro (stage.css): the lockup builds 0–3.05 s, the clock chip leaves for its
// perch at 3.3 s, the lockup (word, tagline, title, halo) fades 3.6–4.0 s, and only
// then, at 4.05 s, the website rises; everything from the flight on is S later than
// in the first round (the site rose at 3.92 s then, under fading lockup text).
const S = 0.13;
const T = {
  fly: { start: 4.15 + S, land: 5.03 + S },  // the mark leaves the lockup and lands on the launcher's glyph
  // the launcher's first reveal: the loader's playFabEntry rise (280 ms), done as the mark
  // lands (rs1's); RESPOK's button has no ping
  enter: 5.03 + S - 0.28,
  glint: 5.06 + S,           // the sparkle on the landed mark (stage)
  cursorShow: 5.45 + S,
  move1: [5.5 + S, 6.32 + S],  // to the launcher (real hover on arrival)
  click1: 6.7 + S,           // press; release 0.09 s later → the real widget opens on its home
  move2: [7.75 + S, 8.25 + S], // to the home's chat action (the team is away: leave a message)
  click2: 8.37 + S,          // → the chat: Core asks for the AI's greeting
  intro: 8.92 + S,           // the greeting's answer arrives (a network's moment)
  qnaAfter: 0.32,            // and the Q&A chips' answer, that long after their request
  move3: [9.82 + S, 10.32 + S], // to the first chip
  click3: 10.45 + S,         // → the visitor's question; Core's AI thinking row
  think: [1.55, 1.35],       // the AI thinking, from the send to its answer
  read1: 1.05,               // after answer 1 is fully revealed, before the cursor comes back
  composer: 0.5,             // the glide into the composer
  cps: 23,                   // the visitor's typing speed (chars per second)
};
// The ending (s1's): the cursor closes the panel with its real X, the launcher
// comes back to its corner, the chip turns 03:13, then the mark leaves the
// launcher, flies back to the centre (the chip comes down once the site is gone) and the
// lockup builds again.
const END = {
  read: 1.75,     // the last answer alone, before the cursor comes back (the poster is just before)
  toX: 0.8,       // the cursor's glide to the panel's X
  press: 0.13,    // arrival → press
  flip: 0.6,      // release → the chip's minute turns
  beat: 1.3,      // release → the mark leaves the launcher
  flight: 1.2,    // the hand-over and the flight back to the centre
  rebuild: 2.2,   // the lockup builds again, as it did from 1 s on: the tagline at 1.0 s, the title line at
                  // 1.25 s (settled 2.1 s), its disc's twist at 1.5 s (settled 2.2 s), after the landing
  hold: 2.25,     // then the final frame, still but for the halo's breath (SERIES-FIX §2: 2.0–2.5 s; s1 2.3)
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
  at(T.intro, 'release', 'intro');
  at(T.move3[0] - 0.02, 'measure-chip');
  at(T.click3, 'down');
  at(T.click3 + 0.09, 'up');
  at(T.click3 + 0.22 + 0.32 + 0.04, 'park');      // the arrow has faded: the mouse leaves the panel
  // answer 1
  const send1 = T.click3 + 0.09;
  T.a1 = send1 + T.think[0];
  at(T.a1, 'answer', 0);
  const done1 = T.a1 + revealOf(A[0]);
  // the cursor comes back, clicks into the composer, the visitor types
  T.done1 = done1;
  T.cursor2Show = done1 + T.read1;
  T.move4 = [T.cursor2Show, T.cursor2Show + T.composer];
  T.click4 = T.move4[1] + 0.1;
  T.cursor2Hide = T.click4 + 0.2;
  at(T.move4[0] - 0.02, 'measure-input');
  at(T.click4, 'down');
  at(T.click4 + 0.09, 'up');
  at(T.cursor2Hide + 0.4, 'park');
  let t = T.click4 + 0.28;
  T.typeStart = t;
  const chars = Array.from(TYPED);
  for (let c = 0; c < chars.length; c++) {
    const jitter = ((c * 37 + 11) % 7 - 3) * 0.006;   // a little human unevenness, deterministic
    at(t, 'char', chars[c]);
    t += 1 / T.cps + jitter + (chars[c] === ' ' ? 0.02 : 0) + (chars[c] === ',' ? 0.08 : 0);
  }
  t += 0.22;
  at(t, 'enter');
  T.send2 = t;
  T.a2 = t + T.think[1];
  at(T.a2, 'answer', 1);
  T.lastDone = T.a2 + revealOf(A[1]);
  // ── the ending ──
  T.cursor3Show = T.lastDone + END.read;
  // The poster: the frame just after answer 1 is fully revealed: the AI's greeting,
  // the visitor's tapped question and the AI's whole answer, before the cursor
  // comes back (one complete question and answer; later frames show answer 1 cut
  // off at the top of the thread).
  T.poster = T.done1 + 0.3;
  T.move5 = [T.cursor3Show, T.cursor3Show + END.toX];                 // to the X, around the message rows
  T.click5 = T.move5[1] + END.press;
  const up5 = T.click5 + 0.09;
  T.move6 = [up5 + 0.1, up5 + 0.8];                                    // the hand relaxes, the arrow fades
  T.cursor3Hide = up5 + 0.15;
  T.flip = up5 + END.flip;
  const b0 = up5 + END.beat;
  // tint: the drawn mark turns from the away button's colours (white Question, outlined
  // Answer) to the lockup's (Ink, Signal) as the button starts to leave under it (rs1's)
  T.back = { start: b0, tint: b0 + 0.12, lift: b0 + 0.2, arrive: b0 + END.flight };
  T.end = T.back.arrive + END.rebuild + END.hold;
  at(T.move5[0] - 0.02, 'measure-close');
  at(T.click5, 'down');
  at(up5, 'up');
  at(up5, 'one-rise');                            // right after the X's release (same moment, sorted after it)
  at(T.cursor3Hide + 0.5, 'park');
  at(T.flip, 'story-class', 'tick');              // the chip's minute turns 12 → 13
  // the drawn mark fades in over the real glyph in 0.08 s; only once it is fully
  // opaque is the glyph hidden under it (hiding it earlier showed the Ink button
  // through the half-faded mark: a one-frame darker glyph)
  at(b0 + 0.1, 'launcher-class', 's1-covered');   // the drawn mark now covers the real glyph exactly: hide it under it
  at(b0 + 0.12, 'launcher-class', 's1-exit');     // the button shrinks away under the mark (its entrance, reversed)
  at(b0 + 0.3, 'story-class', 'ending');          // the website sinks away (siteOut, .75 s)
  // The chip is lockup art: it stays on its perch, above the browser window, until
  // the site has fully gone (siteOut ends at b0 + 1.05; a frame's margin), and only then
  // comes down (chipDown .6 s), landing above the logo as the word slides back in under it
  // (the word from rebuild + .4 s, the chip at rebuild + .5 s).
  at(b0 + 1.1, 'story-class', 'homing');
  at(T.back.arrive, 'story-class', 'rebuild');    // the lockup's own mark takes over; the word and lines return
  ev.sort((a, b) => a.t - b.t);
  return ev;
}

// ─── The workspace's availability (services/widget/availability.ts, wire shape) ───
const AVAILABILITY = {
  state: 'offline',
  reason: 'outside_hours',
  next_open_at: NEXT_OPEN,
  timezone: 'Europe/London',
  offline_mode: 'capture_message',
  labels: { online: "We're online", offline: "We're offline" },   // availability.ts DEFAULT_LABELS.en
  offline_message: '',
  liveChatEnabled: true,
};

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
    // (shared/widgetColor.ts): RESPOK's Ink rpk-kit-brand launcher and Ink accent, as rs1.
    primaryColor: '#3B82F6',
    secondaryColor: '#6366f1',
    // The workspace's own logo, as rs1 (the Thread symbol on a Paper tile): the AI, with no
    // logo of its own, answers under it (t1 botPerson → wsAvatar).
    logoUrl: `${ORIGIN}/rf1-ai/workspace-logo.svg`,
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
    availability: AVAILABILITY,
    attachments: { enabled: true, maxSizeMb: 10, allowedMimes: ['image/png', 'image/jpeg', 'application/pdf'], maxCount: 1, voiceNotesEnabled: true },
    composer: { emojiEnabled: true },
    readReceipts: { enabled: true },
    supportMode: 'ai_first',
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
    // A workspace that turned its AI agent on for visitors while the team is
    // away (buildAiAgentInfo: platform allowed, provider resolvable, intro on).
    aiAgent: {
      enabled: true,
      mode: 'auto_reply_when_offline',
      introEnabled: true,
      suppressGreeting: true,
      visitorFacing: true,
      introCapable: true,
      providerReady: true,
      reason: 'ok',
      agentName: AGENT,
      agentLogoUrl: null,
      disabledByPlatform: false,
      disabledMessage: null,
      handoffPrechatMessageLocalized: {},
    },
  };
}
// webyar.ai's options, less the one topic chip (s1's); t1-intl reads the same options (rs1's).
const TEMPLATE_OPTIONS = { navStyle: 'vb', navMode: 'active', topics: [], prechatMode: 'card', csat: true, transcriptEmail: false };
// The team (no names, no photos: the silhouette / the workspace's tile), all away at 3 a.m.
const TEAM = [
  { name: '', avatar: null, online: false },
  { name: '', avatar: null, online: false },
  { name: '', avatar: null, online: false },
];


// ─── The in-memory API: what this story's feature needs ───
const CID = '3f6b1d2e-9c4a-4e7b-8a15-6d2c9e0b7f31';
const server = { messages: [], conversation: null, introRow: null };
// Requests whose answer waits for a story moment (a network's latency, in story time).
const held = { intro: null, qna: null };
const gate = (name) => new Promise((resolve) => { held[name] = resolve; });
let qnaAsked = null;
/** An AI row as the server publishes it (realtime/publish.ts buildMessageEnvelope → visitorMessagePayload). */
function aiRow(id, body, at, source) {
  return {
    id, conversation_id: CID, role: 'agent', sender_type: 'ai', text: body, body, time: at, created_at: at, seen_at: null,
    metadata: { source, mode: 'auto_reply_when_offline', handoff: false, agent_name: AGENT, kb_article_ids: [], qna_ids: [] },
    sender_name: AGENT, sender_avatar: null,
  };
}

async function early({ p, method, json, body }, k) {
  if (p.endsWith('/api/widget/ai-agent/intro') && method === 'POST') {
    const b = body();
    if (b.preview !== true) k.errors.push('intro asked without preview');
    await gate('intro');
    k.log.fulfilled++;
    // services/ai-agent/intro.ts maybeSendIntro, preview: draw it, write nothing.
    return json({ sent: true, preview: true, conversationId: null, messageId: null, body: INTRO, agentName: AGENT, agentLogoUrl: null });
  }
  if (p.includes('/api/widget/ai-agent/qna-suggestions')) {
    qnaAsked = true;
    await gate('qna');
    k.log.fulfilled++;
    return json({ questions: QNA.map((q, i) => ({ id: `9b1c${i}e2a-5d4f-4c3b-9e8a-${String(i + 1).padStart(12, '0')}`, question: q })) });
  }
  return undefined;
}

async function api({ p, url, method, json, body }, k) {
  if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
    return json({ session_token: 'story-token', workspace_id: WS, protocol: 3, is_new_visitor: true, availability: AVAILABILITY, config: widgetConfig() });
  }
  if (p === '/api/widget/config') return json(widgetConfig());
  if (p === '/api/widget/availability') return json({ availability: AVAILABILITY });
  // widgetDepartments.ts's public shape: no departments, the general mode.
  if (p === '/api/widget/departments/visible') return json({ mode: 'general', channel: url.searchParams.get('channel') || 'chat', default_department_id: null, visible_departments: [] });
  // widget.ts PUT /action: a heartbeat or a page view answers ok.
  if (p === '/api/widget/action' && method === 'PUT') return json({ ok: true, presence_mode: 'realtime' });
  if (p.includes('/api/widget/identity/me')) return json({ identity_state: 'anonymous', contact: null });
  if (p.includes('/api/widget/identity/history')) return json({ conversation_id: null, messages: [] });
  if (p.includes('/api/widget/conversations') && p.endsWith('/read')) return json({ ok: true });
  if (p.includes('/api/widget/conversations') && p.endsWith('/csat')) return json({ closed_id: null, rateable: false, rating: null, operator: null, transcript: { available: false, to: null } });
  if (p.includes('/api/widget/conversations') && p.endsWith('/reactions')) return json({ reactions: {}, at: 1 });
  if (p.includes('/api/widget/conversations')) {
    const c = server.conversation;
    return json({ conversations: c ? [{ id: c.id, status: 'open', preview: c.preview, unreadCount: 0, outbound: c.outbound, updatedAt: c.at, lastMessageAt: c.at, attachmentKind: null, operatorName: null, operatorAvatar: null, operatorOnline: false }] : [] });
  }
  if (p.includes('/api/widget/history')) {
    const cid = url.searchParams.get('conversation_id') || '';
    return json({ messages: server.conversation && cid === server.conversation.id ? server.messages : [], assigned_operator: null });
  }
  if (p.includes('/api/widget/poll')) return json({ conversation_id: server.conversation ? server.conversation.id : null, messages: [] });
  if (p.endsWith('/api/widget/message') && method === 'POST') {
    const b = body();
    const text = b.message || b.text || b.content || '';
    const id = `5e0a${server.messages.length + 1}c7d-1b2f-4a6e-9d3c-000000000000`;
    const nowAt = await k.nowIso();
    let introMessage = null;
    if (!server.conversation) {
      server.conversation = { id: CID, at: nowAt, preview: '', outbound: false };
      // POST /message `ai_intro`: the server stores the greeting the visitor
      // saw just before their first message and echoes it (intro_message).
      if (b.ai_intro) {
        const before = new Date(Date.parse(nowAt) - 1).toISOString();
        introMessage = aiRow('7d2c0a9e-4f1b-4e8d-a6c3-5b9e1f0d2a7c', INTRO, before, 'ai_agent_intro');
        server.messages.push(introMessage);
      } else k.errors.push('first message without ai_intro');
    }
    server.conversation.at = nowAt; server.conversation.preview = text; server.conversation.outbound = true;
    server.messages.push({ id, conversation_id: CID, role: 'visitor', sender_type: 'contact', text, body: text, time: nowAt, created_at: nowAt, seen_at: null, metadata: {}, sender_name: null, sender_avatar: null });
    return json({ conversation_id: CID, message_id: id, status: 'sent', reply: null, reply_to_message_id: null, reply_to: null, ...(introMessage ? { intro_message: introMessage } : {}) });
  }
  if (p.includes('/api/realtime/connect')) {
    return json({ vendor: 'centrifugo', token: 't', ws_url: 'wss://realtime.shop.example', capabilities: { supportsTyping: true, supportsRealtime: true } });
  }
  if (p.includes('/api/widget/kb/categories')) return json({ locale: 'en', categories: [], articles: [] });
  if (p.endsWith('/api/widget/queue')) return json({ position: null, wait_minutes: null });
  return undefined;
}

// ─── The cursor plan (story px) ───
function plan(geo, k) {
  if (geo.lockup.title.w > 936) k.errors.push('the title line is ' + geo.lockup.title.w + ' px wide (more than 936)');
  if (!geo.night) k.errors.push('the launcher is not the away (rpk-kit-away) one');
  const { tipOnLauncher, glyph } = geo;
  const start = { x: 430, y: 1200 };
  return {
    // on the button the mark takes the away button's colours, then gives way to the real glyph
    // (RESPOK's reveal only rises the button at its own size, so the flight aims at the
    // launcher's box each frame, as rs1; `zoom` is unused there)
    fly: { start: T.fly.start, land: T.fly.land, close: T.enter + 0.08, end: T.enter + 0.45, glint: T.glint, from: geo.mark, zoom: ZOOM },
    // the way back: from the resting launcher's glyph to the mark alone in the centre
    back: { ...T.back, from: glyph, to: geo.markAlone },
    cursor: {
      windows: [
        { show: T.cursorShow, hide: T.click3 + 0.22, fade: 0.32 },
        { show: T.cursor2Show, hide: T.cursor2Hide, fade: 0.3 },
        { show: T.cursor3Show, hide: T.cursor3Hide, fade: 0.45 },
      ],
      moves: [
        { t0: T.move1[0], t1: T.move1[1], from: start, c1: { x: start.x + 170, y: start.y + 10 }, c2: { x: tipOnLauncher.x - 150, y: tipOnLauncher.y - 120 }, to: tipOnLauncher },
      ],
      clicks: [{ down: T.click1, up: T.click1 + 0.09, x: tipOnLauncher.x, y: tipOnLauncher.y, size: 1.1 }],
    },
  };
}

/** The message rows' box, as k.rowsBox(), but only what shows in the thread's scroll box. */
const visibleRowsBox = (page) => page.evaluate(() => {
  const sr = document.querySelector('gs-widget').shadowRoot;
  let b = null;
  for (const el of sr.querySelectorAll('.panel.visible .msg-line')) {
    const x = el.getBoundingClientRect();
    if (!(x.width > 0 && x.height > 0)) continue;
    let sc = el.parentElement;
    while (sc && !/(auto|scroll)/.test(getComputedStyle(sc).overflowY)) sc = sc.parentElement;
    const v = sc ? sc.getBoundingClientRect() : { top: -1e9, bottom: 1e9 };
    const t = Math.max(x.top, v.top), bt = Math.min(x.bottom, v.bottom);
    if (bt <= t) continue;
    b = b ? { l: Math.min(b.l, x.left), t: Math.min(b.t, t), r: Math.max(b.r, x.right), b: Math.max(b.b, bt) } : { l: x.left, t, r: x.right, b: bt };
  }
  return b;
});

// ─── This story's events ───
const handlers = {
  'measure-start': async (e, k) => {
    const { page, errors, plan } = k;
    const tipOnLauncher = k.geo.tipOnLauncher;
    const r = await k.boxOf('[data-home-action="chat"]');
    if (!r) { errors.push('no chat action on home'); return; }
    // where the home's scroll area ends (the footer's top) and the cards in it
    const home = await page.evaluate(() => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const sc = sr.querySelector('.panel.visible .wy-home-scroll');
      if (!sc) return null;
      const x = sc.getBoundingClientRect();
      const items = [...sc.children].map((c) => { const y = c.getBoundingClientRect(); return { cls: String(c.className).slice(0, 24), t: Math.round(y.top * 10) / 10, b: Math.round(y.bottom * 10) / 10 }; }).filter((k) => k.b > k.t);
      return { edge: Math.round(x.bottom * 10) / 10, items };
    });
    console.error('home', JSON.stringify(home));
    if (!home) errors.push('no home scroll area');
    else {
      // the edge must fall in a gap between the scroll area's items, not through one
      const cut = home.items.filter((k) => k.t < home.edge && k.b > home.edge);
      if (cut.length) errors.push('the home view\'s scroll edge (' + home.edge + ') cuts through ' + cut.map((k) => k.cls + ' ' + k.t + '–' + k.b).join(', '));
    }
    const to = { x: r.x + r.w * 0.42, y: r.y + r.h * 0.56 };
    plan.cursor.moves.push({ t0: T.move2[0], t1: T.move2[1], from: tipOnLauncher, c1: { x: tipOnLauncher.x - 60, y: tipOnLauncher.y - 160 }, c2: { x: to.x + 120, y: to.y + 120 }, to });
    plan.cursor.clicks.push({ down: T.click2, up: T.click2 + 0.09, x: to.x, y: to.y, size: 0.9 });
    await k.setup();
  },
  release: async (e, k) => {
    if (e.data === 'intro') {
      if (!held.intro) { k.errors.push('the AI greeting was never asked for'); return; }
      held.intro(); held.intro = null;
      await k.settle();
      // the chips' answer, a moment after the greeting asked for them
      k.schedule(T.intro + T.qnaAfter, 'release', 'qna');
    } else if (e.data === 'qna') {
      if (!held.qna) { k.errors.push('the Q&A chips were never asked for'); return; }
      held.qna(); held.qna = null;
      await k.settle();
    }
  },
  'measure-chip': async (e, k) => {
    const { plan } = k;
    const r = await k.page.evaluate((q) => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      for (const b of sr.querySelectorAll('[data-qna-question]')) {
        if (b.getAttribute('data-qna-question') !== q) continue;
        const x = b.getBoundingClientRect();
        if (x.width > 0 && x.height > 0) return { x: x.left, y: x.top, w: x.width, h: x.height };
      }
      return null;
    }, QNA[CHIP]);
    if (!r) { k.errors.push('no Q&A chip'); return; }
    const from = k.lastTo();
    // In English the chips sit on the left and the visitor's bubble lands on the right, at
    // the chip's height, with its copy/reply actions just left of it (a pointer there shows
    // them): the click lands on the chip's first quarter, well left of that.
    const to = { x: r.x + r.w * 0.25, y: r.y + r.h * 0.58 };
    plan.cursor.moves.push({ t0: T.move3[0], t1: T.move3[1], from, c1: { x: from.x + 30, y: from.y - 160 }, c2: { x: to.x + 90, y: to.y + 120 }, to });
    // The chip gives way to the visitor's bubble on the right: a short ripple, and the hand
    // leaves at once (right after the release), down and left, clear of the new row and of
    // the AI's thinking row under it.
    plan.cursor.clicks.push({ down: T.click3, up: T.click3 + 0.09, x: to.x, y: to.y, size: 0.7, dur: 0.15 });
    plan.cursor.moves.push({ t0: T.click3 + 0.1, t1: T.click3 + 0.5, from: to, c1: { x: to.x - 30, y: to.y + 40 }, c2: { x: to.x - 70, y: to.y + 110 }, to: { x: to.x - 85, y: to.y + 135 }, ease: 'out' });
    await k.setup();
  },
  'measure-input': async (e, k) => {
    const { plan } = k;
    const r = await k.boxOf('[data-msg-input]');
    const pr = await k.boxOf('.panel.visible');
    if (!r || !pr) { k.errors.push('no composer'); return; }
    // in from the browser window's margin, left of the panel, at the composer's
    // height: never across the thread (a row under the pointer shows its actions)
    const to = { x: r.x + r.w * 0.55, y: r.y + r.h * 0.5 };
    const from = { x: pr.x - 70, y: to.y + 150 };
    plan.cursor.moves.push({ t0: T.move4[0], t1: T.move4[1], from, c1: { x: from.x + 10, y: to.y + 40 }, c2: { x: to.x - 200, y: to.y + 6 }, to });
    k.offRows('composer', plan.cursor.moves[plan.cursor.moves.length - 1], await k.rowsBox());
    plan.cursor.clicks.push({ down: T.click4, up: T.click4 + 0.09, x: to.x, y: to.y, size: 0.7 });
    await k.setup();
  },
  'measure-close': async (e, k) => {
    const { plan } = k;
    // the X in the conversation's header (the panel's own close button)
    const r = await k.boxOf('.panel.visible [data-panel-close]');
    const pr = await k.boxOf('.panel.visible');
    if (!r || !pr) { k.errors.push('no close button in the open panel'); return; }
    // The way to the X goes around the message rows (a row under the pointer
    // shows its copy and reply actions). In English the X is at the header's right
    // end, so the arrow comes back over the shop's page above the panel and comes
    // down onto the X from above, crossing nothing but the header's corner. After
    // the press the hand relaxes, up and right, away from where the panel was.
    const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.55 };
    const from = { x: to.x - 150, y: pr.y - 190 };
    plan.cursor.moves.push({ t0: T.move5[0], t1: T.move5[1], from, c1: { x: from.x + 40, y: from.y + 20 }, c2: { x: to.x - 10, y: to.y - 90 }, to });
    // (the rows' box clipped to the thread's own scroll box: rows scrolled out above it are
    // hidden under the header and never under the pointer)
    k.offRows('X', plan.cursor.moves[plan.cursor.moves.length - 1], await visibleRowsBox(k.page));
    plan.cursor.clicks.push({ down: T.click5, up: T.click5 + 0.09, x: to.x, y: to.y, size: 0.8 });
    plan.cursor.moves.push({ t0: T.move6[0], t1: T.move6[1], from: to, c1: { x: to.x + 14, y: to.y - 8 }, c2: { x: to.x + 34, y: to.y - 22 }, to: { x: to.x + 44, y: to.y - 30 }, ease: 'out' });
    await k.setup();
  },
  // The launcher's first reveal, as RESPOK's loader plays it (applyFabConfig on the first
  // reveal → playFabEntry): revealed, then a Web Animation up from below its resting place (rs1's).
  reveal: async (e, k) => {
    await k.page.evaluate(() => {
      const l = document.querySelector('gs-widget').shadowRoot.querySelector('.launcher');
      l.classList.remove('pending', 'enter'); l.classList.add('revealed');
      l.animate([{ transform: 'translateY(var(--gs-fab-exit,112px))' }, { transform: 'translateY(0)' }],
        { duration: 280, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'none' });
    });
  },
  'one-rise': async (e, k) => {
    // Closing plays two rises of the button at once: the loader's playFabEntry (a
    // 280 ms WAAPI rise, triggerClose) and t1's own transform transition (.44 s
    // spring after .2 s, `.launcher:not(.open):not(:hover)`). The WAAPI one hides the
    // other while it runs; when it ends, the transition, still mid-spring, shows
    // through: the button drops ~28 px and springs back. Keep only the loader's rise.
    await k.page.evaluate(() => {
      const l = document.querySelector('gs-widget').shadowRoot.querySelector('.launcher');
      l.classList.add('f1-one-rise');
      for (const a of l.getAnimations()) if (a.transitionProperty === 'transform') a.cancel();
    });
  },
  'story-class': async (e, k) => {
    await k.page.evaluate((c) => document.querySelector('.story').classList.add(c), e.data);
    if (e.data === 'tick') {
      // the chip and the widget's clock agree: it is 3:13 AM now in London
      const hm = await k.page.evaluate(() => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit' }).format(new Date()));
      if (hm !== '03:13') k.errors.push('the page clock reads ' + hm + ' at the flip');
    }
  },
  answer: async (e, k) => {
    // The AI's answer, as runAiAfterVisitorMessage publishes it (insertAiMessage → the conversation channel).
    const at = await k.nowIso();
    const row = aiRow(`c41e${e.data + 1}b8f-2a7d-4e9c-b5a1-0f3d6e8c2b94`, A[e.data], at, 'ai_agent');
    server.messages.push(row);
    server.conversation.at = at; server.conversation.preview = A[e.data]; server.conversation.outbound = false;
    await k.page.evaluate((r) => window.__gsMessage([r]), row);
    await k.settle();
  },
};

// F1_DBG="t0,t1": log the launcher's box, classes and animations each frame in that window
const DBG = process.env.F1_DBG ? process.env.F1_DBG.split(',').map(Number) : null;
const hoverAt = [];
const r2 = kit.r2;

kit.main({
  name: NAME, dir: __dirname, origin: ORIGIN, ws: WS, clockStart: CLOCK_START,
  zoom: ZOOM, host: HOST, panelH: PANEL_H, T, events: buildEvents(), server,
  early, api, plan, handlers,
  afterFreeze: async ({ page }) => {
    // The story's clock: 3:13:00 AM London exactly when the chip flips.
    const storyStart = MINUTE_13 - Math.round(T.flip * 1000);
    const before = await page.evaluate(() => Date.now());
    if (before >= storyStart) throw new Error('the boot ran past the story clock (' + new Date(before).toISOString() + ')');
    await page.clock.setSystemTime(storyStart);
  },
  // f1-one-rise: after the X, only the loader's own rise moves the button (see 'one-rise').
  shadowCss: kit.COVERED_RPK + '.launcher.rpk-kit.f1-one-rise{transition:none!important}' + kit.EXIT_RPK,
  launcherKit: 'rpk-kit',
  contextOptions: { locale: 'en-US', timezoneId: 'Europe/London' },
  geoExtra: ({ page }) => page.evaluate(() => {
    for (const a of document.getAnimations()) { a.pause(); a.currentTime = 3500; }
    const rr = (el) => { const x = el.getBoundingClientRect(); return { l: Math.round(x.left * 10) / 10, t: Math.round(x.top * 10) / 10, w: Math.round(x.width * 10) / 10, h: Math.round(x.height * 10) / 10 }; };
    const lockup = { logo: rr(document.querySelector('.logo svg')), desc: rr(document.querySelector('.desc')), title: rr(document.querySelector('.title')),
      titleText: rr(document.querySelector('.title .tt')), clock: rr(document.querySelector('.clock')),
      titleFont: getComputedStyle(document.querySelector('.title')).fontSize };
    for (const a of document.getAnimations()) { a.currentTime = 0; }
    const night = document.querySelector('gs-widget').shadowRoot.querySelector('.launcher').classList.contains('rpk-kit-away');
    return { lockup, night };
  }),
  // the flying mark follows the launcher's box as its entrance plays; and no
  // message row may be under the pointer (t1 shows its copy/reply actions then)
  flight: async (t, k) => {
    const hovered = await k.page.evaluate((t) => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const l = sr.querySelector('.launcher'), r = l.getBoundingClientRect();
      window.__stage.flight(t, { x: r.left, y: r.top, w: r.width, h: r.height, pending: l.classList.contains('pending') });
      return !!sr.querySelector('.msg-line:hover');
    }, t);
    if (hovered) hoverAt.push(Math.round(t * 100) / 100);
    if (DBG && t >= DBG[0] - 1e-6 && t <= DBG[1] + 1e-6) {
      const info = await k.page.evaluate(() => {
        const sr = document.querySelector('gs-widget').shadowRoot;
        const l = sr.querySelector('.launcher'), r = l.getBoundingClientRect();
        return { top: Math.round(r.top * 10) / 10, cls: l.className, hover: l.matches(':hover'), tf: getComputedStyle(l).transform,
          anims: l.getAnimations().map((a) => ({ k: a.constructor.name, n: a.animationName || a.transitionProperty || 'waapi', ps: a.playState, ct: Math.round(a.currentTime), born: window.__born.get(a) })) };
      });
      console.error('dbg', t.toFixed(3), JSON.stringify(k.mouse), JSON.stringify(info));
    }
  },
  afterLoop: (k) => {
    if (qnaAsked === null) k.errors.push('the Q&A chips were never asked for');
    if (hoverAt.length) k.errors.push('a message row is hovered (its actions show) at ' + hoverAt.join(', '));
  },
  // the poster (T.poster) is the open conversation (just after answer 1 completes), not the closing logo
  timeline: () => ({ siteRises: 4.05, intro: r2(T.intro), chip: r2(T.click3), a1: r2(T.a1), done1: r2(T.done1), typeStart: r2(T.typeStart), send2: r2(T.send2), a2: r2(T.a2), lastDone: r2(T.lastDone), poster: r2(T.poster), clickX: r2(T.click5), flip: r2(T.flip), handOver: r2(T.back.start), homing: r2(T.back.start + 1.1), landCentre: r2(T.back.arrive), logoSettled: r2(T.back.arrive + END.rebuild), end: r2(T.end) }),
});
