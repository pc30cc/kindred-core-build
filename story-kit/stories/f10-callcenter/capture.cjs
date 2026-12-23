'use strict';
// f10-callcenter (WebYar): the config of the call center story. The recorder is engine.cjs.
// node f10-callcenter/capture.cjs [outdir] [--only 3.2,9] [--check]
const E = require('./engine.cjs');

// ─── The timeline (story seconds) ───
const T = {
  drop0: 2.4, drop1: 3.1,        // the beat lets go and drops into the corner
  siteIn: 2.6,                    // the shop rises under it
  rise0: 2.25, rise1: 2.95,          // the line moves up above the shop
  cursorIn: 3.75,
  hover: 4.55,                     // the pointer rests on the button (the panel's files load)
  open: [4.95, 5.05],              // press, release: the panel opens
  tile: [6.45, 6.55],              // the voice call tile
  ringing: 7.7,                    // the server rings the team (status: ringing)
  answer: 9.7,                     // the operator answers (status: active, the operator joins the room)
  live0: 9.75,                     // the beat turns into the voice
  calm0: 14.3, calm1: 15.0,
  end0: 14.5,                      // the widget leaves, then the shop
  ending: 14.7,
  title0: 14.75, title1: 15.4,
  rebuild: 15.3,                  // the lockup builds (title lands at about +2.1 s)
  end: 19.7,
  poster: 12.4,
};

function bootstrap(origin) {
  return {
    status: 'ok', session: 'sess-story', assets_version: 'story', edition: 'iran', calendar: 'jalali', time_zone: 'Asia/Tehran',
    powered_by_logo: '/brand/webyar/webyar-logo-fa-color.svg',
    assets: {
      font_style_url: '/widget/presentation-default-fonts.css',
      presentation_registry_url: '/call-widget/presentation-registry.js',
      presentation_script_url: '/call-widget/presentation-default.js',
      presentation_style_url: '/call-widget/presentation-default.css',
      presentation_panel_script_url: '/call-widget/presentation-default-panel.js',
      presentation_panel_style_url: '/call-widget/presentation-default-panel.css',
    },
    workspace_id: 'ws-story-call', visitor: null,
    config: {
      display_name: 'پشتیبانی فروشگاه', avatar_url: null, widget_position: 'right', widget_template_id: 'default', widget_theme: {},
      pre_call_form_enabled: false, pre_call_form_schema: [], offline_behavior: 'show_callback', recording_consent_required: false,
      custom_texts: {}, launcher_style: 'round',
    },
    capabilities: { voice: true, video: true, callback: true, recording: false, operator_video_visible: true },
    callback_policy: { enabled: true, show_when_online: true, cooldown_seconds: 60, require_contact: true, min_message_length: 0, honeypot_enabled: true, min_form_seconds: 0, slots: [] },
    queue_experience: {
      ringback_enabled: false, ringback_mode: 'tone', ringback_music_url: null, ringback_announcement_audio_url: null, ringback_queue_audio_urls: {},
      show_position: true, show_eta: false, eta_seconds_per_position: 60, offer_callback_after_seconds: 0,
    },
    i18n: { default_locale: 'fa', available_locales: ['fa'] },
    recording: { effective_enabled: false, consent_required: false },
    provider_ready: true,
    departments: { voice: [], video: [], callback: [] },
    presence: { any_available: true },
    active_call: null,
  };
}

const OPERATOR = 'سارا محمدی';

module.exports = { T, bootstrap, OPERATOR };
if (require.main === module) E.run(config());

function config() {
  return {
    name: 'f10-callcenter', dir: __dirname, host: 'story.test', ws: 'ws-story-call',
    locale: 'fa-IR', zone: 'Asia/Tehran', clockStart: Date.UTC(2026, 11, 22, 7, 40, 0),
    widget: { x: 48, y: 614, w: 984, h: 966, zoom: 1.4 },
    launcherSel: '.ccw-launcher-wrap',
    shadowCss: '.ccw-launcher-wrap{opacity:var(--story-lo,1)!important;scale:var(--story-ls,1);transform-origin:100% 100%}',
    T, bootstrap,
    plan: (geo) => plan(geo),
    events: [
      { t: T.hover, kind: 'noop' },
      { t: T.open[0], kind: 'down' }, { t: T.open[1], kind: 'up' },
      { t: 5.75, kind: 'aimTile' },
      { t: T.tile[0], kind: 'down' }, { t: T.tile[1], kind: 'up' },
      { t: T.answer, kind: 'answer' },
    ],
    handlers: handlers(OPERATOR), operator: OPERATOR,
  };
}

function plan(geo) {
  const L = geo.launcher;
  const lc = { x: L.x + L.w / 2, y: L.y + L.h / 2 };
  return {
    launcher: L,
    line: { hookY: 900, hookAmp: 150, topY: 440, ringAmp: 70, ringPer: 1.0, voiceAmp: 80, drop0: T.drop0, drop1: T.drop1, rise0: T.rise0, rise1: T.rise1,
      live0: T.live0, calm0: T.calm0, calm1: T.calm1, title0: T.title0, title1: T.title1, endY: 440, endX0: 540, endX1: 540 },
    end0: T.end0,
    cursor: {
      show: T.cursorIn, hide: 7.1, fade: 0.35,
      moves: [
        { t0: T.cursorIn, t1: T.hover, from: { x: 300, y: 1480 }, c1: { x: 520, y: 1380 }, c2: { x: lc.x - 160, y: lc.y + 30 }, to: { x: lc.x - 4, y: lc.y + 4 } },
      ],
      clicks: [{ down: T.open[0], up: T.open[1], x: lc.x, y: lc.y }],
    },
    classes: [{ t: T.siteIn, c: 'site-in' }, { t: T.ending, c: 'ending' }, { t: T.rebuild, c: 'rebuild' }],
    labels: [{ c: 's1', t0: T.tile[1] + 0.3, t1: T.answer }, { c: 's2', t0: T.answer + 0.25, t1: T.end0 }],
  };
}

function handlers(operator) {
  return {
    noop: async () => {},
    down: async (e, k) => { await k.page.mouse.down(); },
    up: async (e, k) => { await k.page.mouse.up(); },
    aimTile: async (e, k) => {
      const b = await k.box('.ccw-panel .opt.voice');
      if (!b) { k.errors.push('no voice tile'); return; }
      const to = { x: b.x + b.w * 0.5, y: b.y + b.h * 0.5 };
      const from = k.plan.cursor.moves[k.plan.cursor.moves.length - 1].to;
      k.plan.cursor.moves.push({ t0: 5.75, t1: T.tile[0] - 0.05, from, c1: { x: from.x - 60, y: from.y - 200 }, c2: { x: to.x + 40, y: to.y + 120 }, to });
      k.plan.cursor.clicks.push({ down: T.tile[0], up: T.tile[1], x: to.x, y: to.y });
      // and away, off the panel's controls
      k.plan.cursor.moves.push({ t0: 6.75, t1: 7.4, from: to, c1: { x: to.x - 80, y: to.y + 60 }, c2: { x: 140, y: 1500 }, to: { x: 110, y: 1540 } });
      await k.page.evaluate((p) => window.__stage.setup(p), k.plan);
    },
    ringing: async (e, k) => { if (k.srv.call) Object.assign(k.srv.call, { state: 'ringing', position: null, eta: null }); },
    answer: async (e, k) => {
      if (!k.srv.call) { k.errors.push('no call at answer'); return; }
      const now = await k.page.evaluate(() => new Date().toISOString());
      Object.assign(k.srv.call, { state: 'active', agent: k.AGENT_REF, name: operator, started_at: now });
      const ok = await k.page.evaluate(() => { if (!window.__lk.room()) return false; window.__lk.join('operator:3f9a1c'); return true; });
      if (!ok) k.errors.push('no media room at answer');
    },
  };
}
module.exports.config = config;
module.exports.plan = plan;
module.exports.handlers = handlers;
