/**
 * Widget Presentation — the "default" renderer.
 *
 * THE default (and only) presentation template. Registered under
 * `window.__gs_presentation_default` and resolved through
 * `presentation-registry.js`.
 *
 * CONTRACT (see docs/WIDGET_PRESENTATION_ARCHITECTURE.md)
 *   create(env) -> renderer
 *     env    = { t, escapeHtml, config, locale, primaryColor }
 *     render = pure functions: (view-model) -> HTML string
 *
 * Rules for every presentation implementation:
 *   - NEVER touch transport, fetch, realtime, stores or the DOM.
 *   - NEVER read application state directly — everything arrives as a
 *     view-model argument produced by Widget Core.
 *   - Interaction is expressed with behaviour hooks (data-* attributes)
 *     that Core binds; visual classes carry no behavioural meaning.
 */
(function () {
  'use strict';

  function create(env) {
    env = env || {};
    var t = env.t || function (k) { return k; };
    var config = env.config || {};
    var workspaceName = String(config.workspaceName || config.brandName || '');
    var Util = {
      // Core always supplies this; the fallback still escapes (including
      // quotes, since output lands inside "…" attributes) so a template
      // mounted without it can never emit raw markup.
      escapeHtml: env.escapeHtml || function (v) {
        return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
          return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
      },
      // Core supplies this. The fallback escapes and links nothing, which is
      // the behaviour this template had before links were rendered at all —
      // never a hand-rolled linkifier, because the scheme allow-list that
      // keeps `javascript:` out of an href belongs in exactly one place.
      linkifyHtml: env.linkifyHtml || null,
    };
    // Core supplies the localized label too, so the button reads the same
    // whichever surface renders it.
    var linkLabel = env.linkLabel || null;
    var ctx = {
      config: config,
      locale: env.locale,
      primaryColor: env.primaryColor,
      loadAuthedMediaBlobUrl: env.loadAuthedMediaBlobUrl,
    };

    function esc(v) { return Util.escapeHtml(v); }
    /** Escaped message text, with ordinary web links made clickable. */
    function escLinked(v) {
      return Util.linkifyHtml
        ? Util.linkifyHtml(v, linkLabel || tf('msgOpenLink', 'Open link'))
        : Util.escapeHtml(v);
    }
    var lang = String(ctx.locale || 'en').toLowerCase().split('-')[0];
    var fa = lang === 'fa';
    // How the language is written: Core's (`config.dir`, `config.intl`, from the
    // language's own pack); a fallback for whoever creates this without Core.
    var CFG = config || {};
    var DIR = CFG.dir || (fa ? 'rtl' : 'ltr');
    var TAG = CFG.intl || (fa ? 'fa-IR' : lang === 'tr' ? 'tr-TR' : 'en-US');
    // Whether a platform-wide text is written in the widget's language:
    // Persian script for fa, no Persian script for the other languages.
    function textFitsLocale(text) {
      return /[؀-ۿ]/.test(String(text)) === fa;
    }
    function tf(key, fallback) {
      var v = t(key);
      return (v && v !== key) ? v : fallback;
    }

    // ── Shared iconography (stroke icons, matching the design language) ──
    var ICON = {
      back: '<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
      chevron: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>',
      send: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
      attach: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.4 11.6-8.5 8.5a6 6 0 0 1-8.5-8.5l8.8-8.8a4 4 0 0 1 5.7 5.7l-8.8 8.8a2 2 0 0 1-2.8-2.8l8.1-8.1"/></svg>',
      emoji: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><path d="M9 9h.01M15 9h.01" stroke-width="2.6"/></svg>',
      mic: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10a7 7 0 0 1-14 0M12 17v5M8 22h8"/></svg>',
      thumbUp: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10v12M15 5.88 14 10h6.28a2 2 0 0 1 1.94 2.5l-1.54 6A2 2 0 0 1 18.75 20H7a1 1 0 0 1-1-1v-9a1 1 0 0 1 .29-.71l6.06-6.06a.5.5 0 0 1 .85.35L13 5.88Z"/></svg>',
      thumbDown: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 14V2M9 18.12 10 14H3.72a2 2 0 0 1-1.94-2.5l1.54-6A2 2 0 0 1 5.25 4H17a1 1 0 0 1 1 1v9a1 1 0 0 1-.29.71l-6.06 6.06a.5.5 0 0 1-.85-.35L11 18.12Z"/></svg>',
      close: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
      // A past conversation's composer, locked (pastBarHtml).
      lock: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
      retry: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3.1-6.8"/><path d="M21 4v5h-5"/></svg>',
      // Generic document glyph for a pending non-image attachment. An image
      // shows its own thumbnail instead.
      fileDoc: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
      copy: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>',
      check: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6.5"/></svg>',
      quote: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 17l-5-5 5-5"/><path d="M4 12h10a5 5 0 0 1 5 5v2"/></svg>',
      trash: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
      recCheck: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6.5"/></svg>',
      playSm: '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M8 5.2v13.6a1 1 0 0 0 1.53.85l10.6-6.8a1 1 0 0 0 0-1.7L9.53 4.35A1 1 0 0 0 8 5.2Z"/></svg>',
      pauseSm: '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><rect x="6.5" y="5" width="4" height="14" rx="1.3"/><rect x="13.5" y="5" width="4" height="14" rx="1.3"/></svg>',
      // The AI's mark on its meta line: t2's sparkle, the widget's one AI glyph.
      ai: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5c.6 3.9 2.6 5.9 6.5 6.5-3.9.6-5.9 2.6-6.5 6.5-.6-3.9-2.6-5.9-6.5-6.5 3.9-.6 5.9-2.6 6.5-6.5z"/><path d="M18.5 15.5v4M16.5 17.5h4"/></svg>',
    };

    // The topics' icons a workspace may pick (24px grid, as t2 draws them);
    // anything else gets the speech bubble.
    var TOPIC = {
      truck: '<path d="M2.75 6.75h11v9.5h-11zM13.75 10h4l3.5 3.5v2.75h-7.5"/><circle cx="7" cy="17.75" r="1.75"/><circle cx="17.25" cy="17.75" r="1.75"/>',
      return: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
      ruler: '<path d="M3.5 16.5 16.5 3.5l4 4-13 13z"/><path d="M7.5 12.5l2 2M10.5 9.5l2 2M13.5 6.5l2 2"/>',
      card: '<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18M7 15h3"/>',
      box: '<path d="M12 3.5 20 8v8.5l-8 4.5-8-4.5V8z"/><path d="M4 8l8 4.5L20 8M12 12.5V21"/>',
      chat: '<path d="M20 4.5H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3v4l5-4h8a1 1 0 0 0 1-1v-10a1 1 0 0 0-1-1z"/>',
      help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.1-2.4 3.7M12 17h.01"/>',
      gift: '<rect x="4" y="9.5" width="16" height="10.5" rx="1.5"/><path d="M3 9.5h18M12 9.5V20M12 9.5C10.5 6 6.5 5.3 6.5 7.7s3.4 1.8 5.5 1.8c2.1 0 5.5.6 5.5-1.8S13.5 6 12 9.5"/>',
      clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
      tag: '<path d="M3.5 12.6V4.5a1 1 0 0 1 1-1h8.1l8 8a1.4 1.4 0 0 1 0 2l-7 7a1.4 1.4 0 0 1-2 0z"/><circle cx="8" cy="8" r="1.5"/>',
    };
    function topicSvg(inner, size) {
      return '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
    }

    // Delivery ticks: one tick = sent, two ticks = delivered, two accent
    // ticks = read. No textual label (design decision).
    var TICKS = {
      single: '<svg viewBox="0 0 20 12" width="15" height="10" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6.6l3 3L14.5 3"/></svg>',
      double: '<svg viewBox="0 0 20 12" width="18" height="10" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 6.6l3 3L11 3"/><path d="M8 9.6L14.5 3"/></svg>',
    };

    // Workspace identity block reused by every header (home/list/articles/
    // article/precontact/chat). Never hardcodes a brand — everything comes
    // from config/view-model.
    function identityAvatarHtml(size) {
      // Logo explicitly disabled by the workspace => render NO avatar layer at
      // all (no workspace tile behind it).
      if (config && config.showLogo === false) return '';
      var logo = (config && config.logoUrl) ? String(config.logoUrl) : '';
      var cls = 'wy-avatar wy-avatar-' + (size || 'md');
      if (logo) {
        return '<span class="' + cls + ' has-img"><img src="' + esc(logo) + '" alt="' + esc(workspaceName) +
          '" loading="lazy" decoding="async" /></span>';
      }
      // No logo: the workspace's storefront glyph on the accent tile, drawn
      // by the stylesheet (never the name's first letter, owner 2026-10-24).
      return '<span class="' + cls + '" aria-hidden="true"></span>';
    }


    function backButtonHtml(target) {
      return '<button type="button" class="wy-back" data-view-back="' + esc(target || 'home') +
        '" aria-label="' + esc(tf('back', 'Back')) + '">' + ICON.back + '</button>';
    }

    function footerHtml() {
      // The footer credits the PLATFORM, never the workspace brand. Wording,
      // brand label and outbound link are platform-admin owned and arrive as
      // `config.poweredBy` ({ text, brand, url }); plans decide visibility, so
      // an absent payload means "do not render" — the view then extends to the
      // bottom edge on its own.
      var pb = (config && config.poweredBy) || null;
      if (config && config.showPoweredBy === false) return '';
      var platform = (pb && pb.brand) || (config && config.platformName) || '';
      if (!platform) return '';
      // The platform's wording is one string for every language; it is used
      // only when written in the widget's language (Persian script for fa,
      // non-Persian otherwise), else the widget's own translation is.
      var label = (pb && pb.text && textFitsLocale(pb.text)) ? pb.text : tf('poweredBy', 'Powered by');
      // An http(s) address only, as t1 and t2 (the platform's setting).
      var url = pb && /^https?:\/\//i.test(String(pb.url || '')) ? String(pb.url) : '';
      // No URL => a genuinely non-interactive element: no href, no data hook,
      // no link semantics. Appearance is identical (same class).
      // With a URL => a native anchor (no JS navigation): `nofollow` keeps this
      // widely distributed attribution link compliant with search-engine link
      // policies, `noopener` protects the opener, and a strict-origin referrer
      // still lets the platform see the referring origin in analytics.
      // The connection/loading indicator is a SIBLING of the anchor — never
      // part of the clickable area (SEO + click semantics stay untouched).
      // A platform logo in place of the name (the International edition's
      // `intl` template: config.poweredBy.logo, an absolute URL). The name is
      // its alt text, and Core swaps the image back to the name if it cannot
      // load ([data-wy-brand-logo]). Without a logo — the Iranian edition —
      // the markup is exactly as it always was.
      var logo = pb && typeof pb.logo === 'string' && /^https?:\/\//i.test(pb.logo) ? pb.logo : '';
      var inner = logo
        ? '<span>' + esc(label) + '</span><img class="wy-powered-logo" data-wy-brand-logo src="' + esc(logo) +
          '" alt="' + esc(platform) + '" decoding="async" draggable="false">'
        : '<span>' + esc(label) + ' ' + esc(platform) + '</span>';
      var body = url
        ? '<a class="wy-powered" href="' + esc(url) + '" target="_blank" rel="noopener nofollow" referrerpolicy="strict-origin-when-cross-origin">' + inner + '</a>'
        : '<span class="wy-powered">' + inner + '</span>';

      return '<div class="wy-footer">' + connIndicatorHtml() + body + '</div>';
    }

    /**
     * The single post-mount loading/connection affordance: a 4px dot with a
     * micro orbital ring. Purely visual — Core only writes a normalized
     * `data-conn-state` on the panel and this template decides the look.
     */
    function connIndicatorHtml() {
      return '<span class="wy-conn" data-conn-indicator aria-hidden="true">' +
        '<span class="wy-conn-ring"></span>' +
        '<span class="wy-conn-dot"></span>' +
      '</span>';
    }




    /**
     * Reply-time note under the workspace name. Workspace-configurable via
     * `widget_settings.reply_time_text` (surfaced as config.replyTimeText);
     * falls back to the measured time (Core's), else the availability itself.
     */
    function replyTimeText(online) {
      // An explicit string (including '') is authoritative: the workspace
      // cleared the field, so nothing is shown. Only null/undefined falls
      // back to the locale default.
      // Away with "show only the offline message", nothing promises an answer.
      var av = (config && config.availability) || {};
      if (!online && (av.offlineMode || av.offline_mode) === 'show_offline_message') return tf('availOffline', '');
      if (config && typeof config.replyTimeText === 'string') return config.replyTimeText.trim();
      return online === false ? tf('homeReplySlow', '') : tf('homeReplyFast', '') || tf('availOnline', '');
    }


    /** Home's header; with a measured reply time, a return time or the words of a visitor language, its line may take two, beside the close button. */
    function homeHeadClass() { return 'wy-head-home' + (config && (config.replyEstimate || config.language || (config.availability || {}).next_open_at) ? ' has-pace' : ''); }

    function headerIdentityHtml(opts) {
      opts = opts || {};
      var title = esc(opts.title || workspaceName);
      var subtitle = opts.subtitle ? '<span class="wy-head-sub">' + esc(opts.subtitle) + '</span>' : '';
      // `subOff`: the line while the team is away, which the stylesheet shows
      // in its place while Core's live presence says so (the header's
      // `.presence.status-*`).
      if (subtitle && opts.subOff && opts.subOff !== opts.subtitle) subtitle += '<span class="wy-head-sub wy-sub-off">' + esc(opts.subOff) + '</span>';
      var dot = opts.online ? '<span class="wy-online-dot" aria-hidden="true"></span>' : '';
      return (opts.back ? backButtonHtml(opts.back) : '') +
        identityAvatarHtml(opts.avatarSize) +
        '<div class="wy-head-text">' +
          // Online-operator stack sits BEFORE the workspace name (design source).
          '<span class="wy-head-title">' + dot + (opts.stack || '') + '<span dir="auto">' + title + '</span></span>' +
          subtitle +
        '</div>';
    }


    // ══════════════════════════════════════════════════════════════════
    // Chat surfaces
    // ══════════════════════════════════════════════════════════════════

    /**
     * The workspace's topics (`templateOptions.topics`, four at most; Core
     * answers `[data-topic]`): '' without one, or without a chat to start. One
     * with a page says it opens in a new tab.
     */
    function topicsHtml(attrs) {
      var list = (config && config.templateOptions || {}).topics;
      if (!Array.isArray(list) || (config.features || {}).chat === false) return '';
      var chips = list.slice(0, 4).map(function (tp) {
        var label = String((tp && tp.label) || '').trim();
        return label ? '<button type="button" class="wy-topic" data-topic="' + esc(label) + '">' +
          topicSvg(Object.prototype.hasOwnProperty.call(TOPIC, tp.icon) ? TOPIC[tp.icon] : TOPIC.chat, 15) +
          '<span dir="auto">' + esc(label) + '</span>' +
          (tp.url ? topicSvg('<path d="M8 16 16 8M9.5 8H16v6.5"/>', 13) + '<span class="sr-only">' + esc(tf('newTab', '')) + '</span>' : '') +
        '</button>' : '';
      }).join('');
      return chips ? '<div class="wy-topics"' + (attrs || '') + '>' + chips + '</div>' : '';
    }

    function emptyHtml() {
      var ai = ctx.config && ctx.config.aiAgent;
      if (ai && ai.suppressGreeting === true) {
        return '<div class="messages welcome-only"></div>';
      }
      var welcome = (ctx.config && typeof ctx.config.welcomeMessage === 'string' && ctx.config.welcomeMessage.trim().length > 0)
        ? ctx.config.welcomeMessage
        : t('intro');
      var lines = String(welcome).split(/\n+/).map(function (l) { return esc(l); }).join('<br>');
      var team = (ctx.config && Array.isArray(ctx.config.teamMembers)) ? ctx.config.teamMembers : [];
      var op = team.filter(function (m) { return m && (m.avatar_url || m.avatar); })[0];
      var opAvatar = op && (op.avatar_url || op.avatar);
      // No uploaded avatar anywhere on the team => no avatar layer, same
      // rule as every other operator bubble.
      var avatarHtml = opAvatar
        ? '<span class="msg-avatar has-img"><img src="' + esc(String(opAvatar)) + '" alt="" loading="lazy" decoding="async" /></span>'
        : '';
      return '<div class="messages welcome-only">' +
        '<div class="msg-row operator">' + avatarHtml +
          '<div class="msg operator welcome-bubble">' + lines + '</div>' +
        '</div>' + topicsHtml() +
      '</div>';
    }

    function qnaChipsHtml(qnaState) {
      qnaState = qnaState || {};
      var collapsed = qnaState.collapsedCount || 3;
      var all = qnaState.questions || [];
      var visible = qnaState.expanded ? all : all.slice(0, collapsed);
      var remaining = all.length - visible.length;
      var chipsHtml = visible.map(function (q) {
        var text = (q && q.question) ? String(q.question) : '';
        if (!text) return '';
        return '<button type="button" class="qna-chip" data-qna-question="' + esc(text) + '" dir="auto">' + esc(text) + '</button>';
      }).join('');
      var moreHtml = (!qnaState.expanded && remaining > 0)
        ? '<button type="button" class="qna-more-btn" data-qna-more>' + esc(t('qnaMore')) +
            '<span class="qna-more-count">+' + remaining + '</span></button>'
        : '';
      return '<div class="qna-suggestions" data-qna>' +
        '<div class="qna-title">' + esc(t('qnaTitle')) + '</div>' +
        '<div class="qna-chips">' + chipsHtml + moreHtml + '</div>' +
      '</div>';
    }

    /** File sizes in the visitor's digits and words (۲۴۰ کیلوبایت). */
    function humanSize(bytes) {
      var n = Number(bytes) || 0;
      var u = n < 1024 ? 0 : n < 1048576 ? 1 : 2;
      var v = n / Math.pow(1024, u);
      return fmtNum(u && v < 10 ? Math.round(v * 10) / 10 : Math.round(v)) + ' ' + tf(['sizeB', 'sizeKB', 'sizeMB'][u], ['B', 'KB', 'MB'][u]);
    }

    // Real attachments — authenticated media is loaded by Core through the
    // data-att-media-src / data-att-download hooks. No demo placeholders.
    function renderMessageAttachment(att) {
      if (!att || !att.id) return '';
      var id = esc(att.id);
      var name = esc(att.file_name || 'file');
      var size = humanSize(att.size_bytes);
      var isImage = att.kind === 'image' || (att.mime_type && /^image\//.test(att.mime_type));
      var isAudio = att.kind === 'audio' || (att.mime_type && /^audio\//.test(att.mime_type));
      if (isImage) {
        // `is-loading` shows an in-bubble spinner + "Receiving…" until Core
        // finishes the authenticated fetch, so the bubble is never blank.
        return '<div class="msg-att msg-att-image">' +
          '<button type="button" class="msg-att-img-btn is-loading" data-att-preview="' + id + '" aria-label="' + esc(t('openFile')) + '">' +
            '<span class="msg-att-loading" aria-live="polite">' +
              '<span class="msg-att-spinner" aria-hidden="true"></span>' +
              '<span class="msg-att-loading-text">' + esc(tf('receivingFile', 'Receiving…')) + '</span>' +
            '</span>' +
            '<img loading="lazy" decoding="async" data-att-media-src="' + id + '" alt="' + name + '" />' +
            '<span class="msg-att-img-fallback">' + esc(t('imageUnavailable')) + '</span>' +
          '</button>' +
        '</div>';
      }

      if (isAudio) {
        // Custom player: transport controls are ALWAYS LTR (play left,
        // download right) even in RTL locales — audio timelines run
        // left→right everywhere. Core wires the [data-audio-*] hooks.
        return '<div class="msg-att msg-att-audio" data-audio-player dir="ltr">' +
          '<audio preload="metadata" data-att-media-src="' + id + '" data-audio-el></audio>' +
          '<button type="button" class="wy-ap-play" data-audio-toggle aria-label="' + esc(t('playAudio')) + '">' +
            '<span class="wy-ap-ico wy-ap-ico-play"><svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5.2v13.6a1 1 0 0 0 1.53.85l10.6-6.8a1 1 0 0 0 0-1.7L9.53 4.35A1 1 0 0 0 8 5.2Z"/></svg></span>' +
            '<span class="wy-ap-ico wy-ap-ico-pause"><svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><rect x="6.5" y="5" width="4" height="14" rx="1.3"/><rect x="13.5" y="5" width="4" height="14" rx="1.3"/></svg></span>' +
            '<span class="wy-ap-spinner" aria-hidden="true"></span>' +
          '</button>' +
          '<div class="wy-ap-body">' +
            '<div class="wy-ap-track" data-audio-seek>' +
              '<div class="wy-ap-buffer" data-audio-buffer></div>' +
              '<div class="wy-ap-progress" data-audio-progress><span class="wy-ap-knob"></span></div>' +
            '</div>' +
            '<div class="wy-ap-meta">' +
              '<span class="wy-ap-time" data-audio-time>0:00</span>' +
              '<button type="button" class="wy-ap-rate" data-audio-rate>1×</button>' +
            '</div>' +
          '</div>' +
          '<a class="wy-ap-dl" href="#" data-att-download="' + id + '" data-att-download-name="' + name +
            '" aria-label="' + esc(t('download')) + '">' +
            '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m0 0l-4-4m4 4l4-4"/><path d="M5 19h14"/></svg>' +
          '</a>' +
        '</div>';
      }

      var iconSvg = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
      return '<div class="msg-att msg-att-file">' +
        '<div class="msg-att-icon">' + iconSvg + '</div>' +
        '<div class="msg-att-meta">' +
          '<div class="msg-att-name" dir="auto" title="' + name + '">' + name + '</div>' +
          '<div class="msg-att-sub">' + esc(size) + '</div>' +
        '</div>' +
        '<a class="msg-att-action" href="#" data-att-download="' + id + '" data-att-download-name="' + name +
          '" aria-label="' + esc(t('download')) + '">' +
          '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 4v12m0 0l-4-4m4 4l4-4"/><path d="M5 20h14"/></svg>' +
        '</a>' +
      '</div>';
    }

    function fmtInvitationRemaining(expiresAtIso) {
      var ms = new Date(expiresAtIso).getTime() - Date.now();
      if (!isFinite(ms) || ms <= 0) return t('ciStateExpired') || 'Expired';
      var total = Math.ceil(ms / 1000);
      var timeStr;
      if (total < 60) {
        timeStr = (t('ciSeconds') || '{s}s').replace('{s}', fmtNum(total));
      } else {
        var m = Math.floor(total / 60);
        var s = total % 60;
        if (s === 0) timeStr = (t('ciMinutes') || '{m}m').replace('{m}', fmtNum(m));
        else timeStr = (t('ciMinutesSeconds') || '{m}m {s}s').replace('{m}', fmtNum(m)).replace('{s}', fmtNum(s));
      }
      return (t('ciTimeLeft') || '{time} left').replace('{time}', timeStr);
    }

    function fmtCallDuration(seconds) {
      var s = Math.max(0, Math.floor(Number(seconds) || 0));
      var hh = Math.floor(s / 3600);
      var mm = Math.floor((s % 3600) / 60);
      var ss = s % 60;
      function pad(n) { return n < 10 ? '0' + n : '' + n; }
      // In the visitor's digits, as every other number (Persian in fa).
      return localDigits(hh > 0 ? pad(hh) + ':' + pad(mm) + ':' + pad(ss) : pad(mm) + ':' + pad(ss));
    }
    function localDigits(str) {
      return fa ? String(str).replace(/\d/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'.charAt(+d); }) : String(str);
    }

    /** A quiet line of the thread; `more`: a second one under it. */
    function systemPillHtml(icon, text, more) {
      return '<div class="msg-row system"><div class="msg-system-pill">' + icon +
        '<span>' + esc(text) + (more ? '<span class="wy-queue">' + esc(more) + '</span>' : '') + '</span></div></div>';
    }
    /** The visitor's place in the queue (Core's `view.queue`), in words; no minutes while the team is away. */
    function queueText(q) {
      if (!q || !(q.position > 0)) return '';
      return tf(q.waitMinutes > 0 && !q.away ? 'queuePlaceWait' : 'queuePlace', '')
        .replace('{n}', localDigits(q.position)).replace('{min}', localDigits(q.waitMinutes));
    }

    function renderCallEndedRow(msg) {
      var meta = msg.metadata || {};
      var endedBy = String(meta.ended_by || 'system');
      var endReason = String(meta.end_reason || '');
      var dur = Number(meta.duration_seconds) || 0;
      var isMissed = endReason === 'failed' || dur <= 0;
      var key = isMissed ? 'csEndedNotConnected'
        : endedBy === 'operator' ? 'csEndedByOperator'
        : endedBy === 'visitor' ? 'csEndedByVisitor'
        : 'csEndedBySystem';
      var fallback = isMissed ? 'Call did not connect'
        : endedBy === 'operator' ? ('Call ended by operator · Duration ' + fmtCallDuration(dur))
        : endedBy === 'visitor' ? ('Call ended by visitor · Duration ' + fmtCallDuration(dur))
        : ('Call ended · Duration ' + fmtCallDuration(dur));
      var raw = t(key);
      var text = (raw && raw !== key) ? String(raw).replace('{duration}', fmtCallDuration(dur)) : fallback;
      var icon = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        + '<path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92v3a2 2 0 0 1-2.18 2A19.79 19.79 0 0 1 8.63 18.5"/>'
        + '<line x1="23" y1="1" x2="1" y2="23"/></svg>';
      return systemPillHtml(icon, text);
    }

    function renderRoutingOutcomeRow(msg, queue) {
      var meta = msg.metadata || {};
      var kind = meta.kind;
      var text;
      // A transfer between operators is an internal staffing move on the
      // inbox side, but from here it is simply the next person arriving —
      // so it reads as a join, naming whoever now holds the conversation.
      if (kind === 'conversation_transferred') kind = 'routing_agent_joined';
      if (kind === 'routing_agent_joined') {
        var name = String(meta.agent_name || meta.to_name || '');
        var raw = t('routingAgentJoined');
        // A function replacer: a name is never read as `$&`, `$'`, … patterns.
        text = (raw && raw !== 'routingAgentJoined' && name)
          ? String(raw).replace('{name}', function () { return name; })
          : (name ? (name + ' ' + t('routingAgentJoinedSuffix')) : t('routingAgentJoinedGeneric'));
      } else if (kind === 'routing_no_agent_available') {
        text = t('routingNoAgentAvailable');
      } else {
        // In the queue: everyone busy (auto routing), or the manual queue.
        text = t(meta.reason === 'all_busy' ? 'routingAllBusy' : 'routingInQueue');
      }
      var icon = kind === 'routing_agent_joined'
        ? '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>'
        : '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>';
      return systemPillHtml(icon, text, queueText(queue));
    }

    function renderCallInvitationCard(msg) {
      var meta = msg.metadata || {};
      var channel = meta.channel === 'video' ? 'video' : 'audio';
      var status = meta.status || 'pending';
      var inviteId = esc(meta.invitation_id || '');
      // Escaped once, with the headline below (it used to be twice: A&amp;B).
      var op = meta.operator_name || '';
      var headlineKey = channel === 'video'
        ? (op ? 'ciHeadlineVideoFrom' : 'ciHeadlineVideo')
        : (op ? 'ciHeadlineAudioFrom' : 'ciHeadlineAudio');
      var headlineTpl = t(headlineKey) || (channel === 'video'
        ? 'You have been invited to a video call'
        : 'You have been invited to an audio call');
      var headline = op ? headlineTpl.replace('{op}', function () { return op; }) : headlineTpl;
      var iconSvg = channel === 'video'
        ? '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>'
        : '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92Z"/></svg>';

      var statusBlock = '';
      var actionBlock = '';
      var bodyBlock = '';
      if (status === 'pending') {
        var bodyKey = channel === 'video' ? 'ciBodyVideo' : 'ciBodyAudio';
        var bodyText = t(bodyKey) || (channel === 'video'
          ? 'An operator is inviting you to a video call.'
          : 'An operator is inviting you to a voice call.');
        var waitMinutes = (typeof meta.wait_minutes === 'number' && isFinite(meta.wait_minutes) && meta.wait_minutes > 0)
          ? Math.round(meta.wait_minutes) : 0;
        if (!waitMinutes && meta.expires_at) {
          var deltaMs = new Date(meta.expires_at).getTime() - new Date(msg.createdAt || Date.now()).getTime();
          if (isFinite(deltaMs) && deltaMs > 0) waitMinutes = Math.max(1, Math.round(deltaMs / 60000));
        }
        var waitLine = '';
        if (waitMinutes === 1) waitLine = t('ciWaitOneMinute') || 'The operator will wait up to one minute for you to join.';
        else if (waitMinutes > 1) {
          waitLine = (t('ciWaitMinutes') || 'The operator will wait up to {m} minutes for you to join.')
            .replace('{m}', fmtNum(waitMinutes));
        }
        bodyBlock = '<div class="ci-body"><div>' + esc(bodyText) + '</div>' +
          (waitLine ? '<div class="ci-wait">' + esc(waitLine) + '</div>' : '') + '</div>';
        statusBlock = '<div class="ci-meta ci-countdown">' +
          '<span class="ci-pulse" aria-hidden="true"></span>' + esc(fmtInvitationRemaining(meta.expires_at)) + '</div>';
        var joinLabel = channel === 'video' ? (t('ciJoinVideo') || 'Join video call') : (t('ciJoinAudio') || 'Join call');
        var joinAria = channel === 'video' ? (t('ciAriaJoinVideo') || 'Join the video call now') : (t('ciAriaJoinAudio') || 'Join the audio call now');
        actionBlock = '<div class="ci-actions">' +
          '<button type="button" class="ci-btn ci-btn-primary" data-ci-action="join" data-ci-id="' + inviteId +
            '" data-ci-channel="' + channel + '" aria-label="' + esc(joinAria) + '">' + esc(joinLabel) + '</button>' +
          '<button type="button" class="ci-btn ci-btn-ghost" data-ci-action="decline" data-ci-id="' + inviteId +
            '" aria-label="' + esc(t('ciAriaDecline') || 'Decline this call invitation') + '">' +
            esc(t('ciDecline') || 'Decline') + '</button>' +
        '</div>';
      } else {
        var stateLabel = status === 'joined' ? (t('ciStateJoined') || 'You joined the call')
          : status === 'expired' ? (t('ciStateExpired') || 'Invitation expired')
          : status === 'cancelled' ? (t('ciStateCancelled') || 'Operator cancelled the invitation')
          : status === 'declined' ? (t('ciStateDeclined') || 'You declined this call') : '';
        statusBlock = '<div class="ci-meta ci-status ci-status-' + esc(status) + '">' + esc(stateLabel) + '</div>';
      }

      var ariaCard = (t('ciAriaCard') || 'Call invitation') + ' — ' +
        (channel === 'video' ? (t('videoCall') || 'Video') : (t('voiceCall') || 'Voice'));
      return '<div class="msg-row system">' +
        '<div class="ci-card ci-channel-' + channel + ' ci-status-' + esc(status) +
          '" data-ci-card="' + inviteId + '" role="group" aria-label="' + esc(ariaCard) + '">' +
          '<div class="ci-row">' +
            '<span class="ci-icon" aria-hidden="true">' + iconSvg + '</span>' +
            '<div class="ci-text">' +
              '<div class="ci-title">' + esc(headline) + '</div>' + bodyBlock + statusBlock +
            '</div>' +
          '</div>' + actionBlock +
        '</div>' +
      '</div>';
    }

    /** Locale-aware digits (Persian numerals for fa). */
    function fmtNum(n) {
      try {
        return new Intl.NumberFormat(TAG, { maximumFractionDigits: 1 }).format(Number(n) || 0);
      } catch (_) { return String(n); }
    }

    function formatMsgTime(d) {
      try {
        var date = (d instanceof Date) ? d : new Date(d);
        if (!date || isNaN(date.getTime())) return '';
        // Persian in the day dividers' zone, so a time and its day agree.
        return date.toLocaleTimeString(CFG.intl || ctx.locale || undefined, { hour: '2-digit', minute: '2-digit', timeZone: fa ? persianTimeZone() : undefined });
      } catch (_) { return ''; }
    }

    /**
     * Day dividers. Persian renders the Jalali calendar in Tehran time, so a
     * conversation continued the next day shows "امروز" above the new run and
     * keeps the earlier messages under their own dated divider.
     *
     * The bootstrap's calendar hints decide this (shared/widgetTemplates.ts
     * widgetDateHints): `calendar: 'gregorian'` (the International edition)
     * draws Persian dates in the Gregorian calendar (Persian digits stay) in
     * the visitor's own zone, or `timeZone` when one is given. Without the
     * hints — the Iranian edition, an older backend — it is Jalali in Tehran
     * time, exactly as before.
     */
    function persianGregorian() {
      return !!(ctx.config && ctx.config.calendar === 'gregorian');
    }

    function persianTimeZone() {
      if (!persianGregorian()) return 'Asia/Tehran';
      var tz = ctx.config && ctx.config.timeZone;
      return typeof tz === 'string' && tz ? tz : undefined;
    }

    function dateLocaleTag() {
      if (fa) return persianGregorian() ? 'fa-IR-u-ca-gregory' : 'fa-IR-u-ca-persian';
      return TAG;
    }

    function dayKeyOf(d) {
      var date = (d instanceof Date) ? d : new Date(d);
      if (!date || isNaN(date.getTime())) return '';
      try {
        return new Intl.DateTimeFormat('en-CA', {
          year: 'numeric', month: '2-digit', day: '2-digit',
          timeZone: fa ? persianTimeZone() : undefined,
        }).format(date);
      } catch (_) { return date.toDateString(); }
    }

    function dayLabelOf(d) {
      var date = (d instanceof Date) ? d : new Date(d);
      if (!date || isNaN(date.getTime())) return '';
      var key = dayKeyOf(date);
      var now = new Date();
      if (key === dayKeyOf(now)) return tf('dayToday', 'Today');
      if (key === dayKeyOf(new Date(now.getTime() - 86400000))) {
        return tf('dayYesterday', 'Yesterday');
      }
      try {
        var opts = { year: 'numeric', month: 'long', day: 'numeric' };
        if (fa && persianTimeZone()) opts.timeZone = persianTimeZone();
        return new Intl.DateTimeFormat(dateLocaleTag(), opts).format(date);
      } catch (_) { return key; }
    }

    function dayDividerHtml(d) {
      var label = dayLabelOf(d);
      if (!label) return '';
      return '<div class="msg-day"><span>' + esc(label) + '</span></div>';
    }



    var PRECHAT_ICONS = {
      name: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
      email: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>',
      phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92Z"/></svg>',
      lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    };

    // Field visibility/required state is server-authoritative (identity),
    // never derived from the design demo.
    function renderPrechatFieldRow(identity, key, type, value) {
      var label = t(key);
      var ph = t('prechat' + key.charAt(0).toUpperCase() + key.slice(1) + 'Ph') || label;
      var req = identity.isRequired(key);
      var badge = req
        ? '<span class="prechat-req-mark" aria-label="' + esc(t('required')) + '" title="' + esc(t('required')) + '">*</span>'
        : '';
      var ac = key === 'name' ? 'name' : key === 'email' ? 'email' : 'tel';
      var inputDir = (key === 'email' || key === 'phone') ? 'ltr' : '';
      return '<div class="prechat-field" data-field="' + key + '">' +
          '<label class="prechat-label" for="prechat-' + key + '">' + esc(label) + badge + '</label>' +
          '<div class="prechat-control">' +
            '<input id="prechat-' + key + '" class="prechat-input" data-prechat="' + key + '" type="' + type +
              '" autocomplete="' + ac + '"' + (inputDir ? ' dir="' + inputDir + '"' : '') +
              ' placeholder="' + esc(ph) + '"' + (req ? ' aria-required="true"' : '') +
              ' aria-invalid="false" aria-describedby="prechat-err-' + key + '"' +
              ' value="' + esc(value || '') + '" />' +
            '<span class="prechat-status" aria-hidden="true"></span>' +
          '</div>' +
          '<div class="prechat-error" id="prechat-err-' + key + '" data-err="' + key + '" role="alert" aria-live="polite"></div>' +
        '</div>';
    }

    /**
     * Splits a plain-text body that carries a leading quote block
     * ("> quoted line(s)" followed by a blank line) into { quote, rest }.
     * This is the wire format used when the visitor forwards/quotes a
     * message, so operators reading plain text still see the context.
     */
    function splitQuotedBody(body) {
      var raw = body == null ? '' : String(body);
      if (raw.charAt(0) !== '>') return { quote: '', rest: raw };
      var lines = raw.split('\n');
      var quoteLines = [];
      var i = 0;
      for (; i < lines.length; i++) {
        if (lines[i].charAt(0) !== '>') break;
        quoteLines.push(lines[i].replace(/^>\s?/, ''));
      }
      if (!quoteLines.length) return { quote: '', rest: raw };
      while (i < lines.length && !lines[i].trim()) i++;
      return { quote: quoteLines.join(' ').trim(), rest: lines.slice(i).join('\n') };
    }

    function renderAiThinkingRow() {
      // Single affordance only: the three bouncing dots. No pulsing spark and
      // no duplicated "Thinking…" label (the dots carry the meaning; the
      // label stays for assistive tech only).
      return '<div class="msg-row operator ai-thinking-row">' +
        '<div class="msg operator ai-thinking-bubble">' +
          '<span class="typing-dots" aria-hidden="true"><span></span><span></span><span></span></span>' +
          '<span class="sr-only">' + esc(t('aiThinking') || 'Thinking…') + '</span>' +
        '</div>' +
      '</div>';
    }


    // The rating after a close (this renderer's `csat`): a quiet card under
    // the line, five stars (1 very bad … 5 great), then the comment and the
    // send once a star is picked; rated, its stars and a thanks. Its own
    // words (Core's dictionary has none of them).
    var CSAT = {
      fa: 'گفتگو با {name} چطور بود؟|گفتگوی شما چطور بود؟|خیلی بد|بد|معمولی|خوب|عالی|چیز دیگری هم بگویید (اختیاری)|ارسال نظر|از نظرتان سپاسگزاریم!|امتیاز شما: {r}|دیگر نمی‌شود به این گفتگو امتیاز داد.|ارسال نشد',
      en: 'How was your chat with {name}?|How was your chat?|Very bad|Bad|Okay|Good|Great|Tell us more (optional)|Send feedback|Thanks for your feedback!|Your rating: {r}|This chat can no longer be rated.|Not sent',
      tr: '{name} ile sohbetiniz nasıldı?|Sohbetiniz nasıldı?|Çok kötü|Kötü|İdare eder|İyi|Harika|Eklemek istediğiniz bir şey var mı? (isteğe bağlı)|Geri bildirim gönder|Geri bildiriminiz için teşekkürler!|Puanınız: {r}|Bu sohbet artık puanlanamaz.|Gönderilemedi',
    };
    var CSAT_KEYS = 'csatTitle csatTitleAny csat1 csat2 csat3 csat4 csat5 csatComment csatSend csatThanks csatRated csatGone csatFailed'.split(' ');
    var csatWords = null;
    /** Word `i` of CSAT in the visitor's language (its pack's in `config.words`; English otherwise), `{k}` filled with `v` as plain text. */
    function cw(i, k, v) {
      if (!csatWords) {
        var pack = CFG.words || {};
        csatWords = (CSAT.hasOwnProperty(lang) ? CSAT[lang] : CSAT.en).split('|').map(function (w, n) { return pack[CSAT_KEYS[n]] || w; });
      }
      return k ? csatWords[i].split('{' + k + '}').join(v) : csatWords[i];
    }
    var STAR = '<path d="M12 3.6l2.5 5.1 5.6.8-4 3.9 1 5.6-5.1-2.6-5 2.6 1-5.6-4.1-3.9 5.6-.8z"/>';
    function starSvg(n) {
      return '<svg viewBox="0 0 24 24" width="' + n + '" height="' + n + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">' + STAR + '</svg>';
    }
    function csatHtml(c) {
      var name = String(c.name || '');
      var title = name ? cw(0, 'name', name) : cw(1);
      var r = Math.round(+c.rating) || 0;
      if (r < 1 || r > 5) r = 0;
      var done = c.state === 'done';
      var busy = c.state === 'sending';
      var stars = '';
      for (var i = 1; i <= 5; i++) {
        stars += done ? '<i' + (i > r ? '' : ' class="on"') + '>' + starSvg(20) + '</i>'
          : '<button type="button" class="wy-star" data-csat-rate="' + i + '" aria-pressed="' + (r === i) + '"' + (busy ? ' disabled' : '') +
            ' aria-label="' + esc(cw(i + 1)) + '">' + starSvg(26) + '</button>';
      }
      // The look the workspace chose (Core's `scale`), else the stars.
      stars = c.scale ? c.scale({ rating: r, done: done, busy: busy, names: [2, 3, 4, 5, 6].map(function (n) { return cw(n); }) })
        : '<span class="wy-stars"' + (done ? ' aria-hidden="true"' : '') + '>' + stars + '</span>';
      var html = '<div class="wy-rate' + (done ? ' is-done' : '') + '" data-csat role="group" tabindex="-1" aria-label="' + esc(title) + '"><p class="wy-rate-q">' + esc(title) + '</p>';
      if (done) return html + stars + '<p class="wy-rate-note" role="status">' + esc(cw(9)) + (r ? ' ' + esc(cw(10, 'r', cw(r + 1))) : '') + '</p></div>';
      if (c.state === 'gone') return html + '<p class="wy-rate-note is-error" role="status">' + esc(cw(11)) + '</p></div>';
      return html + stars +
        '<textarea class="wy-rate-ta" data-csat-comment rows="2" maxlength="1000" dir="auto" aria-label="' + esc(cw(7)) + '" placeholder="' + esc(cw(7)) + '"' + (busy ? ' readonly' : '') + '>' + esc(c.comment || '') + '</textarea>' +
        (c.state === 'error' ? '<p class="wy-rate-note is-error" role="alert">' + esc(cw(12)) + '</p>' : '') +
        '<button type="button" class="wy-btn wy-btn-primary wy-rate-send" data-csat-submit' + (r && !busy ? '' : ' disabled') + (busy ? ' aria-busy="true"' : '') + '>' + esc(cw(8)) + '</button></div>';
    }

    /** The `conversation_closed` line (this renderer's `closedNotice`). */
    function closedKind(m) { return !!m && m.senderType === 'system' && !!m.metadata && m.metadata.kind === 'conversation_closed'; }
    function messagesHtml(s, extraRowHtml, view) {
      view = view || {};
      var typewriter = view.typewriter || null;
      var qnaState = view.qna || { questions: [], expanded: false };
      var rrCfg = ctx.config && ctx.config.readReceipts;
      var receiptsEnabled = !rrCfg || rrCfg.enabled !== false;
      var html = '<div class="messages">';

      var thread = 0;
      var groupKeys = s.messages.map(function (m, i) {
        // A failed message is a run of its own, so its "not delivered" and
        // Retry stay on it when a later message goes through (as in t2).
        // A system row (a line, a card) ends a run too.
        var author = m.sender === 'visitor' ? (m.status === 'failed' ? 'x' + i : 'v') : m.senderType === 'system' ? 's' + i : ('op:' + (m.senderName || '') + '|' + (m.senderAvatar || ''));
        // A new calendar day always breaks the streak so the meta line (time +
        // ticks) closes the previous day's run; so does a new conversation.
        if (m.threadStart) thread++;
        return author + '@' + dayKeyOf(m.time) + '#' + thread;
      });
      var visitorHasReplied = s.messages.some(function (m) { return m.sender === 'visitor'; });
      var lastDayKey = '';

      s.messages.forEach(function (m, idx) {
        var dk = dayKeyOf(m.time);
        if (dk && dk !== lastDayKey) { html += dayDividerHtml(m.time); lastDayKey = dk; }
        // The visitor's message that opened a new conversation under an
        // ended one (Core's `threadStart`); right under the line that ended
        // it, that line says enough.
        if (m.threadStart && !(idx && closedKind(s.messages[idx - 1]))) html += '<div class="msg-day"><span>' + esc(tf('wyNewConversation', 'New conversation')) + '</span></div>';
        // A close (a resolve draws none: it ends nothing for the visitor): a
        // quiet line, as a day ends; nameless, the system closed it.
        if (closedKind(m)) {
          var by = String(m.metadata.agent_name || '');
          html += '<div class="msg-day"><span>' + esc(by ? tf('wyEndedBy', '{name} ended the chat').replace('{name}', function () { return by; }) : tf('wyEnded', 'Chat ended')) + '</span></div>';
          // Under it, the rating Core passes for this row (`view.csat`).
          if (view.csat && view.csat.closedId === m.__id) html += csatHtml(view.csat);
          return;
        }
        if (m.senderType === 'system' && m.metadata && m.metadata.kind === 'call_invitation') {

          html += renderCallInvitationCard(m); return;
        }
        if (m.senderType === 'system' && m.metadata && m.metadata.kind === 'call_ended') {
          html += renderCallEndedRow(m); return;
        }
        if (m.senderType === 'system' && m.metadata
            && (m.metadata.kind === 'routing_agent_joined'
              || m.metadata.kind === 'conversation_transferred'
              || m.metadata.kind === 'routing_no_agent_available'
              || m.metadata.kind === 'routing_in_queue')) {
          // The queued line Core gives the visitor's place (`view.queue`, the `queuePlace` option).
          html += renderRoutingOutcomeRow(m, view.queue && view.queue.at === idx ? view.queue : null); return;
        }
        var cls = m.sender === 'visitor' ? 'visitor' : 'operator';
        var isAi = m.senderType === 'ai';
        var hasText = m.body && String(m.body).trim().length > 0;
        var attHtml = renderMessageAttachment(m.attachment);
        var extraCls = (attHtml && !hasText) ? ' has-att-only' : (attHtml ? ' has-att' : '');

        // Consecutive messages from the same author share ONE avatar and ONE
        // meta line (time + delivery ticks) under the LAST bubble of the run.
        var isLastInStreak = idx === s.messages.length - 1 || groupKeys[idx + 1] !== groupKeys[idx];

        var statusHtml = '';
        if (m.sender === 'visitor' && isLastInStreak && m.status === 'failed') {
          // Send failure is error feedback, not a "read receipt" — shown
          // regardless of the workspace's receiptsEnabled setting, with a
          // retry action the visitor can actually act on (unlike the old
          // static "!" glyph). data-msg-retry is handled by the same
          // delegated click handler as data-msg-reply/data-msg-copy.
          // Core's reason (`failText`: no connection yet, too many at once,
          // too long…) is said in words beside it.
          statusHtml = '<span class="msg-ticks is-failed" aria-label="' + esc(m.failText || t('msgFailed')) + '">!</span>' +
            (m.failText ? '<span class="msg-fail-text">' + esc(m.failText) + '</span>' : '') +
            '<button type="button" class="msg-retry-btn" data-msg-retry="' + esc(m.localId || '') +
              '" title="' + esc(t('retry')) + '" aria-label="' + esc(t('retry')) + '">' +
              esc(t('retry')) + '</button>';
        } else if (m.sender === 'visitor' && isLastInStreak && receiptsEnabled && m.status) {
          if (m.status === 'sending') {
            statusHtml = '<span class="msg-ticks is-sending" aria-label="' + esc(t('msgSending')) + '">' +
              '<span class="msg-status-spinner" aria-hidden="true"></span></span>';
          } else {
            var seen = m.status === 'seen';
            var two = seen || m.status === 'delivered';
            statusHtml = '<span class="msg-ticks' + (seen ? ' is-seen' : '') + '" aria-hidden="true">' +
              (two ? TICKS.double : TICKS.single) + '</span>';
          }
        }

        // An operator or AI agent with no uploaded avatar gets NO avatar
        // layer — not an initial-letter circle, and not the reserved spacer
        // either, so the bubble sits flush against the row edge instead of
        // being indented past an empty slot. Avatar presence is uniform
        // across a streak (it is part of the grouping key), so dropping the
        // spacer cannot misalign the rows above the last one.
        var avatarHtml = '';
        if (cls === 'operator' && m.senderAvatar) {
          avatarHtml = isLastInStreak
            ? '<span class="msg-avatar has-img"><img src="' + esc(m.senderAvatar) + '" alt="' +
                esc(m.senderName || t('operator')) + '" loading="lazy" decoding="async" /></span>'
            : '<span class="msg-avatar msg-avatar-spacer" aria-hidden="true"></span>';
        }

        // AI attribution lives on the meta line UNDER the bubble, next to the
        // time — never as a badge floating above the text. It is the sparkle,
        // read as the word for the AI (owner, 2026-10-23). Core names a
        // nameless AI reply with the word for "AI assistant" (its runs group
        // by name); the sparkle already says that, so only a name the
        // workspace gave the agent is printed beside it.
        var aiName = m.senderName && m.senderName !== tf('wyAiAssistant', 'AI assistant') ? m.senderName : '';
        var aiMetaHtml = (isAi && isLastInStreak)
          ? '<span class="msg-ai-badge" role="img" aria-label="' + esc(tf('wyAiShort', 'AI')) +
              '" title="' + esc(tf('wyAiAssistant', 'AI assistant')) + '">' + ICON.ai + '</span>' +
            (aiName ? '<span class="msg-sender" dir="auto">' + esc(aiName) + '</span>' : '')
          : '';

        var timeStr = formatMsgTime(m.time);
        var metaHtml = isLastInStreak && (timeStr || statusHtml || aiMetaHtml)
          ? '<div class="msg-meta">' + aiMetaHtml +
              (timeStr ? '<span class="msg-time">' + esc(timeStr) + '</span>' : '') + statusHtml +
            '</div>'
          : '';

        // A quote can arrive either as a structured replyTo (realtime payload)
        // or, for messages that travelled through the plain-text pipeline, as
        // a leading "> …" block inside the body. Both render identically, so
        // the operator and the visitor always see the same quoted context.
        var parsed = splitQuotedBody(m.body);
        var quoteText = (m.replyTo && (m.replyTo.text || m.replyTo.body)) || parsed.quote || '';
        var bodyText = parsed.quote ? parsed.rest : m.body;

        var isTypingThis = !!(typewriter && typewriter.id === m.__id);
        var typingDone = isTypingThis && typewriter.revealedCount >= typewriter.tokens.length;
        var isRevealing = isTypingThis && !typingDone;
        var displayText = isRevealing
          ? typewriter.tokens.slice(0, Math.max(1, typewriter.revealedCount)).join('')
          : bodyText;
        // While revealing, the target span MUST exist even at zero revealed
        // tokens — otherwise the reveal timer finds no node and the bubble
        // stays visibly empty until the next full re-render.
        // Mid-reveal the text stays plain: half a URL is not a link yet, and
        // Core swaps in the linked markup on the reveal's final frame.
        var textHtml = (isRevealing || (displayText && String(displayText).length))
          ? '<span class="msg-text"' + (isRevealing ? ' data-typing-id="' + esc(m.__id) + '"' : '') + '>' +
              (isRevealing ? esc(displayText) : escLinked(displayText)) + '</span>'
          : '';


        var quoted = quoteText
          ? '<span class="msg-quote" dir="' + ((m.replyTo && m.replyTo.dir) || 'auto') + '">' + esc(String(quoteText)) + '</span>'
          : '';

        // Message actions sit on the bubble's bottom line (never centered on
        // the bubble): quote/forward + copy, revealed on hover/focus.
        var actionsHtml = hasText
          ? '<span class="msg-actions">' +
              '<button type="button" class="msg-act" data-msg-reply="' + esc(m.__id || '') +
                '" data-msg-reply-text="' + esc(String(bodyText || m.body || '').slice(0, 200)) +
                '" data-msg-reply-author="' + esc(m.sender === 'visitor' ? tf('you', 'You') : (m.senderName || t('operator'))) +
                '" title="' + esc(tf('reply', 'Reply')) + '" aria-label="' + esc(tf('reply', 'Reply')) + '">' +
                ICON.quote + '</button>' +
              '<button type="button" class="msg-act" data-msg-copy="' + esc(String(bodyText || m.body || '')) +
                '" title="' + esc(tf('copy', 'Copy')) + '" aria-label="' + esc(tf('copy', 'Copy')) + '">' +
                ICON.copy + '</button>' +
            '</span>'
          : '';

        html += '<div class="msg-row ' + cls + (isLastInStreak ? ' is-last' : '') + '">' + avatarHtml +
          '<div class="msg-col">' +
            '<div class="msg-line">' +
              '<div class="msg ' + cls + extraCls + (isAi ? ' is-ai' : '') + (isLastInStreak ? ' has-tail' : '') + '"' +
                (isTypingThis && !typingDone ? ' data-typing-host data-typing-active="1"' : '') + '>' +
                quoted + textHtml + attHtml +
              '</div>' +
              actionsHtml +
            '</div>' +
            (metaHtml ? '<div class="msg-footline">' + metaHtml + '</div>' : '') +
          '</div>' +
        '</div>';



        var isIntro = m.metadata && m.metadata.source === 'ai_agent_intro';
        if (isIntro && !visitorHasReplied && qnaState.questions.length) html += qnaChipsHtml(qnaState);
      });

      if (extraRowHtml) html += extraRowHtml;
      var lastMsg = s.messages && s.messages.length ? s.messages[s.messages.length - 1] : null;
      var waitingOnAi = !!lastMsg && (lastMsg.sender === 'visitor' || lastMsg.from === 'visitor' || lastMsg.author === 'visitor');
      if (s.aiThinking && waitingOnAi) html += renderAiThinkingRow();
      html += '</div>';
      return html;
    }

    function handoffPrechatCardHtml(identity, contact, locale, subtitle, animateSubtitle) {
      contact = contact || {};
      var fieldsHtml = '';
      if (identity.isAsked('name')) fieldsHtml += renderPrechatFieldRow(identity, 'name', 'text', contact.name);
      if (identity.isAsked('email')) fieldsHtml += renderPrechatFieldRow(identity, 'email', 'email', contact.email);
      if (identity.isAsked('phone')) fieldsHtml += renderPrechatFieldRow(identity, 'phone', 'tel', contact.phone);
      var subtitleHtml = animateSubtitle
        ? '<div class="hc-subtitle" data-typing-host data-typing-active="1" data-typing-id="hc-subtitle"></div>'
        : '<div class="hc-subtitle">' + esc(subtitle) + '</div>';
      return '<div class="msg-row visitor">' +
        '<div class="hc-card" dir="' + DIR + '" role="group" aria-label="' + esc(t('prechatTitle')) + '">' +
          '<div class="hc-title">' + esc(t('prechatTitle')) + '</div>' + subtitleHtml +
          '<div class="prechat-fields hc-fields">' + fieldsHtml + '</div>' +
          '<button type="button" class="wy-btn wy-btn-primary hc-submit" data-prechat-submit>' +
            esc(t('continue')) + '</button>' +
        '</div>' +
      '</div>';
    }

    /**
     * Full-screen pre-contact view (design §9). Field set and required
     * markers come from the server-authoritative identity contract; the
     * design's "name required" demo rule never overrides it.
     */
    function prechatFormHtml(identity, contact, locale) {
      contact = contact || {};
      var fieldsHtml = '';
      if (identity.isAsked('name')) fieldsHtml += renderPrechatFieldRow(identity, 'name', 'text', contact.name);
      if (identity.isAsked('email')) fieldsHtml += renderPrechatFieldRow(identity, 'email', 'email', contact.email);
      if (identity.isAsked('phone')) fieldsHtml += renderPrechatFieldRow(identity, 'phone', 'tel', contact.phone);
      return '<div class="wy-view wy-view-precontact prechat" dir="' + DIR + '">' +
        '<div class="wy-head">' +
          headerIdentityHtml({ back: 'home', subtitle: tf('wyConnectOperator', 'Connect to an operator') }) +
        '</div>' +
        '<div class="wy-scroll wy-body-pad">' +
          '<p class="prechat-subtitle">' + esc(tf('wyPrecontactDesc', t('prechatSubtitle'))) + '</p>' +
          '<div class="prechat-fields">' + fieldsHtml + '</div>' +
          '<div class="prechat-spacer" aria-hidden="true"></div>' +
          '<button type="button" class="wy-btn wy-btn-primary wy-btn-block prechat-submit" data-prechat-submit>' +
            esc(tf('wyConnectOperator', t('continue'))) + '</button>' +
        '</div>' +
      '</div>';
    }

    function contactFallbackHtml(identity, contact, locale, presence) {
      contact = contact || {};
      var intro = (presence && presence.introLabel) ? presence.introLabel : t('fallbackIntro');

      function fieldRow(key, type, value, required) {
        var label = t(key);
        return '<div class="prechat-field" data-field="' + key + '">' +
          '<label class="prechat-label" for="fb-' + key + '">' + esc(label) +
            (required ? '<span class="prechat-req-mark">*</span>' : '') + '</label>' +
          '<div class="prechat-control">' +
            '<input id="fb-' + key + '" class="prechat-input" data-fb="' + key + '" type="' + type +
            '" autocomplete="' + (key === 'name' ? 'name' : key === 'email' ? 'email' : 'tel') +
            '" placeholder="' + esc(label) + '"' + (required ? ' aria-required="true"' : '') +
            ' aria-invalid="false" aria-describedby="fb-err-' + key + '"' +
            ' value="' + esc(value || '') + '" />' +
          '</div>' +
          '<div class="prechat-error" id="fb-err-' + key + '" data-err="' + key + '" role="alert" aria-live="polite"></div>' +
        '</div>';
      }

      var askPhone = identity.isAsked('phone');
      var fieldsHtml = fieldRow('name', 'text', contact.name, identity.isRequired('name')) +
        fieldRow('email', 'email', contact.email, !askPhone) +
        (askPhone ? fieldRow('phone', 'tel', contact.phone, identity.isRequired('phone')) : '');

      return '<div class="wy-view wy-view-fallback prechat fallback" dir="' + DIR + '">' +
        '<div class="wy-head">' +
          headerIdentityHtml({ back: 'home', subtitle: tf('wyLeaveMessage', t('homeLeaveMessage')) }) +
        '</div>' +
        '<div class="wy-scroll wy-body-pad">' +
          '<p class="prechat-intro">' + esc(intro) + '</p>' +
          '<div class="prechat-fields">' + fieldsHtml +
            '<div class="prechat-field" data-field="message">' +
              '<label class="prechat-label" for="fb-message">' + esc(t('fallbackMessageLabel')) +
                '<span class="prechat-req-mark">*</span></label>' +
              '<div class="prechat-control">' +
                '<textarea id="fb-message" class="prechat-input prechat-textarea" data-fb="message" rows="3" placeholder="' +
                  esc(t('typeMsg')) + '" aria-required="true" aria-invalid="false" aria-describedby="fb-err-message"></textarea>' +
              '</div>' +
              '<div class="prechat-error" id="fb-err-message" data-err="message" role="alert" aria-live="polite"></div>' +
            '</div>' +
          '</div>' +
          '<button type="button" class="wy-btn wy-btn-primary wy-btn-block prechat-submit" data-fb-submit>' +
            esc(t('fallbackSubmit')) + '</button>' +
          '<div class="fallback-status" data-fb-status role="status" aria-live="polite"></div>' +
        '</div>' + footerHtml() +
      '</div>';
    }

    function smartSurfaceHtml(s) {
      return (s.dismissible === false
        ? ''
        : '<button type="button" class="smart-dismiss" data-smart-dismiss aria-label="' +
            esc(tf('close', 'Close')) + '">\u00d7</button>') +
        (s.title ? '<div class="smart-title">' + esc(s.title) + '</div>' : '') +
        '<div class="smart-body">' + esc(s.body || '') + '</div>' +
        (s.ctaLabel
          ? '<button type="button" class="smart-cta" data-smart-cta style="background:var(--wy-accent)">' +
              esc(s.ctaLabel) + '</button>'
          : '');
    }

    // ══════════════════════════════════════════════════════════════════
    // Shell — NON-VISUAL infrastructure only (single-view architecture)
    // ══════════════════════════════════════════════════════════════════
    //
    // The panel is a bare container. At any moment EXACTLY ONE full view is
    // rendered inside the view host, and that view owns its own header,
    // body, composer and footer. The shell therefore carries no chat
    // header, no composer and no powered-by footer — only the view host and
    // the attachment lightbox (accessibility infrastructure Core needs).
    //
    // The launcher slides away while the panel is open (shared-origin FAB
    // motion), so the shell owns a single close control in the top corner.
    function shellHtml() {
      return '<button type="button" class="panel-close" data-panel-close aria-label="' +
          esc(tf('close', 'Close')) + '">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
          'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>' +
        '</button>' +
        '<div class="body wy-scroll" data-body></div>' +
        // The in-panel call surface is a PANEL-level overlay, not a view
        // inside the body. That is what lets a visitor shrink the call and
        // keep chatting: the chat view stays mounted underneath, and
        // expanding again is a class toggle rather than a re-render — so
        // the <video> element is never torn down mid-call.
        '<div class="gs-call-host" data-call-host hidden></div>' +
        '<div class="att-lightbox" data-att-lightbox hidden role="dialog" aria-modal="true" aria-label="' +
          esc(t('openFile')) + '">' +
          '<button type="button" class="att-lightbox-close" data-att-lightbox-close aria-label="' +
            esc(t('closePreview')) + '">×</button>' +
          '<img data-att-lightbox-img alt="" />' +
        '</div>';
    }


    // ══════════════════════════════════════════════════════════════════
    // Chat view (design §5) — the ONE generic chat surface
    // ══════════════════════════════════════════════════════════════════
    //
    // Built exactly once by Core and mounted into the view host whenever the
    // chat view is active: header → message scroll host → reply/emoji/
    // attachment state → composer → powered-by footer. Core renders the
    // message list into [data-chat-messages] and binds composer behaviour to
    // the nodes in this frame.
    function chatFrameHtml(vm) {
      vm = vm || {};
      var cfg = vm.config || {};
      var chatEnabled = !!vm.chatEnabled;
      var rtl = DIR === 'rtl';

      // Chat header — workspace identity ONLY. `launcherText` is never a
      // header title (design §2): the launcher label is a launcher concern.
      var chatHeader = '<div class="header wy-head wy-head-chat" data-chat-header>' +
        headerIdentityHtml({
          back: 'home',
          title: vm.workspaceName || vm.brandName || workspaceName,
          subtitle: replyTimeText(true),
          subOff: replyTimeText(false),
        }) +
        '<div class="presence sr-only" data-presence aria-live="polite">' +
          '<span class="presence-dot" data-presence-dot></span>' +
          '<span class="presence-label" data-presence-label></span>' +
        '</div>' +
      '</div>';

      var attachCfg = (cfg && cfg.attachments) || { enabled: false };
      var composerCfg = (cfg && cfg.composer) || {};
      var micSupported = !!(typeof navigator !== 'undefined' && navigator.mediaDevices
        && navigator.mediaDevices.getUserMedia && typeof window.MediaRecorder === 'function');
      var voiceNotesEnabled = attachCfg.voiceNotesEnabled === true;
      var emojiEnabled = composerCfg.emojiEnabled !== false;

      var inputHtml = chatEnabled
        ? '<div class="composer-zone" data-composer-zone>' +
            // The operator's typing, above the composer (Core shows it for
            // 3.5 s per signal and fills the label; aria-live for screen readers).
            '<div class="wy-typing" data-typing-row hidden aria-live="polite">' +
              '<span class="typing-dots" aria-hidden="true"><span></span><span></span><span></span></span>' +
              '<span class="typing-label" data-typing-label></span>' +
            '</div>' +
            '<div class="reply-preview" data-reply-preview hidden>' +
              '<span class="reply-preview-bar" aria-hidden="true"></span>' +
              '<span class="reply-preview-icon" aria-hidden="true">' + ICON.quote + '</span>' +
              '<span class="reply-preview-body">' +
                '<span class="reply-preview-author" data-reply-preview-author></span>' +
                '<span class="reply-preview-text" data-reply-preview-text></span>' +
              '</span>' +
              '<button type="button" class="reply-preview-cancel" data-reply-cancel aria-label="' +
                esc(tf('cancel', 'Cancel')) + '">' + ICON.close + '</button>' +
            '</div>' +
            '<div class="emoji-picker" data-emoji-picker hidden></div>' +
            '<div class="input-bar" data-input-bar>' +
              '<div class="input-wrap" data-input-wrap>' +
                // A pending file or image previews inside the pill, as a row
                // ABOVE the input rather than instead of it: unlike a voice
                // note, an attachment usually wants a caption, so the
                // textarea has to stay usable and the ordinary send button
                // sends both together.
                // Voice notes say here what failed, so they draw it too.
                (attachCfg.enabled || (voiceNotesEnabled && micSupported)
                  ? '<div class="att-preview" data-attach-preview hidden>' +
                      '<div class="att-preview-thumb" data-attach-thumb>' +
                        '<img class="att-preview-img" data-attach-thumb-img alt="" hidden />' +
                        '<span class="att-preview-doc" data-attach-thumb-doc aria-hidden="true">' +
                          ICON.fileDoc + '</span>' +
                      '</div>' +
                      '<div class="att-preview-meta">' +
                        '<div class="att-preview-name" data-attach-name></div>' +
                        '<div class="att-preview-sub" data-attach-sub></div>' +
                        '<div class="att-preview-track" data-attach-track hidden>' +
                          '<div class="att-preview-bar" data-attach-bar></div>' +
                        '</div>' +
                      '</div>' +
                      '<button type="button" class="att-preview-btn att-preview-retry" data-attach-retry hidden' +
                        ' aria-label="' + esc(t('retry')) + '" title="' + esc(t('retry')) + '">' +
                        ICON.retry + '</button>' +
                      '<button type="button" class="att-preview-btn att-preview-remove" data-attach-remove' +
                        ' aria-label="' + esc(t('remove')) + '" title="' + esc(t('remove')) + '">' +
                        ICON.close + '</button>' +
                    '</div>'
                  : '') +
                // Everything the visitor writes with lives on one row of the
                // pill. The preview above is a second row, which is why the
                // pill is a column and this is the row inside it.
                '<div class="input-row" data-input-row>' +
                // Mic is the FIRST child inside the input row and only shows
                // while the draft is empty (design source).
                (voiceNotesEnabled && micSupported
                  ? '<button type="button" class="mic-btn" data-mic-btn title="' + esc(t('recordVoice')) +
                      '" aria-label="' + esc(t('recordVoice')) + '">' + ICON.mic +
                      '<span class="mic-ring" aria-hidden="true"></span></button>'
                  : '') +
                '<textarea class="input" rows="1" data-msg-input placeholder="' + esc(t('typeMsg')) + '"></textarea>' +
                // ONE action group with FIXED membership: every control stays
                // mounted whatever the draft state, so starting to type never
                // shifts a button out from under the visitor's finger.
                // Document order is send → attach → emoji, which in the RTL
                // widget paints them left-to-right as emoji, attach, send —
                // putting send immediately to the right of the attach button.
                '<div class="composer-actions">' +
                  '<div class="composer-actions-start">' +
                    '<button type="button" class="send-btn" data-send-btn aria-label="' + esc(tf('send', 'Send')) + '">' +
                      ICON.send + '</button>' +
                    (attachCfg.enabled
                      ? '<button type="button" class="attach-btn" data-attach-btn title="' + esc(t('attachFile') || 'Attach file') +
                          '" aria-label="' + esc(t('attachFile') || 'Attach file') + '">' + ICON.attach + '</button>' +
                        '<input type="file" data-attach-input hidden accept="' + esc((attachCfg.allowedMimes || []).join(',')) + '" />'
                      : '') +
                    (emojiEnabled
                      ? '<button type="button" class="emoji-btn" data-emoji-btn aria-expanded="false" title="' + esc(t('emojiPicker')) +
                          '" aria-label="' + esc(t('emojiPicker')) + '">' + ICON.emoji + '</button>'
                      : '') +
                  '</div>' +
                '</div>' +
                // Voice recording takes over the pill itself (WhatsApp-style)
                // rather than opening a second strip above it. It is a
                // SIBLING of the textarea, not a replacement: Core holds
                // references to the composer nodes from the single build, so
                // the mode switch is a class toggle and nothing is rebuilt.
                (voiceNotesEnabled && micSupported
                  ? '<div class="rec-bar" data-rec-bar hidden>' +
                      '<button type="button" class="rec-btn rec-cancel" data-rec-cancel title="' +
                        esc(t('cancelRecording')) + '" aria-label="' + esc(t('cancelRecording')) + '">' +
                        ICON.trash + '</button>' +
                      '<span class="rec-live">' +
                        '<span class="rec-dot" aria-hidden="true"></span>' +
                        '<span class="rec-time" data-rec-timer role="timer" aria-live="off">0:00</span>' +
                      '</span>' +
                      '<span class="rec-wave" aria-hidden="true">' +
                        '<i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i>' +
                      '</span>' +
                      '<span class="sr-only" data-rec-sr role="status" aria-live="polite">' +
                        esc(t('recording')) + '</span>' +
                      '<button type="button" class="rec-btn rec-confirm" data-rec-stop title="' +
                        esc(t('stopRecording')) + '" aria-label="' + esc(t('stopRecording')) + '">' +
                        ICON.recCheck + '</button>' +
                    '</div>'
                  : '') +
                // A finished recording stays in the SAME pill rather than
                // becoming a file chip above the composer: the visitor can
                // hear it back, throw it away, or send it without the
                // composer ever changing height. Transport controls run
                // left→right even in RTL, because audio timelines do
                // everywhere — hence the explicit dir on the row.
                (voiceNotesEnabled && micSupported
                  ? '<div class="vn-bar" data-vn-bar hidden dir="ltr">' +
                      '<button type="button" class="rec-btn vn-delete" data-vn-delete title="' +
                        esc(t('remove')) + '" aria-label="' + esc(t('remove')) + '">' +
                        ICON.trash + '</button>' +
                      '<button type="button" class="vn-play" data-vn-toggle aria-label="' +
                        esc(t('playAudio')) + '" title="' + esc(t('playAudio')) + '">' +
                        '<span class="vn-ico vn-ico-play">' + ICON.playSm + '</span>' +
                        '<span class="vn-ico vn-ico-pause">' + ICON.pauseSm + '</span>' +
                      '</button>' +
                      '<div class="vn-track" data-vn-seek>' +
                        '<div class="vn-progress" data-vn-progress></div>' +
                      '</div>' +
                      '<span class="vn-time" data-vn-time>0:00</span>' +
                      '<audio data-vn-audio preload="metadata"></audio>' +
                      '<button type="button" class="vn-send" data-vn-send aria-label="' +
                        esc(tf('send', 'Send')) + '" title="' + esc(tf('send', 'Send')) + '">' +
                        ICON.send + '</button>' +
                    '</div>'
                  : '') +
                '</div>' +
              '</div>' +
            '</div>' +

            footerHtml() +
          '</div>'
        : footerHtml();

      // Jump-to-latest: the ONLY affordance for a visitor who scrolled up
      // while new messages kept arriving. Core owns the visibility state
      // (`hidden` + `has-new`) — the template only describes the look.
      var jumpHtml = chatEnabled
        ? '<button type="button" class="wy-jump" data-chat-jump hidden' +
            ' aria-label="' + esc(tf('scrollToLatest', 'Scroll to latest message')) + '">' +
            '<span class="wy-jump-ico" aria-hidden="true">' +
              '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" ' +
              'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/>' +
              '<path d="M19 12l-7 7-7-7"/></svg>' +
            '</span>' +
            '<span class="wy-jump-label" data-chat-jump-label></span>' +
          '</button>'
        : '';

      return '<div class="wy-view wy-view-chat"' + (rtl ? ' dir="rtl"' : '') + '>' +
        chatHeader +
        '<div class="wy-chat-scroll-host">' +
          '<div class="wy-chat-scroll wy-scroll" data-chat-messages></div>' +
          jumpHtml +
        '</div>' +
        inputHtml +
      '</div>';
    }


    // ══════════════════════════════════════════════════════════════════
    // Home (design §7)
    // ══════════════════════════════════════════════════════════════════
    /** An unread count's badge (a row's, the history link's); '' for none. */
    function unreadBadgeHtml(n) {
      n = Number(n) || 0;
      return n > 0
        ? '<span class="conv-unread" aria-label="' + esc(tf('wyUnread', 'Unread messages')) + '">' +
            esc(n > 99 ? fmtNum(99) + '+' : fmtNum(n)) + '</span>' : '';
    }
    function conversationRowHtml(c, compact) {
      var unreadHtml = unreadBadgeHtml(c.unreadCount);

      var timeHtml = c.timeLabel ? '<span class="conv-time">' + esc(c.timeLabel) + '</span>' : '';
      if (compact) {
        return '<button type="button" class="conv-row conv-row-compact" data-conversation-open="' + esc(c.id) + '">' +
          '<span class="conv-preview" dir="' + (c.previewDir || 'auto') + '">' + esc(c.preview || tf('wyNoPreview', '…')) + '</span>' +
          unreadHtml + timeHtml +
        '</button>';
      }
      // A row of the history: who and when, the last line and its unread
      // count. No open/resolved word: Core says which one is current.
      return '<button type="button" class="conv-row" data-conversation-open="' + esc(c.id) + '">' +
        identityAvatarHtml('sm') +
        '<span class="conv-main">' +
          '<span class="conv-line">' +
            '<span class="conv-name" dir="auto">' + esc(c.title || workspaceName) + '</span>' + timeHtml +
          '</span>' +
          '<span class="conv-line">' +
            '<span class="conv-preview" dir="' + (c.previewDir || 'auto') + '">' + esc(c.preview || tf('wyNoPreview', '…')) + '</span>' + unreadHtml +
          '</span>' +
        '</span>' +
      '</button>';
    }

    function homeHtml(vm) {
      vm = vm || {};
      var rtl = !!vm.rtl;
      var online = !!vm.isOnline;
      // One conversation per visitor: Core passes the current one (live, an
      // answer not seen yet, or this tab's just ended one) or none, how many
      // are history (`pastCount`) and the answers unseen there (`pastUnread`).
      var cur = (vm.conversations || [])[0];
      var articles = (vm.articles || []);
      // Design source of truth (renderVals(): showArticleChips true,
      // showArticlesButton false): article chips stay visible even when the
      // visitor already has recent conversations.
      var showChips = vm.kbEnabled && articles.length > 0;
      var showArticlesButton = false;


      // Online-operator avatars are opt-out via widget settings and now live
      // INSIDE the "start chat" CTA (before its label), never in the header.
      var showStack = vm.showTeamAvatars !== false;
      // Only operators with a real uploaded avatar appear in the stack — an
      // empty placeholder circle says nothing and is exactly the blank slot
      // this design does not want.
      var stack = !showStack ? '' : (vm.teamMembers || [])
        .filter(function (m) { return m && m.online && m.avatar; }).slice(0, 3)
        .map(function (m) {
          return '<span class="home-stack-item has-img" title="' + esc(m.name || '') + '">' +
            '<img src="' + esc(String(m.avatar)) + '" alt="" loading="lazy" decoding="async" /></span>';
        }).join('');
      var stackHtml = stack ? '<span class="home-stack" aria-hidden="true">' + stack + '</span>' : '';

      var smartCardHtml = vm.smartSurface && vm.smartSurface.mode === 'home_card'
        ? '<section class="smart-home-card">' + smartSurfaceHtml(vm.smartSurface) + '</section>'
        : '';

      // The current conversation's row, and under it (or alone) the quiet
      // way into history, with the answers unseen there.
      var recentHtml = cur || vm.pastCount
        ? '<section class="home-section home-recent">' +
            (cur ? '<h3 class="home-section-title">' + esc(tf('wyYourConversation', 'Your conversation')) + '</h3>' +
              conversationRowHtml(cur, true) : '') +
            (vm.pastCount ? '<button type="button" class="home-link" data-view="list">' +
              esc(tf('wyPastConversations', 'Previous conversations')) + unreadBadgeHtml(vm.pastUnread) +
              '<span class="home-link-chevron" aria-hidden="true">' + ICON.chevron + '</span>' +
            '</button>' : '') +
          '</section>'
        : '';

      // A genuine load failure (never a real "zero conversations" 200) with
      // nothing cached to fall back on. If there ARE cached items (a later
      // background refresh failed but the earlier successful load's data is
      // still in the store), they render above instead — a transient
      // refresh failure must never blank a list the visitor already saw.
      var convErrorHtml = (!cur && !vm.pastCount && vm.conversationsError)
        ? '<section class="home-section home-conv-error">' +
            '<p class="home-conv-error-text">' + esc(tf('wyConversationsLoadError', t('convLoadError'))) + '</p>' +
            '<button type="button" class="home-link" data-home-action="conversations-retry">' +
              esc(tf('wyConversationsRetry', t('convRetry'))) +
            '</button>' +
          '</section>'
        : '';

      // Help's list did not come (Core's `kbFailed`): the way in stays.
      var chipsHtml = vm.kbFailed
        ? '<section class="home-section"><button type="button" class="home-link" data-view="help">' +
            esc(tf('wyArticles', t('help'))) + '<span class="home-link-chevron" aria-hidden="true">' + ICON.chevron + '</span></button></section>'
        : showChips
        ? '<section class="home-section">' +
            '<h3 class="home-section-title">' + esc(tf('wyArticlesSuggest', t('homeHelpTitle'))) + '</h3>' +
            '<div class="home-chips">' +
              articles.slice(0, 5).map(function (a) {
                return '<button type="button" class="home-chip" dir="auto" data-home-article="' + esc(a.slug || '') + '">' +
                  esc(a.title || '') + '</button>';
              }).join('') +
              '<button type="button" class="home-chip home-chip-more" data-view="help">' +
                esc(tf('wyMoreArticles', t('homeSeeAll'))) + '</button>' +
            '</div>' +
          '</section>'
        : '';

      var actions = '';
      // ONE main button, to the current conversation (Core's goCurrent):
      // continue it, else start one (or leave a message while away).
      if (vm.chatEnabled) {
        actions += '<button type="button" class="wy-btn wy-btn-primary wy-btn-grow" data-home-action="chat">' +
          (cur ? esc(tf('wyContinue', 'Continue conversation')) : stackHtml + esc(online ? t('homeStartChat') : t('homeLeaveMessage'))) +
          '</button>';
      }
      if (showArticlesButton) {
        actions += '<button type="button" class="wy-btn wy-btn-outline" data-view="help">' +
          esc(tf('wyArticles', t('help'))) + '</button>';
      }

      return '<div class="wy-view wy-view-home home-root"' + (rtl ? ' dir="rtl"' : '') + '>' +
        '<div class="wy-head ' + homeHeadClass() + '">' +
          headerIdentityHtml({
             title: vm.workspaceName || vm.headerTitle || workspaceName,
            subtitle: replyTimeText(online),
          }) +
        '</div>' +
        '<div class="wy-home-body">' +
          '<div class="wy-scroll wy-home-scroll">' +
            smartCardHtml +
            '<section class="home-greeting-block">' +
              '<h2 class="home-greeting">' + esc(t('homeGreeting')) + '</h2>' +
              '<p class="home-welcome">' + esc(vm.welcomeMessage || t('homeWelcome')) + '</p>' +
            '</section>' +
            recentHtml + convErrorHtml + chipsHtml +
          '</div>' +
          '<div class="wy-actions-block">' +
            '<div class="wy-actions">' + actions + '</div>' + (vm.chatEnabled ? topicsHtml() : '') + footerHtml() +
          '</div>' +
        '</div>' +
      '</div>';
    }

    // ══════════════════════════════════════════════════════════════════
    // Conversation list (design §8): the history
    // ══════════════════════════════════════════════════════════════════
    // A past conversation (history, read-only), in the composer's place:
    // the composer's pill locked, saying why, and the one way on, to the
    // current conversation (or a new one: start, or leave a message while
    // away). Core puts it before [data-input-bar], which it hides.
    function pastBarHtml(vm) {
      vm = vm || {};
      return '<div class="wy-past" data-past-bar><span class="wy-past-text">' + ICON.lock +
          esc(tf('wyPastClosed', 'This chat has ended and is read-only')) + '</span>' +
        '<button type="button" class="home-link" data-chat-current>' +
          esc(vm.current ? tf('wyCurrentChat', 'Current chat') : t(vm.online ? 'homeStartChat' : 'homeLeaveMessage')) +
          '<span class="home-link-chevron" aria-hidden="true">' + ICON.chevron + '</span></button></div>';
    }

    /** A page of Core's own (the department picker): the shop's name, the way back home, its content. */
    function pageHtml(inner) {
      return '<div class="wy-view wy-view-page"' + (DIR === 'rtl' ? ' dir="rtl"' : '') + '>' +
        '<div class="wy-head wy-head-list">' + backButtonHtml('home') +
          '<div class="wy-head-plain">' + esc(workspaceName) + '</div></div>' +
        '<div class="wy-body-pad"><div class="wy-scroll wy-list-scroll">' + inner + '</div>' + footerHtml() + '</div>' +
      '</div>';
    }

    function conversationListHtml(vm) {
      vm = vm || {};
      var rtl = !!vm.rtl;
      var items = vm.conversations || [];
      // A real failure with nothing cached gets its own distinguishable,
      // retryable state — never the same "no conversations yet" copy a
      // genuine 200 with zero threads gets. If items ARE present (cached
      // from an earlier successful load, refresh just failed) they render
      // as normal instead — a transient failure must not blank the list.
      var bodyHtml = (vm.error && !items.length)
        ? '<div class="wy-empty wy-conv-error">' +
            '<p>' + esc(tf('wyConversationsLoadError', t('convLoadError'))) + '</p>' +
            '<button type="button" class="wy-btn wy-btn-outline" data-home-action="conversations-retry">' +
              esc(tf('wyConversationsRetry', t('convRetry'))) +
            '</button>' +
          '</div>'
        : (vm.loading
            ? skeletonConvRowsHtml(6)
            : (items.length
                ? items.map(function (c) { return conversationRowHtml(c, false); }).join('')
                : '<div class="wy-empty"><p>' + esc(tf('wyNoConversations', 'No conversations yet')) + '</p></div>'));
      return '<div class="wy-view wy-view-list"' + (rtl ? ' dir="rtl"' : '') + '>' +
        // Back to where the visitor came from (Core's); no way to a second
        // conversation from here.
        '<div class="wy-head wy-head-list">' +
          backButtonHtml(vm.back) +
          '<div class="wy-head-plain">' + esc(tf('wyPastConversations', 'Previous conversations')) + '</div>' +
        '</div>' +
        '<div class="wy-body-pad wy-list-body">' +
          '<div class="wy-scroll wy-list-scroll">' + bodyHtml + '</div>' + footerHtml() +
        '</div>' +
      '</div>';
    }

    // ══════════════════════════════════════════════════════════════════
    // Knowledge Base surfaces (articles / article, design §10 + §11)
    // ══════════════════════════════════════════════════════════════════
    var KB_SEARCH_FROM = 6; // more articles than this: a search field above them
    var KB_ICON_SEARCH =
      '<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
        '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
    var KB_ICON_BOOK =
      '<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>';

    function kbArticleItemHtml(a) {
      return '<button type="button" class="kb-article" data-kb-action="open" data-kb-slug="' + esc(a.slug) + '">' +
        '<span class="kb-article-title" dir="auto">' + esc(a.title) + '</span>' +
        '<span class="kb-article-chevron" aria-hidden="true">' + ICON.chevron + '</span>' +
      '</button>';
    }

    function kbSearchBarHtml(vm) {
      vm = vm || {};
      return '<div class="kb-search-wrap">' +
        '<input class="kb-search" type="search" autocomplete="off" autocorrect="off" spellcheck="false" ' +
        'aria-label="' + esc(t('searchKb')) + '" ' +
        'placeholder="' + esc(t('searchKb')) + '" value="' + esc(vm.query || '') + '" /></div>';
    }

    function kbEmptyHtml(vm) {
      vm = vm || {};
      var isSearch = vm.state === 'results';
      var text = vm.emptyText || (isSearch ? t('kbZeroResults') : t('noArticles'));
      return '<div class="kb-empty">' +
        '<div class="kb-empty-icon" aria-hidden="true">' + (isSearch ? KB_ICON_SEARCH : KB_ICON_BOOK) + '</div>' +
        '<p class="kb-empty-text">' + esc(text) + '</p>' +
        (vm.hideChatCta ? '' :
          '<button type="button" class="wy-btn wy-btn-primary" data-kb-action="switch-chat">' +
            esc(t('kbSwitchToChat')) + '</button>') +
      '</div>';
    }

    function kbLoadingHtml() {
      // No visitor-visible "searching…" copy — the list shape itself is the
      // loading affordance.
      return skeletonArticleRowsHtml(6);
    }


    function kbSearchResultsHtml(vm) {
      vm = vm || {};
      var results = vm.results || [];
      if (!results.length) return kbEmptyHtml({ state: 'results', emptyText: vm.emptyText, hideChatCta: vm.hideChatCta });
      return '<div class="kb-list">' + results.map(kbArticleItemHtml).join('') + '</div>';
    }

    function kbHomeHtml(vm) {
      vm = vm || {};
      var cats = vm.categories || [];
      var articles = vm.articles || [];
      if (!cats.length && !articles.length) {
        return kbEmptyHtml({ state: 'list', emptyText: vm.emptyText, hideChatCta: vm.hideChatCta });
      }
      // Design §10 — the widget Articles view is a plain list of article
      // rows. Category navigation lives in the full Knowledge Base site.
      if (!articles.length) {
        return kbEmptyHtml({ state: 'list', emptyText: vm.emptyText, hideChatCta: vm.hideChatCta });
      }
      return '<div class="kb-list">' + articles.map(kbArticleItemHtml).join('') + '</div>';
    }

    /**
     * Article feedback block (design §11). Rendered ONLY when Core says the
     * capability exists (vm.feedback.enabled) — the renderer never fakes a
     * persisted rating.
     */
    function kbArticleFeedbackHtml(fb) {
      if (!fb || !fb.enabled) return '';
      var rating = fb.rating || null;
      return '<div class="kb-feedback" data-kb-feedback>' +
        '<span class="kb-feedback-q">' + esc(tf('wyArticleHelpful', 'Was this article helpful?')) + '</span>' +
        '<div class="kb-feedback-actions">' +
          '<button type="button" class="kb-rate' + (rating === 'up' ? ' is-up' : '') +
            '" data-kb-rate="up" aria-pressed="' + (rating === 'up') + '">' + ICON.thumbUp +
            esc(tf('wyHelpfulYes', 'Helpful')) + '</button>' +
          '<button type="button" class="kb-rate' + (rating === 'down' ? ' is-down' : '') +
            '" data-kb-rate="down" aria-pressed="' + (rating === 'down') + '">' + ICON.thumbDown +
            esc(tf('wyHelpfulNo', 'Not helpful')) + '</button>' +
        '</div>' +
        (rating ? '<span class="kb-feedback-thanks">' + esc(tf('wyFeedbackThanks', 'Thanks for your feedback!')) + '</span>' : '') +
        (rating === 'down' && !fb.noChat
          ? '<button type="button" class="wy-btn wy-btn-primary kb-feedback-cta" data-kb-action="switch-chat">' +
              esc(tf('wyTalkToSupport', t('kbSwitchToChat'))) + '</button>'
          : '') +
      '</div>';
    }

    function kbArticleHtml(vm) {
      vm = vm || {};
      var a = vm.article || {};
      return '<div class="kb-article-view">' +
        '<div class="kb-article-body">' + (a.contentHtml || '') + '</div>' +
        kbArticleFeedbackHtml(vm.feedback) +
      '</div>';
    }

    /** Full KB surface — its own header + the state-specific body. */
    function kbHtml(vm) {
      vm = vm || {};
      var state = vm.state || 'list';
      var isArticle = state === 'article';
      var inner;
      if (isArticle) inner = kbArticleHtml(vm);
      else if (state === 'searching') inner = kbLoadingHtml(vm);
      else if (state === 'results') inner = kbSearchResultsHtml(vm);
      else inner = kbHomeHtml(vm);

      // article -> articles, articles -> home (design §16).
      var head = isArticle
        ? '<div class="wy-head wy-head-article">' +
            // P1 — generic back control: the shell resolves "back" as a real
            // step back inside the current view (article -> results/list) and
            // only falls back to the named tab when there is nowhere to go.
            '<button type="button" class="wy-back" data-view-back="back" data-view-back-fallback="home"' +
              ' aria-label="' + esc(tf('back', 'Back')) + '">' + ICON.back + '</button>' +
            identityAvatarHtml('sm') +
            '<div class="wy-head-plain wy-head-article-title" dir="auto">' + esc((vm.article && vm.article.title) || '') + '</div>' +
          '</div>'
        : '<div class="wy-head">' +
            headerIdentityHtml({ back: 'home', subtitle: tf('wyArticles', t('help')) }) +
          '</div>';

      // The search, once the list is too long to take in at a glance (and
      // while a search is on, whatever it found), for a plan with it.
      var search = config.helpSearch && !isArticle && (state !== 'list' || (vm.articles || []).length > KB_SEARCH_FROM) ? kbSearchBarHtml(vm) : '';

      return '<div class="wy-view wy-view-kb kb-root"' + (vm.rtl ? ' dir="rtl"' : '') + '>' + head +
        '<div class="wy-body-pad wy-kb-body">' + search +
          '<div class="wy-scroll wy-kb-scroll">' +
            inner +
          '</div>' + footerHtml() +
        '</div>' +
      '</div>';
    }

    // ══════════════════════════════════════════════════════════════════
    // Loading skeletons (cold boot only)
    // ══════════════════════════════════════════════════════════════════
    //
    // Core never builds this markup: it only reports a normalized
    // `{ view, initialLoading, hasUsableContent }` and asks the template for
    // a skeleton. Every skeleton mirrors the geometry of the real surface it
    // replaces (same header height, same paddings, same footer) so the
    // crossfade to real content produces no layout shift. Containers are
    // `aria-hidden` — a skeleton must never look like real content to a
    // screen reader, and it never carries fake names/times/counts.

    function sk(cls, style) {
      return '<span class="wy-sk' + (cls ? ' ' + cls : '') + '"' + (style ? ' style="' + style + '"' : '') + '></span>';
    }
    function skLine(width, height, radius) {
      return sk('wy-sk-line', 'width:' + width + ';height:' + (height || 10) + 'px;border-radius:' +
        (radius || 5) + 'px;');
    }
    function skCircle(size) {
      return sk('wy-sk-circle', 'width:' + size + 'px;height:' + size + 'px;');
    }

    // Uses the REAL header classes (.wy-head-text / .wy-head-title /
    // .wy-head-sub) rather than a parallel skeleton-only structure, so the
    // gaps and the two line boxes are the stylesheet's, not a second set of
    // numbers that can drift from them. A skeleton header is then exactly as
    // tall as the header that replaces it.
    function skHeadIdentityHtml(opts) {
      opts = opts || {};
      return '<div class="wy-head' + (opts.headClass ? ' ' + opts.headClass : '') + '">' +
        (opts.back ? '<span class="wy-back wy-sk-back"></span>' : '') +
        skCircle(opts.avatar || 44) +
        '<div class="wy-head-text">' +
          '<span class="wy-head-title">' + skLine('120px', 13) + '</span>' +
          // A workspace that cleared its reply-time text gets a one-line
          // header; drawing a second line here would make the skeleton
          // taller than the header replacing it.
          (opts.sub === false ? '' : '<span class="wy-head-sub">' + skLine('84px', 9) + '</span>') +
        '</div>' +
        (opts.stack
          ? '<span class="home-stack">' + skCircle(22) + skCircle(22) + skCircle(22) + '</span>'
          : '') +
      '</div>';
    }

    function skeletonConvRowsHtml(n) {
      var out = '';
      for (var i = 0; i < (n || 5); i++) {
        out += '<div class="conv-row wy-sk-row" aria-hidden="true">' +
          skCircle(36) +
          '<span class="conv-main">' +
            '<span class="conv-line">' + skLine('44%', 11) + skLine('26px', 9) + '</span>' +
            '<span class="conv-line">' + skLine((62 + (i % 3) * 9) + '%', 10) + '</span>' +
          '</span>' +
        '</div>';
      }
      return '<div class="wy-sk-group" aria-hidden="true">' + out + '</div>';
    }

    function skeletonArticleRowsHtml(n) {
      var out = '';
      var widths = ['72%', '58%', '81%', '64%', '76%', '52%'];
      for (var i = 0; i < (n || 6); i++) {
        out += '<div class="kb-article wy-sk-row" aria-hidden="true">' +
          skLine(widths[i % widths.length], 12) +
          '<span class="kb-article-chevron wy-sk-chevron" aria-hidden="true">' + sk('', 'width:7px;height:7px;') + '</span>' +
        '</div>';
      }
      return '<div class="kb-list wy-sk-group" aria-hidden="true">' + out + '</div>';
    }

    function skeletonHomeHtml(vm) {
      vm = vm || {};
      return '<div class="wy-view wy-view-home home-root wy-skeleton"' + (vm.rtl ? ' dir="rtl"' : '') + '>' +
        skHeadIdentityHtml({ headClass: homeHeadClass(), avatar: 44, sub: !!replyTimeText(true) }) +
        '<div class="wy-home-body">' +
          '<div class="wy-scroll wy-home-scroll" aria-hidden="true">' +
            '<section class="home-greeting-block">' +
              skLine('38%', 19, 7) + skLine('72%', 14) +
            '</section>' +
            '<section class="home-section home-recent">' +
              skLine('42%', 10) +
              '<div class="conv-row conv-row-compact wy-sk-row">' +
                skLine('68%', 11) + skLine('30px', 9) +
              '</div>' +
            '</section>' +
            '<section class="home-section">' +
              skLine('34%', 10) +
              '<div class="home-chips">' +
                sk('wy-sk-chip', 'width:96px;') + sk('wy-sk-chip', 'width:74px;') +
                sk('wy-sk-chip', 'width:110px;') +
              '</div>' +
            '</section>' +
          '</div>' +
          '<div class="wy-actions-block">' +
            '<div class="wy-actions" aria-hidden="true">' +
              sk('wy-sk-btn') +
            // The topics' own room (their words are known), so the button stays put.
            '</div>' + (vm.chatEnabled ? topicsHtml(' style="visibility:hidden"') : '') + footerHtml() +
          '</div>' +
        '</div>' +
      '</div>';
    }

    /** One composer control: the REAL 32x32 button box, a placeholder glyph. */
    function skComposerIconHtml(cls) {
      return '<span class="' + cls + ' wy-sk-ico">' +
        sk('', 'width:18px;height:18px;border-radius:5px;') + '</span>';
    }

    function skeletonChatHtml(vm) {
      vm = vm || {};
      var rows = [
        { me: false, w: '64%' },
        { me: true, w: '48%' },
        { me: false, w: '78%' },
        { me: true, w: '38%' },
        { me: false, w: '56%' },
      ];
      var msgs = rows.map(function (r) {
        return '<div class="wy-sk-msg' + (r.me ? ' is-me' : '') + '">' +
          // Same 32px avatar the real operator rows use.
          (r.me ? '' : skCircle(32)) +
          '<span class="wy-sk-bubble" style="width:' + r.w + ';"></span>' +
        '</div>';
      }).join('');

      // The composer is the one thing on a chat surface the visitor is
      // looking straight at while it loads, so this mirrors chatFrameHtml
      // exactly: the same wrapper classes (identical padding, pill geometry
      // and ring) and the same control set Core is about to mount, decided
      // by the same config flags. Anything less and the box the visitor
      // types into moves the moment the real composer arrives.
      var comp = vm.composer || {};
      var composerHtml = vm.chatEnabled === false
        ? footerHtml()
        : '<div class="composer-zone">' +
            '<div class="input-bar">' +
              '<div class="input-wrap">' +
                // The pill is a COLUMN whose one visible row is `.input-row`
                // (the other is the attachment preview, which a skeleton
                // never has). Without this wrapper the skeleton's controls
                // stack instead of sitting in a row, and the box the visitor
                // is about to type into jumps the moment the real composer
                // arrives — the exact defect this skeleton exists to avoid.
                '<div class="input-row">' +
                  (comp.voiceNotes ? skComposerIconHtml('mic-btn') : '') +
                  '<span class="input wy-sk-input">' + skLine('54%', 12) + '</span>' +
                  '<div class="composer-actions">' +
                    '<div class="composer-actions-start">' +
                      // Same fixed order as the real frame.
                      skComposerIconHtml('send-btn') +
                      (comp.attachments ? skComposerIconHtml('attach-btn') : '') +
                      (comp.emoji ? skComposerIconHtml('emoji-btn') : '') +
                    '</div>' +
                  '</div>' +
                '</div>' +
              '</div>' +
            '</div>' +
            footerHtml() +
          '</div>';

      // Same three-part tree as the real chat view: header, scroll host,
      // composer. The previous `.wy-chat-body` wrapper had no stylesheet rule
      // at all, so it collapsed to its content height inside the flex column
      // and left the composer floating above the panel's bottom edge.
      return '<div class="wy-view wy-view-chat wy-skeleton" aria-hidden="true"' +
        (vm.rtl ? ' dir="rtl"' : '') + '>' +
        skHeadIdentityHtml({
          headClass: 'wy-head-chat', avatar: 44, back: true,
          // Same source the real chat header reads its subtitle from.
          sub: !!replyTimeText(true),
        }) +
        '<div class="wy-chat-scroll-host">' +
          '<div class="wy-chat-scroll wy-scroll wy-sk-msgs">' + msgs + '</div>' +
        '</div>' +
        composerHtml +
      '</div>';
    }

    function skeletonListHtml(vm) {
      vm = vm || {};
      return '<div class="wy-view wy-view-list wy-skeleton" aria-hidden="true"' +
        (vm.rtl ? ' dir="rtl"' : '') + '>' +
        '<div class="wy-head wy-head-list">' +
          '<span class="wy-back wy-sk-back"></span>' +
          '<span class="wy-head-plain">' + skLine('92px', 13) + '</span>' +
        '</div>' +
        '<div class="wy-body-pad wy-list-body">' +
          '<div class="wy-scroll wy-list-scroll">' + skeletonConvRowsHtml(6) + '</div>' +
          footerHtml() +
        '</div>' +
      '</div>';
    }

    function skeletonPrechatHtml(vm) {
      vm = vm || {};
      // Bounded default while the asked-field config is still unknown; once
      // Core knows the authoritative field count it passes `fields`.
      var n = Math.max(1, Math.min(4, Number(vm.fields) || 2));
      var fields = '';
      for (var i = 0; i < n; i++) {
        fields += '<div class="prechat-field" aria-hidden="true">' +
          skLine('64px', 10) + sk('wy-sk-field') +
        '</div>';
      }
      return '<div class="wy-view wy-view-precontact prechat wy-skeleton"' + (vm.rtl ? ' dir="rtl"' : '') + '>' +
        skHeadIdentityHtml({ back: true, avatar: 44 }) +
        '<div class="wy-scroll wy-body-pad" aria-hidden="true">' +
          '<div class="wy-sk-group">' + skLine('86%', 12) + skLine('58%', 12) + '</div>' +
          '<div class="prechat-fields">' + fields + '</div>' +
          '<div class="prechat-spacer"></div>' +
          sk('wy-sk-btn') +
        '</div>' +
      '</div>';
    }

    function skeletonArticlesHtml(vm) {
      vm = vm || {};
      return '<div class="wy-view wy-view-kb kb-root wy-skeleton"' + (vm.rtl ? ' dir="rtl"' : '') + '>' +
        skHeadIdentityHtml({ back: true, avatar: 44 }) +
        '<div class="wy-body-pad wy-kb-body">' +
          '<div class="wy-scroll wy-kb-scroll">' + skeletonArticleRowsHtml(6) + '</div>' +
          footerHtml() +
        '</div>' +
      '</div>';
    }

    function skeletonArticleHtml(vm) {
      vm = vm || {};
      var widths = ['96%', '88%', '92%', '70%', '94%', '61%', '86%', '48%'];
      var lines = widths.map(function (w) { return skLine(w, 11); }).join('');
      return '<div class="wy-view wy-view-kb kb-root wy-skeleton"' + (vm.rtl ? ' dir="rtl"' : '') + '>' +
        '<div class="wy-head wy-head-article" aria-hidden="true">' +
          '<span class="wy-back wy-sk-back"></span>' + skCircle(36) + skLine('56%', 13) +
        '</div>' +
        '<div class="wy-body-pad wy-kb-body">' +
          '<div class="wy-scroll wy-kb-scroll" aria-hidden="true">' +
            '<div class="kb-article-body wy-sk-group">' + lines + '</div>' +
            '<div class="kb-feedback wy-sk-group">' +
              skLine('46%', 11) +
              '<div class="kb-feedback-actions">' + sk('wy-sk-pill') + sk('wy-sk-pill') + '</div>' +
            '</div>' +
          '</div>' + footerHtml() +
        '</div>' +
      '</div>';
    }

    /**
     * Generic entry point Core calls with a normalized view key. Unknown
     * views fall back to an empty string so Core degrades to "render nothing"
     * rather than leaking a technical placeholder.
     */
    function skeletonHtml(view, vm) {
      switch (String(view || '')) {
        case 'home': return skeletonHomeHtml(vm);
        case 'chat': return skeletonChatHtml(vm);
        case 'list': return skeletonListHtml(vm);
        case 'prechat': return skeletonPrechatHtml(vm);
        case 'help':
        case 'articles': return skeletonArticlesHtml(vm);
        case 'article': return skeletonArticleHtml(vm);
        default: return skeletonHomeHtml(vm);
      }
    }

    return {

      id: 'default',
      // It draws the `conversation_closed` line (Core keeps those rows for
      // it). Never under `features`: this renderer declares none, so it
      // never waits for or downloads runtime-ext.js.
      closedNotice: true,
      // And the rating under it (Core's, `view.csat`; the template's `csat` option).
      csat: true,
      shellHtml: shellHtml,
      chatFrameHtml: chatFrameHtml,
      homeHtml: homeHtml,
      emptyHtml: emptyHtml,
      messagesHtml: messagesHtml,
      aiThinkingRowHtml: renderAiThinkingRow,
      qnaChipsHtml: qnaChipsHtml,
      messageAttachmentHtml: renderMessageAttachment,
      callInvitationCardHtml: renderCallInvitationCard,
      callEndedRowHtml: renderCallEndedRow,
      routingOutcomeRowHtml: renderRoutingOutcomeRow,
      prechatFieldRowHtml: renderPrechatFieldRow,
      prechatFormHtml: prechatFormHtml,
      handoffPrechatCardHtml: handoffPrechatCardHtml,
      contactFallbackHtml: contactFallbackHtml,
      smartSurfaceHtml: smartSurfaceHtml,
      // Generic contract extensions (template-agnostic surfaces).
      conversationListHtml: conversationListHtml,
      pageHtml: pageHtml,
      conversationRowHtml: conversationRowHtml,
      // One conversation per visitor: Core's mode for a renderer drawing it.
      pastBarHtml: pastBarHtml,
      // Knowledge Base surfaces
      kbHtml: kbHtml,
      kbSearchBarHtml: kbSearchBarHtml,
      kbHomeHtml: kbHomeHtml,
      kbSearchResultsHtml: kbSearchResultsHtml,
      kbArticleHtml: kbArticleHtml,
      kbEmptyHtml: kbEmptyHtml,
      kbLoadingHtml: kbLoadingHtml,
      kbArticleFeedbackHtml: kbArticleFeedbackHtml,

      // Loading UX (optional presentation contract). Core asks for a
      // skeleton by normalized view key; a template that does not implement
      // this simply omits it and Core renders nothing instead.
      skeletonHtml: skeletonHtml,
      connIndicatorHtml: connIndicatorHtml,


      format: {
        msgTime: formatMsgTime,
        callDuration: fmtCallDuration,
        invitationRemaining: fmtInvitationRemaining,
        humanSize: humanSize,
      },
    };
  }

  // The faces this locale's first paint draws with, so the panel opens in its
  // own typeface (waiting 500 ms at most). Only these are requested; every
  // other face stays on demand through its unicode-range
  // (presentation-default-fonts.css):
  //   - Persian: IRANSans 400, 500 and 600 (= the 700 file);
  //   - any other locale: Inter, the one Latin file. The `intl` template sets
  //     Inter first in every direction, so a Persian panel there needs it too.
  // `context` is { locale, templateId } from the loader and the live preview.
  // An older loader passes none: the Persian set, as it always was.
  function prepare(context) {
    if (!document.fonts || typeof document.fonts.load !== 'function') return Promise.resolve();
    var c = context || {};
    var persian = String(c.locale || 'fa').toLowerCase().split('-')[0] === 'fa';
    var loads = [];
    if (persian) {
      [400, 500, 600].forEach(function (weight) {
        loads.push(document.fonts.load(weight + ' 16px IRANSansWY', 'سلام دنیا'));
      });
    }
    if (!persian || c.templateId === 'intl') loads.push(document.fonts.load('500 16px InterWY', 'Aa'));
    return Promise.race([
      Promise.all(loads.map(function (p) { return p.catch(function () { return []; }); })).then(function () {}),
      new Promise(function (resolve) { setTimeout(resolve, 500); }),
    ]);
  }

  window.__gs_presentation_default = { id: 'default', create: create, prepare: prepare };
})();
