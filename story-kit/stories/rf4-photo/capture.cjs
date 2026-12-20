#!/usr/bin/env node
// rf4-photo: the RESPOK edition of f4-photo (RESPOK.md): sending a photo in RESPOK's REAL
// chat widget (the International edition, template t1-intl, RESPOK's launcher), recorded
// frame by frame as a 1080x1920 story. Built on rs1-widget/capture.cjs (the RESPOK base).
// Everything below that names WebYar's look describes f4, the original.
//
// The page is f4-photo/index.html (the white kit backdrop, the logo shot as an
// instant print that develops, a sneaker shop's product page, the operating
// system's file chooser the paperclip opens, the photo that flies from it, the
// flying mark and a drawn mouse cursor). Into it the repository's own public/widget/loader.js boots
// exactly as on a customer's site: POST /api/widget/boot (answered here, with
// webyar.ai's look: template t1 and its options, the brand colour, attachments
// on as a workspace that enabled them has them), the launcher, then on the
// first intent the registry, the t1 renderer, runtime.js and its modules, all
// served from the local checkout. Every API call is answered in memory and
// everything else is aborted, so nothing leaves the machine and no real
// conversation exists.
//
// The photo goes through the widget's own path: the cursor clicks the real
// paperclip (its <input type=file> opens the browser's file chooser, which
// Playwright intercepts), the stage draws that chooser (a neutral OS dialog; the
// photo is double-clicked in it) and the photo's flight, and as it lands the file (photo-sneaker.jpg, drawn by gen-assets.cjs) is set on
// that real input. runtime.js then shows its own preview in the composer and
// uploads it: POST /api/widget/attachments/init (10 %, then 40 % when answered)
// and /attachments/:id/upload (base64 JSON; ready when answered), the answers
// held here until their moment so the real progress is seen. Enter sends the
// caption with the attachment id; the bubble's image is read back by Core from
// GET /api/widget/attachments/:id (answered here with the same bytes). The
// team answers over a stand-in realtime driver, then sends a photo of its own
// (a message row with an attachment, as the operator panel's upload makes).
//
// Time is virtual. page.clock freezes the widget's timers; each frame the clock
// advances 1/30 s, the scripted events due by then run, and every CSS animation
// and transition in the page and in the widget's shadow root is paused and set
// to (now − the moment it began). So the motion is the widget's own,
// frame-exact, whatever the machine's speed.
//
// Usage: node rf4-photo/capture.cjs [outdir] [--fps 30] [--only 3.2,6.4] [--until 8] [--keep-frames] [--probe]
//   outdir defaults to out/rf4-photo (relative to the stories folder).
//   --only renders just those moments as PNGs (stills; the whole timeline still runs).
// Env: PW (playwright package path), CHROME (browser executable), REPO (the checkout).
const path = require('path');
const fs = require('fs');
const kit = require('../kit/widget-story.cjs');
const { opt, has, FPS } = kit;
const NAME = 'rf4-photo';

// ─── The site the story pretends to be on (reserved name, never resolves) ───
const ORIGIN = 'https://shop.example';
const WS = '5f0c3a2e-8b1d-4c6e-9a7f-2d4b6e8f0a1c';
const CLOCK_START = '2026-12-16T10:41:00Z'; // 10:41 AM in London (the context's zone)

// ─── Geometry (story px) ───
const ZOOM = 2.05;                 // the widget at 2.05x: its 14.5px message text reads ~30px
const HOST = { x: 48, y: 326, w: 984, h: 1280 }; // the browser window's page area (stage.css .site .page)
const PANEL_H = 568;               // the panel's own max-height (CSS px): a browser window ~686px tall

// ─── The conversation ───
const CAPTION = 'Do you have this one in size\u00A042?';
const ANSWER = 'Yes, size 42 is in stock.\nIt will ship today.';   // the series' written register, no emoji (SERIES-FIX §5)
// The files: the visitor's photo (picked in the stage's OS file chooser) and the team's.
// Names as a phone's camera writes them (the server keeps [A-Za-z0-9_.-] only).
// Both are JPEGs, as a phone's camera writes its photos (image/jpeg is in allowedMimes).
const PHOTO = { path: path.join(__dirname, 'photo-sneaker.jpg'), name: 'IMG_4207.jpg', mime: 'image/jpeg' };
const TEAM_PHOTO = { path: path.join(__dirname, 'photo-pair42.jpg'), name: 'IMG_5126.jpg', mime: 'image/jpeg' };
const ATT_VISITOR = '6b1f3c2a-4d5e-4f60-8a71-92b3c4d5e6f7';
const ATT_TEAM = '7c2a4d3b-5e6f-4071-9b82-a3c4d5e6f708';

// ─── The timeline (story seconds) ───
const T = {
  // the intro: the lockup builds (as s1's), the title rises; the shutter fires and the
  // lockup is the picture of a white print, developing pale → full colour; the print
  // is laid away (the lockup is gone by 4.64 s), then the site develops in at 4.7 s
  // (stage.css) and the mark flies to the corner
  shot1: 3.2,
  leave: [4.32, 4.64],       // the print, the word, the tagline and the title go (stage.css has the same times)
  fly: { start: 4.85, land: 5.73 },   // the mark leaves the lockup and lands on the launcher's glyph
  enter: 5.45,               // the launcher's first reveal: the loader's playFabEntry rise (280 ms), done as the mark lands
  cursorShow: 6.1,
  move1: [6.15, 7.0],        // to the launcher (real hover on arrival)
  click1: 7.37,              // press; release 0.09 s later → the real widget opens
  move2: [8.0, 8.52],        // to "Start a conversation" on the home view
  click2: 8.65,
  move3: [8.87, 9.47],       // to the paperclip
  click3: 9.61,              // → the browser's file chooser (intercepted): the stage's OS dialog
  pkIn: 9.75,
  move4: [10.17, 10.83],     // to the sneaker photo (hover)
  click4: 11.07,             // a double-click: select …
  click4b: 11.27,            // … and open
  // the photo's flight into the composer: it lifts off its thumbnail as a print and
  // sets off at once (0.08 s, no hold), one 1.13 s trip that stays over the open
  // chooser (it reaches y 1305, under the slot's top); the chooser closes in one frame
  // behind the photo once it has settled, 0.1 s before the file lands in the widget.
  // So no frame has the print over the widget's header, a bubble or its text.
  lift: 11.39, fly0: 11.47, pkOut: 12.5, land: 12.6,
  move5: [12.6, 13.18],      // down to the text box
  click5: 13.3,
  cursorHide: 13.5,
  typeStart: 13.57,
  init: 13.2,                // /attachments/init answered → 40 %
  upload: 14.53,             // /upload answered → ready (held so the real progress can be read)
};
const CPS = 19;                  // the caption's typing speed (chars per second)
const MEDIA_WAIT = 0.32;         // a bubble's image comes back from GET /attachments/:id
const AFTER_SEND_TYPING = 0.42;  // the team has read it and starts typing
const TYPING_FOR = 0.95;
const PHOTO_AFTER = 1.3;         // the answer alone, then the team's photo (an upload from the panel: no typing row, so the thread steps once)
// The ending (owner, 2026-12-16, s1): the opening in reverse. The cursor closes the
// panel with its real X, the launcher comes back to its corner, then the mark
// leaves the launcher, flies back up to the centre and the lockup builds again
// with the title; the shutter fires once more and the lockup develops in its
// print, which stays (the final hold).
const END = {
  read: 1.4,      // the team's photo, before the cursor comes back
  toX: 0.8,       // the cursor's glide to the panel's X
  press: 0.13,    // arrival → press
  beat: 1.2,      // release → the mark leaves the launcher (close, the launcher's return, a calm beat)
  flight: 1.2,    // the hand-over and the flight back to the centre
  snapAt: 2.2,    // the last shot, once the title has settled (1.3 + .85 s after the landing)
  develop: 1.0,   // the print's picture develops (its colour is in 1.0 s after the shot)
  hold: 2.3,      // the final print, still (SERIES-FIX §2: 2.0–2.5 s)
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
  at(T.move3[0] - 0.02, 'measure-attach');
  at(T.click3, 'down');
  at(T.click3 + 0.09, 'up');           // the real paperclip: its file input opens the chooser
  at(T.move4[0] - 0.02, 'measure-pick');
  at(T.click4, 'down');                // a double-click on the photo, on the stage's dialog
  at(T.click4 + 0.08, 'up');           // (it lies over the page: nothing of the widget gets these)
  at(T.click4b, 'down');
  at(T.click4b + 0.08, 'up');
  at(T.lift - 0.1, 'measure-preview');  // where the photo will land, known before it lifts off its tile
  at(T.land, 'pick');                  // the file is set on the widget's own input as the photo lands
  at(T.init, 'release', 'init');
  at(T.upload, 'release', 'upload');
  at(T.move5[0] - 0.02, 'measure-input');
  at(T.click5, 'down');
  at(T.click5 + 0.09, 'up');
  at(T.cursorHide + 0.4, 'park');
  let t = T.typeStart;
  const chars = Array.from(CAPTION);
  for (let c = 0; c < chars.length; c++) {
    const jitter = ((c * 37 + 11) % 7 - 3) * 0.006;   // a little human unevenness, deterministic
    at(t, 'char', chars[c]);
    t += 1 / CPS + jitter + (chars[c] === ' ' ? 0.02 : 0) + (chars[c] === ',' ? 0.08 : 0);
  }
  t += 0.22;
  if (t < T.upload + 0.3) t = T.upload + 0.3;  // Enter only once the upload is ready (the real send waits for it)
  T.send = t;
  at(t, 'enter');
  at(t + MEDIA_WAIT, 'release', 'media:' + ATT_VISITOR);
  const typingAt = t + AFTER_SEND_TYPING;
  at(typingAt, 'typing');
  T.answer = typingAt + TYPING_FOR;
  at(T.answer, 'answer');
  T.teamPhoto = T.answer + PHOTO_AFTER;
  at(T.teamPhoto, 'team-photo');
  at(T.teamPhoto + MEDIA_WAIT * 0.8, 'release', 'media:' + ATT_TEAM);
  // ── the ending ──
  T.cursor2Show = T.teamPhoto + END.read;
  T.poster = Number(opt('poster', 0)) || (T.answer + 0.9);   // the visitor's photo and the team's answer, both whole (later the thread scrolls)
  T.move6 = [T.cursor2Show + 0.05, T.cursor2Show + 0.05 + END.toX];   // to the X
  T.click6 = T.move6[1] + END.press;
  const up6 = T.click6 + 0.09;
  T.move7 = [up6 + 0.1, up6 + 0.8];                                    // the hand relaxes, the arrow fades
  T.cursor2Hide = up6 + 0.15;
  const b0 = up6 + END.beat;
  T.back = { start: b0, tint: b0 + 0.16, lift: b0 + 0.28, arrive: b0 + END.flight };
  T.snap2 = T.back.arrive + END.snapAt;
  T.end = T.snap2 + END.develop + END.hold;
  at(T.move6[0] - 0.02, 'measure-close');
  at(T.click6, 'down');
  at(up6, 'up');
  at(T.cursor2Hide + 0.5, 'park');
  at(b0 + 0.14, 'launcher-class', 'f4-covered');  // the drawn white bubble now covers the real glyph exactly: hide it under it
  at(b0 + 0.18, 'launcher-class', 'f4-exit');     // the button shrinks away under the mark (its entrance, reversed)
  at(b0 + 0.3, 'story-class', 'ending');        // the website fades back to a blank page, as it developed in
  at(T.back.arrive, 'story-class', 'rebuild');  // the lockup's own mark takes over; the word, line and title return (then the shot)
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
    logoUrl: `${ORIGIN}/rf4-photo/workspace-logo.svg`,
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
// webyar.ai's options, less the one topic chip (the visitor writes instead of picking one); t1-intl reads the
// same options (its logoDirection left out: Thread, the launcher's own).
const TEMPLATE_OPTIONS = { navStyle: 'vb', navMode: 'active', topics: [], prechatMode: 'card', csat: true, transcriptEmail: false };
const TEAM = [
  { name: '', avatar: null, online: true },
  { name: '', avatar: null, online: true },
  { name: '', avatar: null, online: true },
];
const OPERATOR = { name: '', avatar: null, online: true };

/** A realtime driver standing in for Centrifugo: it only carries the team's typing and messages. */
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

// ─── The in-memory API: the chat and the attachments ───
const server = { messages: [], conversation: null, attachments: {} };
// Gates: an answer held until its moment on the story's clock (the upload's
// progress, an image read back). A held request is not "in flight" for settle().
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
const bytesOf = { [ATT_VISITOR]: fs.readFileSync(PHOTO.path), [ATT_TEAM]: fs.readFileSync(TEAM_PHOTO.path) };
// The server's own name rule (server/routes/widgetAttachments.ts safeFileName).
const safeFileName = (name, mime) => String(name || '').replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').replace(/^[._]+|[._]+$/g, '').slice(0, 80) || `file.${mime.split('/')[1]}`;
const publicMeta = (a) => ({ id: a.id, file_name: a.file_name, mime_type: a.mime_type, size_bytes: a.size_bytes, kind: a.mime_type.startsWith('image/') ? 'image' : a.mime_type.startsWith('audio/') ? 'audio' : 'file' });
server.attachments[ATT_TEAM] = { id: ATT_TEAM, file_name: TEAM_PHOTO.name, mime_type: TEAM_PHOTO.mime, size_bytes: bytesOf[ATT_TEAM].length, status: 'attached' };

// the held answers (before they count as in flight)
async function early({ p, method }) {
  if (p === '/api/widget/attachments/init' && method === 'POST') await gate('init');
  else if (/^\/api\/widget\/attachments\/[^/]+\/upload$/.test(p) && method === 'POST') await gate('upload');
  else if (/^\/api\/widget\/attachments\/[^/]+$/.test(p) && method === 'GET') await gate('media:' + decodeURIComponent(p.split('/').pop()));
}

async function api({ p, url, method, json, body, fulfill }, k) {
  if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
    return json({ session_token: 'story-token', workspace_id: WS, protocol: 3, is_new_visitor: true, availability: { state: 'online' }, config: widgetConfig() });
  }
  if (p === '/api/widget/config') return json(widgetConfig());
  // ── attachments (server/routes/widgetAttachments.ts: the same answers) ──
  if (p === '/api/widget/attachments/init' && method === 'POST') {
    const b = body();
    const cfg = widgetConfig().attachments;
    if (!cfg.allowedMimes.includes(b.mime_type)) return json({ error: 'File type not allowed', mime_type: b.mime_type }, 415);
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
      headers: { 'Cache-Control': 'private, max-age=300', 'Content-Disposition': `inline; filename="${row.file_name}"`, 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'cross-origin' } });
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
    if (att) { att.status = 'attached'; server.conversation.attachmentKind = 'image'; }
    server.conversation.at = at; server.conversation.preview = b.text || b.content || '';
    server.messages.push({ id, role: 'visitor', sender_type: 'contact', text: b.text || b.content || '', time: at, conversation_id: 'c-story', attachment: att ? publicMeta(att) : null });
    return json({ ok: true, conversation_id: 'c-story', message_id: id });
  }
  if (p.includes('/api/realtime/connect')) {
    return json({ vendor: 'centrifugo', token: 't', ws_url: 'wss://realtime.shop.example', capabilities: { supportsTyping: true, supportsRealtime: true } });
  }
  if (p.includes('/api/widget/ai-agent/qna-suggestions')) return json({ questions: [] });
  if (p.includes('/api/widget/kb/categories')) return json({ locale: 'en', categories: [], articles: [] });
  if (p.endsWith('/api/widget/queue')) return json({ position: null, wait_minutes: null });
}

// An image the widget just got (a blob: URL) decodes before the frame is taken.
const waitImages = (page) => page.evaluate(() => Promise.all([...document.querySelector('gs-widget').shadowRoot.querySelectorAll('img')]
  .filter((im) => im.src && !im.complete).map((im) => new Promise((r) => { im.addEventListener('load', r, { once: true }); im.addEventListener('error', r, { once: true }); setTimeout(r, 0); }))));
// The browser's file chooser (the widget's own <input type=file>): intercepted, kept for the landing.
let chooser = null;

// ─── The cursor plan (story px) ───
function plan(geo) {
  const { tipOnLauncher, glyph } = geo;
  const start = { x: 430, y: 1180 };
  return {
    // on the button the mark turns into the white bubble, then gives way to the real glyph
    fly: { start: T.fly.start, land: T.fly.land, whiten: T.enter + 0.08, end: T.enter + 0.45, from: geo.mark },
    // the way back: from the resting launcher's glyph to the mark alone in the centre
    back: { ...T.back, from: glyph, to: geo.markAlone },
    // the instant print: the two shots, the intro's print laid away, the ending's rebuild
    print: { shot1: T.shot1, shot2: T.snap2, leave: T.leave, rebuild: T.back.arrive },
    // the OS file chooser and the photo's flight (the photo and the composer's thumbnail are measured later)
    pk: { in: T.pkIn, hover: T.move4[1], down: T.click4, lift: T.lift, fly0: T.fly0, land: T.land, out0: T.pkOut, tile: null, thumb: null },
    // a soft glow around the real preview row while it uploads, a pulse when it is ready
    glow: { t0: T.land + 0.22, ready: T.upload, t1: T.upload + 0.6 },
    teamRing: null,
    cursor: {
      windows: [{ show: T.cursorShow, hide: T.cursorHide, fade: 0.3 }, { show: T.cursor2Show, hide: T.cursor2Hide, fade: 0.45 }],
      moves: [
        { t0: T.move1[0], t1: T.move1[1], from: start, c1: { x: start.x + 170, y: start.y + 10 }, c2: { x: tipOnLauncher.x - 150, y: tipOnLauncher.y - 120 }, to: tipOnLauncher },
      ],
      clicks: [{ down: T.click1, up: T.click1 + 0.09, x: tipOnLauncher.x, y: tipOnLauncher.y, size: 1.1 }],
    },
  };
}

/** The first element matching sel in the widget (visible or not), in story px. */
const firstBox = (page, sel) => page.evaluate((sel) => {
  const b = document.querySelector('gs-widget').shadowRoot.querySelector(sel);
  if (!b) return null;
  const x = b.getBoundingClientRect();
  return { x: x.left, y: x.top, w: x.width, h: x.height };
}, sel);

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
    const { plan } = k, tipOnLauncher = k.geo.tipOnLauncher;
    const r = await firstBox(k.page, '[data-home-action="chat"]');
    if (!r) { k.errors.push('no "Start a conversation" button on home'); return; }
    const to = { x: r.x + r.w * 0.42, y: r.y + r.h * 0.56 };
    plan.cursor.moves.push({ t0: T.move2[0], t1: T.move2[1], from: tipOnLauncher, c1: { x: tipOnLauncher.x - 60, y: tipOnLauncher.y - 160 }, c2: { x: to.x + 120, y: to.y + 120 }, to });
    plan.cursor.clicks.push({ down: T.click2, up: T.click2 + 0.09, x: to.x, y: to.y, size: 0.9 });
    await k.setup();
  },
  'measure-attach': async (e, k) => {
    const { plan } = k;
    // the real paperclip in the composer
    const r = await k.page.evaluate(() => {
      const b = document.querySelector('gs-widget').shadowRoot.querySelector('[data-attach-btn]');
      if (!b || b.disabled) return null;
      const x = b.getBoundingClientRect();
      return { x: x.left, y: x.top, w: x.width, h: x.height };
    });
    if (!r) { k.errors.push('no enabled paperclip in the composer'); return; }
    const from = k.lastTo();
    const to = { x: r.x + r.w * 0.52, y: r.y + r.h * 0.56 };
    plan.cursor.moves.push({ t0: T.move3[0], t1: T.move3[1], from, c1: { x: from.x + 120, y: from.y - 60 }, c2: { x: to.x - 40, y: to.y - 170 }, to });
    plan.cursor.clicks.push({ down: T.click3, up: T.click3 + 0.09, x: to.x, y: to.y, size: 0.7 });
    await k.setup();
  },
  'measure-pick': async (e, k) => {
    const { plan } = k;
    // the photo in the stage's OS dialog (the file chooser the paperclip opened)
    if (!chooser) k.errors.push('the paperclip opened no file chooser');
    const tile = await k.page.evaluate(() => window.__stage.measurePick());
    plan.pk.tile = tile;
    const from = k.lastTo();
    const to = { x: tile.x + tile.w * 0.58, y: tile.y + tile.h * 0.62 };
    plan.cursor.moves.push({ t0: T.move4[0], t1: T.move4[1], from, c1: { x: from.x - 40, y: from.y - 220 }, c2: { x: to.x + 120, y: to.y + 180 }, to });
    plan.cursor.clicks.push({ down: T.click4, up: T.click4 + 0.08, x: to.x, y: to.y, size: 0.6, sys: true });
    plan.cursor.clicks.push({ down: T.click4b, up: T.click4b + 0.08, x: to.x, y: to.y, size: 0.75, sys: true });
    await k.setup();
  },
  'measure-preview': async (e, k) => {
    // Where the composer's own thumbnail will be: its preview row, shown for a
    // moment with lines of the height it will carry, measured, hidden again
    // (runtime.js fills and shows it itself once the file is set).
    const r = await k.page.evaluate(() => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const pv = sr.querySelector('[data-attach-preview]');
      if (!pv) return null;
      const nm = sr.querySelector('[data-attach-name]'), sb = sr.querySelector('[data-attach-sub]'), tr = sr.querySelector('[data-attach-track]');
      const keep = [pv.hidden, nm.textContent, sb.textContent, tr.hidden];
      pv.hidden = false; nm.textContent = 'x'; sb.textContent = 'x'; tr.hidden = false;
      const th = sr.querySelector('[data-attach-thumb]').getBoundingClientRect();
      const rad = parseFloat(getComputedStyle(sr.querySelector('[data-attach-thumb]')).borderTopLeftRadius) || 8;
      pv.hidden = keep[0]; nm.textContent = keep[1]; sb.textContent = keep[2]; tr.hidden = keep[3];
      return { x: th.left, y: th.top, w: th.width, h: th.height, r: rad * 2.05 };
    });
    if (!r) { k.errors.push('no attachment preview in the composer'); return; }
    k.plan.pk.thumb = r;
    await k.setup();
  },
  pick: async (e, k) => {
    // The photo lands: the file goes into the widget's own <input type=file>.
    if (!chooser) { k.errors.push('no file chooser to set the photo on'); return; }
    await chooser.setFiles({ name: PHOTO.name, mimeType: PHOTO.mime, buffer: fs.readFileSync(PHOTO.path) });
    chooser = null;
    await k.settle();
    // the preview's <img> is a blob: URL; let it decode before the frame is taken
    await k.page.evaluate(() => {
      const im = document.querySelector('gs-widget').shadowRoot.querySelector('[data-attach-thumb-img]');
      return im && im.src && !im.complete ? new Promise((r) => { im.onload = im.onerror = () => r(); }) : null;
    });
  },
  release: async (e, k) => {
    release(e.data); await k.settle(); await waitImages(k.page);
    if (e.data === 'media:' + ATT_TEAM) {
      // the team's photo has come in: a ring answers the visitor's landing ring (stage)
      const r = await k.page.evaluate((id) => {
        const b = document.querySelector('gs-widget').shadowRoot.querySelector('[data-att-preview="' + id + '"]');
        if (!b) return null;
        const x = b.getBoundingClientRect();
        return { x: x.left, y: x.top, w: x.width, h: x.height, r: (parseFloat(getComputedStyle(b).borderTopLeftRadius) || 18) * 2.05, loading: b.classList.contains('is-loading') };
      }, ATT_TEAM);
      if (!r) { k.errors.push("no team image bubble"); return; }
      if (r.loading) k.errors.push('the team image was still loading when measured');
      k.plan.teamRing = { t: e.t + 0.07, ...r };   // once its own fade-in shows the picture
      await k.setup();
    }
  },
  'measure-input': async (e, k) => {
    const { plan } = k;
    const r = await firstBox(k.page, '[data-msg-input]');
    if (!r) { k.errors.push('no composer'); return; }
    const from = k.lastTo();
    const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.5 };
    plan.cursor.moves.push({ t0: T.move5[0], t1: T.move5[1], from, c1: { x: from.x - 30, y: from.y + 220 }, c2: { x: to.x + 90, y: to.y - 160 }, to });
    plan.cursor.clicks.push({ down: T.click5, up: T.click5 + 0.09, x: to.x, y: to.y, size: 0.7 });
    await k.setup();
  },
  'measure-close': async (e, k) => {
    const { plan } = k;
    // the X in the conversation's header (the panel's own close button)
    const r = await k.boxOf('.panel.visible [data-panel-close]');
    if (!r) { k.errors.push('no close button in the open panel'); return; }
    const from = k.lastTo();
    const to = { x: r.x + r.w * 0.5, y: r.y + r.h * 0.55 };
    plan.cursor.moves.push({ t0: T.move6[0], t1: T.move6[1], from, c1: { x: from.x - 40, y: from.y - 220 }, c2: { x: to.x + 110, y: to.y + 170 }, to });
    plan.cursor.clicks.push({ down: T.click6, up: T.click6 + 0.09, x: to.x, y: to.y, size: 0.8 });
    plan.cursor.moves.push({ t0: T.move7[0], t1: T.move7[1], from: to, c1: { x: to.x + 15, y: to.y + 30 }, c2: { x: to.x + 40, y: to.y + 80 }, to: { x: to.x + 50, y: to.y + 95 }, ease: 'out' });
    await k.setup();
  },
  typing: async (e, k) => {
    // The team has read it (the visitor's ticks turn to seen), then types.
    const ids = server.messages.filter((m) => m.role === 'visitor').map((m) => m.id);
    await k.page.evaluate((ids) => { window.__gsSeen({ conversation_id: 'c-story', message_ids: ids, seen_at: new Date().toISOString() }); window.__gsTyping({ actor: 'agent' }); }, ids);
    await k.settle();
  },
  answer: async (e, k) => {
    const at = await k.nowIso();
    const row = { id: 'a1-0000-4000-8000-000000000000', role: 'agent', sender_type: 'agent', sender_name: OPERATOR.name, sender_avatar: null, text: ANSWER, time: at, conversation_id: 'c-story' };
    server.messages.push(row);
    await k.page.evaluate((r) => window.__gsMessage([r]), row);
    await k.settle();
  },
  'team-photo': async (e, k) => {
    // The team's photo: a message row carrying an attachment (no text), as an
    // upload from the operator panel delivers it (public metadata only).
    const at = await k.nowIso();
    const row = { id: 'a2-0000-4000-8000-000000000000', role: 'agent', sender_type: 'agent', sender_name: OPERATOR.name, sender_avatar: null, text: '', time: at, conversation_id: 'c-story', attachment: publicMeta(server.attachments[ATT_TEAM]) };
    server.messages.push(row);
    await k.page.evaluate((r) => window.__gsMessage([r]), row);
    await k.settle();
  },
};

const r2 = kit.r2;
kit.main({
  name: NAME, dir: __dirname, origin: ORIGIN, ws: WS, clockStart: CLOCK_START,
  zoom: ZOOM, host: HOST, panelH: PANEL_H, T, events: buildEvents(), server,
  fakeDriver: FAKE_DRIVER, early, api, plan, handlers,
  launcherKit: 'rpk-kit',
  contextOptions: { locale: 'en-US', timezoneId: 'Europe/London' },
  types: { '.jpg': 'image/jpeg' },
  apiLogName: (p) => p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id'),
  onPage: ({ page }) => { page.on('filechooser', (fc) => { chooser = fc; }); },
  // f4-covered / f4-exit: at the very end the button's glyph hides under the
  // drawn mark, and the button leaves under it, its own entrance played
  // backwards (stage effects, not something the widget does).
  shadowCss: '.launcher.rpk-kit.f4-covered svg.chat-icon.rpk-kit-glyph{opacity:0;transition:none}' +
    '.launcher.rpk-kit.f4-exit{animation:f4-fab-out .42s cubic-bezier(.5,0,.75,0) forwards;pointer-events:none}' +
    '@keyframes f4-fab-out{from{opacity:1;transform:none}to{opacity:0;transform:translateY(18px) scale(.6)}}',
  // the lockup's pieces, built (logged: they sit where rs1 puts them)
  geoExtra: ({ page }) => page.evaluate(() => {
    for (const a of document.getAnimations()) { a.pause(); a.currentTime = 3500; }
    const box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
    const ti = [...document.querySelector('.title').children].map((c) => c.getBoundingClientRect());
    const lockup = { logo: box('.logo svg'), desc: box('.desc'), title: box('.title'), titleRow: { x: Math.round(Math.min(...ti.map((r) => r.left))), w: Math.round(Math.max(...ti.map((r) => r.right)) - Math.min(...ti.map((r) => r.left))) } };
    for (const a of document.getAnimations()) { a.currentTime = 0; }
    return { lockup };
  }),
  // An animation first seen at frame t is taken as born half a frame before it, so
  // its first painted frame shows it about 16 ms in, as a real browser's first
  // paint would (a view's or a row's fade-in never shows as an empty frame).
  stepAll: (t, k) => k.page.evaluate(({ t, half }) => {
    const sr = document.querySelector('gs-widget').shadowRoot;
    for (const a of new Set([...document.getAnimations(), ...sr.getAnimations()])) {
      if (!window.__born.has(a)) window.__born.set(a, t > 0 ? t - half : 0);
      a.pause();
      a.currentTime = Math.max(0, (t - window.__born.get(a)) * 1000);
    }
  }, { t, half: 0.5 / FPS }),
  // the flying mark follows the launcher's box as its entrance plays; the glow
  // follows the real preview row (its width follows its own status line)
  flight: async (t, k) => {
    const wantPv = t >= k.plan.glow.t0 && t < k.plan.glow.t1;
    await k.page.evaluate(({ t, wantPv }) => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const r = sr.querySelector('.launcher').getBoundingClientRect();
      window.__stage.flight(t, { x: r.left, y: r.top, w: r.width, h: r.height });
      let pv = null;
      if (wantPv) {
        const el = sr.querySelector('[data-attach-preview]');
        const x = el && !el.hidden ? el.getBoundingClientRect() : null;
        if (x && x.width > 0) pv = { x: x.left, y: x.top, w: x.width, h: x.height, r: (parseFloat(getComputedStyle(el).borderTopLeftRadius) || 12) * 2.05 };
      }
      window.__stage.glow(t, pv);
    }, { t, wantPv });
  },
  afterLoop: async (k) => {
    if (!has('probe')) return;
    const g = await k.page.evaluate(() => {
      const sr = document.querySelector('gs-widget').shadowRoot;
      const out = {};
      for (const [key, s] of Object.entries({ panel: '.panel.visible', attach: '[data-attach-btn]', input: '[data-msg-input]', cbox: '[data-input-wrap]', inputBar: '[data-input-bar]', preview: '[data-attach-preview]', thumb: '[data-attach-thumb]', emoji: '[data-emoji-btn]', mic: '[data-mic-btn]', messages: '[data-chat-messages]', header: '[data-chat-header]', launcher: '.launcher' })) {
        const el = sr.querySelector(s);
        if (!el) { out[key] = null; continue; }
        const r = el.getBoundingClientRect();
        out[key] = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), disabled: el.disabled, hidden: el.hidden };
      }
      return out;
    });
    console.error('probe ' + JSON.stringify(g));
  },
  // the poster (T.poster) is the open conversation (the photo and the answer), not the closing logo
  timeline: () => ({ shot1: T.shot1, siteIn: 4.7, land: T.land, send: r2(T.send), answer: r2(T.answer), teamPhoto: r2(T.teamPhoto), poster: r2(T.poster), cursorBack: r2(T.cursor2Show), clickX: r2(T.click6), handOver: r2(T.back.start), landCentre: r2(T.back.arrive), snap2: r2(T.snap2), settled: r2(T.snap2 + END.develop), end: r2(T.end) }),
  report: (k) => {
    console.error('photo', JSON.stringify({ tile: k.plan.pk.tile, thumb: k.plan.pk.thumb, teamPhoto: k.plan.teamRing }));
    return {};
  },
});
