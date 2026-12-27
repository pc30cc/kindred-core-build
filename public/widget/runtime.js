/**
 * Widget Runtime v5 — Phase 2 architecture.
 *
 * Layered, Shadow-DOM-only, transport-abstracted, domain-store-based.
 *
 *   Stores       — small pub/sub stores per domain (shell / transport / identity / chat / kb / notify / uiPrefs)
 *   Transport    — provider-agnostic interface (connect/disconnect/subscribe/onMessage/onPresence/onTyping/...)
 *                  Polling is the only real driver shipped here. SSE/WS/Centrifugo can drop in later.
 *   Identity     — visitor identity / pre-chat / continuity (cookie-backed; unchanged security model)
 *   UI.Chat      — chat rendering + composer (consumes stores + transport, never touches polling directly)
 *   UI.KB        — knowledge base UI
 *   UI.Notify    — connection banner + unread badge
 *   Core         — shell lifecycle, panel mount/open/close, view switching
 *
 * Strict rules:
 *   - HttpOnly `dvsid` cookie unchanged. credentials: 'include' on every API call.
 *   - No localStorage for identity. Server is the only source of truth.
 *   - UI never imports polling specifics.
 *   - No offline message queue in this phase. Composer disabled while offline.
 *   - Public API returned to loader: { open, close, toggle, setUnread }.
 */
(function () {
  'use strict';

  var __gs_runtime = {};

  // ════════════════════════════════════════════════════════════════════
  // Presentation (template) binding
  // ════════════════════════════════════════════════════════════════════
  // Widget Core NEVER builds markup. It resolves the active template from
  // the registry and talks to it through a pure contract:
  //     renderer.<surface>Html(viewModel) -> HTML string
  // Behaviour is bound by Core on data-* hooks only; visual class names
  // carry no behavioural meaning and Core must not depend on them.
  var Presentation = null;

  // Optional Core behaviours a renderer opts into (`create()` returns
  // `features: { <name>: true }`) live in the lazy module runtime-ext.js,
  // which only a renderer returning `features` loads: `default` and `intl`
  // declare none and never download it. `Ext` is that module once mounted;
  // ext(name, …) runs one of its hooks and is a no-op (undefined) without it.
  // Calls made while it is on its way are kept for it (`extCalls`): data
  // that arrived first (a thread list, a history, typing) is not lost.
  var Ext = null;
  var extCalls = null;
  function ext(name, a, b) {
    if (Ext) return Ext[name] && Ext[name](a, b);
    if (extCalls) extCalls.push([name, a, b]);
  }
  // Who answers a thread (name, photo, presence) is added by the server to
  // the thread list and to a history only when asked (`operator=1`), and
  // only a renderer that draws it asks: `default` and `intl` cost the server
  // no extra read. 1, else undefined (no parameter at all).
  function operatorQ() {
    var f = (Presentation && Presentation.features) || {};
    return f.conversationOperator || f.chatHeader || f.operatorTyping ? 1 : undefined;
  }
  // The "closed the conversation" line (a visitor-visible system row,
  // metadata.kind 'conversation_closed') is drawn only by a renderer that
  // declares `closedNotice` (a feature, or at the top level for `default`,
  // which declares no features). For any other such a row is
  // dropped where frames come in and where histories merge, so it never
  // reaches the stores, the renderer or the unread count; in no template is
  // it an unread message, a toast or a chime. With one conversation (a
  // renderer drawing a past bar) a resolve ends nothing for the visitor
  // (owner, 2026-10-24), so the line an older backend wrote for one
  // (metadata.status 'resolved') is dropped the same way.
  function closedRow(m) { return !!(m && m.metadata && m.metadata.kind === 'conversation_closed'); }
  function hiddenRow(m) {
    var p = Presentation || {};
    return closedRow(m) && (!(p.closedNotice || (p.features || {}).closedNotice) ||
      typeof p.pastBarHtml === 'function' && m.metadata.status === 'resolved');
  }
  /**
   * A call invitation's status now: the server marks one that ran out only
   * every half minute, and until then its row still says 'pending'.
   */
  function invitationStatus(meta) {
    var bus = window.__gs_token;
    var over = new Date(meta.expires_at || NaN).getTime() <= (bus && bus.now ? bus.now() : Date.now());
    return meta.status === 'pending' && over ? 'expired' : meta.status;
  }

  /**
   * The privacy line of the visitor's forms (`p`: { text, url, consent }, `t`:
   * the words), before it is placed: the owner's sentence or the widget's own,
   * the policy link (https only) and the consent box. For the dashboard's live
   * preview too (__gs_runtime.privacyLine).
   */
  function privacyLine(p, t) {
    var box = document.createElement('div');
    box.className = 'prechat-privacy';
    box.setAttribute('data-prechat-privacy', '');
    var line = document.createElement('p');
    line.className = 'prechat-privacy__text';
    line.textContent = String(p.text || t('prechatPrivacy'));
    if (p.url && /^https:\/\//i.test(String(p.url))) {
      var a = document.createElement('a');
      a.href = String(p.url);
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = t('privacyPolicyLink');
      line.appendChild(document.createTextNode(' '));
      line.appendChild(a);
    }
    box.appendChild(line);
    if (p.consent) {
      var label = document.createElement('label');
      label.className = 'prechat-privacy__consent';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.setAttribute('data-prechat-consent', '');
      var span = document.createElement('span');
      span.textContent = t('privacyConsentLabel');
      label.appendChild(cb);
      label.appendChild(span);
      box.appendChild(label);
    }
    return box;
  }

  // The AI's built-in English name, the stored default of an agent the
  // owner never named (shared/systemMessages.ts DEFAULT_AI_AGENT_NAME). The
  // server still sends it, for the runtime.js loaded before this release,
  // which labels the AI's replies with it; here it is no name, in every
  // language. `name` as given otherwise, null without one.
  function aiOwnName(senderType, name) {
    if (!name) return null;
    return senderType === 'ai' && String(name).trim() === 'AI Assistant' ? null : name;
  }

  // The name an AI reply with none (aiOwnName) is drawn with. `default` and
  // `intl` group bubbles into runs by name and photo, so a nameless AI reply
  // would share a run with the system line under it and lose its "AI" badge
  // and time: they get the widget's own word for it, in the visitor's
  // language, where 'AI Assistant' stood. A renderer with features ends a
  // run at a system line and draws the badge alone.
  /** The longest message POST /api/widget/message (and /offline-messages) takes. */
  var MAX_MESSAGE_CHARS = 5000;

  /**
   * The owner's offline message (Availability, in the visitor's language:
   * availability.offline_message, kept fresh by createPresence), or ''.
   */
  function offlineMessageOf(config) {
    var av = (config && config.availability) || {};
    return typeof av.offline_message === 'string' ? av.offline_message.trim() : '';
  }

  /**
   * The words of a language that came in a file of its own
   * (`window.__gs_i18n[id]`, scripts/build/widgetLocales.mjs: `{ dir, intl,
   * core, words? }`): every language but English, Persian and Turkish, and
   * those three too once the visitor switched to them. Null for a language
   * this file speaks itself, and for one that did not load.
   */
  function packOf(locale) { return I18n.pack(locale); }

  /** The script a text is in, by its first letter that tells one: 0 (none) to 6. */
  function scriptOf(text) {
    var m = /([A-Za-z\u00c0-\u024f])|([\u0400-\u052f])|([\u0590-\u05ff])|([\u0600-\u06ff])|([\u0900-\u097f])|([\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7a3])/.exec(text || '');
    return m ? m.slice(1).findIndex(Boolean) + 1 : 0;
  }

  /** How a language is written: its direction and the tag its numbers and dates are written by. */
  function languageOf(locale) {
    var base = String(locale || 'en').toLowerCase().split('-')[0];
    return packOf(locale) || (base === 'fa' ? { dir: 'rtl', intl: 'fa-IR' } : { dir: 'ltr', intl: base === 'tr' ? 'tr-TR' : 'en-US' });
  }

  /**
   * What the owner wrote, set in the widget's own lines ("Online · …"): a line
   * whose first letter reads the other way than the widget stands in isolates
   * (U+2068 … U+2069), so its closing mark stays at its end. A line that reads
   * as the widget is returned as it is. A block that is the owner's text alone
   * needs none: runtime.css gives it its own direction.
   */
  function ownText(text, locale) {
    var rtl = widgetDir({ locale: locale }) === 'rtl';
    return text.split('\n').map(function (line) {
      var first = /[A-Za-z\u00c0-\u05ff\u0620-\u065f\u066e-\u06d3\u06ee\u06ef\u06fa-\u1fff\u3040-\ud7ff\ufb1d-\ufdfb\ufe70-\ufefc]/.exec(line);
      return !first || line.charAt(0) === '\u2068' || /[\u0590-\u08ff\ufb1d-\ufefc]/.test(first[0]) === rtl
        ? line : '\u2068' + line + '\u2069';
    }).join('\n');
  }

  /**
   * The owner's own words, where a template shows its built-in ones, by the
   * templates' names for them (`config.words`): the status labels
   * (availability.labels.own, only what the owner wrote in the visitor's
   * language) and the offline message in place of the "we are away" sentence.
   * With them the reply-time text, ready for a line of the widget's. Read
   * again with every fresh availability; the live preview does the same.
   *
   * `config.dir` and `config.intl` say how the language is written, for the
   * renderer; `config.point` is a pack language's decimal sign. A language that came in a pack brings the renderer's own words
   * too: they go under the owner's in `config.words`, and never into
   * `config.ownWords`, which is what the renderer's `t` puts before Core's
   * (a template and Core name different sentences by the same key).
   * `said`: the offline message stands on the surface already.
   */
  function ownWords(config, locale, said) {
    var own = ((config.availability || {}).labels || {}).own || {};
    var words = config.ownWords = {};
    var language = languageOf(locale);
    config.dir = language.dir;
    config.intl = language.intl;
    if (language.words) try { config.point = (0.5).toLocaleString(language.intl).charAt(1); } catch (_) {}
    else delete config.point;
    // The platform's "Powered by" text, only in the language's own script.
    var credit = config.poweredBy;
    if (language.words && credit && credit.text && scriptOf(credit.text) !== scriptOf(language.core.poweredBy)) {
      config.poweredBy = Object.assign({}, credit, { text: '' });
    }
    function put(text, keys) {
      text = typeof text === 'string' ? text.trim() : '';
      if (text) keys.split(' ').forEach(function (k) { words[k] = ownText(text, locale); });
    }
    // Nothing known about the team: no "online" of ours, the owner's label stays.
    put(own.online || ((config.availability || {}).unknown && I18n.t(locale, 'homeReplyUnknown')), 'online on availOnline');
    put(own.offline, 'off away awayEmail availOffline');
    if (!said) put(offlineMessageOf(config), 'awayT');
    config.words = words;
    if (language.words) {
      var registry = window.__gs_presentation_registry;
      var desc = registry && registry.resolve(config.templateId);
      config.words = Object.assign({}, language.words[String(desc && desc.globalKey).replace('__gs_presentation_', '')], words);
    }
    if (typeof config.replyTimeText === 'string') config.replyTimeText = ownText(config.replyTimeText.trim(), locale);
  }

  function aiFallbackName(t, senderType) {
    if (senderType !== 'ai' || (Presentation && Presentation.features)) return null;
    return t('wyAiAssistant') || null;
  }

  /**
   * A system row as one sentence in the visitor's language: the home card,
   * the conversation list, the toast, the screen reader, a quote of it.
   * The thread draws these rows itself (each renderer's pills and cards);
   * this is everything else. '' for a kind Core cannot write, so nothing
   * is shown rather than the server's English body. `t` and `locale` are
   * the caller's (two closures call it: the runtime's and the chat UI's).
   */
  function systemRowText(t, locale, kind, meta) {
    meta = meta && typeof meta === 'object' ? meta : {};
    // A transfer between operators is, from here, simply the next person
    // arriving: a join naming whoever now holds it, as every renderer draws it.
    if (kind === 'routing_agent_joined' || kind === 'conversation_transferred') {
      var name = String(meta.agent_name || meta.to_name || '').trim();
      // split/join, not replace(): a name holding `$&` or `$'` stays as typed.
      return name ? String(t('routingAgentJoined')).split('{name}').join(name) : t('routingAgentJoinedGeneric');
    }
    // Nobody of the team online, or everyone busy (the server's `reason`,
    // chatRouting.ts): two different waits, each said as it is.
    if (kind === 'routing_no_agent_available') return t('routingNoAgentAvailable');
    if (kind === 'routing_in_queue') return t(meta.reason === 'all_busy' ? 'routingAllBusy' : 'routingInQueue');
    if (kind === 'call_invitation') {
      var op = String(meta.operator_name || '').trim();
      return String(t('ciHeadline' + (meta.channel === 'video' ? 'Video' : 'Audio') + (op ? 'From' : ''))).split('{op}').join(op);
    }
    // The closed line, as the renderers word it: by its closer, or by nobody
    // (the system's close after a quiet period).
    if (kind === 'conversation_closed') {
      var by = String(meta.agent_name || '').trim();
      return by ? String(t('wyEndedBy')).split('{name}').join(by) : t('wyEnded');
    }
    if (kind === 'call_ended') {
      var dur = Math.max(0, Math.floor(Number(meta.duration_seconds) || 0));
      if (String(meta.end_reason || '') === 'failed' || dur <= 0) return t('csEndedNotConnected');
      var key = meta.ended_by === 'operator' ? 'csEndedByOperator'
        : meta.ended_by === 'visitor' ? 'csEndedByVisitor'
        : 'csEndedBySystem';
      return String(t(key)).split('{duration}').join(callDurationLabel(locale, dur));
    }
    return '';
  }

  /**
   * The way the widget's own sentences read. One with a name in it (an
   * invitation, a join) says so itself: read by its first letter, a Latin
   * name at the front would turn a Persian sentence around.
   */
  function widgetDir(ctx) { return languageOf(ctx.locale).dir; }

  /**
   * mm:ss (hh:mm:ss from an hour) in the locale's digits, as the row's own
   * time label reads (Persian digits in fa). Without Intl: plain digits.
   */
  function callDurationLabel(locale, seconds) {
    var nf = null;
    try {
      nf = new Intl.NumberFormat(languageOf(locale).intl, { minimumIntegerDigits: 2, useGrouping: false });
    } catch (_) { nf = null; }
    function two(n) {
      if (nf) { try { return nf.format(n); } catch (_) { /* plain digits below */ } }
      return n < 10 ? '0' + n : '' + n;
    }
    var hh = Math.floor(seconds / 3600);
    return (hh > 0 ? two(hh) + ':' : '') + two(Math.floor((seconds % 3600) / 60)) + ':' + two(seconds % 60);
  }

  /** What stands between the names of a list. */
  function listSeparator(locale) {
    return /^(fa|ar|ur)/i.test(locale || '') ? '، ' : /^(zh|ja)/i.test(locale || '') ? '、' : ', ';
  }

  /** A number in the visitor's digits. */
  function localNumber(ctx, n) {
    return /^fa/i.test(ctx.locale || '') ? String(n).replace(/\d/g, function (d) { return String.fromCharCode(0x6f0 + +d); }) : String(n);
  }

  /**
   * The measured reply time (`config.replyEstimate`, shared/replyEstimate.ts
   * `replyEstimateFor`): the chosen department's minutes, where it has its
   * own, else the workspace's. '' with nothing measured (a department's 0
   * included): no time is promised then (owner, 2026-12-25).
   */
  function replyEstimateText(ctx, t) {
    var est = ctx.config.replyEstimate;
    if (!est) return '';
    var dep = ctx.departments && ctx.departments.getSelectedId && ctx.departments.getSelectedId();
    var own = est.departments || {};
    var n = dep && Object.prototype.hasOwnProperty.call(own, dep) ? own[dep] : est.minutes;
    if (!(n > 0)) return '';
    if (n >= 60) return t('homeReplyEstimateHour');
    return t('homeReplyEstimate').split('{n}').join(localNumber(ctx, n));
  }

  /**
   * What stands for a reply time while the team is online, by the name the
   * renderers ask for it (`homeReplyFast`): the measured one, else ''; the
   * renderer then says its online word alone. While nothing is known about the
   * team that word is `homeReplyUnknown` already (ownWords), so it is said here
   * only beside a label of the owner's.
   */
  function paceText(ctx, t) {
    var av = ctx.config.availability || {};
    return replyEstimateText(ctx, t) || (av.unknown && ((av.labels || {}).own || {}).online ? t('homeReplyUnknown') : '');
  }

  /**
   * "We reply from Monday 9:00 AM": when the team is back
   * (availability.next_open_at), '' without a time still to come. The weekday
   * past today, the date past a week; Persian in Tehran time, unless the
   * edition's hints say otherwise, any other language in the visitor's.
   */
  function backText(ctx, t) {
    var config = ctx.config;
    var at = new Date((config.availability || {}).next_open_at || NaN);
    if (!(at > Date.now())) return '';
    var fa = /^fa/i.test(ctx.locale || '');
    var gregorian = config.calendar === 'gregorian';
    var zone = !fa ? undefined : gregorian ? config.timeZone || undefined : 'Asia/Tehran';
    function say(date, opts, tag) { opts.timeZone = zone; return new Intl.DateTimeFormat(tag, opts).format(date); }
    function dayOf(date) { return say(date, { year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-CA'); }
    try {
      var opts = { hour: 'numeric', minute: '2-digit' };
      if (at - Date.now() > 6 * 864e5) { opts.day = 'numeric'; opts.month = 'long'; }
      else if (dayOf(at) !== dayOf(new Date())) opts.weekday = 'long';
      return t('homeReplyFrom').split('{time}').join(say(at, opts, fa ? 'fa-IR-u-ca-' + (gregorian ? 'gregory' : 'persian') : config.intl));
    } catch (_) { return ''; }
  }

  function resolvePresentation(ctx, t) {
    var registry = window.__gs_presentation_registry;
    var desc = registry && typeof registry.resolve === 'function'
      ? registry.resolve(ctx.config && ctx.config.templateId)
      : null;
    var mod = desc ? window[desc.globalKey] : null;
    if (!mod || typeof mod.create !== 'function') return null;
    ownWords(ctx.config, ctx.locale);
    // (t1 and t2 write the return time themselves.)
    var saysBack = desc.globalKey === '__gs_presentation_default';
    return mod.create({
      t: function (key) {
        return ctx.config.ownWords[key] || (key === 'homeReplyFast' ? paceText(ctx, t)
          : (key === 'homeReplySlow' && saysBack && backText(ctx, t)) || t(key));
      },
      escapeHtml: Util.escapeHtml,
      // Linking is Core's call, not a template's: the scheme allow-list and
      // the escaping are security, and every presentation has to inherit
      // them rather than reimplement them.
      linkifyHtml: Util.linkifyHtml,
      linkLabel: t('msgOpenLink'),
      config: ctx.config,
      locale: ctx.locale,
      primaryColor: ctx.primaryColor,
      // What this Core can serve, so a renderer never draws a control nobody
      // answers. `kbNeutral`: the article vote accepts 'neutral' (until the
      // database allows it, such a vote is refused like any failed vote).
      // `csat`: the rating after a chat (Core's, `view.csat`; its transcript
      // link runtime-late.js's); `chatMenu`: the chat's menu;
      // `reactions`, `prechatSteps`, `awayThread`, `queuePosition`: a
      // message's reactions, the pre-chat one question at a time, the
      // message left while the team is away and the place in the queue
      // (runtime-late.js, with the routes they call). `orderCard`,
      // `instantAnswers`, `emojiSearch`, `dlProgress`, `kbAuthor`: an AI
      // answer's order card, help articles while the first message is
      // written, the emoji picker's search, a download's progress and an
      // article's author (runtime-late.js; the author's `meta=1`, runtime-ext.js).
      capabilities: { kbNeutral: true, csat: true, reactions: true, orderCard: true, prechatSteps: true, instantAnswers: true, chatMenu: true, awayThread: true, queuePosition: true, emojiSearch: true, dlProgress: true, kbAuthor: true },
    });
  }

  /**
   * The presentation of a widget whose visitor may change its language: an
   * object with the renderer's own surfaces, each answered by the instance
   * made for the language in use. Core and its modules keep (and wrap) this
   * one; `swap(next)` puts another instance behind it, with the template
   * extras the last one took.
   */
  function switchable(first) {
    var now = first;
    var taken = [];
    function through(of, get) {
      var out = {};
      Object.keys(of).forEach(function (k) {
        out[k] = typeof of[k] === 'function' ? function () { return get()[k].apply(null, arguments); } : of[k];
      });
      return out;
    }
    var face = through(first, function () { return now; });
    if (first.format) face.format = through(first.format, function () { return now.format; });
    if (first.extend) face.extend = function (mod, dry) {
      var r = now.extend(mod, dry);
      if (r && !dry && taken.indexOf(mod) < 0) taken.push(mod);
      return r;
    };
    return {
      face: face,
      swap: function (next) {
        taken.forEach(function (mod) { next.extend(mod); });
        now = next;
      },
    };
  }

  /** `html` as a tree out of the page. */
  function treeOf(html) {
    var box = document.createElement('div');
    box.innerHTML = html;
    return box;
  }
  function everyIn(root) { return Array.prototype.slice.call(root.querySelectorAll('*')); }
  /** Do two trees (their elements in order) hold the same elements? */
  function sameShape(a, b) {
    return a.length === b.length && a.every(function (el, i) {
      return el.tagName === b[i].tagName && el.children.length === b[i].children.length;
    });
  }
  /**
   * The words of a markup already on screen, in another language: `live` its
   * elements as they were made, `was` and `next` the same markup fresh in the
   * old and in the new language (sameShape). Only what differs between the
   * two is written, and only where the page still says the old one: what
   * Core, a module or the visitor put there since stays theirs.
   */
  function relabel(live, was, next) {
    live.forEach(function (el, i) {
      var a = was[i];
      var b = next[i];
      var names = {};
      [a, b].forEach(function (x) { Array.prototype.forEach.call(x.attributes, function (at) { names[at.name] = 1; }); });
      Object.keys(names).forEach(function (n) {
        var old = a.getAttribute(n);
        var to = b.getAttribute(n);
        if (old === to || el.getAttribute(n) !== old) return;
        if (to === null) el.removeAttribute(n); else el.setAttribute(n, to);
      });
      if (a.childNodes.length === b.childNodes.length && el.childNodes.length === a.childNodes.length) {
        Array.prototype.forEach.call(a.childNodes, function (node, j) {
          var there = el.childNodes[j];
          var to = b.childNodes[j];
          if (node.nodeType === 3 && to.nodeType === 3 && there.nodeType === 3 && there.nodeValue === node.nodeValue && to.nodeValue !== node.nodeValue) there.nodeValue = to.nodeValue;
        });
      } else if (!a.children.length && el.textContent === a.textContent) el.textContent = b.textContent;
    });
  }

  // ════════════════════════════════════════════════════════════════════
  // Util
  // ════════════════════════════════════════════════════════════════════
  var Util = {
    /**
     * Safe for element content AND for quoted attribute values.
     *
     * The output is placed inside `"…"` attributes throughout the templates
     * (title, alt, src, data-*), so quotes must be escaped too — the old
     * textContent→innerHTML trick left `"` and `'` intact, which let a
     * visitor/operator-supplied value break out of the attribute.
     */
    escapeHtml: function (text) {
      return (text == null ? '' : String(text)).replace(/[&<>"']/g, function (c) {
        return c === '&' ? '&amp;'
          : c === '<' ? '&lt;'
          : c === '>' ? '&gt;'
          : c === '"' ? '&quot;'
          : '&#39;';
      });
    },
    /**
     * `null` for anything that is not an ordinary web link.
     *
     * The scheme check is the security boundary: message bodies can carry an
     * operator's or a model's text, and `javascript:`/`data:` must never
     * become an href. `new URL()` also normalizes the value, so what ends up
     * in the attribute is the parser's output, not the raw substring.
     */
    safeHttpUrl: function (raw) {
      var s = String(raw == null ? '' : raw).trim();
      if (!s) return null;
      if (/^www\./i.test(s)) s = 'https://' + s;
      var u;
      try { u = new URL(s); } catch (_) { return null; }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return u.href;
    },

    /**
     * The exact destination, in a form a person can actually read.
     *
     * A Persian product URL reaches the widget percent-encoded, because that
     * is the only form that survives HTTP:
     *
     *   https://shop.example/product/%d8%a7%d8%b3%d9%be%db%8c%da%a9%d8%b1-…/
     *
     * This is what the link's `title` shows, so a visitor who wants to check
     * where a button goes sees «shop.example/product/اسپیکر-بلوتوثی-رزونانس»
     * rather than a line of escapes. The scheme is dropped and the host kept:
     * where it goes is the part that matters.
     */
    readableUrl: function (href) {
      var u;
      try { u = new URL(String(href == null ? '' : href)); } catch (_) { return String(href == null ? '' : href); }
      var decode = function (v) {
        try { return decodeURIComponent(v); } catch (_) { return v; }
      };
      return u.host.replace(/^www\./i, '')
        + decode(u.pathname || '').replace(/\/+$/, '')
        + decode(u.search || '')
        + decode(u.hash || '');
    },

    /**
     * Escaped message text with its web links turned into anchors.
     *
     * Message bodies used to be rendered with `escapeHtml` alone, so a link
     * the assistant sent — the product URL that answers "قیمت اسپیکر چنده؟" —
     * arrived as dead text the visitor had to select and copy by hand.
     *
     * EVERY branch escapes. The only markup this produces is an anchor whose
     * href already passed `safeHttpUrl`, so a message can never inject HTML
     * or a script URL no matter who wrote it.
     */
    linkifyHtml: function (text, label) {
      var src = text == null ? '' : String(text);
      if (!src) return '';
      // The address is never printed. A product URL is long, percent-encoded
      // and unreadable — and worse, a model asked to repeat one retypes it
      // and gets it wrong, so what was printed was not even a working
      // address. The button says what it does; `title` carries the real
      // destination for anyone who wants to check it.
      var linkText = label ? String(label) : 'Open link';
      if (src.indexOf('http') === -1 && src.indexOf('www.') === -1) return Util.escapeHtml(src);
      var pattern = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
      var out = '';
      var cursor = 0;
      var match;
      while ((match = pattern.exec(src)) !== null) {
        var raw = match[0];
        // Sentence punctuation that happens to follow a URL is not part of
        // it. A closing bracket only counts as punctuation when the URL has
        // no opening one, so a genuine …/foo_(bar) link stays whole.
        var candidate = raw.replace(/[.,;:!?؟،؛"'»\]]+$/, '');
        if (candidate.indexOf('(') === -1) candidate = candidate.replace(/\)+$/, '');
        var href = Util.safeHttpUrl(candidate);
        out += Util.escapeHtml(src.slice(cursor, match.index));
        if (href) {
          out += '<a class="msg-link" href="' + Util.escapeHtml(href) + '"' +
            ' target="_blank" rel="noopener noreferrer nofollow" dir="auto"' +
            ' title="' + Util.escapeHtml(Util.readableUrl(href)) + '">' +
            Util.escapeHtml(linkText) + '</a>';
          out += Util.escapeHtml(raw.slice(candidate.length));
        } else {
          out += Util.escapeHtml(raw);
        }
        cursor = match.index + raw.length;
      }
      return out + Util.escapeHtml(src.slice(cursor));
    },
    // The server's rule (zod's `.email()`, as POST /identity/prechat and
    // /offline-messages check it): an address the widget lets through is one
    // the server keeps, so no form is refused with nothing said.
    isValidEmail: function (v) {
      if (!v) return false;
      return /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-\.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9\-]*\.)+[A-Z]{2,}$/i.test(String(v).trim());
    },
    /**
     * A number in ASCII, whatever keyboard typed it: Persian, Arabic-Indic,
     * Devanagari and full-width digits, and the signs a Japanese one writes
     * between them (shared/asciiDigits.ts; runtime-form.js and runtime-late.js
     * have their own).
     */
    asciiDigits: function (v) {
      return String(v == null ? '' : v).replace(/[۰-۹٠-٩\u0966-\u096f\uff08\uff09\uff0b\uff0d\uff0e\uff10-\uff19\u2212\u30fc]/g, function (c) {
        c = c.charCodeAt(0);
        return c > 0xff00 ? String.fromCharCode(c - 0xfee0) : c > 0x2000 ? '-' : String((c > 0x960 ? c - 6 : c) & 15);
      });
    },
    /** A UUID, on a page without https too (crypto.randomUUID needs it). */
    uuid: function () {
      var b = window.crypto.getRandomValues(new Uint8Array(16));
      b[6] = b[6] & 15 | 64;
      b[8] = b[8] & 63 | 128;
      return Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('')
        .replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
    },
    isValidPhone: function (v) {
      if (!v) return false;
      var s = Util.asciiDigits(v).trim().replace(/[\s\-().]/g, '');
      return /^\+?\d{6,20}$/.test(s);
    },
    /**
     * The loader's first-party hint `gs_active`: this browser has an open or
     * pending conversation here. The loader then boots the runtime silently
     * on the next page view (its unread badge, its live replies) and keeps a
     * `hide_widget` launcher. No identity in it; one day at most.
     */
    activeHint: function (on) {
      try {
        document.cookie = on ? 'gs_active=1; path=/; max-age=86400; SameSite=Lax' : 'gs_active=; path=/; max-age=0; SameSite=Lax';
      } catch (_) { /* a sandboxed page */ }
    },
    /**
     * The brand colour as a readable accent (WCAG 1.4.3, 4.5:1 for text on
     * it): on a light colour (luminance over 0.3) dark ink, as it is; on any
     * other, white ink, the colour darkened (each channel ×0.97) until
     * white reaches 4.5:1. null for a value that is no #rgb / #rrggbb.
     * Core puts it on the shell as `--gs-primary-aa` / `--gs-on-primary`
     * (template-agnostic; `default` and `intl` wear them).
     */
    readableAccent: function (hex) {
      var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
      if (!m) return null;
      var h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
      var rgb = [0, 2, 4].map(function (i) { return parseInt(h.substr(i, 2), 16); });
      function lum(c) {
        var v = c.map(function (x) { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
        return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
      }
      if (lum(rgb) > 0.3) return { bg: '#' + h.toLowerCase(), ink: '#1c2024' };
      while (lum(rgb) > 0.175) rgb = rgb.map(function (x) { return Math.floor(x * 0.97); });
      return { bg: '#' + rgb.map(function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join(''), ink: '#ffffff' };
    },
    debug: false,
    log: function () {
      if (!Util.debug) return;
      var args = Array.prototype.slice.call(arguments);
      args.unshift('[Widget Runtime]');
      try { console.info.apply(console, args); } catch (_) {}
    },
    warn: function () {
      if (!Util.debug) return;
      var args = Array.prototype.slice.call(arguments);
      args.unshift('[Widget Runtime]');
      try { console.warn.apply(console, args); } catch (_) {}
    },
  };

  // ════════════════════════════════════════════════════════════════════
  // Phase 6C — Effective realtime policy snapshot.
  //
  // The loader stashes the latest snapshot at `window.__gs_policy` from
  // every handshake response (bootstrap / session refresh). The runtime
  // additionally updates it from /api/realtime/connect.
  //
  // Hot paths (typing emit, reconnect scheduling) read SYNCHRONOUSLY from
  // here. Safe defaults are returned when the field is missing or stale.
  // No hard dependency on the field being present — older servers and
  // older loaders simply yield the safe default.
  // ════════════════════════════════════════════════════════════════════
  var Policy = {
    get: function () {
      try {
        var p = (typeof window !== 'undefined') ? window.__gs_policy : null;
        return (p && typeof p === 'object') ? p : {};
      } catch (_) { return {}; }
    },
    set: function (p) {
      if (!p || typeof p !== 'object') return;
      try { if (typeof window !== 'undefined') window.__gs_policy = p; } catch (_) {}
    },
    typingSuppressed: function () { return !!Policy.get().typing_suppressed; },
    forcePolling: function () { return !!Policy.get().force_polling; },
    degraded: function () {
      var p = Policy.get();
      return !!(p.degraded_mode || p.force_polling);
    },
    backoffMultiplier: function () {
      var m = Number(Policy.get().reconnect_backoff_multiplier);
      if (!isFinite(m) || m < 1) return 1;
      if (m > 10) return 10; // hard ceiling — no runaway delays
      return m;
    },
  };
  // Expose for in-file access from nested closures (driver factories etc.).
  __gs_runtime.Policy = Policy;
  // Link rendering is part of Core's published presentation contract — every
  // template receives `linkifyHtml` in its env — so it is mirrored here for
  // the same reason Policy is: reachable without holding the instance
  // closure, and testable as the contract rather than as an implementation
  // detail of one template.
  __gs_runtime.escapeHtml = function (text) { return Util.escapeHtml(text); };
  __gs_runtime.linkifyHtml = function (text, label) { return Util.linkifyHtml(text, label); };
  __gs_runtime.readableUrl = function (href) { return Util.readableUrl(href); };
  __gs_runtime.safeHttpUrl = function (raw) { return Util.safeHttpUrl(raw); };

  // ════════════════════════════════════════════════════════════════════
  // TokenManager — long-lived widget session resilience
  //
  // Strategy: proactive refresh ~60s before expiry + reactive single-retry
  // when a request fails with 401/403/TOKEN_EXPIRED. Bounded retries; no
  // infinite loops. Refresh failures degrade gracefully and pause the
  // refresh timer until the next page load or successful manual recovery.
  //
  // Security model is unchanged:
  //   - we only call the existing /api/widget/session/refresh endpoint
  //   - refresh requires the (possibly recently-expired) current token
  //   - origin enforcement on the server side is untouched
  // ════════════════════════════════════════════════════════════════════
  function createTokenManager(initialToken, apiBase, opts) {
    opts = opts || {};
    var token = initialToken || '';
    var refreshTimer = null;
    var inflight = null;
    var consecutiveFailures = 0;
    var maxFailures = 3;
    var disabled = false;
    var listeners = [];

    function get() { return token; }

    function adopt(newToken) {
      if (!newToken || newToken === token) return token;
      token = newToken;
      disabled = false;
      consecutiveFailures = 0;
      scheduleProactiveRefresh(true);
      notify();
      return token;
    }

    function onChange(fn) { listeners.push(fn); return function () {
      var i = listeners.indexOf(fn); if (i !== -1) listeners.splice(i, 1);
    }; }

    function notify() {
      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](token); } catch (e) { Util.warn('token listener err', e); }
      }
    }

    /**
     * Decode the exp and iat claims of an HMAC session token: `exp` and its
     * whole lifetime `life`, in ms (0: not said). We only read the
     * payload — the server is the only authority on validity.
     * Token format: wss_<base64url(payload)>.<base64url(sig)>
     */
    function readExpiry(t) {
      var none = { exp: 0, life: 0 };
      try {
        if (!t || typeof t !== 'string' || t.indexOf('wss_') !== 0) return none;
        var raw = t.slice(4);
        var dot = raw.lastIndexOf('.');
        if (dot < 1) return none;
        var b64 = raw.slice(0, dot).replace(/-/g, '+').replace(/_/g, '/');
        // pad
        while (b64.length % 4) b64 += '=';
        var json = JSON.parse(atob(b64));
        if (!json || typeof json.exp !== 'number') return none;
        return { exp: json.exp * 1000, life: json.iat < json.exp ? (json.exp - json.iat) * 1000 : 0 };
      } catch (_) { return none; }
    }

    /**
     * Refresh 60s before the token ends. One that `justCame` has its whole
     * lifetime ahead, whatever this device's clock says (a clock that runs
     * ahead of the server's would call every new one over); one of unknown
     * age is measured on that clock, within its lifetime.
     */
    function scheduleProactiveRefresh(justCame) {
      if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
      if (disabled || !token || !apiBase) return;
      var read = readExpiry(token);
      if (!read.exp) return; // unknown TTL — rely on reactive refresh only
      // On the server's clock, which the bus keeps: a device's own may be wrong.
      var bus = sessionBus();
      var left = read.exp - (bus && bus.now ? bus.now() : Date.now());
      if (read.life) left = justCame ? read.life : Math.min(left, read.life);
      var delay = Math.max(justCame ? 30_000 : 5_000, left - 60_000);
      refreshTimer = setTimeout(function () { refresh().catch(function () {}); }, delay);
    }

    /**
     * The canonical session manager installed by the loader on the shared
     * token bus (window.__gs_token). When present it OWNS the network side
     * of refresh/recovery for the whole page, so the runtime never opens a
     * second, competing refresh engine. Absent (runtime loaded standalone,
     * or unit tests) we fall back to a local single-flight fetch.
     */
    function sessionBus() {
      try {
        var b = (typeof window !== 'undefined') ? window.__gs_token : null;
        return (b && b.__canonicalSession) ? b : null;
      } catch (_) { return null; }
    }

    /** One network refresh attempt → resolves with the new token. */
    function performRefresh() {
      var bus = sessionBus();
      if (bus && bus.refresh) {
        return bus.refresh().then(function (t) {
          if (!t) throw new Error('refresh_failed');
          return t;
        });
      }
      if (!token || !apiBase) return Promise.reject(new Error('no_token_or_api'));
      return fetch(apiBase + '/api/widget/session/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-Widget-Token': token },
      })
        .then(function (r) {
          if (!r.ok) throw new Error('refresh_http_' + r.status);
          return r.json();
        })
        .then(function (data) {
          if (!data || !data.session_token) throw new Error('refresh_no_token');
          return data.session_token;
        });
    }

    /**
     * Bounded last-resort recovery: ask the canonical session manager to
     * re-establish the session (refresh, else re-bootstrap with the HttpOnly
     * visitor cookie so the visitor identity is preserved). Used instead of
     * permanently disabling the manager after repeated refresh failures —
     * a visitor must never be stuck until a full page reload.
     */
    function recoverSession(hard) {
      var bus = sessionBus();
      if (!bus || !bus.recover) return Promise.resolve(null);
      return bus.recover(hard ? { discardToken: true } : undefined).then(function (t) {
        if (!t) return null;
        adopt(t);
        return t;
      }, function () { return null; });
    }


    /**
     * Refresh the session token. Single-flight: concurrent calls await the
     * same in-flight promise. Returns the new token (or rejects).
     */
    function refresh() {
      if (disabled) return Promise.reject(new Error('token_refresh_disabled'));
      if (inflight) return inflight;
      inflight = performRefresh()
        .then(function (newToken) {
          token = newToken;
          consecutiveFailures = 0;
          Util.log('[token] refreshed');
          notify();
          scheduleProactiveRefresh(true);
          return token;
        })
        .catch(function (err) {
          consecutiveFailures += 1;
          if (consecutiveFailures >= maxFailures) {
            // Do NOT go permanently dark. Hand over to the canonical
            // recovery path exactly once; only if that also fails do we
            // pause the proactive timer (a later wake/realtime auth event
            // revives it).
            return recoverSession().then(function (t) {
              if (t) {
                consecutiveFailures = 0;
                return t;
              }
              disabled = true;
              Util.warn('[token] refresh paused after', consecutiveFailures, 'failures');
              throw err;
            });
          }
          // Back off and retry later for transient failures.
          if (refreshTimer) clearTimeout(refreshTimer);
          refreshTimer = setTimeout(function () { refresh().catch(function () {}); },
            Math.min(60_000, 5_000 * Math.pow(2, consecutiveFailures - 1)));
          throw err;
        })
        .then(function (t) { inflight = null; return t; }, function (e) { inflight = null; throw e; });
      return inflight;
    }

    /**
     * Public recovery entry point used by the realtime driver and the wake
     * handler: refresh if possible, otherwise a bounded re-bootstrap.
     * Always resolves (never rejects) with the current token or null.
     */
    function recover(opts) {
      if (disabled) {
        disabled = false;
        consecutiveFailures = 0;
      }
      // Hard recovery: the current credential can never work for this origin
      // (ORIGIN_MISMATCH) or is past every refresh window. Refreshing it is
      // pointless AND wrong — discard it and mint a fresh origin-bound token.
      if (opts && opts.discardToken) {
        token = '';
        notify();
        return recoverSession(true);
      }
      return refresh().then(function (t) { return t; }, function () { return recoverSession(false); });
    }


    /**
     * Fetch wrapper that injects the current token and retries ONCE on
     * 401/403/TOKEN_EXPIRED with a freshly refreshed token. Caps loops.
     */
    function fetchWith(url, init) {
      init = init || {};
      // Per-call ceiling: one credential recovery attempt per request, so a
      // server that keeps rejecting a fresh token cannot produce a retry loop.
      var recoveryRetries = 0;
      var MAX_RECOVERY_RETRIES = 1;
      function doFetch(t) {
        var headers = {};
        var src = init.headers || {};
        // Copy headers without mutating caller-owned object.
        if (src.forEach) src.forEach(function (v, k) { headers[k] = v; });
        else for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) headers[k] = src[k];
        if (t) headers['X-Widget-Token'] = t;
        // The visitor credential the loader holds when this browser drops
        // the dvsid cookie (loader.js vh; server visitorIdentity.ts).
        try { if (window.__gs_token.vc) headers['X-Widget-Visitor'] = window.__gs_token.vc; } catch (_) {}
        var next = {};
        for (var k2 in init) if (Object.prototype.hasOwnProperty.call(init, k2)) next[k2] = init[k2];
        next.headers = headers;
        if (next.credentials == null) next.credentials = 'include';
        return fetch(url, next);
      }
      return doFetch(token).then(function (r) {
        if (r.status !== 401 && r.status !== 403) return r;
        // Try to detect token-related failure codes before refreshing.
        // Some 403s (origin/workspace mismatch) cannot be recovered by refresh.
        // `recover()` (not `refresh()`) is used so a token expired beyond the
        // server's grace window re-bootstraps instead of stranding the caller.
        function retryAfterRecovery(hard) {
          if (recoveryRetries >= MAX_RECOVERY_RETRIES) return Promise.resolve(r);
          recoveryRetries += 1;
          return recover(hard ? { discardToken: true } : undefined).then(function (newT) {
            return newT ? doFetch(newT) : r;
          }, function () { return r; });
        }
        return r.clone().json().then(function (body) {
          var code = body && body.code;
          // ORIGIN_MISMATCH: the token was minted for a DIFFERENT origin (the
          // snippet moved domain, or a cached token survived a host change).
          // It is recoverable, but only by discarding it and bootstrapping
          // from the CURRENT origin — never by migrating it across origins.
          var hard = code === 'ORIGIN_MISMATCH' || code === 'expired_beyond_grace';
          var refreshable = hard || code === 'TOKEN_EXPIRED' || code === 'INVALID_TOKEN' || code === 'MISSING_TOKEN' || !code;
          if (!refreshable) return r;
          return retryAfterRecovery(hard);
        }, function () {
          // Body wasn't JSON — best-effort retry once.
          return retryAfterRecovery(false);
        });
      });

    }

    function destroy() {
      if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
      listeners.length = 0;
      disabled = true;
    }

    /**
     * Revive a disabled TokenManager. Called when the page becomes visible
     * again after a long sleep — the token may have failed all refresh
     * attempts in the background, but the HttpOnly `dvsid` cookie is still
     * valid, so we should give it another shot before staying stuck on
     * "Connecting…" forever.
     */
    function revive(newToken) {
      disabled = false;
      consecutiveFailures = 0;
      if (newToken) token = newToken;
      scheduleProactiveRefresh(!!newToken);
      // Best-effort: canonical recovery now (refresh, else bounded
      // re-bootstrap) to confirm we're back online.
      recover().catch(function () { /* swallowed — caller decides next steps */ });
    }

    // Kick off proactive timer immediately.
    scheduleProactiveRefresh();

    return {
      adopt: adopt,
      get: get,
      onChange: onChange,
      refresh: refresh,
      recover: recover,
      fetchWith: fetchWith,
      destroy: destroy,
      revive: revive,
      isDisabled: function () { return disabled; },
    };

  }

  // ════════════════════════════════════════════════════════════════════
  // createStore — tiny domain store with pub/sub
  //   store.get()              → current state
  //   store.set(partial|fn)    → merge update + notify
  //   store.subscribe(listener)→ unsubscribe()
  // ════════════════════════════════════════════════════════════════════
  function createStore(initial) {
    var state = initial || {};
    var listeners = [];
    function get() { return state; }
    function set(update) {
      var next = typeof update === 'function' ? update(state) : update;
      if (!next) return;
      var changed = false;
      for (var k in next) {
        if (Object.prototype.hasOwnProperty.call(next, k) && state[k] !== next[k]) {
          state[k] = next[k];
          changed = true;
        }
      }
      if (!changed) return;
      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](state); } catch (e) { Util.warn('store listener err', e); }
      }
    }
    function subscribe(fn) {
      listeners.push(fn);
      return function () {
        var idx = listeners.indexOf(fn);
        if (idx !== -1) listeners.splice(idx, 1);
      };
    }
    return { get: get, set: set, subscribe: subscribe };
  }

  // ════════════════════════════════════════════════════════════════════
  // LifecycleFSM — Phase 2 deterministic widget lifecycle
  //
  // Single source of truth for the widget's connection/session lifecycle.
  // The transport/identity/UI layers ASK the FSM what to render and TELL
  // the FSM about events — they never fabricate transitions on their own.
  //
  // States (intentionally distinct, do NOT collapse):
  //   bootstrapping       — initial load, identity not yet resolved
  //   restoring_session   — identity resolved, history fetch in flight
  //   connecting          — first transport connect attempt
  //   subscribing         — connected, awaiting per-conversation subscribe
  //   connected           — realtime healthy + (no cid) or (cid subscribed)
  //   degraded            — primary realtime failed, polling fallback active
  //   reconnecting        — transient transport drop, retry in flight
  //   waking              — wake from page-visibility/BFCache, full recovery
  //   offline             — browser navigator.onLine === false
  //   unavailable         — server says widget disabled / business hours
  //   auth_expired        — session token cannot be refreshed (cookie dead)
  //   failed              — terminal: bootstrap permanently failed
  //   idle                — manually disconnected (panel destroyed)
  //
  // Allowed transitions are EXPLICIT in TRANSITIONS below. Any disallowed
  // transition is logged (debug only) and ignored — the FSM never silently
  // drifts into an inconsistent state.
  // ════════════════════════════════════════════════════════════════════
  function createLifecycleFSM() {
    var TRANSITIONS = {
      bootstrapping:     ['restoring_session', 'unavailable', 'auth_expired', 'failed', 'idle'],
      restoring_session: ['connecting', 'unavailable', 'failed', 'idle'],
      connecting:        ['subscribing', 'connected', 'degraded', 'reconnecting', 'offline', 'unavailable', 'auth_expired', 'failed', 'idle'],
      subscribing:       ['connected', 'degraded', 'reconnecting', 'offline', 'auth_expired', 'idle'],
      connected:         ['subscribing', 'reconnecting', 'degraded', 'offline', 'waking', 'auth_expired', 'idle'],
      degraded:          ['connecting', 'reconnecting', 'connected', 'offline', 'waking', 'auth_expired', 'idle'],
      reconnecting:      ['connecting', 'subscribing', 'connected', 'degraded', 'offline', 'waking', 'auth_expired', 'failed', 'idle'],
      waking:            ['restoring_session', 'connecting', 'reconnecting', 'subscribing', 'connected', 'degraded', 'offline', 'auth_expired', 'failed', 'idle'],
      offline:           ['waking', 'reconnecting', 'connecting', 'idle'],
      unavailable:       ['waking', 'connecting', 'reconnecting', 'connected', 'idle'],
      auth_expired:      ['waking', 'restoring_session', 'idle'],
      failed:            ['waking', 'idle'],
      idle:              ['bootstrapping', 'waking'],
    };

    // States that map to "transport actively connected" — used by the
    // composer/banner to decide if sending is allowed.
    var SENDABLE = { connected: 1, degraded: 1 };
    // States considered "in-flight" — banner shows reconnecting/connecting.
    var BUSY = { bootstrapping: 1, restoring_session: 1, connecting: 1, subscribing: 1, reconnecting: 1, waking: 1 };

    var current = 'idle';
    var listeners = [];
    var history = [];   // last 20 transitions, debug only
    var activeConversationId = null;
    // Stable contract for UI: a single "connection_state" mapping for the
    // existing transportStore consumers (banner, composer). One mapping,
    // computed in one place.
    function toLegacy(state) {
      if (state === 'idle') return 'idle';
      if (state === 'offline') return 'offline';
      if (state === 'unavailable' || state === 'failed' || state === 'auth_expired') return 'offline';
      if (SENDABLE[state]) return 'online';
      return state === 'bootstrapping' || state === 'restoring_session' || state === 'connecting' || state === 'subscribing' || state === 'waking'
        ? 'connecting'
        : 'reconnecting';
    }

    function get() { return current; }

    function transition(next, meta) {
      if (next === current) return false;
      var allowed = TRANSITIONS[current] || [];
      if (allowed.indexOf(next) === -1) {
        Util.warn('[fsm] illegal transition', current, '→', next, meta || '');
        return false;
      }
      var prev = current;
      current = next;
      var entry = { at: Date.now(), from: prev, to: next, meta: meta || null };
      history.push(entry);
      if (history.length > 20) history.shift();
      Util.log('[fsm]', prev, '→', next, meta || '');
      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i]({ state: next, previous: prev, meta: meta }); }
        catch (e) { Util.warn('fsm listener err', e); }
      }
      return true;
    }

    return {
      get: get,
      transition: transition,
      legacyConnectionState: function () { return toLegacy(current); },
      isSendable: function () { return !!SENDABLE[current]; },
      isBusy: function () { return !!BUSY[current]; },
      isOffline: function () { return current === 'offline' || current === 'unavailable' || current === 'failed' || current === 'auth_expired'; },
      isDegraded: function () { return current === 'degraded'; },
      onChange: function (fn) {
        listeners.push(fn);
        return function () {
          var i = listeners.indexOf(fn); if (i !== -1) listeners.splice(i, 1);
        };
      },
      setConversation: function (cid) { activeConversationId = cid || null; },
      getConversation: function () { return activeConversationId; },
      history: function () { return history.slice(); },
    };
  }

  // ════════════════════════════════════════════════════════════════════
  // Lazy module loader (chat / kb / realtime resolver + drivers)
  // ════════════════════════════════════════════════════════════════════
  var ModuleLoader = (function () {
    var modules = {};
    var loading = {};
    return {
      modules: modules,
      /**
       * `fallbackUrl` (optional) is tried once when `url` fails: a page that
       * outlived a deploy asks for a content hash the new build no longer
       * has (404), and the canonical name still answers.
       */
      load: function (name, url, cb, fallbackUrl) {
        if (modules[name]) return cb(modules[name]);
        if (loading[name]) { loading[name].push(cb); return; }
        loading[name] = [cb];
        function settle(mod) {
          if (mod) modules[name] = mod;
          var cbs = loading[name] || [];
          delete loading[name];
          cbs.forEach(function (fn) { fn(mod || null); });
        }
        function inject(src, onError) {
          var script = document.createElement('script');
          script.src = src;
          script.async = true;
          script.onload = function () { settle(window['__gs_mod_' + name]); };
          script.onerror = onError;
          document.head.appendChild(script);
        }
        inject(url, function () {
          if (fallbackUrl && fallbackUrl !== url) {
            Util.warn('Module failed: ' + name + ' — retrying by its canonical name');
            inject(fallbackUrl, function () { Util.warn('Module failed: ' + name); settle(null); });
            return;
          }
          Util.warn('Module failed: ' + name);
          settle(null);
        });
      },
      /** Loads module `name` (source file `file`) for one widget instance. */
      loadFor: function (ctx, name, file, cb) {
        var src = moduleSources(ctx, name, file);
        this.load(name, src.url, cb, src.fallback);
      },
    };
  })();

  /**
   * Where a lazy module loads from. /config names each one by its
   * content-hashed URL (`config.modules[name]`; nginx and the CDN keep it a
   * year), so a browser downloads a module once per content, not once per
   * page view. The canonical name — what this runtime always loaded, served
   * no-store — is the fallback, and the only URL when the backend sends none
   * (a backend older than this runtime).
   */
  function moduleSources(ctx, name, file) {
    var config = (ctx && ctx.config) || {};
    // The build's version (the shipped loader's hash, from /config) first: it
    // changes with every deploy. `_loaderVersion` is the loader's own fixed
    // constant, kept only as the fallback for a backend that sends none.
    var canonical = ((ctx && ctx.assetBase) || '') + '/widget/' + file + '?v=' +
      encodeURIComponent(config.loaderVersion || config._loaderVersion || 'dev');
    var hashed = config.modules && typeof config.modules[name] === 'string' ? config.modules[name] : '';
    return hashed ? { url: hashed, fallback: canonical } : { url: canonical, fallback: null };
  }

  /** A file of the widget by its canonical name. */
  function plainAsset(ctx, file) {
    return ctx.assetBase + '/widget/' + file + '?v=' + encodeURIComponent(ctx.config.loaderVersion || ctx.config._loaderVersion || 'dev');
  }

  /**
   * A lazy module with its stylesheet (`attr` marks the link; without it the
   * module has none): load(cb) gives the module once both are in, null when either did not come
   * (the next call asks again). `styleUrl()`: the stylesheet by its content
   * hash, else it is asked for by its canonical name, as moduleSources does.
   */
  function lazyPart(ctx, name, attr, styleUrl) {
    var styled = !attr;
    var waits = null;
    return function (cb) {
      if (waits) { waits.push(cb); return; }
      waits = [cb];
      var mod = null, left = styled ? 1 : 2;
      function done() {
        if (--left) return;
        var all = waits;
        waits = null;
        all.forEach(function (fn) { fn(styled ? mod : null); });
      }
      if (!styled) {
        var canonical = plainAsset(ctx, 'runtime-' + name + '.css');
        var hashed = styleUrl();
        (function link(href, retry) {
          var el = document.createElement('link');
          el.rel = 'stylesheet';
          el.setAttribute(attr, name);
          el.onload = function () { styled = true; done(); };
          el.onerror = function () {
            if (el.parentNode) el.parentNode.removeChild(el);
            if (retry) link(retry); else done();
          };
          el.href = href;
          ctx.shell.shadowRoot.appendChild(el);
        })(hashed || canonical, hashed && canonical);
      }
      ModuleLoader.loadFor(ctx, name, 'runtime-' + name + '.js', function (m) {
        mod = m && m.v === 1 && typeof m.create === 'function' ? m : null;
        done();
      });
    };
  }

  // ════════════════════════════════════════════════════════════════════
  // ConvEpoch — the ONE canonical conversation epoch (P0-1)
  // ════════════════════════════════════════════════════════════════════
  //
  // `freshIntent` alone could not express "this async result belongs to a
  // conversation context that no longer exists". Every explicit change of
  // the active conversation context (start-new, open-existing, reset)
  // bumps a monotonic epoch. Async operations capture `ConvEpoch.get()`
  // at START and must drop their result when `ConvEpoch.valid(captured)`
  // is false at COMPLETION. That single rule makes intro responses,
  // history responses, send responses, polling adoption and realtime
  // frames all stale-safe without any of them knowing about each other.
  //
  // It is module-level (not per-instance) on purpose: the transport is
  // created long before the chat store exists, and the previous
  // `chatStore.get()` reference inside createTransport() was a dead
  // closure (ReferenceError, silently swallowed), so the transport-level
  // fresh-intent guards never actually ran.
  var ConvEpoch = (function () {
    var epoch = 1;
    var activeId = null;
    var fresh = false;
    var listeners = [];

    function notify() {
      var snap = { epoch: epoch, activeId: activeId, fresh: fresh };
      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](snap); } catch (_) {}
      }
    }

    return {
      /** Current epoch. Capture this before any async conversation work. */
      get: function () { return epoch; },
      /** True when `captured` is still the live conversation context. */
      valid: function (captured) { return captured === epoch; },
      activeId: function () { return activeId; },
      isFresh: function () { return fresh === true; },
      snapshot: function () { return { epoch: epoch, activeId: activeId, fresh: fresh }; },

      /**
       * Explicit active-context change. `reason` is diagnostic only.
       *   bump('start_new', { fresh: true })
       *   bump('open', { conversationId: cid })
       * Returns the NEW epoch.
       */
      bump: function (reason, opts) {
        opts = opts || {};
        epoch += 1;
        activeId = opts.conversationId || null;
        fresh = opts.fresh === true;
        notify();
        return epoch;
      },

      /**
       * A server-resolved id landing INSIDE the current epoch (the thread
       * we just asked to be created / the one we already selected). This is
       * not a context change, so it must NOT bump — bumping here would
       * invalidate the very operation that produced the id.
       */
      adopt: function (cid) {
        if (!cid) return;
        if (activeId === cid && fresh === false) return;
        activeId = cid;
        fresh = false;
        notify();
      },

      /**
       * Ownership test for an inbound frame (P0-4). Frames belonging to a
       * different conversation must never reach the active chat store —
       * they may still drive per-conversation unread counters.
       */
      ownsFrame: function (cid) {
        if (fresh && !activeId) return false; // fresh thread not created yet
        if (!activeId) return true;           // no active thread pinned yet
        if (!cid) return true;                // envelope carries no cid
        return String(cid) === String(activeId);
      },

      onChange: function (fn) {
        listeners.push(fn);
        return function () {
          var i = listeners.indexOf(fn);
          if (i !== -1) listeners.splice(i, 1);
        };
      },

      /** Test-only reset. */
      __reset: function () { epoch = 1; activeId = null; fresh = false; notify(); },
    };
  })();
  // P0-4 — the coordinator is INTERNAL. Publishing `bump/adopt/__reset` on
  // `window` would hand the embedding customer page mutable control over the
  // visitor's conversation context. It is exposed ONLY when the page has
  // explicitly opted into test instrumentation before the runtime loads
  // (`window.__GS_WIDGET_TEST_HOOKS__ = true`), which production embeds never do.
  try {
    if (typeof window !== 'undefined' && window.__GS_WIDGET_TEST_HOOKS__ === true) {
      window.__gs_conv_epoch = ConvEpoch;
    }
  } catch (_) {}


  /** Conversation id of an inbound message frame, whatever shape it has. */
  function frameConversationId(m) {
    if (!m) return null;
    return m.conversation_id || m.conversationId || null;
  }



  // ════════════════════════════════════════════════════════════════════
  // i18n
  //
  // Each language's block starts at its `// @locale <id>` line and the last
  // ends at `// @locale-end`: the build ships runtime-<id>.js, this file with
  // that language only (scripts/build/runtimeLocales.mjs), and /config names
  // the one the widget speaks. English stays the fallback of a key missing
  // in another language, so every language has every English key
  // (src/test/widget/runtimeLocales.test.ts).
  // ════════════════════════════════════════════════════════════════════
  var I18n = (function () {
    /** The pack of `locale` (packOf above), or null. */
    function packFor(locale) {
      var packs = typeof window !== 'undefined' && window.__gs_i18n;
      var pack = packs && Object.prototype.hasOwnProperty.call(packs, locale) ? packs[locale] : null;
      return pack && pack.core ? pack : null;
    }
    var dict = {
      // @locale en
      en: {
        chat: 'Chat', help: 'Help Center',
        closeWidget: 'Close',
        home: 'Home',
        homeGreeting: 'Hello 👋',
        homeWelcome: 'Welcome! How can we help you today?',
        homeTeamOnline: 'Our team is online right now',
        homeTeamOffline: "We're offline at the moment",
        homeStartChat: 'Start a conversation',
        homeLeaveMessage: 'Leave a message',
        homeReplyEstimate: 'Usually replies in about {n} minutes',
        homeReplyEstimateHour: 'Usually replies in about an hour',
        kbLoadError: 'We couldn\'t load the articles. Try again in a moment, or ask us in chat.',
        kbLoadErrorNoChat: 'We couldn\'t load the articles. Try again in a moment.',
        kbFound: 'Articles found: {n}',
        kbSearchError: 'The search didn\'t work. Please try again.',
        kbArticleGone: 'This article is no longer available.',
        queuePlace: 'Your place in the queue: {n}',
        queuePlaceWait: 'Your place in the queue: {n}, about {min} min',
        homeCardPlay: 'Play the video',
        newTab: 'opens in a new tab',
        homeReplySlow: "We'll reply here as soon as we're back",
        homeReplyFrom: 'We reply from {time}',
        homeReplyUnknown: 'Send us a message',
        homeHelpTitle: 'Find an answer',
        homeSeeAll: 'See all',
        voiceCall: 'Voice', videoCall: 'Video',
        typeMsg: 'Type a message...',
        reply: 'Quote', copy: 'Copy', you: 'You', wyAiAssistant: 'AI assistant', wyAiShort: 'AI',
        intro: "Send us a message and we'll answer you here.",
        name: 'Name', email: 'Email', phone: 'Phone number',
        continue: 'Continue', back: 'Back',
        prechatIntro: 'Before we start, please share a few details so we can stay in touch.',
        required: 'required',
        fieldRequired: 'Please fill in this field.',
        invalidEmail: 'Please enter a valid email address.',
        invalidPhone: 'Please enter a valid phone number.',
        formError: "Couldn't save your details. Please try again.",
        formRate: 'Too many attempts. Please wait a moment and try again.',
        formOffline: 'No connection. Check your internet and try again.',
        prechatTitle: 'Welcome 👋',
        prechatSubtitle: "Tell us a bit about you so we can help faster.",
        handoffPrechatSubtitle: 'So our team can help you faster, please complete your info below.',
        prechatOptional: 'optional',
        prechatNamePh: 'Your full name',
        prechatEmailPh: 'name@example.com',
        prechatPhonePh: '+1 555 123 4567',
        prechatPrivacy: 'We only use your details to reply to this conversation.',
        privacyPolicyLink: 'Privacy policy',
        privacyConsentLabel: 'I agree to my details being used for this conversation.',
        privacyConsentRequired: 'Please tick the box to continue.',
        searchKb: 'Search articles...',
        noArticles: 'No articles yet',
        loading: 'Loading…',
        kbCategories: 'Browse by category',
        kbAllArticles: 'Popular articles',
        kbBack: 'Back',
        kbOpenInBrowser: 'Open in browser',
        kbZeroResults: 'No articles match your search.',
        kbSwitchToChat: 'Start a chat instead',
        kbSearching: 'Searching…',
        offline: "You're offline. Messaging is paused until the connection is back.",
        reconnecting: 'Reconnecting…',
        connecting: 'Connecting…',
        connLimited: 'Connection is limited. Messaging still works.',
        // The composer while the connection is being made (writing stays
        // open), and when the chat itself is not available.
        connectingComposerTip: 'Connecting… You can write: your message is sent once connected.',
        chatUnavailableTip: 'Chat is not available right now',
        // Phase 5 — availability
        availOnline: "We're online",
        availAway: 'Replies may be slower',
        availOffline: "We're offline",
        availUnavailable: 'Live chat unavailable',
        offlineIntro: "We're not online right now. Leave us a message and we'll reply as soon as we can.",
        fallbackIntro: "Our team is offline. Share your details and a short message — we'll get back to you.",
        quotaFullIntro: "We can't start a new chat right now. Share your details and a short message — we'll get back to you.",
        fallbackMessageLabel: 'Message',
        fallbackSubmit: 'Send message',
        fallbackSent: "Thanks — we've got your message. The reply will appear here, in this chat.",
        fallbackSentTransitioning: "Thanks — we've got your message. We may be back sooner than expected; the reply will appear here, in this chat.",
        fallbackError: "Couldn't send right now. Please try again.",
        fallbackContactNeeded: 'Enter an email or a phone number.',
        offlineNotice: "We're offline right now. Please come back during our working hours.",
        qnaTitle: 'You might also want to ask',
        qnaMore: 'More questions',
        // Phase 6a — attachments
        attachFile: 'Attach file',
        uploading: 'Uploading…',
        readyToSend: 'Ready to send',
        uploadFailed: 'Upload failed',
        typeNotAllowed: 'File type not allowed',
        tooLarge: 'File is too large',
        tooLargeMax: 'File is too large (up to {size})',
        typeNotAllowedList: 'This file type is not allowed. Allowed: {types}',
        sizeB: 'B',
        sizeKB: 'KB',
        sizeMB: 'MB',
        selected: 'Selected',
        // Voice notes + emoji
        recordVoice: 'Record voice message',
        recording: 'Recording…',
        stopRecording: 'Stop recording',
        cancelRecording: 'Cancel',
        micDenied: 'Microphone access denied',
        micUnavailable: 'Voice messages are not supported in this browser',
        voiceNote: 'Voice message',
        emojiPicker: 'Emoji',
        talkToHuman: 'Talk to a human',
        chatUnavailable: 'Chat is currently unavailable',
        attachmentsDisabled: 'File attachments are not enabled',
        voiceNotesDisabled: 'Voice messages are not enabled',
        receivingFile: 'Receiving…',
        // Phase 6b — preview / file actions
        retry: 'Retry',
        // Polish pass — controls that previously fell back to hardcoded
        // English inside the presentation layer (send/close/cancel/remove)
        // or were never localized at all (launcher + unread announcements).
        send: 'Send',
        close: 'Close',
        cancel: 'Cancel',
        remove: 'Remove',
        wyUnread: 'Unread messages',
        newMessages: 'New messages',
        scrollToLatest: 'Scroll to latest message',
        download: 'Download',
        openFile: 'Open',
        playAudio: 'Play voice message',
        closePreview: 'Close preview',
        imageUnavailable: 'Image unavailable',
        // Phase 7 — message lifecycle
        msgSending: 'Sending…',
        msgSent: 'Sent',
        msgSeen: 'Seen',
        msgFailed: 'Not delivered',
        // Why a message was not sent (runtime chatUI sendFailure).
        msgFailOffline: 'Not sent yet: it goes once you are connected',
        msgFailRate: 'Too many messages at once: sending again in a moment',
        msgFailLong: 'Too long: at most 5,000 characters',
        msgFailClosed: 'Chat is not available right now',
        typingOperator: 'An operator is typing…',
        aiThinking: 'Thinking…',
        routingAgentJoined: '{name} joined the conversation',
        routingAgentJoinedSuffix: 'joined the conversation',
        routingAgentJoinedGeneric: 'A colleague joined the conversation',
        routingNoAgentAvailable: "Nobody from our team is online right now. Your message is saved and we'll reply here as soon as someone is back.",
        routingInQueue: 'Your message is in the support queue.',
        routingAllBusy: "Everyone on our team is busy right now. You're in the queue and we'll reply here as soon as someone is free.",
        // Phase 9 — Call invitation card (visitor side)
        ciJoinAudio: 'Join call',
        ciJoinVideo: 'Join video call',
        ciDecline: 'Decline',
        ciJoining: 'Joining…',
        ciDeclining: 'Declining…',
        ciOpeningCall: 'Opening call…',
        ciErrCallRuntime: 'Call service is starting. Please tap Join again.',
        ciErrJoin: 'Could not join the call. Please try again.',
        ciHeadlineAudio: 'You\u2019ve been invited to a voice call',
        ciHeadlineVideo: 'You\u2019ve been invited to a video call',
        ciHeadlineAudioFrom: '{op} invited you to a voice call',
        ciHeadlineVideoFrom: '{op} invited you to a video call',
        ciStateJoined: 'You joined the call',
        ciStateExpired: 'Invitation expired',
        ciStateCancelled: 'Operator cancelled the invitation',
        ciStateDeclined: 'You declined this call',
        ciTimeLeft: '{time} left',
        ciMinutes: '{m}m',
        ciMinutesSeconds: '{m}m {s}s',
        ciSeconds: '{s}s',
        ciExpiringSoon: 'Expiring soon',
        ciAriaCard: 'Call invitation',
        ciAriaJoinAudio: 'Join the audio call now',
        ciAriaJoinVideo: 'Join the video call now',
        ciAriaDecline: 'Decline this call invitation',
        ciBodyAudio: 'An operator is inviting you to a voice call.',
        ciBodyVideo: 'An operator is inviting you to a video call.',
        ciWaitMinutes: 'The operator will wait up to {m} minutes for you to join.',
        ciWaitOneMinute: 'The operator will wait up to one minute for you to join.',
        // Pass A — call-ended summary message
        csEndedByOperator: 'Call ended by operator · Duration {duration}',
        csEndedByVisitor: 'You ended the call · Duration {duration}',
        csEndedBySystem: 'Call ended · Duration {duration}',
        csEndedNotConnected: 'Call did not connect',
        // Pass 2 — In-panel call surface
        csConnecting: 'Connecting to the call\u2026',
        csReconnecting: 'Reconnecting\u2026',
        csInCall: 'In call',
        csEnded: 'Call ended',
        csMicMute: 'Mute',
        csMicUnmute: 'Unmute',
        csCamOn: 'Start camera',
        csCamOff: 'Stop camera',
        csHangup: 'End call',
        csClose: 'Close',
        csWaitingPeer: 'Waiting for the other side\u2026',
        csPeerLeft: 'Operator left the call.',
        csPeerMuted: 'Operator is muted',
        csPeerCamOff: 'The operator\u2019s camera is off',
        // Canonical engine error codes (mirrors server callErrorBody)
        csErrSdkMissing: 'Call service unavailable. Please refresh and try again.',
        csErrSdkLoad: 'Could not load the call service. Check your network and retry.',
        csErrConnect: 'Could not connect to the call. Please retry.',
        csErrTokenMint: 'Could not get a call token. Please retry.',
        csErrProviderNotReady: 'Call service is not ready. Please try again shortly.',
        csErrTurnMissing: 'Network configuration is missing. Please contact support.',
        csErrPermMic: 'Microphone access was blocked. Allow it in your browser settings.',
        csErrPermCam: 'Camera access was blocked. Allow it in your browser settings.',
        csErrInvitationExpired: 'This invitation has expired.',
        csErrInvitationJoined: 'This invitation was already used.',
        csErrAccessDenied: 'You do not have access to this call.',
        csErrOriginDenied: 'This site is not allowed to start a call.',
        csErrUnknown: 'Something went wrong. Please retry.',
        // Pass — Widget Call UX
        csAudioCall: 'Voice call',
        csVideoCall: 'Video call',
        csSwitchCamera: 'Switch camera',
        csCameraUnavailable: 'Camera unavailable',
        csBackToChat: 'Back to chat',
        csMinimize: 'Minimize call',
        csExpand: 'Back to the call',
        csDuration: 'Duration',
        csCallEnded: 'Call ended',
        // Misc fallbacks
        support: 'Support',
        operator: 'Operator',
        team: 'Team',
        // The department picker (several departments answer chats or calls).
        deptTitle: 'How can we help?',
        deptChat: 'Choose the department you would like to chat with',
        deptAudio: 'Choose the department you would like to call',
        deptVideo: 'Choose the department you would like to video call',
        deptGroup: 'Departments',
        deptOffline: 'Offline now',
        anonymous: 'Anonymous',
        poweredBy: 'Powered by',
        welcomeFallback: 'Hi there 👋\nHow can we help you today?',
        teamLabel: 'Support team',
        onlineLabel: 'online',
        // default template surfaces
        // One conversation per visitor: home's caption and history link, the
        // history's title, a past conversation's bar, the closed line.
        wyYourConversation: 'Your conversation',
        wyPastConversations: 'Previous conversations',
        wyPastClosed: 'This chat has ended and is read-only',
        wyCurrentChat: 'Current chat',
        wyEndedBy: '{name} ended the chat',
        wyEnded: 'Chat ended',
        wyNewConversation: 'New conversation',
        wyNoConversations: 'No conversations yet',
        wyNoPreview: 'No messages yet',
        wySentImage: 'You sent a photo',
        wySentAudio: 'You sent a voice message',
        wySentVideo: 'You sent a video',
        wySentFile: 'You sent a file',
        wyReceivedImage: 'You received a photo',
        wyReceivedAudio: 'You received a voice message',
        wyReceivedVideo: 'You received a video',
        wyReceivedFile: 'You received a file',
        wyLoading: 'Loading…',
        wyContinueLast: 'Continue last conversation',
        wyContinue: 'Continue conversation',
        wyArticles: 'Articles',
        wyMoreArticles: 'More articles',
        wyArticlesSuggest: 'Suggested articles',
        wyConnectOperator: 'Connect to an operator',
        wyPrecontactDesc: 'Tell us how to reach you and an operator will join the chat.',
        wyArticleHelpful: 'Was this article helpful?',
        wyHelpfulYes: 'Helpful',
        wyHelpfulNo: 'Not helpful',
        wyFeedbackThanks: 'Thanks for your feedback!',
        wyTalkToSupport: 'Chat with support',
        convJustNow: 'now',
        convLoadError: "Couldn't load conversations",
        convRetry: 'Retry',
        threadLoadError: "Couldn't load this conversation",
        // Label for a link inside a message. The address itself is never shown:
        // a product URL is long, percent-encoded and unreadable, and printing
        // it told the visitor nothing they could act on.
        msgOpenLink: 'Open link',
        dayToday: 'Today',
        dayYesterday: 'Yesterday',
        langTitle: 'Language',
        langChange: 'Change language',
        langChanged: 'Language changed',
        langFailed: 'The language could not be changed. Please try again.',

      },
      // @locale fa
      fa: {
        chat: 'گفتگو', help: 'مرکز راهنما',
        closeWidget: 'بستن',
        home: 'خانه',
        homeGreeting: 'سلام 👋',
        homeWelcome: 'خوش آمدید! چطور می‌توانیم کمکتان کنیم؟',
        homeTeamOnline: 'تیم ما هم‌اکنون آنلاین است',
        homeTeamOffline: 'در حال حاضر آفلاین هستیم',
        homeStartChat: 'شروع گفتگو',
        homeLeaveMessage: 'پیغام بگذارید',
        homeReplyEstimate: 'معمولاً در حدود {n} دقیقه پاسخ می‌دهیم',
        homeReplyEstimateHour: 'معمولاً در حدود یک ساعت پاسخ می‌دهیم',
        kbLoadError: 'مقاله‌ها بارگذاری نشد. کمی بعد دوباره امتحان کنید یا در گفتگو بپرسید.',
        kbLoadErrorNoChat: 'مقاله‌ها بارگذاری نشد. کمی بعد دوباره امتحان کنید.',
        kbFound: '{n} مقاله پیدا شد',
        kbSearchError: 'جستجو انجام نشد. دوباره امتحان کنید.',
        kbArticleGone: 'این مقاله دیگر در دسترس نیست.',
        queuePlace: 'نوبت شما در صف: {n}',
        queuePlaceWait: 'نوبت شما در صف: {n}، حدود {min} دقیقه',
        homeCardPlay: 'پخش ویدیو',
        newTab: 'در زبانه‌ی تازه باز می‌شود',
        homeReplySlow: 'به‌محض بازگشت، همین‌جا در گفتگو پاسخ می‌دهیم',
        homeReplyFrom: 'از {time} پاسخ می‌دهیم',
        homeReplyUnknown: 'پیام خود را بفرستید',
        homeHelpTitle: 'پاسخ خود را پیدا کنید',
        homeSeeAll: 'مشاهده همه',
        voiceCall: 'تماس صوتی', videoCall: 'تماس تصویری',
        typeMsg: 'پیام خود را بنویسید...',
        reply: 'نقل‌قول', copy: 'کپی', you: 'شما', wyAiAssistant: 'دستیار هوش مصنوعی', wyAiShort: 'هوش مصنوعی',
        intro: 'سوالی دارید؟ اینجا بنویسید.',
        name: 'نام', email: 'ایمیل', phone: 'شماره تلفن',
        continue: 'ادامه', back: 'بازگشت',
        prechatIntro: 'قبل از شروع، لطفاً اطلاعات تماس را وارد کنید تا بتوانیم در ارتباط باشیم.',
        required: 'الزامی',
        fieldRequired: 'لطفاً این فیلد را پر کنید.',
        invalidEmail: 'لطفاً یک ایمیل معتبر وارد کنید.',
        invalidPhone: 'لطفاً یک شماره تلفن معتبر وارد کنید.',
        formError: 'ذخیرهٔ اطلاعات انجام نشد. لطفاً دوباره تلاش کنید.',
        formRate: 'تعداد تلاش‌ها زیاد بود. لطفاً کمی صبر کنید و دوباره تلاش کنید.',
        formOffline: 'اتصال برقرار نیست. اینترنت خود را بررسی کنید و دوباره تلاش کنید.',
        prechatTitle: 'خوش آمدید 👋',
        prechatSubtitle: 'برای پاسخ‌گویی سریع‌تر، چند نکته کوتاه دربارهٔ خودتان بگویید.',
        handoffPrechatSubtitle: 'برای اینکه اپراتورهای ما بتوانند بهتر به شما پاسخگو باشند لطفا اطلاعات خودتان را تکمیل کنید.',
        prechatOptional: 'اختیاری',
        prechatNamePh: 'نام و نام خانوادگی',
        prechatEmailPh: 'name@example.com',
        prechatPhonePh: '۰۹۱۲ ۳۴۵ ۶۷۸۹',
        prechatPrivacy: 'اطلاعات شما فقط برای پاسخ به همین گفتگو استفاده می‌شود.',
        privacyPolicyLink: 'سیاست حفظ حریم خصوصی',
        privacyConsentLabel: 'با استفاده از اطلاعاتم برای این گفتگو موافقم.',
        privacyConsentRequired: 'برای ادامه، لطفاً گزینهٔ موافقت را علامت بزنید.',
        searchKb: 'جستجو در مقالات...',
        noArticles: 'مقاله‌ای یافت نشد',
        loading: 'در حال بارگذاری…',
        kbCategories: 'دسته‌بندی‌ها',
        kbAllArticles: 'مقالات پرکاربرد',
        kbBack: 'بازگشت',
        kbOpenInBrowser: 'باز کردن در مرورگر',
        kbZeroResults: 'مقاله‌ای با جست‌وجوی شما مطابقت ندارد.',
        kbSwitchToChat: 'به‌جای آن گفتگو را شروع کنید',
        kbSearching: 'در حال جست‌وجو…',
        offline: 'اتصال شما قطع است. تا برقراری دوباره، ارسال پیام در دسترس نیست.',
        reconnecting: 'در حال اتصال مجدد…',
        connecting: 'در حال اتصال…',
        connLimited: 'اتصال محدود است. ارسال پیام همچنان کار می‌کند.',
        connectingComposerTip: 'در حال اتصال… می‌توانید بنویسید؛ پیام پس از برقراری اتصال ارسال می‌شود.',
        chatUnavailableTip: 'گفتگو در حال حاضر در دسترس نیست',
        availOnline: 'ما آنلاین هستیم',
        availAway: 'پاسخ‌گویی ممکن است کندتر باشد',
        availOffline: 'در حال حاضر آفلاین هستیم',
        availUnavailable: 'گفتگوی زنده در دسترس نیست',
        offlineIntro: 'الان آنلاین نیستیم. پیام بگذارید، در اولین فرصت پاسخ می‌دهیم.',
        fallbackIntro: 'تیم ما در حال حاضر آفلاین است. اطلاعات تماس و یک پیام کوتاه بنویسید تا با شما تماس بگیریم.',
        quotaFullIntro: 'الان امکان شروع گفتگوی تازه نیست. اطلاعات تماس و یک پیام کوتاه بنویسید تا با شما تماس بگیریم.',
        fallbackMessageLabel: 'پیام',
        fallbackSubmit: 'ارسال پیام',
        fallbackSent: 'پیام شما دریافت شد. پاسخ همین‌جا در گفتگو نمایش داده می‌شود.',
        fallbackSentTransitioning: 'پیام شما دریافت شد. ممکن است زودتر از انتظار برگردیم؛ پاسخ همین‌جا در گفتگو نمایش داده می‌شود.',
        fallbackError: 'ارسال انجام نشد. لطفاً دوباره تلاش کنید.',
        fallbackContactNeeded: 'ایمیل یا شماره تلفن را وارد کنید.',
        offlineNotice: 'در حال حاضر آفلاین هستیم. لطفاً در ساعات کاری دوباره سر بزنید.',
        qnaTitle: 'شاید این پرسش‌ها هم برایتان مفید باشد',
        qnaMore: 'پرسش‌های بیشتر',
        // Phase 6a — attachments
        attachFile: 'پیوست فایل',
        uploading: 'در حال بارگذاری…',
        readyToSend: 'آماده ارسال',
        uploadFailed: 'بارگذاری ناموفق بود',
        typeNotAllowed: 'این نوع فایل مجاز نیست',
        tooLarge: 'حجم فایل بیش از حد مجاز است',
        tooLargeMax: 'حجم فایل بیش از حد مجاز است (حداکثر {size})',
        typeNotAllowedList: 'این نوع فایل مجاز نیست. نوع‌های مجاز: {types}',
        sizeB: 'بایت',
        sizeKB: 'کیلوبایت',
        sizeMB: 'مگابایت',
        selected: 'انتخاب شده',
        // پیام صوتی + شکلک + ارجاع به اپراتور
        recordVoice: 'ضبط پیام صوتی',
        recording: 'در حال ضبط…',
        stopRecording: 'توقف ضبط',
        cancelRecording: 'لغو',
        micDenied: 'دسترسی به میکروفون رد شد',
        micUnavailable: 'پیام صوتی در این مرورگر پشتیبانی نمی‌شود',
        voiceNote: 'پیام صوتی',
        emojiPicker: 'شکلک',
        talkToHuman: 'صحبت با اپراتور',
        chatUnavailable: 'گفتگو در حال حاضر در دسترس نیست',
        attachmentsDisabled: 'ارسال فایل فعال نیست',
        voiceNotesDisabled: 'ارسال پیام صوتی فعال نیست',
        receivingFile: 'در حال دریافت…',
        // Phase 6b — preview / file actions
        retry: 'تلاش مجدد',
        send: 'ارسال',
        close: 'بستن',
        cancel: 'انصراف',
        remove: 'حذف',
        wyUnread: 'پیام‌های خوانده‌نشده',
        newMessages: 'پیام‌های جدید',
        scrollToLatest: 'رفتن به آخرین پیام',
        download: 'دانلود',
        openFile: 'باز کردن',
        playAudio: 'پخش پیام صوتی',
        closePreview: 'بستن پیش‌نمایش',
        imageUnavailable: 'تصویر در دسترس نیست',
        // Phase 7 — message lifecycle
        msgSending: 'در حال ارسال…',
        msgSent: 'ارسال شد',
        msgSeen: 'دیده شد',
        msgFailed: 'ارسال نشد',
        msgFailOffline: 'هنوز ارسال نشده؛ پس از برقراری اتصال ارسال می‌شود',
        msgFailRate: 'پیام‌ها پشت سر هم زیاد شد؛ چند لحظهٔ دیگر دوباره ارسال می‌شود',
        msgFailLong: 'پیام طولانی است؛ حداکثر ۵٬۰۰۰ نویسه',
        msgFailClosed: 'گفتگو در حال حاضر در دسترس نیست',
        typingOperator: 'اپراتور در حال نوشتن است…',
        aiThinking: 'در حال فکر…',
        routingAgentJoined: '{name} به گفتگو پیوست',
        routingAgentJoinedSuffix: 'به گفتگو پیوست',
        routingAgentJoinedGeneric: 'یکی از همکاران به گفتگو پیوست',
        routingNoAgentAvailable: 'در حال حاضر هیچ‌یک از همکاران ما آنلاین نیست. پیام شما ثبت شد و به‌محض بازگشت یکی از همکاران، همین‌جا پاسخ می‌دهیم.',
        routingInQueue: 'پیام شما در صف پشتیبانی قرار گرفت.',
        routingAllBusy: 'در حال حاضر همهٔ همکاران ما مشغول‌اند. شما در صف هستید و به‌محض آزاد شدن یکی از همکاران، همین‌جا پاسخ می‌دهیم.',
        ciJoinAudio: 'پیوستن به تماس',
        ciJoinVideo: 'پیوستن به تماس تصویری',
        ciDecline: 'رد کردن',
        ciJoining: 'در حال پیوستن…',
        ciDeclining: 'در حال رد کردن…',
        ciOpeningCall: 'در حال باز کردن تماس…',
        ciErrCallRuntime: 'سرویس تماس در حال آماده‌سازی است. لطفاً دوباره روی پیوستن بزنید.',
        ciErrJoin: 'پیوستن به تماس ممکن نشد. لطفاً دوباره تلاش کنید.',
        ciHeadlineAudio: 'به یک تماس صوتی دعوت شده‌اید',
        ciHeadlineVideo: 'به یک تماس تصویری دعوت شده‌اید',
        ciHeadlineAudioFrom: '{op} شما را به تماس صوتی دعوت کرد',
        ciHeadlineVideoFrom: '{op} شما را به تماس تصویری دعوت کرد',
        ciStateJoined: 'به تماس پیوستید',
        ciStateExpired: 'دعوت منقضی شد',
        ciStateCancelled: 'اپراتور دعوت را لغو کرد',
        ciStateDeclined: 'این تماس را رد کردید',
        ciTimeLeft: '{time} باقی‌مانده',
        ciMinutes: '{m} دقیقه',
        ciMinutesSeconds: '{m} دقیقه و {s} ثانیه',
        ciSeconds: '{s} ثانیه',
        ciExpiringSoon: 'در حال انقضا',
        ciAriaCard: 'دعوت تماس',
        ciAriaJoinAudio: 'هم‌اکنون به تماس صوتی بپیوندید',
        ciAriaJoinVideo: 'هم‌اکنون به تماس تصویری بپیوندید',
        ciAriaDecline: 'رد این دعوت تماس',
        ciBodyAudio: 'یک اپراتور شما را به تماس صوتی دعوت می‌کند.',
        ciBodyVideo: 'یک اپراتور شما را به تماس تصویری دعوت می‌کند.',
        ciWaitMinutes: 'اپراتور حداکثر {m} دقیقه منتظر پیوستن شما می‌ماند.',
        ciWaitOneMinute: 'اپراتور حداکثر یک دقیقه منتظر پیوستن شما می‌ماند.',
        csEndedByOperator: 'تماس از طرف اپراتور پایان یافت · مدت تماس {duration}',
        csEndedByVisitor: 'شما تماس را پایان دادید · مدت تماس {duration}',
        csEndedBySystem: 'تماس پایان یافت · مدت تماس {duration}',
        csEndedNotConnected: 'تماس برقرار نشد',
        csConnecting: 'در حال اتصال به تماس…',
        csReconnecting: 'در حال اتصال مجدد…',
        csInCall: 'در حال تماس',
        csEnded: 'تماس پایان یافت',
        csMicMute: 'بی‌صدا کردن میکروفون',
        csMicUnmute: 'فعال کردن میکروفون',
        csCamOn: 'روشن کردن دوربین',
        csCamOff: 'خاموش کردن دوربین',
        csHangup: 'پایان تماس',
        csClose: 'بستن',
        csWaitingPeer: 'در انتظار طرف مقابل…',
        csPeerLeft: 'اپراتور تماس را ترک کرد.',
        csPeerMuted: 'میکروفون اپراتور خاموش است',
        csPeerCamOff: 'دوربین اپراتور خاموش است',
        csAudioCall: 'تماس صوتی',
        csVideoCall: 'تماس تصویری',
        csSwitchCamera: 'تعویض دوربین',
        csCameraUnavailable: 'دوربین در دسترس نیست',
        csBackToChat: 'بازگشت به گفتگو',
        csMinimize: 'کوچک کردن تماس',
        csExpand: 'بازگشت به تماس',
        csDuration: 'مدت',
        csCallEnded: 'تماس پایان یافت',
        csErrSdkMissing: 'سرویس تماس در دسترس نیست. لطفاً صفحه را تازه کنید.',
        csErrSdkLoad: 'بارگذاری سرویس تماس ممکن نشد. لطفاً دوباره تلاش کنید.',
        csErrConnect: 'اتصال به تماس ممکن نشد. لطفاً دوباره تلاش کنید.',
        csErrTokenMint: 'دریافت توکن تماس ممکن نشد. لطفاً دوباره تلاش کنید.',
        csErrProviderNotReady: 'سرویس تماس آماده نیست. لطفاً کمی بعد تلاش کنید.',
        csErrTurnMissing: 'تنظیمات شبکه ناقص است. با پشتیبانی تماس بگیرید.',
        csErrPermMic: 'دسترسی به میکروفون مسدود است. در تنظیمات مرورگر اجازه دهید.',
        csErrPermCam: 'دسترسی به دوربین مسدود است. در تنظیمات مرورگر اجازه دهید.',
        csErrInvitationExpired: 'این دعوت منقضی شده است.',
        csErrInvitationJoined: 'این دعوت قبلاً استفاده شده است.',
        csErrAccessDenied: 'به این تماس دسترسی ندارید.',
        csErrOriginDenied: 'این سایت مجاز به برقراری تماس نیست.',
        csErrUnknown: 'مشکلی پیش آمد. لطفاً دوباره تلاش کنید.',
        support: 'پشتیبانی',
        operator: 'اپراتور',
        team: 'تیم',
        deptTitle: 'چطور می‌توانیم کمکتان کنیم؟',
        deptChat: 'دپارتمانی را که می‌خواهید با آن گفتگو کنید انتخاب کنید',
        deptAudio: 'دپارتمانی را که می‌خواهید با آن تماس بگیرید انتخاب کنید',
        deptVideo: 'دپارتمانی را که می‌خواهید با آن تماس تصویری بگیرید انتخاب کنید',
        deptGroup: 'دپارتمان‌ها',
        deptOffline: 'اکنون آفلاین',
        anonymous: 'ناشناس',
        poweredBy: 'با فناوری',
        welcomeFallback: 'سلام 👋\nچطور می‌توانیم به شما کمک کنیم؟',
        teamLabel: 'تیم پشتیبانی',
        onlineLabel: 'آنلاین',
        // default template surfaces
        wyYourConversation: 'گفتگوی شما',
        wyPastConversations: 'گفتگوهای قبلی',
        wyPastClosed: 'این گفتگو به پایان رسیده و فقط خواندنی است',
        wyCurrentChat: 'گفتگوی فعلی',
        wyEndedBy: '{name} گفتگو را به پایان رساند',
        wyEnded: 'گفتگو به پایان رسید',
        wyNewConversation: 'گفتگوی جدید',
        wyNoConversations: 'هنوز گفتگویی ندارید',
        wyNoPreview: 'هنوز پیامی نیست',
        wySentImage: 'شما یک تصویر ارسال کردید',
        wySentAudio: 'شما یک پیام صوتی ارسال کردید',
        wySentVideo: 'شما یک ویدیو ارسال کردید',
        wySentFile: 'شما یک فایل ارسال کردید',
        wyReceivedImage: 'یک تصویر دریافت کردید',
        wyReceivedAudio: 'یک پیام صوتی دریافت کردید',
        wyReceivedVideo: 'یک ویدیو دریافت کردید',
        wyReceivedFile: 'یک فایل دریافت کردید',
        wyLoading: 'در حال بارگذاری…',
        wyContinueLast: 'ادامه آخرین گفتگو',
        wyContinue: 'ادامه گفتگو',
        wyArticles: 'مقالات',
        wyMoreArticles: 'مقالات بیشتر',
        wyArticlesSuggest: 'مقالات پیشنهادی',
        wyConnectOperator: 'اتصال به اپراتور',
        wyPrecontactDesc: 'راه ارتباطی خود را وارد کنید تا اپراتور به گفتگو بپیوندد.',
        wyArticleHelpful: 'آیا این مقاله مفید بود؟',
        wyHelpfulYes: 'مفید بود',
        wyHelpfulNo: 'مفید نبود',
        wyFeedbackThanks: 'از بازخورد شما سپاسگزاریم!',
        wyTalkToSupport: 'گفتگو با پشتیبانی',
        convJustNow: 'هم‌اکنون',
        convLoadError: 'بارگذاری گفتگوها انجام نشد',
        convRetry: 'تلاش مجدد',
        threadLoadError: 'بارگذاری این گفتگو انجام نشد',
        msgOpenLink: 'باز کردن لینک',
        dayToday: 'امروز',
        dayYesterday: 'دیروز',
        langTitle: 'زبان',
        langChange: 'تغییر زبان',
        langChanged: 'زبان تغییر کرد',
        langFailed: 'زبان تغییر نکرد. لطفاً دوباره امتحان کنید.',

      },
      // @locale tr
      tr: {
        chat: 'Sohbet', help: 'Yardım Merkezi',
        closeWidget: 'Kapat',
        home: 'Ana sayfa',
        homeGreeting: 'Merhaba 👋',
        homeWelcome: 'Hoş geldiniz! Size nasıl yardımcı olabiliriz?',
        homeTeamOnline: 'Ekibimiz şu anda çevrimiçi',
        homeTeamOffline: 'Şu anda çevrimdışıyız',
        homeStartChat: 'Sohbeti başlat',
        homeLeaveMessage: 'Mesaj bırakın',
        homeReplyEstimate: 'Genellikle yaklaşık {n} dakikada yanıtlıyoruz',
        homeReplyEstimateHour: 'Genellikle yaklaşık bir saatte yanıtlıyoruz',
        kbLoadError: 'Makaleler yüklenemedi. Birazdan yeniden deneyin ya da sohbetten sorun.',
        kbLoadErrorNoChat: 'Makaleler yüklenemedi. Birazdan yeniden deneyin.',
        kbFound: '{n} makale bulundu',
        kbSearchError: 'Arama yapılamadı. Lütfen yeniden deneyin.',
        kbArticleGone: 'Bu makale artık yayında değil.',
        queuePlace: 'Sıradaki yeriniz: {n}',
        queuePlaceWait: 'Sıradaki yeriniz: {n}, yaklaşık {min} dk',
        homeCardPlay: 'Videoyu oynat',
        newTab: 'yeni sekmede açılır',
        homeReplySlow: 'Döner dönmez burada yanıtlayacağız',
        homeReplyFrom: '{time} itibarıyla yanıtlıyoruz',
        homeReplyUnknown: 'Bize mesaj yazın',
        homeHelpTitle: 'Yanıtınızı bulun',
        homeSeeAll: 'Tümünü gör',
        voiceCall: 'Sesli', videoCall: 'Görüntülü',
        typeMsg: 'Mesajınızı yazın...',
        reply: 'Alıntıla', copy: 'Kopyala', you: 'Siz', wyAiAssistant: 'Yapay zekâ asistanı', wyAiShort: 'YZ',
        intro: 'Bir soru mu var? Buraya yazın.',
        name: 'İsim', email: 'E-posta', phone: 'Telefon',
        continue: 'Devam', back: 'Geri',
        prechatIntro: 'Başlamadan önce iletişim bilgilerinizi girin.',
        required: 'zorunlu',
        fieldRequired: 'Lütfen bu alanı doldurun.',
        invalidEmail: 'Lütfen geçerli bir e-posta girin.',
        invalidPhone: 'Lütfen geçerli bir telefon numarası girin.',
        formError: 'Bilgileriniz kaydedilemedi. Lütfen tekrar deneyin.',
        formRate: 'Çok fazla deneme. Lütfen biraz bekleyip tekrar deneyin.',
        formOffline: 'Bağlantı yok. İnternetinizi kontrol edip tekrar deneyin.',
        prechatTitle: 'Hoş geldiniz 👋',
        prechatSubtitle: 'Size daha hızlı yardımcı olabilmemiz için kendinizden kısaca bahsedin.',
        handoffPrechatSubtitle: 'Ekibimizin size daha iyi yardımcı olabilmesi için lütfen bilgilerinizi tamamlayın.',
        prechatOptional: 'isteğe bağlı',
        prechatNamePh: 'Ad ve soyad',
        prechatEmailPh: 'ad@ornek.com',
        prechatPhonePh: '+90 555 123 45 67',
        prechatPrivacy: 'Bilgileriniz yalnızca bu sohbete yanıt vermek için kullanılır.',
        privacyPolicyLink: 'Gizlilik politikası',
        privacyConsentLabel: 'Bilgilerimin bu sohbet için kullanılmasını kabul ediyorum.',
        privacyConsentRequired: 'Devam etmek için lütfen kutuyu işaretleyin.',
        searchKb: 'Makalelerde ara...',
        noArticles: 'Henüz makale yok',
        loading: 'Yükleniyor…',
        kbCategories: 'Kategoriye göre göz at',
        kbAllArticles: 'Popüler makaleler',
        kbBack: 'Geri',
        kbOpenInBrowser: 'Tarayıcıda aç',
        kbZeroResults: 'Aramanızla eşleşen makale yok.',
        kbSwitchToChat: 'Bunun yerine sohbet başlat',
        kbSearching: 'Aranıyor…',
        offline: 'Çevrimdışısınız. Bağlantı geri gelene kadar mesajlaşma duraklatıldı.',
        reconnecting: 'Yeniden bağlanılıyor…',
        connecting: 'Bağlanıyor…',
        connLimited: 'Bağlantı sınırlı. Mesajlaşma çalışmaya devam ediyor.',
        connectingComposerTip: 'Bağlanıyor… Yazabilirsiniz: mesajınız bağlanınca gönderilir.',
        chatUnavailableTip: 'Sohbet şu anda kullanılamıyor',
        availOnline: 'Çevrimiçiyiz',
        availAway: 'Yanıtlar gecikebilir',
        availOffline: 'Şu an çevrimdışıyız',
        availUnavailable: 'Canlı sohbet kullanılamıyor',
        offlineIntro: 'Şu an çevrimdışıyız. Bize bir mesaj bırakın, en kısa sürede dönüş yapalım.',
        fallbackIntro: 'Ekibimiz şu an çevrimdışı. Bilgilerinizi ve kısa bir mesaj bırakın, size geri döneceğiz.',
        quotaFullIntro: 'Şu an yeni bir sohbet başlatılamıyor. Bilgilerinizi ve kısa bir mesaj bırakın, size geri döneceğiz.',
        fallbackMessageLabel: 'Mesaj',
        fallbackSubmit: 'Mesaj gönder',
        fallbackSent: 'Mesajınızı aldık. Yanıt burada, bu sohbette görünecek.',
        fallbackSentTransitioning: 'Mesajınızı aldık. Beklenenden önce dönebiliriz; yanıt burada, bu sohbette görünecek.',
        fallbackError: 'Şu an gönderilemedi. Lütfen tekrar deneyin.',
        fallbackContactNeeded: 'Bir e-posta veya telefon numarası girin.',
        offlineNotice: 'Şu anda çevrimdışıyız. Lütfen çalışma saatlerimizde tekrar gelin.',
        qnaTitle: 'Şunları da sorabilirsiniz',
        qnaMore: 'Daha fazla soru',
        // Phase 6a — attachments
        attachFile: 'Dosya ekle',
        uploading: 'Yükleniyor…',
        readyToSend: 'Göndermeye hazır',
        uploadFailed: 'Yükleme başarısız',
        typeNotAllowed: 'Bu dosya türü desteklenmiyor',
        tooLarge: 'Dosya çok büyük',
        tooLargeMax: 'Dosya çok büyük (en fazla {size})',
        typeNotAllowedList: 'Bu dosya türüne izin verilmiyor. İzin verilenler: {types}',
        sizeB: 'B',
        sizeKB: 'KB',
        sizeMB: 'MB',
        selected: 'Seçildi',
        // Sesli mesaj + emoji + temsilciye yönlendirme
        recordVoice: 'Sesli mesaj kaydet',
        recording: 'Kaydediliyor…',
        stopRecording: 'Kaydı durdur',
        cancelRecording: 'İptal',
        micDenied: 'Mikrofon erişimi reddedildi',
        micUnavailable: 'Bu tarayıcıda sesli mesaj desteklenmiyor',
        voiceNote: 'Sesli mesaj',
        emojiPicker: 'Emoji',
        talkToHuman: 'Bir temsilciyle konuşun',
        chatUnavailable: 'Sohbet şu anda kullanılamıyor',
        attachmentsDisabled: 'Dosya paylaşımı etkin değil',
        voiceNotesDisabled: 'Sesli mesajlar etkin değil',
        receivingFile: 'Alınıyor…',
        // Phase 6b — preview / file actions
        retry: 'Yeniden dene',
        send: 'Gönder',
        close: 'Kapat',
        cancel: 'İptal',
        remove: 'Kaldır',
        wyUnread: 'Okunmamış mesajlar',
        newMessages: 'Yeni mesajlar',
        scrollToLatest: 'En son mesaja git',
        download: 'İndir',
        openFile: 'Aç',
        playAudio: 'Sesli mesajı oynat',
        closePreview: 'Önizlemeyi kapat',
        imageUnavailable: 'Görsel kullanılamıyor',
        // Phase 7 — message lifecycle
        msgSending: 'Gönderiliyor…',
        msgSent: 'Gönderildi',
        msgSeen: 'Görüldü',
        msgFailed: 'İletilemedi',
        msgFailOffline: 'Henüz gönderilmedi: bağlanınca gönderilecek',
        msgFailRate: 'Aynı anda çok fazla mesaj: birazdan yeniden gönderilecek',
        msgFailLong: 'Çok uzun: en fazla 5.000 karakter',
        msgFailClosed: 'Sohbet şu anda kullanılamıyor',
        typingOperator: 'Operatör yazıyor…',
        aiThinking: 'Düşünüyor…',
        routingAgentJoined: '{name} görüşmeye katıldı',
        routingAgentJoinedSuffix: 'görüşmeye katıldı',
        routingAgentJoinedGeneric: 'Bir temsilci görüşmeye katıldı',
        routingNoAgentAvailable: 'Şu anda ekibimizden kimse çevrimiçi değil. Mesajınız kaydedildi; biri döner dönmez burada yanıtlayacağız.',
        routingInQueue: 'Mesajınız destek kuyruğuna alındı.',
        routingAllBusy: 'Ekibimizin tamamı şu anda meşgul. Sıradasınız; biri müsait olur olmaz burada yanıtlayacağız.',
        ciJoinAudio: 'Aramaya katıl',
        ciJoinVideo: 'Görüntülü aramaya katıl',
        ciDecline: 'Reddet',
        ciJoining: 'Katılınıyor…',
        ciDeclining: 'Reddediliyor…',
        ciOpeningCall: 'Arama açılıyor…',
        ciErrCallRuntime: 'Arama hizmeti başlatılıyor. Lütfen tekrar Katıl\'a dokunun.',
        ciErrJoin: 'Aramaya katılınamadı. Lütfen tekrar deneyin.',
        ciHeadlineAudio: 'Sesli aramaya davet edildiniz',
        ciHeadlineVideo: 'Görüntülü aramaya davet edildiniz',
        ciHeadlineAudioFrom: '{op} sizi sesli aramaya davet etti',
        ciHeadlineVideoFrom: '{op} sizi görüntülü aramaya davet etti',
        ciStateJoined: 'Aramaya katıldınız',
        ciStateExpired: 'Davet süresi doldu',
        ciStateCancelled: 'Operatör daveti iptal etti',
        ciStateDeclined: 'Bu aramayı reddettiniz',
        ciTimeLeft: '{time} kaldı',
        ciMinutes: '{m} dk',
        ciMinutesSeconds: '{m} dk {s} sn',
        ciSeconds: '{s} sn',
        ciExpiringSoon: 'Süresi doluyor',
        ciAriaCard: 'Arama daveti',
        ciAriaJoinAudio: 'Sesli aramaya hemen katıl',
        ciAriaJoinVideo: 'Görüntülü aramaya hemen katıl',
        ciAriaDecline: 'Bu arama davetini reddet',
        ciBodyAudio: 'Bir operatör sizi sesli aramaya davet ediyor.',
        ciBodyVideo: 'Bir operatör sizi görüntülü aramaya davet ediyor.',
        ciWaitMinutes: 'Operatör katılmanız için en fazla {m} dakika bekleyecek.',
        ciWaitOneMinute: 'Operatör katılmanız için en fazla bir dakika bekleyecek.',
        csEndedByOperator: 'Görüşme operatör tarafından sonlandırıldı · Süre {duration}',
        csEndedByVisitor: 'Aramayı siz sonlandırdınız · Süre {duration}',
        csEndedBySystem: 'Görüşme sona erdi · Süre {duration}',
        csEndedNotConnected: 'Görüşme bağlanamadı',
        csConnecting: 'Aramaya bağlanılıyor…',
        csReconnecting: 'Yeniden bağlanılıyor…',
        csInCall: 'Görüşmede',
        csEnded: 'Arama sona erdi',
        csMicMute: 'Mikrofonu kapat',
        csMicUnmute: 'Mikrofonu aç',
        csCamOn: 'Kamerayı aç',
        csCamOff: 'Kamerayı kapat',
        csHangup: 'Aramayı sonlandır',
        csClose: 'Kapat',
        csWaitingPeer: 'Karşı taraf bekleniyor…',
        csPeerLeft: 'Operatör aramadan ayrıldı.',
        csPeerMuted: 'Operatör sessizde',
        csPeerCamOff: 'Operatörün kamerası kapalı',
        csAudioCall: 'Sesli arama',
        csVideoCall: 'Görüntülü arama',
        csSwitchCamera: 'Kamerayı değiştir',
        csCameraUnavailable: 'Kamera kullanılamıyor',
        csBackToChat: 'Sohbete dön',
        csMinimize: 'Aramayı küçült',
        csExpand: 'Aramaya dön',
        csDuration: 'Süre',
        csCallEnded: 'Arama sona erdi',
        csErrSdkMissing: 'Arama hizmeti kullanılamıyor. Sayfayı yenileyip tekrar deneyin.',
        csErrSdkLoad: 'Arama hizmeti yüklenemedi. Lütfen tekrar deneyin.',
        csErrConnect: 'Aramaya bağlanılamadı. Lütfen tekrar deneyin.',
        csErrTokenMint: 'Arama jetonu alınamadı. Lütfen tekrar deneyin.',
        csErrProviderNotReady: 'Arama hizmeti hazır değil. Biraz sonra tekrar deneyin.',
        csErrTurnMissing: 'Ağ yapılandırması eksik. Lütfen destekle iletişime geçin.',
        csErrPermMic: 'Mikrofon erişimi engellendi. Tarayıcı ayarlarından izin verin.',
        csErrPermCam: 'Kamera erişimi engellendi. Tarayıcı ayarlarından izin verin.',
        csErrInvitationExpired: 'Bu davet süresi dolmuş.',
        csErrInvitationJoined: 'Bu davet zaten kullanılmış.',
        csErrAccessDenied: 'Bu aramaya erişiminiz yok.',
        csErrOriginDenied: 'Bu site arama başlatamaz.',
        csErrUnknown: 'Bir şeyler ters gitti. Lütfen tekrar deneyin.',
        support: 'Destek',
        operator: 'Operatör',
        team: 'Ekip',
        deptTitle: 'Size nasıl yardımcı olabiliriz?',
        deptChat: 'Sohbet etmek istediğiniz departmanı seçin',
        deptAudio: 'Aramak istediğiniz departmanı seçin',
        deptVideo: 'Görüntülü aramak istediğiniz departmanı seçin',
        deptGroup: 'Departmanlar',
        deptOffline: 'Şu an çevrimdışı',
        anonymous: 'Anonim',
        poweredBy: 'Sağlayan',
        welcomeFallback: 'Merhaba 👋\nSize nasıl yardımcı olabiliriz?',
        teamLabel: 'Destek ekibi',
        onlineLabel: 'çevrimiçi',
        // default template surfaces
        wyYourConversation: 'Sohbetiniz',
        wyPastConversations: 'Önceki sohbetler',
        wyPastClosed: 'Bu sohbet sona erdi, yalnızca okunabilir',
        wyCurrentChat: 'Güncel sohbet',
        wyEndedBy: '{name} sohbeti sonlandırdı',
        wyEnded: 'Sohbet sona erdi',
        wyNewConversation: 'Yeni sohbet',
        wyNoConversations: 'Henüz sohbet yok',
        wyNoPreview: 'Henüz mesaj yok',
        wySentImage: 'Bir fotoğraf gönderdiniz',
        wySentAudio: 'Bir sesli mesaj gönderdiniz',
        wySentVideo: 'Bir video gönderdiniz',
        wySentFile: 'Bir dosya gönderdiniz',
        wyReceivedImage: 'Bir fotoğraf aldınız',
        wyReceivedAudio: 'Bir sesli mesaj aldınız',
        wyReceivedVideo: 'Bir video aldınız',
        wyReceivedFile: 'Bir dosya aldınız',
        wyLoading: 'Yükleniyor…',
        wyContinueLast: 'Son sohbete devam et',
        wyContinue: 'Sohbete devam et',
        wyArticles: 'Makaleler',
        wyMoreArticles: 'Daha fazla makale',
        wyArticlesSuggest: 'Önerilen makaleler',
        wyConnectOperator: 'Operatöre bağlan',
        wyPrecontactDesc: 'Size nasıl ulaşacağımızı yazın, bir operatör sohbete katılacak.',
        wyArticleHelpful: 'Bu makale yardımcı oldu mu?',
        wyHelpfulYes: 'Yardımcı oldu',
        wyHelpfulNo: 'Yardımcı olmadı',
        wyFeedbackThanks: 'Geri bildiriminiz için teşekkürler!',
        wyTalkToSupport: 'Destek ile sohbet et',
        convJustNow: 'şimdi',
        convLoadError: 'Konuşmalar yüklenemedi',
        convRetry: 'Tekrar dene',
        threadLoadError: 'Bu konuşma yüklenemedi',
        msgOpenLink: 'Bağlantıyı aç',
        dayToday: 'Bugün',
        dayYesterday: 'Dün',
        langTitle: 'Dil',
        langChange: 'Dili değiştir',
        langChanged: 'Dil değiştirildi',
        langFailed: 'Dil değiştirilemedi. Lütfen tekrar deneyin.',

      },
      // @locale-end
    };
    return {
      t: function (locale, key) {
        // Accept region-tagged locales ("fa-IR", "tr-TR") — otherwise every
        // string silently falls back to English.
        var base = String(locale || 'en').toLowerCase().split('-')[0];
        var l = dict[locale] ? locale : (dict[base] ? base : 'en');
        var pack = packFor(locale);
        return (pack && pack.core[key]) || (dict[l] && dict[l][key]) || dict.en[key] || key;
      },
      pack: packFor,
      /** A text of Core's own said in `from`, as `to` says it; null when it is none of them. */
      translate: function (from, to, text) {
        if (!text) return null;
        for (var key in ((packFor(from) || {}).core || dict[from] || dict.en)) {
          if (this.t(from, key) === text) return this.t(to, key);
        }
        return null;
      },
      /** Can the widget speak `locale` as it is, without a file more? */
      has: function (locale) { return !!packFor(locale) || !!(dict[locale] && dict[locale].chat); },
    };

  })();

  // ════════════════════════════════════════════════════════════════════
  // Transport — provider-agnostic interface.
  //
  // Connection states: 'idle' | 'connecting' | 'online' | 'reconnecting' | 'offline'
  //
  // Public contract (drop-in for future SSE/WS/Centrifugo):
  //   connect()
  //   disconnect()
  //   subscribeConversation(cid)
  //   unsubscribeConversation(cid)
  //   sendMessage({ text, conversationId }, { onReply, onConversation, onError })
  //   loadHistory({ onResult })
  //   sendTyping({ conversationId })
  //   on(event, fn) → off()
  //     events: 'message' | 'typing' | 'presence' | 'reconnect' | 'subscribed' |
  //             'connectionstate' | 'denied' (the server refuses the conversation)
  //
  // The polling driver implements message/connectionstate/reconnect for real,
  // and exposes typing/presence as no-op hooks that future drivers can fulfill.
  // ════════════════════════════════════════════════════════════════════
  function createTransport(ctx, transportStore, fsm, isPanelOpen) {
    var subs = { message: [], typing: [], presence: [], reconnect: [], subscribed: [], connectionstate: [], seen: [], live: [], denied: [], team: [], ended: [] };
    var waysBack = 0; // 'reconnect' events so far
    function on(event, fn) {
      if (!subs[event]) return function () {};
      subs[event].push(fn);
      return function () {
        var i = subs[event].indexOf(fn);
        if (i !== -1) subs[event].splice(i, 1);
      };
    }
    var endedRow = null; // the closed line told last
    function emit(event, payload) {
      if (event === 'reconnect') waysBack += 1;
      // P0-4 — ONE choke point for inbound conversation frames, whatever
      // produced them (centrifugo, supabase broadcast, polling, replay).
      // `messages` = frames the ACTIVE conversation owns (safe to merge into
      // the chat store). `allMessages` = every frame, so unread counters and
      // call-invitation scanning still see other threads.
      if (event === 'message' && payload && payload.messages) {
        // The conversation ended (a line after it reopened it), whether or
        // not the template draws the row. Once: /poll brings it every time.
        var end = payload.messages[payload.messages.length - 1];
        if (closedRow(end) && end.id !== endedRow) {
          endedRow = end.id;
          emit('ended', { conversation_id: frameConversationId(end) });
        }
        var all = Array.prototype.filter.call(payload.messages, function (m) { return !hiddenRow(m); });
        var owned = [];
        for (var f = 0; f < all.length; f++) {
          if (ConvEpoch.ownsFrame(frameConversationId(all[f]))) owned.push(all[f]);
        }
        payload = Object.assign({}, payload, { messages: owned, allMessages: all });
      }
      var arr = subs[event] || [];
      for (var i = 0; i < arr.length; i++) {
        try { arr[i](payload); } catch (e) { Util.warn('transport listener err', e); }
      }
    }


    // Legacy bridge: external callers (chat UI, banner, composer) still
    // subscribe to transportStore.connectionState. We compute the legacy
    // value from the FSM in ONE place and only emit when it actually
    // changes — the FSM remains the source of truth.
    // `everOnline` flips to true the FIRST time we reach 'online'. Without
    // it, the very first connecting → online transition would emit a
    // 'reconnect' event (because prev was 'connecting'), causing the chat
    // UI to call bootstrapHistory() again right after the initial load —
    // the source of the duplicate "transport reconnect — refreshing
    // history" log on a healthy first connect.
    // `cameBack`: reconnect() started over, so the way back runs through
    // 'connecting' (never 'reconnecting' → 'online'): what the thread missed
    // meanwhile is read all the same once it is online.
    var everOnline = false;
    var cameBack = false;
    function syncLegacyState(reason) {
      var legacy = fsm ? fsm.legacyConnectionState() : 'idle';
      var prev = transportStore.get().connectionState;
      if (prev === legacy) return;
      transportStore.set({ connectionState: legacy, lastConnectionChange: Date.now() });
      emit('connectionstate', { state: legacy, previous: prev, reason: reason || null });
      if (legacy === 'online') {
        // Only emit 'reconnect' on a TRUE reconnect — i.e. we were online
        // at least once before and just came back from a degraded state.
        // Initial connect MUST NOT fire 'reconnect' (it would double-load
        // history and is semantically wrong).
        var again = everOnline && (cameBack || prev === 'reconnecting' || prev === 'offline');
        cameBack = false;
        everOnline = true;
        if (again) emit('reconnect', { reason: reason || null });
      }
    }
    if (fsm) fsm.onChange(function () { syncLegacyState('fsm'); });
    // Nothing arrives while the connection is being made, so a driver that
    // does not get there hands over to polling: after SUBSCRIBE_WAIT_MS
    // without the ack that ends 'subscribing' (its request failed, or was
    // never answered, on a socket that stays up), which leaves the driver its
    // own retries first, and after CONNECT_WAIT_MS without a live connection
    // (a realtime server that is gone), its first four tries. A page that
    // never had one (a network that blocks the socket) waits a quarter of
    // that while the panel is open. It goes on trying to connect while the
    // browser itself has no network, and under the strict policy.
    var SUBSCRIBE_WAIT_MS = 20000;
    var CONNECT_WAIT_MS = 45000;
    var everLive = false; // a driver was connected once in this page
    var subscribeTimer = null;
    var connectTimer = null;
    var rtFallback = null; // the current negotiation's way to polling
    function clearConnectTimer() {
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
    }
    function watchConnect(waited) {
      if (!fsm || fsm.isSendable() || fsm.isOffline()) { clearConnectTimer(); return; }
      if (connectTimer || !rtDriver || !browserOnline || fallbackPolicy !== 'lenient') return;
      var step = everLive ? CONNECT_WAIT_MS : CONNECT_WAIT_MS / 4;
      connectTimer = setTimeout(function () {
        connectTimer = null;
        if (!rtDriver) return;
        var all = (waited || 0) + step;
        if (all < CONNECT_WAIT_MS && !(isPanelOpen && isPanelOpen())) watchConnect(all);
        else rtFallback('connect_timeout');
      }, step);
    }

    // ─── Sending without the live connection ───
    // A message is a plain request: it does not wait for the connection
    // longer than DIRECT_WAIT_MS. From then on `transportStore.direct` says
    // that a send may go (chatUI.canSend), until the connection is there or
    // the browser has no network. A send that does not get through ends it:
    // the messages wait, and the next one is tried after a longer time (30 s
    // at most). Once a message went that way, its thread is polled beside
    // the driver until the driver is live, so the answer comes too (not
    // under the strict policy, which polls nothing).
    var DIRECT_WAIT_MS = 3000;
    var MAKING = { connecting: 1, subscribing: 1, reconnecting: 1, waking: 1 };
    var directTimer = null;
    var directWait = DIRECT_WAIT_MS;
    var answerDue = false; // a message went without a live connection, and none came since
    function goDirect() {
      if (directTimer) { clearTimeout(directTimer); directTimer = null; }
      transportStore.set({ direct: true });
      pollBeside();
    }
    function watchDirect() {
      if (!browserOnline || !MAKING[fsm.get()]) {
        if (directTimer) { clearTimeout(directTimer); directTimer = null; }
        directWait = DIRECT_WAIT_MS;
        transportStore.set({ direct: false });
      } else if (!directTimer && !transportStore.get().direct) {
        directTimer = setTimeout(function () {
          directTimer = null;
          if (ctx.sessionToken) goDirect(); else watchDirect();
        }, directWait);
      }
    }
    function pollBeside() {
      function due() { return answerDue && !pollingHandle && MAKING[fsm.get()] && fallbackPolicy === 'lenient'; }
      // The driver may be live by the time the chat module is in.
      if (due()) ensureChatModule(function () { if (due()) startPolling(); });
    }
    /** What became of a request that carried the visitor's message: `ok`, or it did not get through. */
    function sent(ok) {
      if (!fsm) return;
      if (ok) {
        answerDue = !(rtDriver && fsm.isSendable());
        pollBeside();
      } else if (transportStore.get().direct) {
        transportStore.set({ direct: false });
        directWait = Math.min(30000, directWait * 2);
        watchDirect();
      }
    }
    if (fsm) fsm.onChange(function (e) {
      if (e.state === 'connected' && rtDriver) {
        everLive = true;
        answerDue = false;
        stopPolling(); // what ran beside the driver
      }
      watchConnect();
      watchDirect();
      if (subscribeTimer) { clearTimeout(subscribeTimer); subscribeTimer = null; }
      if (e.state !== 'subscribing') return;
      subscribeTimer = setTimeout(function () {
        subscribeTimer = null;
        if (rtFallback) rtFallback('subscribe_timeout');
      }, SUBSCRIBE_WAIT_MS);
    });
    // Driver-level state callback. Drivers report low-level transport state
    // ('idle' | 'connecting' | 'online' | 'reconnecting'); we translate to FSM.
    function onDriverState(driverState, reason) {
      if (!fsm) return;
      var cur = fsm.get();
      if (driverState === 'connecting') {
        if (cur === 'connected' || cur === 'subscribing' || cur === 'degraded') {
          fsm.transition('reconnecting', reason || 'driver:connecting');
        } else if (cur !== 'reconnecting' && cur !== 'connecting') {
          fsm.transition('connecting', reason || 'driver:connecting');
        }
      } else if (driverState === 'online') {
        // If we have an active conversation but no subscribe-completion
        // signal yet, stay in 'subscribing' — a connected socket without a
        // subscribed channel is NOT sendable for that conversation. The
        // driver flips to 'connected' indirectly via onReconnect once the
        // subscribe ack lands (Centrifugo) or when channel SUBSCRIBED
        // event fires (Supabase).
        var cid = fsm.getConversation();
        var hasDriverWithSubscribe = !!(rtDriver && rtDriver.subscribeConversation);
        if (cid && hasDriverWithSubscribe) {
          fsm.transition('subscribing', reason || 'driver:online-pending-sub');
        } else {
          fsm.transition('connected', reason || 'driver:online');
        }
      } else if (driverState === 'reconnecting') {
        fsm.transition('reconnecting', reason || 'driver:reconnecting');
      } else if (driverState === 'idle') {
        // Driver intentionally idle (manual disconnect) — only transition
        // to idle if we initiated it. Otherwise this is a transient drop.
        if (manuallyClosed) fsm.transition('idle', 'driver:idle');
        else fsm.transition('reconnecting', 'driver:dropped');
      }
    }
    // Legacy alias kept for old call sites inside this file.
    function setConnectionState(legacy) {
      // Map legacy strings used inside the polling/online handling code
      // back into FSM transitions. This keeps the rest of createTransport
      // unchanged at the call sites while routing everything through FSM.
      if (!fsm) return;
      if (legacy === 'online') {
        var cid = fsm.getConversation();
        var hasRT = !!(rtDriver && rtDriver.subscribeConversation);
        if (cid && hasRT) fsm.transition('subscribing', 'legacy:online');
        else fsm.transition('connected', 'legacy:online');
      } else if (legacy === 'offline') {
        fsm.transition('offline', 'legacy:offline');
      } else if (legacy === 'connecting') {
        if (fsm.get() !== 'connecting' && fsm.get() !== 'reconnecting') {
          fsm.transition('connecting', 'legacy:connecting');
        }
      } else if (legacy === 'reconnecting') {
        fsm.transition('reconnecting', 'legacy:reconnecting');
      } else if (legacy === 'idle') {
        fsm.transition('idle', 'legacy:idle');
      }
    }

    // ─── Transport state shared by polling + realtime drivers ───
    var pollingHandle = null;
    var lastSuccessAt = 0;
    var consecutiveFailures = 0;
    var browserOnline = (typeof navigator !== 'undefined' && 'onLine' in navigator) ? navigator.onLine : true;
    var subscribedConversation = null;
    var liveConversation = null; // the one this negotiation's driver has confirmed
    var historyLoaded = false;
    var manuallyClosed = false;
    var connectionGeneration = 0;

    // ─── Realtime driver (Phase 3) — drop-in for polling ───
    // When the server resolves vendor=centrifugo, we add a real WS driver alongside.
    // UI/transport contract stays identical; polling is paused while WS owns state.
    var rtDriver = null;
    var fallbackPolicy = 'lenient';
    var resolvedVendor = null; // what the server chose; null until it has answered

    // ─── Capabilities (provider-agnostic). Updated dynamically after resolve.
    var capabilities = {
      driver: 'polling',
      supportsRealtime: false,
      supportsTyping: false,
      supportsPresence: false,
      supportsHistoryLoad: true,
      supportsReconnectSignals: true,
    };

    function ensureChatModule(cb) {
      if (ModuleLoader.modules.chat) return cb(ModuleLoader.modules.chat);
      ModuleLoader.loadFor(ctx, 'chat', 'runtime-chat.js', function (mod) { cb(mod); });
    }

    function ensureResolverModule(cb) {
      if (window.__gs_mod_rt_resolver) return cb(window.__gs_mod_rt_resolver);
      ModuleLoader.loadFor(ctx, 'rt_resolver', 'runtime-rt-resolver.js', function () { cb(window.__gs_mod_rt_resolver); });
    }

    /**
     * Lazy-load the realtime driver matching `vendor` via the resolver.
     * Calls cb(driverModule|null). Driver module exposes `.create(...)`.
     */
    function ensureRealtimeDriver(vendor, cb) {
      ensureResolverModule(function (resolver) {
        if (!resolver || !resolver.isDriverVendor(vendor)) return cb(null);
        var desc = resolver.resolveDriverDescriptor(vendor);
        if (!desc) return cb(null);
        if (window[desc.globalKey]) return cb(window[desc.globalKey]);
        ModuleLoader.loadFor(ctx, 'rt_' + vendor, desc.asset, function () { cb(window[desc.globalKey] || null); });
      });
    }

    /**
     * True while the visitor has explicitly armed "start a new conversation"
     * and no fresh thread exists yet. While armed, NOTHING may adopt an old
     * conversation id: not history bootstrap, not polling's server-resolved
     * cid, not a reconnect replay. Only a real send (or the AI intro) may
     * disarm it, by handing back the id of the thread it just created.
     */
    function freshIntentArmed() {
      // Canonical, module-level source of truth. (Previously this read
      // `chatStore`, which is not in scope here — the guard never ran.)
      return ConvEpoch.isFresh();
    }


    function loadHistory(opts) {
      // Hard guard at the transport boundary (P0-B): a fresh intent must never
      // be able to resurrect the previous thread, whoever calls this.
      if (freshIntentArmed()) {
        if (opts && opts.onResult) opts.onResult({ conversationId: null, messages: [] });
        return;
      }
      // P0-1 — epoch captured at START; the result is dropped if the visitor
      // changed the active conversation context while the request was in
      // flight (start-new, open-other, reset).
      var startEpoch = ConvEpoch.get();
      ensureChatModule(function (mod) {
        if (!mod || !mod.loadHistory) {
          markPollFailure();
          if (opts && opts.onResult) opts.onResult({ conversationId: null, messages: [], failed: true });
          return;
        }
        mod.loadHistory({
          apiBase: ctx.apiBase,
          workspaceId: ctx.workspaceId,
          sessionToken: ctx.sessionToken,
          // Token-aware fetch: proactive refresh + single 401/403 retry.
          // Modules call fetchWith() so an expired token mid-poll never
          // surfaces as a permanent failure to the user.
          fetchWith: ctx.fetchWith,
          onResult: function (result) {
            if (result.failed) markPollFailure();
            else { historyLoaded = true; markPollSuccess(); }
            if (!ConvEpoch.valid(startEpoch) || freshIntentArmed()) {
              if (opts && opts.onResult) opts.onResult({ conversationId: null, messages: [], stale: true });
              return;
            }
            if (opts && opts.onResult) opts.onResult(result);
          },
        });
      });
    }

    /**
     * P0-C / P0-3 — load exactly the named conversation. Explicit selection
     * always wins, never adopts a different thread, and a response that
     * arrives after the visitor already moved on (epoch changed, or another
     * conversation became active) is discarded instead of repainting.
     */
    function loadConversationHistory(cid, opts) {
      if (!cid) {
        if (opts && opts.onResult) opts.onResult({ conversationId: null, messages: [] });
        return;
      }
      var startEpoch = ConvEpoch.get();
      ensureChatModule(function (mod) {
        if (!mod || !mod.loadConversationHistory) {
          markPollFailure();
          if (opts && opts.onResult) opts.onResult({ conversationId: cid, messages: [], failed: true });
          return;
        }
        mod.loadConversationHistory({
          apiBase: ctx.apiBase,
          workspaceId: ctx.workspaceId,
          conversationId: cid,
          operator: operatorQ(),
          ticket: ctx.config.tickets ? 1 : undefined,
          sessionToken: ctx.sessionToken,
          fetchWith: ctx.fetchWith,
          onResult: function (result) {
            if (result.failed) markPollFailure();
            else { historyLoaded = true; markPollSuccess(); }
            if (!ConvEpoch.valid(startEpoch)) {
              if (opts && opts.onStale) opts.onStale(cid);
              return;
            }
            var active = ConvEpoch.activeId();
            if (active && String(active) !== String(cid)) {
              if (opts && opts.onStale) opts.onStale(cid);
              return;
            }
            if (opts && opts.onResult) opts.onResult(result);
          },
        });
      });
    }



    // ─── A conversation's first message goes alone ───
    // What is sent before its answer waits for it, then goes one at a time,
    // in the order written, into the conversation it opened (together, each
    // would open one of its own). One that never answers holds the rest 30 s
    // at most; one that fails leaves the next one to open it. Per epoch: a
    // thread the visitor left keeps its own line.
    var opening = null; // { epoch, cid, next: [[payload, hooks]] }
    function sendMessage(payload, hooks) {
      var epoch = ConvEpoch.get();
      if (opening && opening.epoch === epoch) { opening.next.push([payload, hooks]); return; }
      if (payload.conversationId) { postMessage(payload, hooks, epoch, function () {}); return; }
      opening = { epoch: epoch, cid: null, next: [[payload, hooks]] };
      sendNext(opening);
    }
    function sendNext(line) {
      var next = line.next.shift();
      if (!next) { if (opening === line) opening = null; return; }
      var payload = next[0];
      if (line.cid && !payload.conversationId) {
        payload = Object.assign({}, payload, { conversationId: line.cid, forceNewConversation: false, smartRule: null, aiIntro: null });
      }
      var timer = setTimeout(go, 30000);
      function go() {
        if (!timer) return;
        clearTimeout(timer);
        timer = null;
        sendNext(line);
      }
      postMessage(payload, next[1], line.epoch, function (cid) { if (cid) line.cid = cid; else go(); });
    }

    // `heard`: the conversation this message is in, once known; then nothing, once it is answered.
    function postMessage(payload, hooks, startEpoch, heard) {
      hooks = hooks || {};
      // P0-1 — a send belongs to the conversation context it was issued in
      // (`startEpoch`). If the visitor starts a new thread (or opens another)
      // mid-flight, the reply/ack for the OLD thread must not land in the new one.
      ensureChatModule(function (mod) {
        if (!mod || !mod.sendMessage) {
          if (hooks.onError) hooks.onError('module_unavailable');
          heard();
          return;
        }
        mod.sendMessage({
          apiBase: ctx.apiBase,
          workspaceId: ctx.workspaceId,
          sessionToken: ctx.sessionToken,
          fetchWith: ctx.fetchWith,
          conversationId: payload.conversationId,
          forceNewConversation: !!payload.forceNewConversation,
          // Phase 6b — attachment id flows through to the message endpoint.
          attachmentId: payload.attachmentId || null,
          // The send's idempotency key (stable across its retries), the
          // message it answers and the department the visitor chose: the
          // chat module sends all three (runtime-chat.js).
          clientMessageId: payload.clientMessageId || null,
          replyToMessageId: payload.replyToMessageId || null,
          departmentId: payload.departmentId || null,
          smartRule: payload.smartRule || null,
          // The AI greeting on screen before the conversation exists ({ locale }):
          // the server stores its own copy before this first message.
          aiIntro: payload.aiIntro || null,
          // The guided flow it was written in: its path goes before it (createFlows).
          flowRun: payload.flowRun || null,
          uiLanguage: ctx.config.language && ctx.config.language.id,
          tickets: !!ctx.config.tickets,
          pageProduct: pageProductOf(ctx.config),

          text: payload.text,
          onConversation: function (cid) {
            if (cid) heard(cid);
            if (!ConvEpoch.valid(startEpoch)) return;
            if (cid) {
              subscribedConversation = cid;
              // The thread this epoch was waiting for now exists.
              ConvEpoch.adopt(cid);
              if (rtDriver && rtDriver.subscribeConversation) rtDriver.subscribeConversation(cid);
            }
            if (hooks.onConversation) hooks.onConversation(cid);
          },
          // Phase 7 — backend confirmation. Carries the canonical message id
          // so the widget can transition its optimistic bubble to "sent".
          onAccepted: function (info) {
            if (ConvEpoch.valid(startEpoch) && hooks.onAccepted) hooks.onAccepted(info || {});
            heard();
          },
          onReply: function (reply) {
            markPollSuccess();
            if (!ConvEpoch.valid(startEpoch)) return;
            if (hooks.onReply) hooks.onReply(reply);
          },
          onError: function (err) {
            markPollFailure();
            // Also when the visitor has left that thread: its words wait for them.
            if (err && err.code === 'ticket_closed' && ctx.tickets) ctx.tickets.ended(payload, err.ticket);
            else if (ConvEpoch.valid(startEpoch) && hooks.onError) hooks.onError(err);
            heard();
          },
        });
      });
    }


    function markPollSuccess() {
      lastSuccessAt = Date.now();
      consecutiveFailures = 0;
      // While realtime owns the connection state, REST success doesn't flip it.
      if (browserOnline && !rtDriver) setConnectionState('online');
    }
    function markPollFailure() {
      consecutiveFailures += 1;
      if (!browserOnline) {
        setConnectionState('offline');
        return;
      }
      if (rtDriver) return; // realtime driver owns connection state
      var cur = transportStore.get().connectionState;
      if (cur === 'connecting') {
        setConnectionState('reconnecting');
      } else if (cur === 'online' && consecutiveFailures >= 2) {
        setConnectionState('reconnecting');
      }
    }

    function subscribeConversation(cid) {
      if (!cid) return;
      if (subscribedConversation !== cid) subscribedConversation = cid;
      // Subscribing IS the moment a thread becomes the active context, so
      // this is the single place where the epoch adopts a resolved id.
      ConvEpoch.adopt(cid);
      // Canonical cid lives in the FSM — survives driver swaps, BFCache
      // restores, and rt→polling fallbacks. Any future driver reload
      // re-subscribes from this value, eliminating the lost-subscription race.
      if (fsm) fsm.setConversation(cid);
      if (rtDriver && rtDriver.subscribeConversation) rtDriver.subscribeConversation(cid);
    }

    function unsubscribeConversation(cid) {
      if (subscribedConversation === cid) subscribedConversation = null;
      if (liveConversation === cid) liveConversation = null;
      if (fsm && fsm.getConversation() === cid) {
        fsm.setConversation(null);
        // Left while its subscription was on its way: no ack will come, and
        // the connection itself is up.
        if (fsm.get() === 'subscribing') fsm.transition('connected', 'unsubscribed');
      }
      if (rtDriver && rtDriver.unsubscribeConversation) rtDriver.unsubscribeConversation(cid);
    }

    function startPolling() {
      if (manuallyClosed) return;
      var generation = connectionGeneration;
      var polledStatus = null; // the polled conversation's, as /poll last gave it
      ensureChatModule(function (mod) {
        if (manuallyClosed || generation !== connectionGeneration || !mod || !mod.startPolling) return;
        if (pollingHandle && pollingHandle.stop) pollingHandle.stop();
        pollingHandle = mod.startPolling({
          apiBase: ctx.apiBase,
          workspaceId: ctx.workspaceId,
          sessionToken: ctx.sessionToken,
          fetchWith: ctx.fetchWith,
          // Full cadence while the tab is in the foreground; back off to a
          // much slower poll while it's hidden — nothing about a background
          // tab needs sub-5s message latency, and this is the one recurring
          // network loop in the codebase that wasn't already visibility-
          // aware (the loader's heartbeat and presence socket already are).
          // Re-evaluated before every tick, so foregrounding the tab snaps
          // the very next poll back to 4s with no reconnect/re-negotiation.
          getInterval: function () {
            if (typeof document !== 'undefined' && document.hidden) return 60000;
            return isPanelOpen && isPanelOpen() ? 4000 : 20000;
          },
          getConversationId: function () { return subscribedConversation; },
          onConversation: function (cid, status, team) {
            polledStatus = status;
            emit('team', { conversation_id: cid, team: team });
            // P0-B — while a fresh intent is armed the poll runs without a
            // cid, so the server answers with the visitor's PREVIOUS thread.
            // Adopting it here is exactly the resurrection bug; refuse.
            if (freshIntentArmed() && !subscribedConversation) {
              // One conversation: Core may take a live one.
              emit('live', { conversationId: cid, status: status });
              return;
            }
            if (cid) subscribedConversation = cid;
          },
          onMessages: function (msgs) {
            markPollSuccess();
            if (freshIntentArmed() && !subscribedConversation) return;
            // P0-4 — a frame only reaches the view when the ACTIVE
            // conversation owns it (emit's filter). Untargeted frames stay
            // allowed; the others still count as unread (a thread read from
            // history while the polled one gets a reply). /poll names its
            // conversation at the top only (onConversation, just before):
            // each row is stamped with it, so a past conversation read
            // meanwhile (never polled) never takes the polled one's rows,
            // and its status goes along (a closed one is never adopted).
            var pc = subscribedConversation;
            if (msgs && msgs.length) emit('message', { status: polledStatus, messages: msgs.map(function (m) {
              return m && pc && !frameConversationId(m) ? Object.assign({}, m, { conversation_id: pc }) : m;
            }) });
          },


          onTick: function (ok) { if (ok) markPollSuccess(); else markPollFailure(); },
          // The server refuses this conversation: the next tick asks without
          // it, and the chat lets go of it (its own listener).
          onConversationDenied: function (deniedCid) {
            if (subscribedConversation !== deniedCid) return;
            unsubscribeConversation(deniedCid);
            emit('denied', { conversationId: deniedCid });
          },
        });
      });
    }
    function stopPolling() {
      if (pollingHandle && pollingHandle.stop) {
        pollingHandle.stop();
        pollingHandle = null;
      }
    }

    // The network is back. A poll loop the server chose recovers on its own
    // next tick. Nothing else says a word by itself (a socket that outlived
    // the gap reports no change, and reconnect() starts nothing while there
    // is no network), so it negotiates again, a second later: a network that
    // flaps does it once.
    var ONLINE_SETTLE_MS = 1000;
    var onlineTimer = null;
    function clearOnlineTimer() {
      if (onlineTimer) { clearTimeout(onlineTimer); onlineTimer = null; }
    }
    function handleBrowserOnline() {
      browserOnline = true;
      setConnectionState('reconnecting');
      clearOnlineTimer();
      if (pollingHandle && resolvedVendor === 'polling_builtin') return;
      onlineTimer = setTimeout(function () {
        onlineTimer = null;
        if (!fsm || !fsm.isSendable()) reconnect(); // the driver may have come back by itself
      }, ONLINE_SETTLE_MS);
    }
    function handleBrowserOffline() {
      browserOnline = false;
      clearOnlineTimer();
      setConnectionState('offline');
    }

    // ─── Back to realtime ───
    // While polling stands in for realtime (it failed, or the server says it
    // is away) realtime is tried again: when the visitor comes back to the
    // tab, and by itself after about 4 minutes, each later try of the visit
    // after a longer wait (30 minutes at most), spread out because an outage
    // sends every visitor here at once. The loop and every send go on as they
    // are until the new connection is live on the conversation on screen
    // (goesLive, below); one that does not get there is let go.
    var RETRY_MIN_MS = 4 * 60000;
    var RETRY_MAX_MS = 30 * 60000;
    var retryTimer = null; // the next try, or the time left to the one under way
    var retryAt = 0;       // when the wait for the next try began (0: nothing to try)
    var retries = 0;
    var attempt = null;    // the try under way, one at a time: { driver, cid } (the conversation it subscribes)
    function stopRetrying() {
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      var tried = attempt && attempt.driver;
      attempt = null;
      retryAt = 0;
      if (tried && tried !== rtDriver) { try { tried.disconnect(); } catch (_) {} }
    }
    function retryLater() {
      stopRetrying();
      retryAt = Date.now();
      var wait = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * Math.pow(2, retries++));
      retryTimer = setTimeout(retryRealtime, Math.round(wait * (0.75 + Math.random() * 0.5)));
    }
    function retryRealtime() {
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      if (document.hidden) return; // once the visitor is back
      attempt = { driver: null, cid: null };
      retryTimer = setTimeout(retryLater, CONNECT_WAIT_MS);
      resolveRealtimeAndStart('reconnect', attempt);
    }
    // (A connection that is down starts over when the tab is seen again: triggerWake.)
    function handleTabVisible() {
      if (document.visibilityState !== 'visible' || !retryAt || attempt || Date.now() - retryAt < 60000) return;
      if (fsm && (fsm.get() === 'connected' || fsm.get() === 'connecting')) retryRealtime();
    }

    // ─── Realtime resolver: ask backend which transport to use ───
    //
    // Backend returns one of:
    //   { vendor: 'centrifugo', ws_url, token, expires_at, capabilities, ... }
    //   { vendor: 'supabase',   supabase_url, anon_key, capabilities, ... }
    //   { vendor: 'polling_builtin', capabilities }
    //   { vendor: 'disabled',        capabilities }
    //
    // Driver vendors ('centrifugo', 'supabase') are dispatched through the
    // resolver module + driver-specific runtime script. Non-driver vendors
    // ('polling_builtin', 'disabled') are handled inline.
    //
    // `again`: a try beside the polling that stands in for realtime (above).
    function resolveRealtimeAndStart(intent, again) {
      var generation = connectionGeneration;
      if (!again) liveConversation = null;
      function stale() {
        return manuallyClosed || generation !== connectionGeneration || !!again && attempt !== again;
      }
      // Every vendor's path below starts with the resolver script: fetch it
      // alongside the request instead of after it.
      ensureResolverModule(function () {});
      var url = ctx.apiBase + '/api/realtime/connect';
      // Use the token-aware wrapper — realtime resolve is one of the most
      // expensive widget bootstraps and a stale token here would otherwise
      // poison every downstream subscribe attempt.
      // intent: 'initial' (connect()) or 'reconnect' (forced reconnect()
      // after a background sleep / dead socket) — the caller declares which.
      ctx.fetchWith(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspace_id: ctx.workspaceId, intent: intent || 'initial' }),
      })
        .then(function (r) { return r.json(); })
        .then(function (resolved) {
          if (stale()) return;
          // Phase 6C — refresh the policy snapshot from the realtime
          // negotiation BEFORE we decide which transport to start. The
          // backend may flip force_polling to true even if the lock /
          // priority would otherwise yield centrifugo.
          if (resolved && resolved.effective_policy) {
            Policy.set(resolved.effective_policy);
          }
          // If policy says force polling, do not even attempt a real
          // realtime driver — drop straight into polling. The backend
          // already returns vendor: 'polling_builtin' in that case, but
          // be defensive in case an older server omits the override.
          if (Policy.forcePolling()) {
            resolved = resolved || {};
            resolved.vendor = 'polling_builtin';
          }
          var vendor = (resolved && resolved.vendor) || 'polling_builtin';
          // Polling (or nothing) in place of realtime for now, not the platform's choice.
          var standsIn = !(resolved && resolved.vendor) || resolved.source === 'fallback';
          function take() {
            resolvedVendor = vendor;
            fallbackPolicy = (resolved && resolved.fallback_policy) || 'lenient';
            if (resolved && resolved.capabilities) {
              for (var k in resolved.capabilities) {
                if (Object.prototype.hasOwnProperty.call(resolved.capabilities, k)) {
                  capabilities[k] = resolved.capabilities[k];
                }
              }
              capabilities.driver = resolvedVendor;
            }
          }
          if (!again) take();

          function fallback(reason) {
            if (manuallyClosed || generation !== connectionGeneration) return;
            Util.warn('[transport] realtime fallback:', reason);
            // Tear down the realtime driver — it lost; polling owns state now.
            if (rtDriver) {
              try { rtDriver.disconnect && rtDriver.disconnect(); } catch (_) {}
              rtDriver = null;
            }
            capabilities.driver = 'polling';
            capabilities.supportsRealtime = false;
            capabilities.supportsTyping = false;
            capabilities.supportsPresence = false;
            if (fallbackPolicy === 'lenient') {
              startPolling();
              retryLater();
              // FSM: 'degraded' makes the fallback explicit. Composer stays
              // sendable (polling can deliver), but diagnostics + future
              // recovery hooks know we are NOT on the primary path.
              if (fsm && fsm.get() !== 'degraded') {
                fsm.transition('degraded', 'fallback:' + (reason || 'rt_failed'));
              }
            } else {
              if (fsm) fsm.transition('offline', 'strict_fallback:' + (reason || 'rt_failed'));
              else setConnectionState('offline');
            }
          }
          if (!again) rtFallback = fallback;
          var failed = again ? retryLater : fallback;

          // Vendor needs a real driver module — load via resolver.
          ensureResolverModule(function (resolver) {
            if (stale()) return;
            var isDriverVendor = !!(resolver && resolver.isDriverVendor(vendor));

            if (isDriverVendor) {
              // Per-vendor minimal config sanity check before loading.
              if (vendor === 'centrifugo' && !(resolved.token && resolved.ws_url)) {
                failed('centrifugo_config_missing');
                return;
              }
              if (vendor === 'supabase' && !(resolved.supabase_url && resolved.anon_key)) {
                failed('supabase_config_missing');
                return;
              }

              ensureRealtimeDriver(vendor, function (mod) {
                if (stale()) return;
                if (!mod || !mod.create) {
                  failed(vendor + '_module_load_failed');
                  return;
                }
                var hooks = {
                  onConnectionState: function (s) { onDriverState(s, vendor); },
                  onMessage: function (e) { emit('message', e); },
                  onTyping: function (e) { emit('typing', e); },
                  onPresence: function (e) { emit('presence', e); },
                  // A message's reactions changed (runtime-late.js; nothing without it).
                  onReaction: function (p) { ext('reaction', p); },
                  // The team has the chat, or the AI has it again (server publish.ts chat_team).
                  onTeam: function (p) { emit('team', p); },
                  // An operator read the visitor's messages (server visitorSeen.ts).
                  onSeen: function (p) { emit('seen', p); },
                  onReconnect: function () { emit('reconnect', {}); },
                  // Subscribe-ack from the driver — proves the per-conversation
                  // channel is live and the visitor is sendable. This is the
                  // ONLY signal that completes 'subscribing' → 'connected'
                  // after refresh. Without it the FSM would hang in
                  // 'subscribing' (incoming pushes still work, but composer
                  // stays disabled because BUSY[subscribing]=1).
                  onSubscribed: function (e) {
                    if (!fsm) return;
                    var cur = fsm.get();
                    var activeCid = fsm.getConversation();
                    // Only complete if this ack is for the active conversation
                    // (or the driver didn't tell us which one — be permissive).
                    if (e && e.conversationId && activeCid && e.conversationId !== activeCid) return;
                    var before = waysBack;
                    if (cur === 'connecting' || cur === 'subscribing' || cur === 'reconnecting' || cur === 'waking' || cur === 'degraded') {
                      fsm.transition('connected', 'driver:subscribed');
                    }
                    // Live from here on. What was published between the
                    // thread's history and this ack is in neither: the UI
                    // reads it, unless a 'reconnect' has it read anyway.
                    if (!activeCid || activeCid === liveConversation) return;
                    liveConversation = activeCid;
                    if (!(e && e.reconnected) && before === waysBack) emit('subscribed', { conversationId: activeCid });
                  },
                  fallbackToPolling: fallback,
                };
                // Canonical conversation. FSM is the source of truth for the
                // active cid — it survives driver swaps and BFCache restores,
                // so a freshly loaded driver always binds the right channel.
                function conversationNow() { return (fsm && fsm.getConversation()) || subscribedConversation; }
                // A try beside polling is heard from the moment it is live on
                // the conversation on screen (which may have changed since it
                // started): it takes over from the loop then.
                function goesLive(name, e) {
                  if (!again || attempt !== again) return false;
                  if (name === 'fallbackToPolling' || e === 'reconnecting') {
                    // Once the driver is done with what it is in the middle of.
                    setTimeout(function () { if (attempt === again) retryLater(); }, 0);
                    return false;
                  }
                  if (name !== 'onSubscribed' && e !== 'online') return false;
                  var cid = conversationNow();
                  var moved = again.cid !== cid;
                  if (moved) {
                    if (again.cid) driver.unsubscribeConversation(again.cid);
                    again.cid = cid;
                    if (cid) driver.subscribeConversation(cid);
                  }
                  if (cid && (moved || name !== 'onSubscribed')) return false;
                  rtDriver = driver;
                  stopRetrying();
                  stopPolling();
                  take();
                  rtFallback = fallback;
                  liveConversation = null; // its thread is read for what came between
                  return true;
                }
                // A driver that was replaced has no more say (its socket may
                // close long after the new one is up).
                var driver = null;
                Object.keys(hooks).forEach(function (name) {
                  var hook = hooks[name];
                  hooks[name] = function (e) { if (driver && (rtDriver === driver || goesLive(name, e))) hook(e); };
                });
                driver = mod.create(ctx, resolved, hooks);
                var cidNow = conversationNow();
                if (again) { again.driver = driver; again.cid = cidNow; }
                else rtDriver = driver;
                driver.connect();
                if (!again) watchConnect();
                if (cidNow) {
                  subscribedConversation = cidNow;
                  driver.subscribeConversation(cidNow);
                }
              });
              return;
            }

            if (again) {
              if (standsIn || !resolver) retryLater(); else stopRetrying();
              return;
            }

            if (vendor === 'disabled') {
              // Realtime disabled by admin — REST history still works on demand.
              setConnectionState('offline');
              return;
            }

            // polling_builtin (default / fallback) or any unknown vendor.
            startPolling();
            if (standsIn || !resolver) retryLater();
          });
        })
        .catch(function (err) {
          if (stale()) return;
          if (again) { retryLater(); return; }
          // Resolver itself failed → conservative fallback to polling.
          Util.warn('[transport] resolver error, fallback to polling:', err);
          startPolling();
          retryLater();
        });
    }

    function connect() {
      connectionGeneration++;
      manuallyClosed = false;
      consecutiveFailures = 0;
      lastSuccessAt = 0;
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('online', handleBrowserOnline);
        window.addEventListener('offline', handleBrowserOffline);
        document.addEventListener('visibilitychange', handleTabVisible);
      }
      // Read now that the events are heard: it may have changed since init.
      browserOnline = (typeof navigator === 'undefined') ? true : navigator.onLine !== false;
      if (fsm) {
        if (fsm.get() !== 'connecting' && fsm.get() !== 'reconnecting' && fsm.get() !== 'subscribing') {
          fsm.transition('connecting', 'connect');
        }
        // From 'connecting': the first state ('restoring_session') leads nowhere else.
        if (!browserOnline) fsm.transition('offline', 'connect:no-network');
      } else {
        setConnectionState(browserOnline ? 'connecting' : 'offline');
      }
      resolveRealtimeAndStart('initial');
    }
    function disconnect() {
      connectionGeneration++;
      manuallyClosed = true;
      clearOnlineTimer();
      stopRetrying();
      stopPolling();
      if (rtDriver && rtDriver.disconnect) {
        try { rtDriver.disconnect(); } catch (_) {}
        rtDriver = null;
      }
      if (typeof window !== 'undefined' && window.removeEventListener) {
        window.removeEventListener('online', handleBrowserOnline);
        window.removeEventListener('offline', handleBrowserOffline);
        document.removeEventListener('visibilitychange', handleTabVisible);
      }
      if (fsm) fsm.transition('idle', 'disconnect');
      else setConnectionState('idle');
    }

    /**
     * Force a clean reconnect cycle. Used after the page returns from a
     * long background sleep (visibilitychange / pageshow) where the
     * realtime socket may have died silently and the token may have been
     * disabled by max-failure backoff. Idempotent — safe to call multiple
     * times.
     */
    function reconnect() {
      // ── Guard: do not yank an in-flight bootstrap/connect/subscribe.
      //    The wake handler already enforces this, but second-line
      //    defense here protects against any other caller (debug
      //    tooling, future code paths) from dropping a live handshake.
      if (fsm) {
        var preState = fsm.get();
        if (preState === 'bootstrapping' || preState === 'restoring_session' ||
            preState === 'connecting'    || preState === 'subscribing') {
          Util.log('[transport] reconnect skipped — handshake in flight (' + preState + ')');
          return;
        }
      }
      Util.log('[transport] forced reconnect');
      clearOnlineTimer();
      clearConnectTimer(); // the new driver has its own time
      stopRetrying();
      retries = 0;
      cameBack = true;
      connectionGeneration++;
      manuallyClosed = false;
      try {
        if (rtDriver && rtDriver.disconnect) rtDriver.disconnect();
      } catch (_) {}
      rtDriver = null;
      stopPolling();
      consecutiveFailures = 0;
      lastSuccessAt = 0;
      browserOnline = (typeof navigator === 'undefined') ? true : navigator.onLine !== false;
      if (!browserOnline) {
        if (fsm) fsm.transition('offline', 'reconnect:no-network');
        else setConnectionState('offline');
        return;
      }
      if (fsm) {
        // Honor an externally-set 'waking' state — the lifecycle controller
        // sets it before calling reconnect() so diagnostics + UI can
        // distinguish wake-from-sleep from initial connect / outage.
        var cur = fsm.get();
        if (cur !== 'waking' && cur !== 'connecting' && cur !== 'reconnecting' && cur !== 'subscribing') {
          fsm.transition('connecting', 'reconnect');
        }
      } else {
        setConnectionState('connecting');
      }
      if (transportStore.get().direct) pollBeside();
      resolveRealtimeAndStart('reconnect');
    }

    // ─── Typing — delegated to realtime driver if available, no-op otherwise.
    function sendTyping(payload) {
      if (rtDriver && rtDriver.sendTyping) rtDriver.sendTyping(payload);
    }

    return {
      connect: connect,
      disconnect: disconnect,
      reconnect: reconnect,
      pollNow: function () { if (pollingHandle && pollingHandle.pollNow) pollingHandle.pollNow(); },
      subscribeConversation: subscribeConversation,
      unsubscribeConversation: unsubscribeConversation,
      sendMessage: sendMessage,
      sendTyping: sendTyping,
      loadHistory: loadHistory,
      loadConversationHistory: loadConversationHistory,
      // The visitor does not wait for the live connection ("Try again" on a
      // waiting message): what waits goes now.
      retryNow: function () { if (browserOnline && fsm && MAKING[fsm.get()]) goDirect(); },
      sent: sent,

      on: on,
      getDriverName: function () { return capabilities.driver; },
      getCapabilities: function () {
        var copy = {};
        for (var k in capabilities) {
          if (Object.prototype.hasOwnProperty.call(capabilities, k)) copy[k] = capabilities[k];
        }
        return copy;
      },
      hasCapability: function (key) { return !!capabilities[key]; },
    };
  }

  // ════════════════════════════════════════════════════════════════════
  // Identity layer — server-driven, cookie-backed (UNCHANGED security model)
  // ════════════════════════════════════════════════════════════════════
  function createIdentity(ctx, identityStore, t) {
    // The platform policy (config.preChat, configSnapshot.ts buildPreChatConfig)
    // when /identity/me cannot be read: a field forced on is asked and
    // required, one forced off never asked; the defaults ask name and email
    // (required) and the phone (optional), as a workspace without its own
    // form is asked.
    function configFallback() {
      var pc = ctx.config.preChat || {};
      function on(key) {
        var f = pc[key] || {};
        return !!f.enabled;
      }
      function forced(key) { return (pc[key] || {}).mode === 'force_on'; }
      return {
        ask_name: on('name'), ask_email: on('email'), ask_phone: on('phone'),
        require_name: on('name'), require_email: on('email'), require_phone: forced('phone'),
        verify_email: false, verify_phone: false,
        // Offline fallback keeps the historical (safest) timing.
        timing: 'after_handoff',

      };
    }

    var identityRequest = 0;
    function fetchMe(cb) {
      var request = ++identityRequest;
      if (!ctx.apiBase || !ctx.workspaceId) {
        identityStore.set({ loaded: true });
        if (cb) cb(false);
        return;
      }
      ctx.fetchWith(
        ctx.apiBase + '/api/widget/identity/me?workspace_id=' + encodeURIComponent(ctx.workspaceId),
        {}
      )
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, body: j }; }); })
        .then(function (res) {
          if (request !== identityRequest) { if (cb) cb(false); return; }
          if (res.ok && res.body) {
            identityStore.set({
              loaded: true,
              identityState: res.body.identity_state || 'anonymous',
              contact: res.body.contact || null,
              prechat: res.body.prechat || configFallback(),
            });
          } else {
            identityStore.set({
              loaded: true,
              identityState: 'anonymous',
              contact: null,
              prechat: configFallback(),
            });
          }
          // Never log identityStore.get() directly — it carries contact.name/
          // email/phone plus visitor/session ids. Redacted, minimal summary
          // only; a developer who genuinely needs the raw contact for a
          // specific diagnostic can read identityStore.get() themselves from
          // devtools, deliberately, one visitor at a time.
          var _ids = identityStore.get();
          Util.log('identity resolved', {
            loaded: !!_ids.loaded,
            identityState: _ids.identityState || 'anonymous',
            hasContact: !!_ids.contact,
          });
          if (cb) cb(true);
        })
        .catch(function () {
          if (request !== identityRequest) { if (cb) cb(false); return; }
          identityStore.set({
            loaded: true,
            identityState: 'anonymous',
            contact: null,
            prechat: configFallback(),
          });
          if (cb) cb(false);
        });
    }

    // ── The privacy line of the visitor's forms (P-01) ──
    // `prechat.privacy` from /identity/me: { text, url, consent } while the
    // workspace shows one (Widget → Pre-chat form), else absent. Core draws
    // it above the button of every pre-chat and leave-a-message form, in
    // every template (WIDGET_TEMPLATE_RULES.md §4): the owner's sentence (or
    // the widget's own, prechatPrivacy), the policy link, and with `consent`
    // a box the visitor ticks before sending (the server refuses the form
    // without it).
    var privacyAccepted = false;
    var privacyBox = null; // the line drawn last (the form on screen)
    var consentRefused = false; // a send stopped for the box: a repaint says so again
    function privacy() {
      var p = identityStore.get().prechat;
      return (p && p.privacy) || null;
    }
    function consentMissing() {
      var p = privacy();
      return !!(p && p.consent && !privacyAccepted);
    }
    /**
     * Puts the privacy line into `scope` (a form), before `before` (its
     * button row) or at its end. A template that draws [data-prechat-privacy]
     * itself keeps its own; a repaint keeps the tick.
     */
    function privacyInto(scope, before) {
      var p = privacy();
      if (!p || !scope || scope.querySelector('[data-prechat-privacy]')) return null;
      var box = privacyLine(p, t);
      var cb = box.querySelector('[data-prechat-consent]');
      if (cb) {
        cb.checked = privacyAccepted;
        cb.addEventListener('change', function () {
          privacyAccepted = !!cb.checked;
          if (privacyAccepted) consentError(box, '');
        });
      }
      if (before && before.parentNode === scope) scope.insertBefore(box, before);
      else scope.appendChild(box);
      privacyBox = box;
      if (consentRefused && !privacyAccepted) consentError(box, t('privacyConsentRequired'), true);
      return box;
    }
    /** Says (or clears) "tick the box to continue" in the privacy line `box`. */
    function consentError(box, msg, keepFocus) {
      consentRefused = !!msg;
      if (!box) return;
      var cb = box.querySelector('[data-prechat-consent]');
      if (cb) cb.setAttribute('aria-invalid', msg ? 'true' : 'false');
      var el = box.querySelector('[data-err="privacy"]');
      if (!el && msg) {
        el = document.createElement('div');
        el.className = 'prechat-error err visible';
        el.setAttribute('data-err', 'privacy');
        el.setAttribute('role', 'alert');
        box.appendChild(el);
      }
      if (el) el.textContent = msg || '';
      if (msg && cb && !keepFocus) try { cb.focus(); } catch (_) {}
    }

    function submitPrechat(payload, cb) {
      // The consent box is ticked first (the server would refuse the form).
      if (consentMissing()) {
        consentError(privacyBox && privacyBox.isConnected ? privacyBox : null, t('privacyConsentRequired'));
        if (cb) cb(false, { error: 'privacy_consent_required', field: 'privacy' });
        return;
      }
      ctx.fetchWith(ctx.apiBase + '/api/widget/identity/prechat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: ctx.workspaceId,
          name: payload.name || null,
          email: payload.email || null,
          phone: payload.phone ? Util.asciiDigits(payload.phone) : null,
          privacy_consent: privacyAccepted || undefined,
          // The workspace's own fields, asked with these (createForms).
          form: payload.form,
        }),
      })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); })
        .then(function (res) {
          // The refusal with its status, so the form can say why (429, 5xx).
          if (!res.ok) { if (cb) cb(false, Object.assign({ status: res.status }, res.body || {})); return; }
          var prev = identityStore.get().contact || {};
          identityStore.set({
            identityState: 'identified',
            contact: {
              id: res.body.contact_id,
              name: payload.name || prev.name || null,
              email: payload.email || prev.email || null,
              phone: payload.phone || prev.phone || null,
            },
          });
          if (cb) cb(true, res.body);
        })
        .catch(function (err) { if (cb) cb(false, { error: 'network', _e: err }); });
    }

    function isAsked(field) {
      var p = identityStore.get().prechat;
      return !!(p && p['ask_' + field]);
    }
    // A field is required only while it is asked: one the form does not draw
    // can never block the visitor (the server reads it the same way).
    function isRequired(field) {
      var p = identityStore.get().prechat;
      return !!(p && p['ask_' + field] && p['require_' + field]);
    }
    // Owner-configured timing: 'always' | 'after_handoff' | 'never'.
    // Unknown/absent values fall back to the historical behaviour so an old
    // bootstrap payload can never change what the visitor sees.
    function prechatTiming() {
      var p = identityStore.get().prechat;
      var v = p && p.timing;
      return (v === 'always' || v === 'after_handoff' || v === 'never') ? v : 'after_handoff';
    }
    function needsPrechat() {
      var s = identityStore.get();
      if (s.identityState === 'identified') return false;
      if (!s.prechat) return false;
      if (prechatTiming() === 'never') return false;
      // Show pre-chat whenever any field is asked. Required fields gate
      // submission inside the form; optional fields can be skipped.
      // The workspace's own fields alone are a form too.
      return !!(s.prechat.ask_name || s.prechat.ask_email || s.prechat.ask_phone || (ctx.config.forms || {}).prechat);
    }

    // Contextual pre-chat decision (spec §4) — the flow the visitor is
    // actually in decides whether pre-chat applies; field-presence alone
    // (needsPrechat()) is necessary but not sufficient.
    //   'ai_entry'        — AI is effectively visitor-facing and this is a
    //                        brand-new conversation with no messages yet.
    //                        Shown only when the owner picked timing
    //                        'always'; with 'after_handoff' the visitor
    //                        goes straight into AI chat with zero friction.
    //   'ai_handoff'      — AI already handed off (or is mid-conversation);
    //                        normal field-presence rules apply.
    //   'human_entry'     — AI is off/unavailable; normal field-presence
    //                        rules apply (a human is already involved, so
    //                        'after_handoff' shows the form here too).
    //   'offline_contact' — owns its own dedicated field set
    //                        (renderContactFallback) and never calls this.
    function shouldRequirePrechat(flow) {
      var timing = prechatTiming();
      if (timing === 'never') return false;
      if (flow === 'ai_entry' && timing !== 'always') return false;
      return needsPrechat();
    }


    return {
      fetchMe: fetchMe,
      submitPrechat: submitPrechat,
      isAsked: isAsked,
      isRequired: isRequired,
      shouldRequirePrechat: shouldRequirePrechat,
      needsPrechat: needsPrechat,
      prechatTiming: prechatTiming,
      privacy: privacy,
      privacyInto: privacyInto,
      consentMissing: consentMissing,
      consentError: consentError,
      privacyAccepted: function () { return privacyAccepted; },
    };
  }

  // ════════════════════════════════════════════════════════════════════
  // UI.Notify — connection banner + launcher unread badge + in-shell toast
  //             + optional sound + document.title indicator.
  //
  // Rules (Phase 4):
  //   - Driven ONLY by transport.on('message') flow upstream — this module
  //     never fetches, never queues, never duplicates messages.
  //   - All UI lives inside the Shadow DOM (toast appended next to launcher
  //     via the shell's shadowRoot). No browser Notifications API.
  //   - Sound only after a real user interaction (browser autoplay policy).
  //     Disabled by default; toggled via uiPrefsStore.soundEnabled.
  //   - document.title is the only host-page surface we touch: the count goes
  //     in front of the page's own title and is taken off when unread → 0.
  // ════════════════════════════════════════════════════════════════════
  function createNotify(ctx, transportStore, notifyStore, uiPrefsStore, shellStore, t) {
    var bannerEl = null;
    var toastEl = null;
    var toastTimer = null;
    var shadowRoot = (ctx.shell && ctx.shell.shadowRoot) ||
      (ctx.shell && ctx.shell.shellEl && ctx.shell.shellEl.shadowRoot) || null;

    // ─── document.title: the count in front of the page's own title ───
    var originalTitle = '';
    var countedTitle = null; // the title as it read with our count on it, null without one
    function applyTitle(unread) {
      if (typeof document === 'undefined') return;
      var ours = countedTitle !== null && document.title === countedTitle;
      // Anything else is the page's own (a single-page site wrote its next
      // page's meanwhile): the count goes in front of that one from now on.
      if (!ours) originalTitle = document.title;
      if (unread > 0) {
        document.title = '(' + (unread > 9 ? '9+' : unread) + ') ' + originalTitle;
        countedTitle = document.title;
      } else {
        if (ours) document.title = originalTitle;
        countedTitle = null;
      }
    }

    // ─── Sound (lazy, gated by user interaction + uiPrefsStore) ───
    var audioCtx = null;
    var userInteracted = false;
    function markUserInteracted() { userInteracted = true; }
    if (typeof window !== 'undefined') {
      var once = { once: true, capture: true };
      window.addEventListener('pointerdown', markUserInteracted, once);
      window.addEventListener('keydown', markUserInteracted, once);
      window.addEventListener('touchstart', markUserInteracted, once);
    }
    function ensureAudioCtx() {
      try {
        var Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return null;
        if (!audioCtx) audioCtx = new Ctx();
        if (audioCtx.state === 'suspended' && audioCtx.resume) {
          try { audioCtx.resume(); } catch (_) {}
        }
        return audioCtx;
      } catch (_) { return null; }
    }
    /**
     * Soft two-note chime for incoming operator messages.
     * E5 → A5, sine, gentle envelope. Pleasant, non-aggressive.
     */
    function playBeep() {
      if (!uiPrefsStore.get().soundEnabled) return;
      if (!userInteracted) return;
      var ctx = ensureAudioCtx();
      if (!ctx) return;
      try {
        var t0 = ctx.currentTime;
        var notes = [
          { f: 659.25, at: 0.00, dur: 0.22 }, // E5
          { f: 880.00, at: 0.14, dur: 0.30 }, // A5
        ];
        for (var i = 0; i < notes.length; i++) {
          var n = notes[i];
          var osc = ctx.createOscillator();
          var gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(n.f, t0 + n.at);
          gain.gain.setValueAtTime(0.0001, t0 + n.at);
          gain.gain.exponentialRampToValueAtTime(0.16, t0 + n.at + 0.025);
          gain.gain.exponentialRampToValueAtTime(0.0001, t0 + n.at + n.dur);
          osc.connect(gain).connect(ctx.destination);
          osc.start(t0 + n.at);
          osc.stop(t0 + n.at + n.dur + 0.02);
        }
        return true; // it rang (createTabs: one ring for one message)
      } catch (_) { /* never break on audio */ }
    }

    /**
     * Ringtone for incoming call invitations. Loops a short two-tone
     * cadence (classic phone-style: ~1s ring, ~1s rest) until stopped.
     * Honors the same user-interaction + soundEnabled gates as playBeep.
     */
    var ringNodes = null; // { interval, stop() }
    // Tracks whether a ringtone was requested but blocked by the autoplay
    // policy (no user gesture yet). Surfaces a "Tap to enable sound" hint
    // and starts the audio as soon as the visitor interacts with the page.
    var ringPendingUnlock = false;
    var ringFor = null; // the invitation it rings for
    function playRingtone(id) {
      ringFor = id ? String(id) : ringFor || '-';
      if (ringNodes) return; // already ringing
      if (!uiPrefsStore.get().soundEnabled) return;
      if (!userInteracted) {
        ringPendingUnlock = true;
        try { notifyStore.set({ ringPendingUnlock: true }); } catch (_) {}
        Util.log('[gs-widget] ringtone blocked: awaiting user gesture');
        return;
      }
      ringPendingUnlock = false;
      try { notifyStore.set({ ringPendingUnlock: false }); } catch (_) {}
      // One of the visitor's tabs rings (createTabs).
      if (ctx.tabs) ctx.tabs.ring(ringFor, startRing); else startRing();
    }
    function startRing() {
      if (ringNodes || !ringFor) return; // (answered while it waited for its turn)
      var ctx = ensureAudioCtx();
      if (!ctx) return;
      function ringOnce() {
        try {
          var t0 = ctx.currentTime;
          // Two-tone alternation A4↔E5 over ~0.9s, gentle warble.
          var pattern = [
            { f: 440.00, at: 0.00, dur: 0.22 },
            { f: 659.25, at: 0.22, dur: 0.22 },
            { f: 440.00, at: 0.46, dur: 0.22 },
            { f: 659.25, at: 0.68, dur: 0.22 },
          ];
          for (var i = 0; i < pattern.length; i++) {
            var n = pattern[i];
            var osc = ctx.createOscillator();
            var gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(n.f, t0 + n.at);
            gain.gain.setValueAtTime(0.0001, t0 + n.at);
            gain.gain.exponentialRampToValueAtTime(0.14, t0 + n.at + 0.03);
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + n.at + n.dur);
            osc.connect(gain).connect(ctx.destination);
            osc.start(t0 + n.at);
            osc.stop(t0 + n.at + n.dur + 0.02);
          }
        } catch (_) { /* swallow */ }
      }
      ringOnce();
      var interval = setInterval(ringOnce, 1900);
      ringNodes = {
        stop: function () {
          try { clearInterval(interval); } catch (_) {}
          ringNodes = null;
        },
      };
    }
    /** `heard`: another tab of the visitor's said so. `id`: only while it rings for that invitation (a frame may hold an older one beside it). */
    function stopRingtone(reason, heard, id) {
      if (id && ringFor && ringFor !== '-' && ringFor !== String(id)) return;
      if (ringNodes) ringNodes.stop();
      if (ringFor && ctx.tabs && !heard) ctx.tabs.quiet(ringFor);
      ringFor = null;
      ringPendingUnlock = false;
      try { notifyStore.set({ ringPendingUnlock: false }); } catch (_) {}
      Util.log('[gs-widget] ringtone stop', reason || 'unspecified');
    }
    // When the visitor finally interacts with the page after a blocked
    // ringtone request, start it immediately if the call is still pending.
    function tryStartPendingRing() {
      if (!ringPendingUnlock) return;
      ringPendingUnlock = false;
      try { notifyStore.set({ ringPendingUnlock: false }); } catch (_) {}
      // Re-enter playRingtone now that userInteracted is true.
      playRingtone();
    }
    if (typeof window !== 'undefined') {
      var unlockOpts = { capture: true };
      var onAnyInteraction = function () { tryStartPendingRing(); };
      window.addEventListener('pointerdown', onAnyInteraction, unlockOpts);
      window.addEventListener('keydown', onAnyInteraction, unlockOpts);
      window.addEventListener('touchstart', onAnyInteraction, unlockOpts);
    }

    // ─── Toast (Shadow DOM only, lives next to launcher) ───
    function currentPositionClass() {
      var pos = (uiPrefsStore.get() && uiPrefsStore.get().position) === 'bottom-left'
        ? 'bottom-left' : 'bottom-right';
      return pos;
    }
    function ensureToastEl() {
      if (toastEl || !shadowRoot) return toastEl;
      var shellDiv = shadowRoot.querySelector('.shell') || shadowRoot;
      toastEl = document.createElement('div');
      toastEl.className = 'gs-toast ' + currentPositionClass();
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      toastEl.style.display = 'none';
      // Click → open the panel.
      toastEl.addEventListener('click', function () {
        hideToast();
        if (ctx.shell && ctx.shell.shellEl) {
          // Trigger via launcher to reuse loader's open path.
          var btn = shellDiv.querySelector('.launcher');
          if (btn) btn.click();
        }
      });
      shellDiv.appendChild(toastEl);
      // It stays while the pointer is on it (WCAG 2.2.1), 5 s more after.
      toastEl.addEventListener('mouseenter', function () { if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; } });
      toastEl.addEventListener('mouseleave', function () {
        if (toastEl && toastEl.classList.contains('visible')) toastTimer = setTimeout(hideToast, 5000);
      });
      // Keep toast position in sync if widget position ever changes at runtime.
      uiPrefsStore.subscribe(function () {
        if (!toastEl) return;
        toastEl.classList.remove('bottom-right', 'bottom-left');
        toastEl.classList.add(currentPositionClass());
      });
      return toastEl;
    }
    function hideToast() {
      if (!toastEl) return;
      toastEl.classList.remove('visible');
      // Wait for transition before hiding (CSS uses 0.2s)
      setTimeout(function () { if (toastEl && !toastEl.classList.contains('visible')) toastEl.style.display = 'none'; }, 220);
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
    }
    /** `own`: the preview is a sentence of the widget's own (a call invitation, a file), not what someone wrote. */
    function showToast(senderName, preview, own) {
      // Never show toast while panel is open (user is already looking at chat).
      if (shellStore.get().isOpen) return;
      ensureToastEl();
      if (!toastEl) return;
      var name = senderName ? String(senderName) : (ctx.config.brandName || I18n.t(ctx.locale, 'support'));
      var msg = String(preview || '');
      if (msg.length > 90) msg = msg.slice(0, 87) + '…';
      toastEl.innerHTML =
        '<div class="gs-toast-title" dir="auto">' + Util.escapeHtml(name) + '</div>' +
        // Someone's own words read by their first letter; the widget's
        // sentence reads as the widget, whatever letter a name in it begins with.
        '<div class="gs-toast-body"' + (own ? '' : ' dir="auto"') + '>' + Util.escapeHtml(msg) + '</div>';
      toastEl.dir = widgetDir(ctx);
      toastEl.style.display = 'block';
      // Above an open nudge, never on it (its offset counts up from the corner).
      var nudge = toastEl.parentNode.querySelector('.smart-nudge:not([hidden]):not(.leaving)');
      toastEl.style.bottom = nudge && nudge.offsetTop < 0 ? (20 - nudge.offsetTop) + 'px' : '';
      // Force reflow so the transition runs even when replacing content fast.
      void toastEl.offsetWidth;
      toastEl.classList.add('visible');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(hideToast, 5000);
    }

    // ─── Connection status (accessibility only) ───
    //
    // The connection state machine is unchanged. What changed is its
    // PRESENTATION: no visitor-visible banner, toast, inline row or
    // technical copy is ever painted. The state is exposed in exactly two
    // ways, both template-agnostic:
    //   1. a visually-hidden aria-live region (screen readers only), and
    //   2. a normalized `data-conn-state` attribute on the panel, which the
    //      active presentation template styles however it likes.
    // Core builds no template CSS class and no template markup.
    var connPanelEl = null;
    function attach(panel) {
      connPanelEl = panel;
      bannerEl = document.createElement('div');
      bannerEl.className = 'connection-banner sr-only';
      bannerEl.setAttribute('role', 'status');
      bannerEl.setAttribute('aria-live', 'polite');

      var header = panel.querySelector('.header');
      if (header && header.nextSibling) {
        panel.insertBefore(bannerEl, header.nextSibling);
      } else {
        panel.insertBefore(bannerEl, panel.firstChild);
      }
      transportStore.subscribe(renderBanner);
      renderBanner(transportStore.get());

      // Wire global unread → launcher badge + title.
      notifyStore.subscribe(function (s) {
        if (ctx.shell.setUnread) ctx.shell.setUnread(s.totalUnread || 0);
        applyTitle(s.totalUnread || 0);
      });
      // Initial paint (in case state is non-zero on remount).
      var s0 = notifyStore.get();
      if (ctx.shell.setUnread) ctx.shell.setUnread(s0.totalUnread || 0);
      applyTitle(s0.totalUnread || 0);
    }

    function renderBanner(state) {
      var s = state.connectionState;
      // Phase 6C / 7.6 — platform degradation and enforcement modes are still
      // tracked; they now collapse into the single normalized "degraded"
      // state instead of a visible informational line.
      var platformDegraded = false;
      try { platformDegraded = Policy.degraded(); } catch (_) {}

      // Normalized, template-agnostic state name. Core maps every internal
      // transport state onto a tiny visitor-facing vocabulary and NOTHING
      // else: templates must never see 'subscribing', 'auth_expired' etc.
      //   online | connecting | reconnecting | degraded | offline
      var norm;
      if (s === 'offline' || s === 'unavailable' || s === 'failed') norm = 'offline';
      else if (s === 'reconnecting' || s === 'waking') norm = 'reconnecting';
      else if (s === 'connecting' || s === 'subscribing' || s === 'bootstrapping' ||
               s === 'restoring_session' || s === 'auth_expired') norm = 'connecting';
      else if (s === 'degraded') norm = 'degraded';
      else norm = 'online'; // 'connected' and 'idle'
      if (norm === 'online' && platformDegraded) norm = 'degraded';
      try { if (connPanelEl) connPanelEl.setAttribute('data-conn-state', norm); } catch (_) {}

      if (!bannerEl) return;
      // Screen-reader-only. Never visually rendered, never styled by a
      // template — `sr-only` is Core's own utility class.
      bannerEl.className = 'connection-banner sr-only';
      var label = '';
      if (norm === 'offline') label = t('offline');
      else if (norm === 'reconnecting') label = t('reconnecting');
      else if (norm === 'connecting') label = t('connecting');
      else if (norm === 'degraded') label = t('connLimited');
      bannerEl.textContent = label;
    }

    return {
      attach: attach,
      /** The connection line in the language in use now. */
      relabel: function () { renderBanner(transportStore.get()); },
      showToast: showToast,
      hideToast: hideToast,
      playBeep: playBeep,
      playRingtone: playRingtone,
      stopRingtone: stopRingtone,
      // Legacy API kept for the public runtime.setUnread bridge — sets the
      // global counter directly. UI redraws via notifyStore subscription.
      setUnread: function (count) {
        notifyStore.set(function (s) {
          var per = {};
          for (var k in s.perConversation) if (Object.prototype.hasOwnProperty.call(s.perConversation, k)) per[k] = s.perConversation[k];
          return { perConversation: per, totalUnread: Math.max(0, count | 0) };
        });
      },
    };
  }

  // ════════════════════════════════════════════════════════════════════
  // Presence / Availability — Phase 5
  //
  // Resolves whether human help is currently available, completely
  // SEPARATE from transport state (a healthy WS connection does NOT mean
  // an operator is online) and SEPARATE from unread/notification state.
  //
  // Layered inputs (highest priority first):
  //   1. live_chat_enabled === false                  → 'unavailable'
  //   2. business_hours says closed (if enabled)      → 'offline'
  //   3. realtime presence event (if driver supports) → 'online' / 'away' / 'offline'
  //   4. backend snapshot (onlineOperators in config) → 'online' / 'offline'
  //   5. conservative default                         → 'offline'
  //
  // Capability-aware: if transport doesn't emit presence, we never wait
  // for it and never assume online. Polling fallback always produces a
  // valid availability state from the snapshot + business hours.
  // ════════════════════════════════════════════════════════════════════
  function createPresence(ctx, presenceStore, transport, transportStore, t, watching) {
    var availability = (ctx.config && ctx.config.availability) || {};
    var liveChatEnabled = availability.liveChatEnabled !== false;
    // Phase 8 — three-mode shape from server resolver. Legacy two-mode
    // ('contact_fallback'/'accept_messages') still honored for older
    // backends until /config catches up.
    function modeOf(av) {
      var m = av.offlineMode || av.offline_mode;
      if (m === 'hide_widget' || m === 'show_offline_message' || m === 'capture_message') return m;
      return 'capture_message';
    }
    // Phase 8 — server-authoritative state. When present, runtime trusts it
    // and skips client-side hours math. Legacy clients without it fall back
    // to local hours below.
    function stateOf(av) {
      return (av.state === 'online' || av.state === 'offline') ? av.state : null;
    }
    var offlineMode = modeOf(availability);
    var businessHours = availability.businessHours || { enabled: false, schedule: [], timezone: 'UTC' };
    var customLabels = availability.labels || {};
    var serverState = stateOf(availability);

    // The state is the server's at page load; it is read again
    // (GET /api/widget/availability) when the panel opens (at most once a
    // minute), once a minute while it is open and seen, and when the
    // team is due back (next_open_at, with a few seconds' spread), so a
    // visitor who opened the page before the hours began (or before they
    // ended) sees the team as it is now.
    var REFRESH_OPEN_MS = 60000;
    var REFRESH_WATCH_MS = 55000;
    var lastFetch = Date.now();
    var fetching = false;
    var dueTimer = null;
    function refresh(minAge) {
      if (fetching || !ctx.workspaceId || !ctx.fetchWith) return;
      if (Date.now() - lastFetch < (minAge == null ? REFRESH_OPEN_MS : minAge)) return;
      fetching = true;
      lastFetch = Date.now();
      ctx.fetchWith(ctx.apiBase + '/api/widget/availability?workspace_id=' + encodeURIComponent(ctx.workspaceId) +
        '&locale=' + encodeURIComponent(ctx.locale || 'en'), {})
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          fetching = false;
          // An AI that answers only while the team is away comes and goes with it.
          if (j && j.ai_agent && ctx.config.aiAgent) Object.assign(ctx.config.aiAgent, j.ai_agent);
          if (j && j.availability) apply(j.availability);
        })
        .catch(function () { fetching = false; });
    }
    /** A fresh answer: the state, the offline mode, the labels and the offline message as the server has them now. */
    function apply(next) {
      if (!next || typeof next !== 'object') return;
      // A check that could not tell (`unknown`) leaves the state known before
      // it as it is; the first one that can takes the mark away.
      var known = next.unknown && !availability.unknown ? { state: availability.state, next_open_at: availability.next_open_at } : { unknown: next.unknown };
      availability = Object.assign({}, ctx.config.availability || {}, next, known);
      if (!known.unknown) delete availability.unknown;
      ctx.config.availability = availability;
      ownWords(ctx.config, ctx.locale);
      offlineMode = modeOf(availability);
      customLabels = availability.labels || {};
      serverState = stateOf(availability);
      publish();
      scheduleDue(true);
    }
    /** `asked`: the server has just said it: due by this device's clock, but not by the server's, waits a minute more. */
    function scheduleDue(asked) {
      if (dueTimer) { clearTimeout(dueTimer); dueTimer = null; }
      var wait = Date.parse(availability.next_open_at || '') - Date.now();
      if (!isFinite(wait) || wait > 864e5) return;
      if (asked && wait <= 0) wait = REFRESH_OPEN_MS;
      dueTimer = setTimeout(function () { refresh(0); }, Math.max(0, wait) + 5000 + Math.floor(Math.random() * 25000));
    }

    // Snapshot from /config (best-effort hint, refreshed on reconnect via REST is OUT OF SCOPE here).
    var snapshotOnlineOps = (typeof ctx.config.onlineOperators === 'number')
      ? ctx.config.onlineOperators : 0;

    // Last realtime presence signal: null = unknown, otherwise { online: bool, count: number, ts }.
    var rtPresence = null;

    // ─── Business hours check (visitor-local time, schedule:[{day:0..6, open:"HH:MM", close:"HH:MM"}]) ───
    function isWithinBusinessHours() {
      if (!businessHours || !businessHours.enabled) return true;
      var schedule = Array.isArray(businessHours.schedule) ? businessHours.schedule : [];
      if (!schedule.length) return true;
      var now = new Date();
      var day = now.getDay(); // 0=Sun..6=Sat
      var minutes = now.getHours() * 60 + now.getMinutes();
      for (var i = 0; i < schedule.length; i++) {
        var slot = schedule[i] || {};
        if (slot.day !== day) continue;
        var open = parseHM(slot.open);
        var close = parseHM(slot.close);
        if (open == null || close == null) continue;
        if (close > open && minutes >= open && minutes < close) return true;
        // Overnight slot (e.g. 22:00 → 02:00)
        if (close < open && (minutes >= open || minutes < close)) return true;
      }
      return false;
    }
    function parseHM(s) {
      if (!s || typeof s !== 'string') return null;
      var m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
      if (!m) return null;
      var h = +m[1], mn = +m[2];
      if (h < 0 || h > 23 || mn < 0 || mn > 59) return null;
      return h * 60 + mn;
    }

    function resolveStatus() {
      // 1. Master switch
      if (!liveChatEnabled) return 'unavailable';
      // 2. Phase 8 — trust server-authoritative state when provided.
      if (serverState === 'offline') return 'offline';
      if (serverState === 'online') {
        if (rtPresence) return rtPresence.online ? (rtPresence.away ? 'away' : 'online') : 'online';
        return 'online';
      }
      // 2b. Legacy fallback — client-side business hours.
      if (!isWithinBusinessHours()) return 'offline';
      // 3. Realtime signal (when supported)
      if (rtPresence) {
        if (rtPresence.online) return rtPresence.away ? 'away' : 'online';
        return 'offline';
      }
      // 4. Backend snapshot hint
      if (snapshotOnlineOps > 0) return 'online';
      // 5. Conservative default
      return 'offline';
    }

    function labelFor(status) {
      if (status === 'online' && availability.unknown && !(customLabels.own || {}).online) return t('homeReplyUnknown');
      if (customLabels[status]) return String(customLabels[status]);
      if (status === 'online') return t('availOnline');
      if (status === 'away') return t('availAway');
      if (status === 'unavailable') return t('availUnavailable');
      return t('availOffline');
    }

    // The store starts 'offline' with no label: a start the server reports
    // as away publishes once too (the workspace's offline mode, the label).
    // A refresh publishes only what changed.
    function publish() {
      var status = resolveStatus();
      var cur = presenceStore.get();
      var label = labelFor(status);
      var message = typeof availability.offline_message === 'string' ? availability.offline_message.trim() : '';
      var unknown = !!availability.unknown;
      var nextOpenAt = availability.next_open_at || null;
      if (cur.status === status && (cur.lastChange
        ? cur.offlineMode === offlineMode && (cur.offlineMessage || '') === message && cur.label === label &&
          !!cur.unknown === unknown && (cur.nextOpenAt || null) === nextOpenAt
        : serverState !== 'offline' || cur.label)) return;
      presenceStore.set({
        status: status,
        label: label,
        offlineMode: offlineMode,
        offlineMessage: message,
        unknown: unknown,
        nextOpenAt: nextOpenAt,
        liveChatEnabled: liveChatEnabled,
        lastChange: Date.now(),
      });
    }

    // Wire transport presence — only if the driver advertises support.
    function wire() {
      if (transport.hasCapability && transport.hasCapability('supportsPresence')) {
        transport.on('presence', function (e) {
          // Centrifugo emits { channel, join, leave }. Operators joining the
          // workspace channel = online. We treat any join as online; leave
          // without remaining joiners = offline. We do NOT track exact counts
          // here — that's a future enhancement.
          var hasJoin = !!(e && e.join);
          var hasLeave = !!(e && e.leave);
          if (!rtPresence) rtPresence = { online: false, count: 0, ts: 0 };
          if (hasJoin) { rtPresence.online = true; rtPresence.count = (rtPresence.count || 0) + 1; }
          else if (hasLeave) { rtPresence.count = Math.max(0, (rtPresence.count || 0) - 1); rtPresence.online = rtPresence.count > 0; }
          rtPresence.away = false;
          rtPresence.ts = Date.now();
          publish();
        });
      }
      // Republish on reconnect — but reconnect itself does NOT imply operator online.
      // We just re-evaluate from current inputs; rtPresence is left as-is.
      transport.on('reconnect', function () { publish(); });
      // Re-evaluate periodically so business-hours transitions take effect
      // without requiring a new transport event. Lightweight (60s tick);
      // the server is asked again only while the visitor has the panel open
      // and on screen.
      setInterval(function () {
        publish();
        if (typeof watching === 'function' && watching()) refresh(REFRESH_WATCH_MS);
      }, 60_000);
      // Initial publish
      publish();
      scheduleDue();
    }

    return {
      wire: wire,
      publish: publish,
      /** An availability another answer brought (a language switch's /config). */
      apply: apply,
      /** Read the state again (the panel opened); at most once a minute. */
      refresh: function () { refresh(REFRESH_OPEN_MS); },
      isLiveChatEnabled: function () { return liveChatEnabled; },
      getOfflineMode: function () { return offlineMode; },
    };
  }

  // ════════════════════════════════════════════════════════════════════
  // The visitor's file, on its way to the server
  // ════════════════════════════════════════════════════════════════════
  /**
   * POST /attachments/init, then the bytes. Resolves to the attachment's id,
   * or to null once `live()` is false (removed, replaced); rejects with the
   * server's own reason as the message. `onInit(id)`: it has its id.
   */
  function uploadFile(ctx, file, conversationId, live, onInit) {
    // An empty apiBase is a VALID value: it means "same origin", which is
    // what a first-party embed gets.
    var apiBase = (ctx.apiBase != null ? ctx.apiBase : ctx.config.apiBase) || '';
    function post(path, body) {
      return ctx.fetchWith(apiBase + '/api/widget/attachments/' + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }).then(function (r) {
        return r.json().then(function (j) {
          if (!r.ok) throw new Error((j && j.error) || '');
          return j || {};
        });
      });
    }
    return post('init', { file_name: file.name, mime_type: file.type, size_bytes: file.size, conversation_id: conversationId || null }).then(function (j) {
      if (!live()) return null;
      if (!j.attachment_id) throw new Error('');
      if (onInit) onInit(j.attachment_id);
      return new Promise(function (resolve, reject) {
        var reader = new FileReader();
        reader.onload = function () { resolve(String(reader.result || '').split(',')[1] || ''); };
        reader.onerror = function () { reject(new Error('read_failed')); };
        reader.readAsDataURL(file);
      }).then(function (b64) {
        if (!live()) return null;
        return post(j.attachment_id + '/upload', { data: b64 }).then(function () { return live() ? j.attachment_id : null; });
      });
    });
  }

  // ════════════════════════════════════════════════════════════════════
  // The workspace's own forms (`config.forms`, docs/visitor-widget/P3A.md §5)
  // ════════════════════════════════════════════════════════════════════
  // Drawn by the lazy module runtime-form.js in a host of Core's,
  // <div data-gs-form="prechat|offline|chat">, in every template:
  //   prechat, offline   under the fields of that form (`place`), sent with
  //                      it as `form`; without the module it is that form alone
  //   chat               in the thread, each form in the place of its newest
  //                      `form_request` (`thread`)
  //   flow               a step of a guided flow (`place` with `more.form`
  //                      and `more.host`, createFlows), answered there
  //   ticket             a new ticket's (the same way, runtime-ticket.js); its
  //                      words and stylesheet come with `config.tickets` when
  //                      the workspace has no form of its own
  // A repaint puts the same node back, so what was entered and the focus stay
  // (`hold`). What is entered lives in the module; a copy without contact
  // details, agreements and files waits in sessionStorage for a reload.
  function createForms(deps) {
    var ctx = deps.ctx;
    var placed = {};      // 'prechat' | 'offline' -> its slot
    var asked = {};       // a form_request's message id -> what is known of it
    var styled = 0;       // 0 not asked, 1 on its way, 2 settled, 3 failed
    var modWaits = null;

    function cfg() {
      var tickets = ctx.config.tickets;
      return ctx.config.forms || (tickets ? { words: tickets.formWords, styleUrl: tickets.formStyleUrl } : null);
    }
    function word(key) { return ((cfg() || {}).words || {})[key] || ''; }
    /** How the widget speaks, for the module: its id ('fa', 'pt-BR'), direction and Intl's name for it. */
    function language() {
      var spoken = ctx.config.language, own = languageOf(ctx.locale);
      return { locale: spoken ? spoken.id : String(ctx.locale || 'en').split('-')[0], dir: own.dir, intl: own.intl };
    }
    /** The module, once it and its stylesheet settled; null when either did not come. */
    function load(cb) {
      if (modWaits) { modWaits.push(cb); return; }
      if (styled === 2) { ModuleLoader.loadFor(ctx, 'form', 'runtime-form.js', cb); return; }
      modWaits = [cb];
      var mod = null, left = 2;
      function done() {
        if (--left) return;
        var all = modWaits;
        modWaits = null;
        all.forEach(function (fn) { fn(styled === 2 ? mod : null); });
      }
      (function link(href, retry) {
        var el = document.createElement('link');
        el.rel = 'stylesheet';
        el.setAttribute('data-gs-forms', '');
        el.onload = function () { styled = 2; done(); };
        el.onerror = function () {
          if (el.parentNode) el.parentNode.removeChild(el);
          if (retry) link(retry); else done();
        };
        el.href = href;
        ctx.shell.shadowRoot.appendChild(el);
      })(cfg().styleUrl || styleFallback(), cfg().styleUrl && styleFallback());
      ModuleLoader.loadFor(ctx, 'form', 'runtime-form.js', function (m) {
        mod = m && m.v === 1 && typeof m.create === 'function' ? m : null;
        done();
      });
    }
    // By its content hash, else by its canonical name (moduleSources).
    function styleFallback() {
      return ctx.assetBase + '/widget/runtime-form.css?v=' + encodeURIComponent(ctx.config.loaderVersion || ctx.config._loaderVersion || 'dev');
    }

    // ─── The draft of a reload ───
    function draftKey(id) { return 'gs:form:' + ctx.workspaceId + ':' + id; }
    function dropDraft(id) { try { window.sessionStorage.removeItem(draftKey(id)); } catch (_) {} }
    function keepable(f) { return !f.contact && f.type !== 'agreement' && f.type !== 'attachment'; }
    function saveDraft(slot) {
      clearTimeout(slot.timer);
      slot.timer = setTimeout(function () {
        if (!slot.ui || slot.over) return;
        var given = slot.ui.values(), values = {}, any = false;
        slot.form.fields.forEach(function (f) {
          // An unticked box is how it began.
          if (keepable(f) && given[f.id] != null && given[f.id] !== false) { values[f.id] = given[f.id]; any = true; }
        });
        if (!any) { dropDraft(slot.form.id); return; }
        try { window.sessionStorage.setItem(draftKey(slot.form.id), JSON.stringify({ revision: slot.form.revision, values: values })); } catch (_) {}
      }, 400);
    }
    /** What was kept, or null: a form that lost a field or an option since starts empty. */
    function readDraft(form) {
      var kept = null;
      try { kept = JSON.parse(window.sessionStorage.getItem(draftKey(form.id))); } catch (_) {}
      if (!kept || !kept.values) return null;
      var fits = Object.keys(kept.values).every(function (id) {
        var f = form.fields.filter(function (x) { return x.id === id && keepable(x); })[0];
        return f && (!f.options || [].concat(kept.values[id]).every(function (v) { return f.options.some(function (o) { return o.id === v; }); }));
      });
      if (!fits) { dropDraft(form.id); return null; }
      return kept.values;
    }

    // ─── One form on screen ───
    function hostOf(placement) {
      var host = document.createElement('div');
      host.setAttribute('data-gs-form', placement);
      // Reading or writing in it, the thread does not run to its end.
      host.addEventListener('focusin', deps.reading);
      return host;
    }
    /** The words of its buttons: { submit: 'send' } → { submit: 'Send' }. */
    function labels(actions) {
      var out = {};
      if (!actions) return undefined;
      Object.keys(actions).forEach(function (k) { out[k] = word(actions[k]); });
      return out;
    }
    /**
     * `more`: actions, only, values (an edit), begin(draft) (the values it
     * starts with, over what a reload kept), known(), enter(), send().
     * `then(ok)` waits in it for what is on its way.
     */
    function slotOf(placement, form, host, more) {
      var slot = { placement: placement, form: form, host: host, ui: null, then: null, failed: false, over: false, o: more };
      // (Never before the caller has it: a module already in answers at once.)
      load(function (mod) { Promise.resolve().then(function () {
        if (slot.over) return;
        var kept = more.values ? null : readDraft(form);
        var limits = ctx.config.attachments || {};
        try {
          slot.ui = mod && mod.create(Object.assign({
            form: slot.form, words: cfg().words, values: more.values || (more.begin ? more.begin(kept) : kept) || {}, only: more.only, actions: labels(more.actions),
            file: { maxMb: limits.maxSizeMb || 10, accept: (limits.allowedMimes || []).join(',') },
            has: function () { return (slot.o.known && slot.o.known()) || {}; },
            onChange: function () { if (!more.values) saveDraft(slot); settle(slot); },
            onSubmit: function () { if (slot.o.enter) slot.o.enter(); },
            onCancel: more.cancel,
            onUpload: function (file, done) {
              var on = true;
              uploadFile(ctx, file, deps.conversation(), function () { return on; }).then(function (id) {
                if (!on || !id) return;
                done('', id);
                settle(slot);
              }, function (err) {
                if (!on) return;
                done({ 'File type not allowed': 'fileType', 'File too large': 'fileTooLarge' }[err && err.message] || 'fileFailed');
                settle(slot);
              });
              return function () { on = false; };
            },
          }, language()));
        } catch (_) { slot.ui = null; }
        slot.failed = !slot.ui;
        if (slot.ui) {
          slot.host.appendChild(slot.ui.node);
          if (kept) slot.ui.set({ notice: word('draftBack') });
        }
        if (slot.o.drawn) slot.o.drawn(slot);
        settle(slot);
      }); });
      return slot;
    }
    /** What waited for the module or for a file goes on, once neither is on its way. */
    function settle(slot) {
      if (!slot.then || (!slot.failed && (!slot.ui || slot.ui.waiting()))) return;
      var then = slot.then;
      slot.then = null;
      clearTimeout(slot.late);
      then(slot.ui ? slot.ui.check() : true);
    }
    /**
     * then(ok): its answers can be sent; false = the visitor was told what is
     * missing. A module that has not come in 8 s counts as failed: a slow
     * file never keeps a visitor from the chat.
     */
    function ready(slot, then) {
      if (!slot || slot.over) { then(true); return; }
      slot.then = then;
      settle(slot);
      if (slot.then && !slot.ui) late(slot, function () { settle(slot); });
    }
    function late(slot, then) {
      slot.late = setTimeout(function () {
        if (slot.ui || slot.over) return;
        slot.failed = slot.over = true;
        then();
      }, 8000);
    }
    /**
     * The id a request is known by at the server: kept while the same words
     * are sent again, a new one once anything was corrected. An answer that
     * was lost on its way never makes the server take the correction for it.
     */
    function idFor(holder, said) {
      var words = JSON.stringify(said);
      if (!holder.sid || holder.said !== words) { holder.sid = Util.uuid(); holder.said = words; }
      return holder.sid;
    }
    /** `form` of a POST: undefined when none is asked, or none could be drawn. `beside`: what goes with it. */
    function answersOf(slot, beside) {
      if (!slot || !slot.ui || slot.over) return undefined;
      var values = slot.ui.values(), sentences = {};
      // What an agreement said here is what is kept of it.
      slot.form.fields.forEach(function (f) { if (f.type === 'agreement') sentences[f.id] = f.label; });
      return {
        id: slot.form.id, client_submission_id: idFor(slot, [values, beside]), revision: slot.form.revision,
        locale: language().locale, answers: values, asked: slot.form.fields.map(function (f) { return f.id; }), sentences: sentences,
      };
    }
    function close(slot) {
      if (!slot || slot.over) return;
      slot.over = true;
      clearTimeout(slot.timer);
      clearTimeout(slot.late);
      if (slot.ui) slot.ui.destroy();
      if (slot.host.parentNode && slot.placement !== 'chat' && !slot.o.host) slot.host.parentNode.removeChild(slot.host);
    }
    /** What the server said of the form itself; true = shown in it. */
    function refused(slot, answer) {
      if (!slot || !slot.ui || slot.over || !answer) return false;
      var now = answer.form && answer.form.fields && answer.form.fields.length ? answer.form : null;
      if (answer.error === 'form_changed' && !now && placed[slot.placement] === slot) {
        // Asked no more: what it stands in goes on without it.
        if (cfg()) cfg()[slot.placement] = null;
        sent(slot);
        return false;
      }
      if (answer.error === 'form_changed' && now) {
        slot.form = now;
        if (placed[slot.placement] === slot && cfg()) cfg()[slot.placement] = now;
        slot.ui.set({ busy: false, form: now, notice: word('changed') });
        slot.ui.focus();
        return true;
      }
      if (answer.form === true && answer.field) {
        slot.ui.set({ busy: false, error: { field: answer.field, code: answer.error } });
        return true;
      }
      return false;
    }

    // ─── Inside the pre-chat form and the leave-a-message form ───
    /**
     * The workspace's fields of `placement`, before `before` in `parent`; the
     * slot, or null when it asks nothing more. `more.known()`: the contact
     * details given beside it, `more.enter()`: Enter in one of its lines.
     * `more.form` in `more.host` (a guided flow's step): that form, there.
     */
    function place(placement, parent, before, more) {
      var form = more.form || (cfg() || {})[placement];
      var slot = placed[placement];
      if (slot && (!form || slot.form.id !== form.id)) { close(slot); slot = placed[placement] = null; }
      if (!form || !cfg() || !(parent || more.host)) return null;
      if (slot) Object.assign(slot.o, more);
      else slot = placed[placement] = slotOf(placement, form, more.host || hostOf(placement), Object.assign({}, more));
      if (!more.host) parent.insertBefore(slot.host, before);
      else if (slot.form !== form) {
        // The same form as the server has it now (another language, a change).
        slot.form = form;
        if (slot.ui) slot.ui.set(Object.assign({ form: form, words: cfg().words, actions: labels(slot.o.actions) }, language()));
      }
      if (slot.ui && slot.o.drawn) slot.o.drawn(slot);
      return slot;
    }
    /** Its answers are in: the next one is a new form. */
    function sent(slot) {
      if (!slot) return;
      dropDraft(slot.form.id);
      leave(slot);
    }
    /** It is on screen no more; what was entered waits in its draft. */
    function leave(slot) {
      if (!slot) return;
      close(slot);
      if (placed[slot.placement] === slot) placed[slot.placement] = null;
    }

    /**
     * Before a repaint of `root`: what brings the focus, the caret and the
     * place read to back afterwards, when they were in a form.
     */
    function hold(root) {
      var el = root && root.getRootNode().activeElement;
      var host = el && el.closest && (el.closest('[data-gs-flow], [data-gs-ticket]') || el.closest('[data-gs-form], [data-gs-shop]'));
      if (!host || !root.contains(host)) return function () {};
      var caret = null, tops = [];
      try { if (el.selectionStart != null) caret = [el.selectionStart, el.selectionEnd]; } catch (_) {}
      function up(fn) { for (var n = host.parentNode, i = 0; n && n !== root.parentNode; n = n.parentNode, i++) fn(n, i); }
      up(function (n, i) { tops[i] = n.scrollTop; });
      return function () {
        if (!host.isConnected) return;
        up(function (n, i) { if (tops[i]) n.scrollTop = tops[i]; });
        try { el.focus({ preventScroll: true }); } catch (_) {}
        if (caret) try { el.setSelectionRange(caret[0], caret[1]); } catch (_) {}
      };
    }

    // ─── In a thread ───
    // A request is one of: loading, open (being filled in), sent (answered:
    // the answers' message, and "edit" while they may change), gone (said
    // so), text (its message reads as it is: not available, or not reached).
    function call(method, path, body, cb) {
      var url = ctx.apiBase + '/api/widget/forms/' + path;
      var init = { method: method };
      if (body) {
        init.headers = { 'Content-Type': 'application/json' };
        init.body = JSON.stringify(Object.assign({ workspace_id: ctx.workspaceId }, body));
      }
      ctx.fetchWith(url, init).then(function (r) {
        return r.json().then(function (j) { return [r.status, j]; }, function () { return [r.status, null]; });
      }).then(function (a) { cb(a[0], a[1] || {}); }, function () { cb(0, {}); });
    }
    function kind(m) { return m.metadata && m.metadata.kind; }
    /** Its answers' newest message on screen, after the request; -1 = none. */
    function answersAt(msgs, from, submissionId) {
      for (var i = msgs.length - 1; i > from; i--) {
        if (kind(msgs[i]) === 'form_answers' && msgs[i].metadata.submission_id === submissionId) return i;
      }
      return -1;
    }
    function ask(rec) {
      var cid = rec.cid;
      rec.state = rec.slot || rec.sub ? rec.state : 'loading';
      call('GET', encodeURIComponent(rec.formId) + '?workspace_id=' + encodeURIComponent(ctx.workspaceId) + '&conversation_id=' + encodeURIComponent(cid) +
        '&locale=' + encodeURIComponent(language().locale), null, function (status, j) {
        if (asked[rec.id] !== rec || rec.state === 'sending') return;
        if (status !== 200 || !j.form) {
          // Its message says what was asked; another paint half a minute on asks again when the server did not answer.
          if (!rec.slot && !rec.sub) rec.state = 'text';
          rec.again = status === 404 ? 0 : Date.now() + 30000;
        } else if (rec.slot) {
          // The same form in another language.
          rec.slot.form = rec.form = j.form;
          if (rec.slot.ui) rec.slot.ui.set({ form: j.form });
        } else {
          rec.form = j.form;
          var msgs = deps.messages();
          var at = msgs.map(function (m) { return m.__id; }).indexOf(rec.id);
          // Answers older than this request answered an earlier one of the same form.
          rec.sub = j.submission && (rec.fresh || answersAt(msgs, at, j.submission.id) >= 0) ? j.submission : null;
          rec.state = rec.sub ? 'sent' : 'open';
        }
        deps.repaint();
      });
    }
    function openSlot(rec) {
      rec.host.textContent = '';
      rec.slot = slotOf('chat', rec.form, rec.host, {
        actions: { submit: 'send' }, known: deps.known,
        enter: function () { submitChat(rec); },
        drawn: function (slot) {
          if (!slot.ui) { rec.state = 'text'; rec.slot = null; }
          deps.repaint();
          // Of several, the newest is what the thread runs to.
          if (slot.ui && live()[0] === rec) deps.shown(rec.host);
        },
      });
    }
    function submitChat(rec) {
      var slot = rec.slot;
      ready(slot, function (ok) {
        if (!ok) return;
        var body = answersOf(slot);
        delete body.id;
        body.conversation_id = rec.cid;
        begin(rec);
        call('POST', encodeURIComponent(rec.formId) + '/submissions', body, function (status, j) {
          if (status === 200 && j.submission) { dropDraft(rec.formId); answered(rec, j.submission); return; }
          failed(rec, status, j);
        });
      });
    }
    function begin(rec) {
      rec.state = 'sending';
      rec.slot.ui.set({ busy: true, notice: '' });
    }
    function answered(rec, submission) {
      var focused = hasFocus(rec);
      close(rec.slot);
      rec.slot = null;
      rec.sub = submission;
      rec.state = 'sent';
      rec.fresh = true;
      deps.sent(rec.cid);
      deps.repaint();
      if (focused) focusLine(rec);
    }
    function focusLine(rec) { var p = rec.host.firstChild; if (p) p.focus(); }
    function hasFocus(rec) { return rec.host.contains(rec.host.getRootNode().activeElement); }
    function failed(rec, status, j) {
      var slot = rec.slot;
      rec.state = 'open';
      if (refused(slot, j)) return;
      if (j.error === 'form_not_found' || j.error === 'conversation_closed' || j.error === 'edit_over' || j.error === 'form_changed') {
        var focused = hasFocus(rec);
        close(slot);
        rec.slot = null;
        if (j.error === 'form_not_found' && !rec.sub) dropDraft(rec.formId);
        rec.over = word(rec.sub ? 'editOver' : 'gone');
        rec.state = 'gone';
        deps.repaint();
        if (focused) focusLine(rec);
        return;
      }
      if (j.error === 'form_conflict' && j.submission) {
        // Changed in another tab: those answers, to be looked at again.
        close(slot);
        rec.slot = null;
        rec.sub = j.submission;
        edit(rec, word('changed'));
        return;
      }
      slot.ui.set({ busy: false, notice: word('failed') });
    }
    /** Changing the answers that may change, in the place of the form. */
    function edit(rec, notice) {
      var values = {}, only = rec.form.fields.filter(function (f) { return f.editable; }).map(function (f) { return f.id; });
      (rec.sub.answers || []).forEach(function (a) { values[a.field] = a.value; });
      var sending = {};
      rec.state = 'open';
      function over() { close(rec.slot); rec.slot = null; rec.state = 'sent'; deps.repaint(); focusLine(rec); }
      rec.slot = slotOf('chat', rec.form, rec.host, {
        values: values, only: only, actions: { submit: 'save', cancel: 'cancel' }, known: deps.known,
        cancel: over,
        enter: function () {
          ready(rec.slot, function (ok) {
            if (!ok) return;
            var answers = rec.slot.ui.values();
            // Emptied is an answer too; left out, the server would keep what was there.
            only.forEach(function (id) { if (answers[id] === undefined) answers[id] = null; });
            var body = { client_edit_id: idFor(sending, answers), expected_revision: rec.sub.revision, answers: answers, locale: language().locale };
            begin(rec);
            call('PATCH', 'submissions/' + encodeURIComponent(rec.sub.id), body, function (status, j) {
              if (status === 200 && j.submission) answered(rec, j.submission); else failed(rec, status, j);
            });
          });
        },
        drawn: function (slot) {
          // The line with "edit" stood until the form came.
          rec.line = null;
          if (rec.host.firstChild !== (slot.ui || {}).node) rec.host.removeChild(rec.host.firstChild);
          if (!slot.ui) { over(); return; }
          if (notice) slot.ui.set({ notice: notice });
          deps.repaint();
          slot.ui.focus();
        },
      });
    }
    /** The line under the answers: that they were sent, and the way to change them. */
    function line(rec) {
      var said = rec.state === 'gone' ? rec.over : rec.fresh ? word('sent') : '';
      var button = rec.state === 'sent' && rec.sub.editable && rec.form.fields.some(function (f) { return f.editable; });
      var key = said + '|' + (button ? word('edit') : '');
      if (rec.line === key && rec.host.firstChild) return;
      rec.line = key;
      rec.host.textContent = '';
      var p = document.createElement('p');
      p.className = 'gs-form-line';
      p.tabIndex = -1;
      p.setAttribute('role', 'status');
      p.textContent = said;
      if (button) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = word('edit');
        b.addEventListener('click', function () { b.disabled = true; edit(rec); });
        p.appendChild(b);
      }
      rec.host.appendChild(p);
    }
    /** The thread's live requests, newest first: the last one of each form, while the conversation can be written in. */
    function live() {
      var out = [], seen = {}, cid = deps.conversation();
      if (!ctx.config.forms || !deps.open() || !cid) return out;
      var msgs = deps.messages();
      for (var i = msgs.length - 1; i >= 0; i--) {
        var id = msgs[i].__id, formId = kind(msgs[i]) === 'form_request' && msgs[i].metadata.form_id;
        if (!id || !formId || seen[formId]) continue;
        seen[formId] = true;
        var rec = asked[id] || filling(formId, cid) || { formId: formId, cid: cid, host: hostOf('chat'), state: '' };
        // Asked again while it is being filled in: the same form goes on at the new place.
        if (rec.id !== id) { delete asked[rec.id]; rec.id = id; asked[id] = rec; }
        rec.at = i;
        out.push(rec);
      }
      return out;
    }
    function filling(formId, cid) {
      for (var id in asked) if (asked[id].formId === formId && asked[id].cid === cid && asked[id].slot && !asked[id].sub) return asked[id];
      return null;
    }
    /** After each paint of the messages in `root`: every live form stands where it belongs. */
    function thread(root) {
      var recs = live();
      Array.prototype.forEach.call(root.querySelectorAll('.gs-form-asked'), function (el) { el.classList.remove('gs-form-asked'); });
      for (var id in asked) if (recs.indexOf(asked[id]) < 0 && asked[id].host.parentNode) asked[id].host.parentNode.removeChild(asked[id].host);
      recs.forEach(function (rec) { stand(root, rec); });
    }
    function stand(root, rec) {
      if (!rec.state || (rec.state === 'text' && rec.again && rec.again < Date.now())) { rec.again = 0; ask(rec); }
      if (rec.state === 'open' && !rec.slot) openSlot(rec);
      if (rec.state === 'gone' || (rec.state === 'sent' && !rec.slot)) line(rec);
      function rowOf(m) {
        var at = root.querySelector('[data-msg-reply="' + String(m.__id).replace(/["\\]/g, '') + '"]');
        return at && at.closest('.msg-row');
      }
      var msgs = deps.messages(), row = rowOf(msgs[rec.at]);
      var drawn = rec.slot && rec.slot.ui && !rec.sub;
      // The form says what its message says.
      if (row) row.classList.toggle('gs-form-asked', !!drawn);
      var under = rec.sub ? answersAt(msgs, rec.at, rec.sub.id) : -1;
      row = (under >= 0 && rowOf(msgs[under])) || row;
      var shown = rec.host.firstChild && rec.state !== 'text';
      if (!row || !shown) { if (rec.host.parentNode) rec.host.parentNode.removeChild(rec.host); return; }
      if (row.nextSibling !== rec.host) row.parentNode.insertBefore(rec.host, row.nextSibling);
    }

    return {
      place: place,
      ready: ready,
      /** Asks for the module before it is known what it will draw. */
      ahead: function () { if (cfg()) load(function () {}); },
      /** then(), once it has not come for 8 s (the stepped pre-chat waits for nothing else). */
      late: late,
      answers: answersOf,
      refused: refused,
      sent: sent,
      leave: leave,
      speaks: language,
      hold: hold,
      thread: thread,
      /** Something of the visitor's stands in one of them. */
      typed: function (root) {
        return Object.keys(placed).some(function (p) {
          var slot = placed[p];
          if (!slot || !slot.ui || !root.contains(slot.host)) return false;
          var v = slot.ui.values();
          return Object.keys(v).some(function (id) { return v[id] !== false; });
        });
      },
      /** The widget speaks another language: every form on screen too, with what was entered. */
      language: function () {
        if (!cfg()) return;
        Object.keys(placed).forEach(function (p) {
          var slot = placed[p], form = cfg()[p];
          if (!slot || !form || form.id !== slot.form.id) return;
          slot.form = form;
          if (slot.ui) slot.ui.set(Object.assign({ form: form, words: cfg().words, actions: labels(slot.o.actions) }, language()));
        });
        Object.keys(asked).forEach(function (id) {
          var rec = asked[id];
          if (!rec.state || rec.state === 'text' || rec.state === 'gone') { delete asked[id]; return; }
          if (rec.slot && rec.slot.ui) rec.slot.ui.set(Object.assign({ words: cfg().words, actions: labels(rec.slot.o.actions) }, language()));
          if (rec.state !== 'sending') ask(rec);
        });
      },
    };
  }

  // ════════════════════════════════════════════════════════════════════
  // Products, the store's cart and coupons (`config.shop`, docs/visitor-widget/P4.md §7.1)
  // ════════════════════════════════════════════════════════════════════
  /**
   * The product the store's own page says it shows (loader.js), a hint the
   * server reads again from that store. Not once the page went somewhere else
   * without a load, and only where cards are on.
   */
  function pageProductOf(config) {
    var store = config._store || {};
    return config.shop && config.shop.products && /^[1-9]\d{0,18}$/.test(store.product || '') &&
      store.page === location.pathname + location.search ? store.product : undefined;
  }
  // A message NAMES products or a coupon (`metadata.shop`); what they are now
  // is read when the message is seen, and drawn by the lazy module
  // runtime-shop.js in a host of Core's under it, <div data-gs-shop>, in every
  // template. A repaint puts the same node back (forms.hold). The cart is the
  // page's own store's: its plugin is asked from here, on this very origin,
  // with an authorization of the server's for one product, which its prices
  // share while it is young. Nothing of it is kept but an `add` on its way, for a reload to ask what became of it.
  function createShop(deps) {
    var ctx = deps.ctx;
    var recs = {};        // a message's id -> its cards
    var load = lazyPart(ctx, 'shop', 'data-gs-shops', function () { return cfg().styleUrl; });
    var watcher = null;
    var KEY = 'gs:cart:' + ctx.workspaceId;
    var FRESH_MS = 5 * 60 * 1000;
    var pass = null;      // the last authorization: { of: a product's id, text, until }
    var cartPage;         // where the store says its cart is

    function cfg() { return ctx.config.shop || null; }
    /** What of a message is a card here, or null. */
    function named(m) {
      var shop = m.metadata && m.metadata.shop, on = cfg();
      if (!on || !m.__id || !shop || shop.v !== 1) return null;
      var products = !!(on.products && shop.products && shop.products.items && shop.products.items.length);
      var coupon = !!(on.coupons && shop.coupon);
      return products || coupon ? { products: products, coupon: coupon } : null;
    }
    /** A path of this very page's origin, else ''. */
    function onSite(url) {
      try { var u = new URL(url, location.href); return u.origin === location.origin && /^https?:$/.test(u.protocol) ? u.href : ''; } catch (_) { return ''; }
    }
    function cartAddress() { var at = (ctx.config._store || {}).cart; return at ? onSite(at) : ''; }

    // ─── The server ───
    /** cb(status, json) once; 0 without an answer in 15 s. */
    function post(path, rec, more, cb) {
      once(ctx.fetchWith(ctx.apiBase + '/api/widget/shop/' + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ workspace_id: ctx.workspaceId, conversation_id: rec.cid, message_id: rec.id }, more)),
      }), cb);
    }
    function once(request, cb, stop) {
      var over = false;
      var timer = setTimeout(function () { end(0, null); if (stop) stop.abort(); }, 15000);
      function end(status, j) {
        if (over) return;
        over = true;
        clearTimeout(timer);
        cb(status, j || {});
      }
      request.then(function (r) {
        return r.json().then(function (j) { end(r.status, j); }, function () { end(r.status, null); });
      }).catch(function () { end(0, null); });
    }
    /** What the message names, as it is now. What did not come leaves what is on screen. */
    function read(rec) {
      var turn = rec.turn = (rec.turn || 0) + 1;
      var left = 0, got = {}, again = 0;
      var locale = deps.speaks().locale;
      rec.asking = true;
      function part(path, more, take) {
        left += 1;
        post(path, rec, more, function (status, j) {
          if (rec.turn !== turn) return;
          if (status === 200) take(j); else if (status !== 404) again = Date.now() + 30000;
          if (--left) return;
          rec.asking = false;
          rec.at = Date.now();
          rec.again = again;
          show(rec, got);
        });
      }
      if (rec.has.products) part('products', { locale: locale }, function (j) { got.products = j.products || []; got.cart = j.cart === true && !!cartAddress(); });
      if (rec.has.coupon) part('coupon', { language: locale }, function (j) { if (j.state) got.coupon = j; });
    }
    function show(rec, got) {
      if (rec.ui) { rec.ui.set(got); return; }
      if (!(got.products && got.products.length) && !got.coupon) return;
      load(function (mod) {
        if (rec.ui || recs[rec.id] !== rec) return;
        try {
          rec.ui = mod && mod.create(Object.assign({
            words: cfg().words, uuid: Util.uuid,
            ask: function (request, product) { return ask(rec, request, product); },
            couponNow: function () {
              return new Promise(function (resolve) {
                post('coupon', rec, { language: deps.speaks().locale }, function (status, j) { resolve(status === 200 && j.state ? j : null); });
              });
            },
          }, got, deps.speaks()));
        } catch (_) { rec.ui = null; }
        if (!rec.ui) { rec.again = Date.now() + 30000; return; }
        rec.host.appendChild(rec.ui.node);
        deps.repaint();
        var msgs = deps.messages();
        if (msgs.length && msgs[msgs.length - 1].__id === rec.id) deps.shown(rec.host);
        resume(rec);
      });
    }

    // ─── The store of this page ───
    /** One question to the store's plugin: cb(its answer), null when none came that says anything. */
    function store(request, cb) {
      // What is not waited for any more need not arrive.
      var stop = window.AbortController ? new AbortController() : null;
      once(fetch(cartAddress(), {
        signal: stop ? stop.signal : undefined,
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
      }), function (status, j) {
        cb(status && status < 500 && (j.ok === true || (j.ok === false && typeof j.code === 'string')) ? j : null);
      }, stop);
    }
    /**
     * Every request of the module's, and an `add` followed to its end. An
     * `open` and an `add` go with an authorization of this moment; the prices
     * asked in between share the one before them.
     */
    function ask(rec, request, product) {
      return new Promise(function (resolve) {
        if (request.op === 'quote' && pass && pass.of === product && Date.now() < pass.until) { go(pass.text); return; }
        // (Nothing reached the store: the same key may go again.)
        post('cart/authorize', rec, { product_id: product }, function (status, j) {
          if (status === 200 && j.authorization) {
            pass = { of: product, text: j.authorization, until: Date.now() + 90000 };
            go(j.authorization);
          } else if (status === 429) resolve({ ok: false, code: 'wait', after: Math.min(Math.max(Number(j.retry_after) || 10, 1), 60), again: true });
          else resolve({ ok: false, code: status === 403 || status === 404 ? 'cart_unavailable' : 'failed', again: true });
        });
        function go(authorization) {
          if (request.op === 'add') keep(request.key, { token: request.token, message: rec.id, product: product, cart: cartPage, at: Date.now() });
          store(Object.assign({ authorization: authorization }, request), function (a) {
            if (request.op !== 'add') {
              if (a && a.ok && a.cart_url) cartPage = a.cart_url;
              if (!a || a.code === 'cart_unavailable') pass = null;
              resolve(a || { ok: false, code: 'failed' });
              return;
            }
            // No answer, or the same key at work: what became of it is asked, it is never sent blindly again.
            if (a && a.code !== 'busy') over(request.key, a, resolve);
            else follow(request.key, request.token, [1000, 2000, 4000], cartPage, resolve);
          });
        }
      });
    }
    /** `cart`: where the visitor looks when nobody can tell. */
    function follow(key, token, waits, cart, resolve) {
      if (!waits.length) { over(key, { ok: false, code: 'unsure', cart_url: cart }, resolve); return; }
      setTimeout(function () {
        store({ op: 'state', token: token, key: key }, function (a) {
          var state = a && a.ok && a.state;
          cart = (a && a.cart_url) || cart;
          if (state === 'done') over(key, Object.assign({}, a, { added: true }), resolve);
          // (The store will not take this key any more: the next try has its own.)
          else if (state === 'none') over(key, { ok: false, code: 'failed' }, resolve);
          else follow(key, token, state === 'unknown' ? [] : waits.slice(1), cart, resolve);
        });
      }, waits[0]);
    }
    function over(key, a, resolve) {
      keep(key, null);
      // Only what the store itself confirmed was added.
      if (a.ok && a.added !== true) a = { ok: false, code: 'unsure', cart_url: cartPage };
      if (a.ok) refresh(a.refresh);
      resolve(a);
    }
    /** The page's own cart shows it too, the way the store's own pages do. */
    function refresh(how) {
      try {
        if (how && how.kind === 'woocommerce') {
          var jq = window.jQuery;
          // (Nothing of ours in it: the shop asks itself for its fragments.)
          if (jq) try { jq(document.body).trigger('added_to_cart', [{}, '', jq()]).trigger('wc_fragment_refresh'); } catch (_) { /* a theme's own */ }
          document.body.dispatchEvent(new CustomEvent('wc-blocks_added_to_cart', { bubbles: true, cancelable: true, detail: { preserveCartData: false } }));
        } else if (how && how.kind === 'load' && onSite(how.url) && document.querySelector(how.into)) {
          fetch(onSite(how.url), { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : ''; }).then(function (html) {
            var into = document.querySelector(how.into);
            var found = html && into ? new DOMParser().parseFromString(html, 'text/html').querySelectorAll(how.from) : [];
            if (!found.length) return;
            into.textContent = '';
            // (A match inside another came with it.)
            Array.prototype.forEach.call(found, function (el) { if (!into.contains(el)) into.appendChild(document.adoptNode(el)); });
          }).catch(function () { /* the next page shows it */ });
        }
      } catch (_) { /* the page's own markup */ }
    }

    // ─── An `add` that a page load cut off ───
    function kept() {
      try { return JSON.parse(window.sessionStorage.getItem(KEY)) || {}; } catch (_) { return {}; }
    }
    function keep(key, what) {
      var all = kept();
      if (what) all[key] = what; else delete all[key];
      try {
        if (Object.keys(all).length) window.sessionStorage.setItem(KEY, JSON.stringify(all)); else window.sessionStorage.removeItem(KEY);
      } catch (_) {}
    }
    var before = kept();
    /** Says on the card what became of it, once the card is there. */
    function resume(rec) {
      Object.keys(before).forEach(function (key) {
        var was = before[key];
        if (!was || was.message !== rec.id) return;
        delete before[key];
        // The store has forgotten the key by then.
        if (!cartAddress() || !(Date.now() - was.at < 24 * 3600 * 1000)) { keep(key, null); return; }
        rec.ui.set({ settled: { product: was.product, answer: null } });
        follow(key, was.token, [1000, 2000, 4000], was.cart, function (a) { rec.ui.set({ settled: { product: was.product, answer: a } }); });
      });
    }

    // ─── In a thread ───
    function see(rec, row) {
      if (!window.IntersectionObserver) { read(rec); return; }
      watcher = watcher || new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          var one = e.isIntersecting && e.target.__gsShop;
          if (!one) return;
          watcher.unobserve(e.target);
          if (!one.asking) read(one);
        });
      });
      row.__gsShop = rec;
      watcher.observe(row);
    }
    /** After each paint of the messages in `root`: the cards stand under their messages. */
    function thread(root) {
      var here = {}, cid = deps.conversation();
      if (watcher) watcher.disconnect();
      if (cid) deps.messages().forEach(function (m) {
        var has = named(m);
        if (!has) return;
        var rec = recs[m.__id];
        if (!rec) {
          rec = recs[m.__id] = { id: m.__id, cid: cid, host: document.createElement('div') };
          rec.host.setAttribute('data-gs-shop', '');
          // Reading or choosing in it, the thread does not run to its end.
          rec.host.addEventListener('focusin', deps.reading);
        }
        rec.has = has;
        here[m.__id] = true;
        var at = root.querySelector('[data-msg-reply="' + String(m.__id).replace(/["\\]/g, '') + '"]');
        var row = at && at.closest('.msg-row');
        if (!row) { if (rec.host.parentNode) rec.host.parentNode.removeChild(rec.host); return; }
        if (rec.ui && row.nextSibling !== rec.host) row.parentNode.insertBefore(rec.host, row.nextSibling);
        // A price read a while ago is read again.
        if (!rec.asking && (!rec.at || (rec.again ? rec.again : rec.ui ? rec.at + FRESH_MS : Infinity) < Date.now())) see(rec, row);
      });
      for (var id in recs) if (!here[id] && recs[id].host.parentNode) recs[id].host.parentNode.removeChild(recs[id].host);
    }
    return {
      thread: thread,
      /** The widget speaks another language: the words at once, the prices and the coupon's text as they come. */
      language: function () {
        if (!cfg()) return;
        Object.keys(recs).forEach(function (id) {
          var rec = recs[id];
          if (rec.ui) rec.ui.set(Object.assign({ words: cfg().words }, deps.speaks()));
          if (rec.at || rec.asking) read(rec);
        });
      },
    };
  }

  // ════════════════════════════════════════════════════════════════════
  // What a visitor can do with their chat (docs/visitor-widget/P6.md §6)
  // ════════════════════════════════════════════════════════════════════
  // The chat's ⋯ menu holds what the widget's parts offer: each pushes a
  // provider on `ctx.menuItems`, a function (ctx) -> null, an item or a list
  // of them: { id, order, label, icon, hint, danger, disabled, run(opener) }
  // (and `checked`, runtime-menu.js's own: something that is on or off).
  // Who draws the menu (runtime-late.js where the template has one of its
  // own, else runtime-menu.js) asks `ctx.menuNow()` and is told through
  // `ctx.menuChanged` that the answer is another one.
  function createMenuItems(ctx, stores) {
    ctx.menuItems = ctx.menuItems || [];
    var draw = null; // who draws the menu
    var told = ''; // the answer it heard of last
    // (Through here, so that what a part told of itself is known when a store takes it away again.)
    Object.defineProperty(ctx, 'menuChanged', {
      configurable: true, enumerable: true,
      get: function () { return draw && tell; },
      set: function (fn) { draw = fn; },
    });
    /** What is offered now, in its order. A provider that throws offers nothing, and stops no other. */
    ctx.menuNow = function () {
      var all = [];
      ctx.menuItems.forEach(function (ask) {
        var got = null;
        try { got = ask(ctx); } catch (_) { /* its own */ }
        (Array.isArray(got) ? got : [got]).forEach(function (one) {
          if (one && one.id && one.label && typeof one.run === 'function') all.push(one);
        });
      });
      return all.sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
    };
    function answer() {
      return JSON.stringify(ctx.menuNow().map(function (one) { return [one.id, one.label, one.hint, !!one.disabled, !!one.danger, !!one.checked]; }));
    }
    function tell() { told = answer(); draw(); }
    var asked = false;
    function look() {
      asked = false;
      if (draw && answer() !== told) tell();
    }
    stores.forEach(function (store) {
      store.subscribe(function () {
        if (asked || !ctx.menuItems.length) return;
        asked = true;
        Promise.resolve().then(look);
      });
    });
  }

  /**
   * `config.controls`: the menu of a template without one, End chat, the
   * printout, the transcript and the rating's look are drawn by
   * runtime-menu.js. What it may not do itself is done here: the requests,
   * the visitor's stored choice, the conversation's own things.
   */
  function createControls(deps) {
    var ctx = deps.ctx;
    var soundKey = 'gs:sound:' + ctx.workspaceId;
    var load = lazyPart(ctx, 'menu', 'data-gs-part', function () { return cfg().styleUrl; });
    var loadPrint = lazyPart(ctx, 'print');
    var ui = null;
    var stands = ''; // '' | 'asked' | 'in' | 'failed'
    var ending = false;

    function cfg() { return ctx.config.controls || null; }
    /** The visitor's first intent, a panel that opens: the module comes now (again, when it did not come before). It is told of every view after that. */
    function wake() {
      if (stands === 'in') { ui.refresh(); return; }
      if (!cfg() || stands === 'asked') return;
      stands = 'asked';
      load(function (mod) {
        try { ui = mod && mod.create(lend()); } catch (e) { Util.warn('Module failed: menu', e); ui = null; }
        stands = ui ? 'in' : 'failed';
        if (ctx.menuChanged) ctx.menuChanged();
        // The rating's card waited for its look, and the transcript's link for who asks.
        if (cfg() && (cfg().rating || cfg().transcript)) deps.repaint();
      });
    }
    /** The rating's look in place of the template's own: null for none, false while it is on its way. */
    function scale() {
      if (!cfg() || !cfg().rating || stands === 'failed') return null;
      return ui ? ui.scale || null : false;
    }

    /** done('closed' | 'busy' | 'call' | 'failed'). Nothing the visitor was writing goes before the server has ended it. */
    function end(done) {
      var cid = deps.thread().cid;
      if (!cid || ending) return;
      if (deps.pending()) { done('busy'); return; }
      if (deps.calls()) { done('call'); return; }
      ending = true;
      deps.hold();
      ctx.rating.call(cid, 'close', {}, function (status, j) {
        ending = false;
        deps.release(status === 200 && !!j.ok);
        if (status === 200 && j.ok) deps.ended(cid);
        done(status === 200 && j.ok ? 'closed' : j.error === 'call_active' ? 'call' : 'failed');
      });
    }

    /** The conversation on screen in the browser's own print window: done('shown' | 'failed'). */
    function print(done) {
      var cid = deps.thread().cid;
      var chat = null, mod = null, left = 2;
      function ready() {
        if (--left) return;
        if (!chat || !mod) { done('failed'); return; }
        try { mod.create(paper()).print(chat, done); } catch (e) { Util.warn('Module failed: print', e); done('failed'); }
      }
      if (!cid) { done('failed'); return; }
      loadPrint(function (m) { mod = m; ready(); });
      ctx.rating.call(cid, 'export', null, function (status, j) {
        chat = status === 200 && Array.isArray(j.rows) ? j : null;
        ready();
      });
    }
    /** What the printed document needs besides the rows. */
    function paper() {
      var said = deps.speaks();
      return {
        words: cfg().words, locale: said.locale, dir: said.dir, dates: said.dates,
        name: String(ctx.config.workspaceName || ctx.config.brandName || ''),
        you: deps.t('you'), ai: deps.t('wyAiAssistant'),
        /** A system row's sentence, as the thread says it. */
        system: function (row) { return systemRowText(deps.t, ctx.locale, row.kind, row.meta); },
        /** Its own stylesheet, and the page's for the widget's fonts: each by its address, and the one to try after it. */
        sheets: [[cfg().printStyleUrl || plainAsset(ctx, 'runtime-print.css'), plainAsset(ctx, 'runtime-print.css')]]
          .concat(ctx.config.presentationFontsUrl ? [[ctx.config.presentationFontsUrl, '']] : []),
      };
    }

    /** What runtime-menu.js builds on (docs/visitor-widget/P6.md §6.3). */
    function lend() {
      return {
        ctx: ctx,
        conf: cfg,
        t: deps.t,
        speaks: deps.speaks,
        say: deps.say,
        panel: deps.panel,
        header: deps.header,
        own: deps.own,
        thread: deps.thread,
        pending: deps.pending,
        unsaved: deps.unsaved,
        calls: deps.calls,
        sound: {
          allowed: deps.soundAllowed,
          on: deps.sound,
          set: function (on) {
            keepSound(on);
            deps.sound(on);
            if (ctx.tabs) ctx.tabs.tell({ v: 1, t: 'sound', on: on });
          },
        },
        end: end,
        print: print,
      };
    }
    function keepSound(on) {
      try { if (on) window.localStorage.removeItem(soundKey); else window.localStorage.setItem(soundKey, '0'); } catch (_) {}
    }
    // The visitor's own choice from an earlier visit (a template with a menu of its own reads it in runtime-late.js).
    if (cfg() && cfg().menu && !deps.own && deps.soundAllowed) {
      try { if (window.localStorage.getItem(soundKey) === '0') deps.sound(false); } catch (_) {}
    }

    return {
      wake: wake,
      scale: scale,
      /** runtime-menu.js's part, once it is in: runtime-late.js asks for the transcript through it. */
      ui: function () { return ui; },
      /** Another view, or a closed panel: the menu and its question go. */
      close: function () { if (ui) ui.close(); },
      language: function () { if (ui) ui.language(); },
    };
  }

  /**
   * `controls.window`: the visitor's tabs keep in step, and the chat can
   * stand in a window of its own (runtime-window.js). Off, every tab is by
   * itself, as before: nothing is listened to, said or kept.
   */
  function createTabs(deps) {
    var ctx = deps.ctx;
    var load = lazyPart(ctx, 'window');
    var ui = null;
    var chimeKey = 'gs:chime:' + ctx.workspaceId;

    function on() { return !!(ctx.config.controls && ctx.config.controls.window); }
    /** fn(the module's part), or fn(null) while it is off or did not come. */
    function withUi(fn) {
      if (ui || !on()) { fn(ui); return; }
      load(function (mod) {
        if (!ui && mod) {
          try { ui = mod.create(lend()); } catch (e) { Util.warn('Module failed: window', e); ui = null; }
        }
        fn(ui);
      });
    }
    /** What runtime-window.js builds on (docs/visitor-widget/P6.md §7.2). */
    function lend() {
      return {
        ctx: ctx,
        conf: function () { return ctx.config.controls; },
        speaks: deps.speaks,
        say: deps.say,
        note: deps.note,
        here: deps.here,
        heard: deps.heard,
        draft: deps.draft,
        show: deps.show,
        hide: deps.hide,
        hush: deps.hush,
        // The last few messages a tab of this browser rang for: their ids, nothing else.
        chimed: {
          get: function () { try { return window.localStorage.getItem(chimeKey) || ''; } catch (_) { return ''; } },
          set: function (id) { try { window.localStorage.setItem(chimeKey, id); } catch (_) {} },
        },
      };
    }
    return {
      wake: function () { withUi(function () {}); },
      here: deps.here,
      language: function () { if (ui) ui.language(); },
      /** One of shared/widgetControls.ts's TabMessage, to the visitor's other tabs. */
      tell: function (message) { if (on()) withUi(function (w) { if (w) w.tell(message); }); },
      /** One ring for one message, whichever tab is first. */
      chime: function (id, play) {
        if (!on() || !id) { play(); return; }
        withUi(function (w) { if (w) w.chime(String(id), play); else play(); });
      },
      /** The visitor is reading the message here: none of their tabs rings for it. */
      seen: function (id) { if (on() && id) withUi(function (w) { if (w && w.seen) w.seen(String(id)); }); },
      /** play() a call invitation's ringtone, in one tab at a time for as long as it stands. */
      ring: function (id, play) {
        if (!on() || !id) { play(); return; }
        withUi(function (w) { if (w && w.ring) w.ring(String(id), play); else play(); });
      },
      /** The invitation is answered, or over: no tab rings for it any more. */
      quiet: function (id) { if (ui && ui.quiet) ui.quiet(String(id)); },
      callElsewhere: function () { return !!ui && ui.callElsewhere(); },
      /** The chat stands in a window of its own: this page does not open by itself for it. */
      there: function () { return !!ui && !!ui.there && ui.there(); },
    };
  }

  // ════════════════════════════════════════════════════════════════════
  // UI.Chat — renders chat thread + pre-chat into shadow root.
  // Consumes: chatStore, identityStore, transportStore (read-only) + transport (actions)
  // ════════════════════════════════════════════════════════════════════
  function createChatUI(deps) {
    var ctx = deps.ctx;
    var t = deps.t;
    var chatStore = deps.chatStore;
    var identityStore = deps.identityStore;
    var transportStore = deps.transportStore;
    var transport = deps.transport;
    // Phase 6b — supplied by shell so lightbox lives in the panel's Shadow DOM
    var openImageLightbox = typeof deps.openImageLightbox === 'function'
      ? deps.openImageLightbox
      : function () {};
    // Pass 2 fix — the in-panel call surface helpers live in
    // __gs_runtime.init's closure (callSurfaceStore + subscribeToEngineOnce
    // + openCallSurface + renderBody). They were previously referenced
    // directly from handleCallInvitationClick, which is defined inside this
    // outer function and therefore had no visibility into them — causing
    // `subscribeToEngineOnce is not defined` at click time.
    //
    // We now require the shell to inject them via deps. All four are
    // defensively wrapped so a partial wiring still degrades gracefully
    // instead of throwing inside an event handler.
    var callBridge = (deps && deps.callBridge) || {};
    var subscribeToEngineOnce = typeof callBridge.subscribeToEngineOnce === 'function'
      ? callBridge.subscribeToEngineOnce
      : function () { Util.warn('[gs-call] subscribeToEngineOnce missing — build wiring bug'); return false; };
    var openCallSurface = typeof callBridge.openCallSurface === 'function'
      ? callBridge.openCallSurface
      : function () { Util.warn('[gs-call] openCallSurface missing'); };
    var callFailed = typeof callBridge.callFailed === 'function'
      ? callBridge.callFailed
      : function () {};
    var renderBody = typeof callBridge.renderBody === 'function'
      ? callBridge.renderBody
      : function () {};
    var threadStarted = typeof callBridge.threadStarted === 'function'
      ? callBridge.threadStarted
      : function () {};
    var threadShown = typeof callBridge.threadShown === 'function'
      ? callBridge.threadShown
      : function () { return false; };

    // ─── AI intro quick-question chips (ai_agent_qna) ───
    // Fetched once per panel lifetime, in-flight de-duped the same way
    // kbUI.ensure() is (see the KB module for why that guard matters).
    var qnaState = { loaded: false, loading: false, questions: [], expanded: false };
    var QNA_COLLAPSED_COUNT = 4;

    // ─── AI reply typewriter — word-by-word reveal for a freshly-arrived AI
    // message only (never on history bootstrap/reload — see the single
    // call site in the transport 'message' handler). Mutates one bubble's
    // text node directly on each tick instead of re-rendering, so a full
    // re-render mid-animation (another message arriving, a store update)
    // can't fight the interval: buildMessagesHtml() always renders the
    // CURRENTLY revealed slice for the active id, so the two stay in sync.
    var lastRenderedBody = null;
    var lastRenderedChatHtml = null;
    var lastRenderedRowCount = 0;

    var lastMergedNewAiMessage = null;
    var typewriter = null; // { id, tokens, revealedCount, timer }
    // The handoff pre-chat card's prompt line animates once, the very
    // first time the card appears — later re-renders (e.g. another store
    // update while it's still on screen) just show the full text.
    var handoffPrechatSubtitleAnimated = false;
    // Pre-chat form draft. A re-render can be triggered by any unrelated
    // store update (presence, transport, smart engagement) while the visitor
    // is typing or while the submit request is in flight — without this the
    // freshly painted form comes back with EMPTY inputs. The draft is the
    // single source of truth for the field values until the visitor is
    // identified.
    var prechatDraft = { name: '', email: '', phone: '' };
    var prechatSubmitting = false;
    /** What is taller than the thread is shown from its beginning. */
    function fromItsTop(host) {
      var body = lastRenderedBody;
      if (!body || !host.isConnected || !chatStickToBottom || host.offsetHeight < body.clientHeight) return;
      chatStickToBottom = false;
      body.scrollTop += host.getBoundingClientRect().top - body.getBoundingClientRect().top;
    }
    // The workspace's own forms: with these two, and in the thread.
    var forms = createForms({
      ctx: ctx,
      messages: function () { return chatStore.get().messages || []; },
      conversation: function () { return chatStore.get().conversationId || null; },
      // A past or ended conversation takes nothing more.
      open: function () { return !(ctx.convNav && ctx.convNav.past()) && !lastClosedRow(chatStore.get()); },
      known: function () { return (identityStore.get() || {}).contact || {}; },
      reading: function () { chatStickToBottom = false; },
      repaint: function () { if (threadShown()) renderBody(); },
      shown: fromItsTop,
      sent: function (cid) {
        transport.sent(true);
        chatStickToBottom = true;
        loadThread(cid, renderBody);
      },
    });
    // The products and the coupon a message names, under it.
    var shop = createShop({
      ctx: ctx,
      messages: function () { return chatStore.get().messages || []; },
      conversation: function () { return chatStore.get().conversationId || null; },
      speaks: forms.speaks,
      reading: function () { chatStickToBottom = false; },
      repaint: function () { if (threadShown()) renderBody(); },
      shown: fromItsTop,
    });


    // ─── Chat auto-scroll ───
    // The message list must follow new content (operator/AI replies, streamed
    // reveal, images finishing layout) without the visitor having to scroll.
    // We only stop following when the visitor deliberately scrolled up.
    var chatStickToBottom = true;
    var chatPinHost = null;
    var chatPinObserver = null;

    // The step of a guided flow to be answered now: shown from its beginning
    // when it does not fit above the bottom edge, until the visitor scrolls.
    var chatStep = null;
    // Where the thread was put last, and its sizes when they were last read:
    // a scroll event of that place, or with other sizes, is not the visitor's.
    var chatPinAt = 0;
    var chatSizes = '';
    function sizesOf(host) { return host.scrollHeight + '/' + host.clientHeight; }

    function pinToBottom(host) {
      try { host.scrollTop = host.scrollHeight; } catch (_) {}
      if (chatStep && host.contains(chatStep)) {
        var over = chatStep.getBoundingClientRect().top - host.getBoundingClientRect().top - 12;
        if (over < 0) host.scrollTop += over;
      }
      chatPinAt = host.scrollTop;
      chatSizes = sizesOf(host);
    }

    /**
     * Re-arms "follow the newest message". Called when the visitor lands on a
     * DIFFERENT conversation, where the previous thread's scroll position is
     * meaningless: without this, someone who had scrolled up in thread A and
     * then opened thread B got B rendered from the top, because the flag was
     * still false from A.
     */
    function resetScrollAnchor() {
      chatStickToBottom = true;
      chatStep = null;
    }

    function chatScrollToBottom(body, force, immediateOnly) {
      if (!body) return;
      if (!force && !chatStickToBottom) return;
      if (force) chatStickToBottom = true;
      if (immediateOnly) { pinToBottom(body); return; }
      // (Not once something above was shown meanwhile: showStep, the visitor's own scroll.)
      var apply = function () { if (chatStickToBottom) pinToBottom(body); };
      apply();
      // A floor for the common cases (row entrance animation, webfont swap)
      // and for browsers without ResizeObserver. Anything slower than this —
      // an image attachment above all — is caught by observeChatContent().
      try { requestAnimationFrame(function () { apply(); requestAnimationFrame(apply); }); } catch (_) { }
      setTimeout(apply, 60);
      setTimeout(apply, 220);
    }

    /**
     * Keeps the newest message flush with the bottom edge for as long as the
     * visitor has not deliberately scrolled away.
     *
     * Timers alone could never do this. An image attachment is fetched with
     * an auth header, turned into a blob URL and only THEN laid out, which
     * routinely lands long after the last timer above has fired — and it
     * grows its bubble from the 84px loading box to as much as 190px, which
     * is exactly how much of the last message used to disappear below the
     * fold. Watching the content box instead means the pin holds however
     * late, and however often, the content settles. `host` is watched for
     * what takes room from it: a ticket's line above it, a tall message box.
     */
    function observeChatContent(host) {
      if (!host || typeof ResizeObserver !== 'function') return;
      // `.messages` is the single wrapper the presentation puts every row
      // inside, so its height IS the scrollable content height. It is a new
      // node after each paint, hence the re-observe.
      var content = host.querySelector ? host.querySelector('.messages') : null;
      if (!content) return;
      chatPinHost = host;
      if (!chatPinObserver) {
        chatPinObserver = new ResizeObserver(function () {
          if (!chatStickToBottom || !chatPinHost) return;
          pinToBottom(chatPinHost);
        });
      }
      try {
        chatPinObserver.disconnect();
        chatPinObserver.observe(content);
        chatPinObserver.observe(host);
      } catch (_) {}
    }

    /** Shows a guided flow's step in the thread `body` (null: its newest message). */
    function showStep(body, step) {
      chatStickToBottom = true;
      chatStep = step;
      pinToBottom(body);
    }

    function bindChatScrollTracking(body) {
      if (!body || body.__gsScrollBound) return;
      body.__gsScrollBound = true;
      body.addEventListener('scroll', function () {
        // (A turned phone, a line above that grew: the browser moves the thread itself.)
        var sizes = sizesOf(body);
        var still = Math.abs(body.scrollTop - chatPinAt) < 2 || sizes !== chatSizes;
        chatSizes = sizes;
        if (still && chatStep) return;
        chatStep = null;
        var low = (body.scrollHeight - body.scrollTop - body.clientHeight) < 60;
        if (low || !still) chatStickToBottom = low;
      }, { passive: true });
    }

    /**
     * The last frame of a reveal, which is the one a visitor actually reads.
     *
     * The typewriter writes `textContent` frame by frame, so without this the
     * completed message would keep whatever plain text the last tick wrote
     * and the links in it would stay dead until some later re-render — which,
     * for the final message in a conversation, never comes.
     *
     * `linkifyHtml` escapes every branch, so this assignment carries no
     * markup the message itself could have supplied.
     */
    function revealFinalText(el, fullText) {
      if (!el) return;
      el.innerHTML = Util.linkifyHtml(fullText, t('msgOpenLink'));
    }

    // finish=true instantly completes whatever was mid-reveal instead of
    // leaving it frozen partway through — used when a second thing (e.g.
    // the handoff pre-chat card's subtitle) claims the single shared
    // animation slot while an AI chat bubble is still revealing. The
    // bubble just jumps to its full text rather than staying stuck at
    // whatever word it was on.
    function stopTypewriter(finish) {
      if (typewriter) {
        if (typewriter.timer) clearInterval(typewriter.timer);
        if (finish) {
          var body = lastRenderedBody;
          var el = body && body.querySelector ? body.querySelector('[data-typing-id="' + typewriter.id + '"]') : null;
          if (el) {
            revealFinalText(el, typewriter.tokens.join(''));
            var host = el.closest('[data-typing-host]');
            if (host) host.removeAttribute('data-typing-active');
          }
        }
      }
      typewriter = null;
    }

    function tickTypewriter() {
      if (!typewriter) return;
      var step = typewriter.step || 1;
      typewriter.revealedCount = Math.min(typewriter.tokens.length, typewriter.revealedCount + step);
      var done = typewriter.revealedCount >= typewriter.tokens.length;
      var body = lastRenderedBody;
      var el = body && body.querySelector ? body.querySelector('[data-typing-id="' + typewriter.id + '"]') : null;
      if (el) {
        // Mid-reveal stays plain text on purpose — half a URL is not a link,
        // and textContent cannot be fooled by a partially typed one.
        if (done) revealFinalText(el, typewriter.tokens.join(''));
        else el.textContent = typewriter.tokens.slice(0, typewriter.revealedCount).join('');
        if (done) {
          var host = el.closest('[data-typing-host]');
          if (host) host.removeAttribute('data-typing-active');
        }
        chatScrollToBottom(body, false, true);
        typewriter.misses = 0;
      } else if (++typewriter.misses > 3) {
        // The reveal target vanished (re-render, view switch). Bail out so the
        // next paint shows the complete text instead of an empty bubble.
        stopTypewriter();
        return;
      }
      if (done) stopTypewriter();
    }

    // Word-per-tick reveal, not char-per-tick — each token is one word plus
    // its trailing whitespace, so join('') reconstructs the original text
    // exactly (including newlines) once fully revealed. Generic: id just
    // has to match a `data-typing-id` attribute buildMessagesHtml() (or any
    // other renderer) puts on the element to reveal into.
    //
    // It never moves for a visitor who asked for less motion (the text is
    // there at once), and never runs longer than TYPEWRITER_MAX_MS: a long
    // reply reveals more words per tick (WCAG 2.2.2 asks a way to stop
    // anything moving for over 5 s; this one simply ends sooner).
    var TYPEWRITER_TICK_MS = 85;
    var TYPEWRITER_MAX_MS = 4000;
    function prefersReducedMotion() {
      try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
      catch (_) { return false; }
    }
    function startTypewriterFor(id, text) {
      if (!id) return;
      var str = (text || '').toString();
      if (!str.trim()) return;
      if (typewriter && typewriter.id === id) return; // already animating this one
      stopTypewriter(true);
      if (prefersReducedMotion()) {
        // Whole at once. A message bubble is painted whole with no reveal
        // running; a node already painted empty for the reveal (the
        // hand-off card's subtitle) gets its text now.
        var body = lastRenderedBody;
        var el = body && body.querySelector ? body.querySelector('[data-typing-id="' + id + '"]') : null;
        if (el) {
          revealFinalText(el, str);
          var host = el.closest('[data-typing-host]');
          if (host) host.removeAttribute('data-typing-active');
        }
        return;
      }
      var tokens = str.match(/\S+\s*/g) || [str];
      var step = Math.max(tokens.length > 90 ? 2 : 1, Math.ceil(tokens.length / Math.floor(TYPEWRITER_MAX_MS / TYPEWRITER_TICK_MS)));
      // Start with the first token already revealed so the bubble never
      // paints empty for a frame (or forever, if the reveal node is missing).
      typewriter = { id: id, tokens: tokens, revealedCount: 1, step: step, timer: null, misses: 0 };
      typewriter.timer = setInterval(tickTypewriter, TYPEWRITER_TICK_MS);
    }

    function startTypewriter(msg) {
      if (!msg || !msg.__id || msg.senderType !== 'ai') return;
      startTypewriterFor(msg.__id, msg.body);
    }
    function loadQnaSuggestions() {
      if (qnaState.loaded || qnaState.loading) return;
      qnaState.loading = true;
      var url = ctx.apiBase + '/api/widget/ai-agent/qna-suggestions?locale=' +
        encodeURIComponent(ctx.locale || 'en') + '&limit=10';
      ctx.fetchWith(url, { method: 'GET' })
        .then(function (r) { return r.ok ? r.json() : { questions: [] }; })
        .then(function (data) {
          qnaState.loading = false;
          qnaState.loaded = true;
          qnaState.questions = (data && Array.isArray(data.questions)) ? data.questions : [];
          if (qnaState.questions.length) renderBody();
        })
        .catch(function () {
          qnaState.loading = false;
          qnaState.loaded = true; // don't retry every render on persistent failure
          qnaState.questions = [];
        });
    }

    function renderQnaChips() {
      return Presentation.qnaChipsHtml({
        questions: qnaState.questions,
        expanded: qnaState.expanded,
        collapsedCount: QNA_COLLAPSED_COUNT,
      });
    }

    function wireQnaChips(body) {
      var block = body.querySelector('[data-qna]');
      if (!block) return;
      var chips = block.querySelectorAll('[data-qna-question]');
      for (var i = 0; i < chips.length; i++) {
        chips[i].addEventListener('click', function () {
          var question = this.getAttribute('data-qna-question');
          // One of the owner's may start a guided flow, as a topic does; it is asked where that cannot start.
          var its = qnaState.questions.filter(function (q) { return q && q.flow_id && q.question === question; })[0];
          if (!question || its && ctx.flows.start(its.flow_id) || ext('chip', question)) return;
          sendMessage(question, renderBody);
          // Chips only ever render while the AI still owns the thread (no
          // visitor message sent yet), so this is always the right moment.
          try { callBridge.showAiThinking && callBridge.showAiThinking(); } catch (_) {}
        });
      }
      var moreBtn = block.querySelector('[data-qna-more]');
      if (moreBtn) {
        moreBtn.addEventListener('click', function () {
          qnaState.expanded = true;
          renderBody();
        });
      }
    }

    /** The key (`client_message_id`, its bubble's localId) the send behind this server row carried, or null. */
    function sendKeyOf(row) {
      return (row.metadata && row.metadata.client_message_id) || null;
    }

    /** When the server stored this row, in ms (NaN when it does not say). */
    function serverTimeOf(row) { return new Date(row.time || NaN).getTime(); }

    function mergeIncoming(incoming) {
      lastMergedNewAiMessage = null;
      if (!incoming || !incoming.length) return false;
      var s = chatStore.get();
      var messages = s.messages.slice();
      var seenIds = Object.assign({}, s.seenIds);
      var changed = false;

      // The server's time of what is on screen already (`serverAt`; the
      // visitor's own bubbles show the device's): new rows take their place by it.
      var times = {};
      incoming.forEach(function (m) {
        if (m.id) times[m.id] = serverTimeOf(m);
        if (sendKeyOf(m)) times[sendKeyOf(m)] = serverTimeOf(m);
      });
      messages.slice().forEach(function (b) {
        var at = times[b.__id] || times[b.localId];
        if (at && at !== b.serverAt) stored(b, at);
      });
      // The server's time of a bubble is known: written while away, it may
      // have been stored after rows that stand below it, or before one above
      // it. It moves only then; a bubble without a time holds its place.
      function stored(b, at) {
        b.serverAt = at;
        var from = messages.indexOf(b);
        var to = from;
        var i;
        for (i = from + 1; i < messages.length; i++) if (messages[i].serverAt < at) to = i;
        if (to === from) for (i = from - 1; i >= 0; i--) if (messages[i].serverAt > at) to = i;
        if (to === from) return;
        messages.splice(to, 0, messages.splice(from, 1)[0]);
        changed = true;
      }

      incoming.forEach(function (m) {
        if (hiddenRow(m)) return;
        var id = m.id || (m.time + ':' + (m.text || m.body || ''));
        var senderRaw = m.role || m.sender || m.sender_type || 'agent';
        var sender = (senderRaw === 'visitor' || senderRaw === 'contact') ? 'visitor' : 'operator';
        // `role` is a lossy server-side mapping (system/widget.ts, realtime/
        // publish.ts) that collapses BOTH real human operators and the AI
        // into 'agent' — it was only ever meant to answer "which side of
        // the bubble" (visitor vs. everyone else), never "is this a human".
        // `sender_type` is the accurate raw DB value ('contact'|'agent'|
        // 'system'|'ai') and is present on every delivery path (poll,
        // history, realtime) — prefer it here so AI-vs-human distinctions
        // (the "AI" badge, and deriveChatTabState's handoff detection)
        // don't misfire the moment an AI reply arrives over realtime.
        var senderTypeRaw = m.sender_type || senderRaw;
        var text = m.text || m.body || '';
        var seenAt = m.seen_at || null;

        // Phase 7 — monotonic seen merge: if we already rendered this message
        // (by canonical id), update lifecycle status forward only. Never
        // regress sent → sending or seen → sent.
        if (seenIds[id]) {
          // Realtime can beat /poll or /history. Older/reconnecting publishers
          // may deliver the message before public operator identity is present;
          // the later enriched copy has the same canonical id and used to be
          // discarded wholesale, leaving the stand-in name forever. Merge
          // identity forward without replacing an already-known value.
          var incomingSenderName = aiOwnName(senderTypeRaw, m.sender_name)
            || (m.metadata && typeof m.metadata === 'object' ? aiOwnName(senderTypeRaw, m.metadata.agent_name) : null)
            || null;
          // The AI's stand-in name (aiFallbackName) gives way to a real one.
          var standIn = aiFallbackName(t, senderTypeRaw);
          // No `metadata.agent_logo_url` fallback. That field was a URL
          // snapshot naming ONE storage provider, frozen into the message
          // row at insert time; it stops resolving the moment a different
          // provider is promoted, so rows that still carry one would draw a
          // dead image. The server now puts the DERIVED link on the
          // envelope (`sender_avatar`) on both the realtime and /poll
          // paths -- see server/services/ai-agent/responder.ts.
          var incomingSenderAvatar = m.sender_avatar || null;
          if (incomingSenderName || incomingSenderAvatar) {
            for (var si = 0; si < messages.length; si++) {
              if (messages[si].__id !== id) continue;
              if ((!messages[si].senderName || (standIn && messages[si].senderName === standIn))
                  && incomingSenderName && incomingSenderName !== messages[si].senderName) {
                messages[si].senderName = incomingSenderName;
                changed = true;
              }
              if (!messages[si].senderAvatar && incomingSenderAvatar) {
                messages[si].senderAvatar = incomingSenderAvatar;
                changed = true;
              }
              break;
            }
          }
          if (sender === 'visitor' && seenAt) {
            for (var u = 0; u < messages.length; u++) {
              if (messages[u].__id === id && messages[u].status !== 'seen') {
                messages[u].status = 'seen';
                messages[u].seenAt = seenAt;
                changed = true;
                break;
              }
            }
          }
          // Phase 9 — system invitation cards mutate (pending → joined /
          // expired / cancelled / declined). When the same message id comes
          // back with a different invitation status, patch it in place so
          // the card re-renders without duplicating.
          if (senderRaw === 'system' && m.metadata && typeof m.metadata === 'object'
              && m.metadata.kind === 'call_invitation') {
            for (var sm = 0; sm < messages.length; sm++) {
              if (messages[sm].__id === id) {
                var prevMeta = messages[sm].metadata || {};
                // One being joined or declined here is the answer's to change, unless the server says so.
                var statusNow = answering[m.metadata.invitation_id] ? m.metadata.status : invitationStatus(m.metadata);
                if (prevMeta.status !== statusNow || prevMeta.expires_at !== m.metadata.expires_at) {
                  messages[sm].metadata = Object.assign({}, m.metadata, { status: statusNow });
                  changed = true;
                }
                break;
              }
            }
          }
          return;
        }
        seenIds[id] = true;

        if (sender === 'visitor') {
          // The server's copy of a message this tab sent takes that message's
          // own bubble: by the canonical id once onAccepted bound it, else by
          // the key its send carried (two may say the same words, and the
          // copies and the answers come in any order). A row without a key is
          // told by its words: the oldest bubble without an id, one that
          // failed only when there is no other.
          var dupIdx = -1;
          var byWords = -1;
          var sentKey = sendKeyOf(m);
          for (var d = 0; d < messages.length; d++) {
            var own = messages[d];
            if (own.sender !== 'visitor') continue;
            if (own.__id === id || (sentKey && own.localId === sentKey)) { dupIdx = d; break; }
            if (!sentKey && !own.__id && own.body === text
                && (byWords < 0 || (messages[byWords].status === 'failed' && own.status !== 'failed'))) byWords = d;
          }
          if (dupIdx < 0) dupIdx = byWords;
          if (dupIdx >= 0) {
            messages[dupIdx].__id = id;
            // Lifecycle: optimistic 'sending'/'sent' is at least 'sent' once
            // backend echoes it back; promote to 'seen' only if backend says so.
            var prev = messages[dupIdx].status;
            if (seenAt) {
              messages[dupIdx].status = 'seen';
              messages[dupIdx].seenAt = seenAt;
            } else if (prev !== 'seen') {
              messages[dupIdx].status = 'sent';
            }
            // (One told by its words has no time yet.)
            if (!messages[dupIdx].serverAt) stored(messages[dupIdx], serverTimeOf(m));
            changed = true;
            return;
          }
        }

        // The server's copy of a greeting drawn from the intro preview (its
        // row is written just before the visitor's first message) takes that
        // bubble's place and time: never drawn twice.
        if (m.metadata && m.metadata.source === 'ai_agent_intro') {
          for (var li = 0; li < messages.length; li++) {
            if (!messages[li].introLocal) continue;
            messages[li] = Object.assign({}, messages[li], { __id: id, introLocal: false, metadata: m.metadata, serverAt: serverTimeOf(m) });
            changed = true;
            return;
          }
        }

        var row = {
          body: text,
          sender: sender,
          time: m.time ? new Date(m.time) : new Date(),
          serverAt: serverTimeOf(m),
          __id: id,
          attachment: m.attachment || null,
          // Operator identity surfaced by /poll and /history. Used by the
          // chat renderer to draw a small avatar next to each agent bubble
          // (Intercom-style). Null on visitor / system / AI messages with no
          // resolvable profile (an AI one in `default`: aiFallbackName).
          senderName: aiOwnName(senderTypeRaw, m.sender_name)
            || (m.metadata && typeof m.metadata === 'object' ? aiOwnName(senderTypeRaw, m.metadata.agent_name) : null)
            || aiFallbackName(t, senderTypeRaw),
          // Derived server-side from the stored storage key; never a URL
          // snapshotted into the row (see the merge path above).
          senderAvatar: m.sender_avatar || null,
          // Phase 7 — lifecycle (visitor messages only have a meaningful status).
          status: sender === 'visitor' ? (seenAt ? 'seen' : 'sent') : null,
          seenAt: sender === 'visitor' ? seenAt : null,
          // Phase 9 — system messages may carry a metadata payload (e.g.
          // { kind: 'call_invitation', invitation_id, channel, status,
          // expires_at }). Plain chat bubbles ignore this; the renderer
          // detects the kind and draws an interactive card instead.
          senderType: senderTypeRaw,
          metadata: (m.metadata && typeof m.metadata === 'object')
            ? (m.metadata.kind === 'call_invitation' ? Object.assign({}, m.metadata, { status: invitationStatus(m.metadata) }) : m.metadata)
            : null,
          // Structured reply-to-message relationship, resolved server-side
          // (server/routes/widget.ts + enrichMessagesWithReplyTo) on every
          // delivery path — send response, realtime envelope, /poll,
          // /history, /identity/history. Consumed by
          // presentation-default.js's `m.replyTo.text` quote-box render.
          // The legacy "> quoted text" body convention still renders
          // correctly on its own (unchanged) if this is ever absent.
          // A quoted system row comes as its kind (and the names its
          // sentence needs), written here in the visitor's language.
          replyTo: m.reply_to ? {
            id: m.reply_to.id,
            text: m.reply_to.kind ? systemRowText(t, ctx.locale, m.reply_to.kind, m.reply_to.meta) : m.reply_to.text,
            senderType: m.reply_to.sender_type,
            dir: m.reply_to.kind ? widgetDir(ctx) : 'auto',
          } : null,
        };
        // In the server's order, whatever order rows come in: what a history
        // brings may be older than a reply that came live meanwhile. A bubble
        // whose server time is not known yet holds nothing back.
        var place = messages.length;
        for (var p = place - 1; p >= 0; p--) {
          if (!messages[p].serverAt) continue;
          if (!(messages[p].serverAt > row.serverAt)) break;
          place = p;
        }
        messages.splice(place, 0, row);
        // Live-arrival marker for the typewriter reveal — the caller (the
        // realtime/poll transport handler) reads this after merge to know
        // whether a NEW AI reply just landed, as opposed to bootstrapHistory
        // replaying the past. Last one wins if a batch has more than one.
        if (senderTypeRaw === 'ai') lastMergedNewAiMessage = row;
        changed = true;
      });

      if (changed) chatStore.set({ messages: messages, seenIds: seenIds });
      return changed;
    }

    function renderEmpty(body) {
      // Presentation owns the markup — Core only decides WHAT to show.
      body.innerHTML = Presentation.emptyHtml();
      lastRenderedRowCount = 0;
      lastRenderedChatHtml = null;
      body.scrollTop = body.scrollHeight;
      ext('empty', body);
      if (ctx.markTopics) ctx.markTopics();
    }


    // ─── Phase 6b — attachment renderer (provider-safe) ───
    // Always loads files via the backend proxy route /api/widget/attachments/:id.
    // We never inline file bytes, never expose provider URLs, never embed
    // arbitrary uploaded HTML/SVG. Only the safe metadata is used here.
    function renderMessageAttachment(att) {
      return Presentation.messageAttachmentHtml(att);
    }

    // ─── Phase 9 — Call invitation card renderer ───
    // System messages with metadata.kind === 'call_invitation' are rendered
    // as an interactive card. The persisted system message is the canonical
    // source; this is purely presentation. Click handlers are wired via
    // event delegation in renderChat() below, so re-renders never leak
    // listeners.
    function fmtInvitationRemaining(expiresAtIso) {
      return Presentation.format.invitationRemaining(expiresAtIso);
    }

    function renderCallEndedRow(msg) {
      return Presentation.callEndedRowHtml(msg);
    }

    function renderRoutingOutcomeRow(msg) {
      return Presentation.routingOutcomeRowHtml(msg);
    }

    // `expires_at` is the server's time, and a renderer counts on the device's
    // clock: it is handed the same moment on that one.
    function onDeviceClock(at) {
      var bus = window.__gs_token;
      var ahead = bus && bus.now ? bus.now() - Date.now() : 0;
      var ms = new Date(at).getTime() - ahead;
      return ahead && isFinite(ms) ? new Date(ms).toISOString() : at;
    }

    function renderCallInvitationCard(msg) {
      return Presentation.callInvitationCardHtml(msg);
    }

    // An open invitation counts down while its card is on screen: one timer
    // for every template, writing only the time (nothing is drawn again, and
    // the line is no live region, so a screen reader is not told each second).
    // At zero the card says what an expired invitation says.
    var inviteTimer = null;
    function countInvitations(body) {
      if (inviteTimer || !body.querySelector('[data-ci-card].ci-status-pending')) return;
      if (callBridge.inviteShown) callBridge.inviteShown();
      inviteTimer = setInterval(function () {
        var cards = body.isConnected ? body.querySelectorAll('[data-ci-card].ci-status-pending') : [];
        if (!cards.length) { clearInterval(inviteTimer); inviteTimer = null; return; }
        if (!(callBridge.chatInView && callBridge.chatInView())) return;
        var metas = {};
        chatStore.get().messages.forEach(function (m) {
          if (m.metadata && m.metadata.kind === 'call_invitation') metas[m.metadata.invitation_id] = m.metadata;
        });
        var over = [];
        Array.prototype.forEach.call(cards, function (card) {
          var id = card.getAttribute('data-ci-card');
          var at = metas[id] && metas[id].expires_at;
          // One being joined or declined right now is the answer's to change.
          if (!at || card.querySelector('[aria-busy]')) return;
          at = onDeviceClock(at);
          if (new Date(at).getTime() <= Date.now()) { over.push(id); return; }
          var line = card.querySelector('.ci-meta');
          var left = fmtInvitationRemaining(at);
          if (line && line.lastChild && line.lastChild.textContent !== left) line.lastChild.textContent = left;
        });
        over.forEach(function (id) { patchInvitationStatusLocally(id, 'expired'); });
        if (!over.length) return;
        if (callBridge.stopRingtone) callBridge.stopRingtone();
        renderBody();
      }, 1000);
    }

    function callInvitationContext() {
      try {
        var apiBase = ctx && ctx.apiBase ? ctx.apiBase : '';
        var workspaceId = ctx && ctx.workspaceId ? ctx.workspaceId : '';
        var token = (window.__gs_token && window.__gs_token.get && window.__gs_token.get()) || '';
        var ident = window.__gs_identity || {};
        return {
          apiBase: apiBase,
          workspaceId: workspaceId,
          token: token,
          visitorId: ident.visitorId || null,
          sessionId: ident.sessionId || null,
        };
      } catch (_) {
        return { apiBase: '', workspaceId: '', token: '', visitorId: null, sessionId: null };
      }
    }

    /** `more`: what this action says beside who asks (`screen_share` of a join). */
    function postCallInvitationAction(invitationId, action, more) {
      var c = callInvitationContext();
      if (!c.apiBase || !c.workspaceId || !c.token) {
        return Promise.reject(new Error('widget context not ready'));
      }
      var h = { 'Content-Type': 'application/json', 'X-Widget-Token': c.token };
      try { if (window.__gs_token.vc) h['X-Widget-Visitor'] = window.__gs_token.vc; } catch (_) {}
      return fetch(c.apiBase + '/api/widget/call-invitations/' + encodeURIComponent(invitationId) + '/' + action, {
        method: 'POST',
        credentials: 'include',
        headers: h,
        body: JSON.stringify(Object.assign({
          workspace_id: c.workspaceId,
          visitor_id: c.visitorId || undefined,
          session_id: c.sessionId || undefined,
        }, more)),
      }).then(function (r) {
        if (!r.ok) return r.json().catch(function () { return {}; })
          .then(function (b) { throw new Error(b.error || 'http_' + r.status); });
        return r.json();
      });
    }

    /**
     * What a call under way asks of its invitation's own routes (a shown
     * screen, runtime-share.js): a promise of { status, body }, status 0
     * without an answer in 15 s, never rejected. `last`: the page is going,
     * and the request must outlive it.
     */
    function askCallInvitation(invitationId, method, path, more, last) {
      var c = callInvitationContext();
      var who = { workspace_id: c.workspaceId, visitor_id: c.visitorId || undefined, session_id: c.sessionId || undefined };
      var url = c.apiBase + '/api/widget/call-invitations/' + encodeURIComponent(invitationId) + path;
      var init = { method: method };
      if (method === 'GET') {
        url += '?' + Object.keys(who).filter(function (k) { return who[k]; })
          .map(function (k) { return k + '=' + encodeURIComponent(who[k]); }).join('&');
      } else {
        init.headers = { 'Content-Type': 'application/json' };
        init.body = JSON.stringify(Object.assign(who, more));
      }
      if (last) init.keepalive = true;
      return new Promise(function (resolve) {
        var timer = setTimeout(function () { end(0); }, 15000);
        function end(status, body) {
          clearTimeout(timer);
          resolve({ status: status, body: body || {} });
        }
        ctx.fetchWith(url, init).then(function (r) {
          return r.json().then(function (j) { end(r.status, j); }, function () { end(r.status); });
        }).catch(function () { end(0); });
      });
    }

    // Local optimistic patch: swap the in-memory metadata for an invitation
    // card so the UI reflects state instantly. The next /poll tick will
    // confirm with the server-canonical metadata.
    function patchInvitationStatusLocally(invitationId, status) {
      var s = chatStore.get();
      var arr = s.messages.slice();
      var changed = false;
      for (var i = 0; i < arr.length; i++) {
        var m = arr[i];
        if (m.senderType === 'system' && m.metadata && m.metadata.kind === 'call_invitation'
            && m.metadata.invitation_id === invitationId) {
          arr[i] = Object.assign({}, m, {
            metadata: Object.assign({}, m.metadata, { status: status }),
          });
          changed = true;
        }
      }
      if (changed) chatStore.set({ messages: arr });
    }

    /** The invitations whose Join or Decline waits for its answer. */
    var answering = {};
    function handleCallInvitationClick(ev) {
      ev.preventDefault();
      var btn = ev.currentTarget;
      if (!btn || btn.disabled) return;
      var action = btn.getAttribute('data-ci-action');
      var invitationId = btn.getAttribute('data-ci-id');
      if (!action || !invitationId) return;
      // Where the card lives (the widget's shadow root), for a failure's line.
      var ciRoot = btn.getRootNode ? btn.getRootNode() : null;
      // One call at a time: another tab of the visitor's is in one.
      if (action === 'join' && ctx.tabs && ctx.tabs.callElsewhere()) { showCallInvitationError(invitationId, 'call_elsewhere', ciRoot); return; }

      // One call at a time: the call widget of this page has one. It is said,
      // and the invitation stays open for when that is over.
      if (action === 'join' && callBridge.elsewhere && callBridge.elsewhere()) {
        if (callBridge.stopRingtone) callBridge.stopRingtone();
        showCallInvitationError(invitationId, 'one_call', ciRoot);
        return;
      }

      btn.disabled = true;
      var prevText = btn.textContent;
      btn.textContent = action === 'join'
        ? (t('ciJoining') || 'Joining…')
        : (t('ciDeclining') || 'Declining…');
      btn.setAttribute('aria-busy', 'true');
      answering[invitationId] = action;
      // Either action ends the "ringing" phase from the visitor's POV.
      try {
        if (deps.callBridge && typeof deps.callBridge.stopRingtone === 'function') {
          deps.callBridge.stopRingtone();
        }
      } catch (_) {}

      if (action === 'decline') {
        postCallInvitationAction(invitationId, 'decline')
          .then(function (r) {
            delete answering[invitationId];
            // Joined in another tab meanwhile: the card says so.
            patchInvitationStatusLocally(invitationId, (r && r.status) || 'declined');
          })
          .catch(function (err) {
            delete answering[invitationId];
            btn.disabled = false;
            btn.textContent = prevText;
            btn.removeAttribute('aria-busy');
            Util.warn('[gs-call] decline failed:', err && err.message);
          });
        return;
      }

      // Join — reuse the existing runtime-call accept/connect path.
      var channel = btn.getAttribute('data-ci-channel') === 'video' ? 'video' : 'audio';
      // Phase 9 hardening — the call runtime is loaded asynchronously
      // alongside the chat runtime (see loader.js). Visitors who click
      // Join very fast (or whose network slowed the runtime-call.js
      // request) used to hit `call_runtime_unavailable` because we
      // checked the global synchronously. We now:
      //   1. Show a real "Opening call…" state on the button.
      //   2. Await loader's readiness promise (or lazy-inject if missing).
      //   3. Only call the join API once the runtime is actually ready.
      //   4. Surface a real error if the runtime never becomes available.
      btn.textContent = (t('ciOpeningCall') || 'Opening call…');
      // What this browser can do with a shown screen goes with the join
      // (null: this call shares none).
      var sharing = callBridge.shareReady ? callBridge.shareReady() : null;
      ensureCallRuntimeReady(8000)
        .then(function () { return sharing; })
        .then(function (able) {
          return postCallInvitationAction(invitationId, 'join', able ? { screen_share: able } : null);
        })
        .then(function (bundle) {
          delete answering[invitationId];
          // Pass 2 — drive the headless engine directly. No popup, no
          // legacy `incoming(...)` shim. The in-panel call surface
          // (renderCallSurface) is wired up via callSurfaceStore.
          var engine = window.__gs_call && window.__gs_call.engine;
          if (!engine || typeof engine.connect !== 'function') {
            throw new Error('call_runtime_unavailable');
          }
          subscribeToEngineOnce();
          openCallSurface({
            invitationId: invitationId,
            callId: bundle.call_id,
            channel: bundle.call_type || channel,
            share: bundle.screen_share,
          });
          patchInvitationStatusLocally(invitationId, 'joined');
          renderBody();
          // From here the call surface speaks for the call. A failure is
          // said there, not under the card, which has no Join any more.
          engine.connect({
            wsUrl: bundle.ws_url,
            token: bundle.token,
            turn: bundle.turn || { urls: [] },
            ice_policy: bundle.ice_policy || 'all',
            publishMic: true,
            publishCamera: (bundle.call_type || channel) === 'video',
            videoQuality: window.__gs_call_video_quality || (bundle && bundle.video_quality) || 'auto',
          }).catch(function (err) { callFailed(invitationId, err); });
        })
        .catch(function (err) {
          delete answering[invitationId];
          btn.disabled = false;
          btn.textContent = prevText;
          btn.removeAttribute('aria-busy');
          var msg = (err && err.message) || 'unknown';
          Util.warn('[gs-call] join failed:', msg);
          // Surface a visible message under the card so the visitor isn't
          // left wondering. Reuses the existing card so we don't introduce
          // a new toast surface.
          showCallInvitationError(invitationId, msg, ciRoot);
        });
    }

    /**
     * Resolve when the call engine (window.__gs_call.engine) is in. Strategy:
     *   1. If already present → immediate.
     *   2. Else await loader's readiness promise (set when loader injects
     *      runtime-call.js).
     *   3. If neither exists, lazy-inject the script ourselves using the
     *      asset base hint loader exposed via window.__gs_call_url. The same
     *      when the load that promise stands for has failed.
     *   4. Bound by a hard timeout so the visitor never hangs forever.
     */
    // The call module is in once its headless engine is (runtime-call.js,
    // `window.__gs_call.engine`); it has had no `incoming` since Pass 2.
    function callEngineReady() {
      var c = window.__gs_call;
      return !!(c && c.engine && typeof c.engine.connect === 'function');
    }
    // A load that failed is not kept: the next request asks for the file again.
    function forgetCallRuntime(ready) {
      if (window.__gs_call_ready !== ready) return;
      window.__gs_call_ready = null;
      Array.prototype.forEach.call(document.querySelectorAll('script[data-gs-runtime-call]'), function (tag) { tag.remove(); });
    }
    function ensureCallRuntimeReady(timeoutMs) {
      if (callEngineReady()) {
        return Promise.resolve();
      }
      function load() {
        // Lazy-inject if loader never queued it (e.g. asset base unknown
        // until config landed) or its load failed. Best-effort — failure
        // rejects the promise.
        var ready = new Promise(function (resolve, reject) {
          var url = (window.__gs_call_config && window.__gs_call_config.url) || window.__gs_call_url;
          if (!url) {
            // Derive from current runtime script tag if loader didn't
            // expose it. The selector matches both unhashed
            // (`/widget/runtime.js`) and hashed (`/widget/runtime-abc.js`
            // or `/widget/runtime.abc.js`) filenames so production
            // CDN-hashed builds resolve correctly.
            try {
              var rs = document.querySelector('script[data-gs-runtime]')
                    || document.querySelector('script[src*="/widget/runtime"][src$=".js"]')
                    || document.querySelector('script[src*="/widget/runtime.js"]');
              if (rs && rs.src) url = rs.src.replace(/runtime(?:-[a-z]{2,3})?(?:[.-][A-Za-z0-9]+)?\.js(?:\?[^#]*)?(?:#.*)?$/, 'runtime-call.js');
            } catch (_) { /* noop */ }
          }
          if (!url) {
            Util.warn('[gs-call] runtime URL unknown — missing config.callRuntimeUrl/window.__gs_call_url and runtime <script> tag fallback failed');
            return reject(new Error('call_runtime_url_unknown'));
          }
          // Cache so subsequent re-tries don't re-derive.
          window.__gs_call_url = url;
          window.__gs_call_config = window.__gs_call_config || {};
          window.__gs_call_config.url = url;
          var existing = document.querySelector('script[data-gs-runtime-call]');
          if (existing) {
            // Already injected; just poll.
            var t0 = Date.now();
            var iv = setInterval(function () {
              if (callEngineReady()) {
                clearInterval(iv); resolve();
              } else if (Date.now() - t0 > (timeoutMs || 8000)) {
                clearInterval(iv); reject(new Error('call_runtime_timeout'));
              }
            }, 100);
            return;
          }
          // The hashed name, then the canonical one (see ModuleLoader.load).
          var inject = function (src, fallback) {
            var s = document.createElement('script');
            s.src = src;
            s.async = true;
            s.setAttribute('data-gs-runtime-call', 'true');
            s.onload = function () {
              if (callEngineReady()) resolve();
              else reject(new Error('call_runtime_loaded_but_missing_api'));
            };
            s.onerror = function () {
              if (!fallback || fallback === src) return reject(new Error('call_runtime_load_failed'));
              s.remove();
              inject(fallback);
            };
            document.head.appendChild(s);
          };
          inject(url, moduleSources(ctx, 'call', 'runtime-call.js').url);
        });
        window.__gs_call_ready = ready;
        ready.then(null, function () { forgetCallRuntime(ready); });
        return ready;
      }
      var asked = window.__gs_call_ready;
      var ready = !asked ? load() : asked.then(null, function () {
        forgetCallRuntime(asked);
        return window.__gs_call_ready || load();
      });
      // Wrap in a hard timeout so a stuck network never freezes the UI.
      return new Promise(function (resolve, reject) {
        var done = false;
        var to = setTimeout(function () {
          if (done) return;
          done = true;
          reject(new Error('call_runtime_timeout'));
        }, timeoutMs || 8000);
        ready.then(function (v) {
          if (done) return; done = true; clearTimeout(to); resolve(v);
        }).catch(function (err) {
          if (done) return; done = true; clearTimeout(to); reject(err);
        });
      });
    }

    /**
     * Render a small inline error row beneath an invitation card so the
     * visitor sees a real failure reason instead of a silently re-enabled
     * button. Idempotent — replaces previous error for the same card.
     */
    function showCallInvitationError(invitationId, message, root) {
      try {
        // The card is in the widget's shadow root (the clicked button's
        // root, taken at the click: a repaint since may have replaced the
        // button), never in the host page's document.
        var scope = root && typeof root.querySelectorAll === 'function' ? root : document;
        var card = null;
        Array.prototype.some.call(scope.querySelectorAll('[data-ci-card]'), function (el) {
          if (el.getAttribute('data-ci-card') === String(invitationId)) { card = el; return true; }
          return false;
        });
        if (!card) return;
        var prev = card.querySelector('.ci-err');
        if (prev) prev.remove();
        var div = document.createElement('div');
        div.className = 'ci-err';
        div.setAttribute('role', 'alert');
        var label;
        if (message === 'call_runtime_timeout' || message === 'call_runtime_load_failed' || message === 'call_runtime_loaded_but_missing_api' || message === 'call_runtime_unavailable') {
          label = (t('ciErrCallRuntime') || 'Call service is starting. Please tap Join again.');
        } else if (message === 'call_elsewhere') {
          label = ctx.config.controls.words.callElsewhere;
        } else if (message === 'one_call') {
          label = ctx.config.calls.words.oneCall;
        } else {
          label = (t('ciErrJoin') || 'Could not join the call. Please try again.');
        }
        div.textContent = label;
        card.appendChild(div);
      } catch (_) { /* noop */ }
    }

    function renderPrechatFieldRow(identity, key, type, value) {
      return Presentation.prechatFieldRowHtml(identity, key, type, value);
    }
    // markup via renderPrechatFieldRow(). Only the surrounding HTML differs.
    function wirePrechatForm(body, identity, onSubmitted, opts) {
      opts = opts || {};
      function getInput(key) { return body.querySelector('[data-prechat="' + key + '"]'); }
      function clearError(key) {
        var el = body.querySelector('[data-err="' + key + '"]');
        if (el) { el.classList.remove('visible'); el.textContent = ''; }
        var f = body.querySelector('[data-field="' + key + '"]');
        if (f) f.classList.remove('has-error');
        var input = getInput(key);
        if (input) input.setAttribute('aria-invalid', 'false');
      }
      function showError(key, msg) {
        var el = body.querySelector('[data-err="' + key + '"]');
        if (el) { el.textContent = msg; el.classList.add('visible'); }
        var f = body.querySelector('[data-field="' + key + '"]');
        if (f) f.classList.add('has-error');
        var input = getInput(key);
        if (input) {
          input.setAttribute('aria-invalid', 'true');
          try { input.focus(); } catch (_) {}
        }
      }
      function markValid(key, valid) {
        var f = body.querySelector('[data-field="' + key + '"]');
        if (!f) return;
        if (valid) f.classList.add('is-valid'); else f.classList.remove('is-valid');
      }
      // What is not a field's (the server's own error, too many attempts, no
      // connection) is said under the fields, never not at all.
      function formError(msg) {
        var el = body.querySelector('[data-err="form"]');
        if (!el && msg) {
          var anchor = body.querySelector('[data-gs-form="prechat"]') || body.querySelector('.prechat-fields') || body.querySelector('[data-prechat-submit]');
          if (!anchor || !anchor.parentNode) return;
          el = document.createElement('div');
          el.className = 'prechat-error err visible';
          el.setAttribute('data-err', 'form');
          el.setAttribute('role', 'alert');
          anchor.parentNode.insertBefore(el, anchor.nextSibling);
        }
        if (el) el.textContent = msg || '';
      }
      /** The server's refusal, under its field when it names one. */
      function showRefusal(resp) {
        resp = resp || {};
        if (forms.refused(asks, resp)) return;
        if (resp.error === 'privacy_consent_required') {
          identity.consentError(body.querySelector('[data-prechat-privacy]'), t('privacyConsentRequired'));
          return;
        }
        var details = resp.details || {};
        var f = resp.field || ['name', 'email', 'phone'].filter(function (k) { return details[k]; })[0];
        if (f && getInput(f)) {
          showError(f, t(/_required$/.test(resp.error || '') ? 'fieldRequired'
            : f === 'email' ? 'invalidEmail' : f === 'phone' ? 'invalidPhone' : 'fieldRequired'));
          return;
        }
        formError(t(resp.status === 429 ? 'formRate' : resp.error === 'network' ? 'formOffline' : 'formError'));
      }
      function liveValidate(k, val) {
        var v = (val || '').trim();
        if (!v) { markValid(k, false); return; }
        if (k === 'email') markValid(k, Util.isValidEmail(v));
        else if (k === 'phone') markValid(k, Util.isValidPhone(v));
        else markValid(k, v.length >= 2);
      }
      ['name', 'email', 'phone'].forEach(function (k) {
        var input = getInput(k);
        if (!input) return;
        // Repaint restores whatever the visitor typed (or is submitting).
        if (!input.value && prechatDraft[k]) input.value = prechatDraft[k];
        else prechatDraft[k] = input.value || '';
        liveValidate(k, input.value);
        input.addEventListener('input', function () {
          prechatDraft[k] = input.value || '';
          clearError(k);
          liveValidate(k, input.value);
        });
        input.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') {
            e.preventDefault();
            var btn = body.querySelector('[data-prechat-submit]');
            if (btn) btn.click();
          }
        });
      });
      // The workspace's privacy line, under the fields (identity.privacyInto).
      var fieldsEl = body.querySelector('.prechat-fields');
      if (fieldsEl && fieldsEl.parentNode) identity.privacyInto(fieldsEl.parentNode, fieldsEl.nextSibling);
      var asks = opts.form && fieldsEl ? forms.place('prechat', fieldsEl.parentNode, fieldsEl.nextSibling, {
        known: function () {
          return { email: (getInput('email') || {}).value || (identityStore.get().contact || {}).email, phone: (getInput('phone') || {}).value || (identityStore.get().contact || {}).phone };
        },
        enter: function () { var b = body.querySelector('[data-prechat-submit]'); if (b) b.click(); },
        // The button comes after what it sends (t2's card has it beside its last field).
        drawn: function (slot) {
          var b = slot.ui && slot.host.previousElementSibling && slot.host.previousElementSibling.querySelector('[data-prechat-submit]');
          if (!b) return;
          var line = slot.host.parentNode.querySelector('[data-prechat-privacy]') || slot.host;
          line.parentNode.insertBefore(b, line.nextSibling);
        },
      }) : null;
      if (opts.autofocus !== false && !prechatSubmitting) {
        var firstInput = body.querySelector('.prechat-input');
        if (firstInput) try { firstInput.focus({ preventScroll: true }); } catch (_) {}
      }


      var submitBtn = body.querySelector('[data-prechat-submit]');
      if (submitBtn) {
        // A repaint mid-flight must not offer a second submit.
        if (prechatSubmitting) {
          submitBtn.disabled = true;
          submitBtn.style.opacity = '0.6';
        }
        submitBtn.addEventListener('click', function () {
          if (prechatSubmitting) return;
          formError('');
          var payload = {
            name: getInput('name') ? getInput('name').value.trim() : '',
            email: getInput('email') ? getInput('email').value.trim() : '',
            phone: getInput('phone') ? getInput('phone').value.trim() : '',
          };
          var ok = true;
          if (identity.isRequired('name') && !payload.name) { showError('name', t('fieldRequired')); ok = false; }
          if (identity.isAsked('email') && payload.email) {
            if (!Util.isValidEmail(payload.email)) { showError('email', t('invalidEmail')); ok = false; }
          } else if (identity.isRequired('email') && !payload.email) { showError('email', t('fieldRequired')); ok = false; }
          if (identity.isAsked('phone') && payload.phone) {
            if (!Util.isValidPhone(payload.phone)) { showError('phone', t('invalidPhone')); ok = false; }
          } else if (identity.isRequired('phone') && !payload.phone) { showError('phone', t('fieldRequired')); ok = false; }
          if (identity.consentMissing()) {
            identity.consentError(body.querySelector('[data-prechat-privacy]'), t('privacyConsentRequired'));
            ok = false;
          }
          if (!ok) return;

          prechatDraft = { name: payload.name, email: payload.email, phone: payload.phone };
          prechatSubmitting = true;
          submitBtn.disabled = true;
          submitBtn.style.opacity = '0.6';
          submitBtn.classList.add('is-loading');
          function over() {
            prechatSubmitting = false;
            // The button may belong to a DOM that was replaced mid-flight.
            var btn = body.querySelector('[data-prechat-submit]') || submitBtn;
            btn.disabled = false;
            btn.style.opacity = '1';
            btn.classList.remove('is-loading');
          }
          // The workspace's own fields too: checked, once their file is in.
          forms.ready(asks, function (complete) {
            if (!complete) { over(); return; }
            payload.form = forms.answers(asks, [payload.name, payload.email, payload.phone]);
            send();
          });
          function send() { identity.submitPrechat(payload, function (success, resp) {
            over();
            if (!success) {
              showRefusal(resp);
              return;
            }
            prechatDraft = { name: '', email: '', phone: '' };
            forms.sent(asks);
            if (typeof onSubmitted === 'function') onSubmitted();
          }); }
        });
      }
    }


    // "AI is thinking…" — rendered as a trailing row inside the message
    // list itself (like a normal AI bubble that hasn't arrived yet), not
    // as a separate bar above the composer. showAiThinking()/
    // hideThinkingIndicator() toggle chatStore.aiThinking; buildMessagesHtml
    // appends this on every render while that flag is true.
    function renderAiThinkingRow() {
      return Presentation.aiThinkingRowHtml();
    }


    // ─── The rating after a chat (every renderer that draws it: `csat`, at
    // the top level for `default`, a feature for t1 and t2; the template's
    // `csat` option) ───
    // Under the closed line the thread ends with (only system rows after
    // it: the server's latestClosedRow), whoever closed it (an operator, or
    // the system after a quiet period), the renderer draws the card from
    // `view.csat`: GET /api/widget/conversations/:id/csat once per closure
    // (again when the panel reopens or the history reloads), POST …/csat
    // with the pick and the comment. The answer's `subject` is 'ai' for a
    // conversation only the AI answered: the card names nobody. `ctx.rating`
    // lends the requests and the answer to runtime-late.js (the transcript
    // reads the same answer). Per conversation, for this page: the server's
    // answer (`srv`), the visitor's pick and comment, and where the rating
    // stands; `want`: the answer is (again) worth asking for.
    var rates = {};
    var rateKeep = null;
    function rateOn() {
      var p = Presentation || {};
      var f = p.features || {};
      return !!(p.csat || f.csat) && ((ctx.config || {}).templateOptions || {}).csat !== false;
    }
    function rateOf(cid) {
      return rates[cid] || (rates[cid] = { want: true, seq: 0, srv: null, at: null, rating: 0, comment: '', state: 'ask' });
    }
    /** `done(status, json)`; status 0 when the request itself failed. */
    function rateCall(cid, path, body, done) {
      var url = ctx.apiBase + '/api/widget/conversations/' + encodeURIComponent(cid) + '/' + path;
      var init = body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ workspace_id: ctx.workspaceId }, body)) }
        : { method: 'GET' };
      if (!body) url += '?workspace_id=' + encodeURIComponent(ctx.workspaceId || '');
      try {
        ctx.fetchWith(url, init).then(function (r) {
          return r.json().then(function (j) { return [r.status, j]; }, function () { return [r.status, null]; });
        }).then(function (a) { done(a[0], a[1] || {}); }, function () { done(0, {}); });
      } catch (_) { done(0, {}); }
    }
    function rateAsk(cid) {
      var c = rateOf(cid);
      if (!c.want || c.busy) return;
      c.want = false;
      c.busy = true;
      var seq = ++c.seq;
      rateCall(cid, 'csat', null, function (status, j) {
        c.busy = false;
        if (seq !== c.seq) return;
        if (status === 200) {
          c.srv = j;
          if (j.rating && j.closed_id === c.at) { c.state = 'done'; c.rating = +j.rating.score || c.rating; }
        }
        rateShow(cid);
      });
    }
    /** The closed row the thread ends with (the card's place), or null. */
    function lastClosedRow(s) {
      var msgs = s.messages || [];
      for (var i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].__id && closedRow(msgs[i])) return msgs[i];
        if (msgs[i].senderType !== 'system') break;
      }
      return null;
    }
    function rateFocus() { return lastRenderedBody && lastRenderedBody.getRootNode().activeElement; }
    /**
     * This conversation's card (and runtime-late.js's bar) repainted for its
     * new state. Only a plain thread on screen with a card's place is
     * repainted; pre-chat fields being filled in keep their values (the card
     * shows with the next paint).
     */
    function rateShow(cid) {
      if (String(chatStore.get().conversationId) !== String(cid)) return;
      var a = rateFocus();
      if (lastClosedRow(chatStore.get()) && threadShown() && !(a && a.hasAttribute && a.hasAttribute('data-prechat'))) renderBody();
      if (ctx.rating.seen) ctx.rating.seen(cid);
    }
    function csatVm(s) {
      var m = lastClosedRow(s);
      var cid = s.conversationId;
      rateKeep = null;
      if (!rateOn() || !cid || !m) return null;
      var c = rateOf(cid);
      // Another closure: a new card, asked about unless the answer in hand is about it.
      if (c.at !== m.__id) {
        c.at = m.__id;
        c.rating = 0;
        c.comment = '';
        c.state = 'ask';
        if (c.srv && c.srv.closed_id === m.__id) {
          if (c.srv.rating) { c.state = 'done'; c.rating = +c.srv.rating.score || 0; }
        } else c.want = true;
      }
      rateAsk(cid);
      var srv = c.srv;
      if (!srv || srv.closed_id !== m.__id || (c.state !== 'done' && c.state !== 'gone' && !srv.rateable)) return null;
      // The look the workspace chose (runtime-menu.js): the card waits for it, and has the template's own when it does not come.
      var scale = ctx.controls ? ctx.controls.scale() : null;
      if (scale === false) return null;
      // The AI's conversation names nobody (the workspace's mark), whoever closed it.
      var ai = srv.subject === 'ai';
      var op = (!ai && srv.operator) || {};
      // A focused control of the card gets its focus back after the paint
      // (a control gone, sent or rated: the card itself, whose status is read out).
      var el = rateFocus();
      var rate = el && el.closest && el.closest('[data-csat]') ? el.getAttribute('data-csat-rate') : null;
      rateKeep = !el || !el.closest || !el.closest('[data-csat]') ? null
        : el.hasAttribute('data-csat-comment') ? { sel: '[data-csat-comment]', a: el.selectionStart, b: el.selectionEnd }
        : { sel: rate ? '[data-csat-rate="' + rate + '"]' : el.hasAttribute('data-csat-submit') ? '[data-csat-submit]' : '[data-csat]' };
      return {
        closedId: m.__id,
        name: ai ? '' : op.name || m.metadata.operator_name || m.metadata.agent_name || '',
        avatar: op.avatar || null,
        rating: c.rating,
        comment: c.comment,
        state: c.state,
        subject: ai ? 'ai' : 'operator',
        transcript: null,
        scale: scale,
      };
    }
    function rateSubmit(cid, c) {
      if (c.state === 'sending' || c.state === 'done' || !c.rating) return;
      if (!canSendNow()) { c.state = 'error'; rateShow(cid); return; }
      c.state = 'sending';
      rateShow(cid);
      var at = c.at;
      rateCall(cid, 'csat', { closed_id: at, rating: c.rating, comment: c.comment.trim() || null }, function (status, j) {
        if (c.at !== at) return;
        if (status === 200 || (status === 409 && j.error === 'already_rated')) {
          c.state = 'done';
          c.rating = +(j.rating && j.rating.score) || c.rating;
          if (ctx.tabs) ctx.tabs.tell({ v: 1, t: 'changed', cid: String(cid) });
        } else c.state = status === 409 || status === 403 || status === 503 ? 'gone' : 'error';
        rateShow(cid);
      });
    }
    function onRateClick(ev) {
      var el = ev.target && ev.target.closest ? ev.target.closest('[data-csat-rate], [data-csat-submit]') : null;
      var cid = chatStore.get().conversationId;
      var c = el && cid && rates[cid];
      if (!c) return;
      if (el.hasAttribute('data-csat-submit')) { rateSubmit(cid, c); return; }
      if (c.state === 'sending') return;
      // A pick changes the card in place: the visitor's focus stays.
      c.rating = +el.getAttribute('data-csat-rate');
      var card = el.closest('[data-csat]');
      Array.prototype.forEach.call(card.querySelectorAll('[data-csat-rate]'), function (b) { b.setAttribute('aria-pressed', String(b === el)); });
      var send = card.querySelector('[data-csat-submit]');
      if (send) send.disabled = false;
    }
    function onRateInput(ev) {
      var el = ev.target;
      var c = rates[chatStore.get().conversationId];
      if (c && el && el.hasAttribute && el.hasAttribute('data-csat-comment')) c.comment = String(el.value || '').slice(0, 1000);
    }
    function wireRating(body) {
      if (!body.__gsRate) {
        body.__gsRate = 1;
        body.addEventListener('click', onRateClick);
        body.addEventListener('input', onRateInput);
      }
      var k = rateKeep;
      rateKeep = null;
      var card = k && body.querySelector('[data-csat]');
      var el = card && card.querySelector(k.sel);
      if (!card) return;
      if (!el || el.disabled) el = card;
      try { el.focus({ preventScroll: true }); } catch (_) {}
      if (k.a != null && el.setSelectionRange) { try { el.setSelectionRange(k.a, k.b); } catch (_) {} }
    }
    ctx.rating = {
      of: rateOf, ask: rateAsk, call: rateCall, show: rateShow, last: lastClosedRow, seen: null,
      /**
       * Every conversation's answer is worth asking for again (a reopened
       * panel, a new address); `cid`'s, one asked about before, is asked now
       * (the thread on screen is not repainted by a reopen).
       */
      again: function (cid) {
        for (var k in rates) if (Object.prototype.hasOwnProperty.call(rates, k)) rates[k].want = true;
        if (cid && rates[cid]) rateAsk(cid);
      },
    };

    // Core builds the view-model (state → data); Presentation turns it
    // into HTML. No markup lives here anymore.
    function buildMessagesHtml(s, extraRowHtml) {
      var visitorHasReplied = s.messages.some(function (m) { return m.sender === 'visitor'; });
      if (!visitorHasReplied) loadQnaSuggestions();
      var view = {
        typewriter: typewriter,
        qna: {
          questions: qnaState.questions,
          expanded: qnaState.expanded,
          collapsedCount: QNA_COLLAPSED_COUNT,
        },
        // A plain thread only (a pre-chat card passed in has none).
        csat: extraRowHtml === undefined ? csatVm(s) : null,
      };
      var place = extraRowHtml === undefined && ctx.queueView && ctx.queueView(s);
      if (place) view.queue = place;
      // (An open invitation's end, on the clock its template counts by.)
      return Presentation.messagesHtml(Object.assign({}, s, { messages: s.messages.map(function (m) {
        var meta = m.metadata;
        if (!meta || meta.kind !== 'call_invitation' || (meta.status || 'pending') !== 'pending') return m;
        return Object.assign({}, m, { metadata: Object.assign({}, meta, { expires_at: onDeviceClock(meta.expires_at) }) });
      }) }), extraRowHtml, view);
    }

    // Event wiring for a rendered messages list — shared by the normal chat
    // render and the inline handoff pre-chat render (which shows the same
    // message list plus a trailing pre-chat card). Safe to call even when
    // the body has zero `.msg`/attachment elements.
    function wireChatEvents(body) {
      wireQnaChips(body);
      // Wire up image preview triggers (lightbox) — Shadow-DOM scoped.
      var triggers = body.querySelectorAll('[data-att-preview]');
      for (var i = 0; i < triggers.length; i++) {
        triggers[i].addEventListener('click', function (e) {
          var id = this.getAttribute('data-att-preview');
          if (id) openImageLightbox(id);
        });
      }
      // Phase 9 — Call invitation card actions (Join / Decline). Re-bound
      // on every render; safe because each render replaces innerHTML.
      var ciButtons = body.querySelectorAll('[data-ci-action]');
      for (var ci = 0; ci < ciButtons.length; ci++) {
        ciButtons[ci].addEventListener('click', handleCallInvitationClick);
      }
      countInvitations(body);
      // Inline media (image thumbnails, audio players) needs an authenticated
      // fetch — the proxy route requires a header a plain src= can't send.
      var mediaEls = body.querySelectorAll('[data-att-media-src]');
      for (var me = 0; me < mediaEls.length; me++) {
        (function (el) {
          var mid = el.getAttribute('data-att-media-src');
          if (!mid || inWiredPlayer(el)) return;
          var loadingHost = el.closest ? el.closest('.msg-att-img-btn') : null;
          var clearLoading = function () {
            if (loadingHost) loadingHost.classList.remove('is-loading');
            // The bubble just grew from its loading box to the image's real
            // height. Re-pin so the message the visitor was reading stays
            // flush with the bottom edge instead of sliding out of view.
            chatScrollToBottom(body);
          };
          el.addEventListener('load', clearLoading);
          el.addEventListener('error', clearLoading);
          ctx.loadAuthedMediaBlobUrl(mid).then(function (blobUrl) {
            if (blobUrl) { el.src = blobUrl; } else { clearLoading(); el.dispatchEvent(new Event('error')); }
          });
        })(mediaEls[me]);
      }
      // File downloads are click-triggered fetches (same auth constraint).
      var dlEls = body.querySelectorAll('[data-att-download]');
      for (var de = 0; de < dlEls.length; de++) {
        if (inWiredPlayer(dlEls[de])) continue;
        dlEls[de].addEventListener('click', function (e) {
          e.preventDefault();
          var el = this;
          if (el.classList.contains('downloading')) return;
          var did = el.getAttribute('data-att-download');
          var dname = el.getAttribute('data-att-download-name') || 'file';
          el.classList.add('downloading');
          ctx.loadAuthedMediaBlobUrl(did).then(function (blobUrl) {
            el.classList.remove('downloading');
            if (!blobUrl) return;
            var a = document.createElement('a');
            a.href = blobUrl;
            a.download = dname;
            a.style.display = 'none';
            document.body.appendChild(a);
            a.click();
            a.remove();
          });
        });
      }
      // Image load failure: swap in fallback label without breaking layout.
      var imgs = body.querySelectorAll('.msg-att-image img');
      for (var j = 0; j < imgs.length; j++) {
        imgs[j].addEventListener('error', function () {
          var btn = this.closest('.msg-att-img-btn');
          if (btn) btn.classList.add('failed');
        });
      }
      wireAudioPlayers(body);
      bindChatScrollTracking(body);
      observeChatContent(body);
      chatScrollToBottom(body);
      wireRating(body);
      ext('wired', body);
    }

    /**
     * Custom audio transport for `[data-audio-player]` blocks rendered by the
     * presentation layer. Presentation owns the markup; Core owns behaviour.
     * The player is authored LTR on purpose — a timeline reads left→right in
     * every locale, so play stays on the left and download on the right even
     * when the widget is RTL.
     */
    function wireAudioPlayers(body) {
      var players = body.querySelectorAll ? body.querySelectorAll('[data-audio-player]') : [];
      for (var i = 0; i < players.length; i++) {
        (function (root) {
          if (root.__wyAudioWired) return;
          root.__wyAudioWired = true;
          var el = root.querySelector('[data-audio-el]');
          var toggle = root.querySelector('[data-audio-toggle]');
          var track = root.querySelector('[data-audio-seek]');
          var prog = root.querySelector('[data-audio-progress]');
          var buf = root.querySelector('[data-audio-buffer]');
          var timeEl = root.querySelector('[data-audio-time]');
          var rateBtn = root.querySelector('[data-audio-rate]');
          if (!el || !toggle) return;

          function fmt(sec) {
            if (!isFinite(sec) || sec < 0) sec = 0;
            var m = Math.floor(sec / 60);
            var s = Math.floor(sec % 60);
            return ext('clock', Math.floor(sec)) || m + ':' + (s < 10 ? '0' : '') + s;
          }
          function paint() {
            var d = isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
            var pct = d ? Math.min(100, (el.currentTime / d) * 100) : 0;
            if (prog) prog.style.width = pct + '%';
            if (timeEl) {
              timeEl.textContent = d ? fmt(el.currentTime) + ' / ' + fmt(d) : fmt(el.currentTime);
            }
            if (buf && d && el.buffered && el.buffered.length) {
              try {
                buf.style.width = Math.min(100, (el.buffered.end(el.buffered.length - 1) / d) * 100) + '%';
              } catch (_) {}
            }
          }

          root.classList.add('is-loading');
          el.addEventListener('loadedmetadata', function () { root.classList.remove('is-loading'); paint(); });
          el.addEventListener('canplay', function () { root.classList.remove('is-loading'); });
          el.addEventListener('error', function () { root.classList.remove('is-loading'); });
          el.addEventListener('timeupdate', paint);
          el.addEventListener('progress', paint);
          el.addEventListener('play', function () { root.classList.add('is-playing'); });
          el.addEventListener('pause', function () { root.classList.remove('is-playing'); });
          el.addEventListener('ended', function () {
            root.classList.remove('is-playing');
            el.currentTime = 0;
            paint();
          });

          toggle.addEventListener('click', function () {
            if (el.paused) {
              // Only one voice message plays at a time.
              var others = body.querySelectorAll('[data-audio-player] [data-audio-el]');
              for (var k = 0; k < others.length; k++) {
                if (others[k] !== el && !others[k].paused) others[k].pause();
              }
              if (!el.src) root.classList.add('is-loading');
              var p = el.play();
              if (p && p.catch) p.catch(function () { root.classList.remove('is-playing'); });
            } else {
              el.pause();
            }
          });

          if (track) {
            var seekTo = function (clientX) {
              var r = track.getBoundingClientRect();
              if (!r.width || !isFinite(el.duration) || el.duration <= 0) return;
              var ratio = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
              el.currentTime = ratio * el.duration;
              paint();
            };
            // A finger seeks across; up or down it scrolls the thread. The
            // browser then takes the press (pointercancel, no pointerup): that
            // was no seek.
            track.style.touchAction = 'pan-y';
            track.addEventListener('pointerdown', function (e) {
              var from = el.currentTime;
              seekTo(e.clientX);
              var move = function (ev) { if (ev.pointerId === e.pointerId) seekTo(ev.clientX); };
              var done = function (ev) {
                if (ev.pointerId !== e.pointerId) return;
                window.removeEventListener('pointermove', move);
                window.removeEventListener('pointerup', done);
                window.removeEventListener('pointercancel', done);
                if (ev.type === 'pointercancel') { el.currentTime = from; paint(); }
              };
              window.addEventListener('pointermove', move);
              window.addEventListener('pointerup', done);
              window.addEventListener('pointercancel', done);
            });
          }

          if (rateBtn) {
            rateBtn.addEventListener('click', function () {
              var next = el.playbackRate === 1 ? 1.5 : el.playbackRate === 1.5 ? 2 : 1;
              el.playbackRate = next;
              rateBtn.textContent = next + '×';
            });
          }
          paint();
        })(players[i]);
      }
    }



    function eachAudio(body, fn) {
      Array.prototype.forEach.call(body.querySelectorAll('[data-audio-player] [data-audio-el]'), function (el) {
        fn(el, el.getAttribute('data-att-media-src'), el.closest('[data-audio-player]'));
      });
    }
    // A player paintMessages kept is wired already, its file in.
    function inWiredPlayer(el) {
      var player = el.closest('[data-audio-player]');
      return !!(player && player.__wyAudioWired);
    }

    // Rows already on screen before a repaint must NOT replay the entrance
    // animation (the visible "jump" when e.g. a read-receipt tick flips and
    // the markup changes). We suppress `wy-msg-in` on every row that existed
    // in the previous paint, and restore the scroll offset when the visitor
    // is not pinned to the bottom.
    function paintMessages(body, html) {
      var prevCount = (body === lastRenderedBody) ? lastRenderedRowCount : 0;
      var prevScroll = 0;
      try { prevScroll = body.scrollTop; } catch (_) {}
      // A voice message being listened to (or paused halfway) keeps its
      // player: put back in this same task, in the place of its new copy, it
      // plays on.
      var heard = {};
      eachAudio(body, function (el, id, player) { if (!el.paused || el.currentTime > 0) heard[id] = player; });
      body.innerHTML = html;
      eachAudio(body, function (el, id, player) { if (heard[id]) player.parentNode.replaceChild(heard[id], player); });
      // A visible typing row (runtime-ext.js) is not a message: the reply
      // that arrives must not take its index (and lose its entrance).
      var rows = body.querySelectorAll ? body.querySelectorAll('.msg-row:not(.typing-row)') : [];
      for (var i = 0; i < rows.length && i < prevCount; i++) {
        try { rows[i].classList.add('no-enter'); } catch (_) {}
      }
      lastRenderedRowCount = rows.length;
      if (!chatStickToBottom && prevScroll > 0) {
        try { body.scrollTop = prevScroll; } catch (_) {}
      }
    }

    // The thread on screen exists, but its history did not come: said above
    // whatever lines it has here, never drawn as a thread without any.
    function threadMissing(s) {
      return !!s.conversationId && !s.historyLoading && String(s.historyFailed) === String(s.conversationId);
    }
    function threadErrorHtml() {
      return '<div class="wy-empty" role="status"><p>' + Util.escapeHtml(t('threadLoadError')) + '</p>' +
        '<button type="button" class="wy-btn wy-btn-outline" data-thread-retry>' + Util.escapeHtml(t('convRetry')) + '</button></div>';
    }

    function renderChat(body) {
      var s = chatStore.get();
      var missing = threadMissing(s);
      if (!s.messages.length && !missing) { renderEmpty(body); return; }
      var html = (missing ? threadErrorHtml() : '') + (s.messages.length ? buildMessagesHtml(s) : '');
      // Idempotent paint: a poll/refresh that produces byte-identical markup
      // must NOT rewrite the DOM — rewriting kills the visitor's text
      // selection and replays the row entrance animation (visible "shake").
      if (body === lastRenderedBody && html === lastRenderedChatHtml) { forms.thread(body); shop.thread(body); return; }
      var back = forms.hold(body);
      paintMessages(body, html);
      lastRenderedBody = body;
      lastRenderedChatHtml = html;
      forms.thread(body);
      shop.thread(body);
      wireChatEvents(body);
      back();
      var again = missing && body.querySelector('[data-thread-retry]');
      if (again) again.addEventListener('click', function () {
        again.disabled = true; // until the answer repaints
        retryThread();
      });
    }



    // Inline handoff pre-chat — HANDOFF_PRECHAT state only (spec: identify
    // the visitor mid-thread, without hiding the conversation that already
    // happened with the AI). Renders the normal message list PLUS a trailing
    // `.msg-row` card carrying the same pre-chat fields/validation as the
    // full-page form, then wires both the chat and the card in one pass.
    function renderHandoffPrechatInline(body, identity, locale, onSubmitted) {
      var s = chatStore.get();
      var subtitle = resolveHandoffPrechatSubtitle(locale);
      var animateSubtitle = !handoffPrechatSubtitleAnimated;
      var cardHtml = renderHandoffPrechatCardHtml(identity, locale, subtitle, animateSubtitle);
      var back = forms.hold(body);
      paintMessages(body, buildMessagesHtml(s, cardHtml));
      lastRenderedBody = body;
      lastRenderedChatHtml = null;
      shop.thread(body);

      wireChatEvents(body);
      wirePrechatForm(body, identity, onSubmitted, { autofocus: false, form: true });
      back();
      if (animateSubtitle) {
        handoffPrechatSubtitleAnimated = true;
        startTypewriterFor('hc-subtitle', subtitle);
      }
    }

    // Owner-configurable per-locale text (AI Agent settings) with a
    // built-in fallback — same resolution order as the server-side
    // pickHandoffAckMessage/buildIntroBody helpers: the visitor's language
    // only, never the owner's English for a Persian visitor.
    function resolveHandoffPrechatSubtitle(locale) {
      var cfg = (ctx.config && ctx.config.aiAgent && ctx.config.aiAgent.handoffPrechatMessageLocalized) || {};
      var loc = (locale || 'en').toLowerCase();
      var candidates = [loc, loc.split('-')[0]];
      for (var i = 0; i < candidates.length; i++) {
        var v = cfg[candidates[i]];
        if (typeof v === 'string' && v.trim()) return v.trim();
      }
      return t('handoffPrechatSubtitle') || t('prechatSubtitle');
    }

    // Values painted into the form: the saved contact, overridden by
    // anything the visitor typed in this session (draft) — so a repaint can
    // never wipe the fields.
    function prechatValues() {
      var c = (identityStore.get().contact) || {};
      // What the site passed with identify() (loader.js) fills what the
      // contact does not have yet; an email that is not one is left out.
      var idf = {};
      try { idf = window.__gs_identify_data || {}; } catch (_) {}
      var idEmail = idf.email && Util.isValidEmail(idf.email) ? idf.email : '';
      return {
        name: prechatDraft.name || c.name || idf.name || '',
        email: prechatDraft.email || c.email || idEmail,
        phone: prechatDraft.phone || c.phone || idf.phone || '',
      };
    }

    function renderHandoffPrechatCardHtml(identity, locale, subtitle, animateSubtitle) {
      return Presentation.handoffPrechatCardHtml(
        identity,
        prechatValues(),
        locale,
        subtitle,
        animateSubtitle,
      );
    }

    function renderPreChat(body, identity, locale, onSubmitted) {
      var back = forms.hold(body);
      body.innerHTML = Presentation.prechatFormHtml(
        identity,
        prechatValues(),
        locale,
      );

      wirePrechatForm(body, identity, onSubmitted, { autofocus: true, form: true });
      back();
    }


    // "Start a brand new thread" latch. Canonical state lives in chatStore
    // (`freshIntent`) so the transport layer can enforce it too; this local
    // mirror only exists for readability inside chatUI.
    function forcingNew() { return ConvEpoch.isFresh() || chatStore.get().freshIntent === true; }


    function updateMessageByLocalId(localId, patch, onChange) {
      var cs = chatStore.get();
      var arr = cs.messages.slice();
      for (var i = 0; i < arr.length; i++) {
        if (arr[i].localId === localId) {
          // Monotonic guard: never regress past 'seen'.
          if (arr[i].status === 'seen') return;
          arr[i] = Object.assign({}, arr[i], patch);
          chatStore.set({ messages: arr });
          if (onChange) onChange();
          return;
        }
      }
      var p = parkedAt(localId);
      if (p >= 0 && parked.msgs[p].status !== 'seen') parked.msgs[p] = Object.assign({}, parked.msgs[p], patch);
    }

    // One conversation: the visitor's messages of the conversation on
    // screen that have not gone yet (waiting for the connection or an
    // automatic resend, or on their way) while a past one is read in its
    // place (history, read-only): kept here, never dropped and never sent
    // from the past one, and back in their thread once it is (unpark).
    // { cid, msgs, due }: `cid` null for a fresh thread until its first
    // message is accepted; `due` the automatic resends that came meanwhile.
    var parked = null;
    function parkedIn(p, localId) {
      for (var i = 0; p && i < p.msgs.length; i++) if (p.msgs[i].localId === localId) return i + 1;
      return 0;
    }
    function parkedAt(localId) { return parkedIn(parked, localId) - 1; }

    /**
     * A thread's history is in: its rows in the server's order, then the
     * visitor's own bubbles of this tab it does not hold yet (`own`, and any
     * written while it loaded), in the order they were written.
     */
    function settleOwn(own) {
      var all = chatStore.get().messages;
      var got = all.filter(function (m) { return !m.localId; });
      var rest = (own || []).concat(all.filter(function (m) { return m.localId; })).filter(function (m) {
        return !got.some(function (g) {
          if (m.__id) return g.__id === m.__id;
          // Told by the key of its send; by its words only a row without one.
          var k = sendKeyOf(g);
          return k ? k === m.localId : m.status !== 'failed' && g.sender === 'visitor' && g.body === m.body;
        });
      }).map(function (m) { return m.threadStart ? Object.assign({}, m, { threadStart: false }) : m; });
      chatStore.set({ messages: got.concat(rest) });
    }

    /** The visitor's message that opened a new conversation under an ended one (see onConversation). */
    function markThreadStart(localId) {
      var arr = chatStore.get().messages.map(function (m) {
        return m.localId === localId ? Object.assign({}, m, { threadStart: true }) : m;
      });
      chatStore.set({ messages: arr });
    }

    /**
     * The Smart Engagement "Message inside the chat" the server stored as
     * this conversation's first line (POST /message `opening_message`): it
     * takes the place of the one drawn locally, above the visitor's answer.
     * `intro`: the AI greeting's copy (`intro_message`) instead.
     */
    function adoptOpeningMessage(localId, row, intro) {
      if (!row || !row.id) return;
      mergeIncoming([row]);
      var arr = chatStore.get().messages.slice();
      var at = -1, mine = -1;
      for (var i = 0; i < arr.length; i++) {
        if (arr[i].__id === row.id) at = i;
        if (arr[i].localId === localId) mine = i;
      }
      if (at > mine && mine >= 0) {
        var moved = arr.splice(at, 1)[0];
        moved.time = arr[mine].time;
        arr.splice(mine, 0, moved);
        chatStore.set({ messages: arr });
      }
      if (!intro && typeof ctx.smartOpened === 'function') ctx.smartOpened();
    }

    /** The greeting drawn from the intro preview (no row yet): POST /message's `ai_intro` ({ locale }), else null. */
    function localIntroOf(msgs) {
      for (var i = 0; i < (msgs || []).length; i++) {
        if (msgs[i] && msgs[i].introLocal) return { locale: msgs[i].introLocale || ctx.locale || undefined };
      }
      return null;
    }

    /**
     * The server put the message into the visitor's live conversation
     * (`continued`: another tab or device holds it, or the one on screen had
     * ended): that thread, in its order, its earlier lines first. What was
     * on screen before this message goes (a greeting drawn for a fresh
     * thread, an ended one's lines); this message and any sent after it
     * (also while that history loads) stay, after its lines, unless the
     * history already has them.
     */
    function continueIn(localId, onChange) {
      var cid = chatStore.get().conversationId;
      if (!cid) return;
      var arr = chatStore.get().messages;
      var at = -1;
      for (var i = 0; i < arr.length; i++) if (arr[i].localId === localId) { at = i; break; }
      var mine = at < 0 ? [] : arr.slice(at).filter(function (m) { return m.localId; });
      chatStore.set({ messages: [], seenIds: {}, historyLoading: true });
      loadThread(cid, function () {
        settleOwn(mine);
        mine = []; // in the thread from now on, should its history be asked for again
        chatStore.set({ historyLoading: false });
        if (onChange) onChange();
        flushQueued(onChange); // what waits behind this message
      });
    }

    /**
     * Fires the actual network send for an already-pushed optimistic bubble.
     * Shared by sendMessage() (fresh bubble) and resendMessage() (retry) so
     * there is exactly one place that talks to transport.sendMessage() —
     * both pass the SAME clientMessageId/localId, so a retry after the
     * original request actually landed server-side (just lost its response)
     * is idempotent rather than creating a second message (see the
     * client_message_id contract in server/routes/widget.ts).
     */
    function attemptSend(localId, text, attachmentId, departmentId, replyToMessageId, onChange, done) {
      // A past conversation (history, read-only) takes nothing: no message,
      // nor a queued, retried or automatic resend.
      if (ctx.convNav && ctx.convNav.past()) { if (done) done(); return; }
      var s = chatStore.get();
      var req = {
        text: text,
        conversationId: s.conversationId,
        // One-shot: only true for the first message after "+ New
        // conversation". Never sent alongside a conversationId.
        forceNewConversation: forcingNew() && !s.conversationId,
        attachmentId: attachmentId || null,
        clientMessageId: localId,
        replyToMessageId: replyToMessageId || null,
        departmentId: departmentId,
        // The "Message inside the chat" this first message answers, if it
        // is on screen: the server stores the rule's text before it.
        smartRule: !s.conversationId && ctx.smartChatRule ? ctx.smartChatRule : null,
        // The guided flow it was written in (kept by the message for its retries).
        flowRun: (findByLocalId(localId) || {}).flowRun || null,
        // The AI greeting on screen before the conversation exists (the
        // intro preview): the server stores its own copy before this message.
        aiIntro: !s.conversationId ? localIntroOf(s.messages) : null,
      };
      var cbs = {
        onConversation: function (cid) {
          // On its way while a past conversation took the screen (parked):
          // its conversation is the one to come back to; the store and the
          // transport stay on the past one until then.
          if (parkedAt(localId) >= 0) {
            if (cid && parked.cid && String(cid) !== String(parked.cid)) updateMessageByLocalId(localId, { threadStart: true });
            if (cid) parked.cid = cid;
            Util.activeHint(true);
            return;
          }
          // Thread established — disarm before anything else so a retry or
          // a follow-up message can never spawn a second thread, and so
          // history/polling may resume adopting this (now current) id.
          chatStore.set({ freshIntent: false });
          var prevCid = chatStore.get().conversationId;
          if (cid && cid !== prevCid) {
            // The thread on screen had ended (an operator closed it): this
            // message opened a new conversation under its lines. A renderer
            // draws `threadStart` as a "New conversation" divider (t2 has the
            // closed line instead), so the two do not read as one.
            if (prevCid) markThreadStart(localId);
            chatStore.set({ conversationId: cid });
            transport.subscribeConversation(cid);
            // Its first lines (a greeting, the rule's message) are on screen.
            threadStarted(cid);
          }
          Util.activeHint(true);
        },


        onAccepted: function (info) {
          // Bind canonical message id and flip to 'sent'. The next merge
          // (poll/history) will reconcile by __id and may promote to 'seen'.
          clearAutoResend(localId);
          transport.sent(true);
          updateMessageByLocalId(localId, {
            status: 'sent',
            __id: info && info.messageId ? info.messageId : undefined,
            failReason: null,
            failText: null,
          }, onChange);
          // Parked: its conversation's history brings the rest once it is back.
          if (parkedAt(localId) >= 0) {
            if (info && info.openingMessage && typeof ctx.smartOpened === 'function') ctx.smartOpened();
            sendOver(localId, onChange, done);
            return;
          }
          if (info && info.openingMessage) { adoptOpeningMessage(localId, info.openingMessage); if (onChange) onChange(); }
          if (info && info.introMessage) { adoptOpeningMessage(localId, info.introMessage, true); if (onChange) onChange(); }
          if (req.flowRun) ctx.flows.over(req.flowRun, 'message');
          if (info && info.continued) continueIn(localId, onChange);
          sendOver(localId, onChange, done);
        },
        onReply: function (reply) {
          if (parkedAt(localId) >= 0) return;
          var ns = chatStore.get();
          var arr = ns.messages.slice();
          arr.push({ body: reply, sender: 'operator', time: new Date() });
          chatStore.set({ messages: arr });
          if (onChange) onChange();
        },
        onError: function (err) {
          // The monthly chat quota is full (simple billing phase 4): a
          // first message cannot open a new conversation, so the visitor
          // gets the leave-a-message form instead of a failed bubble —
          // only when the server accepts captures over the quota
          // (availability.quota_full present) and no thread exists yet.
          if (switchToQuotaForm(err, localId, text, onChange)) { if (done) done(); return; }
          Util.warn('Send failed');
          var failure = sendFailure(err);
          if (failure.reason === 'offline' || failure.reason === 'server') transport.sent(false);
          markSendFailed(localId, failure, onChange);
          sendOver(localId, onChange, done);
        },
      };
      // A renderer feature may deliver it another way (the message left
      // while the team is away), through these same callbacks.
      if (!ext('send', req, cbs)) transport.sendMessage(req, cbs);
    }
    /** A send is over: the next one that waits goes, unless this one still waits itself. */
    function sendOver(localId, onChange, done) {
      if (done) { done(); return; }
      if (!stillWaits(findByLocalId(localId))) flushQueued(onChange);
    }

    /**
     * A 403 for `max_conversations` on a visitor's first message: drop the
     * optimistic bubble, keep its text for the form, mark the quota full and
     * re-render (deriveChatTabState then picks OFFLINE_CONTACT). Returns
     * false — the ordinary failed bubble — for anything else.
     */
    function switchToQuotaForm(err, localId, text, onChange) {
      if (!err || err.status !== 403 || err.feature !== 'max_conversations') return false;
      var avail = (ctx.config && ctx.config.availability) || {};
      if (typeof avail.quota_full !== 'boolean') return false;
      var s = chatStore.get();
      if (s.conversationId) return false;
      // The greeting drawn before any conversation (the intro preview) is no thread.
      var rest = (s.messages || []).filter(function (m) { return m && m.localId !== localId && !m.introLocal; });
      if (rest.length) return false;
      ctx.__quotaFull = true;
      ctx.__quotaDraft = String(text || '');
      chatStore.set({ messages: rest });
      if (typeof onChange === 'function') onChange();
      return true;
    }

    // ─── A failed send: why, and sending it again by itself ───
    // The bubble says why it failed (`failText`, drawn by every renderer in
    // place of "not delivered"), and a failure that passes is sent again
    // without the visitor doing anything, with the SAME localId (the
    // server's idempotency key, so a retry never posts it twice):
    //   offline  no connection (composed while connecting, or the request
    //            never reached the server): when the connection is back, in
    //            order, else after a backoff while the connection looks up;
    //   rate     too many messages at once (429): after the wait the server
    //            names (`retry_after`);
    //   server   a 5xx: once or twice more after a short wait.
    // One that cannot pass (too long, chat not available) keeps its Retry.
    var MAX_AUTO_RESENDS = 5;
    var autoResendTimers = {};
    function sendFailure(err) {
      var status = err && typeof err === 'object' ? err.status : null;
      if (!status) return { reason: typeof err === 'string' ? 'error' : 'offline' };
      if (status === 429) return { reason: 'rate', wait: Math.min(60, Math.max(1, Number(err.retryAfter) || 5)) };
      if (status === 413 || (status === 400 && err.fields && (err.fields.indexOf('message') !== -1 || err.fields.indexOf('body') !== -1))) {
        return { reason: 'long' };
      }
      if (status === 403) return { reason: 'closed' };
      if (status >= 500) return { reason: 'server', wait: 5 };
      return { reason: 'error' };
    }
    var FAIL_TEXT_KEYS = { offline: 'msgFailOffline', rate: 'msgFailRate', long: 'msgFailLong', closed: 'msgFailClosed' };
    function markSendFailed(localId, failure, onChange) {
      var msg = findByLocalId(localId);
      var tries = (msg && msg.autoTries) || 0;
      // It failed while the connection is away: it waits for it like any
      // message written meanwhile, and the try does not count.
      var waits = (failure.reason === 'offline' || failure.reason === 'server') && !canSendNow();
      if (waits) { failure = { reason: 'offline' }; tries = 0; }
      var key = FAIL_TEXT_KEYS[failure.reason];
      updateMessageByLocalId(localId, {
        status: 'failed',
        failReason: failure.reason,
        failText: key ? t(key) : null,
        autoTries: tries,
      }, onChange);
      if (callBridge.sendChanged) callBridge.sendChanged();
      // Without a usable connection the resend waits for it (flushQueued); a
      // request that failed while the connection looks up backs off.
      if (waits || tries >= (failure.reason === 'server' ? 2 : MAX_AUTO_RESENDS)) return;
      var wait = failure.reason === 'offline' ? Math.min(30, 3 * Math.pow(2, tries)) : failure.wait;
      if (!wait) return;
      scheduleAutoResend(localId, wait * 1000, onChange);
    }
    function scheduleAutoResend(localId, ms, onChange) {
      clearAutoResend(localId);
      autoResendTimers[localId] = setTimeout(function () {
        delete autoResendTimers[localId];
        autoResend(localId, onChange);
      }, ms);
    }
    function clearAutoResend(localId) {
      if (autoResendTimers[localId]) { clearTimeout(autoResendTimers[localId]); delete autoResendTimers[localId]; }
    }
    function findByLocalId(localId) {
      var arr = chatStore.get().messages;
      for (var i = 0; i < arr.length; i++) if (arr[i].localId === localId) return arr[i];
      var p = parkedAt(localId);
      return p < 0 ? null : parked.msgs[p];
    }
    /**
     * The visitor is ending the conversation: what of it failed and would go
     * again waits for the answer (it would begin a new conversation once this
     * one has ended). By localId: 1, or 2 when it came due meanwhile.
     */
    var held = null;
    function autoResend(localId, onChange, done) {
      if (held && held[localId]) { held[localId] = 2; if (done) done(); return; }
      var msg = findByLocalId(localId);
      // Parked (a past conversation on screen): once its own is back.
      if (msg && parkedAt(localId) >= 0) { parked.due[localId] = 1; msg = null; }
      if (!msg || msg.status !== 'failed' || !canSendNow()) {
        // Due while the connection is away: it waits for it with the others.
        if (msg && msg.status === 'failed') updateMessageByLocalId(localId, { failReason: 'offline', failText: t('msgFailOffline') }, onChange);
        if (done) done();
        return;
      }
      updateMessageByLocalId(localId, { status: 'sending', autoTries: (msg.autoTries || 0) + 1 }, onChange);
      if (callBridge.sendChanged) callBridge.sendChanged(true);
      attemptSend(localId, msg.body, msg.attachmentId, msg.departmentId, msg.replyToMessageId, onChange, done);
    }
    /** A message flushQueued sends once it can. */
    function queued(m) {
      return m.sender === 'visitor' && m.status === 'failed' && m.failReason === 'offline' && !!m.localId
        && (m.autoTries || 0) < MAX_AUTO_RESENDS;
    }
    /** It failed, and goes again by itself: what was written after it goes after it. */
    function stillWaits(m) {
      return !!m && m.status === 'failed' && (queued(m) || !!autoResendTimers[m.localId]);
    }
    /** Whether a message written before `localId` (none: before a new one) waits, or is on its way from the queue. */
    function earlierWaits(localId) {
      var arr = chatStore.get().messages;
      for (var i = 0; i < arr.length && arr[i].localId !== localId; i++) {
        if (queued(arr[i]) || (flushing && arr[i].localId === flushing.id && arr[i].status === 'sending')) return true;
      }
      return false;
    }
    /**
     * A send can go: what waited for that goes, one at a time and in the
     * order it was written (the first may create the conversation the next
     * one belongs to). A request that never answers holds the rest 30 s.
     */
    var flushing = null; // { id }: the one on its way
    function flushQueued(onChange) {
      if (held) return;
      var arr = chatStore.get().messages;
      // (One left in another conversation holds nothing here.)
      if ((flushing && arr.some(function (m) { return m.localId === flushing.id; })) || !canSendNow()) return;
      var next = arr.filter(queued)[0];
      if (!next) return;
      var turn = flushing = { id: next.localId };
      clearAutoResend(next.localId);
      function over() {
        if (flushing !== turn) return;
        flushing = null;
        if (!stillWaits(findByLocalId(turn.id))) flushQueued(onChange);
      }
      setTimeout(over, 30000);
      autoResend(next.localId, onChange, over);
    }
    /**
     * Whether a send may go to the network now. Online, yes. While the
     * connection is being made (first connect, reconnecting) it waits for it
     * a moment (`direct`, the transport's). Realtime switched off or given
     * up ('offline') says nothing about the plain HTTP send, which is tried
     * unless the browser itself reports no network.
     */
    function canSendNow() {
      var c = transportStore.get().connectionState;
      if (c === 'online' || transportStore.get().direct) return true;
      return c === 'offline' && !(typeof navigator !== 'undefined' && navigator.onLine === false);
    }

    function sendMessage(text, onChange, attachmentId, optimisticAttachment, replyToMessageId) {
      // A past conversation (history, read-only) takes nothing, whatever sends.
      if (ctx.convNav && ctx.convNav.past()) return;
      var s = chatStore.get();
      var messages = s.messages.slice();
      // Phase 7 — optimistic local id used to find this bubble later when
      // the backend confirms (sending → sent) or rejects (→ failed). Also
      // doubles as the send's client_message_id (idempotency key) — see
      // attemptSend()/resendMessage().
      var localId = 'local_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      var departmentId = (function () {
        try {
          var d = (typeof window !== 'undefined') ? window.__gs_departments : null;
          return d && d.getSelectedId ? d.getSelectedId() : null;
        } catch (_) { return null; }
      })();
      var goes = canSendNow() && !earlierWaits();
      messages.push({
        body: text,
        sender: 'visitor',
        time: new Date(),
        attachmentId: attachmentId || null,
        attachment: optimisticAttachment || null,
        replyToMessageId: replyToMessageId || null,
        // Phase 7 — lifecycle starts as 'sending'/'failed'. Transitions only
        // on honest backend signals (onAccepted → 'sent', onError →
        // 'failed', poll/history echo with seen_at → 'seen'). Never faked.
        // Offline/reconnecting: still show the bubble so the visitor gets
        // feedback and a retry action, rather than the message silently
        // vanishing — but never attempt the network call while there is no
        // usable connection.
        // Without a usable connection, or after a message that waits, it
        // waits too, said in words, and goes by itself (flushQueued).
        status: goes ? 'sending' : 'failed',
        failReason: goes ? null : 'offline',
        failText: goes ? null : t('msgFailOffline'),
        localId: localId,
        // The composer's own department selector can change before a retry;
        // pin the value the visitor actually had at compose time so a
        // resend targets the same department.
        departmentId: departmentId,
        flowRun: ctx.flows ? ctx.flows.run() : null,
      });
      chatStore.set({ messages: messages });
      onChange();

      if (!goes) { flushQueued(onChange); return; }
      attemptSend(localId, text, attachmentId, departmentId, replyToMessageId, onChange);
    }

    /**
     * Retry/resend for a bubble stuck in 'failed'. Reuses the exact same
     * text/attachment/department/reply-target and, critically, the SAME
     * localId as client_message_id — so if the original request actually
     * reached the server (its response was just lost), the backend returns
     * the original message instead of inserting a duplicate.
     */
    function resendMessage(localId, onChange) {
      // (Read, not written in: it would stay on its way.)
      if (ctx.convNav && ctx.convNav.past()) return;
      if (held && held[localId]) { held[localId] = 2; return; }
      var cs = chatStore.get();
      var msg = null;
      for (var i = 0; i < cs.messages.length; i++) {
        if (cs.messages[i].localId === localId) { msg = cs.messages[i]; break; }
      }
      if (!msg || msg.status !== 'failed') return;
      if (!canSendNow() || earlierWaits(localId)) {
        // It goes in its turn with the others that wait (flushQueued),
        // whatever it failed for before; the visitor's own retry does not
        // wait for the connection, and starts its count over.
        updateMessageByLocalId(localId, { failReason: 'offline', failText: t('msgFailOffline'), autoTries: 0 }, onChange);
        if (canSendNow()) flushQueued(onChange);
        else if (transport.retryNow) transport.retryNow();
        return;
      }
      clearAutoResend(localId);
      // The visitor's own retry starts the automatic ones over.
      updateMessageByLocalId(localId, { status: 'sending', autoTries: 0 }, onChange);
      if (callBridge.sendChanged) callBridge.sendChanged(true);
      attemptSend(localId, msg.body, msg.attachmentId, msg.departmentId, msg.replyToMessageId, onChange);
    }

    /**
     * The thread on screen was closed for good: what the visitor wrote in it
     * and was not sent (and the message `id`, on its way) leaves it and is
     * given back as one text. A file stays there, said not to be sent.
     */
    function takeBack(id) {
      var texts = [];
      var rest = [];
      chatStore.get().messages.forEach(function (m) {
        if (!m.localId || m.__id || m.sender !== 'visitor' || (m.status !== 'failed' && m.localId !== id)) { rest.push(m); return; }
        clearAutoResend(m.localId);
        if (m.body) texts.push(m.body);
        if (m.attachmentId) rest.push(Object.assign({}, m, { body: '', status: 'failed', failReason: 'closed', failText: t('msgFailClosed') }));
      });
      chatStore.set({ messages: rest });
      return texts.join('\n');
    }

    /**
     * An operator read the visitor's messages (the `seen` envelope, server
     * visitorSeen.ts): exactly those bubbles of the open thread turn "seen".
     * Returns whether anything changed.
     */
    function applySeen(p) {
      if (!p || !p.message_ids || !p.message_ids.length) return false;
      var s = chatStore.get();
      if (!s.conversationId || String(p.conversation_id) !== String(s.conversationId)) return false;
      var ids = {};
      for (var i = 0; i < p.message_ids.length; i++) ids[p.message_ids[i]] = 1;
      var changed = false;
      var arr = s.messages.map(function (m) {
        if (m.sender !== 'visitor' || !m.__id || !ids[m.__id] || m.status === 'seen' || m.status === 'failed') return m;
        changed = true;
        return Object.assign({}, m, { status: 'seen', seenAt: p.seen_at || null });
      });
      if (changed) chatStore.set({ messages: arr });
      return changed;
    }

    /**
     * Loads exactly `cid`'s history into the view. `readOnly`: a past
     * conversation (history), which the transport never subscribes, so the
     * current one keeps its live frames (unread, toast) meanwhile.
     *
     * A history that does not come is no empty thread: `historyFailed` names
     * it (renderChat says so), and it is asked for again after each of
     * THREAD_RETRY_MS (`tries`: how many of them went by), then by
     * retryThread. `onChange` runs on every answer.
     *
     * The rows a thread already here did not have came while nothing was
     * delivering them (the connection was down): told like live ones.
     */
    var THREAD_RETRY_MS = [2000, 5000, 15000];
    var threadTimer = null;
    var threadAgain = null; // asks for the missing history (null: none missing, or on its way)
    var threadsIn = 0;      // histories that came
    function retryThread() { if (threadAgain) threadAgain(0); }
    function loadThread(cid, onChange, readOnly, tries) {
      if (!cid) return;
      tries = tries || 0;
      var startEpoch = ConvEpoch.get();
      var startIn = threadsIn;
      clearTimeout(threadTimer);
      threadAgain = null;
      transport.loadConversationHistory(cid, {
        onResult: function (result) {
          if (!ConvEpoch.valid(startEpoch)) return;
          var active = ConvEpoch.activeId();
          if (active && String(active) !== String(cid)) return;
          // Explicit selection wins over any pending "new conversation".
          if (rates[cid]) rates[cid].want = true;
          if (!result.failed) ext('history', cid, result);
          chatStore.set({ freshIntent: false, conversationId: cid });
          if (callBridge.chatTeam) callBridge.chatTeam({ conversation_id: cid, team: result.withTeam });
          if (!readOnly) transport.subscribeConversation(cid);
          var st = chatStore.get();
          var first = st.historyLoading || String(st.historyFailed) === String(cid);
          var missed = [];
          if (!result.failed) {
            threadsIn += 1;
            // Written or received while it was missing: after its lines.
            var own = first ? st.messages.filter(function (m) { return !m.introLocal; }) : [];
            var seen = st.seenIds;
            if (!first && !readOnly) missed = (result.messages || []).filter(function (m) { return m.id && !seen[m.id]; });
            if (own.length) chatStore.set({ messages: [], seenIds: {} });
            mergeIncoming(result.messages || []);
            if (own.length) {
              settleOwn(own);
              chatStore.set({ seenIds: Object.assign({}, seen, chatStore.get().seenIds) });
            }
            chatStore.set({ historyFailed: null });
          } else if (startIn === threadsIn) { // else another request brought it meanwhile
            if (first) chatStore.set({ historyFailed: cid });
            lastRenderedChatHtml = null; // the pressed Retry is drawn afresh
            threadAgain = function (n) {
              if (ConvEpoch.valid(startEpoch) && String(chatStore.get().conversationId) === String(cid)) loadThread(cid, onChange, readOnly, n);
            };
            if (THREAD_RETRY_MS[tries]) threadTimer = setTimeout(function () { if (threadAgain) threadAgain(tries + 1); }, THREAD_RETRY_MS[tries]);
          }
          if (!result.failed && ctx.tickets) ctx.tickets.loaded(cid, result.ticket);
          onChange();
          if (missed.length && callBridge.threadMissed) callBridge.threadMissed(missed);
        },
        onStale: function () { /* superseded selection — drop silently */ },
      });
    }

    function bootstrapHistory(onChange) {
      // P0-B — a fresh intent outranks any smart-continuation the server
      // would offer. Bail before the request so no old thread can be
      // adopted on reconnect, visibilitychange, or a re-open.
      if (forcingNew()) return;
      var startEpoch = ConvEpoch.get();
      transport.loadHistory({
        onResult: function (result) {
          // Re-check: the visitor may have hit "new conversation" (or opened
          // another thread) while the request was in flight.
          if (!ConvEpoch.valid(startEpoch) || forcingNew() || result.stale) return;
          if (result.conversationId) {
            // (`gs_active` follows the thread list's statuses: syncUnreadFromList.)
            // A greeting drawn for a fresh thread is not this thread's.
            chatStore.set({
              conversationId: result.conversationId,
              messages: chatStore.get().messages.filter(function (m) { return !m.introLocal; }),
            });
            transport.subscribeConversation(result.conversationId);
          }
          if (mergeIncoming(result.messages || [])) onChange();
        },
      });

    }


    // ─── Phase 5: Contact fallback (offline_mode === 'contact_fallback') ───
    // Lightweight in-panel form. Reuses the existing identity prechat backend
    // for contact details and the existing message endpoint for the message.
    // No new endpoints, no parallel submission system, no localStorage drafts.
    var fallbackDraft = {};   // what the visitor typed into it and did not send yet
    var fallbackDrawn = null; // the form as last drawn: its HTML and its privacy line
    var fallbackSending = false; // its message is on its way: a form drawn afresh meanwhile sends no second one
    /** The last row of the form on screen in `body`, wherever the template put its button; null without one. */
    function fallbackRow(body) {
      var button = body.querySelector('[data-fb-submit]');
      var row = button && button.parentNode;
      return row && row !== body && !row.querySelector('[data-fb]') ? row : button;
    }
    /**
     * What was typed into it and not sent. `given` stands in it when it is
     * drawn next (from the ticket form, where that was written first).
     */
    function fallbackValues(given) {
      if (given) { Object.assign(fallbackDraft, given); fallbackDrawn = null; }
      return fallbackDraft;
    }
    /** The details the visitor just gave are theirs (the server keeps them on their contact): no pre-chat asks for them again. */
    function contactGiven(details) {
      if (!details.name && !details.email && !details.phone) return;
      var known = identityStore.get().contact || {};
      identityStore.set({
        identityState: 'identified',
        contact: Object.assign({}, known, {
          name: details.name || known.name || '',
          email: details.email || known.email || '',
          phone: (details.phone && Util.asciiDigits(details.phone)) || known.phone || '',
        }),
      });
    }
    function renderContactFallback(body, identity, locale, presence, onSent) {
      // Opened because the monthly chat quota is full (phase 4): say so
      // instead of "the team is offline", and keep what the visitor typed.
      var quotaDriven = ctx.__quotaFull === true
        || !!(ctx.config && ctx.config.availability && ctx.config.availability.quota_full === true);
      // Away, the owner's offline message (Availability → offline message,
      // in the visitor's language) is the form's intro in every template;
      // without one, the template's own words.
      var offlineText = offlineMessageOf(ctx.config);
      var formPresence = quotaDriven
        ? Object.assign({}, presence || {}, { introLabel: t('quotaFullIntro') })
        : offlineText ? Object.assign({}, presence || {}, { introLabel: ownText(offlineText, ctx.locale) }) : presence;
      // The form says the offline message itself, once: its away notice keeps
      // the template's sentence, in the visitor's language.
      ownWords(ctx.config, ctx.locale, true);
      var html = Presentation.contactFallbackHtml(
        identity,
        (identityStore.get().contact) || {},
        locale,
        formPresence,
      );
      ownWords(ctx.config, ctx.locale);
      var drawn = html + JSON.stringify(identity.privacy());
      if (ctx.__quotaDraft) {
        fallbackDraft.message = ctx.__quotaDraft;
        ctx.__quotaDraft = '';
      } else if (drawn === fallbackDrawn && body.querySelector('[data-fb="message"]')) {
        // The same form is on screen: it stays, with its focus, its errors
        // and a send under way.
        return;
      }
      var focused = body.getRootNode().activeElement;
      var focusKey = focused && body.contains(focused) ? focused.getAttribute('data-fb') : null;
      var caret = focusKey ? [focused.selectionStart, focused.selectionEnd] : null;
      var back = forms.hold(body);
      body.innerHTML = html;
      fallbackDrawn = drawn;
      var draftEl = body.querySelector('[data-fb="message"]');
      // As long as a chat message may be (POST /message and /offline-messages).
      if (draftEl) draftEl.maxLength = MAX_MESSAGE_CHARS;

      var statusEl = body.querySelector('[data-fb-status]');
      var submitBtn = body.querySelector('[data-fb-submit]');
      function get(k) { var el = body.querySelector('[data-fb="' + k + '"]'); return el ? el.value.trim() : ''; }
      function showErr(k, msg) {
        var el = body.querySelector('[data-err="' + k + '"]');
        if (el) { el.textContent = msg; el.classList.add('visible'); }
        var input = body.querySelector('[data-fb="' + k + '"]');
        if (input) input.setAttribute('aria-invalid', 'true');
      }
      function clearErr(k) {
        var el = body.querySelector('[data-err="' + k + '"]');
        if (el) { el.textContent = ''; el.classList.remove('visible'); }
        var input = body.querySelector('[data-fb="' + k + '"]');
        if (input) input.setAttribute('aria-invalid', 'false');
      }
      ['name', 'email', 'phone', 'message'].forEach(function (k) {
        var input = body.querySelector('[data-fb="' + k + '"]');
        if (!input) return;
        if (fallbackDraft[k] != null) input.value = fallbackDraft[k];
        input.addEventListener('input', function () { fallbackDraft[k] = input.value; clearErr(k); });
        if (k !== focusKey) return;
        input.focus();
        // (An e-mail field has no caret to set.)
        try { input.setSelectionRange(caret[0], caret[1]); } catch (_) {}
      });

      if (!submitBtn) return;
      var asks = null;
      function sending(on) {
        fallbackSending = on;
        // The form on screen now, which may be a later one than the sender's.
        var btn = body.querySelector('[data-fb-submit]');
        if (btn) { btn.disabled = on; btn.style.opacity = on ? '0.6' : '1'; }
        statusEl = body.querySelector('[data-fb-status]') || statusEl;
      }
      if (fallbackSending) sending(true);
      // The workspace's privacy line, above the button (identity.privacyInto).
      var fbRow = fallbackRow(body);
      identity.privacyInto(fbRow.parentNode, fbRow);
      // The workspace's own fields, above that line.
      asks = forms.place('offline', fbRow.parentNode, fbRow.parentNode.querySelector('[data-prechat-privacy]') || fbRow, {
        known: function () { return { email: get('email'), phone: get('phone') }; },
        enter: function () { var b = body.querySelector('[data-fb-submit]'); if (b) b.click(); },
      });
      if (ctx.tickets) ctx.tickets.beside(fbRow.parentNode);
      back();
      // The click handler's own `body` is the request's.
      var formRoot = body;
      // Whether the form asks the phone (then either way of reaching the visitor will do).
      var phoneField = !!body.querySelector('[data-fb="phone"]');
      submitBtn.addEventListener('click', function () {
        var payload = {
          name: get('name'),
          email: get('email'),
          phone: get('phone'),
          message: get('message'),
        };
        var ok = true;
        if (identity.isRequired('name') && !payload.name) { showErr('name', t('fieldRequired')); ok = false; }
        if (payload.email && !Util.isValidEmail(payload.email)) { showErr('email', t('invalidEmail')); ok = false; }
        if (payload.phone && !Util.isValidPhone(payload.phone)) { showErr('phone', t('invalidPhone')); ok = false; }
        // A way to reach the visitor: the email, or the phone where the form asks it.
        if (!payload.email && !payload.phone) { showErr('email', t(phoneField ? 'fallbackContactNeeded' : 'fieldRequired')); ok = false; }
        if (!payload.message) { showErr('message', t('fieldRequired')); ok = false; }
        else if (payload.message.length > MAX_MESSAGE_CHARS) { showErr('message', t('msgFailLong')); ok = false; }
        if (identity.consentMissing()) {
          identity.consentError(formRoot.querySelector('[data-prechat-privacy]'), t('privacyConsentRequired'));
          ok = false;
        }
        if (!ok) return;

        sending(true);
        if (statusEl) { statusEl.textContent = ''; statusEl.className = 'fallback-status'; }
        forms.ready(asks, function (complete) {
          if (complete) send(payload); else sending(false);
        });
      });
      function send(payload) {

        // Dedicated offline capture endpoint. This MUST NOT hit /message —
        // /message is only valid when the workspace is online. The server
        // re-resolves availability and creates a conversation tagged
        // 'offline' with a captured_offline event + best-effort email
        // notification to admins. Honeypot + rate-limit headers are sent
        // exactly like the regular /message path.
        var body = {
          workspace_id: ctx.workspaceId,
          message: payload.message,
          locale: ctx.locale || 'en',
          honeypot: '',
        };
        if (payload.name) body.name = payload.name;
        if (payload.email) body.email = payload.email;
        if (payload.phone) body.phone = Util.asciiDigits(payload.phone);
        // Asked for in a guided flow: with its path, for the department chosen there.
        var flowRun = ctx.flows && ctx.flows.run();
        var departmentId = (flowRun && ctx.flows.department()) || (ctx.departments && ctx.departments.getSelectedId());
        if (departmentId) body.department_id = departmentId;
        if (flowRun) body.flow_run = flowRun;
        if (identity.privacyAccepted()) body.privacy_consent = true;
        if (ctx.config.language) body.ui_language = ctx.config.language.id;
        // In place of a ticket whose answer never came, which may be there all the same.
        if (fallbackDraft.ticket) body.client_ticket_id = fallbackDraft.ticket;
        body.form = forms.answers(asks, [body.message, body.name, body.email, body.phone, body.department_id]);
        var before = chatStore.get().conversationId;

        ctx.fetchWith(ctx.apiBase + '/api/widget/offline-messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
          .then(function (r) {
            if (r.ok) return r.json();
            return r.json().catch(function () { return {}; }).then(function (j) {
              var e = new Error('http_' + r.status);
              e.status = r.status;
              e.body = j || {};
              throw e;
            });
          })
          .then(function (data) {
            sending(false);
            transport.sent(true);
            fallbackDraft = {};
            fallbackDrawn = null; // the next one is a new form
            forms.sent(asks);
            if (flowRun) ctx.flows.over(flowRun, 'offline');
            var msgKey = (data && data.transitioning) ? 'fallbackSentTransitioning' : 'fallbackSent';
            // Another conversation on screen by now (opened by the visitor, or
            // the team's) keeps it: this one comes with the visitor's list.
            var shown = chatStore.get().conversationId;
            if (!shown || shown === before) {
              // captured: false only happens for the honeypot path; treat
              // visually as success since the real path always returns true.
              if (data && data.conversation_id) {
                // The thread on screen is this conversation now, as after a
                // first chat message (attemptSend): the answer comes in here.
                chatStore.set({ freshIntent: false, conversationId: data.conversation_id });
                transport.subscribeConversation(data.conversation_id);
                Util.activeHint(true);
              }
              // Echo the visitor message locally so they see what they sent,
              // with the confirmation under it: it stays in the thread (the
              // form's own status line goes with the form).
              var messages = chatStore.get().messages.slice();
              var now = new Date();
              messages.push({ body: payload.message, sender: 'visitor', time: now });
              messages.push({
                localId: 'offline-received-' + now.getTime(),
                sender: 'system', senderType: 'system', text: t(msgKey), body: t(msgKey), time: now,
                metadata: { kind: 'offline_received_local' },
              });
              chatStore.set({ messages: messages });
              // It is in a conversation that was there: that thread, with the confirmation under it.
              if (data && data.continued) continueIn('offline-received-' + now.getTime(), function () { if (typeof onSent === 'function') onSent(); });
            }

            contactGiven(payload);

            if (statusEl) { statusEl.textContent = t(msgKey); statusEl.className = 'fallback-status ok'; }
            if (typeof onSent === 'function') onSent();
          })
          .catch(function (err) {
            sending(false);
            // Said where it belongs: a field the server refused under it;
            // otherwise why (too many at once, no connection) on the status line.
            var st = err && err.status;
            if (forms.refused(asks, err && err.body)) return;
            if (err && err.body && err.body.error === 'privacy_consent_required') {
              identity.consentError(formRoot.querySelector('[data-prechat-privacy]'), t('privacyConsentRequired'));
              return;
            }
            var fe = (err && err.body && err.body.details && err.body.details.fieldErrors) || {};
            var fields = ['email', 'phone', 'name', 'message'].filter(function (k) { return fe[k]; });
            if (st === 400 && fields.length) {
              fields.forEach(function (k) {
                showErr(k, t(k === 'email' ? 'invalidEmail' : k === 'phone' ? 'invalidPhone' : k === 'message' ? 'msgFailLong' : 'fieldRequired'));
              });
              return;
            }
            if (statusEl) {
              statusEl.textContent = t(st === 429 ? 'formRate' : !st ? 'formOffline' : 'fallbackError');
              statusEl.className = 'fallback-status error';
            }
          });
      }
    }

    return {
      renderChat: renderChat,
      renderPreChat: renderPreChat,
      renderHandoffPrechatInline: renderHandoffPrechatInline,
      renderContactFallback: renderContactFallback,
      fallbackRow: fallbackRow,
      fallbackValues: fallbackValues,
      contactGiven: contactGiven,
      forms: forms,
      shop: shop,
      sendMessage: sendMessage,
      resendMessage: resendMessage,
      takeBack: takeBack,
      flushQueued: flushQueued,
      canSend: canSendNow,
      /** The visitor asked to end the conversation: see `held`. */
      holdUnsent: function () {
        held = {};
        chatStore.get().messages.forEach(function (m) { if (m.sender === 'visitor' && m.status === 'failed') held[m.localId] = 1; });
      },
      /**
       * The answer is here. It ended (`gone`): what was held goes with it; it
       * did not: that goes on as before. (What was written meanwhile goes in
       * both cases.)
       */
      releaseUnsent: function (gone, onChange) {
        var was = held || {};
        held = null;
        function stays(m) {
          if (!gone || !was[m.localId]) return true;
          clearAutoResend(m.localId);
          return false;
        }
        if (gone) {
          chatStore.set({ messages: chatStore.get().messages.filter(stays) });
          if (parked) parked.msgs = parked.msgs.filter(stays);
          if (parked && !parked.msgs.length) parked = null;
        } else Object.keys(was).forEach(function (id) { if (was[id] > 1) autoResend(id, onChange); });
        flushQueued(onChange);
      },
      applySeen: applySeen,
      bootstrapHistory: bootstrapHistory,
      // P0-C / P0-3 — explicit thread selection. Loads exactly `cid`, never
      // lets the server pick a different conversation, and drops its own
      // response if the visitor moved to another context meanwhile.
      loadConversationHistory: loadThread,
      retryThread: retryThread,
      threadMissing: function () { return threadMissing(chatStore.get()); },
      mergeIncoming: mergeIncoming,
      startTypewriter: startTypewriter,
      /** Re-arm "follow the newest message" — see resetScrollAnchor. */
      resetScrollAnchor: resetScrollAnchor,
      // A guided flow stands in the thread (createFlows): its scroll is the thread's.
      showStep: showStep,
      sticks: function () { return chatStickToBottom; },
      reading: function () { chatStickToBottom = false; },
      follow: function (body) { bindChatScrollTracking(body); observeChatContent(body); if (chatStickToBottom) pinToBottom(body); },
      // "+ New conversation" — arms `freshIntent` so the *first* message of
      // this flow is sent with force_new_conversation:true AND so no layer
      // (history bootstrap, polling, reconnect replay) can re-adopt the
      // thread that was just detached. Cleared only when a real conversation
      // id for the new thread arrives.
      startNewConversation: function () {
        var previous = chatStore.get().conversationId || null;
        // P0-A — genuinely detach the old thread from the transport first,
        // so realtime frames for it stop arriving before the store resets.
        if (previous) {
          try { transport.unsubscribeConversation(previous); } catch (_) {}
        }
        // P0-1 — new conversation context: every in-flight async operation
        // captured the previous epoch and is now stale by construction.
        ConvEpoch.bump('start_new_conversation', { fresh: true });
        // Ephemeral, per-conversation UI state must not bleed across threads.
        try { stopTypewriter(false); } catch (_) {}
        resetScrollAnchor();
        chatStore.set({
          freshIntent: true,
          conversationId: null,
          messages: [],
          seenIds: {},
          aiThinking: false,
          // A history still on its way (stale by the epoch now) holds no skeleton here.
          historyLoading: false,
        });
        lastMergedNewAiMessage = null;
      },
      isForcingNewConversation: forcingNew,
      /**
       * One conversation: a past one takes the store's place, so the
       * visitor's messages of the one on screen (`cid`, null for a fresh
       * thread) that have not gone yet are kept aside (see `parked`).
       */
      park: function (cid) {
        if (parked) return;
        var own = chatStore.get().messages.filter(function (m) {
          return m.sender === 'visitor' && m.localId && (m.status === 'failed' || m.status === 'sending');
        });
        if (own.length) parked = { cid: cid || null, msgs: own, due: {} };
      },
      /** What is parked: its conversation (null: a fresh thread's) and its last line, or null. */
      parked: function () {
        return parked && { cid: parked.cid, body: parked.msgs[parked.msgs.length - 1].body };
      },
      /**
       * `cid`'s history is in (or a fresh thread is up, `cid` null): the
       * messages parked for it come back after its lines and go on (the
       * queue, the resends due meanwhile). A fresh thread's land in the
       * current conversation (`current`), whichever it now is.
       */
      unpark: function (cid, current, onChange) {
        if (!parked || (parked.cid ? String(parked.cid) !== String(cid || '') : !current)) return;
        var p = parked;
        parked = null;
        settleOwn(p.msgs);
        // One still on its way when the past one opened hears nothing back
        // (the transport drops an older epoch's answers), and its history
        // does not have it: it goes again, the same message (its key).
        chatStore.set({
          messages: chatStore.get().messages.map(function (m) {
            return m.status === 'sending' && parkedIn(p, m.localId)
              ? Object.assign({}, m, { status: 'failed', failReason: 'offline', failText: t('msgFailOffline') }) : m;
          }),
        });
        if (onChange) onChange();
        Object.keys(p.due).forEach(function (id) { autoResend(id, onChange); });
        flushQueued(onChange);
      },

      getLastMergedAiMessage: function () { return lastMergedNewAiMessage; },
      // The call surface lives in __gs_runtime.init's closure, which cannot
      // see this one: its hang-up reaches the invitation's /end through here.
      postCallInvitationAction: postCallInvitationAction,
      askCallInvitation: askCallInvitation,
      /** An invitation's Join waits for its answer: a call is about to be on this page. */
      joining: function () { return Object.keys(answering).some(function (id) { return answering[id] === 'join'; }); },
      // What runtime-ext.js builds on (renderer features), in the order its
      // create() reads them (src/test/widget/runtimeExt.test.ts).
      x: [qnaState, QNA_COLLAPSED_COUNT, loadQnaSuggestions, wireQnaChips, prechatValues,
        resolveHandoffPrechatSubtitle, wirePrechatForm],
    };

  }

  /** The articles the home cards name (shared/widgetHomeCards.ts `homeCardSlugs`), once each. */
  function homeCardSlugs(cards) {
    var out = [];
    (Array.isArray(cards) ? cards : []).forEach(function (c) {
      if (c && c.type === 'article' && c.slug && out.indexOf(c.slug) < 0) out.push(c.slug);
    });
    return out;
  }

  // ════════════════════════════════════════════════════════════════════
  // UI.KB
  // ════════════════════════════════════════════════════════════════════
  function createKbUI(deps) {
    var ctx = deps.ctx;
    var t = deps.t;
    var kbStore = deps.kbStore;
    var onSwitchToChat = deps.onSwitchToChat || function () {};
    var helpShown = deps.helpShown || function () { return true; };
    var say = deps.say || function () {};

    // Per-instance ephemeral state (not persisted).
    var rootEl = null;          // current tab body element
    var searchAbort = null;     // AbortController for in-flight search
    var searchDebounce = null;  // setTimeout handle
    var currentQuery = '';
    var view = 'list';          // 'list' | 'article' | 'searching' | 'results' | 'empty'
    var currentArticle = null;
    var pendingSlug = null;
    var articleLoading = false;
    // slug -> 'up' | 'down' for votes this visitor submitted in this session.
    var articleRatings = {};

    // In-flight de-dup for ensure() — renderBody() can call ensure() from
    // more than one branch (home preload + help tab) within the same tick
    // (e.g. two store subscriptions firing off the same underlying event),
    // and kbStore.loaded only flips true once the async fetch resolves. Without
    // this, both calls see loaded:false and each kick off their own network
    // fetch. Callbacks queue and all fire once the single in-flight load
    // resolves.
    var kbEnsurePending = null; // array of callbacks, or null when idle
    // Reading the list again is the visitor's doing (Help or the panel
    // opened, a tab pressed: again()), never a render's: a failed read stays
    // failed until then, and home reads a list older than the TTL only then.
    var askedAgain = false;
    var notice = '';            // an article that did not open: its text's key, above the list
    var unread = '';            // that article's slug, while it may be asked for again
    var retrying = false;       // "Retry" was pressed: its answer is on its way
    var shown = {};             // the view-model last drawn
    var caret = null;           // the search field's caret, while a repaint replaces the field

    function isRtl() { return widgetDir(ctx) === 'rtl'; }

    function publicArticleUrl(slug) {
      // Articles are served by the same public host as the site that mounted
      // the widget. We deliberately use window.location.origin so workspaces
      // with their own host get the right canonical URL — the SSR layer
      // resolves workspace from Host as well.
      var origin = (typeof window !== 'undefined' && window.location && window.location.origin) || '';
      return origin + '/help/' + encodeURIComponent(ctx.locale || 'en') + '/a/' + encodeURIComponent(slug);
    }

    var KB_TTL_MS = 60 * 1000;
    function fresh() {
      var s = kbStore.get();
      return !!(s.loaded && !s.error && s.loadedAt && Date.now() - s.loadedAt < KB_TTL_MS);
    }
    function again() {
      dropNotice();
      if (!fresh()) askedAgain = true;
    }
    /** Is there a list to read (or on its way)? */
    function due() {
      var s = kbStore.get();
      return !!kbEnsurePending || (askedAgain ? !fresh() : !s.loaded && !s.error);
    }
    // What was read stays; the visitor is told only when there is nothing.
    function loadFailed() {
      kbStore.set({ error: true });
    }
    function ensure(cb) {
      if (!kbEnsurePending && (fresh() || (kbStore.get().error && !askedAgain))) return cb && cb();
      // A load is already in flight — queue this callback instead of
      // starting a second, redundant fetch (see kbEnsurePending above).
      if (kbEnsurePending) { kbEnsurePending.push(cb); return; }
      kbEnsurePending = [cb];
      askedAgain = false;
      function resolveAll() {
        var queued = kbEnsurePending || [];
        kbEnsurePending = null;
        queued.forEach(function (fn) { fn && fn(); });
      }
      ModuleLoader.loadFor(ctx, 'kb', 'runtime-kb.js', function () {
        var mod = ModuleLoader.modules.kb;
        if (mod && mod.loadCategories) {
          var lang = ctx.locale;
          mod.loadCategories({
            apiBase: ctx.apiBase,
            workspaceId: ctx.workspaceId,
            sessionToken: ctx.sessionToken,
            locale: ctx.locale,
            // The home cards' articles, with the list: their live titles.
            featured: homeCardSlugs(ctx.config.homeCards),
            onResult: function (r) {
              if (!r.ok) { loadFailed(); resolveAll(); return; }
              var arts = r.articles || [];
              var cats = r.categories || [];
              Util.log('[Widget KB] loaded articles', { count: arts.length, categories: cats.length, locale: ctx.locale });
              // `total` (every published article; older servers send none)
              // and the categories' own lists start over with each load.
              kbStore.set({
                loaded: true, loadedAt: Date.now(), error: false, categories: cats, articles: arts,
                total: typeof r.total === 'number' ? r.total : arts.length, catArticles: {},
                featured: r.featured || kbStore.get().featured,
              });
              catFailed = {};
              // (The visitor chose another language meanwhile: this list is read again in it.)
              if (lang !== ctx.locale) { kbStore.set({ loadedAt: 0 }); askedAgain = true; }
              resolveAll();
            },
          });
        } else {
          loadFailed();
          resolveAll();
        }
      });
    }

    function cancelSearch() {
      if (searchAbort) { try { searchAbort.abort(); } catch (_) {} searchAbort = null; }
      if (searchDebounce) { clearTimeout(searchDebounce); searchDebounce = null; }
    }

    // ── Past the first page (V-29) ──
    // /categories lists the first 50 articles and how many there are
    // (`total`). The plain list (default, and t1/t2 without categories)
    // reads the next page when the visitor scrolls near its end; a category
    // (runtime-ext.js `kbCategories`) reads its own articles when opened
    // (loadCategory), up to KB_CAT_MAX, so its count and its list agree.
    var KB_PAGE = 50;
    var KB_CAT_PAGE = 100;
    var KB_CAT_MAX = 500;
    var morePending = false;
    var catPending = {};
    var catFailed = {};         // a category whose own articles did not all come
    function readPage(params, done) {
      ModuleLoader.loadFor(ctx, 'kb', 'runtime-kb.js', function () {
        var mod = ModuleLoader.modules.kb;
        if (!mod || !mod.loadArticles) { done({ ok: false }); return; }
        mod.loadArticles({
          apiBase: ctx.apiBase, workspaceId: ctx.workspaceId, sessionToken: ctx.sessionToken, locale: ctx.locale,
          categoryId: params.categoryId, offset: params.offset, limit: params.limit, onResult: done,
        });
      });
    }
    // `list` followed by the articles of `more` it does not hold yet.
    function bySlug(list, more) {
      var known = {};
      var out = (list || []).slice();
      out.forEach(function (a) { if (a && a.slug) known[a.slug] = 1; });
      (more || []).forEach(function (a) {
        if (a && a.slug && !known[a.slug]) { known[a.slug] = 1; out.push(a); }
      });
      return out;
    }
    // The list on screen is the plain one: with categories to browse, t1
    // and t2 show only the first few articles, so nothing more is read.
    function pagedList() {
      var s = kbStore.get();
      var feats = (Presentation && Presentation.features) || {};
      return view === 'list' && !currentArticle && !articleLoading && helpShown() &&
        !(feats.kbCategories && (s.categories || []).length);
    }
    function loadMore() {
      var s = kbStore.get();
      if (morePending || !pagedList() || !((s.articles || []).length < s.total)) return;
      morePending = true;
      var at = (s.articles || []).length;
      readPage({ offset: at, limit: KB_PAGE }, function (r) {
        morePending = false;
        if (!r || !r.ok) return; // the next scroll asks again
        var cur = kbStore.get();
        var list = bySlug(cur.articles, r.articles);
        // The last page settles the count (an article removed meanwhile).
        kbStore.set({ articles: list, total: r.nextOffset == null ? list.length : Math.max(cur.total, list.length) });
        if (pagedList()) paint();
      });
    }
    /**
     * Reads category `id`'s own articles (when it holds more than the first
     * page brought) into kbStore.catArticles[id], then calls `done(true)`;
     * `done(false)` when nothing was read. A read that failed is marked
     * (`catFailed`), and asked again when the category is opened again.
     */
    function loadCategory(id, done) {
      var s = kbStore.get();
      var cat = (s.categories || []).filter(function (c) { return String(c.id) === String(id); })[0];
      var have = (s.articles || []).filter(function (a) { return a && String(a.category_id) === String(id); }).length;
      if (!cat || catPending[id] || ((s.catArticles || {})[id] && !catFailed[id]) || !(Number(cat.article_count) > have)) { done && done(false); return; }
      catPending[id] = true;
      var got = [];
      (function next(offset) {
        readPage({ categoryId: id, offset: offset, limit: KB_CAT_PAGE }, function (r) {
          if (r && r.ok) got = bySlug(got, r.articles);
          if (r && r.ok && r.nextOffset != null && got.length < KB_CAT_MAX) { next(r.nextOffset); return; }
          catPending[id] = false;
          catFailed[id] = !(r && r.ok);
          // (An answer without an article, for a category that shows none: it is empty now.)
          if (!got.length && (catFailed[id] || have)) { done && done(false); return; }
          var map = Object.assign({}, kbStore.get().catArticles || {});
          map[id] = got;
          kbStore.set({ catArticles: map });
          done && done(true);
        });
      })(0);
    }
    // Scrolling the plain list near its end reads the next page. A scroll
    // does not bubble: a capturing listener on the view host sees the list's
    // scroller (whichever element the template scrolls).
    function bindPaging() {
      if (!rootEl || rootEl.__gsKbPaging) return;
      rootEl.__gsKbPaging = true;
      rootEl.addEventListener('scroll', function (ev) {
        var el = ev && ev.target;
        if (!el || el.nodeType !== 1 || !pagedList()) return;
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 240) loadMore();
      }, { capture: true, passive: true });
    }
    /**
     * An open category that shows no article although the server counts some:
     * on its way ('loading', and asked for if nobody did), or 'failed'. ''
     * for any other view, and for a category that really is empty.
     */
    function categoryGap(vm) {
      var c = vm.state === 'category' && vm.category;
      if (!c || (vm.articles || []).length || !(c.count > 0) || (kbStore.get().catArticles || {})[c.id]) return '';
      return catFailed[c.id] && !catPending[c.id] ? 'failed' : 'loading';
    }
    /** The view as it is drawn; such a category gets the list's loading rows, or what went wrong, in the list's place. */
    function drawView() {
      var vm = buildVm();
      rootEl.innerHTML = Presentation && Presentation.kbHtml ? Presentation.kbHtml(vm) : '';
      var gap = categoryGap(vm);
      var list = gap && kbScroller();
      if (!list) return;
      list.innerHTML = gap === 'loading' ? Presentation.kbLoadingHtml(vm)
        : Presentation.kbEmptyHtml({ state: 'list', emptyText: t(failedText(vm.hideChatCta)), hideChatCta: vm.hideChatCta });
      if (gap === 'loading' && !catPending[vm.category.id]) readOpenCategory(vm.category.id);
    }
    function readOpenCategory(id) {
      loadCategory(id, function () {
        // (Never inside the paint that asked: a missing module answers at once.)
        setTimeout(function () { if (view === 'category' && (shown.category || {}).id === id) settle(); }, 0);
      });
    }
    /**
     * "Retry" under a list, category or article that could not be read: it
     * asks once more for exactly that. The button stays, busy, until the
     * answer is in; then the focus goes to what came, or to the button again.
     */
    function placeRetry() {
      if (!failedNow()) { retrying = false; return; }
      // Under the words that say so, wherever the template draws them.
      var words = view === 'category' ? t(failedText(shown.hideChatCta)) : shown.emptyText;
      var line = Array.prototype.filter.call(rootEl.querySelectorAll('p'), function (p) { return p.textContent.trim() === words; })[0];
      if (!line || rootEl.querySelector('[data-kb-retry]')) return;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-kb-retry', '');
      btn.style.cssText = 'display:block;margin:0 auto 12px;padding:8px 18px;min-height:40px;border:1px solid currentColor;border-radius:9999px;background:none;color:inherit;font:inherit;font-size:13px;font-weight:500;cursor:pointer';
      btn.textContent = t('retry');
      if (retrying) busy(btn);
      btn.addEventListener('click', function () {
        if (retrying) return;
        retrying = true;
        busy(btn);
        if (view === 'category') { readOpenCategory(shown.category.id); return; }
        if (unread) { openArticle(unread); return; }
        again();
        ensure(settle);
      });
      line.insertAdjacentElement('afterend', btn);
    }
    function busy(btn) { btn.setAttribute('aria-busy', 'true'); btn.style.opacity = '.55'; }
    /** What "Retry" would ask for again: nothing while there is something to read. */
    function failedNow() {
      if (view === 'results' || view === 'searching' || view === 'article') return false;
      if (view === 'category') return categoryGap(shown) === 'failed';
      return !hasList() && !!(notice ? unread : kbStore.get().error);
    }
    /** The answer a retry waited for is in: painted, said, and the focus kept in the view. */
    function settle() {
      var asked = retrying;
      retrying = false;
      paint();
      if (!asked || !rootEl || !helpShown()) return;
      var btn = rootEl.querySelector('[data-kb-retry]');
      if (btn) say(btn.previousElementSibling.textContent);
      var list = kbScroller();
      var to = btn || (list && list.querySelector('button')) || rootEl.querySelector('[data-view-back]');
      if (to) { try { to.focus({ preventScroll: true }); } catch (_) {} }
    }
    function kbScroller() { return rootEl && rootEl.querySelector('.wy-scroll, .kb-scroll, .wy-kb-scroll'); }
    // A repaint replaces the view's scroller: the place in a long list stays.
    function keptScroll() {
      var el = kbScroller();
      return el && el.scrollTop ? { cls: el.className, top: el.scrollTop } : null;
    }

    // The view's host is every tab's: an answer that comes after the visitor
    // has left Help changes the state only, and render() draws it when they
    // are back.
    function paint() {
      if (!rootEl || !helpShown()) return;
      var keep = view === 'list' ? keptScroll() : null;
      keepCaret();
      if (articleLoading) {
        var skel = '';
        try {
          skel = (Presentation && Presentation.skeletonHtml)
            ? (Presentation.skeletonHtml('article', { rtl: isRtl() }) || '') : '';
        } catch (_) { skel = ''; }
        if (skel) { rootEl.innerHTML = skel; return; }
      }
      drawView();
      if (keep && view === 'list') {
        var el = kbScroller();
        if (el && el.className === keep.cls) el.scrollTop = keep.top;
      }
      paintNotice();
      bindEvents();
      bindPaging();
      ext('kbPaint');
      putCaret();
    }
    // The plain search field (`.kb-search`; runtime-ext.js keeps its own) is
    // redrawn with the view: the visitor typing in it stays in it.
    function focusedIn(sel) {
      var root = rootEl.getRootNode && rootEl.getRootNode();
      var at = root && root.activeElement;
      return at && rootEl.contains(at) && at.matches(sel) ? at : null;
    }
    function keepCaret() {
      var el = focusedIn('.kb-search');
      if (el) caret = el.selectionStart != null ? el.selectionStart : currentQuery.length;
    }
    function putCaret() {
      if (caret == null) return;
      var el = rootEl.querySelector('.kb-search');
      // Not drawn meanwhile (an article): the visitor went on to something else.
      if (el && !focusedIn('*')) { try { el.focus({ preventScroll: true }); } catch (_) {} restoreCaret(el, caret); }
      caret = null;
    }
    // An article that did not open says so above the list it leaves the
    // visitor in (with no list, in its empty state: buildVm).
    function paintNotice() {
      var list = notice && view !== 'article' && hasList() && kbScroller();
      if (!list) return;
      var el = document.createElement('p');
      el.setAttribute('data-kb-notice', '');
      el.setAttribute('role', 'status');
      el.style.cssText = 'margin:0 0 10px;padding:9px 12px;border-radius:10px;background:rgba(127,127,127,.12);font-size:13px;line-height:1.7';
      el.textContent = t(notice);
      list.insertBefore(el, list.firstChild);
    }
    function dropNotice() {
      notice = unread = '';
      var el = rootEl && rootEl.querySelector('[data-kb-notice]');
      if (el) el.parentNode.removeChild(el);
    }
    function hasList() {
      var s = kbStore.get();
      return !!((s.articles || []).length || (s.categories || []).length);
    }
    function failedText(noChat) { return noChat ? 'kbLoadErrorNoChat' : 'kbLoadError'; }

    function buildVm() {
      var s = kbStore.get();
      var origin = (typeof window !== 'undefined' && window.location && window.location.origin) || '';
      var locSeg = encodeURIComponent(ctx.locale || 'en');

      // Core owns state + data (and sanitization); the active template owns
      // every byte of markup below this line.
      // Help offers the chat only while it has one to offer.
      var noChat = !!(deps.noChat && deps.noChat());
      var vm = {
        rtl: isRtl(),
        state: (view === 'article' && currentArticle) ? 'article' : view,
        query: currentQuery,
        article: currentArticle
          ? {
              title: currentArticle.title,
              excerpt: currentArticle.excerpt,
              contentHtml: sanitizeHtml(currentArticle.content || ''),
              publicUrl: publicArticleUrl(currentArticle.slug),
            }
          : null,
        // Article feedback is a real, persisted Knowledge Base capability
        // (POST /api/widget/kb/articles/:slug/feedback). It is only offered
        // while an article is open; the rating shown is the one this
        // visitor actually submitted in this session.
        feedback: (view === 'article' && currentArticle)
          ? { enabled: true, rating: articleRatings[currentArticle.slug] || null, noChat: noChat || undefined }
          : { enabled: false, rating: null },
        results: (s.searchResults || []).map(function (a) {
          return { slug: a.slug, title: a.title, excerpt: a.excerpt };
        }),
        articles: (s.articles || []).map(function (a) {
          return { slug: a.slug, title: a.title, excerpt: a.excerpt };
        }),
        categories: (s.categories || []).map(function (c) {
          return {
            name: c.name,
            description: c.description,
            url: origin + '/help/' + locSeg + '/c/' + encodeURIComponent(c.slug),
          };
        }),
      };
      if (noChat) vm.hideChatCta = true;
      // A read that failed never reads as "nothing here" (the renderers draw
      // `emptyText` where they say that).
      if (view === 'results') { if (s.searchError && !vm.results.length) vm.emptyText = t('kbSearchError'); }
      else if (!hasList() && (notice || s.error)) vm.emptyText = t(notice || failedText(noChat));
      ext('kbVm', vm);
      shown = vm;
      return vm;
    }


    // Defence-in-depth sanitizer for KB content displayed inside the widget
    // (the content was authored by an operator / an ingestion pipeline, so
    // it is untrusted from the widget's point of view). Allowlist-based:
    // walks the parsed DOM and keeps only known-safe tags/attributes,
    // rather than blacklisting known-bad patterns (which regexes reliably
    // fail to cover — e.g. tag/attribute syntax without a leading space,
    // or HTML-entity-encoded `javascript:` URLs that the parser decodes).
    var KB_ALLOWED_TAGS = {
      P: 1, BR: 1, B: 1, STRONG: 1, I: 1, EM: 1, U: 1, S: 1, STRIKE: 1,
      A: 1, UL: 1, OL: 1, LI: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1,
      BLOCKQUOTE: 1, CODE: 1, PRE: 1, SPAN: 1, DIV: 1, IMG: 1, TABLE: 1,
      THEAD: 1, TBODY: 1, TR: 1, TD: 1, TH: 1, HR: 1, SUB: 1, SUP: 1,
      MARK: 1, SMALL: 1,
    };
    var KB_ALLOWED_ATTRS = {
      A: ['href', 'title'],
      IMG: ['src', 'alt', 'title', 'width', 'height'],
      OL: ['start', 'reversed', 'type'],
      TD: ['colspan', 'rowspan'],
      TH: ['colspan', 'rowspan', 'scope'],
    };
    function isSafeKbUrl(v) {
      if (!v) return false;
      var raw = String(v).trim();
      // Strip control/whitespace chars the HTML parser itself ignores when
      // sniffing a URL scheme, so "java\tscript:" style tricks don't slip
      // past a naive prefix check.
      var stripped = raw.replace(/[\u0000-\u001F\u007F\s]/g, '');
      if (/^(javascript|data|vbscript|file):/i.test(stripped)) return false;
      return /^(https?:|mailto:|tel:)/i.test(raw) || /^[/#]/.test(raw);
    }
    function cleanKbNode(node) {
      var children = Array.prototype.slice.call(node.childNodes);
      children.forEach(function (child) {
        if (child.nodeType === 1) {
          cleanKbNode(child); // sanitize the subtree before deciding on this node
          var tag = child.tagName;
          if (!KB_ALLOWED_TAGS[tag]) {
            // Unknown/dangerous element (script, style, iframe, svg, form, ...):
            // drop the tag but keep its already-sanitized text/children.
            while (child.firstChild) node.insertBefore(child.firstChild, child);
            node.removeChild(child);
            return;
          }
          var allowedAttrs = KB_ALLOWED_ATTRS[tag] || [];
          Array.prototype.slice.call(child.attributes).forEach(function (attr) {
            var name = attr.name.toLowerCase();
            if (allowedAttrs.indexOf(name) === -1) { child.removeAttribute(attr.name); return; }
            if ((name === 'href' || name === 'src') && !isSafeKbUrl(attr.value)) {
              child.removeAttribute(attr.name);
            }
          });
          if (tag === 'A') {
            child.setAttribute('target', '_blank');
            child.setAttribute('rel', 'noopener noreferrer nofollow');
          } else if (tag === 'OL') {
            // For a template that numbers the steps itself: the number before
            // the list's first (a CSS counter does not read `start`).
            var down = child.hasAttribute('reversed');
            var first = parseInt(child.getAttribute('start'), 10);
            if (!(Math.abs(first) < 1e6)) {
              first = down ? Array.prototype.filter.call(child.children, function (c) { return c.tagName === 'LI'; }).length : 1;
            }
            if (down || first !== 1) child.setAttribute('style', '--wy-ol:' + (down ? first + 1 : first - 1));
          }
        } else if (child.nodeType !== 3) {
          // Drop comments, processing instructions, etc. Text nodes (3) are kept as-is.
          node.removeChild(child);
        }
      });
    }
    function sanitizeHtml(input) {
      if (!input) return '';
      try {
        var doc = new DOMParser().parseFromString('<div>' + String(input) + '</div>', 'text/html');
        if (!doc || !doc.body || !doc.body.firstChild) return '';
        cleanKbNode(doc.body);
        return doc.body.firstChild.innerHTML;
      } catch (_) {
        // If parsing/sanitizing fails for any reason, fail safe: escape
        // everything rather than risk rendering unsanitized markup.
        return Util.escapeHtml(input);
      }
    }

    // `scope`: a part of the view repainted on its own (runtime-ext.js).
    function bindEvents(scope) {
      if (!rootEl) return;
      scope = scope || rootEl;
      placeRetry();
      var input = !ext('kbBind', scope) && scope === rootEl && rootEl.querySelector('.kb-search');
      if (input) {
        var typed = function (e) {
          currentQuery = input.value || '';
          if (searchDebounce) clearTimeout(searchDebounce);
          // A word still being composed is not searched, nor its field redrawn.
          if (e && e.isComposing) return;
          if (!currentQuery.trim()) {
            cancelSearch();
            view = 'list';
            paint();
            return;
          }
          searchDebounce = setTimeout(runSearch, 220);
        };
        input.addEventListener('input', typed);
        input.addEventListener('compositionend', function () { typed(); });
        input.addEventListener('keydown', function (e) {
          if (e.isComposing || e.keyCode === 229) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            currentQuery = input.value || '';
            if (currentQuery.trim()) runSearch();
            return;
          }
          // Escape empties a filled field first; an empty one lets the
          // panel's own Escape close the widget.
          if (e.key !== 'Escape' || !currentQuery) return;
          e.preventDefault();
          e.stopPropagation();
          currentQuery = '';
          input.value = '';
          cancelSearch();
          view = 'list';
          paint();
        });
      }

      var actionEls = scope.querySelectorAll('[data-kb-action]');
      for (var i = 0; i < actionEls.length; i++) {
        (function (el) {
          el.addEventListener('click', function (ev) {
            var action = el.getAttribute('data-kb-action');
            if (action === 'open') {
              ev.preventDefault();
              openArticle(el.getAttribute('data-kb-slug'));
            } else if (action === 'back') {
              ev.preventDefault();
              if (ext('kbBack')) return;
              currentArticle = null;
              view = currentQuery.trim() ? 'results' : 'list';
              paint();
            } else if (action === 'switch-chat') {
              ev.preventDefault();
              try { onSwitchToChat(); } catch (_) {}
            }
          });
        })(actionEls[i]);
      }

      // Article helpfulness vote — persisted through the Knowledge Base
      // extension endpoint. The UI only reflects a rating once the server
      // accepted it; a failed vote leaves the buttons untouched.
      var rateEls = scope.querySelectorAll('[data-kb-rate]');
      for (var ri = 0; ri < rateEls.length; ri++) {
        (function (el) {
          el.addEventListener('click', function (ev) {
            try { ev.preventDefault(); } catch (_) {}
            if (!currentArticle || !currentArticle.slug) return;
            var slug = currentArticle.slug;
            var rating = el.getAttribute('data-kb-rate');
            submitArticleFeedback(slug, rating);
          });
        })(rateEls[ri]);
      }
    }

    function submitArticleFeedback(slug, rating) {
      var visitorId = '';
      try { visitorId = (window.__gs_identity && window.__gs_identity.visitorId) || ''; } catch (_) {}
      var url = ctx.apiBase + '/api/widget/kb/articles/' + encodeURIComponent(slug) + '/feedback' +
        '?workspace_id=' + encodeURIComponent(ctx.workspaceId || '') +
        '&locale=' + encodeURIComponent(ctx.locale || 'en') +
        (visitorId ? ('&visitor_id=' + encodeURIComponent(visitorId)) : '');

      ctx.fetchWith(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating: rating, workspace_id: ctx.workspaceId }),
      })
        .then(function (r) { return r && r.ok ? r.json() : null; })
        .then(function (data) {
          if (!data || data.ok !== true) return;
          articleRatings[slug] = data.rating || rating;
          if (currentArticle && currentArticle.slug === slug) paint();
        })
        .catch(function () { /* silent — voting is non-critical */ });
    }


    function restoreCaret(el, pos) {
      if (!el || typeof el.setSelectionRange !== 'function') return;
      try { el.setSelectionRange(pos, pos); } catch (_) {}
    }

    function runSearch() {
      cancelSearch();
      var q = currentQuery.trim();
      if (!q) { view = 'list'; paint(); return; }
      // An article opened meanwhile stays open; back shows the results.
      function show(patch) {
        kbStore.set(patch);
        if (currentArticle || articleLoading) return;
        view = 'results';
        paint();
      }
      dropNotice();
      view = 'searching'; paint();
      try { searchAbort = new AbortController(); } catch (_) { searchAbort = null; }
      ModuleLoader.loadFor(ctx, 'kb', 'runtime-kb.js', function () {
        var mod = ModuleLoader.modules.kb;
        if (!mod || !mod.searchArticles) {
          if (currentQuery.trim() === q) show({ searchResults: [], searchError: true });
          return;
        }
        mod.searchArticles({
          apiBase: ctx.apiBase,
          workspaceId: ctx.workspaceId,
          sessionToken: ctx.sessionToken,
          locale: ctx.locale,
          query: q,
          limit: 8,
          signal: searchAbort ? searchAbort.signal : null,
          onResult: function (r) {
            // Ignore if user has cleared / changed query meanwhile.
            if (currentQuery.trim() !== q) return;
            show({ searchResults: r.results || [], searchError: !r.ok });
          },
        });
      });
    }

    function openArticle(slug) {
      if (!slug) return;
      ext('kbOpen');
      dropNotice();
      retrying = false;
      pendingSlug = slug;
      // Article bodies are fetched on demand — show the article skeleton
      // immediately so the surface never sits on the previous list.
      articleLoading = true;
      paint();
      ModuleLoader.loadFor(ctx, 'kb', 'runtime-kb.js', function () {
        var mod = ModuleLoader.modules.kb;
        if (pendingSlug !== slug) return;
        if (!mod || !mod.loadArticle) { articleFailed(slug, false); return; }
        var lang = ctx.locale;
        mod.loadArticle({
          apiBase: ctx.apiBase,
          workspaceId: ctx.workspaceId,
          sessionToken: ctx.sessionToken,
          locale: ctx.locale,
          slug: slug,
          // `meta=1` (its author) only for a renderer that draws it.
          meta: ext('kbMeta'),
          onResult: function (r) {
            if (pendingSlug !== slug || lang !== ctx.locale) return;
            if (!r.ok || !r.article) { articleFailed(slug, r.ok || r.status === 404); return; }
            articleLoading = false;
            currentArticle = r.article;
            view = 'article';
            paint();
          },
        });
      });
    }

    /**
     * The article did not open: the visitor is back in the list they came
     * from, told why. One that is `gone` (taken back since the list was
     * read) leaves the search's answers, and the list is read again.
     */
    function articleFailed(slug, gone) {
      articleLoading = false;
      pendingSlug = null;
      currentArticle = null;
      if (view === 'article') view = currentQuery.trim() ? 'results' : 'list';
      notice = gone ? 'kbArticleGone' : failedText(!!(deps.noChat && deps.noChat()));
      unread = gone ? '' : slug;
      if (gone) {
        var s = kbStore.get();
        kbStore.set({
          searchResults: (s.searchResults || []).filter(function (a) { return a.slug !== slug; }),
          loadedAt: 0,
        });
        askedAgain = true;
      }
      // The list itself still on its way: it is drawn when it is in.
      var first = !kbStore.get().loaded && !!kbEnsurePending;
      if (gone) ensure(function () { paint(); });
      if (!first) paint();
    }

    // The search's outcome, for a screen reader: the focus stays in the field
    // while the list under it changes. (A renderer whose results are a live
    // region themselves, or a notice above them, has said it.)
    var foundLast = null;
    kbStore.subscribe(function (s) {
      if (s.searchResults === foundLast) return;
      foundLast = s.searchResults;
      setTimeout(function () {
        if (s.searchResults !== foundLast || view !== 'results' || !rootEl || !helpShown() || rootEl.querySelector('[role="status"]')) return;
        var n = (foundLast || []).length;
        say(n ? t('kbFound').replace('{n}', localNumber(ctx, n)) : t(s.searchError ? 'kbSearchError' : 'kbZeroResults'));
      }, 0);
    });

    function render(body) {
      rootEl = body;
      // Re-paint with current view (preserves search query when toggling tabs).
      paint();
      ext('kbRender');
    }

    return {
      ensure: ensure,
      due: due,
      again: again,
      /** The visitor's language changed: the list, the results and the article that is open are read in it. */
      reread: function () {
        kbStore.set({ loadedAt: 0 });
        again();
        var slug = articleLoading ? pendingSlug : currentArticle && currentArticle.slug;
        if (currentQuery.trim() && view !== 'category') runSearch();
        openArticle(slug);
      },
      render: render,
      openArticle: openArticle,
      /**
       * P1 — real, generic back for the KB surface. Article -> the list the
       * visitor came from (search results when a query is active), list ->
       * `false` so the caller can fall back to leaving the KB view entirely.
       * Exposed so the shell's generic [data-view-back] delegation can drive
       * KB navigation without the presentation layer knowing KB internals.
       */
      goBack: function () {
        if (ext('kbBack')) return true;
        if (currentArticle) {
          currentArticle = null;
          view = currentQuery.trim() ? 'results' : 'list';
          paint();
          return true;
        }
        return false;
      },
      resetToList: function () { view = 'list'; currentArticle = null; articleLoading = false; pendingSlug = null; },
      // What runtime-ext.js builds on (renderer features).
      x: {
        get view() { return view; }, set view(v) { view = v; },
        get query() { return currentQuery; }, set query(v) { currentQuery = v; dropNotice(); },
        get article() { return currentArticle; }, set article(v) { currentArticle = v; },
        get loading() { return articleLoading; },
        paint: paint, vm: buildVm, bind: bindEvents, loadCategory: loadCategory,
      },
    };

  }

  // ════════════════════════════════════════════════════════════════════
  // Core — orchestrates everything inside the shadow root
  // ════════════════════════════════════════════════════════════════════
  __gs_runtime.init = function (config, shell) {
    // Debug flag resolution (any one enables verbose `[Widget Runtime]` logs):
    //   1) server-driven `config.debugMode` (admin → widget settings)
    //   2) per-tab override: `localStorage.setItem('gs:debug','1')`
    //   3) global override: `window.__gs_debug = true`
    // All three are read-only signals — no token/PII is ever logged.
    var lsDebug = false;
    try { lsDebug = (typeof localStorage !== 'undefined') && localStorage.getItem('gs:debug') === '1'; } catch (_) {}
    Util.debug = !!(config.debugMode || lsDebug || (typeof window !== 'undefined' && window.__gs_debug));
    Util.log('Runtime init (Shadow DOM, Phase 2)');
    try {
      if (config && config.callRuntimeUrl) {
        window.__gs_call_url = config.callRuntimeUrl;
        window.__gs_call_config = window.__gs_call_config || {};
        window.__gs_call_config.url = config.callRuntimeUrl;
      }
      // Pass 2 — vendor LiveKit SDK URL (hashed, self-hosted). Mirror it
      // onto the global so the runtime-call.js engine's strict loadSdk()
      // can find it whether the loader pre-set it or not.
      if (config && config.livekitSdkUrl && !window.__gs_call_sdk_url) {
        window.__gs_call_sdk_url = config.livekitSdkUrl;
      }
      // Visitor-side video quality preset surfaced via widget config so
      // workspace defaults reach the engine before the call starts.
      if (config && config.callDefaultVideoQuality && !window.__gs_call_video_quality) {
        window.__gs_call_video_quality = String(config.callDefaultVideoQuality);
      }
    } catch (_) { /* noop */ }

    var shadowRoot = (shell && shell.shadowRoot) || (shell && shell.shellEl && shell.shellEl.shadowRoot) || null;
    if (!shell || !shadowRoot) {
      Util.warn('FATAL: no shadowRoot provided by loader');
      return { isOpen: function(){ return false; }, open: function(){ return false; }, close: function(){ return false; }, toggle: function(){ return false; }, setUnread: function(){} };
    }

    // A template's platform logo ([data-wy-brand-logo], the "powered by"
    // credit of the International template) that cannot load becomes its
    // alt text — the platform's name. Error events do not bubble, so this
    // listens in the capture phase; no inline handler (host-page CSP safe).
    try {
      shadowRoot.addEventListener('error', function (e) {
        var img = e && e.target;
        if (!img || !img.hasAttribute || !img.hasAttribute('data-wy-brand-logo')) return;
        var name = document.createTextNode(' ' + (img.getAttribute('alt') || ''));
        if (img.parentNode) img.parentNode.replaceChild(name, img);
      }, true);
    } catch (_) { /* noop */ }
    // The built-in name is no name (aiOwnName): nothing labels the AI with
    // it. The AI's face never comes from a name: without a logo of its own
    // it wears the workspace's storefront (t1, t2; its sparkle badge stays),
    // never a letter (owner, 2026-10-24).
    if (config.aiAgent && config.aiAgent.agentName && !aiOwnName('ai', config.aiAgent.agentName)) {
      config.aiAgent.agentName = null;
    }

     // Honor the workspace's "Widget Language" setting. When set to a
     // specific locale (fa/en/tr) it overrides the workspace default
     // locale that drives the rest of the platform. 'auto' falls back
     // to the workspace locale (which itself falls back to the visitor
     // browser language during signup).
     var resolvedLocale = (function () {
       var wl = config.widgetLanguage;
       if (typeof wl === 'string' && wl && wl !== 'auto') return wl;
       return config.locale || 'en';
     })();
     var ctx = {
       config: config,
       apiBase: config._apiBase || config.apiBase || '',
       assetBase: config._assetBase || config.assetBase || '',
       workspaceId: config.workspaceId || '',
       sessionToken: config._sessionToken || '',
       locale: resolvedLocale,
       primaryColor: config.primaryColor || '#3B82F6',
       shell: shell,
       // Realtime drivers (runtime-rt-centrifugo.js, runtime-rt-supabase.js)
       // call ctx._log(...) for their own connect/subscribe diagnostics.
       // Route it through the same gated Util.log so those call sites are
       // live (useful with debug on) but silent by default, like every
       // other module.
       _log: Util.log,
     };

    // Mount the active presentation template BEFORE anything renders.
    // A missing renderer is fatal: Core has no markup of its own.
    Presentation = resolvePresentation(ctx, function (key) { return I18n.t(ctx.locale, key); });
    // The visitor may choose the language: the instance can be changed under
    // the surfaces (pickLanguage below). Otherwise it is the renderer's own.
    var langOptions = config.language && Array.isArray(config.language.options) && config.modules && config.modules.lang ? config.language.options : null;
    var langSwitch = Presentation && langOptions && switchable(Presentation);
    if (langSwitch) Presentation = langSwitch.face;
    if (!Presentation) {
      Util.warn('FATAL: no presentation template registered');
      return { isOpen: function(){ return false; }, open: function(){ return false; }, close: function(){ return false; }, toggle: function(){ return false; }, setUnread: function(){} };
    }
    // A renderer with features waits for runtime-ext.js (mounted below); a
    // module of an earlier instance is never this one's.
    var extWait = !!Presentation.features;
    var extHeld;
    Ext = null;
    extCalls = extWait ? [] : null;

    // ─── Token manager (Task 2): proactive refresh + reactive 401/403 retry.
    // Wraps every authenticated widget request. ctx.sessionToken stays as a
    // *snapshot* for backward compatibility, but ctx.fetchWith is the real
    // path used by all new code and by the chat/kb modules below.
    var tokenMgr = createTokenManager(ctx.sessionToken, ctx.apiBase);
    tokenMgr.onChange(function (t) { ctx.sessionToken = t; });
    ctx.fetchWith = tokenMgr.fetchWith;
    ctx.getToken = tokenMgr.get;
    ctx.tokenManager = tokenMgr;
    // Canonical session recovery entry point for every other layer
    // (realtime driver, wake handler). Single-flight all the way down to
    // the shared session manager on window.__gs_token.
    ctx.recoverSession = function () { return tokenMgr.recover(); };

    // ─── Authenticated media loader (shared: chatUI's inline attachments +
    // this closure's lightbox both need it) ───────────────────────────
    // GET /api/widget/attachments/:id requires the X-Widget-Token header
    // (the widget's only auth mechanism for that route) — something a plain
    // <img>/<audio> src= or <a href=> navigation can never send. So inline
    // media and downloads fetch the bytes via ctx.fetchWith (which attaches
    // the header) and hand back a blob: URL instead. Cached per attachment
    // id for the runtime instance's lifetime so re-renders don't re-fetch.
    var __mediaBlobCache = {};
    ctx.loadAuthedMediaBlobUrl = function (id) {
      if (!id) return Promise.resolve(null);
      if (__mediaBlobCache[id]) return __mediaBlobCache[id];
      var url = (ctx.config.apiBase || ctx.apiBase || '') + '/api/widget/attachments/' + encodeURIComponent(id);
      // The body is read by the template's Core (`media`, its progress) when it asks to.
      var p = ctx.fetchWith(url, { method: 'GET' })
        .then(function (r) { if (!r.ok) throw new Error('attachment_fetch_failed'); return ext('media', r, id) || r.blob(); })
        .then(function (blob) { return URL.createObjectURL(blob); })
        .catch(function () { delete __mediaBlobCache[id]; return null; });
      __mediaBlobCache[id] = p;
      return p;
    };

    // ─── Shared token bus integration ─────────────────────────────────
    // Bridge runtime tokenManager ↔ window.__gs_token (set up by loader).
    // After this:
    //   - any refresh by the runtime is published to the bus, so the
    //     loader's heartbeat picks it up on the very next ping;
    //   - any refresh done by the loader's heartbeat is mirrored into
    //     the runtime tokenManager so /api/realtime/connect and
    //     /api/realtime/subscribe never go out with a stale token.
    // This eliminates the "stale token snapshot" reconnect-churn loop.
    try {
      if (window.__gs_token) {
        // Publish current token so any subscriber that came up before
        // the runtime mounted gets the freshest value.
        if (ctx.sessionToken) window.__gs_token.set(ctx.sessionToken);
        // Mirror runtime refreshes → bus.
        tokenMgr.onChange(function (t) {
          try { window.__gs_token.set(t); } catch (_) {}
        });
        // Mirror bus updates → runtime ctx.sessionToken so the realtime
        // driver (which reads ctx.sessionToken at call time) always sees
        // the latest value, even if the loader-side refresh fired first.
        window.__gs_token.onChange(function (t) {
          if (!t) return;
          if (tokenMgr && tokenMgr.adopt) tokenMgr.adopt(t);
          if (t !== ctx.sessionToken) ctx.sessionToken = t;
        });
      }
    } catch (_) { /* bus optional */ }


    // Tear down the token manager when the panel is unloaded by the host
    // page (SPA route swap). Prevents orphaned refresh timers.
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('pagehide', function () { try { tokenMgr.destroy(); } catch (_) {} }, { once: true });
    }

    // ─── Visibility / wake-up recovery ───────────────────────────────
    // When the user returns to a tab that was backgrounded for a long
    // time, the realtime socket has often been killed by the browser or
    // the OS, and the proactive token refresh may have hit its failure
    // ceiling and disabled itself. Without an explicit recovery hook
    // the widget would sit on "Connecting…" until full reload.
    //
    // On every visibility/pageshow transition back to foreground we:
    //   1) revive the token manager (resets failure counter, kicks a
    //      fresh /session/refresh round-trip — the HttpOnly `dvsid`
    //      cookie is still valid as long as the user has any session),
    //   2) ask the transport to reconnect from scratch — which will
    //      re-resolve the realtime vendor and re-open the socket with
    //      a fresh token.
    if (typeof document !== 'undefined' && document.addEventListener) {
      var __wakeInflight = false;
      // States during which a wake-triggered reconnect MUST NOT run.
      // The widget is already mid-handshake — forcing a reconnect at
      // this moment yanks the in-flight subscribe and produces the
      // observed "subscribing → reconnecting (driver:dropped)" loop.
      var WAKE_BLOCK = {
        bootstrapping: 1,
        restoring_session: 1,
        connecting: 1,
        subscribing: 1,
      };
      // States from which a wake recovery is actually meaningful.
      // Anything outside this set means the transport is either healthy
      // (no need to recover) or already mid-flight (do not interrupt).
      //
      // IMPORTANT: 'connected' is NOT in this set. A healthy active
      // connection must NEVER be yanked just because the tab regained
      // visibility — that produced the destructive
      //   connected → waking → reconnecting (driver:dropped)
      // loop in production. If the socket is actually dead the driver's
      // own ping/onclose path will detect it and trigger reconnect via
      // the proper channel; we don't need to second-guess it here.
      var WAKE_RECOVERABLE = {
        offline: 1,
        reconnecting: 1,
        unavailable: 1,
        failed: 1,
        auth_expired: 1,
        degraded: 1,
        idle: 1,        // never connected yet, allow first kick
      };
      var triggerWake = function (reason) {
        if (__wakeInflight) return;
        // ── Hard guard: never interrupt an in-flight bootstrap/connect/subscribe.
        var lcState = (ctx.lifecycle && ctx.lifecycle.get) ? ctx.lifecycle.get() : null;
        if (lcState && WAKE_BLOCK[lcState]) {
          Util.log('[wake] skipped — lifecycle busy (' + lcState + ', reason=' + reason + ')');
          return;
        }
        // ── Only recover from states we know are recoverable. Unknown
        //    states fall through to "no-op" rather than forcing a reset.
        if (lcState && !WAKE_RECOVERABLE[lcState]) {
          Util.log('[wake] skipped — lifecycle not recoverable (' + lcState + ', reason=' + reason + ')');
          return;
        }
        __wakeInflight = true;
        try {
          // FSM: enter 'waking' so banner/composer can distinguish wake
          // recovery from initial connect or transient outage.
          // If the transition is rejected (illegal), abort — do not
          // continue into reconnect, since that is exactly the bug we
          // are guarding against.
          var wakeOk = true;
          if (ctx.lifecycle && ctx.lifecycle.get() !== 'idle' && ctx.lifecycle.get() !== 'bootstrapping') {
            try {
              wakeOk = ctx.lifecycle.transition('waking', 'wake:' + reason) !== false;
            } catch (_) { wakeOk = false; }
          }
          if (!wakeOk) {
            Util.log('[wake] aborted — illegal transition from ' + lcState + ' (reason=' + reason + ')');
            return;
          }
          if (tokenMgr && tokenMgr.isDisabled && tokenMgr.isDisabled()) {
            try { tokenMgr.revive(); } catch (_) {}
          } else if (tokenMgr && tokenMgr.refresh) {
            // Even when not disabled, the token may be near expiry after a
            // long sleep. Fire-and-forget refresh; failure is handled
            // internally by the manager.
            try { tokenMgr.refresh().catch(function () {}); } catch (_) {}
          }
          if (ctx && ctx.transport && typeof ctx.transport.reconnect === 'function') {
            ctx.transport.reconnect();
          }
          Util.log('[wake] recovery triggered (' + reason + ')');
        } finally {
          // Debounce: ignore duplicate wake events for ~2s.
          setTimeout(function () { __wakeInflight = false; }, 2000);
        }
      };
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') triggerWake('visibilitychange');
      });
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('pageshow', function (e) {
          // pageshow with persisted=true means restored from BFCache —
          // a definitive signal that all sockets are dead. Plain pageshow
          // (persisted=false) fires on EVERY navigation including the
          // initial load; suppress it to avoid racing the bootstrap path.
          if (e && e.persisted) triggerWake('bfcache');
        });
        window.addEventListener('focus', function () {
          // focus is a weaker signal; only act if we know we're offline.
          try {
            var s = transportStore && transportStore.get && transportStore.get();
            if (s && (s.connectionState === 'offline' || s.connectionState === 'reconnecting')) {
              triggerWake('focus');
            }
          } catch (_) {}
        });
      }
    }

    var t = function (key) { return I18n.t(ctx.locale, key); };

    var chatEnabled = config.features && config.features.chat !== false;
    var kbEnabled = config.features && config.features.knowledgeBase;

    // ─── Phase 8C — Call channel state (read from effective policy) ───
    // Single source of truth: window.__gs_policy injected by handshakes.
    // No hardcoded defaults — when the policy is missing or call channels
    // are off the buttons are hidden so visitors see no broken UI.
    // ─── Pass 2 — In-panel call surface store ───
    // Drives the call view that lives INSIDE the widget panel Shadow DOM
    // (see renderCallSurface below). Replaces the legacy out-of-panel
    // popup that runtime-call.js used to mount on document.body. The
    // surface is open whenever phase !== 'idle'; while open the panel
    // hides tabs + composer and renders the call view full-bleed inside
    // the .body container.
    //
    // Phases:
    //   'idle'        — no call active.
    //   'connecting'  — engine.connect() in flight.
    //   'connected'   — at least one media track flowing.
    //   'reconnecting'— transient SDK reconnect.
    //   'failed'      — connect rejected; `error` carries { code, message }.
    //   'ended'       — engine disconnected normally; surface lingers
    //                   briefly so visitor sees "Call ended" before we
    //                   restore the previous view.
    var callSurfaceStore = createStore({
      phase: 'idle',
      invitationId: null,
      callId: null,
      channel: null,        // 'audio' | 'video'
      previousTab: 'chat',  // restored when the surface closes
      micEnabled: false,
      cameraEnabled: false,
      // MediaStreamTracks (live), and what the engine knows of the other
      // side: `peer` ('none' | 'in' | 'left'), `muted`, `cameraOff`.
      remote: { audio: null, video: null },
      localVideo: null,
      error: null,          // { code, message }
      connectedAt: 0,       // ms epoch — timer baseline
      endedDuration: 0,     // seconds — sticky after call ends
      cameras: [],          // [{ deviceId, label, facing }]
      // Whether this device actually has a front AND a back camera. The
      // engine decides (see computeCanSwitchCamera in runtime-call.js);
      // counting cameras is not the same question, and getting it wrong
      // put a dead "flip camera" button on every laptop with two webcams.
      canSwitchCamera: false,
      cameraFacing: '',     // 'user' | 'environment' | '' (unknown)
      switchingCamera: false,
      // Shrunk to a floating card so the visitor can read and write chat
      // messages while the call stays connected. Deliberately NOT part of
      // the render signature: minimizing is a class toggle on the same
      // markup, so the <video> element is never rebuilt mid-call.
      minimized: false,
    });

    // Wire engine events ONCE the global engine appears. The engine is
    // loaded asynchronously (runtime-call.js) — we set up subscriptions
    // lazily the first time we need them.
    var __engineSubscribed = false;
    function subscribeToEngineOnce() {
      if (__engineSubscribed) return;
      var engine = window.__gs_call && window.__gs_call.engine;
      if (!engine) return; // try again later when caller invokes us
      __engineSubscribed = true;
      engine.on('state', function (state) {
        var cur = callSurfaceStore.get();
        if (cur.phase === 'idle') return; // surface already closed
        if (state === 'connected') {
          var patch = { phase: 'connected' };
          if (!cur.connectedAt) patch.connectedAt = Date.now();
          callSurfaceStore.set(patch);
        }
        else if (state === 'reconnecting') callSurfaceStore.set({ phase: 'reconnecting' });
        else if (state === 'connecting') callSurfaceStore.set({ phase: 'connecting' });
        else if (state === 'failed') {
          // 'error' event already populated callSurfaceStore.error;
          // just flip the phase. Don't auto-close — visitor needs to see
          // the message and click Close.
          callSurfaceStore.set({ phase: 'failed' });
        } else if (state === 'disconnected') {
          if (cur.phase !== 'failed') {
            var dur = cur.connectedAt ? Math.max(0, Math.floor((Date.now() - cur.connectedAt) / 1000)) : 0;
            callSurfaceStore.set({ phase: 'ended', endedDuration: dur });
          }
          // Auto-close the surface a moment later so the visitor sees
          // "Call ended" briefly. Closing restores the previous tab.
          setTimeout(function () {
            var s = callSurfaceStore.get();
            if (s.phase === 'ended') closeCallSurface(false);
          }, 2400);
        }
      });
      engine.on('remote', function (tracks) {
        var cur = callSurfaceStore.get();
        var patch = { remote: tracks || { audio: null, video: null } };
        // The card has no room for words: an operator who leaves is told on
        // the whole surface, once.
        if (cur.phase === 'connected' && (cur.remote || {}).peer === 'in' && patch.remote.peer === 'left') patch.minimized = false;
        callSurfaceStore.set(patch);
      });
      engine.on('local', function (payload) {
        callSurfaceStore.set({ localVideo: (payload && payload.video) || null });
      });
      engine.on('micEnabled', function (v) { callSurfaceStore.set({ micEnabled: !!v }); });
      engine.on('cameraEnabled', function (v) { callSurfaceStore.set({ cameraEnabled: !!v }); });
      engine.on('cameras', function (info) {
        callSurfaceStore.set({
          cameras: (info && info.cameras) || [],
          canSwitchCamera: !!(info && info.canSwitch),
          cameraFacing: (info && info.facing) || '',
        });
      });
      engine.on('error', function (err) {
        // Normalize into a stable { code, message } shape for the UI.
        callSurfaceStore.set({ error: { code: (err && err.code) || 'livekit_connect_failed', message: (err && err.message) || 'Call failed.' } });
      });
    }

    function openCallSurface(opts) {
      var prev = shellStore.get().activeTab || 'chat';
      // Joining/connecting a call ends any incoming-call ringing UX.
      try { if (notify && notify.stopRingtone) notify.stopRingtone('call_surface_open'); } catch (_) {}
      callSurfaceStore.set({
        phase: 'connecting',
        invitationId: opts.invitationId || null,
        callId: opts.callId || null,
        channel: opts.channel || 'audio',
        previousTab: prev,
        error: null,
        remote: { audio: null, video: null },
        localVideo: null,
        micEnabled: false,
        cameraEnabled: false,
        connectedAt: 0,
        endedDuration: 0,
        cameras: [],
        canSwitchCamera: false,
        cameraFacing: '',
        minimized: false,
        switchingCamera: false,
      });
      if (callShare) callShare.begin(opts.invitationId, opts.share);
    }

    // Pass A — best-effort tell the server the visitor's call is over. We
    // never block the local teardown; idempotent server-side.
    // postCallInvitationAction is createChatUI's (this closure cannot see
    // it): it used to be called here by name, which threw a ReferenceError
    // the catch below swallowed, so a hang-up never reached the server.
    function endCallOnServer(snap) {
      try {
        if (!snap.invitationId || !chatUI || !chatUI.postCallInvitationAction) return;
        Util.log('[gs-call] visitor ending call', {
          call_session_id: snap.callId || null,
          invitation_id: snap.invitationId,
        });
        chatUI.postCallInvitationAction(snap.invitationId, 'end')
          .then(function (resp) {
            Util.log('[gs-call] visitor end endpoint success', {
              duration_seconds: resp && resp.duration_seconds,
              call_session_id: resp && resp.call_session_id,
            });
            // A failed call still on screen: told, so closing it has nothing to add.
            if (callSurfaceStore.get().invitationId === snap.invitationId) callSurfaceStore.set({ invitationId: null });
          })
          .catch(function (err) {
            Util.warn('[gs-call] visitor end endpoint failed', err && (err.message || err));
          });
      } catch (_) {}
    }

    // A joined call that could not connect is over (its invitation is used
    // up): the server hears it now, so the operator does not wait in a room
    // nobody comes to. The surface keeps the reason until the visitor closes it.
    function callFailed(invitationId, err) {
      Util.warn('[gs-call] connect failed:', err && err.message);
      var snap = callSurfaceStore.get();
      if (snap.phase === 'idle' || snap.invitationId !== invitationId) return;
      if (snap.phase !== 'failed') callSurfaceStore.set({ phase: 'failed', error: snap.error || { code: (err && err.code) || '' } });
      endCallOnServer(snap);
    }

    function closeCallSurface(manualHangup) {
      var prev = callSurfaceStore.get().previousTab || 'chat';
      var snap = callSurfaceStore.get();
      try { if (notify && notify.stopRingtone) notify.stopRingtone('call_surface_close'); } catch (_) {}
      // The server is told BEFORE we tear down LiveKit locally, so the
      // operator inbox sees a `call:ended` event with reason='visitor_ended'
      // and a duration. A failed call told it when it failed (callFailed);
      // its invitation is still here only when that did not get through.
      if (manualHangup || snap.phase === 'failed') endCallOnServer(snap);
      // Best-effort: ensure the engine is torn down. Idempotent.
      try {
        var engine = window.__gs_call && window.__gs_call.engine;
        if (engine) engine.disconnect();
      } catch (_) {}
      callSurfaceStore.set({
        phase: 'idle',
        invitationId: null,
        callId: null,
        channel: null,
        error: null,
        remote: { audio: null, video: null },
        localVideo: null,
        micEnabled: false,
        cameraEnabled: false,
        connectedAt: 0,
        endedDuration: 0,
        cameras: [],
        canSwitchCamera: false,
        cameraFacing: '',
        minimized: false,
        switchingCamera: false,
      });
      // Restore the previous tab + re-render so the chat view comes back.
      shellStore.set({ activeTab: prev });
    }

    // Pass A — handle a server-published `call:ended` envelope. Closes the
    // call surface immediately and returns to chat. The thread's line (who
    // ended it, how long it was) is the `call_ended` message the server stores
    // and publishes on the same channel.
    function handleServerCallEnded(payload) {
      try {
        try { if (notify && notify.stopRingtone) notify.stopRingtone('server_call_ended'); } catch (_) {}
        var snap = callSurfaceStore.get();
        var matchesActive = snap && snap.callId && payload &&
          (payload.call_session_id === snap.callId || payload.call_id === snap.callId);
        // A failed call stays until the visitor has read why (callFailed).
        if (snap && snap.phase !== 'idle' && snap.phase !== 'failed' && (matchesActive || !snap.callId)) {
          var prev = snap.previousTab || 'chat';
          try {
            var engine = window.__gs_call && window.__gs_call.engine;
            if (engine) engine.disconnect();
          } catch (_) {}
          callSurfaceStore.set({
            phase: 'idle', invitationId: null, callId: null, channel: null,
            error: null, remote: { audio: null, video: null }, localVideo: null,
            micEnabled: false, cameraEnabled: false,
          });
          shellStore.set({ activeTab: prev });
        }
      } catch (_) {}
    }
    // Expose so the realtime drivers (centrifugo/supabase) can dispatch
    // without importing this scope. Idempotent guard.
    if (!window.__gs_call) window.__gs_call = {};
    window.__gs_call.ended = handleServerCallEnded;

    // Map a canonical engine error code → translated message. A code with
    // no sentence of its own reads the generic one, never the engine's raw
    // (English) message.
    function callErrorMessage(err) {
      if (!err) return t('csErrUnknown') || 'Something went wrong.';
      var code = err.code || '';
      var map = {
        sdk_url_missing: 'csErrSdkMissing',
        sdk_load_failed: 'csErrSdkLoad',
        livekit_connect_failed: 'csErrConnect',
        token_mint_failed: 'csErrTokenMint',
        provider_not_ready: 'csErrProviderNotReady',
        turn_missing: 'csErrTurnMissing',
        permission_denied_microphone: 'csErrPermMic',
        permission_denied_camera: 'csErrPermCam',
        invitation_expired: 'csErrInvitationExpired',
        invitation_already_joined: 'csErrInvitationJoined',
        invitation_access_denied: 'csErrAccessDenied',
        origin_denied: 'csErrOriginDenied',
      };
      var key = map[code];
      var msg = key ? t(key) : '';
      return msg || t('csErrUnknown') || 'Something went wrong.';
    }

    // The call's time, in the digits the thread's line about it has.
    function csFormatDuration(sec) {
      return callDurationLabel(ctx.locale, Math.max(0, Math.floor(sec || 0)));
    }

    // A chat's call lives in this page: leaving it ends the call, so while
    // one is joined (and only then) the browser asks first.
    function askBeforeLeaving(ev) {
      ev.preventDefault();
      ev.returnValue = true; // what browsers before 2023 read
    }
    callSurfaceStore.subscribe(function () {
      var joined = /^(connecting|connected|reconnecting)$/.test(callSurfaceStore.get().phase);
      window[joined ? 'addEventListener' : 'removeEventListener']('beforeunload', askBeforeLeaving);
    });

    // Inline SVG icon set — Shadow-DOM safe, no external font dependency.
    var GS_ICON = {
      micOn: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>',
      micOff: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>',
      camOn: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>',
      camOff: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 16v1a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2m5.66 0H14a2 2 0 0 1 2 2v3.34l1 1L23 7v10"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
      switchCam: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>',
      hangup: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91" transform="rotate(135 12 12)"/></svg>',
      phone: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.37 1.9.72 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.35 1.85.59 2.81.72A2 2 0 0 1 22 16.92z"/></svg>',
      back: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>',
      // Arrows pointing inward: shrink the call to a card. Mirrored by the
      // expand glyph below, which points outward.
      minimize: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v5H4"/><path d="M15 20v-5h5"/><path d="M9 9L3 3"/><path d="M15 15l6 6"/></svg>',
      expand: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5"/><path d="M20 15v5h-5"/><path d="M4 4l6 6"/><path d="M20 20l-6-6"/></svg>',
      // Showing a screen, in the chat's menu.
      screen: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
    };

    /**
     * Render the in-panel call surface. Owns the .body container while
     * a call is active. Mounts <audio>/<video> elements directly inside
     * the widget Shadow DOM and binds their srcObject to the live
     * MediaStreamTracks the engine emits via callSurfaceStore.
     *
     * Layouts:
     *   - Video call: remote video full-bleed, polished local PiP, control
     *     bar with mic/cam/switch/hangup. Camera-off shows a tile, the
     *     other side's their face (a silhouette), never a frozen frame.
     *   - Audio call: dedicated voice screen — avatar orb, animated
     *     equalizer, live timer, mic + speaker(future) + hangup. No
     *     <video> element so there is no black rectangle.
     */
    /**
     * Panel-level overlay host. The call NEVER renders into `.body`.
     * Resolved lazily and cached: this block is defined above the point
     * where `panel` itself is built.
     */
    var callHostEl = null;
    function callHost() {
      if (!callHostEl && typeof panel !== 'undefined' && panel) {
        callHostEl = panel.querySelector('[data-call-host]');
      }
      return callHostEl;
    }

    /**
     * Shrink the call to a floating card, or bring it back full-bleed.
     *
     * The DOM does not change: only classes move, so the <video> element
     * keeps the same MediaStreamTrack attached and playback never restarts.
     * renderBody() reacts to the same flag to give the composer and the
     * tabs back, which is the entire point — a minimized call is one the
     * visitor can keep chatting through.
     */
    function setCallMinimized(next) {
      var cur = callSurfaceStore.get();
      if (cur.phase === 'idle' || !!cur.minimized === !!next) return;
      callSurfaceStore.set({ minimized: !!next });
    }

    /**
     * Mount / unmount the call overlay and keep its size class in sync.
     * Separate from renderBody() precisely so that the chat view underneath
     * survives an incoming call untouched.
     */
    function renderCallHost() {
      var host = callHost();
      if (!host) return;
      var cs = callSurfaceStore.get();
      if (cs.phase === 'idle') {
        host.hidden = true;
        host.classList.remove('is-mini');
        host.innerHTML = '';
        if (callShare) callShare.sync();
        return;
      }
      host.hidden = false;
      host.classList.toggle('is-mini', !!cs.minimized);
      renderCallSurface(host, cs);
      if (callShare) callShare.sync();
    }

    function renderCallSurface(container, s) {
      if (!container) return;
      var phase = s.phase;
      var isVideo = s.channel === 'video';
      var hasRemoteVideo = !!(s.remote && s.remote.video);
      // Not "more than one camera" — "a front and a back camera". A laptop
      // with a second webcam has nothing to flip to.
      var canSwitchCam = isVideo && s.canSwitchCamera === true;
      // Build a skeleton signature — only rebuild innerHTML when the
      // structural shape changes. Live data (timer, srcObject) updates
      // in place to avoid tearing down <video> mid-playback.
      var sig = [
        phase, isVideo ? 'v' : 'a',
        s.micEnabled ? '1' : '0',
        s.cameraEnabled ? '1' : '0',
        canSwitchCam ? 'm' : 's',
      ].join('|');
      var existing = container.querySelector('[data-call-surface]');
      var sigChanged = !existing || existing.getAttribute('data-call-sig') !== sig;

      if (!sigChanged) {
        bindCallTracks(container, s);
        updateCallSurfaceLive(container, s);
        return;
      }

      var html = '';
      if (isVideo) {
        html += '<div class="gs-call-surface gs-call-video" data-call-surface data-phase="' + phase + '" data-call-sig="' + Util.escapeHtml(sig) + '" data-channel="video">';
        html += '  <div class="gs-call-stage" data-call-stage>';
        html += '    <video class="gs-call-remote-video" data-call-remote-video data-call-video-role="visitor-remote" autoplay playsinline style="scale:1;rotate:0deg"></video>';
        html += '    <audio data-call-remote-audio autoplay></audio>';
        // Remote placeholder (no remote video yet)
        html += '    <div class="gs-call-stage-placeholder" data-call-remote-placeholder' + (hasRemoteVideo ? ' hidden' : '') + '>';
        html += '      <div class="gs-call-stage-orb" data-call-orb aria-hidden="true"></div>';
        html += '      <div class="gs-call-stage-msg" data-call-remote-msg></div>';
        html += '    </div>';
        // Top bar — status + live timer
        html += '    <div class="gs-call-topbar">';
        html += '      <span class="gs-call-topbar-dot" data-call-phase-dot></span>';
        html += '      <span class="gs-call-topbar-status" data-call-status></span>';
        html += '      <span class="gs-call-topbar-timer" data-call-timer>00:00</span>';
        html += renderSizeButton();
        html += '    </div>';
        // Local PiP
        html += '    <div class="gs-call-pip" data-call-local-pip>';
        html += '      <video class="gs-call-local-video" data-call-local-video data-call-video-role="visitor-local" data-orientation-correction="scaleX(-1)" autoplay playsinline muted style="transform:scaleX(-1);scale:1;rotate:0deg"' + (s.cameraEnabled ? '' : ' hidden') + '></video>';
        html += '      <div class="gs-call-pip-off"' + (s.cameraEnabled ? ' hidden' : '') + ' aria-hidden="true">' + GS_ICON.camOff + '</div>';
        html += '    </div>';
        if (isCallOrientationDebugEnabled()) {
          html += '    <div class="gs-call-orientation-debug"><strong>REAL ORIENTATION TEST</strong><span class="left">LEFT</span><span class="right">RIGHT</span><small>visitor</small></div>';
        }
        html += '  </div>';
        // Control bar
        html += '  <div class="gs-call-controls" data-call-controls>';
        if (phase === 'failed' || phase === 'ended') {
          html += renderTerminalControls(s);
        } else {
          html += renderControlButton('mic', s.micEnabled ? GS_ICON.micOn : GS_ICON.micOff, s.micEnabled ? 'csMicMute' : 'csMicUnmute', !s.micEnabled);
          html += renderControlButton('cam', s.cameraEnabled ? GS_ICON.camOn : GS_ICON.camOff, s.cameraEnabled ? 'csCamOff' : 'csCamOn', !s.cameraEnabled);
          if (canSwitchCam) {
            html += renderControlButton('switch-cam', GS_ICON.switchCam, 'csSwitchCamera', false);
          }
          html += '<button type="button" class="gs-call-btn gs-call-btn-hangup" data-call-action="hangup" aria-label="' + Util.escapeHtml(t('csHangup') || 'End call') + '">' + GS_ICON.hangup + '</button>';
        }
        html += '  </div>';
        html += '</div>';
      } else {
        // Audio-only voice call screen
        html += '<div class="gs-call-surface gs-call-audio" data-call-surface data-phase="' + phase + '" data-call-sig="' + Util.escapeHtml(sig) + '" data-channel="audio">';
        html += '  <audio data-call-remote-audio autoplay></audio>';
        html += '  <div class="gs-call-corner">' + renderSizeButton() + '</div>';
        html += '  <div class="gs-call-voice-stage">';
        html += '    <div class="gs-call-voice-orb" aria-hidden="true">';
        html += '      <span class="gs-call-voice-pulse"></span>';
        html += '      <span class="gs-call-voice-icon">' + GS_ICON.phone + '</span>';
        html += '    </div>';
        html += '    <div class="gs-call-voice-status" data-call-status></div>';
        html += '    <div class="gs-call-voice-timer" data-call-timer>00:00</div>';
        html += '    <div class="gs-call-eq" aria-hidden="true">';
        for (var bi = 0; bi < 7; bi++) {
          html += '<span class="gs-call-eq-bar" style="animation-delay:' + (bi * 80) + 'ms"></span>';
        }
        html += '    </div>';
        html += '  </div>';
        html += '  <div class="gs-call-controls" data-call-controls>';
        if (phase === 'failed' || phase === 'ended') {
          html += renderTerminalControls(s);
        } else {
          html += renderControlButton('mic', s.micEnabled ? GS_ICON.micOn : GS_ICON.micOff, s.micEnabled ? 'csMicMute' : 'csMicUnmute', !s.micEnabled);
          html += '<button type="button" class="gs-call-btn gs-call-btn-hangup" data-call-action="hangup" aria-label="' + Util.escapeHtml(t('csHangup') || 'End call') + '">' + GS_ICON.hangup + '</button>';
        }
        html += '  </div>';
        html += '</div>';
      }
      container.innerHTML = html;
      bindCallTracks(container, s);
      updateCallSurfaceLive(container, s);

      var surfaceEl = container.querySelector('[data-call-surface]');
      if (surfaceEl) {
        surfaceEl.addEventListener('click', function (ev) {
          var target = ev.target;
          if (!target || !target.closest) return;
          if (target.closest('[data-call-size]')) {
            setCallMinimized(!callSurfaceStore.get().minimized);
            return;
          }
          if (target.closest('[data-gs-share] button')) return; // a shown screen's own (runtime-share.js)
          var btn = target.closest('[data-call-action]');
          // On the card, anywhere that is not a control takes the visitor
          // back into the call — a 168px target beats a 22px one.
          if (!btn && callSurfaceStore.get().minimized) {
            setCallMinimized(false);
            return;
          }
          if (!btn) return;
          var action = btn.getAttribute('data-call-action');
          var engine = window.__gs_call && window.__gs_call.engine;
          if (action === 'mic' && engine) { engine.toggleMic(); }
          else if (action === 'cam' && engine) { engine.toggleCamera(); }
          else if (action === 'switch-cam' && engine && typeof engine.switchCamera === 'function') {
            btn.setAttribute('disabled', 'disabled');
            engine.switchCamera().then(function () {
              try { btn.removeAttribute('disabled'); } catch (_) {}
            }, function () { try { btn.removeAttribute('disabled'); } catch (_) {} });
          }
          else if (action === 'hangup') { closeCallSurface(true); }
          else if (action === 'close') { closeCallSurface(false); }
        });
      }
    }

    /**
     * Shrink the call to a card, or bring it back. Rendered outside the
     * control bar so it survives the terminal phases, and kept out of the
     * render signature (see renderCallSurface) — switching size is a class
     * toggle on live markup, never a rebuild.
     */
    function renderSizeButton() {
      var mini = callSurfaceStore.get().minimized;
      var label = mini ? (t('csExpand') || 'Expand') : (t('csMinimize') || 'Minimize');
      return '<button type="button" class="gs-call-size" data-call-size aria-label="'
        + Util.escapeHtml(label) + '" title="' + Util.escapeHtml(label) + '">'
        + '<span class="gs-call-size-ico gs-call-size-min">' + GS_ICON.minimize + '</span>'
        + '<span class="gs-call-size-ico gs-call-size-max">' + GS_ICON.expand + '</span>'
        + '</button>';
    }

    function renderControlButton(action, icon, labelKey, isOff) {
      var label = t(labelKey) || labelKey;
      return '<button type="button" class="gs-call-btn gs-call-btn-toggle' + (isOff ? ' off' : '') + '" data-call-action="' + Util.escapeHtml(action) + '" aria-label="' + Util.escapeHtml(label) + '" title="' + Util.escapeHtml(label) + '">' + icon + '</button>';
    }

    function renderTerminalControls(s) {
      var dur = (s.endedDuration || (s.connectedAt ? Math.floor((Date.now() - s.connectedAt) / 1000) : 0));
      var label = (t('csCallEnded') || 'Call ended') + (dur > 0 ? ' · ' + (t('csDuration') || 'Duration') + ' ' + csFormatDuration(dur) : '');
      var html = '<div class="gs-call-terminal-card">';
      html += '<span class="gs-call-terminal-label">' + Util.escapeHtml(label) + '</span>';
      html += '<button type="button" class="gs-call-btn-back" data-call-action="close" aria-label="' + Util.escapeHtml(t('csBackToChat') || 'Back to chat') + '">' + GS_ICON.back + '<span>' + Util.escapeHtml(t('csBackToChat') || 'Back to chat') + '</span></button>';
      html += '</div>';
      return html;
    }

    /** The status line; connected, what the visitor should know of the operator comes first. */
    function callStatusText(s) {
      var remote = s.remote || {};
      if (s.phase === 'failed') return callErrorMessage(s.error);
      var key = s.phase === 'connecting' ? 'csConnecting'
        : s.phase === 'reconnecting' ? 'csReconnecting'
        : s.phase === 'ended' ? 'csEnded'
        : s.phase !== 'connected' ? ''
        : remote.peer === 'left' ? 'csPeerLeft'
        : remote.muted ? 'csPeerMuted'
        : s.channel === 'video' ? 'csVideoCall' : 'csAudioCall';
      return key ? (t(key) || key) : '';
    }

    /** Their face without a photo: the platform's silhouette (runtime.css's --wy-person). */
    var PERSON_FACE = '<span style="width:62%;height:62%;background:currentColor;-webkit-mask:var(--wy-person) center/contain no-repeat;mask:var(--wy-person) center/contain no-repeat"></span>';

    /** Writes `html` into `el` only when it is not what `key` last wrote there. */
    function paintOnce(el, key, html) {
      if (!el || el.__gsPainted === key) return;
      el.__gsPainted = key;
      el.innerHTML = html;
    }

    /**
     * Update only the dynamic bits inside an already-rendered surface:
     * status text, live timer, local PiP visibility, remote placeholder.
     * Avoids destroying the <video> element while a call is alive.
     */
    function updateCallSurfaceLive(container, s) {
      try {
        // The size control is deliberately outside the render signature, so
        // its label is refreshed here rather than by a rebuild.
        var sizeBtn = container.querySelector('[data-call-size]');
        if (sizeBtn) {
          var sizeLabel = s.minimized ? (t('csExpand') || 'Expand') : (t('csMinimize') || 'Minimize');
          sizeBtn.setAttribute('aria-label', sizeLabel);
          sizeBtn.setAttribute('title', sizeLabel);
        }
        var remote = s.remote || {};
        var live = s.phase === 'connected';
        var quiet = live && (remote.muted || remote.peer === 'left');
        var statusText = callStatusText(s);
        var mark = live && remote.muted && remote.peer !== 'left'
          ? '<span data-call-peer-muted aria-hidden="true" style="display:inline-block;vertical-align:-2px;margin-inline-end:5px">' + GS_ICON.micOff.replace(/"20"/g, '"14"') + '</span>' : '';
        paintOnce(container.querySelector('[data-call-status]'), statusText, mark + Util.escapeHtml(statusText));
        // No sound to draw while the other side sends none.
        var eqEl = container.querySelector('.gs-call-eq');
        if (eqEl) eqEl.style.visibility = quiet ? 'hidden' : '';
        var timerEl = container.querySelector('[data-call-timer]');
        if (timerEl) {
          var dur = 0;
          if (s.phase === 'connected' || s.phase === 'reconnecting') {
            if (s.connectedAt) dur = Math.floor((Date.now() - s.connectedAt) / 1000);
          } else if (s.phase === 'ended') {
            dur = s.endedDuration || 0;
          }
          timerEl.textContent = csFormatDuration(dur);
          timerEl.style.visibility = (dur > 0 || s.phase === 'connected' || s.phase === 'reconnecting') ? 'visible' : 'hidden';
        }
        // Camera-off tile vs. local video visibility
        var pipVid = container.querySelector('[data-call-local-video]');
        var pipOff = container.querySelector('.gs-call-pip-off');
        if (pipVid) {
          if (s.cameraEnabled) pipVid.removeAttribute('hidden');
          else pipVid.setAttribute('hidden', 'hidden');
        }
        if (pipOff) {
          if (s.cameraEnabled) pipOff.setAttribute('hidden', 'hidden');
          else pipOff.removeAttribute('hidden');
        }
        // Remote placeholder vs. live video
        var rmEl = container.querySelector('[data-call-remote-placeholder]');
        var hasRemote = !!(s.remote && s.remote.video);
        if (rmEl) {
          if (hasRemote) rmEl.setAttribute('hidden', 'hidden');
          else rmEl.removeAttribute('hidden');
          var rmMsg = container.querySelector('[data-call-remote-msg]');
          var face = live && remote.peer === 'in' && !!remote.cameraOff;
          var msg = t(!live ? 'csConnecting' : face ? 'csPeerCamOff' : remote.peer === 'left' ? 'csPeerLeft' : 'csWaitingPeer') || '';
          paintOnce(container.querySelector('[data-call-orb]'), face ? 'face' : 'phone', face ? PERSON_FACE : GS_ICON.phone);
          if (rmMsg && rmMsg.textContent !== msg) rmMsg.textContent = msg;
        }
      } catch (_) { /* noop */ }
    }

    // 1Hz timer ticker — re-renders the surface only when the call is
    // active so the visible mm:ss advances. Defensive: only queues a
    // re-render if the body is actually showing the call surface.
    setInterval(function () {
      try {
        var s = callSurfaceStore.get();
        if (s && s.phase !== 'idle') {
          // Only the live bits move (updateCallSurfaceLive). The surface is
          // in the panel-level call host, a sibling of `.body` (renderCallHost),
          // so it is looked up there: looked up in `.body`, it was never found
          // and the timer stood still between store changes.
          var h = callHost();
          var surf = h && h.querySelector && h.querySelector('[data-call-surface]');
          if (surf) updateCallSurfaceLive(surf, s);
          if (callShare) callShare.watch();
        }
      } catch (_) {}
    }, 1000);

    // Track binding helper — re-attaches MediaStreamTracks to <video> /
    // <audio> elements without rebuilding them. We track the bound track
    // id per element so we only swap srcObject when the underlying track
    // changes (or when the track id is the same but the element has
    // stalled — a sign of a simulcast layer switch the SDK didn't
    // surface as TrackUnsubscribed).
    function bindCallTracks(container, s) {
      try {
        var aEl = container.querySelector('[data-call-remote-audio]');
        if (aEl) bindTrack(aEl, s.remote && s.remote.audio, s.remote && s.remote.audioTrack, 'remote-audio');
        var rvEl = container.querySelector('[data-call-remote-video]');
        if (rvEl) bindTrack(rvEl, s.remote && s.remote.video, s.remote && s.remote.videoTrack, 'remote-video');
        var lvEl = container.querySelector('[data-call-local-video]');
        if (lvEl) {
          bindTrack(lvEl, s.localVideo, null, 'local-video');
          // Only the visitor's own front camera is a mirror. Their back
          // camera, and the operator's picture always, are drawn as they
          // are: what is held up to them can be read.
          lvEl.style.transform = s.cameraFacing === 'environment' ? '' : 'scaleX(-1)';
        }
      } catch (_) { /* noop */ }
    }
    function isCallOrientationDebugEnabled() {
      try {
        return /(?:^|[?&])callOrientationDebug=1(?:&|$)/.test(window.location.search || '') ||
          window.localStorage.getItem('call_orientation_debug') === '1';
      } catch (_) { return false; }
    }
    function logCallVideoOrientation(el) {
      try {
        var dataAttrs = {};
        for (var i = 0; i < el.attributes.length; i++) {
          var attr = el.attributes[i];
          if (attr.name.indexOf('data-') === 0) dataAttrs[attr.name] = attr.value || 'true';
        }
        var cs = window.getComputedStyle(el);
        Util.log('[call-ui] video orientation', {
          role: el.getAttribute('data-call-video-role') || 'visitor-video',
          computedTransform: cs.transform,
          inlineTransform: el.style.transform || '',
          className: el.className,
          dataAttrs: dataAttrs,
        });
      } catch (_) { /* diagnostic only */ }
    }
    function getCallVideoOrientation(el) {
      if (!el) return null;
      var w = el.videoWidth || 0;
      var h = el.videoHeight || 0;
      if (!w || !h) return null;
      if (h > w * 1.05) return 'portrait';
      if (w > h * 1.05) return 'landscape';
      return 'square';
    }
    function applyCallVideoOrientation(el, role) {
      if (!el) return null;
      var orientation = getCallVideoOrientation(el);
      if (!orientation) return null;
      var classes = ['gs-call-video--portrait', 'gs-call-video--landscape', 'gs-call-video--square'];
      classes.forEach(function (c) { el.classList.remove(c); });
      el.classList.add('gs-call-video--' + orientation);
      // Local PiP video lives inside .gs-call-pip; remote video lives
      // inside [data-call-stage]. Propagate the orientation class to the
      // nearest meaningful wrapper so CSS can react.
      var stage = el.closest('.gs-call-pip, [data-call-stage], [data-call-surface]');
      if (stage) {
        classes.forEach(function (c) { stage.classList.remove(c); });
        stage.classList.add('gs-call-video--' + orientation);
        stage.setAttribute('data-video-orientation', orientation);
      }
      Util.log('[call-ui] video dimensions', {
        role: role,
        videoWidth: el.videoWidth,
        videoHeight: el.videoHeight,
        orientation: orientation,
      });
      Util.log('[call-ui] orientation class applied', {
        role: role,
        orientation: orientation,
        cls: 'gs-call-video--' + orientation,
      });
      return orientation;
    }
    function bindTrack(el, track, lkTrack, role) {
      if (el && el.tagName === 'VIDEO') {
        try { el.style.scale = '1'; } catch (_) {}
        try { el.style.rotate = '0deg'; } catch (_) {}
        logCallVideoOrientation(el);
        applyCallVideoOrientation(el, role);
      }
      var prevId = el.__gsBoundTrackId || '';
      var prevAttachedLkTrack = el.__gsAttachedLkTrack || null;
      // No track? Detach and clear.
      if (!track && !lkTrack) {
        if (prevAttachedLkTrack && typeof prevAttachedLkTrack.detach === 'function') {
          try { prevAttachedLkTrack.detach(el); } catch (_) {}
        }
        if (prevId) {
          try { el.srcObject = null; } catch (_) {}
        }
        el.__gsBoundTrackId = '';
        el.__gsAttachedLkTrack = null;
        return;
      }
      // Attach video media event listeners once for diagnostics.
      if (el.tagName === 'VIDEO' && !el.__gsCallEventsBound) {
        el.__gsCallEventsBound = true;
        var roleTag = role || 'video';
        ['loadedmetadata', 'playing', 'waiting', 'stalled', 'error', 'resize'].forEach(function (evt) {
          el.addEventListener(evt, function () {
            Util.log('[gs-call-ui] remote video event', {
              role: roleTag,
              event: evt,
              width: el.videoWidth,
              height: el.videoHeight,
              readyState: el.readyState,
              paused: el.paused,
            });
            if (evt === 'loadedmetadata' || evt === 'resize' || evt === 'playing') {
              try { applyCallVideoOrientation(el, roleTag); } catch (_) {}
            }
          });
        });
      }
      // Prefer LiveKit RemoteTrack.attach() — mirrors the operator-side
      // flow that proved stable. attach() handles srcObject creation and
      // re-attachment across simulcast layer changes for us.
      var newTrackId = (track && track.id) || (lkTrack && lkTrack.sid) || '';
      if (lkTrack && typeof lkTrack.attach === 'function') {
        if (prevAttachedLkTrack !== lkTrack) {
          Util.log('[gs-call-ui] bind remote video start', { role: role, via: 'lk-attach', sid: lkTrack.sid });
          if (prevAttachedLkTrack && typeof prevAttachedLkTrack.detach === 'function') {
            try { prevAttachedLkTrack.detach(el); } catch (_) {}
          }
          try {
            lkTrack.attach(el);
            el.__gsAttachedLkTrack = lkTrack;
            el.__gsBoundTrackId = newTrackId;
            Util.log('[gs-call-ui] bind remote video success', {
              role: role,
              width: el.videoWidth,
              height: el.videoHeight,
              readyState: el.readyState,
            });
          } catch (e) {
            Util.warn('[gs-call-ui] lk attach failed; fallback to srcObject', e && e.message);
            if (track) {
              try { el.srcObject = new MediaStream([track]); el.__gsBoundTrackId = track.id; } catch (_) {}
            }
          }
        }
      } else if (track) {
        var stalled = el.tagName === 'VIDEO' && el.readyState < 2 && prevId === track.id;
        var dead = track.readyState !== 'live';
        if (prevId !== track.id || stalled || dead) {
          Util.log('[gs-call-ui] bind remote video start', { role: role, via: 'srcObject', trackId: track.id });
          try {
            el.srcObject = new MediaStream([track]);
            el.__gsBoundTrackId = track.id;
            el.__gsAttachedLkTrack = null;
          } catch (_) {}
        }
      }
      var p;
      try { p = el.play(); } catch (_) {}
      if (p && typeof p.catch === 'function') {
        p.catch(function (err) {
          Util.warn('[gs-call-ui] remote video play failed', { role: role, error: err && err.message });
        });
      }
    }

    // ─── The calls' two lazy modules (`config.calls`, docs/visitor-widget/P7.md §7) ───
    /**
     * One of them with its stylesheet (`config.calls[style]`): cb(module), or
     * cb(null) when either did not come; the next call asks again.
     */
    function callPart(name, style) {
      var waits = null;
      var styled = false;
      return function (cb) {
        if (waits) { waits.push(cb); return; }
        waits = [cb];
        var mod = null, left = styled ? 1 : 2;
        function done() {
          if (--left) return;
          var all = waits;
          waits = null;
          all.forEach(function (fn) { fn(styled ? mod : null); });
        }
        // By its content hash, else by its canonical name (moduleSources).
        var canonical = ctx.assetBase + '/widget/runtime-' + name + '.css?v=' + encodeURIComponent(config.loaderVersion || config._loaderVersion || 'dev');
        var hashed = (config.calls || {})[style];
        if (!styled) (function link(href, retry) {
          var el = document.createElement('link');
          el.rel = 'stylesheet';
          el.setAttribute('data-gs-call-style', name);
          el.onload = function () { styled = true; done(); };
          el.onerror = function () {
            if (el.parentNode) el.parentNode.removeChild(el);
            if (retry) link(retry); else done();
          };
          el.href = href;
          shadowRoot.appendChild(el);
        })(hashed || canonical, hashed && canonical);
        ModuleLoader.loadFor(ctx, name, 'runtime-' + name + '.js', function (m) {
          mod = m && m.v === 1 && typeof m.create === 'function' ? m : null;
          done();
        });
      };
    }
    var callWords = {};
    /** How both speak now: the platform's words of `config.calls` (the last there were), and the widget's language. */
    function callSpeech() {
      callWords = (config.calls || {}).words || callWords;
      var says = chatUI.forms.speaks();
      return { words: callWords, locale: says.locale, dir: says.dir };
    }

    /**
     * A screen shown in the chat's call (`config.calls.share`). All of it is
     * the lazy runtime-share.js: the browser's picker, the picture, the line
     * that says a screen is being shown. Core asks for it when an invitation
     * is on screen, tells the server with the join what this browser can do,
     * keeps the module's two nodes in their places and asks the server in its
     * name. Without the module, or without `screen_share` in the join's
     * answer, the call is what it always was.
     */
    function createCallShare() {
      var load = callPart('share', 'shareStyleUrl');
      var mod = null;
      var ui = null;         // this call's, from its first connection to its end
      var view = null;       // what the join's answer said of it; null: nothing is shared in this call
      var invitation = null; // the one it came with, whose routes are asked
      var mini = false;
      var told = '';         // what the chat's menu was last told of it
      var leaving = false;   // the page is going: what is asked now must outlive it

      function warm() { load(function (m) { mod = m; }); }
      /** What this browser can do, for the join; null when the module is not in within 3 s. */
      function ready() {
        return new Promise(function (resolve) {
          var timer = setTimeout(function () { resolve(null); }, 3000);
          load(function (m) {
            mod = m;
            clearTimeout(timer);
            resolve(m ? m.ability() : null);
          });
        });
      }
      function begin(id, answer) {
        if (ui) drop(); // (joined over another call: that one's goes with it)
        invitation = id;
        view = answer || null;
      }
      function make() {
        var engine = window.__gs_call && window.__gs_call.engine;
        var media = engine && engine.media && engine.media();
        var whose = invitation;
        if (!media) return;
        try {
          ui = mod.create(Object.assign({
            sdk: media.sdk, room: media.room, view: view, changed: changed,
            ask: function (method, path, body, last) {
              return chatUI.askCallInvitation(whose, method, '/screen-share' + path, body, last || leaving);
            },
          }, callSpeech()));
        } catch (e) { Util.warn('Module failed: share', e); ui = null; }
        view = null;
      }
      function drop() {
        ui.destroy();
        ui = null;
        mini = false;
        changed();
      }
      /** The chat's menu: start or stop; nothing where this browser can do neither. */
      function item() {
        var now = ui && ui.state();
        if (!now || (now.mine === 'off' && !now.can)) return null;
        var shows = now.mine !== 'off';
        return {
          id: 'share', order: 65, label: callWords[shows ? 'stop' : 'share'], icon: GS_ICON.screen,
          hint: shows ? '' : now.why, disabled: !shows && !!now.why,
          run: function () { if (ui) { if (shows) ui.stop(); else ui.start(); } },
        };
      }
      /**
       * The module's state is another one: the call's screen gives the other
       * side's its room (the visitor's own is a small preview), and the menu
       * says what it does now.
       */
      function changed() {
        var surface = callHost() && callHost().querySelector('[data-call-surface]');
        if (surface) surface.classList.toggle('gs-shows', !!ui && ui.state().shown === 'theirs');
        var now = JSON.stringify(item());
        if (now === told) return;
        told = now;
        if (ctx.menuChanged) ctx.menuChanged();
      }
      /** After every paint of the call: made once it is connected, gone with it, and back in its place where a repaint took it out. */
      function sync() {
        var cs = callSurfaceStore.get();
        var over = !/^(connecting|connected|reconnecting)$/.test(cs.phase);
        if (over) view = null;
        if (ui && over && !leaving) drop();
        if (!ui && view && mod && cs.phase === 'connected') make();
        if (!ui) return;
        var controls = callHost() && callHost().querySelector('[data-call-controls]');
        var moved = !!controls && ui.node.nextSibling !== controls;
        if (moved) controls.parentNode.insertBefore(ui.node, controls);
        if (ui.bar.parentNode !== shellDiv) shellDiv.appendChild(ui.bar);
        if (moved || mini !== !!cs.minimized) {
          mini = !!cs.minimized;
          ui.set({ mini: mini });
        }
        changed();
      }

      // The call engine leaves the room as the page goes, before the module
      // hears of it: until then the module stays, to end its share itself.
      window.addEventListener('pagehide', function () { leaving = true; }, true);
      window.addEventListener('pageshow', function () { leaving = false; sync(); });
      ctx.menuItems = ctx.menuItems || [];
      ctx.menuItems.push(item);
      return {
        warm: warm,
        ready: ready,
        begin: begin,
        sync: sync,
        language: function () { if (ui) { ui.set(callSpeech()); changed(); } },
        /** The chat was taken out of the page: no screen is shown on where nothing says so. */
        watch: function () {
          if (!ui || shellDiv.isConnected) return;
          if (ui.state().mine === 'off') drop(); else ui.stop();
        },
      };
    }
    var callShare = config.calls && config.calls.share ? createCallShare() : null;

    // ─── Phase 8H — Department resolver + state (additive) ────────────
    // Optional, lightweight department layer. Default behavior (general
    // mode / no departments configured) is identical to pre-8H.
    //
    // Session rules:
    //   - Resolve mode ONCE per (workspace, channel) per browser session
    //     (an answer; a request that failed is asked again).
    //   - Persist resolution + selection in sessionStorage so close+reopen
    //     within the same tab session does NOT flicker UI.
    //   - NEVER re-evaluate live during an open widget session.
    //
    // The store carries:
    //   modes:    { chat?, audio?, video? } — frozen resolutions per channel
    //   selectedId:    chosen department id (single mode auto-binds; multi
    //                  mode user-picks; general mode stays null)
    //   selectedFromCh: which channel the selection was made for (for debug)
    var __DEPT_SS_KEY = 'gs:dept:' + (ctx.workspaceId || 'unknown');
    function __deptLoadFromSession() {
      try {
        if (typeof sessionStorage === 'undefined') return null;
        var raw = sessionStorage.getItem(__DEPT_SS_KEY);
        if (!raw) return null;
        var p = JSON.parse(raw);
        if (!p || typeof p !== 'object') return null;
        // Names of a page that spoke another language are asked for again.
        Object.keys(p.modes || {}).forEach(function (k) { if (p.modes[k].lang && p.modes[k].lang !== ctx.locale) delete p.modes[k]; });
        return p;
      } catch (_) { return null; }
    }
    function __deptSaveToSession(state) {
      try {
        if (typeof sessionStorage === 'undefined') return;
        // A list that could not be read (`failed`) is no answer: the next page asks.
        var modes = {};
        Object.keys(state.modes || {}).forEach(function (k) {
          if (state.modes[k] && !state.modes[k].failed) modes[k] = state.modes[k];
        });
        sessionStorage.setItem(__DEPT_SS_KEY, JSON.stringify({
          modes: modes,
          selectedId: state.selectedId || null,
          selectedFromCh: state.selectedFromCh || null,
        }));
      } catch (_) {}
    }
    var __deptInit = __deptLoadFromSession() || {};
    var departmentStore = createStore({
      modes: __deptInit.modes || {},          // { chat?: Resolution, audio?, video? }
      selectedId: __deptInit.selectedId || null,
      selectedFromCh: __deptInit.selectedFromCh || null,
      // In-flight fetch promises keyed by channel — prevents duplicate calls.
      _inflight: {},
    });
    // Persist whenever a meaningful field changes.
    departmentStore.subscribe(function (s) { __deptSaveToSession(s); });

    // Fetch and freeze the department mode for a given channel. Idempotent.
    // Returns a Promise<Resolution> where Resolution is:
    //   { mode: 'general'|'single'|'multi', visible_departments: [...],
    //     default_department_id: string|null, channel: 'chat'|'audio'|'video' }
    function resolveDepartmentMode(channel, fresh) {
      var ch = channel === 'audio' || channel === 'video' ? channel : 'chat';
      var s = departmentStore.get();
      if (s.modes && s.modes[ch] && !fresh) return Promise.resolve(s.modes[ch]);
      if (s._inflight && s._inflight[ch]) return s._inflight[ch];
      if (!ctx.apiBase || !ctx.workspaceId) {
        // No API base available — degrade to general mode silently.
        var fallback = { mode: 'general', visible_departments: [], default_department_id: null, channel: ch };
        var modes0 = Object.assign({}, s.modes); modes0[ch] = fallback;
        departmentStore.set({ modes: modes0 });
        return Promise.resolve(fallback);
      }
      var lang = ctx.locale;
      // (The visitor chose another language meanwhile: that answer counts, not this one.)
      function later() { var now = departmentStore.get(); return now._inflight[ch] || now.modes[ch]; }
      var url = ctx.apiBase + '/api/widget/departments/visible?channel=' + encodeURIComponent(ch) + '&locale=' + encodeURIComponent(lang || '');
      var p = ctx.fetchWith(url, { method: 'GET' })
        .then(function (r) {
          if (!r.ok) throw new Error('dept_http_' + r.status);
          return r.json();
        })
        .then(function (j) {
          if (lang !== ctx.locale) return later();
          var resolution = {
            lang: lang,
            mode: (j && j.mode) || 'general',
            visible_departments: (j && j.visible_departments) || [],
            default_department_id: (j && j.default_department_id) || null,
            channel: ch,
            // When it was read: who is online changes (the picker reads it again).
            at: Date.now(),
          };
          var ns = departmentStore.get();
          var modes = Object.assign({}, ns.modes); modes[ch] = resolution;
          var inflight = Object.assign({}, ns._inflight); delete inflight[ch];
          var nextSel = ns.selectedId;
          var nextFrom = ns.selectedFromCh;
          // Single mode → auto-bind selection if none yet.
          if (resolution.mode === 'single' && !nextSel && resolution.default_department_id) {
            nextSel = resolution.default_department_id;
            nextFrom = ch;
          }
          departmentStore.set({ modes: modes, _inflight: inflight, selectedId: nextSel, selectedFromCh: nextFrom });
          Util.log('[dept] resolved', ch, resolution.mode, 'visible=' + resolution.visible_departments.length);
          return resolution;
        })
        .catch(function (err) {
          // Network/server error → what was read before stays; without it,
          // general mode for now, `failed`: asked again (the chat's gate).
          if (lang !== ctx.locale) return later();
          var ns2 = departmentStore.get();
          var inflight2 = Object.assign({}, ns2._inflight); delete inflight2[ch];
          var had = ns2.modes && ns2.modes[ch];
          var fb = had && !had.failed ? Object.assign({}, had, { at: Date.now() })
            : { mode: 'general', visible_departments: [], default_department_id: null, channel: ch, failed: true, at: Date.now() };
          var modes2 = Object.assign({}, ns2.modes); modes2[ch] = fb;
          departmentStore.set({ modes: modes2, _inflight: inflight2 });
          Util.warn('[dept] resolve failed for ' + ch + ' → ' + fb.mode, err && err.message);
          return fb;
        });
      var inflight = Object.assign({}, s._inflight); inflight[ch] = p;
      departmentStore.set({ _inflight: inflight });
      return p;
    }

    function deptSelect(deptId, fromChannel) {
      if (!deptId) return;
      departmentStore.set({ selectedId: deptId, selectedFromCh: fromChannel || null });
      Util.log('[dept] selected', deptId, 'from', fromChannel);
    }

    // Public helper read by chat send / call enqueue / callback request.
    // Returns null when general mode (no department to attach).
    function getSelectedDepartmentId() {
      var s = departmentStore.get();
      return s.selectedId || null;
    }

    // Resolve effective channel capabilities given the current selection.
    // When no department is selected (general mode) this returns
    // { chat:true, audio:true, video:true } so policy/widget gates remain
    // the only filter. When a department is selected the intersection of
    // its channel toggles applies. Useful for hiding tabs/buttons.
    function deptChannelCaps() {
      var s = departmentStore.get();
      if (!s.selectedId) return { chat: true, audio: true, video: true };
      // Find the department descriptor across any resolved channel.
      var modes = s.modes || {};
      var keys = ['chat', 'audio', 'video'];
      for (var i = 0; i < keys.length; i++) {
        var m = modes[keys[i]];
        if (!m || !m.visible_departments) continue;
        for (var j = 0; j < m.visible_departments.length; j++) {
          var d = m.visible_departments[j];
          if (d && d.id === s.selectedId && d.capabilities) {
            return {
              chat: d.capabilities.chat !== false,
              audio: !!d.capabilities.audio,
              video: !!d.capabilities.video,
            };
          }
        }
      }
      // Selected dept not found in any cached resolution → permissive default.
      return { chat: true, audio: true, video: true };
    }

    // Kick off chat-channel resolution at init time so the store is warm
    // before the panel opens. Best-effort; never blocks any UI.
    try { resolveDepartmentMode('chat'); } catch (_) {}

    // Expose for debug + future templates.
    ctx.departments = {
      resolve: resolveDepartmentMode,
      select: deptSelect,
      getSelectedId: getSelectedDepartmentId,
      caps: deptChannelCaps,
      store: departmentStore,
    };
    try { window.__gs_departments = ctx.departments; } catch (_) {}

    // ─── Mount target ───
    var shellDiv = shadowRoot.querySelector ? shadowRoot.querySelector('.shell') : null;
    if (!shellDiv) {
      shellDiv = document.createElement('div');
      shellDiv.className = 'shell';
      if (typeof shadowRoot.appendChild === 'function') shadowRoot.appendChild(shellDiv);
    }
    if (!shellDiv || typeof shellDiv.appendChild !== 'function') {
      Util.warn('FATAL: no mount target available inside shadow root');
      return { isOpen: function(){ return false; }, open: function(){ return false; }, close: function(){ return false; }, toggle: function(){ return false; }, setUnread: function(){} };
    }
    var launcher = shell.launcher;

    // ─── Per-tab surface continuity (refresh / close + reopen) ────────
    // A visitor who is mid-conversation and refreshes the page — or closes
    // the widget and opens it again — must land back INSIDE that
    // conversation, not on home. Everything the widget knew lived in memory
    // only, so every reload dropped them at the front door.
    //
    // This stores NO identity. The conversation id here is a VIEW hint: it
    // never goes on the wire, and it is re-validated against the server's
    // own thread list on every boot before it is honoured. The server still
    // resolves who the visitor is from the HttpOnly `dvsid` cookie alone.
    // sessionStorage (never localStorage) scopes the hint to this tab's
    // browsing session, exactly like the department resolution above.
    var __VIEW_SS_KEY = 'gs:view:' + (ctx.workspaceId || 'unknown');
    function __viewLoadHint() {
      try {
        if (typeof sessionStorage === 'undefined') return null;
        var raw = sessionStorage.getItem(__VIEW_SS_KEY);
        if (!raw) return null;
        var p = JSON.parse(raw);
        if (!p || typeof p !== 'object') return null;
        return { tab: p.tab || null, conversationId: p.conversationId || null, held: p.held || null, heldAt: Number(p.heldAt) || 0 };
      } catch (_) { return null; }
    }
    function __viewSaveHint(tab, conversationId) {
      try {
        if (typeof sessionStorage === 'undefined') return;
        sessionStorage.setItem(__VIEW_SS_KEY, JSON.stringify({
          tab: tab || 'home',
          conversationId: conversationId || null,
          // One conversation: the one this tab first showed as current, and
          // when (an ended one stays current a while; written once, never per render).
          held: heldCid || undefined,
          heldAt: heldAt || undefined,
        }));
      } catch (_) {}
    }
    var __viewHint = __viewLoadHint() || {};
    var heldCid = __viewHint.held;
    var heldAt = __viewHint.heldAt;
    // Whether THIS tab has a stored surface at all. "No hint" (a brand-new
    // tab) and "a hint that says home" are different facts: the second one
    // is the visitor having deliberately left the chat, and must be obeyed.
    var __hadViewHint = !!__viewHint.tab;
    // Only the chat surface is worth restoring, and only with a thread to
    // restore INTO. Home/list/articles are one tap away and deliberately
    // start fresh — so a visitor who navigated back to home before
    // reloading still gets home.
    var __resumeConversationId = (chatEnabled && __viewHint.tab === 'chat' && __viewHint.conversationId)
      ? String(__viewHint.conversationId)
      : null;

    // ─── Domain stores (each one isolated, with pub/sub) ───
    var shellStore = createStore({
      isOpen: false,
      // Optimistic on purpose: paint the CHAT skeleton straight away rather
      // than painting home and flipping to chat a moment later. If the
      // thread turns out to be gone or closed, the boot sequence falls back
      // to home while the skeleton is still up, so nothing real repaints.
      activeTab: __resumeConversationId ? 'chat' : 'home',
      mounted: false,
    });
    var transportStore = createStore({
      connectionState: 'idle',
      lastConnectionChange: 0,
      direct: false, // no live connection yet, but a send may go (createTransport)
    });
    var identityStore = createStore({
      loaded: false,
      identityState: 'anonymous',
      contact: null,
      prechat: null,
    });
    var chatStore = createStore({
      conversationId: null,
      messages: [],
      seenIds: {},
      // P0-A/B — "start a new conversation" intent. While true, no layer may
      // adopt a previously-existing conversation id (history bootstrap,
      // polling, reconnect replay). Cleared only when a real fresh thread id
      // arrives from /message or the AI intro.
      freshIntent: false,

      // In-memory only. Never persisted to localStorage/cookies.
      // Per-conversation drafts: { [conversationId|'__pending__']: text }.
      // '__pending__' is the safe scope used before a conversation id exists;
      // it is migrated to the real cid as soon as one is known, so the user
      // never loses what they typed during the transition.
      drafts: {},
      // True while waiting on the AI's reply — rendered as a trailing row
      // INSIDE the message list itself (see renderAiThinkingRow in
      // createChatUI), not as a separate bar above the composer. Toggled by
      // showAiThinking()/hideThinkingIndicator() further down this file.
      aiThinking: false,
      // True while an explicitly selected thread's history is in flight —
      // the chat surface holds its skeleton instead of painting empty.
      // Armed at boot when a thread is being resumed, so the optimistic chat
      // surface holds its skeleton instead of flashing an empty thread while
      // the resume decision is still pending.
      historyLoading: !!__resumeConversationId,
      // The conversation whose history did not come (asked for again: loadThread).
      historyFailed: null,
    });

    // Keep the continuity hint in step with whichever surface and thread
    // the visitor is actually on. Both stores feed it: leaving the chat
    // surface, or starting a new conversation, rewrites the hint on its own.
    function __persistViewHint() {
      // A past conversation (history, read-only) is never saved as the chat
      // to come back to: a reload would reopen it as the current, writable one.
      var past = isPastChat();
      var tab = shellStore.get().activeTab;
      var cid = past ? null : chatStore.get().conversationId;
      // Until this page has decided where the visitor is (their list of
      // conversations, who they are: __runBootHistory), they are where the
      // last one left them, unless they moved: a page left before that, on a
      // slow line, costs nobody their place.
      if (!(__resume && __resume.ran) && !cid && !chatStore.get().freshIntent && tab === (__resumeConversationId ? 'chat' : 'home')) {
        if (!__hadViewHint) return;
        tab = __viewHint.tab;
        cid = __viewHint.conversationId;
      }
      __viewSaveHint(past && tab === 'chat' ? 'list' : tab, cid);
    }
    shellStore.subscribe(__persistViewHint);
    chatStore.subscribe(__persistViewHint);

    var DRAFT_PENDING_KEY = '__pending__';
    // The longest message POST /api/widget/message takes (its schema's
    // max): the composer stops there, and shows what is left from
    // CHARS_LEFT_SHOW on (`data-chars-left` on the pill, which every
    // template's stylesheet draws).
    var MESSAGE_MAX_CHARS = MAX_MESSAGE_CHARS;
    var CHARS_LEFT_SHOW = 500;

    // ─── Smart Engagement interaction bridge state ──────────────────────
    var flows = null; // the guided flows (createFlows)
    var tickets = null; // the visitor's tickets (createTickets)
    var smartInteractionListeners = [];
    var visitorRepliedFlag = false;
    var visitorTypingFlag = false;
    var widgetErrorFlag = false;
    var visitorTypingTimer = null;
    function markVisitorTyping() {
      visitorTypingFlag = true;
      notifySmartInteractionChange();
      if (visitorTypingTimer) clearTimeout(visitorTypingTimer);
      visitorTypingTimer = setTimeout(function () {
        visitorTypingFlag = false;
        notifySmartInteractionChange();
      }, 1500);
    }
    function computeSmartInteractionState() {
      var cs = callSurfaceStore.get();
      var ss = shellStore.get();
      var cst = chatStore.get();
      var prechatOpenNow = false;
      try { prechatOpenNow = !!(ss.isOpen && ss.activeTab === 'chat' && identity && identity.needsPrechat && identity.needsPrechat()); } catch (_) {}
      var view = ss.activeTab;
      if (cs.phase !== 'idle') view = 'call';
      return {
        widgetOpen: !!ss.isOpen,
        // One conversation: the thread on screen (never a past one), or a
        // current one that is live or holds an unseen reply; a visitor with
        // only history (nothing adopted any more) is not in a conversation.
        // A guided flow under way is one too, and so are their tickets on screen.
        conversationActive: !!(flows && flows.run()) || view === 'tickets' || (oneChat() ? !!cst.conversationId && !isPastChat() || activeNow() : !!cst.conversationId),
        visitorTyping: !!visitorTypingFlag,
        callActive: cs.phase !== 'idle',
        prechatOpen: prechatOpenNow,
        visitorReplied: !!visitorRepliedFlag,
        widgetError: !!widgetErrorFlag,
        currentView: view,
      };
    }
    var __lastSmartSnapshotJson = null;
    function notifySmartInteractionChange() {
      var next = computeSmartInteractionState();
      var json = JSON.stringify(next);
      if (json === __lastSmartSnapshotJson) return;
      __lastSmartSnapshotJson = json;
      for (var i = 0; i < smartInteractionListeners.length; i++) {
        try { smartInteractionListeners[i](next); } catch (_) {}
      }
    }


    // ─── Phase 6a: Attachment domain store ───
    // Kept SEPARATE from chatStore (per Part 12 rule). Tracks the single
    // pending attachment for the current draft. State machine:
    //   idle → selected → uploading → ready → (sent → idle) | error
    // No persistence, no auto-retry, no background queueing.
    var attachmentStore = createStore({
      file: null,            // browser-side only, never sent raw
      fileName: '',
      mimeType: '',
      sizeBytes: 0,
      status: 'idle',        // 'idle'|'selected'|'uploading'|'ready'|'error'
      progress: 0,           // 0..100
      error: '',
      why: null,             // says `error` in the widget's language (failAttachment)
      attachmentId: null,    // server-issued, used in /message payload
      // A voice note is previewed INSIDE the composer pill (play / delete /
      // send) instead of as a file chip above it, so it has to be
      // distinguishable from an attached file of the same audio mime type.
      isVoice: false,
      durationMs: 0,         // known locally from the recording clock
    });
    // Each upload has its number. Removing the attachment, sending it or
    // starting another takes the next one, and an answer of an older upload
    // changes nothing any more.
    var uploadSeq = 0;
    function resetAttachment() {
      uploadSeq += 1;
      attachmentStore.set({
        file: null, fileName: '', mimeType: '', sizeBytes: 0,
        status: 'idle', progress: 0, error: '', attachmentId: null,
        isVoice: false, durationMs: 0,
      });
    }
    var kbStore = createStore({
      loaded: false,
      loadedAt: 0,
      categories: [],
      articles: [],
      // Every published article (the first page lists 50) and a category's
      // own list once read (createKbUI loadCategory).
      total: 0,
      catArticles: {},
      searchResults: [],
      // The last read of the list (or of a search) did not come.
      error: false,
      searchError: false,
      // The home cards' articles that are published now: { slug, title, excerpt }.
      featured: [],
    });
    /** What home and Help draw of it: a list read again unchanged repaints nothing. */
    function kbDrawn() {
      var s = kbStore.get();
      return JSON.stringify([s.articles, s.categories, s.error, s.featured, kbNone()]);
    }
    // Help with nothing published is not offered (home's section, t1's menu:
    // `kb-none` on the panel); known only from a list that was read.
    function kbNone() {
      var s = kbStore.get();
      return !!(s.loaded && !s.error && !s.total && !(s.articles || []).length);
    }
    // notifyStore — Phase 4
    //   perConversation: { [cid]: count }   (per-conversation unread)
    //   totalUnread:    aggregated count for the launcher badge
    //   lastMessageIds: { [id]: 1 }         de-dupe across reconnects/polls
    // In-memory only. Never persisted.
    var notifyStore = createStore({
      perConversation: {},
      totalUnread: 0,
      lastMessageIds: {},
    });
    var uiPrefsStore = createStore({
      position: config.position === 'bottom-left' ? 'bottom-left' : 'bottom-right',
      // Sound is OFF by default. Toggle via window.__gs.push(['setSoundEnabled', true]).
      // Default ON — message chime + incoming-call ringtone are core widget
      // UX. Hosts can override via window.__gs.push(['setSoundEnabled', false]).
      soundEnabled: (config.features && config.features.notificationSound === false)
        ? false : true,
    });
    // Phase 5 — presence/availability store. Separate from transport + notify stores.
    var presenceStore = createStore({
      status: 'offline',          // online | away | offline | unavailable
      label: '',
      offlineMode: 'accept_messages',
      liveChatEnabled: true,
      lastChange: 0,
    });

    // ─── Layers ───
    // Phase 2 — lifecycle FSM is the single source of truth for connection
    // state. Transport drives it via onDriverState(); identity/history/wake
    // call into ctx.lifecycle for the higher-level transitions. Existing
    // store consumers keep working unchanged via the legacy bridge inside
    // createTransport (which mirrors fsm.legacyConnectionState() into
    // transportStore.connectionState).
    var fsm = createLifecycleFSM();
    ctx.lifecycle = fsm;
    fsm.transition('bootstrapping', 'init');
    var transport = createTransport(ctx, transportStore, fsm, function () { return !!shellStore.get().isOpen; });
    // Expose transport on ctx so the wake-up recovery hook (registered
    // earlier) can call transport.reconnect() when the tab returns from
    // background. ctx is captured by closure inside the wake handler.
    ctx.transport = transport;
    var identity = createIdentity(ctx, identityStore, t);
    // Phase 6b — lightbox lives in the panel's Shadow DOM. We expose a
    // function to chatUI so renderChat can open it without reaching into shell.
    var lightboxOpener = function (id) { /* set after panel mount */ };
    var chatUI = createChatUI({
      ctx: ctx, t: t,
      chatStore: chatStore,
      identityStore: identityStore,
      transportStore: transportStore,
      transport: transport,
      openImageLightbox: function (id) { lightboxOpener(id); },
      // Pass 2 fix — bridge the in-panel call-surface helpers defined later
      // in this same init() closure into createChatUI so its invitation
      // Join handler can drive the headless engine without relying on
      // module-global lookups (which previously threw
      // `subscribeToEngineOnce is not defined`).
      callBridge: {
        subscribeToEngineOnce: function () { return subscribeToEngineOnce(); },
        openCallSurface: function (opts) { return openCallSurface(opts); },
        callFailed: function (invitationId, err) { return callFailed(invitationId, err); },
        renderBody: function () { return renderBody(); },
        // Forwarded lazily because `notify` is constructed below this
        // call. By the time the visitor clicks a Join/Decline button,
        // notify is fully wired.
        stopRingtone: function () {
          try { if (notify && notify.stopRingtone) notify.stopRingtone(); } catch (_) {}
        },
        // Same lazy-forward pattern as stopRingtone above — showAiThinking
        // is defined later in this closure, alongside showOperatorTyping.
        showAiThinking: function () {
          try { if (typeof showAiThinking === 'function') showAiThinking(); } catch (_) {}
        },
        // A message of the visitor's failed, or is on its way `again`: the
        // AI's row goes with it, and is back while the AI owns the thread.
        sendChanged: function (again) {
          try { if (again ? deriveChatTabState().aiOwnsThread : lastSendFailed()) showAiThinking(); } catch (_) {}
        },
        // What a thread's history says of who answers it (setChatTeam).
        chatTeam: function (p) { try { setChatTeam(p); } catch (_) {} },
        // A message of the visitor's opened this conversation: the read
        // marker covers the lines already on screen (markSeenSoon below).
        threadStarted: function (cid) {
          markSeenSoon(cid, 1000);
          ctx.tabs.tell({ v: 1, t: 'changed', cid: String(cid) });
        },
        // The thread's rows that no live frame brought (loadThread).
        threadMissed: function (rows) { countIncoming(rows); },
        // A plain thread on screen (not a pre-chat, a form or another view):
        // the rating's answers repaint it, and nothing else.
        chatInView: function () { return readInView(); },
        // The call widget's call on this page, and a screen shown in this one.
        elsewhere: function () { return !!callActions && callActions.busy(); },
        inviteShown: function () { if (callShare) callShare.warm(); },
        shareReady: function () { return callShare ? callShare.ready() : null; },
        threadShown: function () {
          var st = deriveChatTabState().name;
          var sh = shellStore.get();
          return !!sh.isOpen && sh.activeTab === 'chat' && (st === 'AI_CHAT' || st === 'HUMAN_WELCOME' || st === 'ACTIVE_THREAD');
        },
      },
    });
    var kbUI = createKbUI({
      ctx: ctx,
      t: t,
      kbStore: kbStore,
      helpShown: function () { return shellStore.get().activeTab === 'help'; },
      say: say,
      noChat: function () { return !chatEnabled || !!noChatToOffer(); },
      onSwitchToChat: function () {
        if (!chatEnabled) return;
        // One conversation: help's "chat with us" is that one (or a fresh thread).
        if (oneChat()) {
          goCurrent();
          if (msgInput && !isPastChat()) { try { msgInput.focus(); } catch (_) {} }
          return;
        }
        shellStore.set({ activeTab: 'chat' });
        // Sync tab UI + body without requiring user click. The tab listener
        // takes care of class toggling but only fires on user click; do it
        // manually here so KB → Chat transitions feel instant.
        try {
          var allTabs = panel.querySelectorAll('.tab');
          Array.prototype.forEach.call(allTabs, function (t2) {
            t2.classList.toggle('active', t2.getAttribute('data-tab') === 'chat');
          });
        } catch (_) {}
        // renderBody() is the single source of truth for composer visibility:
        // it hides the input bar when pre-chat is required (unidentified
        // visitor) or when the offline contact-fallback form owns the input.
        // Do NOT force inputBar to flex here — that would let an unidentified
        // visitor type before completing pre-chat.
        renderBody();
        if (identityStore.get().loaded && !contextualNeedsPrechat()) {
          restoreDraftToInput();
          if (msgInput) { try { msgInput.focus(); } catch (_) {} }
        }
      },
    });
    var notify = createNotify(ctx, transportStore, notifyStore, uiPrefsStore, shellStore, t);
    var presence = createPresence(ctx, presenceStore, transport, transportStore, t, function () {
      return !!shellStore.get().isOpen && !(typeof document !== 'undefined' && document.hidden);
    });
    var presenceSawOpen = false;
    shellStore.subscribe(function (s) {
      if (s.isOpen && !presenceSawOpen) presence.refresh();
      presenceSawOpen = !!s.isOpen;
    });

    // ─── Build panel ───
    var posClass = uiPrefsStore.get().position;
    // An explicit empty display name means the workspace cleared the field —
    // the header then shows no name at all instead of a generic fallback.
    var brandName = typeof config.workspaceName === 'string'
      ? config.workspaceName
      : (typeof config.brandName === 'string' ? config.brandName : '');
     var welcomeMessage = config.welcomeMessage || t('welcomeFallback');
    // Header title — the workspace identity (brand name). The launcher label
    // (`launcher_text`) is a LAUNCHER concern and is deliberately NOT used as
    // a chat/home header title (design §2).
    var headerTitle = brandName;


    var existingPanel = shadowRoot.querySelector ? shadowRoot.querySelector('.panel') : null;
    if (existingPanel && existingPanel.parentNode) existingPanel.parentNode.removeChild(existingPanel);

    var panel = document.createElement('div');
    var __animOn = (function () {
      try {
        var c = ctx.config || {};
        if (c.fab && typeof c.fab.animation !== 'undefined') return c.fab.animation === true;
        return c.fab_animation === true;
      } catch (_) { return false; }
    })();
    panel.className = 'panel ' + posClass + (__animOn ? ' anim-on' : '');
    // Apply RTL to the entire panel when the resolved widget locale is RTL
    // (fa, and ar, ur and he by their packs). Without this, the body, tabs,
    // composer and attachments stay LTR even though the strings are Persian.
    // The widget's language, whatever the host page's is (WCAG 3.1.2): a
    // Persian widget on an English-themed site is read with a Persian voice.
    // (A pack's whole id: `zh-Hans` picks the glyphs too.)
    function dressPanel() {
      var dir = widgetDir(ctx);
      panel.setAttribute('dir', dir);
      panel.classList.toggle('panel-rtl', dir === 'rtl');
      panel.setAttribute('lang', packOf(ctx.locale) ? ctx.locale : String(ctx.locale || 'en').split('-')[0]);
    }
    dressPanel();
    // The accent the shell wears (the loader puts the workspace's colour
    // there, or its kit's in place of the uncustomised one: loader.js
    // applyConfigToShell) as a readable accent with its ink
    // (Util.readableAccent), for a template's stylesheet to wear (`default`,
    // `intl`). On the shell, where those stylesheets resolve --wy-accent: a
    // custom property inherits its value, so tokens set on the panel would
    // change nothing below it.
    var __shellAccent = '';
    try { __shellAccent = shellDiv.style.getPropertyValue('--gs-primary') || getComputedStyle(shellDiv).getPropertyValue('--gs-primary'); } catch (_) {}
    var __aa = Util.readableAccent(String(__shellAccent || '').trim() || ctx.primaryColor);
    if (__aa) {
      shellDiv.style.setProperty('--gs-primary-aa', __aa.bg);
      shellDiv.style.setProperty('--gs-on-primary', __aa.ink);
    }
    // Dialog semantics. On desktop the panel is a corner popover and the
    // host page behind it remains fully usable, so it is not modal there. On
    // a phone the open panel covers the whole screen (the loader's
    // full-screen shell): there it is modal, `aria-modal` and Tab kept
    // inside (syncPanelModal). The label is the workspace identity,
    // falling back to the generic "Chat".
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', brandName || t('chat'));
    // Focusable as a container (never in the tab order) so open() can park
    // focus inside the panel when no better target exists.
    panel.setAttribute('tabindex', '-1');
    panel.setAttribute('aria-hidden', 'true');
    panel.setAttribute('inert', '');

    // Operator avatar stack (max 4). Each operator becomes a small circular
    // avatar overlapping the next one, a person's silhouette when no
    // avatar_url is set (the template draws it). The whole stack is hidden
    // when there are no team members configured.
    var shellVm = {
      config: config,
      locale: ctx.locale,
      primaryColor: ctx.primaryColor,
      brandName: brandName,
      workspaceName: brandName,
      headerTitle: headerTitle,
      chatEnabled: chatEnabled,
      kbEnabled: kbEnabled,
      activeTab: shellStore.get().activeTab,
    };
    panel.innerHTML = Presentation.shellHtml(shellVm);
    shellDiv.appendChild(panel);
    // The elements a language switch says anew where they stand.
    var langShell = langSwitch && everyIn(panel);
    // The same markup, untouched, in the language last spoken (never with the
    // template's extras: they come after it is made).
    var langMade = langSwitch && { shell: everyIn(treeOf(Presentation.shellHtml(shellVm))), frame: everyIn(treeOf(Presentation.chatFrameHtml ? Presentation.chatFrameHtml(shellVm) : '')) };

    // SINGLE-VIEW ARCHITECTURE: the chat surface is a full view like every
    // other one. It is built ONCE (so every composer/transport binding below
    // survives view switches) and mounted into the view host only while the
    // chat view is active — that is what keeps the panel free of duplicate
    // headers, composers and footers.
    var chatFrame = null;
    var chatMessagesHost = null;
    if (typeof Presentation.chatFrameHtml === 'function') {
      var __frameWrap = document.createElement('div');
      __frameWrap.innerHTML = Presentation.chatFrameHtml(shellVm);
      chatFrame = __frameWrap.firstElementChild;
      if (chatFrame) chatMessagesHost = chatFrame.querySelector('[data-chat-messages]');
    }
    var langFrame = langSwitch && chatFrame ? [chatFrame].concat(everyIn(chatFrame)) : [];
    function chatQ(sel) {
      var el = chatFrame ? chatFrame.querySelector(sel) : null;
      return el || panel.querySelector(sel);
    }

    var typingRow = chatQ('[data-typing-row]');
    var typingLabel = chatQ('[data-typing-label]');
    var body = panel.querySelector('[data-body]');
    // Screen-reader announcer for new incoming chat messages (spec §29 —
    // status transitions need aria-live=polite). The visible message list
    // is fully re-rendered via innerHTML on every change, which assistive
    // tech cannot reliably treat as "content added" — this sr-only region
    // is updated with just the newest message text so it gets announced
    // without re-reading the whole history. Created here (not baked into
    // the panel's HTML template) to keep this additive and low-risk.
    var srAnnouncer = document.createElement('div');
    srAnnouncer.className = 'sr-only';
    srAnnouncer.setAttribute('aria-live', 'polite');
    srAnnouncer.setAttribute('role', 'status');
    panel.appendChild(srAnnouncer);
    function chatScrollHost() { return chatMessagesHost || body; }

    // ─── Jump to latest ───
    // Auto-scroll only follows the conversation while the visitor is already
    // at the bottom (see chatScrollToBottom's stick-to-bottom rule). A
    // visitor who scrolled up to re-read something therefore had NO signal
    // that replies were arriving and no way back but a manual drag. This is
    // that signal and that way back.
    var jumpBtn = chatQ('[data-chat-jump]');
    var jumpLabelEl = chatQ('[data-chat-jump-label]');
    var jumpUnseen = 0;

    function chatIsNearBottom(host) {
      return (host.scrollHeight - host.scrollTop - host.clientHeight) < 60;
    }
    function syncJumpButton() {
      if (!jumpBtn) return;
      var host = chatScrollHost();
      var onChatTab = (shellStore.get() || {}).activeTab === 'chat';
      if (!host || !onChatTab) { jumpBtn.hidden = true; return; }
      // `scrollHeight > clientHeight` keeps the pill off a short thread that
      // simply has not overflowed yet.
      var away = host.scrollHeight > host.clientHeight + 8 && !chatIsNearBottom(host);
      if (!away) jumpUnseen = 0;
      jumpBtn.hidden = !away;
      jumpBtn.classList.toggle('has-new', away && jumpUnseen > 0);
      if (jumpLabelEl) {
        jumpLabelEl.textContent = (away && jumpUnseen > 0)
          ? (jumpUnseen > 99 ? localNumber(99) + '+' : localNumber(jumpUnseen))
          : '';
      }
      jumpBtn.setAttribute(
        'aria-label',
        (away && jumpUnseen > 0) ? t('newMessages') : t('scrollToLatest')
      );
    }
    /** Called when an incoming message lands; only counts what the visitor
     *  cannot currently see. */
    function noteUnseenForJump() {
      var host = chatScrollHost();
      if (!host || !jumpBtn) return;
      if (host.scrollHeight > host.clientHeight + 8 && !chatIsNearBottom(host)) jumpUnseen++;
      syncJumpButton();
    }
    function bindJumpScrollTracking() {
      var host = chatScrollHost();
      if (!host || host.__gsJumpBound) return;
      host.__gsJumpBound = true;
      host.addEventListener('scroll', syncJumpButton, { passive: true });
    }
    if (jumpBtn) {
      jumpBtn.addEventListener('click', function () {
        var host = chatScrollHost();
        if (host) {
          try { host.scrollTo({ top: host.scrollHeight, behavior: 'smooth' }); }
          catch (_) { host.scrollTop = host.scrollHeight; }
        }
        jumpUnseen = 0;
        // The smooth scroll finishes asynchronously; re-sync once it lands so
        // the pill does not linger.
        syncJumpButton();
        setTimeout(syncJumpButton, 260);
        setTimeout(syncJumpButton, 600);
      });
    }
    /** Says `text` through that region, the same words twice in a row too. */
    function say(text) {
      srAnnouncer.textContent = '';
      setTimeout(function () { srAnnouncer.textContent = text; }, 60);
    }
    function announceIncoming(senderName, text) {
      if (!text) return;
      srAnnouncer.textContent = (senderName ? senderName + ': ' : '') + text;
    }
    var msgInput = chatQ('[data-msg-input]');
    if (msgInput) {
      msgInput.addEventListener('input', markVisitorTyping);
      msgInput.maxLength = MESSAGE_MAX_CHARS;
      // The owner's own composer text (Appearance → composer placeholder,
      // plan-gated server-side), in every template; else the template's.
      var ownPlaceholder = typeof config.placeholderText === 'string' ? config.placeholderText.trim() : '';
      if (ownPlaceholder) {
        msgInput.setAttribute('placeholder', ownText(ownPlaceholder, ctx.locale));
        if (msgInput.hasAttribute('aria-label')) msgInput.setAttribute('aria-label', ownPlaceholder);
      }
    }
    var sendBtn = chatQ('[data-send-btn]');
    var inputBar = chatQ('[data-input-bar]');
    var attachBtn = chatQ('[data-attach-btn]');
    var attachInput = chatQ('[data-attach-input]');
    var micBtn = chatQ('[data-mic-btn]');
    var emojiBtn = chatQ('[data-emoji-btn]');
    var emojiPickerEl = chatQ('[data-emoji-picker]');

    // ─── Quote (forward) + copy affordances ────────────────────────────
    // The presentation renders the buttons on each bubble's bottom line and
    // the quote preview above the composer; Core owns the state and makes
    // sure the quoted text travels WITH the message so the operator sees
    // exactly what the visitor forwarded.
    var replyPreviewEl = chatQ('[data-reply-preview]');
    var replyPreviewTextEl = chatQ('[data-reply-preview-text]');
    var replyPreviewAuthorEl = chatQ('[data-reply-preview-author]');
    var replyCancelBtn = chatQ('[data-reply-cancel]');
    var pendingQuote = null;

    function setPendingQuote(q) {
      pendingQuote = q && q.text ? q : null;
      if (!replyPreviewEl) return;
      if (!pendingQuote) { replyPreviewEl.hidden = true; return; }
      if (replyPreviewTextEl) { replyPreviewTextEl.dir = 'auto'; replyPreviewTextEl.textContent = pendingQuote.text; }
      if (replyPreviewAuthorEl) replyPreviewAuthorEl.textContent = pendingQuote.author || '';
      replyPreviewEl.hidden = false;
      try { if (msgInput) msgInput.focus(); } catch (_) {}
    }
    if (replyCancelBtn) {
      replyCancelBtn.addEventListener('click', function () { setPendingQuote(null); });
    }
    if (chatFrame) {
      chatFrame.addEventListener('click', function (ev) {
        var el = ev.target && ev.target.closest
          ? ev.target.closest('[data-msg-reply],[data-msg-copy],[data-msg-retry]')
          : null;
        if (!el) return;
        if (el.hasAttribute('data-msg-reply')) {
          ev.preventDefault();
          // A past conversation (history) is read, not answered.
          if (isPastChat()) return;
          setPendingQuote({
            id: el.getAttribute('data-msg-reply') || '',
            text: el.getAttribute('data-msg-reply-text') || '',
            author: el.getAttribute('data-msg-reply-author') || '',
          });
          return;
        }
        if (el.hasAttribute('data-msg-retry')) {
          ev.preventDefault();
          var retryLocalId = el.getAttribute('data-msg-retry') || '';
          if (retryLocalId) chatUI.resendMessage(retryLocalId, renderBody);
          return;
        }
        ev.preventDefault();
        var txt = el.getAttribute('data-msg-copy') || '';
        var done = function () {
          el.classList.add('is-done');
          setTimeout(function () { try { el.classList.remove('is-done'); } catch (_) {} }, 1200);
        };
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(txt).then(done, function () {});
            return;
          }
        } catch (_) {}
        try {
          var ta = document.createElement('textarea');
          ta.value = txt; ta.setAttribute('readonly', '');
          ta.style.position = 'absolute'; ta.style.left = '-9999px';
          (chatFrame || document.body).appendChild(ta);
          ta.select(); document.execCommand('copy'); ta.parentNode.removeChild(ta);
          done();
        } catch (_) {}
      });
    }



    // ─── Smart Engagement bridge ───────────────────────────────────────
    // The loader owns rule evaluation (it runs before the runtime is even
    // loaded). Panel-bound surfaces — home card, chat message, plain open —
    // are handed over here so they render with the real widget chrome and
    // report their lifecycle back through the same telemetry callbacks.
    var smartSurface = null;
    // AI Proactive Nudge continuity — a purely client-side echo of the
    // nudge message the visitor already saw in the bubble, painted once
    // into the empty chat view so opening via a nudge's CTA does not lead
    // with an unrelated generic AI greeting. Never persisted, never a
    // conversation_messages row, never a trust boundary for grounding
    // (the real grounded reply comes from /api/widget/message's
    // nudge_context, re-read server-side by id). Distinct from
    // window.__gs_pending_nudge_context, which is consumed separately by
    // runtime-chat.js on the visitor's first real message.
    var pendingNudgeIntro = null;
    var smartDock = document.createElement('div');
    smartDock.className = 'smart-chat-dock';
    smartDock.hidden = true;
    try {
      var __dockAnchor = chatFrame ? chatFrame.querySelector('[data-composer-zone]') : null;
      if (chatFrame) chatFrame.insertBefore(smartDock, __dockAnchor);
      else panel.appendChild(smartDock);
    } catch (_) { panel.appendChild(smartDock); }

    // Announcements dock INSIDE the panel, directly under the header and above
    // the body — never floating over the chrome, so they can't cover the tabs,
    // the composer or the conversation.
    var smartAnnounce = document.createElement('div');
    smartAnnounce.className = 'smart-announce';
    smartAnnounce.hidden = true;
    try {
      panel.insertBefore(smartAnnounce, body || panel.firstChild);
    } catch (_) { panel.appendChild(smartAnnounce); }

    function smartInnerHtml(s) {
      return Presentation.smartSurfaceHtml(s);
    }

    function bindSmartSurface(root, s) {
      if (!root) return;
      var dismissBtn = root.querySelector('[data-smart-dismiss]');
      if (dismissBtn) {
        dismissBtn.addEventListener('click', function () {
          try { if (s && typeof s.onDismiss === 'function') s.onDismiss(); } catch (_) {}
          clearSmartSurface();
        });
      }
      var ctaBtn2 = root.querySelector('[data-smart-cta]');
      if (ctaBtn2) {
        ctaBtn2.addEventListener('click', function () {
          try { if (s && typeof s.onCta === 'function') s.onCta(); } catch (_) {}
          clearSmartSurface();
        });
      }
    }

    // A `chat_message` surface must look and live exactly like a real
    // operator reply: it is appended INSIDE the conversation list, with the
    // operator avatar, not in a separate dock above the composer.
    function smartOperatorAvatarHtml() {
      var team = (ctx.config && Array.isArray(ctx.config.teamMembers)) ? ctx.config.teamMembers : [];
      var op = team.filter(function (m) { return m && (m.avatar_url || m.avatar); })[0];
      var img = op && (op.avatar_url || op.avatar);
      if (img) {
        return '<span class="msg-avatar has-img"><img src="' + Util.escapeHtml(String(img)) +
          '" alt="" loading="lazy" decoding="async" /></span>';
      }
      // No photo: a person's silhouette for the team's first member, else the
      // workspace's storefront (.c4), each template's .av tile drawing the
      // glyph (runtime.css); never a letter (owner, 2026-10-24).
      var nm = team[0] && (team[0].name || team[0].full_name);
      return '<span class="msg-avatar av s28 ' + (nm ? 'c1' : 'c4') + '" aria-hidden="true"></span>';
    }

    function renderSmartDock() {
      // Legacy dock is never used any more — keep it inert.
      smartDock.hidden = true;
      smartDock.innerHTML = '';
      if (!body) return;
      var existing = body.querySelector('.smart-msg-row');
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      if (!smartSurface || smartSurface.mode !== 'chat_message') return;
      if (shellStore.get().activeTab !== 'chat') return;
      var list = body.querySelector('.messages');
      if (!list) return;
      var s = smartSurface;
      var row = document.createElement('div');
      row.className = 'msg-row operator smart-msg-row';
      row.innerHTML = smartOperatorAvatarHtml() +
        '<div class="msg operator smart-msg">' +
          (s.title ? '<div class="smart-title">' + Util.escapeHtml(s.title) + '</div>' : '') +
          '<div class="smart-body">' + Util.escapeHtml(s.body || '') + '</div>' +
          (s.ctaLabel
            ? '<button type="button" class="smart-cta" data-smart-cta style="background:var(--gs-primary)">' +
                Util.escapeHtml(s.ctaLabel) + '</button>'
            : '') +
          (s.dismissible === false
            ? ''
            : '<button type="button" class="smart-dismiss" data-smart-dismiss aria-label="close">\u00d7</button>') +
        '</div>';
      list.appendChild(row);
      bindSmartSurface(row, s);
      try { var __h = chatScrollHost(); __h.scrollTop = __h.scrollHeight; } catch (_) {}
    }

    // AI Proactive Nudge — quiet continuation cue. Reuses the exact same
    // operator-style message-row surface as renderSmartDock (not the AI
    // intro/greeting pipeline, not a stored message) so opening chat via a
    // nudge's CTA continues the topic instead of a generic "Hi, I'm X…"
    // greeting. Only shown while the thread is still empty — once a real
    // message exists (visitor's own, or the grounded AI reply) the cue is
    // no longer relevant and must not linger above a real transcript.
    function renderNudgeIntroBanner() {
      if (!body) return;
      var existing = body.querySelector('.nudge-intro-row');
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      if (!pendingNudgeIntro) return;
      if (shellStore.get().activeTab !== 'chat') return;
      var list = body.querySelector('.messages');
      if (!list) return;
      if (list.children.length > 0) { pendingNudgeIntro = null; return; }
      var row = document.createElement('div');
      row.className = 'msg-row operator nudge-intro-row';
      row.innerHTML = smartOperatorAvatarHtml() +
        '<div class="msg operator smart-msg">' +
          '<div class="smart-body">' + Util.escapeHtml(pendingNudgeIntro.message || '') + '</div>' +
        '</div>';
      list.appendChild(row);
      try { var __h2 = chatScrollHost(); __h2.scrollTop = __h2.scrollHeight; } catch (_) {}
    }

    function renderSmartAnnounce() {
      if (!smartSurface || smartSurface.mode !== 'announcement') {
        smartAnnounce.hidden = true;
        smartAnnounce.innerHTML = '';
        return;
      }
      smartAnnounce.innerHTML = smartInnerHtml(smartSurface);
      smartAnnounce.hidden = false;
      bindSmartSurface(smartAnnounce, smartSurface);
    }

    function clearSmartSurface() {
      smartSurface = null;
      ctx.smartChatRule = null;
      renderSmartDock();
      renderSmartAnnounce();
      if (shellStore.get().activeTab === 'home') renderBody();
    }

    // ─── Phase 6a: Attachment UX wiring (separate domain) ───
    // A pending file or image previews INSIDE the composer pill, on its own
    // row above the input. It used to be a chip in a strip ABOVE the
    // composer, which pushed the whole composer down the moment a file was
    // picked and read like an upload manager rather than a message being
    // written. Unlike a voice note the input stays usable, because an
    // attachment usually wants a caption.
    //
    // The markup is built once with the frame and only its fields are
    // updated here. Replacing innerHTML on every store tick would re-create
    // the <img> and re-flash the thumbnail on each progress update.
    var attPreview = chatQ('[data-attach-preview]');
    var attThumbImg = chatQ('[data-attach-thumb-img]');
    var attThumbDoc = chatQ('[data-attach-thumb-doc]');
    var attName = chatQ('[data-attach-name]');
    var attSub = chatQ('[data-attach-sub]');
    var attTrack = chatQ('[data-attach-track]');
    var attBar = chatQ('[data-attach-bar]');
    var attRetryBtn = chatQ('[data-attach-retry]');
    var attRemoveBtn = chatQ('[data-attach-remove]');
    /** Object URL for the pending image. Exactly one is alive at a time. */
    var attThumbUrl = '';
    var attThumbForFile = null;

    function releaseAttachmentThumb() {
      if (attThumbUrl) {
        try { URL.revokeObjectURL(attThumbUrl); } catch (_) {}
        attThumbUrl = '';
      }
      attThumbForFile = null;
      if (attThumbImg) {
        attThumbImg.hidden = true;
        try { attThumbImg.removeAttribute('src'); } catch (_) {}
      }
      if (attThumbDoc) attThumbDoc.hidden = false;
    }

    function isPreviewableImage(file, mimeType) {
      var mime = String(mimeType || (file && file.type) || '');
      // SVG is an image the browser will happily execute scripts inside. It
      // is never rendered here; it falls back to the document glyph.
      return mime.indexOf('image/') === 0 && mime !== 'image/svg+xml';
    }

    function renderAttachmentThumb(s) {
      if (!attThumbImg || !attThumbDoc) return;
      // Redrawing only when the file itself changed keeps the thumbnail from
      // flashing on every upload-progress tick.
      if (s.file && attThumbForFile === s.file) return;
      releaseAttachmentThumb();
      if (s.file && isPreviewableImage(s.file, s.mimeType)) {
        try {
          attThumbUrl = URL.createObjectURL(s.file);
          attThumbForFile = s.file;
          attThumbImg.src = attThumbUrl;
          attThumbImg.hidden = false;
          attThumbDoc.hidden = true;
          return;
        } catch (_) { attThumbUrl = ''; attThumbForFile = null; }
      }
      // Anything without a safe inline preview keeps the document glyph.
      attThumbForFile = s.file || null;
    }

    function renderAttachmentPreview() {
      if (!attPreview) return;
      var s = attachmentStore.get();
      // A voice note has its own surface in the same pill (renderVoicePreview)
      // — showing both would put one pending attachment on screen twice. Its
      // failure is said here, with the retry and the remove any file has.
      var visible = s.status !== 'idle' && (!s.isVoice || s.status === 'error');
      if (!visible) {
        attPreview.hidden = true;
        if (inputBar) inputBar.classList.remove('has-attachment');
        releaseAttachmentThumb();
        return;
      }
      attPreview.hidden = false;
      if (inputBar) inputBar.classList.add('has-attachment');
      attPreview.classList.toggle('is-error', s.status === 'error');

      renderAttachmentThumb(s);
      if (attName) {
        attName.dir = 'auto';
        attName.textContent = s.fileName || '';
        attName.title = s.fileName || '';
      }
      // Honest progress: a percentage only while bytes are actually moving,
      // never a fake 100% before the server has confirmed.
      var pct = Math.max(0, Math.min(100, s.progress | 0));
      var statusLabel = s.status === 'uploading' ? (t('uploading') || 'Uploading…')
        : s.status === 'ready' ? (t('readyToSend') || 'Ready')
        : s.status === 'error' ? (s.error || (t('uploadFailed') || 'Upload failed'))
        : (t('selected') || 'Selected');
      if (attSub) {
        attSub.textContent = s.status === 'error'
          ? statusLabel
          : statusLabel + ' · ' + humanSizeShell(s.sizeBytes || 0)
            + (s.status === 'uploading' ? ' · ' + localPercent(pct) : '');
      }
      if (attTrack) attTrack.hidden = s.status !== 'uploading';
      if (attBar) attBar.style.width = pct + '%';
      if (attRetryBtn) attRetryBtn.hidden = !(s.status === 'error' && !!s.file);
    }
    /** The pending attachment failed: `why()` says it, again once another language is spoken. */
    function failAttachment(why, more) {
      attachmentStore.set(Object.assign({ status: 'error', error: why(), why: why }, more));
    }
    if (attRemoveBtn) {
      attRemoveBtn.addEventListener('click', function () {
        resetAttachment();
        if (msgInput) { try { msgInput.focus(); } catch (_) {} }
      });
    }
    if (attRetryBtn) {
      attRetryBtn.addEventListener('click', function () {
        var cur = attachmentStore.get();
        if (cur.file) startUpload(cur.file, cur.isVoice ? cur.durationMs : null);
      });
    }
    // Phase 6b — small helper used by both the chip & in-message file cards.
    // In the visitor's digits and words (۲۴۰ کیلوبایت).
    function humanSizeShell(bytes) {
      var n = Number(bytes) || 0;
      var u = n < 1024 ? 0 : n < 1048576 ? 1 : 2;
      var v = n / Math.pow(1024, u);
      return localNumber(u && v < 10 ? Math.round(v * 10) / 10 : Math.round(v)) + ' ' + t(['sizeB', 'sizeKB', 'sizeMB'][u]);
    }
    function numberLocale() {
      return languageOf(ctx.locale).intl;
    }
    function localNumber(n) {
      try {
        return new Intl.NumberFormat(numberLocale(), { maximumFractionDigits: 1 }).format(n);
      } catch (_) { return String(n); }
    }
    // An upload's percent in the visitor's digits and sign: «۴۰٪», «%40», "40%".
    function localPercent(pct) {
      try {
        return new Intl.NumberFormat(numberLocale(), { style: 'percent', maximumFractionDigits: 0 }).format(pct / 100);
      } catch (_) { return pct + '%'; }
    }
    // What a refused file may be: the size limit, and the kinds allowed.
    function tooLargeText(maxBytes) {
      return String(t('tooLargeMax')).split('{size}').join(humanSizeShell(maxBytes));
    }
    function typesAllowedText(mimes) {
      var names = [];
      (mimes || []).forEach(function (m) {
        var sub = String(m || '').split('/')[1] || '';
        var name = sub === 'jpeg' ? 'JPG' : sub === 'plain' ? 'TXT' : sub.replace(/^x-|^vnd\./, '').split(/[.+]/)[0].toUpperCase();
        if (name && names.indexOf(name) < 0) names.push(name);
      });
      return names.length ? String(t('typeNotAllowedList')).split('{types}').join(names.join(listSeparator(ctx.locale))) : t('typeNotAllowed');
    }
    attachmentStore.subscribe(renderAttachmentPreview);
    renderAttachmentPreview();

    // ─── Phase 6b — Lightbox (Shadow-DOM scoped image preview) ───
    var lightboxEl = panel.querySelector('[data-att-lightbox]');
    var lightboxImg = panel.querySelector('[data-att-lightbox-img]');
    /** True on touch-first devices, where auto-focusing a field pops the
     *  on-screen keyboard and swallows half the panel. */
    function isCoarsePointer() {
      try { return window.matchMedia('(pointer: coarse)').matches; } catch (_) { return false; }
    }

    // What has the focus in the panel without the visitor having put it
    // there: Core's own park below, or what was focused when it opened (a
    // panel closed with the launcher hidden keeps it). visitorIsIn() takes
    // no such control for the visitor's.
    var coreFocused = null;
    /** The visitor was in a flow, a ticket or a form before the opening panel gave its focus: it stays there (so does one in the chat's menu or its question, runtime-menu.js). */
    function inFlow() { var at = shadowRoot && shadowRoot.activeElement; return !!at && !!at.closest('[data-gs-flow], [data-gs-ticket], [data-gs-form], .gs-ctl'); }
    /** Parks focus on the panel's first real control, or the panel itself. */
    function focusFirstInPanel() {
      var candidates = panel.querySelectorAll(
        'button:not([disabled]):not([tabindex="-1"]), [href], input:not([disabled]),' +
        ' textarea:not([disabled]), select:not([disabled])'
      );
      for (var i = 0; i < candidates.length; i++) {
        var el = candidates[i];
        // offsetParent is null for anything display:none'd or inside a
        // hidden branch — skip straight past the inactive views.
        if (el.offsetParent === null && el.getClientRects().length === 0) continue;
        try { el.focus(); coreFocused = el; return; } catch (_) {}
      }
      try { panel.focus(); } catch (_) {}
    }
    /** The visitor went to something in the panel meanwhile (a field, a card's button): Core's late focus leaves them there. */
    function visitorIsIn() { var at = shadowRoot && shadowRoot.activeElement; return !!at && at !== coreFocused && at !== panel && panel.contains(at); }
    // Opened without the visitor asking: the focus stays where they have it.
    var openedQuietly = false;

    // The single close path used by the header chevron AND by Escape. It
    // routes through the launcher so the loader's open/closed bookkeeping
    // stays in sync with the runtime.
    function closePanelFromWithin() {
      try {
        if (typeof window.__gs_panel_close === 'function') { window.__gs_panel_close(); return; }
      } catch (_) {}
      try {
        if (shell && shell.launcher && shell.launcher.classList.contains('open')) { shell.launcher.click(); return; }
      } catch (_) {}
      try { if (window.__gs_runtime && window.__gs_runtime._instance) window.__gs_runtime._instance.close(); } catch (_) {}
    }
    var headerCloseBtn = panel.querySelector('[data-panel-close]');
    if (headerCloseBtn) {
      headerCloseBtn.addEventListener('click', function (ev) {
        try { ev.preventDefault(); ev.stopPropagation(); } catch (_) {}
        closePanelFromWithin();
      });
    }

    var lightboxClose = panel.querySelector('[data-att-lightbox-close]');
    // The lightbox markup declares role="dialog" aria-modal="true", so it has
    // to actually behave like one: take focus on open, keep Tab inside while
    // it is up, and hand focus back to whatever opened it on close.
    var lightboxReturnFocus = null;
    // The picture asked for last: a download that ends after the visitor
    // closed it, or opened another one, is not the one to show.
    var lightboxId = null;
    function closeLightbox() {
      if (!lightboxEl) return;
      var wasOpen = !lightboxEl.hidden;
      lightboxId = null;
      lightboxEl.hidden = true;
      lightboxEl.classList.remove('visible');
      if (lightboxImg) { lightboxImg.removeAttribute('src'); lightboxImg.alt = ''; }
      if (wasOpen && lightboxReturnFocus) {
        try { lightboxReturnFocus.focus(); } catch (_) {}
      }
      lightboxReturnFocus = null;
    }
    if (lightboxEl) {
      lightboxEl.addEventListener('keydown', function (e) {
        if (e.key !== 'Tab' || !lightboxClose) return;
        // Exactly one focusable child — keep every Tab on it.
        e.preventDefault();
        try { lightboxClose.focus(); } catch (_) {}
      });
    }
    lightboxOpener = function (attachmentId) {
      if (!lightboxEl || !lightboxImg || !attachmentId) return;
      lightboxReturnFocus = (shadowRoot && shadowRoot.activeElement) || null;
      lightboxId = attachmentId;
      lightboxImg.removeAttribute('src');
      lightboxImg.alt = '';
      lightboxEl.hidden = false;
      // Defer to next frame so transition can run
      requestAnimationFrame(function () {
        lightboxEl.classList.add('visible');
        if (lightboxClose) { try { lightboxClose.focus(); } catch (_) {} }
      });
      // Same auth constraint as inline thumbnails — needs a fetched blob:
      // URL, a plain src= can't carry the widget token header.
      ctx.loadAuthedMediaBlobUrl(attachmentId).then(function (blobUrl) {
        if (blobUrl && lightboxId === attachmentId) lightboxImg.src = blobUrl;
      });
    };
    if (lightboxClose) lightboxClose.addEventListener('click', closeLightbox);
    if (lightboxEl) lightboxEl.addEventListener('click', function (e) {
      if (e.target === lightboxEl) closeLightbox();
    });
    // ── A full-screen panel is modal ──
    // The loader's phone test (loader.js PHONE_MQ): there the open panel is
    // the whole screen, and what is behind it can be neither seen nor used.
    var PHONE_MQ = '(max-width:640px),(max-height:500px) and (pointer:coarse)';
    function panelIsFullScreen() {
      try { return !!shellStore.get().isOpen && window.matchMedia(PHONE_MQ).matches; } catch (_) { return false; }
    }
    function syncPanelModal() {
      if (panelIsFullScreen()) panel.setAttribute('aria-modal', 'true');
      else panel.removeAttribute('aria-modal');
    }
    try { window.addEventListener('resize', syncPanelModal); } catch (_) { /* no window */ }
    // A key of an input method (Japanese, Chinese, Korean) is no key of ours:
    // Enter ends a word, Escape gives it up, the arrows go through its list.
    // Kept from every handler of the panel, the modules' too. (Safari marks
    // the Enter that ends a word by its code only.)
    panel.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) e.stopImmediatePropagation();
    }, true);
    // Tab and Shift+Tab go round the panel's own controls.
    panel.addEventListener('keydown', function (e) {
      if (e.key !== 'Tab' || !panelIsFullScreen()) return;
      if (lightboxEl && !lightboxEl.hidden) return; // the lightbox keeps its own
      var all = panel.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      var list = [];
      for (var i = 0; i < all.length; i++) {
        if (all[i].offsetParent !== null || all[i].getClientRects().length) list.push(all[i]);
      }
      if (!list.length) { e.preventDefault(); return; }
      var active = shadowRoot && shadowRoot.activeElement;
      var first = list[0], last = list[list.length - 1];
      if (e.shiftKey && (active === first || !panel.contains(active))) { e.preventDefault(); try { last.focus(); } catch (_) {} }
      else if (!e.shiftKey && (active === last || !panel.contains(active))) { e.preventDefault(); try { first.focus(); } catch (_) {} }
    });

    // ── Escape ──
    // Bound on the PANEL, not the document: a widget must never swallow the
    // host page's own Escape (closing their modal, cancelling their form)
    // just because it happens to be mounted. Inside the widget, Escape is
    // an unwind — it closes the lightbox first, then the panel.
    panel.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (lightboxEl && !lightboxEl.hidden) {
        e.preventDefault();
        e.stopPropagation();
        closeLightbox();
        return;
      }
      if (emojiPickerEl && !emojiPickerEl.hidden) {
        e.preventDefault();
        e.stopPropagation();
        emojiPickerEl.hidden = true;
        try { emojiBtn.setAttribute('aria-expanded', 'false'); } catch (_) {}
        try { if (msgInput) msgInput.focus(); } catch (_) {}
        return;
      }
      if (!shellStore.get().isOpen) return;
      e.preventDefault();
      e.stopPropagation();
      closePanelFromWithin();
    });

    // The server returns a fixed, known vocabulary of plain-English error
    // strings for /attachments/init and /upload (see widgetAttachments.ts).
    // Those are OUR OWN fixed strings, not arbitrary/untrusted text, so a
    // lookup table can safely map each one to the visitor's locale instead
    // of leaking English into a Persian/Turkish chat.
    function localizeUploadError(serverMsg) {
      var attachCfg = (ctx.config && ctx.config.attachments) || {};
      var map = {
        'Widget chat not enabled': t('chatUnavailable') || 'Chat is currently unavailable',
        'Attachments not enabled for this workspace': t('attachmentsDisabled') || 'File attachments are not enabled',
        'Voice notes not enabled for this workspace': t('voiceNotesDisabled') || 'Voice messages are not enabled',
        'File type not allowed': typesAllowedText(attachCfg.allowedMimes),
        'File too large': tooLargeText((attachCfg.maxSizeMb || 10) * 1024 * 1024),
      };
      return (serverMsg && map[serverMsg]) || (t('uploadFailed') || 'Upload failed');
    }
    /** `voiceMs`: the length of a recorded voice note; none for a picked or pasted file. */
    function startUpload(file, voiceMs) {
      // Bugfix: this read `attachCfg` with no binding anywhere in scope —
      // every call threw ReferenceError before reaching any of the
      // validation/upload logic below. `ctx.config.attachments` is the
      // actual config object (same shape presentation-default.js already
      // reads correctly as `cfg.attachments` to decide whether to render
      // the attach button at all).
      var attachCfg = (ctx.config && ctx.config.attachments) || {};
      // Nothing is attached to a past conversation (history, read-only).
      if (isPastChat()) return;
      var up = ++uploadSeq;
      /** The pending attachment is this file now, whatever was there before. */
      function setFile(more) {
        attachmentStore.set(Object.assign({
          file: null, fileName: file.name, mimeType: file.type, sizeBytes: file.size, progress: 0,
          attachmentId: null, isVoice: voiceMs != null, durationMs: voiceMs || 0,
        }, more));
      }
      var allowed = (attachCfg.allowedMimes || []);
      var maxBytes = (attachCfg.maxSizeMb || 10) * 1024 * 1024;
      // Voice notes go through this same upload function but are a SEPARATE
      // toggle/allow-list from file attachments server-side (see
      // widgetAttachments.ts AUDIO_MIMES) — they must not be checked
      // against attachCfg.allowedMimes, which only ever lists file types.
      var isVoiceNote = Object.prototype.hasOwnProperty.call(AUDIO_EXT_BY_MIME, file.type);
      if (!isVoiceNote && allowed.indexOf(file.type) < 0) {
        setFile();
        failAttachment(function () { return typesAllowedText(allowed); });
        return;
      }
      if (file.size > maxBytes) {
        setFile();
        failAttachment(function () { return tooLargeText(maxBytes); });
        return;
      }
      setFile({ file: file, status: 'uploading', progress: 10, error: '' });
      // Removed, sent or replaced meanwhile: its answer changes nothing.
      uploadFile(ctx, file, chatStore.get().conversationId, function () { return up === uploadSeq; }, function (id) {
        attachmentStore.set({ attachmentId: id, progress: 40 });
      })
        .then(function (id) {
          if (id && up === uploadSeq) attachmentStore.set({ status: 'ready', progress: 100, error: '' });
        })
        .catch(function (err) {
          if (up !== uploadSeq) return;
          // The server's own reasons have words; read_failed (FileReader) and a
          // connection that broke are the generic ones.
          var reason = (err && err.message) || '';
          failAttachment(function () { return localizeUploadError(reason); }, { progress: 0 });
        });
    }
    if (attachBtn && attachInput) {
      attachBtn.addEventListener('click', function () {
        if (attachmentStore.get().status === 'uploading') return;
        attachInput.value = ''; attachInput.click();
      });
      attachInput.addEventListener('change', function (e) {
        var file = e.target.files && e.target.files[0];
        if (file) startUpload(file);
      });
    }

    // ─── Clipboard image/file paste (Ctrl+V / Cmd+V) ───────────────────
    // Same upload path as the attach button — startUpload() — so the same
    // MIME/size policy, progress UI and error handling apply automatically;
    // no parallel upload implementation. Reads clipboardData.items/files
    // from the paste event only (no navigator.clipboard.read(), so no
    // clipboard-permission prompt is ever triggered). A paste with no file
    // in it (the overwhelming common case: plain text) is left completely
    // alone — preventDefault() is only called once an actual file/image is
    // found, so normal text paste is never touched.
    /**
     * Text copied from a spreadsheet or a document brings a picture of itself
     * along: it is pasted as the text. A copied picture may carry its address
     * and a copied file its name as plain text, but neither has formatted text.
     */
    function pastesText(cd) {
      try {
        if (!String(cd.getData('text/plain') || '').trim()) return false;
        var html = new DOMParser().parseFromString(cd.getData('text/html') || '', 'text/html');
        return !!html.body.textContent.trim();
      } catch (_) { return false; }
    }
    if (msgInput && attachBtn && attachInput) {
      msgInput.addEventListener('paste', function (ev) {
        // One pending attachment at a time; one that failed gives way.
        var pend = attachmentStore.get().status;
        if (pend !== 'idle' && pend !== 'error') return;
        var cd = ev.clipboardData || (ev.originalEvent && ev.originalEvent.clipboardData);
        if (!cd || pastesText(cd)) return;
        var file = null;
        if (cd.files && cd.files.length) {
          file = cd.files[0];
        } else if (cd.items && cd.items.length) {
          for (var i = 0; i < cd.items.length; i++) {
            var item = cd.items[i];
            if (item && item.kind === 'file') {
              var f = item.getAsFile();
              if (f) { file = f; break; }
            }
          }
        }
        if (!file) return;
        ev.preventDefault();
        startUpload(file);
      });
    }

    // ─── Emoji picker — self-contained, no external requests ───
    var EMOJI_LIST = [
      '😀', '😁', '😂', '🤣', '😊', '🙂', '😉', '😍', '😘', '😎',
      '🤔', '😐', '😢', '😭', '😡', '😴', '🥳', '😇', '🤗', '😮',
      '👍', '👎', '👏', '🙏', '💪', '🤝', '✋', '👋', '✌️', '🤞',
      '❤️', '🔥', '⭐', '✨', '🎉', '🎁', '💯', '⚡', '✅', '❌',
      '💬', '📎', '📷', '📞', '⏰', '☕', '👌', '🙌', '😅', '🤒',
    ];
    if (emojiBtn && emojiPickerEl) {
      // A renderer that draws its own emoji grid keeps it.
      if (!emojiPickerEl.querySelector('[data-emoji]')) emojiPickerEl.innerHTML = EMOJI_LIST.map(function (e) {
        return '<button type="button" class="emoji-item" data-emoji="' + e + '" aria-label="' + e + '">' + e + '</button>';
      }).join('');
      emojiPickerEl.addEventListener('click', function (e) {
        var target = e.target;
        var btn = (target && target.closest) ? target.closest('[data-emoji]') : null;
        if (!btn || !msgInput) return;
        var emoji = btn.getAttribute('data-emoji') || '';
        var start = msgInput.selectionStart != null ? msgInput.selectionStart : msgInput.value.length;
        var end = msgInput.selectionEnd != null ? msgInput.selectionEnd : msgInput.value.length;
        var val = msgInput.value || '';
        msgInput.value = val.slice(0, start) + emoji + val.slice(end);
        var pos = start + emoji.length;
        try { msgInput.setSelectionRange(pos, pos); } catch (_) {}
        msgInput.focus();
        try { msgInput.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) {}
      });
      // `aria-expanded` is what makes the toggle readable to assistive tech
      // AND what drives the template's active-state styling
      // (`.emoji-btn[aria-expanded='true']`), which never activated while
      // the attribute stayed frozen at its initial "false".
      function syncEmojiExpanded() {
        emojiBtn.setAttribute('aria-expanded', emojiPickerEl.hidden ? 'false' : 'true');
      }
      emojiBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        emojiPickerEl.hidden = !emojiPickerEl.hidden;
        syncEmojiExpanded();
      });
      // Click-outside-to-close. Attached on `panel` (inside the shadow
      // root) rather than `document` — a document-level listener would see
      // every in-panel click retargeted to the shadow host by the Shadow
      // DOM event-retargeting rules, making `.contains()` checks useless.
      panel.addEventListener('click', function (e) {
        if (emojiPickerEl.hidden) return;
        var t2 = e.target;
        if (t2 === emojiBtn || (emojiBtn.contains && emojiBtn.contains(t2))) return;
        if (emojiPickerEl.contains && emojiPickerEl.contains(t2)) return;
        emojiPickerEl.hidden = true;
        syncEmojiExpanded();
      });
      syncEmojiExpanded();
    }

    // ─── Voice notes — record via MediaRecorder, upload through the same
    // provider-backed attachment pipeline as picked files (see startUpload
    // above / server/services/storage — the recording is just another
    // attachment as far as storage is concerned). ───
    var AUDIO_EXT_BY_MIME = {
      'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a',
      'audio/mpeg': 'mp3', 'audio/wav': 'wav',
    };
    var mediaRecorder = null;
    var recordStream = null;
    var recordedChunks = [];
    var recordTimer = null;
    var recordStartedAt = 0;
    var recordingActive = false;
    var recordPending = false; // the browser is asking for the microphone
    var recordCommitted = false;
    /** The composer, whose bar shows the recording and stops it, is in front of the visitor. */
    function composerInView() {
      var sh = shellStore.get();
      return !!sh.isOpen && sh.activeTab === 'chat' && !!inputBar && inputBar.style.display !== 'none' &&
        !ext('locked') && !(body && body.inert); // under a pre-chat card, under a full-size call
    }
    // The microphone is on only while the visitor sees it is. Closing the
    // panel, leaving the chat, or a form or a call taking the composer's
    // place stops the recording; the note waits in the composer, as typed
    // text does, and is sent only by the visitor.
    function stopUnseenRecording() {
      if (recordingActive && !composerInView()) finishRecording(true);
    }
    shellStore.subscribe(stopUnseenRecording);

    function fmtRecordTime(ms) {
      var s = Math.max(0, Math.floor(ms / 1000));
      // A renderer's own digits first (runtime-ext.js, e.g. Persian ones).
      var clock = ext('clock', s);
      var m = Math.floor(s / 60);
      s = s % 60;
      return clock || (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
    }
    function stopMicStream() {
      if (recordStream) {
        try { recordStream.getTracks().forEach(function (tr) { tr.stop(); }); } catch (_) {}
        recordStream = null;
      }
    }
    // The recording surface is part of the composer pill and is built ONCE
    // with the rest of the frame, so entering and leaving the mode is a
    // class toggle — no markup is rebuilt and no second strip opens above
    // the composer.
    var recBarEl = chatQ('[data-rec-bar]');
    var recTimerEl = chatQ('[data-rec-timer]');
    var recStopBtn = chatQ('[data-rec-stop]');
    var recCancelBtn = chatQ('[data-rec-cancel]');
    if (recStopBtn) recStopBtn.addEventListener('click', function () { finishRecording(true); });
    if (recCancelBtn) recCancelBtn.addEventListener('click', function () { finishRecording(false); });

    function setRecordingMode(on) {
      if (inputBar) inputBar.classList.toggle('is-recording', !!on);
      if (recBarEl) recBarEl.hidden = !on;
      if (on && recTimerEl) recTimerEl.textContent = fmtRecordTime(0);
    }
    function tickRecordTimer() {
      if (recTimerEl) recTimerEl.textContent = fmtRecordTime(Date.now() - recordStartedAt);
    }
    /** No recording: the device goes and the composer says why (never over a file picked meanwhile). */
    function micFailed(key) {
      stopMicStream();
      if (attachmentStore.get().status === 'idle') failAttachment(function () { return t(key); });
    }
    function startRecording() {
      if (recordingActive || recordPending || !micBtn || isPastChat()) return;
      // One pending attachment at a time; one that failed gives way.
      var pend = attachmentStore.get().status;
      if (pend === 'error') resetAttachment();
      else if (pend !== 'idle') return;
      if (emojiPickerEl) emojiPickerEl.hidden = true;
      recordPending = true;
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
        recordPending = false;
        recordStream = stream;
        // A file picked while the browser was asking has the place, and a
        // visitor who left the chat meanwhile is not recorded.
        if (attachmentStore.get().status !== 'idle' || !composerInView()) { stopMicStream(); return; }
        recordedChunks = [];
        var mr;
        try { mr = new MediaRecorder(stream); } catch (e) {
          micFailed('micUnavailable');
          return;
        }
        mediaRecorder = mr;
        mr.addEventListener('dataavailable', function (e) {
          if (e.data && e.data.size > 0) recordedChunks.push(e.data);
        });
        mr.addEventListener('stop', function () {
          stopMicStream();
          recordingActive = false;
          micBtn.classList.remove('recording');
          setRecordingMode(false);
          syncAttachButton();
          if (recordTimer) { clearInterval(recordTimer); recordTimer = null; }
          var chunks = recordedChunks;
          recordedChunks = [];
          if (!chunks.length || !recordCommitted) return;
          var cleanMime = (mr.mimeType || 'audio/webm').split(';')[0];
          var blob = new Blob(chunks, { type: cleanMime });
          var ext = AUDIO_EXT_BY_MIME[cleanMime] || 'webm';
          var fileName = (t('voiceNote') || 'Voice message') + '.' + ext;
          var file;
          try { file = new File([blob], fileName, { type: cleanMime }); }
          catch (_) { file = blob; try { file.name = fileName; } catch (_2) {} }
          // Remember the recording clock before the upload begins: the
          // composer preview shows this length, and a fresh MediaRecorder
          // blob reports `duration: Infinity` until it has been seeked.
          var recordedMs = recordStartedAt ? (Date.now() - recordStartedAt) : 0;
          startUpload(file, recordedMs);
        });
        mr.start();
        recordingActive = true;
        recordCommitted = false;
        micBtn.classList.add('recording');
        if (attachBtn) attachBtn.disabled = true;
        recordStartedAt = Date.now();
        setRecordingMode(true);
        recordTimer = setInterval(tickRecordTimer, 500);
      }).catch(function () {
        recordPending = false;
        micFailed('micDenied');
      });
    }
    function finishRecording(commit) {
      // Stopped once: what was chosen then (kept or dropped) stands.
      if (!recordingActive || !mediaRecorder || mediaRecorder.state === 'inactive') return;
      recordCommitted = commit;
      try { mediaRecorder.stop(); } catch (_) {
        stopMicStream();
        recordingActive = false;
        if (micBtn) micBtn.classList.remove('recording');
        setRecordingMode(false);
        syncAttachButton();
        if (recordTimer) { clearInterval(recordTimer); recordTimer = null; }
      }
      if (!commit) resetAttachment(); // clears the tray via the store subscriber
    }
    if (micBtn) {
      micBtn.addEventListener('click', function () {
        if (recordingActive) finishRecording(true);
        else startRecording();
      });
    }

    // ─── Finished voice note — previewed inside the composer pill ───────
    // A recording the visitor kept is not a file chip above the composer:
    // it stays in the same pill it was recorded in, with the three things
    // there is to do with it — hear it, drop it, send it. That keeps the
    // composer's height and the visitor's focus exactly where they were.
    var vnBarEl = chatQ('[data-vn-bar]');
    var vnAudioEl = chatQ('[data-vn-audio]');
    var vnToggleBtn = chatQ('[data-vn-toggle]');
    var vnDeleteBtn = chatQ('[data-vn-delete]');
    var vnSendBtn = chatQ('[data-vn-send]');
    var vnSeekEl = chatQ('[data-vn-seek]');
    var vnProgressEl = chatQ('[data-vn-progress]');
    var vnTimeEl = chatQ('[data-vn-time]');
    /** Object URL for the pending blob. Exactly one is alive at a time. */
    var vnObjectUrl = '';
    var vnWasVisible = false;

    function releaseVoicePreviewUrl() {
      if (!vnObjectUrl) return;
      try { URL.revokeObjectURL(vnObjectUrl); } catch (_) {}
      vnObjectUrl = '';
    }

    function stopVoicePreviewPlayback() {
      if (!vnAudioEl) return;
      try { vnAudioEl.pause(); vnAudioEl.currentTime = 0; } catch (_) {}
      if (vnBarEl) vnBarEl.classList.remove('is-playing');
      if (vnProgressEl) vnProgressEl.style.width = '0%';
    }

    /**
     * Which duration to show. The recording clock is authoritative: a
     * freshly recorded MediaRecorder blob very often reports `Infinity`
     * for `duration` until it has been fully seeked, which would otherwise
     * show "Infinity:NaN" for the first second of every voice note.
     */
    function vnDurationMs() {
      var known = attachmentStore.get().durationMs || 0;
      if (known > 0) return known;
      var d = vnAudioEl && vnAudioEl.duration;
      return (typeof d === 'number' && isFinite(d) && d > 0) ? d * 1000 : 0;
    }

    function renderVoicePreviewTime() {
      if (!vnTimeEl) return;
      var total = vnDurationMs();
      var playing = vnAudioEl && !vnAudioEl.paused && vnAudioEl.currentTime > 0;
      var ms = playing ? vnAudioEl.currentTime * 1000 : total;
      vnTimeEl.textContent = fmtRecordTime(ms);
    }

    function renderVoicePreview() {
      if (!vnBarEl) return;
      var st = attachmentStore.get();
      var visible = !!st.isVoice && st.status !== 'idle' && st.status !== 'error'
        && !ext('vn', !vnObjectUrl);
      if (!visible) {
        if (vnWasVisible) {
          stopVoicePreviewPlayback();
          releaseVoicePreviewUrl();
          if (vnAudioEl) { try { vnAudioEl.removeAttribute('src'); vnAudioEl.load(); } catch (_) {} }
        }
        vnWasVisible = false;
        vnBarEl.hidden = true;
        if (inputBar) inputBar.classList.remove('is-voice-preview');
        return;
      }
      // Point the player at the local blob the moment it exists, so the
      // visitor can hear the note back while it is still uploading.
      if (st.file && !vnObjectUrl && vnAudioEl) {
        try {
          vnObjectUrl = URL.createObjectURL(st.file);
          vnAudioEl.src = vnObjectUrl;
        } catch (_) { vnObjectUrl = ''; }
      }
      vnWasVisible = true;
      vnBarEl.hidden = false;
      if (inputBar) inputBar.classList.add('is-voice-preview');
      // Sending is only possible once the server has the bytes; the note is
      // still playable and deletable while that finishes.
      var ready = st.status === 'ready' && !!st.attachmentId;
      if (vnSendBtn) {
        vnSendBtn.disabled = !ready;
        vnSendBtn.setAttribute('aria-busy', ready ? 'false' : 'true');
      }
      renderVoicePreviewTime();
    }
    attachmentStore.subscribe(renderVoicePreview);

    if (vnToggleBtn && vnAudioEl) {
      vnToggleBtn.addEventListener('click', function () {
        if (vnAudioEl.paused) {
          var playing = vnAudioEl.play();
          if (playing && playing.catch) playing.catch(function () {});
        } else {
          vnAudioEl.pause();
        }
      });
    }
    if (vnAudioEl) {
      vnAudioEl.addEventListener('play', function () {
        if (vnBarEl) vnBarEl.classList.add('is-playing');
      });
      vnAudioEl.addEventListener('pause', function () {
        if (vnBarEl) vnBarEl.classList.remove('is-playing');
        renderVoicePreviewTime();
      });
      vnAudioEl.addEventListener('ended', function () {
        stopVoicePreviewPlayback();
        renderVoicePreviewTime();
      });
      vnAudioEl.addEventListener('timeupdate', function () {
        var total = vnDurationMs();
        if (vnProgressEl && total > 0) {
          var pct = Math.max(0, Math.min(100, (vnAudioEl.currentTime * 1000 / total) * 100));
          vnProgressEl.style.width = pct + '%';
        }
        renderVoicePreviewTime();
      });
      vnAudioEl.addEventListener('loadedmetadata', renderVoicePreviewTime);
    }
    if (vnSeekEl && vnAudioEl) {
      vnSeekEl.addEventListener('click', function (ev) {
        var total = vnDurationMs();
        if (!total) return;
        var rect = vnSeekEl.getBoundingClientRect();
        if (!rect.width) return;
        // The row is explicitly dir="ltr" (audio timelines run left→right
        // in every locale), so the offset is measured from its left edge.
        var ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        try { vnAudioEl.currentTime = (total * ratio) / 1000; } catch (_) {}
      });
    }
    if (vnDeleteBtn) {
      vnDeleteBtn.addEventListener('click', function () {
        stopVoicePreviewPlayback();
        resetAttachment();
        if (msgInput) { try { msgInput.focus(); } catch (_) {} }
      });
    }
    if (vnSendBtn) {
      vnSendBtn.addEventListener('click', function () {
        if (vnSendBtn.disabled) return;
        stopVoicePreviewPlayback();
        trySend();
      });
    }
    renderVoicePreview();

    function syncAttachButton() {
      if (!attachBtn) return;
      var can = chatUI.canSend(); // a file goes by a plain request, as a message does
      var pState = presenceStore.get();
      // Away, the leave-a-message form owns a new human thread (it hides
      // the composer); a renderer feature's thread may hold files back (ext 'away').
      var availOk = pState.liveChatEnabled !== false && ext('away', 'attach') !== false;
      if (ext('locked')) availOk = false;
      attachBtn.disabled = !(can && availOk);
      if (micBtn && !recordingActive) micBtn.disabled = !(can && availOk);
    }
    transportStore.subscribe(syncAttachButton);
    presenceStore.subscribe(syncAttachButton);
    syncAttachButton();

    notify.attach(panel);

    /**
     * The team's presence as the chat's header words it: the store's, but
     * away once this thread's own line has said that nobody is online, until
     * a person writes or joins. The hours and the operators' own status say
     * the team is open; the header must not promise an answer in minutes
     * right above "nobody is online".
     */
    ctx.headerPresence = function () {
      var s = presenceStore.get();
      var msgs = (s.status === 'online' || s.status === 'away') && chatStore.get().messages || [];
      for (var i = msgs.length - 1; i >= 0; i--) {
        var meta = msgs[i].metadata || {};
        if (msgs[i].senderType === 'agent' || meta.kind === 'routing_agent_joined' || meta.kind === 'conversation_transferred') break;
        // The routing's rows, and the AI's own "our team isn't online".
        if (meta.kind !== 'routing_no_agent_available' && meta.reason !== 'nobody_online') {
          if (meta.kind === 'routing_in_queue') break;
          continue;
        }
        var labels = (ctx.config.availability || {}).labels || {};
        return Object.assign({}, s, { status: 'offline', label: labels.offline || t('availOffline') });
      }
      return s;
    };

    // Phase 5 — presence indicator: keep header dot/label in sync with presenceStore.
    // They are in the chat frame, built detached: a panel query finds nothing.
    var presenceDot = chatQ('[data-presence-dot]');
    var presenceLabel = chatQ('[data-presence-label]');
    var presenceWrap = chatQ('[data-presence]');
    function renderPresence(s) {
      if (ext('presence', s) || !presenceDot || !presenceLabel || !presenceWrap) return;
      var status = s.status || 'offline';
      // sr-only kept so the row stays accessible-only — visual presence
      // is now communicated by the green dot on operator avatars.
      presenceWrap.className = 'presence sr-only status-' + status;
      presenceLabel.textContent = s.label || '';
    }
    function paintPresence() { renderPresence(ctx.headerPresence()); }
    /** Nothing known about the team: the stylesheets show no "online" dot (`data-avail`). */
    function markAvail() {
      if ((ctx.config.availability || {}).unknown) panel.setAttribute('data-avail', 'unknown');
      else panel.removeAttribute('data-avail');
    }
    presenceStore.subscribe(markAvail);
    markAvail();
    presenceStore.subscribe(paintPresence);
    chatStore.subscribe(paintPresence);
    paintPresence();

    // LIFECYCLE CONTRACT: init() ONLY mounts. It never opens the panel.
    // A silent Smart Engagement preload must leave the widget closed; the
    // loader explicitly calls instance.open() when the visitor asked for it.
    shellStore.set({ isOpen: false, mounted: true });
    panel.classList.remove('visible');
    if (launcher) launcher.classList.remove('open');


    // ─── Tab switching ───
    var tabs = panel.querySelectorAll('.tab');
    Array.prototype.forEach.call(tabs, function (tab) {
      tab.addEventListener('click', function () {
        shellStore.set({ activeTab: tab.getAttribute('data-tab') });
        Array.prototype.forEach.call(tabs, function (t2) { t2.classList.remove('active'); });
        tab.classList.add('active');
        renderBody();
        // NOTE: do NOT force inputBar visibility here. renderBody() is the
        // single source of truth — it hides the composer when pre-chat is
        // required, when the offline contact-fallback form owns the input,
        // or when on the help tab. Forcing 'flex' would re-show the composer
        // for an unidentified visitor (pre-chat bypass bug).
        if (shellStore.get().activeTab === 'chat'
            && identityStore.get().loaded
            && !contextualNeedsPrechat()) {
          restoreDraftToInput();
        }
      });
    });

    // ─── Composer state driven by transport store ───
    function applyComposerState() {
      if (!msgInput || !sendBtn) return;
      var conn = transportStore.get().connectionState;
      // Phase 5 — composer is also gated by availability:
      //   - liveChatEnabled === false       → never enable
      //   - away with offline_mode capture_message, the leave-a-message form
      //     owns a new human thread (renderBody hides the composer); an
      //     existing thread and an AI chat keep theirs
      // The connection never closes it: while it is being made the visitor
      // writes and sends, and the message waits, said in words on its
      // bubble, and goes by itself once connected (chatUI.flushQueued).
      var pState = presenceStore.get();
      var availOk = pState.liveChatEnabled !== false;
      var canSend = shellStore.get().activeTab === 'chat' && availOk;
      // A locked composer is styled by its renderer (`.input-bar.is-locked`).
      var locked = ext('locked');
      if (locked) canSend = false;
      msgInput.disabled = !canSend;
      sendBtn.disabled = !canSend;
      var waits = conn !== 'idle' && !chatUI.canSend();
      var tip = locked ? '' : !canSend ? t('chatUnavailableTip') : waits ? t('connectingComposerTip') : '';
      if (tip) {
        msgInput.setAttribute('title', tip);
        sendBtn.setAttribute('title', tip);
      } else {
        msgInput.removeAttribute('title');
        sendBtn.removeAttribute('title');
      }
      // Dimmed only when it cannot be used, never for the connection.
      sendBtn.style.opacity = canSend || locked ? '' : '0.5';
      msgInput.style.opacity = canSend || locked ? '' : '0.7';
    }
    transportStore.subscribe(applyComposerState);
    shellStore.subscribe(applyComposerState);
    presenceStore.subscribe(applyComposerState);

    // ─── Draft preservation (in-memory only, per-conversation) ───
    // Drafts live in chatStore.drafts keyed by conversationId. Before a
    // conversation exists we use DRAFT_PENDING_KEY as a temporary scope and
    // migrate the text to the real cid as soon as one is assigned. This keeps
    // drafts isolated between conversations and survives offline/reconnect,
    // tab switches, and panel close/open within the same page session.
    // No localStorage, no cookies, no auto-resend.
    function currentDraftKey() {
      var cid = chatStore.get().conversationId;
      return cid || DRAFT_PENDING_KEY;
    }
    function getDraftFor(key) {
      var d = chatStore.get().drafts || {};
      return d[key] || '';
    }
    function setDraftFor(key, value) {
      var d = chatStore.get().drafts || {};
      if (d[key] === value) return;
      var next = {};
      for (var k in d) if (Object.prototype.hasOwnProperty.call(d, k)) next[k] = d[k];
      if (value) next[key] = value; else delete next[key];
      chatStore.set({ drafts: next });
    }
    function syncDraftFromInput() {
      if (!msgInput) return;
      setDraftFor(currentDraftKey(), msgInput.value);
    }
    function restoreDraftToInput() {
      // A past conversation (history) has no composer to fill.
      if (!msgInput || isPastChat()) return;
      var d = getDraftFor(currentDraftKey());
      if (msgInput.value !== d) msgInput.value = d;
      try { syncComposerDraftState(); } catch (_) {}
      try { autosizeComposer(); } catch (_) {}
    }
    // ─── Visitor typing emit (throttled to ≤1 publish per 2s) ───
    // Realtime-only; if no realtime driver is active the call becomes a no-op
    // server-side and the operator simply doesn't see typing.
    var lastTypingSent = 0;
    function maybeEmitTyping() {
      var cid = chatStore.get().conversationId;
      if (!cid) return;
      if (transportStore.get().connectionState !== 'online') return;
      // Phase 6C — drop typing client-side when policy suppresses it.
      // Server-side suppression is the backstop; this just avoids the
      // round-trip when we know it'll be dropped.
      if (Policy.typingSuppressed()) return;
      var now = Date.now();
      if (now - lastTypingSent < 2000) return;
      lastTypingSent = now;
      // Backend route: PUT /api/widget/action with action='typing' publishes
      // an ephemeral envelope on ws:<workspace>:conv:<cid>. Best-effort.
      try {
        // Typing is best-effort and very high-frequency. Wrap with the
        // token manager so an expired token does not silently swallow
        // typing for the rest of the session, but still swallow errors.
        ctx.fetchWith(ctx.apiBase + '/api/widget/action', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'typing',
            workspace_id: ctx.workspaceId,
            conversation_id: cid,
            visitor_id: identityStore.get().visitorId || undefined,
            session_id: identityStore.get().sessionId || undefined,
          }),
        }).catch(function () {});
      } catch (_) {}
    }
    // Design §5 composer state: mic shows only while the draft is empty,
    // send only once there is something to send.
    //
    // A finished upload counts as "something to send" — trySend() has always
    // accepted an attachment with no text, but the send button is hidden
    // while `has-draft` is off, so an attachment-only message had no visible
    // way to be sent (only a blind Enter on an empty composer worked).
    function syncComposerDraftState() {
      if (!inputBar || !msgInput) return;
      var att = attachmentStore.get();
      var has = !!String(msgInput.value || '').trim()
        || (att.status === 'ready' && !!att.attachmentId);
      inputBar.classList.toggle('has-draft', has);
      syncCharsLeft();
    }
    // What is left of the limit, in the locale's digits, once it is near;
    // reaching it is said to a screen reader once.
    var inputWrapEl = chatQ('[data-input-wrap]');
    var charsLimitSaid = false;
    function syncCharsLeft() {
      if (!msgInput || !inputWrapEl) return;
      var left = MESSAGE_MAX_CHARS - String(msgInput.value || '').length;
      if (left > CHARS_LEFT_SHOW) {
        inputWrapEl.removeAttribute('data-chars-left');
        charsLimitSaid = false;
        return;
      }
      var label = Math.max(0, left);
      try { label = new Intl.NumberFormat(numberLocale()).format(label); } catch (_) {}
      inputWrapEl.setAttribute('data-chars-left', String(label));
      if (left <= 0 && !charsLimitSaid) {
        charsLimitSaid = true;
        srAnnouncer.textContent = t('msgFailLong');
      }
    }
    attachmentStore.subscribe(function () {
      try { syncComposerDraftState(); } catch (_) {}
    });

    // ─── Composer autosize ───
    // The textarea ships with `rows="1"` and a CSS max-height, but nothing
    // ever grew it: a multi-line draft scrolled inside a single-line box.
    // Grow with the content up to the stylesheet's max-height, then let it
    // scroll — and collapse straight back after a send clears the value.
    var COMPOSER_MIN_H = 0;
    function autosizeComposer() {
      if (!msgInput) return;
      try {
        if (!COMPOSER_MIN_H) {
          COMPOSER_MIN_H = parseFloat(getComputedStyle(msgInput).minHeight) || msgInput.offsetHeight || 0;
        }
        var maxH = parseFloat(getComputedStyle(msgInput).maxHeight);
        msgInput.style.height = 'auto';
        var next = msgInput.scrollHeight;
        if (isFinite(maxH) && maxH > 0) next = Math.min(next, maxH);
        if (COMPOSER_MIN_H) next = Math.max(next, COMPOSER_MIN_H);
        msgInput.style.height = next + 'px';
        // Only scroll once the box has actually stopped growing.
        msgInput.style.overflowY = (isFinite(maxH) && msgInput.scrollHeight > maxH) ? 'auto' : 'hidden';
      } catch (_) {}
    }
    if (msgInput) {
      msgInput.addEventListener('input', function () {
        syncDraftFromInput(); maybeEmitTyping(); syncComposerDraftState(); autosizeComposer();
      });
      // Measured again once it has a width (it is filled while the panel is
      // still closed), and when that changes: its hint may take two lines.
      if (typeof ResizeObserver === 'function') {
        var composerWidth = 0;
        new ResizeObserver(function () {
          var width = msgInput.clientWidth;
          if (width === composerWidth) return;
          composerWidth = width;
          if (width) autosizeComposer();
        }).observe(msgInput);
      }
    }

    // Migrate pending draft → real conversationId the moment one is assigned.
    var __lastSeenCid = chatStore.get().conversationId;
    chatStore.subscribe(function (s) {
      if (s.conversationId && s.conversationId !== __lastSeenCid) {
        var pending = (s.drafts || {})[DRAFT_PENDING_KEY];
        if (pending && !(s.drafts || {})[s.conversationId]) {
          var next = {};
          for (var k in s.drafts) {
            if (Object.prototype.hasOwnProperty.call(s.drafts, k) && k !== DRAFT_PENDING_KEY) {
              next[k] = s.drafts[k];
            }
          }
          next[s.conversationId] = pending;
          chatStore.set({ drafts: next });
        }
        __lastSeenCid = s.conversationId;
      }
    });

    // ─── Send handler ───
    /**
     * The composer's send; or, with `words` (ctx.startWith), those alone
     * through the same gates: what the visitor typed, attached or quoted and
     * has not sent stays where it is. True once they are on their way.
     */
    function trySend(words) {
      if (!msgInput || isPastChat()) return;
      var own = typeof words !== 'string'; // (a click hands its event)
      var text = own ? msgInput.value.trim() : words;
      var att = attachmentStore.get();
      var hasReadyAttach = own && att.status === 'ready' && att.attachmentId;
      if (!text && !hasReadyAttach) return;
      if (own && att.status === 'uploading') return; // wait for upload to finish
      if (!identityStore.get().loaded) return;
      // No connection check: without one the message waits on its bubble
      // and goes by itself once connected (chatUI.sendMessage, flushQueued).
      // Contextual pre-chat gate (spec §4) — must match renderBody()'s own
      // decision exactly, not the raw field-presence identity.needsPrechat().
      // Using the raw check here meant every send silently no-op'd (just
      // re-rendered) for any AI-active/no-prechat-needed visitor with
      // owner-configured prechat fields, since needsPrechat() alone knows
      // nothing about the AI_CHAT flow that legitimately skips the form —
      // exactly the "I can type but nothing sends" bug report.
      var sendState = deriveChatTabState();
      if (sendState.name === ENTRY_FLOW_STATE.PRECHAT_FOR_HUMAN || sendState.name === ENTRY_FLOW_STATE.HANDOFF_PRECHAT) {
        // (A guided flow makes room for the form, and comes back after it.)
        flows.ask();
        renderBody();
        return;
      }
      // Written in a guided flow with nobody there: the leave-a-message form, with these words.
      if (sendState.name === ENTRY_FLOW_STATE.OFFLINE_CONTACT && flows.shows() && text) {
        if (own) {
          msgInput.value = '';
          try { syncComposerDraftState(); autosizeComposer(); } catch (_) {}
          setDraftFor(currentDraftKey(), '');
        }
        flows.away(text);
        return;
      }
      if (own) {
        msgInput.value = '';
        try { syncComposerDraftState(); } catch (_) {}
        try { autosizeComposer(); } catch (_) {}
        setDraftFor(currentDraftKey(), '');
      }
      if (transport.hasCapability && transport.hasCapability('supportsTyping')) {
        transport.sendTyping({ conversationId: chatStore.get().conversationId });
      }
      var attachmentId = hasReadyAttach ? att.attachmentId : null;
      // Phase 6b — optimistic attachment shown in the bubble immediately.
      // Same id, same metadata; the server-canonical record will replace
      // it on the next poll/history merge (de-duped by message id).
      var optimisticAtt = hasReadyAttach ? {
        id: att.attachmentId,
        file_name: att.fileName,
        mime_type: att.mimeType,
        size_bytes: att.sizeBytes,
        kind: (att.mimeType && /^image\//.test(att.mimeType)) ? 'image'
          : (att.mimeType && /^audio\//.test(att.mimeType)) ? 'audio' : 'file',
      } : null;
      if (hasReadyAttach) resetAttachment();
      // Forwarded/quoted context travels inside the message body so the
      // operator (and any channel bridge) sees exactly what was quoted —
      // unchanged, existing behavior. `replyToMessageId` ADDITIONALLY
      // persists a real, queryable reply relationship server-side (see
      // server/routes/widget.ts); the text-embedded quote above is what
      // still renders it correctly everywhere (send, realtime, poll,
      // history) without depending on that column being read back.
      var outText = text;
      var replyToId = null;
      if (own && pendingQuote && pendingQuote.text) {
        var qLine = String(pendingQuote.text).replace(/\s*\n+\s*/g, ' ').trim();
        if (pendingQuote.author) qLine = pendingQuote.author + ': ' + qLine;
        // The quote never pushes the message past the server's limit: it is
        // shortened to the room the visitor's own text leaves (and left out
        // when there is none; the reply link still travels).
        var room = MESSAGE_MAX_CHARS - text.length - 4;
        if (qLine.length > room) qLine = room > 1 ? qLine.slice(0, room - 1) + '…' : '';
        if (qLine) outText = '> ' + qLine + '\n\n' + text;
        replyToId = pendingQuote.id || null;
        setPendingQuote(null);
      }
      chatUI.sendMessage(outText, renderBody, attachmentId, optimisticAtt, replyToId);
      try {
        if (sendState.aiOwnsThread) showAiThinking();
      } catch (_) {}
      return true;
    }
    if (sendBtn) sendBtn.addEventListener('click', trySend);
    if (msgInput) msgInput.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.shiftKey) return;
      // An IME (Turkish/CJK/emoji keyboards, Android autocorrect) uses Enter
      // to COMMIT the composition. Sending on that keystroke swallows the
      // word the visitor was still composing. `keyCode === 229` is the
      // pre-`isComposing` signal browsers still emit.
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      trySend();
    });

    // ─── Render dispatcher ───
    //
    // Loading UX contract (Core side):
    //  * Core NEVER paints loading copy ("Loading…", "Searching…") and never
    //    builds template markup. It asks the active presentation for a
    //    skeleton by a normalized view key and renders whatever comes back.
    //  * A skeleton is a COLD-BOOT affordance PER SURFACE. Once a given
    //    surface has shown real content, later refreshes of THAT surface keep
    //    the content on screen and the only signal is the template's footer
    //    indicator (`data-conn-state`). Surfaces the visitor has not opened
    //    yet still get their own first-paint skeleton.
    //  * If the template implements no skeleton, nothing is painted — the
    //    visitor sees an empty surface rather than technical text.
    var usableByView = {};

    /** Normalized skeleton key for the surface currently owning the body. */
    function currentViewKey() {
      var tab = (shellStore.get() || {}).activeTab || 'home';
      if (tab === 'help') return 'articles';
      return tab;
    }

    /** Marks that a real, non-skeleton surface has been painted. */
    function markUsableContent(view) { usableByView[view || currentViewKey()] = true; }


    /**
     * Which composer controls the real frame is about to mount. Mirrors
     * chatFrameHtml's own gating exactly — a skeleton that guessed a
     * different control set would shift the composer the moment Core
     * replaced it.
     */
    function composerSkeletonCaps() {
      try {
        var cfg = ctx.config || {};
        var attachCfg = cfg.attachments || {};
        var composerCfg = cfg.composer || {};
        var micSupported = !!(typeof navigator !== 'undefined' && navigator.mediaDevices
          && navigator.mediaDevices.getUserMedia && typeof window.MediaRecorder === 'function');
        return {
          attachments: attachCfg.enabled === true,
          voiceNotes: attachCfg.voiceNotesEnabled === true && micSupported,
          emoji: composerCfg.emojiEnabled !== false,
        };
      } catch (_) { return {}; }
    }

    function skeletonFor(view) {
      if (!Presentation || typeof Presentation.skeletonHtml !== 'function') return '';
      try {
        return Presentation.skeletonHtml(view, {
          // `config.rtl` never existed — nothing in the loader or the server
          // config ever set it — so every skeleton painted LTR and then
          // flipped when the real, locale-derived view arrived. Derive it the
          // same way every real render does.
          rtl: widgetDir(ctx) === 'rtl',
          fields: prechatFieldCount(),
          chatEnabled: chatEnabled,
          composer: composerSkeletonCaps(),
        }) || '';
      } catch (_) { return ''; }
    }

    /** Best-effort count of asked pre-chat fields, for a same-height form. */
    function prechatFieldCount() {
      try {
        var pc = (ctx.config && ctx.config.preChat) || {};
        var n = 0;
        if (pc.askName) n++;
        if (pc.askEmail) n++;
        if (pc.askPhone) n++;
        if (pc.askMessage) n++;
        return n || 2;
      } catch (_) { return 2; }
    }

    /**
     * Paints the cold-boot skeleton for `view`. A refresh over content this
     * surface already showed is a no-op: never replace real content with a
     * skeleton. Every surface keeps its own first-paint budget.
     */
    function renderLoading(view) {
      if (!body) return;
      var key = view || currentViewKey() || 'chat';
      if (usableByView[key]) return;
      var html = skeletonFor(key);
      if (!html) return;
      __paintedSkeleton = true;
      body.innerHTML = html;
      // One-shot crossfade marker consumed by the next real render.
      try { body.classList.add('wy-crossfade'); } catch (_) {}
    }

    // The department list could not be read: the chat goes on without the
    // picker, and the list is asked again every DEPT_RETRY_MS while the chat
    // is on screen with nothing said and nothing being written, so the picker
    // never takes the place of the visitor's own words. Only an answer
    // repaints: another failure leaves the form or field they are on alone.
    var DEPT_RETRY_MS = 15000;
    var deptRetryTimer = null;
    var deptRetrying = false;
    function formTyped() {
      return !!body && Array.prototype.some.call(
        body.querySelectorAll('[data-fb], [data-prechat]'), function (el) { return el.value !== (el.defaultValue || ''); }) || !!body && chatUI.forms.typed(body);
    }
    function visitorWriting() { return !!(msgInput && msgInput.value.trim()) || formTyped(); }
    /** The chat already has a thread (a new tab of an open conversation: its department was given with its first message). */
    function chatBegun() {
      return !!(chatStore.get().conversationId || (chatStore.get().messages || []).length);
    }
    function retryDepartments(resolution) {
      if (deptRetrying || deptRetryTimer) return;
      deptRetryTimer = setTimeout(function () {
        deptRetryTimer = null;
        var sh = shellStore.get();
        if (!sh.isOpen || sh.activeTab !== 'chat' || chatBegun() || visitorWriting()) return;
        deptRetrying = true;
        resolveDepartmentMode('chat', true).then(function (r) {
          deptRetrying = false;
          if (r.failed) retryDepartments(r);
          else if (shellStore.get().isOpen && !visitorWriting()) renderBody();
        });
      }, Math.max(0, (resolution.at || 0) + DEPT_RETRY_MS - Date.now()));
    }

    // Phase 8H — Department gate. Returns true when the gate rendered
    // (caller must NOT render any further body content for this pass).
    // Resolves the channel-specific mode lazily; while in-flight shows
    // a brief loading state and re-renders on completion.
    function renderDepartmentGateIfNeeded(channel) {
      var ch = channel === 'audio' || channel === 'video' ? channel : 'chat';
      var s = departmentStore.get();
      var resolution = s.modes && s.modes[ch];
      if (!resolution) {
        // Not yet resolved — kick fetch (no-op if already inflight) and
        // show the cold-boot skeleton. When resolution arrives the
        // subscriber re-renders with real content.
        renderLoading();
        resolveDepartmentMode(ch);
        return true;
      }
      var begun = ch === 'chat' && chatBegun();
      // General mode → never gates anything.
      if (resolution.mode === 'general') {
        if (resolution.failed && ch === 'chat' && !begun) retryDepartments(resolution);
        return false;
      }
      // Single mode → resolver auto-binds selectedId. No UI step needed.
      if (resolution.mode === 'single') return false;
      // Multi mode — show selector unless visitor already picked one, or
      // the chat has begun.
      if (s.selectedId || begun) return false;
      renderDepartmentPicker(channel, resolution);
      // Who is online now, at most a minute old (the store's change repaints).
      if (Date.now() - (resolution.at || 0) > 60000 && !(s._inflight && s._inflight[ch])) resolveDepartmentMode(ch, true);
      return true;
    }

    var __DEPT_ICONS = {
      chat:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
      audio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92Z"/></svg>',
      video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>',
    };
    function renderDepartmentPicker(channel, resolution) {
      if (!body) return;
      var depts = (resolution && resolution.visible_departments) || [];
      // Every word in the visitor's language (Core's dictionary), and each
      // department nobody answers right now marked (`online` from the
      // server: chat only; a call department is listed only when someone
      // can take the call).
      var subtitle = t(channel === 'audio' ? 'deptAudio' : channel === 'video' ? 'deptVideo' : 'deptChat');
      var html = '<div class="dept-picker" role="group" aria-label="' + Util.escapeHtml(t('deptGroup')) + '">' +
        '<h3 class="dept-picker__title">' + Util.escapeHtml(t('deptTitle')) + '</h3>' +
        '<p class="dept-picker__subtitle">' + Util.escapeHtml(subtitle) + '</p>' +
        '<div class="dept-picker__list">';
      var capNames = { chat: t('chat'), audio: t('voiceCall'), video: t('videoCall') };
      for (var i = 0; i < depts.length; i++) {
        var d = depts[i];
        if (!d || !d.id) continue;
        var caps = d.capabilities || {};
        var capHtml = '';
        ['chat', 'audio', 'video'].forEach(function (c) {
          if (caps[c]) capHtml += '<span class="dept-option__cap" title="' + Util.escapeHtml(capNames[c]) + '">' + __DEPT_ICONS[c] + '</span>';
        });
        var away = d.online === false;
        html += '<button type="button" class="dept-option' + (away ? ' is-offline' : '') + '" data-dept-id="' + Util.escapeHtml(d.id) + '">' +
          '<span class="dept-option__name">' + Util.escapeHtml(d.name || t('team')) + '</span>' +
          (away ? '<span class="dept-option__status">' + Util.escapeHtml(t('deptOffline')) + '</span>' : '') +
          '<span class="dept-option__caps" aria-hidden="true">' + capHtml + '</span>' +
        '</button>';
      }
      html += '</div></div>';
      // On a page as the others: the shop's name and the way back home.
      body.innerHTML = Presentation.pageHtml ? Presentation.pageHtml(html) : html;
      var btns = body.querySelectorAll('[data-dept-id]');
      Array.prototype.forEach.call(btns, function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.getAttribute('data-dept-id');
          if (!id) return;
          deptSelect(id, channel);
          renderBody();
        });
      });
      // Hide composer while picker is shown.
      if (inputBar) inputBar.style.display = 'none';
    }

    // Re-render body when department state changes (mode resolves, or user
    // selects). Only redraw if currently visible to avoid wasted paints.
    /**
     * A chat header drawn once (`default`): its lines, online and away, say
     * what they would say now: the chosen department's own reply time, when
     * the team is back, the neutral words.
     */
    function renewHeadLines() {
      var said = chatFrame && Presentation.chatFrameHtml ? chatFrame.querySelectorAll('.wy-head-sub') : [];
      if (!said.length) return;
      var now = treeOf(Presentation.chatFrameHtml(shellVm)).querySelectorAll('.wy-head-sub');
      if (now.length === said.length) Array.prototype.forEach.call(said, function (el, i) {
        if (el.textContent !== now[i].textContent) el.textContent = now[i].textContent;
      });
    }
    presenceStore.subscribe(renewHeadLines);
    departmentStore.subscribe(function () {
      renewHeadLines();
      if (shellStore.get().isOpen && !deptRetrying) renderBody();
    });

    // ─── Phase 3 — AI Agent pre-chat intro ───
    // Fire-and-forget POST to /api/widget/ai-agent/intro after the visitor
    // completes pre-chat. Backend is authoritative — it decides whether to
    // send (enabled + auto mode + ai_intro_enabled) and dedupes by
    // conversation/session. We additionally guard locally against double
    // calls within the same tab (re-renders, visibilitychange).
    // P0-E — the local guard is THREAD-SCOPED, not tab-scoped. A boolean
    // meant "one intro per page load", so a visitor who started a second
    // conversation never got greeted. The key is the conversation id, or
    // the literal 'fresh' slot while a new thread is still being created.
    var __aiIntroKeys = {};

    // The dedupe slot is derived from the canonical epoch, so two successive
    // fresh intents can never share a slot (P0-E) and a slot can never be
    // confused across threads.
    function aiIntroKey() {
      var s = chatStore.get() || {};
      if (ConvEpoch.isFresh() || s.freshIntent === true) return 'fresh:' + ConvEpoch.get();
      return 'conv:' + (ConvEpoch.activeId() || s.conversationId || 'pending');
    }
    /**
     * P0-AI — the ONE condition under which a visitor-facing AI greeting may
     * be requested. A greeting claims "the AI can answer you", so it is only
     * honest when the AI will ACTUALLY converse: gates passed (introCapable),
     * a resolvable provider (providerReady) and a real visitor-facing mode
     * (visitorFacing). `introCapable` alone must never put the visitor into
     * an AI-owned experience — that produced a greeting followed by silence
     * when no provider was configured.
     * Every entry flow (chat_open, prechat_submit, future ones) funnels here.
     */
    function canRequestVisitorAiIntro() {
      var ai = ctx.config && ctx.config.aiAgent;
      return !!(
        ai &&
        ai.visitorFacing === true &&
        ai.providerReady === true &&
        ai.introCapable === true &&
        ai.introEnabled !== false
      );
    }
    function requestAiAgentIntro(source) {
      // Fail-closed even if a future call site forgets the guard.
      if (!canRequestVisitorAiIntro()) {
        Util.log('[Widget AI Agent] intro suppressed (AI not visitor-facing)', source || 'auto');
        return;
      }
      // A conversation the visitor opens with their own words (goCurrent's
      // `noIntro`) is not greeted ahead of them.
      if (introHold || noIntroEpoch === ConvEpoch.get()) return;
      // A greeting opens a NEW conversation: never one that exists.
      var cur = chatStore.get() || {};
      if (cur.conversationId && !(ConvEpoch.isFresh() || cur.freshIntent === true)) return;
      var key = aiIntroKey();
      if (__aiIntroKeys[key]) {

        Util.log('[Widget AI Agent] intro skipped (already requested for this thread)', key);
        return;
      }
      __aiIntroKeys[key] = true;
      // P0-2 — dedupe alone is not enough: the intro RESPONSE mutates active
      // conversation state, so it must be generation-safe. Capture the epoch
      // at request time and drop the whole response when it no longer matches.
      var startEpoch = ConvEpoch.get();
      var snap = chatStore.get() || {};
      var forceNew = ConvEpoch.isFresh() || snap.freshIntent === true;

      // P0-F — while a fresh intent is armed we must NOT hand the server a
      // conversation id, and we must tell it not to resolve an existing one.
      var conversationId = forceNew ? null : (snap.conversationId || null);
      var identitySnap = identityStore.get() || {};
      var sessionId = identitySnap.sessionId || identitySnap.session_id || null;
      Util.log('[Widget AI Agent] intro requested', { source: source || 'auto', conversationId: conversationId, forceNew: forceNew, locale: ctx.locale });

      ctx.fetchWith(ctx.apiBase + '/api/widget/ai-agent/intro', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversation_id: conversationId || undefined,
          force_new_conversation: forceNew || undefined,
          session_id: sessionId || undefined,
          locale: ctx.locale || undefined,
          // Draw it, write nothing: the server stores its own copy before
          // the visitor's first message (POST /message `ai_intro`). An older
          // backend answers as it always did (its row, adopted below).
          preview: true,
        }),
      })

        .then(function (r) {
          // A server-side failure (5xx/4xx) is a RETRYABLE outcome, exactly
          // like a network error: free this thread's slot now so the next
          // entry into the chat view can try again instead of leaving the
          // visitor permanently ungreeted.
          if (!r || r.ok !== true) { delete __aiIntroKeys[key]; }
          return r.json().catch(function () { return {}; });
        })
        .then(function (resp) {
          Util.log('[Widget AI Agent] intro response', { sent: resp && resp.sent, reason: resp && resp.reason });
          // P0-2 — the visitor started/opened another conversation while the
          // intro was in flight. This greeting belongs to a dead context:
          // never adopt its conversation id, never paint its bubble.
          if (!ConvEpoch.valid(startEpoch)) {
            Util.log('[Widget AI Agent] intro dropped (stale epoch)', startEpoch);
            return;
          }
          if (!resp || resp.sent !== true) {
            // One conversation: the visitor's live one (another tab or
            // device started it) is this thread, never a second one.
            if (resp && resp.reason === 'conversation_live' && adoptLive(resp.conversationId, 'open')) return;
            // Adopt conversationId even on already_sent so the next message
            // lands in the same conversation. This is a REAL fresh thread id
            // when force_new_conversation was requested, so it also disarms
            // the fresh intent.
            if (resp && resp.conversationId && !chatStore.get().conversationId) {
              chatStore.set({ conversationId: resp.conversationId, freshIntent: false });
              try { if (transport && transport.subscribeConversation) transport.subscribeConversation(resp.conversationId); } catch (_) {}
            }
            return;
          }
          if (!resp.body) return;
          try {
            var s = chatStore.get();
            // The preview's greeting (no row yet) is a fresh thread's, before
            // the visitor writes: after that, it would land under their words.
            var local = resp.preview === true;
            if (local && (s.conversationId || (s.messages || []).some(function (m) { return m && m.sender === 'visitor'; }))) return;
            // Adopt the (possibly newly-created) conversationId so the
            // visitor's first message goes into the same conversation.
            var patch = {};
            if (resp.conversationId && resp.conversationId !== s.conversationId) {
              patch.conversationId = resp.conversationId;
              patch.freshIntent = false;
            }

            var msgs = (s.messages || []).slice();
            var seenIds = Object.assign({}, s.seenIds || {});
            // ─── Dedup: skip if intro already in store ───
            var localId = resp.messageId || ('ai-intro-local-' + Date.now());
            var isDup = false;
            for (var i = 0; i < msgs.length; i++) {
              var m = msgs[i];
              var meta = m && m.metadata;
              if (m && m.__id === localId) { isDup = true; break; }
              if (meta && (meta.source === 'ai_agent_intro' || meta.source === 'ai_agent_intro_local')) {
                isDup = true;
                break;
              }
            }
            if (isDup) {
              Util.log('[Widget AI Agent] intro deduped');
              if (Object.keys(patch).length) {
                chatStore.set(patch);
                try { if (patch.conversationId && transport && transport.subscribeConversation) transport.subscribeConversation(patch.conversationId); } catch (_) {}
              }
              return;
            }
            msgs.push({
              body: resp.body,
              sender: 'operator',
              senderType: 'ai',
              senderName: aiOwnName('ai', resp.agentName) || aiFallbackName(t, 'ai'),
              senderAvatar: resp.agentLogoUrl || null,
              time: new Date(),
              __id: localId,
              status: null,
              // Drawn from the preview: POST /message carries `ai_intro`, and
              // the server's copy takes this bubble's place (mergeIncoming).
              introLocal: local || undefined,
              introLocale: local ? (ctx.locale || null) : undefined,
              metadata: { source: resp.messageId || local ? 'ai_agent_intro' : 'ai_agent_intro_local' },
            });
            // Mark as seen so the inevitable poll/history echo of the same
            // messageId does not duplicate the bubble.
            if (resp.messageId) seenIds[resp.messageId] = true;
            patch.messages = msgs;
            patch.seenIds = seenIds;
            chatStore.set(patch);
            try { if (patch.conversationId && transport && transport.subscribeConversation) transport.subscribeConversation(patch.conversationId); } catch (_) {}
            // Force an immediate re-render — chatStore listeners debounce
            // through renderBody, but we want zero-delay paint of the intro.
            try { renderBody(); } catch (_) {}
            try { var __h2 = chatScrollHost(); if (__h2) __h2.scrollTop = __h2.scrollHeight; } catch (_) {}
            Util.log('[Widget AI Agent] intro rendered immediately');
          } catch (_) {}
        })
        .catch(function (err) {
          // Reset THIS thread's slot so a future re-attempt is possible
          // (e.g. transient network); other threads keep their own state.
          delete __aiIntroKeys[key];
          Util.log('[Widget AI Agent] intro failed', err && err.message);
        });

    }

    // Keep the header brand slot in sync with the active tab: operator
    // avatars while chatting, workspace logo (when enabled) elsewhere.
    function syncHeaderBrand() {
      try {
        var logoEl = panel.querySelector('[data-header-logo]');
        if (logoEl) logoEl.hidden = false;
      } catch (_) {}
    }

    // View chrome — the active template renders its OWN header for every
    // full-screen view (home / list / help / article / pre-contact); the
    // shell's chat header belongs to the chat view only. Core exposes the
    // current view on the panel so templates can style per-view, and never
    // makes template-specific decisions itself.
    function syncViewChrome(key) {
      try { panel.setAttribute('data-view', key); } catch (_) {}
      if (key !== 'chat') unmountChatFrame();
    }

    // Mount/unmount the single chat view. Mounting never rebuilds the frame,
    // so composer/attachment/voice/reply/emoji bindings stay live.
    function mountChatFrame() {
      if (!body || !chatFrame) return null;
      if (chatFrame.parentNode !== body) {
        body.innerHTML = '';
        body.appendChild(chatFrame);
      }
      // Scroll tracking has to be (re)armed whenever the frame is live, and
      // the pill re-evaluated after the new content has been laid out.
      try {
        bindJumpScrollTracking();
        syncJumpButton();
        requestAnimationFrame(syncJumpButton);
      } catch (_) {}
      return chatMessagesHost;
    }
    function unmountChatFrame() {
      try {
        if (chatFrame && chatFrame.parentNode) chatFrame.parentNode.removeChild(chatFrame);
      } catch (_) {}
      // Another surface owns the body now — the pill must not survive it.
      try { if (jumpBtn) jumpBtn.hidden = true; } catch (_) {}
    }

    function switchTab(key) {
      // One conversation: a past one read in the chat goes when the visitor does.
      if (key !== 'chat' && pastInStore()) dropPast();
      if (key === 'home' || key === 'help') kbUI.again();
      syncViewChrome(key);
      if (shellStore.get().activeTab === key) { renderBody(); return; }
      shellStore.set({ activeTab: key });
      try {
        var allT = panel.querySelectorAll('.tab');
        Array.prototype.forEach.call(allT, function (t2) {
          t2.classList.toggle('active', t2.getAttribute('data-tab') === key);
        });
      } catch (_) {}
      renderBody();
      if (key === 'chat' && identityStore.get().loaded && !contextualNeedsPrechat()) {
        restoreDraftToInput();
      }
    }

    // ─── Visitor conversation list (server-backed) ───
    // GET /api/widget/conversations returns ONLY the conversations that
    // belong to this visitor. Core owns the state; the template owns markup.
    var conversationsStore = createStore({ loaded: false, loading: false, items: [], error: false });
    // Automatic retry after a failed load. `conversationsRetryTimer` holds
    // AT MOST ONE pending timer — scheduleConversationsRetry() is a no-op if
    // one is already armed, and the callback clears the handle before it
    // does anything else. This is deliberately the ONLY thing (besides an
    // explicit user retry, see retryConversationsLoad()) allowed to
    // re-attempt loadConversations() after a failure: the render path
    // itself (renderBodyInner()) never re-invokes it once `error` is set —
    // see that guard for why this is what actually prevents the
    // render→load→render recursion a prior version of this code had.
    //
    // Bounded exponential backoff — 15s, 30s, 60s, 120s, then capped at
    // 300s — instead of a fixed 15s loop, so a sustained outage doesn't
    // keep hammering the endpoint every 15 seconds indefinitely.
    var CONVERSATIONS_RETRY_BASE_MS = 15000;
    var CONVERSATIONS_RETRY_MAX_MS = 300000;
    var conversationsRetryTimer = null;
    var conversationsConsecutiveFailures = 0;
    // Set only while an automatic (never manual) retry is deferred because
    // the tab is hidden — see fireConversationsAutoRetry().
    var conversationsVisibilityHandler = null;

    /** failure #1 → 15s, #2 → 30s, #3 → 60s, #4 → 120s, #5+ → 300s (cap).
     * Reads conversationsConsecutiveFailures as it stands at call time —
     * callers must increment it first. */
    function conversationsNextRetryDelay() {
      var exp = Math.max(0, conversationsConsecutiveFailures - 1);
      return Math.min(CONVERSATIONS_RETRY_MAX_MS, CONVERSATIONS_RETRY_BASE_MS * Math.pow(2, exp));
    }

    /**
     * BCP47 tag for the active widget locale. Persian dates are Jalali, or
     * Gregorian (Persian digits stay) when the bootstrap's calendar hint says
     * so (the International edition; shared/widgetTemplates.ts).
     */
    function localeTag(calendar) {
      var l = String(ctx.locale || 'en').toLowerCase().split('-')[0];
      if (l === 'fa') {
        if (!calendar) return 'fa-IR';
        return ctx.config && ctx.config.calendar === 'gregorian' ? 'fa-IR-u-ca-gregory' : 'fa-IR-u-ca-persian';
      }
      return languageOf(ctx.locale).intl;
    }

    /**
     * Localized relative time for the thread list. Uses Intl.RelativeTimeFormat
     * so Persian renders "۵ دقیقه پیش" instead of a raw latin "5m", and falls
     * back to a localized absolute date for anything older than a month.
     */
    function relativeTimeLabel(iso) {
      try {
        var ts = new Date(iso).getTime();
        if (!isFinite(ts)) return '';
        var diff = Math.max(0, Date.now() - ts);
        var mins = Math.floor(diff / 60000);
        if (mins < 1) return t('convJustNow') !== 'convJustNow' ? t('convJustNow') : 'now';
        var hrs = Math.floor(mins / 60);
        var days = Math.floor(hrs / 24);
        if (days >= 30) {
          return new Date(ts).toLocaleDateString(localeTag(true), {
            month: 'short', day: 'numeric',
            year: days >= 365 ? 'numeric' : undefined,
          });
        }
        var value, unit;
        if (mins < 60) { value = -mins; unit = 'minute'; }
        else if (hrs < 24) { value = -hrs; unit = 'hour'; }
        else if (days < 7) { value = -days; unit = 'day'; }
        else { value = -Math.floor(days / 7); unit = 'week'; }
        if (typeof Intl !== 'undefined' && Intl.RelativeTimeFormat) {
          return new Intl.RelativeTimeFormat(localeTag(), { numeric: 'auto' }).format(value, unit);
        }
        return Math.abs(value) + unit.charAt(0);
      } catch (_) { return ''; }
    }


    /**
     * Describe a message that carries only an attachment.
     *
     * Its body is empty, so previewing the body alone made the list claim
     * "no messages yet" about a conversation the visitor had just sent a
     * photo to. The server sends the KIND and who sent it; the sentence is
     * written here, in the visitor's language.
     */
    function attachmentPreviewText(kind, outbound) {
      var suffix = kind === 'image' ? 'Image'
        : kind === 'audio' ? 'Audio'
        : kind === 'video' ? 'Video'
        : 'File';
      var key = (outbound ? 'wySent' : 'wyReceived') + suffix;
      return t(key) || '';
    }

    var convRows = [];  // the list as the server last sent it (a language switch words it again)
    function mapConversationVm(c) {
      var preview = c.preview || '';
      // Which way the line reads: by its first letter where someone wrote it,
      // as the widget where the sentence is the widget's own.
      var own = !preview;
      // A system row ("Your message is in the support queue.") comes as its
      // kind (server/routes/widget.ts): the sentence is the visitor's
      // language, never the stored English `preview`.
      if (c.systemKind) {
        var systemText = systemRowText(t, ctx.locale, c.systemKind, c.systemMeta);
        if (systemText) { preview = systemText; own = true; }
      }
      if (!preview && c.attachmentKind) {
        preview = attachmentPreviewText(c.attachmentKind, !!c.outbound);
      }
      var vm = {
        id: c.id,
        status: c.status,
        preview: preview,
        previewDir: own ? widgetDir(ctx) : 'auto',
        unreadCount: badgeOf(c),
        timeLabel: relativeTimeLabel(c.lastMessageAt || c.updatedAt),
      };
      ext('conv', vm, c);
      return vm;
    }

    /**
     * The ONLY thing allowed to call this after the very first attempt is
     * either this timer or an explicit user retry (retryConversationsLoad)
     * — see the render-path guard in renderBodyInner() for why that
     * invariant is what keeps this whole lifecycle recursion-free.
     */
    function scheduleConversationsRetry() {
      if (conversationsRetryTimer) return; // at most one scheduled retry, ever
      conversationsRetryTimer = setTimeout(function () {
        conversationsRetryTimer = null;
        fireConversationsAutoRetry();
      }, conversationsNextRetryDelay());
    }

    /** An AUTOMATIC retry (never a manual one) defers while the tab is
     * hidden — there is no point spending a request the visitor cannot see
     * the result of — and fires exactly once as soon as it becomes visible
     * again, without re-applying backoff (the wait itself already served
     * as this attempt's delay). */
    function fireConversationsAutoRetry() {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        if (conversationsVisibilityHandler) return; // already waiting on one
        conversationsVisibilityHandler = function () {
          if (document.visibilityState === 'hidden') return;
          document.removeEventListener('visibilitychange', conversationsVisibilityHandler);
          conversationsVisibilityHandler = null;
          runConversationsRetryRequest();
        };
        document.addEventListener('visibilitychange', conversationsVisibilityHandler);
        return;
      }
      runConversationsRetryRequest();
    }

    function runConversationsRetryRequest() {
      loadConversations(function () {
        var activeTab = shellStore.get().activeTab;
        if (activeTab === 'home' || activeTab === 'list') renderBody();
      });
    }

    /** Explicit user "Retry" tap: bypass backoff AND the hidden-tab defer,
     * make exactly one request right now. Cancels any pending automatic
     * timer or visibility-wait so the mechanisms never both fire for the
     * same failure — and if this request itself fails, it counts as just
     * another consecutive failure (loadConversations()'s own catch handles
     * that uniformly, whatever triggered the attempt). */
    function retryConversationsLoad() {
      if (conversationsRetryTimer) {
        clearTimeout(conversationsRetryTimer);
        conversationsRetryTimer = null;
      }
      if (conversationsVisibilityHandler) {
        document.removeEventListener('visibilitychange', conversationsVisibilityHandler);
        conversationsVisibilityHandler = null;
      }
      runConversationsRetryRequest();
    }

    function loadConversations(onDone) {
      if (!chatEnabled) {
        // Chat is off for this workspace: there is no thread list to fetch.
        if (!(conversationsStore.get() || {}).loaded) {
          conversationsStore.set({ loaded: true, loading: false, error: false, items: [] });
        }
        Util.activeHint(false);
        if (onDone) onDone();
        return;
      }

      var st = conversationsStore.get();
      if (st.loading) { if (onDone) onDone(); return; }
      conversationsStore.set({ loading: true });
      // No visitor_id on the wire: the server resolves identity solely from
      // the signed HttpOnly `dvsid` cookie and ignores any client-sent id.
      var url = ctx.apiBase + '/api/widget/conversations?workspace_id=' +
        encodeURIComponent(ctx.workspaceId || '') + (operatorQ() ? '&operator=1' : '');
      ctx.fetchWith(url, { method: 'GET' })
        .then(function (r) {
          if (!r.ok) {
            // Read the sanitized public body (status + server `code` only —
            // never raw DB detail) for the gs:debug diagnostic below.
            return r.json().catch(function () { return null; }).then(function (body) {
              var e = new Error('http_' + r.status);
              e.status = r.status;
              e.code = (body && body.code) || null;
              throw e;
            });
          }
          return r.json();
        })
        .then(function (data) {
          // A success resets backoff entirely — the NEXT future failure
          // (whenever it happens) starts again from the base 15s delay,
          // never resuming from wherever the count left off.
          conversationsConsecutiveFailures = 0;
          listAt = Date.now();
          if (conversationsRetryTimer) { clearTimeout(conversationsRetryTimer); conversationsRetryTimer = null; }
          if (conversationsVisibilityHandler) {
            document.removeEventListener('visibilitychange', conversationsVisibilityHandler);
            conversationsVisibilityHandler = null;
          }
          var rows = data && data.conversations ? data.conversations : [];
          noteConvMeta(rows);
          convRows = rows;
          rows.forEach(function (c) { if (c && tickets) tickets.told(c.id, c.status); });
          conversationsStore.set({
            loaded: true,
            loading: false,
            error: false,
            items: rows.map(mapConversationVm),
          });
          syncUnreadFromList(rows);
          if (onDone) onDone();
        })
        .catch(function (err) {
          conversationsConsecutiveFailures += 1;
          // gs:debug-gated only. SAFE fields alone: no token, no visitor/
          // session/contact id, no headers, no raw DB error.
          Util.warn('conversations_load_failed', {
            operation: 'conversations_load',
            status: (err && err.status) || null,
            code: (err && err.code) || null,
            failureCount: conversationsConsecutiveFailures,
            nextRetryMs: conversationsNextRetryDelay(),
          });
          conversationsStore.set({
            // Deliberately NOT loaded:true — a genuine failure (non-2xx,
            // network error) must never be reported as "this visitor has no
            // conversations". Existing items (if any, from a prior
            // successful load) are kept rather than blanked, so a transient
            // failure on refresh doesn't erase a list the visitor already
            // saw. Further attempts happen ONLY via scheduleConversationsRetry
            // (one bounded automatic retry, exponential backoff) or an
            // explicit user retry — never by the render path re-invoking
            // this function.
            loading: false,
            error: true,
          });
          scheduleConversationsRetry();
          if (onDone) onDone();
        });
    }

    /**
     * When the server stored the newest line the visitor was sent and has on
     * screen. With none that has a time (a greeting drawn from its preview is
     * stored just before the first message), their own newest one (0: none).
     */
    function shownUpTo() {
      var last = 0;
      var own = 0;
      (chatStore.get().messages || []).forEach(function (m) {
        if (m.sender !== 'visitor') { if (m.serverAt > last) last = m.serverAt; }
        else if (m.serverAt > own) own = m.serverAt;
      });
      return last || own;
    }

    // Durable read marker so the unread badge reflects reality across
    // reloads and devices. Fire-and-forget; failure just leaves the badge.
    // `leaving`: the page goes, and the request has to outlive it.
    function markConversationRead(conversationId, leaving) {
      if (!conversationId) return;
      // Its lines are not in yet: owed until they are (threadWaited below).
      if (threadWaits() && String(chatStore.get().conversationId) === String(conversationId)) {
        readOwed[conversationId] = 1;
        return;
      }
      delete readOwed[conversationId];
      readLastAt = Date.now();
      var shownAt = String(chatStore.get().conversationId) === String(conversationId) ? shownUpTo() : 0;
      try {
        ctx.fetchWith(ctx.apiBase + '/api/widget/conversations/' +
          encodeURIComponent(conversationId) + '/read', {
          method: 'POST',
          keepalive: !!leaving,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(shownAt
            ? { workspace_id: ctx.workspaceId, shown_at: new Date(shownAt).toISOString() }
            : { workspace_id: ctx.workspaceId }),
        }).then(function () {
          var cs = conversationsStore.get();
          if (convMeta[conversationId]) convMeta[conversationId].unreadReplies = 0;
          conversationsStore.set({
            items: (cs.items || []).map(function (c) {
              return c.id === conversationId ? Object.assign({}, c, { unreadCount: 0 }) : c;
            }),
          });
          ctx.tabs.tell({ v: 1, t: 'read', cid: String(conversationId), at: shownAt });
        }).catch(function () {});
      } catch (_) {}
    }

    // The marker follows what the visitor sees. The server counts a thread's
    // replies after it as unread (the launcher's badge and preview on the
    // next page view, the operator's "Seen"), so replies the visitor read
    // where they landed are marked too: one that comes into the thread open
    // in view, the replies a thread had when the panel opens on it, the
    // first lines of a conversation the visitor just started. `readOwed`
    // holds the threads with replies the marker may not cover yet. At most
    // one request every few seconds: it names the time of the newest line
    // shown (`shown_at`, the server's own), so the last one covers every
    // reply before it and none that has not come.
    var readOwed = {};
    var readTimer = null;
    var readLastAt = 0;
    function readInView() {
      var s = shellStore.get();
      return !!s.isOpen && s.activeTab === 'chat' && !(typeof document !== 'undefined' && document.hidden);
    }
    /** The thread on screen has no history yet: on its way, or it did not come. */
    function threadWaits() { return !!chatStore.get().historyLoading || chatUI.threadMissing(); }
    var threadWaited = threadWaits();
    chatStore.subscribe(function () {
      var waits = threadWaits();
      if (waits === threadWaited) return;
      threadWaited = waits;
      if (waits || !readInView()) return;
      clearUnreadForActive();
      var cid = chatStore.get().conversationId;
      if (cid && readOwed[cid]) markConversationRead(cid);
    });
    function markSeenSoon(cid, delay) {
      if (cid) readOwed[cid] = 1;
      if (readTimer) return;
      readTimer = setTimeout(function () {
        readTimer = null;
        var active = chatStore.get().conversationId;
        if (active && readOwed[active] && readInView()) markConversationRead(active);
      }, Math.max(delay || 0, readLastAt + 4000 - Date.now()));
    }
    // The visitor leaves (the next page, another tab) while a marker waits:
    // it goes at once, or the next page counts a reply they read as unread.
    // `seen`: the thread was in view up to this moment.
    function markSeenNow(seen) {
      if (!readTimer) return;
      clearTimeout(readTimer);
      readTimer = null;
      var active = chatStore.get().conversationId;
      if (seen && active && readOwed[active] && !threadWaits() && shownUpTo()) markConversationRead(active, true);
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('pagehide', function () { markSeenNow(readInView()); });
    }

    // Explicit "+ / start new conversation": detach the current thread and
    // arm Core's fresh intent so nothing can resurrect it, then let the
    // first message (or the AI intro) create the real new thread.
    function startNewConversation() {
      try { if (chatUI.startNewConversation) chatUI.startNewConversation(); }
      catch (_) {
        ConvEpoch.bump('start_new_conversation_fallback', { fresh: true });
        chatStore.set({ freshIntent: true, conversationId: null, messages: [], seenIds: {}, aiThinking: false });
      }
      // With several departments, a new conversation is a new choice of one.
      var deptState = departmentStore.get();
      if (deptState.modes && deptState.modes.chat && deptState.modes.chat.mode === 'multi' && deptState.selectedId) {
        departmentStore.set({ selectedId: null, selectedFromCh: null });
      }
      switchTab('chat');
      // renderBody() fires requestAiAgentIntro('chat_open') for the AI_CHAT
      // entry flow; because the intro guard is keyed by the conversation
      // epoch (P0-E/P0-2), the new conversation gets its own greeting.

    }

    // Opening an existing thread = make it the active conversation and go
    // to chat. Explicit selection always wins over a pending fresh intent
    // and always loads THAT conversation's history (P0-C).
    // `opts.markRead === false` restores a thread WITHOUT claiming the
    // visitor has seen it. Boot-time resume into a closed panel needs that:
    // silently clearing the unread marker on every page navigation would
    // destroy the badge that tells the visitor an operator replied.
    // `opts.past` (one conversation): a past one, read from history. Its
    // history is loaded and the transport left as it is, so the current
    // conversation keeps its frames (unread, toast) meanwhile; that one's
    // messages still on their way are parked (chatUI.park) until it is back.
    // `opts.behind` (one conversation): restored behind another surface (no
    // tab change, no read marker).
    function openConversation(conversationId, opts) {
      if (!conversationId) { startNewConversation(); return; }
      var markRead = !(opts && opts.markRead === false);
      var past = !!(opts && opts.past);
      var current = chatStore.get().conversationId;
      // The past one on screen is now the one to write in (reopened meanwhile): it takes the transport.
      if (current === conversationId && !past && pastInStore()) {
        pastShown = null;
        underCid = null;
        try { transport.subscribeConversation(conversationId); } catch (_) {}
      }
      if (current !== conversationId) {
        var wasPast = pastInStore();
        // A past one is read with the transport left on the conversation it
        // was on; a past one on screen was never subscribed.
        if (current && !past && !wasPast) {
          try { if (transport && transport.unsubscribeConversation) transport.unsubscribeConversation(current); } catch (_) {}
        }
        if (past && !wasPast) {
          underCid = current || null;
          chatUI.park(current);
          // Nobody types in a past one (a typing row up for this one goes).
          if (typingRow) typingRow.hidden = true;
          ext('typing');
        }
        if (!past) underCid = null;
        pastShown = past ? conversationId : null;
        // From a read-only thread to a writable one or back: the chat's
        // skeleton until its history is in, never the other one's lines.
        if (past !== wasPast) usableByView.chat = false;
        // P0-1/P0-3 — new active context. Anything still in flight for the
        // previous thread (history, intro, send) is now stale by epoch.
        ConvEpoch.bump('open_conversation', { conversationId: conversationId });
        // A different thread's scroll position says nothing about this one:
        // start it following the newest message, like any freshly opened chat.
        try { chatUI.resetScrollAnchor(); } catch (_) {}
        chatStore.set({
          freshIntent: false,
          conversationId: conversationId,
          messages: [],
          seenIds: {},
          aiThinking: false,
          historyLoading: true,
        });
        if (!past) {
          try { if (transport && transport.subscribeConversation) transport.subscribeConversation(conversationId); } catch (_) {}
        }

        try {
          chatUI.loadConversationHistory(conversationId, function () {
            // What waited for this thread while a past one was read.
            if (oneChat() && !past) {
              var cur = currentConversation();
              chatUI.unpark(conversationId, !!cur && String(cur.id) === String(conversationId), repaintChat);
            }
            chatStore.set({ historyLoading: false });
            if (shellStore.get().activeTab === 'chat') renderBody();
          }, past);
        } catch (_) { chatStore.set({ historyLoading: false }); }
      }
      if (opts && opts.behind) return;
      if (markRead) markConversationRead(conversationId);
      switchTab('chat');
      // The thread is on screen now, even with no tab change (from a past
      // one): the replies counted for it meanwhile are seen.
      if (oneChat()) seenInView();
    }

    // A thread restored into a CLOSED panel still owes its read marker; it
    // is flushed the moment the visitor actually looks at the conversation.
    var __pendingReadCid = null;
    function flushPendingRead() {
      if (!__pendingReadCid) return;
      var s = shellStore.get();
      if (!s.isOpen || s.activeTab !== 'chat') return;
      var cid = __pendingReadCid;
      __pendingReadCid = null;
      markConversationRead(cid);
    }

    // ─── One current conversation (a renderer drawing `pastBarHtml`) ───
    // The visitor writes in ONE conversation, the current one, the first of:
    //   (0) one this tab started that the list does not know yet;
    //   (1) the newest live one: open, pending or resolved (a resolve takes
    //       it out of the operator's Inbox only; owner, 2026-10-24);
    //   (2) the newest closed one with an answer they have not seen;
    //   (3) the closed one this tab showed as current (`heldCid`, the
    //       per-tab hint), for half an hour after it ended or was first shown;
    // else a fresh thread (no row until its first message, which goes with
    // force_new_conversation). Every other conversation the visitor wrote
    // in is history: the list view, where an older live one opens writable
    // and a closed one read-only (`pastCid`), the composer's place taken by
    // the renderer's `pastBarHtml`. Nothing offers a second, parallel
    // conversation. The mode is the renderer's (it draws the past bar),
    // never a feature flag: a renderer without one keeps the old model.
    // A ticket that was closed is never the current one: it is read-only at
    // once, and goes on in a follow-up (createTickets).
    function oneChat() { return !!Presentation && typeof Presentation.pastBarHtml === 'function'; }
    var CHAT_GRACE_MS = 30 * 60000;
    var pastCid = null;
    var pastShown = null;    // the past conversation on screen (never subscribed)
    var underCid = null;     // meanwhile, the conversation it took the place of (null: a fresh thread)
    var chatFrom = 'home';   // where the chat's back goes (home, help)
    var listFrom = 'home';   // where the history's back goes (home, help, chat)
    var listAt = 0;
    var listTry = 0;
    // Per conversation, from the list: endedAt, unreadReplies, hasVisitorMessage, updatedAt.
    var convMeta = {};
    var goWait = null;       // goCurrent's options while the list is on its way
    var goThen = null;       // { e: epoch, f }: run once that thread's history is in
    var introHold = false;   // goCurrent({ noIntro }) under way
    var noIntroEpoch = -1;
    function convItems() { return ((conversationsStore && conversationsStore.get()) || {}).items || []; }
    function convItem(id) {
      return convItems().filter(function (c) { return String(c.id) === String(id); })[0] || null;
    }
    function metaOf(c) { return convMeta[c.id] || {}; }
    /** What the rules read of each row (no view-model keys), with an older backend's fallbacks. */
    function noteConvMeta(rows) {
      convMeta = {};
      rows.forEach(function (c) {
        if (!c || !c.id) return;
        convMeta[c.id] = {
          endedAt: c.endedAt !== undefined ? c.endedAt : c.status === 'closed' ? c.updatedAt : null,
          unreadReplies: Number(c.unreadReplies != null ? c.unreadReplies : c.unreadCount) || 0,
          hasVisitorMessage: c.hasVisitorMessage !== false,
          updatedAt: c.updatedAt || null,
        };
      });
    }
    /** Live for the visitor: only a close ends a conversation. */
    function liveConv(c) { return !!c && /^(open|pending|resolved)$/.test(c.status); }
    /** The team's (or the AI's) answers the visitor has not seen; an older backend: every unread row. */
    function repliesOf(c) { var r = metaOf(c).unreadReplies; return Number(r != null ? r : c.unreadCount) || 0; }
    /** A row's unread count (badge, list): a live one's every unread row, an ended one's answers only. */
    function badgeOf(c) {
      return Number(oneChat() && !liveConv(c) && c.unreadReplies != null ? c.unreadReplies : c.unreadCount) || 0;
    }
    /** Rule 3: this tab's ended one, half an hour after it ended or was first shown here. */
    function graceConv(c) {
      var m = metaOf(c);
      return !liveConv(c) && String(c.id) === String(heldCid) &&
        Date.now() < Math.max(Date.parse(m.endedAt || m.updatedAt) || 0, Number(heldAt) || 0) + CHAT_GRACE_MS;
    }
    /** The store holds a past conversation (read in another's place, never subscribed). */
    function pastInStore() {
      return pastShown != null && String(chatStore.get().conversationId) === String(pastShown);
    }
    /** The conversation this tab writes in: the store's, or the one a past conversation took the place of. */
    function ownCid() {
      if (!pastInStore()) return chatStore.get().conversationId;
      var pk = chatUI.parked();
      return underCid || pk && pk.cid || null;
    }
    function currentConversation() {
      var cid = ownCid();
      if (cid && String(cid) !== String(pastCid) && !convItem(cid) && !closedTicket(cid)) {
        var last = pastInStore() ? chatUI.parked() : (chatStore.get().messages || []).filter(function (m) { return m.body; }).pop();
        return { id: cid, status: 'open', preview: last ? String(last.body) : '', unreadCount: 0, timeLabel: '' };
      }
      var items = convItems().filter(function (c) { return !closedTicket(c.id); });
      return items.filter(liveConv)[0] ||
        items.filter(function (c) { return !liveConv(c) && repliesOf(c) > 0; })[0] ||
        items.filter(graceConv)[0] || null;
    }
    /**
     * History: every conversation but the current one, and none the visitor
     * never wrote in, unless it is live or holds an unseen answer (an
     * operator's outreach): an answer is never out of reach.
     */
    function pastConversations() {
      var cur = currentConversation();
      return convItems().filter(function (c) {
        return (metaOf(c).hasVisitorMessage !== false || liveConv(c) || repliesOf(c) > 0) && !(cur && String(cur.id) === String(c.id));
      });
    }
    function pastUnread() {
      return pastConversations().reduce(function (n, c) { return n + repliesOf(c); }, 0);
    }
    function closedTicket(cid) { return !!tickets && tickets.closed(cid); }
    /** The thread on screen was opened from history. */
    function fromHistory() {
      return oneChat() && pastCid != null && String(chatStore.get().conversationId) === String(pastCid);
    }
    /** It is read, not written in. */
    function isPastChat() { return fromHistory() || oneChat() && closedTicket(chatStore.get().conversationId); }
    /**
     * A live conversation, or an ended one with an unseen answer: the loader's
     * `gs_active`. A resolved one quiet for longer than the inactivity close
     * allows (48 h at most) keeps no hint: it is still the visitor's, but no
     * page needs the runtime booted for it until it is opened.
     */
    function activeNow() {
      var cid = ownCid();
      return convItems().some(function (c) {
        return repliesOf(c) > 0 || liveConv(c) && (c.status !== 'resolved' || Date.now() - (Date.parse(metaOf(c).updatedAt) || 0) < 48 * 3600000);
      }) || !!cid && !convItem(cid);
    }
    /** Nothing is current: a fresh thread from the start, never the server's latest one adopted. */
    function armFresh() {
      if (chatStore.get().conversationId || ConvEpoch.isFresh()) return;
      ConvEpoch.bump('fresh_start', { fresh: true });
      chatStore.set({ freshIntent: true });
    }
    /**
     * A fresh thread the visitor has not written in takes the live
     * conversation the server names (an operator's outreach, the visitor's
     * own from another tab or device): its history, the transport on it.
     * Never an ended one.
     */
    function adoptLive(cid, status) {
      var s = chatStore.get();
      if (!oneChat() || !cid || !liveConv({ status: status }) || s.conversationId || !chatUI.isForcingNewConversation() ||
        s.messages.some(function (m) { return m.sender === 'visitor'; })) return false;
      chatStore.set({ freshIntent: false, conversationId: cid, messages: [], seenIds: {}, historyLoading: true });
      transport.subscribeConversation(cid);
      chatUI.loadConversationHistory(cid, function () {
        chatStore.set({ historyLoading: false });
        renderBody();
      });
      return true;
    }
    function adoptCurrent() {
      var c = currentConversation();
      if (liveConv(c)) adoptLive(c.id, c.status);
    }
    /**
     * Every "chat" door (the tab, home's card and button, help, Smart, the
     * past bar): the current conversation, else a fresh thread. `opts`:
     * `noIntro` (no AI greeting ahead of the visitor's own words) and
     * `then` (once that thread is on screen). Before the list is in, it
     * waits for it, once.
     */
    function goCurrent(opts) {
      opts = opts || {};
      var tab = shellStore.get().activeTab;
      if (tab === 'home' || tab === 'help') chatFrom = tab;
      pastCid = null;
      if (!chatEnabled) { openHistory(tab); return; }
      var st = conversationsStore.get() || {};
      if (!st.loaded && !st.error) {
        // A door pressed meanwhile never drops what the visitor wrote (`then`).
        if (!goWait || opts.then) goWait = opts;
        if (!st.loading) loadConversations();
        return;
      }
      var c = currentConversation();
      introHold = !!opts.noIntro;
      try {
        if (c) openConversation(c.id);
        // A fresh thread already up stays as it is (its greeting is not asked twice).
        else if (!chatStore.get().conversationId && chatUI.isForcingNewConversation()) switchTab('chat');
        else { leavePastStore(); startNewConversation(); chatUI.unpark(null, true, repaintChat); }
      } finally { introHold = false; }
      // From a closed ticket: what was typed for it stays with it.
      if (tab === 'chat') restoreDraftToInput();
      if (opts.noIntro) noIntroEpoch = ConvEpoch.get();
      if (!opts.then) return;
      // Whichever path loads that thread's history (this one, its adoption, a
      // `continued` answer): the subscriber below runs it once it is in.
      if (c && chatStore.get().historyLoading) goThen = { e: ConvEpoch.get(), f: opts.then };
      else opts.then();
    }
    chatStore.subscribe(function () {
      if (!goThen || chatStore.get().historyLoading) return;
      var g = goThen;
      goThen = null;
      if (g.e === ConvEpoch.get()) g.f();
    });
    function repaintChat() { if (shellStore.get().activeTab === 'chat') renderBody(); }
    /**
     * The store lets go of a past conversation (never subscribed) for a fresh
     * thread: the conversation it took the place of, no longer current, is left.
     */
    function leavePastStore() {
      if (!pastInStore()) return;
      if (underCid) { try { transport.unsubscribeConversation(underCid); } catch (_) {} }
      pastCid = null;
      pastShown = null;
      underCid = null;
      chatStore.set({ conversationId: null });
    }
    /**
     * A past conversation leaves the screen for another surface (back to
     * the list, home, help, the panel closed): the current one, or a fresh
     * thread, is the store's again behind it, so its frames, its adoption
     * of an outreach and its parked messages carry on as anywhere else.
     */
    function dropPast() {
      var c = currentConversation();
      if (c) { pastCid = null; openConversation(c.id, { behind: true }); return; }
      leavePastStore();
      chatUI.startNewConversation();
      chatUI.unpark(null, true, repaintChat);
    }
    function openHistory(from) {
      listFrom = from === 'chat' || from === 'help' ? from : 'home';
      switchTab('list');
    }
    /** The list as the server last gave it is refreshed on home, history and opening (a conversation started, answered or closed since). */
    function refreshListSoon(tab) {
      var st = conversationsStore.get() || {};
      var cid = ownCid();
      if (!oneChat() || !st.loaded || st.loading || st.error || Date.now() - listTry < 5000) return;
      if (Date.now() - listAt < 30000 && !(cid && !convItem(cid))) return;
      listTry = Date.now();
      loadConversations(function () { if (shellStore.get().activeTab === tab) renderBody(); });
    }
    /** The conversation this tab first shows as current (the panel open) is held: written once (rule 3). */
    function holdShown() {
      var cid = chatStore.get().conversationId;
      var sh = shellStore.get();
      var cur = oneChat() && cid && sh.isOpen && sh.activeTab === 'chat' && !isPastChat() && currentConversation();
      if (!cur || String(cur.id) !== String(cid) || String(cid) === String(heldCid)) return;
      heldCid = cid;
      heldAt = Date.now();
      __persistViewHint();
    }
    conversationsStore.subscribe(function (s) {
      if (!oneChat() || s.loading) return;
      if (s.loaded) {
        Util.activeHint(activeNow());
        // A live one the list now shows (another tab's, an outreach) is a fresh thread's.
        adoptCurrent();
      }
      if (!s.loaded && !s.error) return;
      var o = goWait;
      goWait = null;
      if (o) goCurrent(o);
    });
    // What runtime-ext.js and runtime-late.js read (the chat bar's back and ⋯):
    // only in this mode, so they test for it.
    if (oneChat()) ctx.convNav = {
      goCurrent: goCurrent,
      openHistory: openHistory,
      past: isPastChat,
      pastCount: function () { return pastConversations().length; },
      pastUnread: pastUnread,
      back: function () { return fromHistory() ? 'list' : chatFrom; },
      // A past thread's day (its row's time label), for its header.
      when: function () { var c = isPastChat() && convItem(chatStore.get().conversationId); return c ? c.timeLabel || '' : ''; },
    };

    // Generic navigation is PANEL-LEVEL event delegation: any view the
    // presentation layer renders — now or later — gets [data-view],
    // [data-view-back] and [data-conversation-open] for free, including the
    // chat frame that is mounted/unmounted dynamically.
    function bindPanelNavigation(root) {
      if (!root) return;
      /**
       * A navigation trigger is something INSIDE the delegation root — never
       * the root itself.
       *
       * The panel carries `data-view` as a state marker for CSS (see
       * syncViewChrome), and `Node.contains()` reports an element as
       * containing itself, so `closest('[data-view]')` used to resolve to the
       * panel for EVERY click anywhere in the widget. That made the handler
       * call preventDefault() on all of them. Buttons with their own JS
       * handlers did not care, which is why it went unnoticed — but it
       * silently killed every native default in the panel: the attach
       * button's file picker never opened, and the powered-by link never
       * navigated.
       */
      function trigger(target, selector) {
        var el = target.closest(selector);
        return (el && el !== root && root.contains(el)) ? el : null;
      }
      root.addEventListener('click', function (ev) {
        var target = ev.target;
        if (!target || !target.closest) return;
        var back = trigger(target, '[data-view-back]');
        if (back) {
          try { ev.preventDefault(); } catch (_) {}
          var backTarget = back.getAttribute('data-view-back') || 'home';
          // From an article a guided flow opened, back to its step; from a
          // ticket's thread, back to the tickets.
          if (flows.returns() || tickets.returns()) return;
          // P1 — generic in-view back. A view can ask for a real step back
          // ("back") instead of naming a tab; the owning sub-UI decides what
          // that means (article -> results/list). If nothing can step back,
          // fall through to the view's declared parent tab.
          if (backTarget === 'back') {
            var handled = false;
            try { handled = !!(kbUI.goBack && kbUI.goBack()); } catch (_) {}
            if (handled) return;
            backTarget = back.getAttribute('data-view-back-fallback') || 'home';
          }
          // One conversation: Core decides where back goes (whatever the
          // renderer's markup names): the chat to where it was opened from,
          // a past thread to the history, the history to where it was
          // opened from (the current conversation when that was the chat).
          var atTab = oneChat() && shellStore.get().activeTab;
          if (atTab === 'chat') { if (fromHistory()) openHistory(listFrom); else switchTab(chatFrom); return; }
          if (atTab === 'list') { if (listFrom === 'chat') goCurrent(); else switchTab(listFrom); return; }
          switchTab(backTarget);
          return;
        }

        var open = trigger(target, '[data-conversation-open]');
        if (open) {
          try { ev.preventDefault(); } catch (_) {}
          var openId = open.getAttribute('data-conversation-open');
          if (oneChat()) {
            // The current conversation opens as itself and an older live one
            // writable; a closed one is history, read-only.
            var cur = currentConversation();
            var from = shellStore.get().activeTab;
            pastCid = cur && String(cur.id) === String(openId) || liveConv(convItem(openId)) ? null : openId;
            if (!pastCid && (from === 'home' || from === 'help')) chatFrom = from;
          }
          openConversation(openId, { past: !!pastCid });
          return;
        }
        if (oneChat() && trigger(target, '[data-chat-current]')) { goCurrent(); return; }
        var view = trigger(target, '[data-view]');
        if (view) {
          try { ev.preventDefault(); } catch (_) {}
          var viewKey = view.getAttribute('data-view');
          if (oneChat() && viewKey === 'chat') { goCurrent(); return; }
          if (oneChat() && viewKey === 'list') { openHistory(shellStore.get().activeTab); return; }
          switchTab(viewKey);
        }
      });
    }
    // One listener on the panel covers every view, including the chat frame
    // (which is always mounted inside the panel when it is visible).
    bindPanelNavigation(panel);

    // Navigation is delegated (above). Runs right after home or the list is
    // painted, before Core binds that view's own controls: the renderer
    // features' bindings (runtime-ext.js).
    function bindViewHooks(el) { ext('view', el); }


    // Purely a function of conversationsStore's current state — it does NOT
    // itself decide whether to (re)load. That decision lives in exactly one
    // place, renderBodyInner()'s 'list' branch, so there is a single call
    // site for loadConversations() and no risk of this function's own
    // render triggering another load (the bug a prior version of this code
    // had: this function used to call loadConversations() itself here,
    // whose retry callback called this function again, recursing
    // synchronously whenever the load kept failing).
    function renderConversationList() {
      if (!body) return;
      var cs = conversationsStore.get();
      var listVm = {
        rtl: widgetDir(ctx) === 'rtl',
        loading: cs.loading && !cs.loaded,
        conversations: cs.items,
        error: !!cs.error,
        chatEnabled: chatEnabled,
      };
      // One conversation: the list is history (never the current one), its
      // back where the visitor came from.
      if (oneChat()) { listVm.conversations = pastConversations(); listVm.back = listFrom; }
      body.innerHTML = Presentation.conversationListHtml ? Presentation.conversationListHtml(listVm) : '';
      bindViewHooks(body);
      // Every "start a chat" control of the view (one in the shipped
      // `default`; a template may draw more).
      Array.prototype.forEach.call(body.querySelectorAll('[data-home-action="chat"]'), function (newBtn) {
        newBtn.addEventListener('click', function () { if (oneChat()) goCurrent(); else startNewConversation(); });
      });
      var retryBtn = body.querySelector('[data-home-action="conversations-retry"]');
      if (retryBtn) {
        retryBtn.addEventListener('click', function () { retryConversationsLoad(); });
      }
    }

    /**
     * The team away with "show only the offline message", nobody (the AI
     * neither) to answer: a new conversation cannot start, so nothing offers
     * one. The words to show in its place; '' otherwise. A full monthly quota
     * has its own form (deriveChatTabState).
     */
    function offlineNotice() {
      var p = presenceStore.get();
      var ai = config.aiAgent;
      if ((p.status !== 'offline' && p.status !== 'unavailable') || p.offlineMode !== 'show_offline_message'
          || (ai && ai.suppressGreeting === true) || ctx.__quotaFull === true
          || (config.availability && config.availability.quota_full === true)) return '';
      return offlineMessageOf(config) || t('offlineNotice');
    }
    /** The same, for a visitor with no conversation to go on with (a list that did not come does not say so). */
    function noChatToOffer() {
      var list = conversationsStore.get() || {};
      if (list.error && !list.loaded) return '';
      return (oneChat() ? currentConversation() : (list.items || []).length) ? '' : offlineNotice();
    }

    // Same contract as renderConversationList() above: pure render of
    // current store state, never itself a loadConversations() call site.
    function renderHome() {
      // A card's video that plays holds a repaint back until it stops; a
      // renderer feature may too (a field mid-composition).
      if (!body) return;
      if (cardVideo()) { cardsHeld = true; return; }
      if (ext('hold')) return;
      // The open list of languages is not taken from under the visitor.
      if (langListOpen()) { langHeld = true; return; }
      var langFocus = langUi && langUi.node.contains(shadowRoot.activeElement);
      var pState = presenceStore.get();
      var kbState = kbStore.get() || {};
      var convState = conversationsStore.get() || {};
      var homeVm = {
        rtl: widgetDir(ctx) === 'rtl',
        isOnline: pState.status === 'online' && pState.liveChatEnabled !== false,
        // Read anew each time: a change of language brings the team in it.
        teamMembers: Array.isArray(config.teamMembers) ? config.teamMembers.slice(0, 4) : [],
        categories: kbState.categories || [],
        articles: kbState.articles || [],
        conversations: convState.items || [],
        conversationsError: !!convState.error,
        headerTitle: headerTitle,
        kbEnabled: !!kbEnabled && !kbNone(),
        chatEnabled: chatEnabled,
        primaryColor: ctx.primaryColor,
        welcomeMessage: welcomeMessage,
        showTeamAvatars: config.showTeamAvatars !== false,
        smartSurface: smartSurface,
      };
      // Help's list did not come: home keeps the way into it (`default` draws
      // its section from the articles), where it can be asked for again.
      if (homeVm.kbEnabled && kbState.error && !homeVm.articles.length) homeVm.kbFailed = true;
      // One conversation: home shows the current one (or none), how many are
      // history and the answers unseen there.
      if (oneChat()) {
        var cur = currentConversation();
        homeVm.conversations = cur ? [cur] : [];
        homeVm.pastCount = pastConversations().length;
        homeVm.pastUnread = pastUnread();
      }
      // The offline message in the place of the start button (`default`'s
      // home says it as its welcome; t1 and t2 draw `notice`).
      var notice = chatEnabled && noChatToOffer();
      if (notice) { homeVm.chatEnabled = false; homeVm.welcomeMessage = notice; homeVm.notice = ownText(notice, ctx.locale); }
      var back = chatUI.forms.hold(body);
      body.innerHTML = Presentation.homeHtml(homeVm);
      bindViewHooks(body);
      bindHomeDoors(body);
      var retryBtn = body.querySelector('[data-home-action="conversations-retry"]');
      if (retryBtn) {
        retryBtn.addEventListener('click', function () { retryConversationsLoad(); });
      }

      var seeAll = body.querySelector('[data-home-action="help"]');
      if (seeAll) seeAll.addEventListener('click', function () { switchTab('help'); });
      Array.prototype.forEach.call(body.querySelectorAll('[data-home-cat]'), function (el) {
        el.addEventListener('click', function () { switchTab('help'); });
      });
      bindSmartSurface(body.querySelector('.smart-home-card'), smartSurface);
      homeChat = !!homeVm.chatEnabled;
      ctx.markTopics();
      placeHomeEnd();
      if (langFocus) focusLanguage();
      back();
    }

    /** Home's ways into the chat and into an article, wherever `root` draws them. */
    function bindHomeDoors(root) {
      Array.prototype.forEach.call(root.querySelectorAll('[data-home-action="chat"]'), function (ctaBtn) {
        ctaBtn.addEventListener('click', function () {
          // A contact card may start a guided flow (runtime-home.js).
          if (flows.start(ctaBtn.getAttribute('data-home-flow'))) return;
          // The CTA does what it says. Beside any earlier thread every
          // template labels it as a new one ("New conversation", "Send a
          // new message", "Start chat" under a finished thread): it starts
          // one, never reopening an old thread's history (a live thread has
          // its own "continue" control). With no thread at all it simply
          // opens the chat. With one conversation, it is that one (or a fresh thread).
          if (oneChat()) { goCurrent(); return; }
          var hasThread = ((conversationsStore.get() || {}).items || []).length > 0;
          if (hasThread) { startNewConversation(); return; }
          chatStore.set({ conversationId: chatStore.get().conversationId });
          switchTab('chat');
        });
      });
      Array.prototype.forEach.call(root.querySelectorAll('[data-home-article]'), function (el) {
        el.addEventListener('click', function () {
          var slug = el.getAttribute('data-home-article');
          switchTab('help');
          if (slug && kbUI.openArticle) kbUI.openArticle(slug);
        });
      });
    }

    // ─── The home cards (`config.homeCards`, shared/widgetHomeCards.ts) ───
    // Drawn by runtime-home.js with runtime-home.css, both asked for when
    // home is first shown in an open panel, and put in as the last child of
    // home's scroller, so nothing above them moves. Home's repaints keep the
    // node: a picture does not load twice and a video keeps its place.
    function homeCardsOf(cfg) { return Array.isArray(cfg.homeCards) && cfg.homeCards.length ? cfg.homeCards : null; }
    var homeCards = homeCardsOf(config);
    var homeChat = false;    // home's last paint offered the chat
    var cardsAsked = false;
    var cardsMod = null;     // the module, once it and its stylesheet settled
    var cardsBox = null;     // the node, while it is drawn
    var cardsHtml = '';
    var cardsHeld = false;   // a repaint of home waits for the video to stop
    /** The card's video that is playing, or null. */
    function cardVideo() {
      var all = cardsBox && cardsBox.isConnected ? cardsBox.querySelectorAll('video') : [];
      for (var i = 0; i < all.length; i++) if (!all[i].paused && !all[i].ended) return all[i];
      return null;
    }
    function stopCardVideo() {
      var v = cardVideo();
      if (v) { try { v.pause(); } catch (_) {} }
      return v;
    }
    function loadHomeCards() {
      cardsAsked = true;
      var mod = null;
      var pending = 2;
      function show() {
        if (!mod || cardsMod) return;
        cardsMod = mod;
        placeHomeEnd();
      }
      function done() { if (!--pending) show(); }
      // By its content hash, else by its canonical name (moduleSources).
      var canonical = ctx.assetBase + '/widget/runtime-home.css?v=' + encodeURIComponent(config.loaderVersion || config._loaderVersion || 'dev');
      (function link(href, retry) {
        var el = document.createElement('link');
        el.rel = 'stylesheet';
        el.setAttribute('data-gs-home', '');
        el.onload = done;
        el.onerror = function () {
          if (el.parentNode) el.parentNode.removeChild(el);
          if (retry) link(retry); else done();
        };
        el.href = href;
        shadowRoot.appendChild(el);
      })(config.homeStyleUrl || canonical, config.homeStyleUrl && canonical);
      ModuleLoader.loadFor(ctx, 'home', 'runtime-home.js', function (m) {
        mod = m && typeof m.html === 'function' ? m : null;
        // A stylesheet that never answers does not keep the cards away for good.
        if (mod) setTimeout(show, 3000);
        done();
      });
    }
    /**
     * The cards of this paint: an article while it is published (its live
     * title, unless the owner wrote one), a way into the chat while the chat
     * is offered.
     */
    function shownHomeCards() {
      var live = {};
      (kbStore.get().featured || []).forEach(function (a) { if (a && a.slug) live[a.slug] = a; });
      var own = function (text) { return text ? ownText(String(text), ctx.locale) : ''; };
      return homeCards.filter(function (c) {
        return c && (c.type === 'article' ? kbEnabled && Object.prototype.hasOwnProperty.call(live, c.slug) : c.type !== 'contact' || homeChat);
      }).map(function (c) {
        var a = c.type === 'article' ? live[c.slug] : {};
        return Object.assign({}, c, { title: own(c.title || a.title), text: own(c.text), excerpt: own(a.excerpt) });
      });
    }
    function placeHomeCards() {
      if (!homeCards || !shellStore.get().isOpen || shellStore.get().activeTab !== 'home') return;
      if (!cardsAsked) loadHomeCards();
      var scroller = cardsMod && body && body.querySelector('.wy-home-scroll');
      // (Not into the skeleton, which has a scroller of the same name.)
      if (!scroller || scroller.closest('.wy-skeleton')) return;
      var html = cardsMod.html({ cards: shownHomeCards(), t: { video: t('homeCardPlay'), newTab: t('newTab') } }) || '';
      if (html !== cardsHtml || !cardsBox) {
        if (cardsBox && cardsBox.parentNode) cardsBox.parentNode.removeChild(cardsBox);
        cardsHtml = html;
        cardsBox = html ? homeCardsNode(html) : null;
      }
      // (Before what else stands there already.)
      var after = scroller.querySelector('[data-gs-ticket]') || (langUi && langUi.node.parentNode === scroller ? langUi.node : null);
      if (cardsBox && (cardsBox.parentNode !== scroller || cardsBox.nextSibling !== after)) scroller.insertBefore(cardsBox, after);
    }
    /** What stands at the end of home: the cards, the way to the visitor's tickets, then the language selector. */
    function placeHomeEnd() {
      placeHomeCards();
      tickets.home();
      placeLanguage();
    }

    // ─── The visitor's language (`config.language`, docs/visitor-widget/P2A.md §7) ───
    // The selector is runtime-lang.js's, asked for with its stylesheet once
    // home is drawn in an open panel, and stands at the end of home. A switch
    // asks the server for the widget in the other language and says what is on
    // screen anew where it stands: the visitor, the conversation, what they
    // wrote, chose or are sending are never touched.
    var langUi = null;       // the selector, once it and its stylesheet settled
    var langAsked = null;    // what waits for it, while it is on its way
    var langHeld = false;    // a repaint of home waits for the list to close
    var langPick = 0;        // the latest pick: an older one's answer is dropped
    var langBusy = false;
    var langCurrent = langSwitch ? config.language.id : '';
    function langWords() { return { title: t('langTitle'), change: t('langChange'), failed: t('langFailed') }; }
    function langListOpen() { return !!langUi && !!langUi.node.querySelector('[aria-expanded="true"]'); }
    function focusLanguage() {
      var button = langUi && langUi.node.isConnected && langUi.node.querySelector('button');
      try { if (button) button.focus({ preventScroll: true }); } catch (_) {}
    }
    /** The selector for `then(ui)`; never called when the module or its stylesheet does not come. */
    function withLanguageUi(then) {
      if (langUi) { then(langUi); return; }
      if (langAsked) { langAsked.push(then); return; }
      langAsked = [then];
      var mod = null;
      var styled = false;
      function settle() {
        if (!mod || !styled || langUi) return;
        langUi = mod.create({
          options: langOptions, current: langCurrent, words: langWords(), onPick: pickLanguage,
          // Home's repaint that waited for the list (not under the pick itself:
          // the focus is on its way back to the button).
          onToggle: function (open) {
            if (open || !langHeld) return;
            setTimeout(function () {
              if (!langHeld || langListOpen()) return;
              langHeld = false;
              if (shellStore.get().activeTab === 'home') renderHome();
            }, 0);
          },
        });
        langUi.set({ busy: langBusy });
        langAsked.forEach(function (fn) { fn(langUi); });
      }
      (function link(href) {
        if (!href) return;
        var el = document.createElement('link');
        el.rel = 'stylesheet';
        el.setAttribute('data-gs-lang', '');
        el.onload = function () { styled = true; settle(); };
        // By its content hash, else by its canonical name (moduleSources).
        el.onerror = function () {
          if (el.parentNode) el.parentNode.removeChild(el);
          if (href === config.language.styleUrl) link(ctx.assetBase + '/widget/runtime-lang.css?v=' + encodeURIComponent(config.loaderVersion || 'dev'));
        };
        el.href = href;
        shadowRoot.appendChild(el);
      })(config.language.styleUrl);
      ModuleLoader.loadFor(ctx, 'lang', 'runtime-lang.js', function (m) {
        mod = m && m.v === 1 && typeof m.create === 'function' ? m : null;
        settle();
      });
    }
    function placeLanguage() {
      if (!langSwitch || !shellStore.get().isOpen || shellStore.get().activeTab !== 'home') return;
      if (!langUi) { if (!langAsked) withLanguageUi(placeLanguage); return; }
      var scroller = body && body.querySelector('.wy-home-scroll');
      if (!scroller || scroller.closest('.wy-skeleton')) return;
      if (scroller.lastChild !== langUi.node) scroller.appendChild(langUi.node);
    }
    /** `url` (or, when that fails, its canonical name) run once as a script; `done(ok)`. */
    function loadLanguageFile(id, url, done) {
      if (I18n.has(id)) { done(true); return; }
      // Only from where this widget's own files come.
      function originOf(u) { try { return new URL(u, window.location.href).origin; } catch (_) { return ''; } }
      var from = originOf(url);
      if (!url || !from || (from !== originOf(config.modules.lang) && from !== originOf(ctx.assetBase || config.modules.lang))) { done(false); return; }
      function end(ok) { done(ok && I18n.has(id)); }
      (function inject(src, canonical) {
        var script = document.createElement('script');
        script.src = src;
        script.async = true;
        script.onload = function () { end(true); };
        script.onerror = function () {
          if (script.parentNode) script.parentNode.removeChild(script);
          if (canonical !== src) inject(canonical, canonical); else end(false);
        };
        document.head.appendChild(script);
      })(url, String(url).replace(/\.[0-9a-f]{6,16}\.js$/, '.js?v=' + encodeURIComponent(config.loaderVersion || 'dev')));
    }
    /** The template's faces for `locale`, as the loader waits for them before a first paint (half a second at most). */
    function prepareLanguage(locale) {
      var registry = window.__gs_presentation_registry;
      var desc = registry && registry.resolve(config.templateId);
      var mod = desc && window[desc.globalKey];
      try { return Promise.resolve(mod.prepare({ locale: locale, templateId: config.templateId })).catch(function () {}); }
      catch (_) { return Promise.resolve(); }
    }
    /** Asks for the widget in language `id` and speaks it; a newer pick makes this one stale. */
    function pickLanguage(id) {
      // The recording's bar and its file belong to the language they began in.
      if (!langSwitch || recordingActive || recordPending || !langOptions.some(function (o) { return o.id === id; })) return;
      if (id === langCurrent && !langBusy) return;
      var my = ++langPick;
      var fresh = null;
      setLangBusy(true);
      function stale() { return my !== langPick; }
      // Its whole way, the answer and the file: one that never comes must not keep the list shut.
      var timer = setTimeout(function () { failed(new Error('timeout')); }, 15000);
      function failed(e) {
        clearTimeout(timer);
        if (stale()) return;
        langPick++;
        Util.warn('language switch failed', e && e.message);
        langBusy = false;
        if (langUi) langUi.set({ busy: false, error: true });
        // Its own note is an alert; without the selector on screen, said here.
        if (!langUi || !langUi.node.isConnected) say(t('langFailed'));
      }
      ctx.fetchWith(ctx.apiBase + '/api/widget/config?workspace_id=' + encodeURIComponent(ctx.workspaceId) + '&ui_language=' + encodeURIComponent(id), { method: 'GET' })
        .then(function (r) { if (!r.ok) throw new Error('config_failed_' + r.status); return r.json(); })
        .then(function (body) {
          // Another language than the one asked for: it is not offered any more.
          if (!body || !body.language || body.language.id !== id) throw new Error('language_not_offered');
          fresh = body;
          if (stale()) return;
          return Promise.all([
            new Promise(function (resolve, reject) {
              loadLanguageFile(id, body.language.packUrl, function (ok) { if (ok) resolve(); else reject(new Error('language_file')); });
            }),
            prepareLanguage(id),
          ]);
        })
        .then(function () {
          if (stale()) return;
          clearTimeout(timer);
          if (recordingActive || recordPending || !speak(fresh)) throw new Error('language_markup');
          try { window.localStorage.setItem('gs:lang:' + ctx.workspaceId, id); } catch (_) {}
          setLangBusy(false);
          say(t('langChanged'));
        })
        .catch(failed);
    }
    function setLangBusy(on) {
      langBusy = on;
      if (langUi) langUi.set({ current: langCurrent, words: langWords(), busy: on, error: false });
    }
    // What of /config is in a language, and nothing else of it.
    var LANG_KEYS = ['locale', 'widgetLanguage', 'language', 'launcherText', 'welcomeMessage', 'availability', 'teamMembers',
      'platformBrandName', 'platformName', 'poweredBy', 'templateOptions', 'homeCards', 'greetingMessage',
      'replyTimeText', 'placeholderText', 'offlineMessage', 'fab', 'forms', 'flows', 'shop', 'tickets', 'controls', 'calls'];
    /** The workspace's words that are kept elsewhere: the engine's rules (it holds the list, so each is changed in place), the hand-over's line. */
    function speakContent(fresh) {
      if (config.aiAgent && fresh.aiAgent) config.aiAgent.handoffPrechatMessageLocalized = fresh.aiAgent.handoffPrechatMessageLocalized;
      var said = {};
      ((fresh.smart || {}).rules || []).forEach(function (rule) { said[rule.id] = rule.content_config; });
      ((config.smart || {}).rules || []).forEach(function (rule) { if (said[rule.id]) rule.content_config = said[rule.id]; });
      ownPlaceholder = String(config.placeholderText || '').trim();
    }
    /** The departments' names in the new language; those on screen stay until they are here, and what is on its way is in the old one. */
    function renameDepartments() {
      var s = departmentStore.get();
      var asked = ['chat', 'audio', 'video'].filter(function (ch) {
        return s._inflight[ch] || (s.modes[ch] && (s.modes[ch].visible_departments || []).length);
      });
      if (!asked.length) return;
      departmentStore.set({ _inflight: {} });
      asked.forEach(function (ch) { resolveDepartmentMode(ch, true); });
    }
    /** Speaks the language of `fresh` (its /config) from now on; false, with nothing changed, when the template's markup is another in it. */
    function speak(fresh) {
      var from = ctx.locale;
      var pickerHtml = function () { return emojiPickerEl && emojiPickerEl.children.length && Presentation.emojiPickerHtml ? Presentation.emojiPickerHtml() : ''; };
      var was = Object.assign({ picker: everyIn(treeOf(pickerHtml())) }, langMade);
      var before = {};
      LANG_KEYS.concat('words', 'ownWords', 'dir', 'intl', 'point').forEach(function (k) { before[k] = config[k]; });
      LANG_KEYS.forEach(function (k) { config[k] = fresh[k]; });
      ctx.locale = shellVm.locale = fresh.locale;
      var next = resolvePresentation(ctx, t);
      var shape = {
        shell: everyIn(treeOf(next.shellHtml(shellVm))), frame: everyIn(treeOf(next.chatFrameHtml ? next.chatFrameHtml(shellVm) : '')),
      };
      if (!sameShape(was.shell, shape.shell) || !sameShape(was.frame, shape.frame) || langShell.length !== was.shell.length || langFrame.length !== was.frame.length) {
        Object.assign(config, before);
        ctx.locale = shellVm.locale = from;
        return false;
      }
      langSwitch.swap(next);
      langMade = shape;
      langCurrent = ctx.language.current = fresh.language.id;
      speakContent(fresh);
      relabel(langShell, was.shell, shape.shell);
      relabel(langFrame, was.frame, shape.frame);
      if (was.picker.length) {
        var picker = everyIn(treeOf(pickerHtml()));
        var shown = everyIn(emojiPickerEl);
        if (sameShape(was.picker, picker) && shown.length === picker.length) relabel(shown, was.picker, picker);
      }
      dressPanel();
      panel.setAttribute('aria-label', brandName || t('chat'));
      welcomeMessage = config.welcomeMessage || t('welcomeFallback');
      homeCards = homeCardsOf(config);
      // The composer's own text: the owner's, else the template's.
      var fieldAt = langFrame.indexOf(msgInput);
      var fieldText = ownPlaceholder ? ownText(ownPlaceholder, ctx.locale) : fieldAt < 0 ? '' : shape.frame[fieldAt].getAttribute('placeholder') || '';
      if (msgInput && ownPlaceholder) {
        msgInput.setAttribute('placeholder', fieldText);
        if (msgInput.hasAttribute('aria-label')) msgInput.setAttribute('aria-label', ownPlaceholder);
      }
      if (typingLabel) typingLabel.textContent = I18n.translate(from, ctx.locale, typingLabel.textContent) || typingLabel.textContent;
      // What waits in the composer (their own words quoted too), the connection's line, the call.
      if (pendingQuote && pendingQuote.author === I18n.t(from, 'you')) {
        pendingQuote.author = t('you');
        if (replyPreviewAuthorEl) replyPreviewAuthorEl.textContent = pendingQuote.author;
      }
      var pending = attachmentStore.get();
      if (pending.status === 'error' && pending.why) attachmentStore.set({ error: pending.why() }); else renderAttachmentPreview();
      notify.relabel();
      relabelCall(from);
      // The list's lines are worded when it is read; what was seen since stays seen.
      var items = conversationsStore.get().items || [];
      if (items.length && convRows.length) {
        conversationsStore.set({ items: items.map(function (it) {
          var row = convRows.filter(function (r) { return r.id === it.id; })[0];
          return row ? Object.assign(mapConversationVm(row), { unreadCount: it.unreadCount }) : it;
        }) });
      }
      presence.apply(config.availability);
      renewHeadLines();
      applyComposerState();
      syncAttachButton();
      syncJumpButton();
      ext('language', fieldText);
      chatUI.forms.language();
      chatUI.shop.language();
      flows.language();
      tickets.language();
      ctx.controls.language();
      ctx.tabs.language();
      if (callActions) callActions.language();
      if (callShare) callShare.language();
      // The questions the AI offers and the help list are asked for again.
      chatUI.x[0].loaded = false;
      kbUI.reread();
      renameDepartments();
      if (shell && typeof shell.onLanguage === 'function') { try { shell.onLanguage(); } catch (_) { /* its own */ } }
      // The view on screen, at the place it was read to.
      var scroller = body && body.querySelector('.wy-home-scroll, .wy-list-scroll');
      var at = scroller && scroller.scrollTop;
      langHeld = false;
      renderBody();
      scroller = at && body.querySelector('.wy-home-scroll, .wy-list-scroll');
      if (scroller) scroller.scrollTop = at;
      return true;
    }
    /** The call on screen, said in the new language where it stands: its video, sound and controls stay. */
    function relabelCall(from) {
      var host = callHost();
      var cs = callSurfaceStore.get();
      var surface = host && host.querySelector('[data-call-surface]');
      if (!surface) return;
      // (Ended, it is drawn anew: nothing plays in it.)
      if (cs.phase === 'ended' || cs.phase === 'failed') surface.removeAttribute('data-call-sig');
      else everyIn(surface).forEach(function (el) {
        ['aria-label', 'title'].forEach(function (n) {
          var to = I18n.translate(from, ctx.locale, el.getAttribute(n));
          if (to) el.setAttribute(n, to);
        });
      });
      renderCallHost();
    }
    /**
     * The visitor's language for whatever else offers it (null while there is
     * nothing to choose): the choices, the one in use, `open()` shows the
     * list, `pick(id)` changes it.
     */
    ctx.language = langSwitch ? {
      options: langOptions,
      current: langCurrent,
      open: function () {
        switchTab('home');
        withLanguageUi(function (ui) { placeLanguage(); if (ui.node.isConnected) ui.open(); });
      },
      pick: pickLanguage,
    } : null;
    function homeCardsNode(html) {
      var box = document.createElement('div');
      box.setAttribute('data-home-cards', '');
      // The picture that cannot load goes, and with it a card with no words.
      // (Listening before the markup is in: neither event bubbles.)
      box.addEventListener('error', function (ev) {
        var el = ev.target;
        if (!el || !/^(IMG|VIDEO)$/.test(el.tagName)) return;
        el.style.display = 'none';
        var card = el.closest('.wy-hc');
        if (card && !card.querySelector('.wy-hc-t')) card.style.display = 'none';
      }, true);
      // Dragging a video's position pauses it for a moment: home waits a little.
      var stopped = function () {
        setTimeout(function () {
          if (!cardsHeld || cardVideo()) return;
          cardsHeld = false;
          if (shellStore.get().activeTab === 'home') renderHome();
        }, 400);
      };
      // A video under its cover (runtime-home.js): the press takes the cover
      // away and starts it; nothing of it is asked for before.
      box.addEventListener('click', function (ev) {
        var cover = ev.target.closest('[data-home-play]');
        var film = cover && cover.parentNode.querySelector('video');
        if (!film) return;
        cover.parentNode.removeChild(cover);
        try { film.focus({ preventScroll: true }); } catch (_) {}
        try { var p = film.play(); if (p && p.catch) p.catch(function () {}); } catch (_) {}
      });
      box.addEventListener('pause', stopped, true);
      box.addEventListener('ended', stopped, true);
      box.innerHTML = html;
      bindHomeDoors(box);
      return box;
    }

    // ─── Topics (`templateOptions.topics`), in every template ───
    /**
     * A conversation the visitor opens with their own words: the current one,
     * else a fresh thread, the text sent through the one send path (identity,
     * connection and pre-chat gates included; a gate keeps it as the
     * composer's draft), and no AI greeting for that thread, which would
     * otherwise land ahead of the question it is answering. Away (the
     * leave-a-message form owns the tab), the text pre-fills that form.
     * Only these words go: a text, a file or a quote the visitor has in the
     * composer and has not sent is still there afterwards, unsent. A new
     * conversation goes to `departmentId`, when one is given (a topic's).
     */
    var waiting = '';
    ctx.startWith = function (text, departmentId) {
      text = String(text || '').trim();
      if (!text || !chatEnabled) return;
      function go() {
        try { ctx.__handoffRequested = false; } catch (_) {}
        noIntroEpoch = ConvEpoch.get();
        giveDepartment(departmentId);
        var away = deriveChatTabState().name === ENTRY_FLOW_STATE.OFFLINE_CONTACT;
        if (away) { ctx.__quotaDraft = text; switchTab('chat'); return; }
        switchTab('chat');
        if (!trySend(text)) {
          // A gate keeps them: they wait in the composer, in the place of the
          // last ones that did and above what was being typed there.
          var typed = getDraftFor(currentDraftKey());
          if (waiting && (typed + '\n').indexOf(waiting + '\n') === 0) typed = typed.slice(waiting.length + 1);
          waiting = text;
          setDraftFor(currentDraftKey(), typed ? text + '\n' + typed : text);
        }
        // Through the draft's own path (send button, height), not a bare value.
        restoreDraftToInput();
      }
      // It picks the thread (it may wait for the list: the last words pressed
      // meanwhile are the ones sent), greets none, then this.
      if (oneChat()) { goCurrent({ noIntro: true, then: go }); return; }
      startNewConversation();
      go();
    };
    /** The workspace's topics that open a page. */
    function pageTopics() {
      var list = (config.templateOptions || {}).topics;
      return (Array.isArray(list) ? list : []).filter(function (x) { return x && x.url; });
    }
    /**
     * A chip that opens a page says so, to the eye and to a screen reader,
     * where its template does not (t2, and t1's empty thread).
     */
    ctx.markTopics = function () {
      var pages = pageTopics();
      if (!pages.length) return;
      Array.prototype.forEach.call(panel.querySelectorAll('[data-topic]'), function (el) {
        if (el.querySelector('.sr-only') || !pages.some(function (x) { return String(x.label).trim() === el.getAttribute('data-topic').trim(); })) return;
        el.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 16 16 8M9.5 8H16v6.5"/></svg>' +
          '<span class="sr-only"> ' + Util.escapeHtml(t('newTab')) + '</span>');
      });
    };
    /**
     * What a topic does ("book a time" or any other), the one place that says
     * so: `{ url }` opens a page, `{ callback: true }` asks the call widget
     * of this page for a callback (from `departmentId`, when one is given),
     * `{ departmentId }` starts a conversation with that department,
     * `{ flowId }` starts a guided flow, `{}` a conversation with whoever
     * takes it.
     */
    ctx.bookingAction = function (topic) {
      if (topic && !topic.url && topic.callback && callActions && callActions.offers().callback) {
        return topic.departmentId ? { callback: true, departmentId: topic.departmentId } : { callback: true };
      }
      return topic && topic.url ? { url: topic.url } : topic && topic.flowId ? { flowId: topic.flowId } : topic && topic.departmentId ? { departmentId: topic.departmentId } : {};
    };
    /**
     * The department a topic names, for a conversation not begun yet: one the
     * visitor could have chosen (a list not read yet is the server's to check:
     * it drops an id that is none), in the place of the one another topic
     * named. A running thread stays where it is; one with only the AI's own
     * greeting in it, drawn before anything exists, is not running.
     */
    function giveDepartment(id) {
      var now = chatStore.get();
      if (now.conversationId || (now.messages || []).some(function (m) { return !(m && m.introLocal); })) return;
      var s = departmentStore.get();
      var chat = (s.modes || {}).chat;
      if (id && chat && !chat.failed && !(chat.visible_departments || []).some(function (d) { return d && d.id === id; })) id = null;
      if (id) { if (id !== s.selectedId) deptSelect(id, 'topic'); }
      else if (s.selectedFromCh === 'topic') departmentStore.set({ selectedId: null, selectedFromCh: null });
    }
    /** A topic pressed: its page (one with an address), else its words sent: in the thread as an answer, from home as a new conversation. */
    ctx.openTopic = function (label) {
      label = String(label || '').trim();
      if (!label) return;
      var list = (config.templateOptions || {}).topics;
      var topic = (Array.isArray(list) ? list : []).filter(function (x) { return x && String(x.label).trim() === label; })[0];
      var todo = ctx.bookingAction(topic);
      if (todo.url) { window.open(todo.url, '_blank', 'noopener,noreferrer'); return; }
      if (todo.callback) { callActions.run('callback', todo.departmentId); return; }
      // (Drawn while a callback was to be had, which is over: the conversation's own words.)
      if (topic && topic.chatLabel) label = topic.chatLabel;
      if (flows.start(todo.flowId)) return;
      if (shellStore.get().activeTab !== 'chat') { ctx.startWith(label, todo.departmentId); return; }
      giveDepartment(todo.departmentId);
      chatUI.sendMessage(label, renderBody);
      // Topics also show in a human-only thread, where a "thinking" row would
      // wait for an AI that never answers.
      try { if (deriveChatTabState().aiOwnsThread) showAiThinking(); } catch (_) {}
    };
    panel.addEventListener('click', function (ev) {
      var el = ev.target && ev.target.closest && ev.target.closest('[data-topic]');
      if (!el || !panel.contains(el)) return;
      try { ev.preventDefault(); } catch (_) {}
      ctx.openTopic(el.getAttribute('data-topic'));
    });

    // ─── The call center's calls in the chat (`config.calls.actions`, docs/visitor-widget/P7.md §7.2, §7.4) ───
    // The lazy runtime-calls.js is a bridge to the call widget of this very
    // page: Core never puts one there. It places the module's row, lends the
    // chat's menu its entries, lets "book a time" without a page ask for a
    // callback through it, and holds both widgets to one call at a time.
    function createCallActions() {
      var load = callPart('calls', 'styleUrl');
      var ui = null;
      var seen = false; // the panel is open

      /** A call of the chat is open on this page, or being joined. */
      function chatCall() {
        return shellDiv.isConnected && (/^(connecting|connected|reconnecting)$/.test(callSurfaceStore.get().phase) || chatUI.joining());
      }
      /** That call to the front, and the keyboard with it. */
      function showChatCall() {
        if (!shellStore.get().isOpen) {
          instance.open(true);
          // (The loader mirrors the open state after its own calls only.)
          if (shell && typeof shell.onOpenState === 'function') { try { shell.onOpenState(); } catch (_) { /* its own */ } }
        }
        setCallMinimized(false);
        var first = callHost() && callHost().querySelector('button');
        if (first) first.focus(); else focusFirstInPanel();
      }
      /**
       * Its row, after every paint: above the composer, or at the end of the
       * leave-a-message form, which has the composer's place while the team
       * is away. A past conversation has none.
       */
      function place() {
        if (!ui) return;
        var node = ui.node;
        var form = body && !(chatFrame && chatFrame.isConnected) ? body.querySelector('[data-fb-submit]') : null;
        var zone = form || isPastChat() ? null : chatQ('[data-composer-zone]');
        var parent = form ? form.closest('.wy-scroll') : zone && zone.parentNode;
        if (!parent) { if (node.parentNode) node.parentNode.removeChild(node); return; }
        node.setAttribute('data-in', form ? 'form' : 'thread');
        if (node.parentNode !== parent || node.nextSibling !== zone) parent.insertBefore(node, zone);
      }
      /** "Book a time" without a page says what a press does now: its own label for a callback, else the conversation's. */
      function relabel() {
        var list = (config.templateOptions || {}).topics;
        var other = false;
        (Array.isArray(list) ? list : []).forEach(function (topic) {
          if (!topic || !topic.callback) return;
          topic.chatLabel = topic.chatLabel || topic.label;
          var says = ctx.bookingAction(topic).callback ? topic.callback : topic.chatLabel;
          if (topic.label !== says) { topic.label = says; other = true; }
        });
        return other;
      }
      function changed() {
        if (relabel()) renderBody(); else place();
        // The thread keeps to its end when the row takes some of its height.
        if (chatMessagesHost && chatMessagesHost.isConnected) chatUI.follow(chatMessagesHost);
        if (ctx.menuChanged) ctx.menuChanged();
      }
      // Asked for as the panel opens (one that did not come: as it opens again).
      shellStore.subscribe(function () {
        var open = !!shellStore.get().isOpen;
        if (open === seen) return;
        seen = open;
        if (ui) ui.set({ open: open });
        else if (open) load(function (mod) {
          if (ui || !mod || !(config.calls && config.calls.actions)) return;
          try {
            ui = mod.create(Object.assign({
              workspaceId: ctx.workspaceId, chatCall: chatCall, showChatCall: showChatCall,
              // The chat's call in another tab of this visitor's (`controls.window`).
              elsewhere: function () { return ctx.tabs.callElsewhere(); }, aside: closePanelFromWithin, changed: changed,
            }, callSpeech()));
            ui.set({ open: seen });
          } catch (e) { Util.warn('Module failed: calls', e); }
        });
      });
      // The chat's own call hides the row, and brings it back.
      callSurfaceStore.subscribe(function () { if (ui) ui.set({}); });
      ctx.menuItems = ctx.menuItems || [];
      ctx.menuItems.push(function () { return ui ? ui.items() : null; });
      return {
        offers: function () { return ui ? ui.offers() : {}; },
        busy: function () { return !!ui && ui.busy(); },
        run: function (kind, departmentId) { ui.run(kind, departmentId); },
        place: place,
        language: function () {
          // Turned off since the page was loaded: the new language's /config has none.
          if (ui && !(config.calls && config.calls.actions)) { ui.destroy(); ui = null; }
          if (ui) ui.set(callSpeech());
          relabel();
          if (ctx.menuChanged) ctx.menuChanged();
        },
      };
    }
    var callActions = config.calls && config.calls.actions ? createCallActions() : null;

    // ─── Guided flows (`config.flows`, docs/visitor-widget/P3B.md §5.2) ───
    // A topic, a contact card or a smart rule starts one by its id. The server
    // decides where every step leads; the lazy runtime-flow.js draws what it
    // answers into one node of Core's, <div data-gs-flow>, which every repaint
    // of the thread puts back: at its end, or above what was written since the
    // flow began. Nothing the visitor answers is kept in the browser, only
    // which run a reload asks for.
    function createFlows() {
      var forms = chatUI.forms;
      // The one on screen. at: 'wait' (the chat is on its way), 'gate' (a form
      // before any chat), 'load', 'on', 'line' (a sentence in its place).
      // cid/epoch: the conversation it stands in; from: how many messages were
      // there before it; past: it ended, and the thread goes on under it;
      // asks: the pre-chat form comes first; form: the leave-a-message form does.
      var flow = null;
      var load = lazyPart(ctx, 'flow', 'data-gs-flows', function () { return config.flows.styleUrl; });
      var reading = false; // an article opened from a step
      var host = document.createElement('div');
      host.setAttribute('data-gs-flow', '');
      // Reading or answering in it, the thread does not run to its end.
      host.addEventListener('focusin', chatUI.reading);
      var KEY = 'gs:flow:' + ctx.workspaceId;

      function word(key) { return ((config.flows || {}).words || {})[key] || ''; }
      function active() { return !!(flow && flow.state && flow.state.status === 'active'); }
      /** The conversation on screen is the one it stands in (a thread that begins or is adopted meanwhile takes it along). */
      function here() {
        if (!flow || flow.at === 'wait' || isPastChat()) return false;
        var cid = chatStore.get().conversationId || null;
        var epoch = ConvEpoch.get();
        if (epoch === flow.epoch) flow.cid = cid;
        else if (String(cid) === String(flow.cid)) flow.epoch = epoch;
        else return false;
        return true;
      }
      function leaves() { return here() && (!!flow.form || active() && flow.state.outcome === 'offline'); }
      function run() { return here() && active() ? flow.state.run_id : null; }
      /** Somebody is there for the visitor now, as far as the widget knows. */
      function team() {
        var p = presenceStore.get();
        return p.status === 'online' && p.liveChatEnabled !== false && ctx.__quotaFull !== true && !(config.availability || {}).quota_full;
      }
      presenceStore.subscribe(function () { if (flow && flow.ui) flow.ui.set({ team: team() }); });
      function keep(on) {
        try {
          if (on) window.sessionStorage.setItem(KEY, JSON.stringify({ run: flow.state.run_id, v: 1 }));
          else window.sessionStorage.removeItem(KEY);
        } catch (_) {}
      }
      function drop() {
        if (!flow) return;
        clearTimeout(flow.timer);
        clearTimeout(flow.again);
        forms.leave(flow.slot);
        if (flow.ui) flow.ui.destroy();
        if (host.parentNode) host.parentNode.removeChild(host);
        host.textContent = '';
        flow = null;
      }

      // ─── The server ───
      /** cb(status, json), 0 without an answer. One that may still pass is asked again after 1 and 3 seconds: every request is safe to repeat. */
      function call(method, path, body, cb) {
        var mine = flow;
        (function attempt(n) {
          var over = false;
          var timer = setTimeout(function () { end(0, {}); }, 15000);
          function end(status, j) {
            if (over) return;
            over = true;
            clearTimeout(timer);
            if (mine !== flow) return;
            if ((!status || status >= 500) && n < 2) { setTimeout(function () { if (mine === flow) attempt(n + 1); }, n ? 3000 : 1000); return; }
            cb(status, j || {});
          }
          var init = { method: method };
          if (body) {
            init.headers = { 'Content-Type': 'application/json' };
            init.body = JSON.stringify(Object.assign({ workspace_id: ctx.workspaceId, locale: forms.speaks().locale }, body));
          }
          ctx.fetchWith(ctx.apiBase + '/api/widget/flows/' + path, init).then(function (r) {
            return r.json().then(function (j) { end(r.status, j); }, function () { end(r.status, null); });
          }).catch(function () { end(0, {}); });
        })(0);
      }
      function readState(cb) {
        call('GET', 'current?workspace_id=' + encodeURIComponent(ctx.workspaceId) + '&locale=' + encodeURIComponent(forms.speaks().locale), null, cb);
      }
      // ─── What the visitor does ───
      function start(id) {
        if (!id || !chatEnabled || !config.flows || (config.flows.ids || []).indexOf(id) < 0) return false;
        if (here() && flow.id === id && flow.at !== 'line' && !(flow.state && !active())) {
          if (shellStore.get().activeTab !== 'chat') goCurrent({ noIntro: true });
          return true;
        }
        drop();
        // The surface that offered it has done its work.
        if (smartSurface) clearSmartSurface();
        var mine = flow = { id: id, sid: Util.uuid(), at: 'wait', land: true };
        function ready() {
          if (flow !== mine) return;
          stand('gate');
          flow.from = (chatStore.get().messages || []).length;
          switchTab('chat');
          notifySmartInteractionChange();
        }
        if (shellStore.get().activeTab === 'chat' && !isPastChat()) ready();
        else if (oneChat()) goCurrent({ noIntro: true, then: ready });
        else { startNewConversation(); ready(); }
        return true;
      }
      function stand(at) {
        flow.at = at;
        flow.cid = chatStore.get().conversationId || null;
        flow.epoch = noIntroEpoch = ConvEpoch.get();
      }
      function begin() {
        var mine = flow, mod = null, state = null;
        flow.at = 'load';
        function failed(key) { if (flow === mine && mine.at === 'load') line(key); }
        function both() { if (flow === mine && mine.at === 'load' && mod && state) { clearTimeout(mine.timer); draw(mod); take(state, ''); } }
        flow.timer = setTimeout(function () { failed('failed'); }, 8000);
        load(function (m) { mod = m; if (m) both(); else failed('failed'); });
        call('POST', 'start', { flow_id: flow.id, start_id: flow.sid }, function (status, j) {
          state = j.state;
          if (status === 200 && state) both(); else failed(status === 404 || status === 410 ? 'gone' : 'failed');
        });
      }
      function draw(mod) {
        flow.at = 'on';
        host.textContent = '';
        flow.make = function (state) {
          var spoken = forms.speaks();
          flow.ui = mod.create({
            state: state, words: config.flows.words, locale: spoken.locale, dir: spoken.dir, team: team(), ticket: tickets.word('create'),
            onAct: act, onArticle: article, onForm: askForm, onTicket: function () { tickets.open({ source: 'flow' }); },
          });
          host.appendChild(flow.ui.node);
        };
      }
      /** `state` is where the visitor stands now; `notice`: what to say of it (a key of the words). */
      function take(state, notice) {
        var was = flow.state;
        flow.state = state;
        flow.form = false;
        var on = active();
        var last = state.blocks[state.blocks.length - 1] || {};
        if (flow.slot && !(on && last.form && last.form.id === flow.slot.form.id && last.step === flow.slot.step)) { forms.leave(flow.slot); flow.slot = null; }
        // Ended with a conversation, the thread is what goes on.
        flow.past = !on && (state.outcome !== 'finished' || !!state.conversation_id);
        if (!on && state.outcome === 'human') notice = 'handed';
        keep(on);
        if (flow.ui) flow.ui.set({ state: state, busy: false, notice: notice }); else { flow.make(state); if (notice) flow.ui.set({ notice: notice }); }
        giveDepartment(state.department_id);
        if (state.conversation_id && (!was || was.step !== state.step || String(flow.cid) !== String(state.conversation_id))) join(state.conversation_id);
        renderBody();
        show();
        // What was pressed to start it is gone: its first step has the focus,
        // unless the visitor is writing something by now.
        if (flow.land) {
          var held = shadowRoot.activeElement;
          flow.land = false;
          if (host.isConnected && !(held && held.value)) flow.ui.focus(true);
        }
        notifySmartInteractionChange();
      }
      /** The conversation its answers are in, as after a message was sent: on screen, live, its rows read. */
      function join(cid) {
        var s = chatStore.get();
        transport.sent(true);
        if (String(s.conversationId) === String(cid)) { chatUI.loadConversationHistory(cid, renderBody); return; }
        if (s.conversationId) transport.unsubscribeConversation(s.conversationId);
        ConvEpoch.adopt(cid);
        flow.from = 0;
        chatStore.set({
          freshIntent: false, conversationId: cid, seenIds: {}, historyLoading: true,
          messages: s.conversationId ? [] : s.messages.filter(function (m) { return !m.introLocal; }),
        });
        flow.cid = cid;
        transport.subscribeConversation(cid);
        Util.activeHint(true);
        chatUI.loadConversationHistory(cid, function () {
          chatStore.set({ historyLoading: false });
          renderBody();
        });
      }
      function act(what) {
        if (!flow || flow.busy || flow.at !== 'on') return;
        var mine = flow, state = flow.state;
        // Finished, it is begun anew; a person is asked for as in the middle of it.
        if (!active() && what.do === 'restart') { if (!start(flow.id)) line('gone'); return; }
        // The leave-a-message form came for what they wrote, not for a step: back is where they wrote it.
        if (what.do === 'back' && flow.form && state.outcome !== 'offline') {
          flow.form = false;
          flow.ui.set({ state: state });
          if (flow.said && !getDraftFor(currentDraftKey())) setDraftFor(currentDraftKey(), flow.said);
          renderBody();
          restoreDraftToInput();
          show();
          return;
        }
        // Pressed again after a failure, it is the same act: the first try may have arrived.
        var same = JSON.stringify([state.step, what]);
        if (!flow.last || flow.last.same !== same) flow.last = { same: same, id: Util.uuid() };
        flow.busy = true;
        flow.ui.set({ busy: true, notice: '' });
        call('POST', 'runs/' + encodeURIComponent(state.run_id) + '/act', Object.assign({
          action_id: flow.last.id, step: state.step, node: state.node, conversation_id: here() ? flow.cid : null,
        }, what), function (status, j) {
          mine.busy = false;
          var slot = what.do === 'form' ? mine.slot : null;
          if (slot && !(status === 200 || j.error === 'flow_stale')) {
            if (forms.refused(slot, j)) { mine.ui.set({ busy: false }); return; }
            // (A form that asks nothing any more is gone from its slot: the server says where that leads.)
            if (j.error === 'form_changed') { mine.slot = null; readState(function (s2, j2) { if (j2.state) take(j2.state, ''); else line(s2 === 200 ? 'gone' : 'failed'); }); return; }
            if (slot.ui) slot.ui.set({ busy: false });
          }
          if (j.state && (status === 200 || status === 409 || (status === 410 && j.state.outcome !== 'replaced'))) {
            if (slot && j.state.node !== state.node) { forms.sent(slot); mine.slot = null; }
            take(j.state, status === 200 ? '' : 'moved');
            return;
          }
          if (status === 404 || status === 410) { line('gone'); return; }
          mine.ui.set({ busy: false, notice: status === 403 ? t('msgFailClosed') : 'failed' });
        });
      }
      /** The form of a step, drawn and checked by runtime-form.js as anywhere else; its answers are the act. */
      function askForm(el, block) {
        var mine = flow;
        flow.slot = forms.place('flow', null, null, {
          form: block.form, host: el, actions: { submit: 'send' },
          known: function () { return identityStore.get().contact || {}; },
          enter: function () {
            var slot = mine.slot;
            forms.ready(slot, function (complete) {
              if (!complete || flow !== mine || mine.busy) return;
              var given = forms.answers(slot);
              if (!given) return;
              delete given.id;
              delete given.locale;
              slot.ui.set({ busy: true, notice: '' });
              act(Object.assign({ do: 'form' }, given));
            });
          },
          drawn: function (slot) {
            if (flow !== mine) return;
            if (!slot.ui) mine.ui.set({ notice: 'failed' });
            if (chatUI.sticks()) show();
          },
        });
        if (flow.slot) flow.slot.step = block.step;
      }
      function article(slug) {
        switchTab('help');
        reading = true;
        if (kbUI.openArticle) kbUI.openArticle(slug);
      }
      shellStore.subscribe(function (s) { if (s.activeTab !== 'help') reading = false; });
      /** It cannot go on: said in its place, with the way that is left (the form under it, when that is up, is one itself). */
      function line(key) {
        clearTimeout(flow.timer);
        forms.leave(flow.slot);
        flow.slot = null;
        if (flow.ui) flow.ui.destroy();
        flow.ui = null;
        flow.state = null;
        flow.at = 'line';
        flow.says = key;
        flow.form = false;
        keep(false);
        host.innerHTML = '<div class="wy-empty" role="status"><p>' + Util.escapeHtml(word(key)) + '</p><button type="button" class="wy-btn wy-btn-outline">' +
          Util.escapeHtml(key === 'gone' ? word('human') : t('convRetry')) + '</button></div>';
        host.querySelector('button').addEventListener('click', function () {
          if (key === 'gone') { drop(); ctx.startWith(word('human')); return; }
          host.textContent = '';
          flow.at = 'gate';
          renderBody();
        });
        renderBody();
        show();
        say(word(key));
        notifySmartInteractionChange();
      }

      // ─── In the thread ───
      function threadRoot() { return chatMessagesHost && body.contains(chatMessagesHost) ? chatMessagesHost : body; }
      /** Shows the step to be answered. */
      function show() {
        if (!host.isConnected || leaves()) return;
        chatUI.showStep(threadRoot(), active() ? host.querySelector('[data-flow-current]') : null);
      }
      /** The row of the first message from `at` on that has one; null = none. */
      function rowFrom(list, at) {
        var msgs = chatStore.get().messages || [];
        var rows = list.querySelectorAll('[data-msg-reply]');
        var after = 0;
        // (Every spoken row has this button, in the messages' order; not every message has its id yet.)
        for (var i = at; i < msgs.length; i++) {
          var m = msgs[i];
          if (String(m.body || '').trim() && (m.senderType !== 'system' || (m.metadata || {}).kind === 'offline_received_local')) after++;
        }
        var button = after && rows[rows.length - after];
        return button ? button.closest('.msg-row') : null;
      }
      /** Where it stands in what was just painted: [parent, before], or null. */
      function spot() {
        if (!here() || shellStore.get().activeTab !== 'chat' || flow.asks || (flow.at !== 'on' && flow.at !== 'line')) return null;
        // (The ticket form, where it has the place of the leave-a-message form.)
        var ticket = body.querySelector('[data-gs-ticket="page"]');
        if (ticket) return [ticket.parentNode, ticket];
        if (body.querySelector('[data-fb-submit]')) {
          var top = body.querySelector('.prechat-intro, .prechat-fields');
          return top && [top.parentNode, top];
        }
        var list = threadRoot().querySelector('.messages');
        if (!list || list.closest('.wy-skeleton')) return null;
        var msgs = chatStore.get().messages || [];
        if (flow.from == null) {
          if (chatStore.get().historyLoading) return null;
          flow.from = msgs.length;
        }
        var from = flow.from;
        // What the team reads of it says the same: not twice on this screen.
        // (The visitor's rows name no run: it is the newest such row, once
        // this one has a conversation or the row came after it began.)
        var chose = !!flow.state && flow.state.blocks.some(function (b) { return b.chosen || b.sent; });
        for (var i = msgs.length - 1; chose && i >= (flow.state.conversation_id ? 0 : from); i--) {
          if ((msgs[i].metadata || {}).kind !== 'flow_summary') continue;
          from = i;
          var own = msgs[i].__id && list.querySelector('[data-msg-reply="' + String(msgs[i].__id).replace(/["\\]/g, '') + '"]');
          if (own && own.closest('.msg-row')) own.closest('.msg-row').classList.add('gs-flow-said');
          break;
        }
        return [list, rowFrom(list, from)];
      }

      return {
        start: start,
        run: run,
        shows: here,
        leaves: leaves,
        /** It is what the visitor is asked now. */
        asks: function () { return here() && !flow.past && flow.at !== 'line'; },
        /** What a step led to did not come: said there, with its other ways. */
        failed: function () { if (flow && flow.ui) flow.ui.set({ notice: 'failed' }); },
        department: function () { return flow && flow.state ? flow.state.department_id : null; },
        /** Whether it has the chat tab in this paint; what comes before it (a form) is asked first. */
        turn: function () {
          if (!here()) return false;
          if (flow.asks && contextualNeedsPrechat()) return false;
          flow.asks = false;
          if (flow.at === 'gate') {
            if (identity.prechatTiming() === 'always' && contextualNeedsPrechat()) return false;
            begin();
          }
          // The monthly quota filled up under what was written: the form has the words.
          if (ctx.__quotaDraft && flow.at === 'on') flow.form = true;
          return (flow.at === 'load' || flow.at === 'on') && !flow.past && !leaves();
        },
        /** The pre-chat form comes before what the visitor just wrote. */
        ask: function () { if (here() && flow.at === 'on') flow.asks = true; },
        /** Nobody is there for what they wrote: the leave-a-message form, with it. */
        away: function (text) {
          ctx.__quotaDraft = flow.said = text;
          flow.form = true;
          if (active()) flow.ui.set({ state: Object.assign({}, flow.state, { outcome: 'offline', can_back: true }) });
          renderBody();
        },
        /** Run `id` ended with what the visitor wrote or left. */
        over: function (id, outcome) {
          if (!flow || !flow.state || flow.state.run_id !== id) return;
          flow.state = Object.assign({}, flow.state, { status: 'ended', outcome: outcome });
          flow.past = true;
          flow.form = false;
          keep(false);
          forms.leave(flow.slot);
          flow.slot = null;
          flow.ui.set({ state: flow.state, busy: false, notice: '' });
          renderBody();
          show();
          notifySmartInteractionChange();
        },
        /** Before a repaint of the panel: what puts it back afterwards, with the focus and the place read to. */
        hold: function () {
          if (!flow || !body) return null;
          var was = host.isConnected;
          var top = threadRoot().scrollTop;
          var back = forms.hold(body);
          return function () {
            var at = spot();
            threadRoot().classList.toggle('gs-flow-on', !!at && flow.at === 'on' && active());
            if (!at) { if (host.parentNode) host.parentNode.removeChild(host); return; }
            var before = at[1] === host ? host.nextSibling : at[1];
            if (host.parentNode !== at[0] || host.nextSibling !== before) {
              at[0].insertBefore(host, before);
              if (flow.ui && flow.ui.placed) flow.ui.placed();
            }
            if (!at[0].classList.contains('messages')) { back(); return; }
            var root = threadRoot();
            chatUI.follow(root);
            if (!was) show();
            else if (!chatUI.sticks()) root.scrollTop = top;
            back();
          };
        },
        /** "Back" in an article a step opened. */
        returns: function () {
          if (!reading || !here() || shellStore.get().activeTab !== 'help') return false;
          switchTab('chat');
          if (flow.ui) flow.ui.focus();
          return true;
        },
        language: function () {
          if (!flow || !config.flows) return;
          var spoken = forms.speaks();
          if (flow.at === 'line') { line(flow.says); return; }
          if (!flow.ui) return;
          flow.ui.set({ words: config.flows.words, locale: spoken.locale, dir: spoken.dir, ticket: tickets.word('create') });
          // Its steps in this language, from where the visitor stands.
          readState(function (status, j) { if (j.state && !flow.busy && j.state.run_id === flow.state.run_id) take(j.state, ''); });
        },
        /** A reload in the middle of one (`inChat`: the chat was on screen). */
        resume: function (inChat) {
          var kept = null;
          try { kept = window.sessionStorage.getItem(KEY); } catch (_) {}
          if (!kept || flow) return;
          if (!config.flows) { keep(false); return; }
          readState(function (status, j) {
            if (flow || !status || status >= 500) return;
            if (!j.state) { keep(false); return; }
            var mine = flow = { id: j.state.flow_id, sid: Util.uuid(), at: 'load', from: null };
            stand('load');
            load(function (mod) {
              if (flow !== mine) return;
              if (!mod) { drop(); return; }
              draw(mod);
              take(j.state, '');
              if (inChat && active() && shellStore.get().activeTab === 'home') goCurrent({ noIntro: true });
            });
          });
        },
      };
    }
    flows = ctx.flows = createFlows();

    // ─── A visitor's tickets (`config.tickets`, docs/visitor-widget/P5.md §7.2) ───
    // A ticket is one of the visitor's conversations with a subject and a
    // reference beside it: its thread is Core's own, as any other. The lazy
    // runtime-ticket.js draws their page (the tab `tickets`: the list, the
    // form, the confirmation) and the line above a ticket's thread, and knows
    // which comes when; here are the ways to them, what a ticket changes of a
    // thread, and the server's route. Each node of it is kept over the
    // repaints in <div data-gs-ticket="page|bar|home|chat|offline">.
    function createTickets() {
      var forms = chatUI.forms;
      var load = lazyPart(ctx, 'ticket', 'data-gs-tickets', function () { return (config.tickets || {}).styleUrl; });
      var hosts = {};
      // Conversation id -> { ticket: as the server last said it, after: the
      // thread's newest line by then ('' = none, null = it was not here) }.
      var known = {};
      var waits = {};      // conversation id -> what was written for another ticket while that one is open
      var mod = null, page = null, bar = null;
      var at = null;       // how their page is open (`opened` in runtime-ticket.js); null: it is not
      var from = 'home';   // the tab its back goes to
      var reads = null;    // the thread opened from it: its back leads to the list again
      var lands = null;    // that thread, until the line above it has the focus the page had
      var plain = false;   // the leave-a-message form was asked for in the ticket form's place
      var off = false;     // the server says there are none here any more
      var early = null;    // the first reading, asked together with the module
      var frame = '';      // the page as the template last framed it
      var painted = false, entering = false, barAsked = false, wasOpen = false;
      var timer = null;
      // Whether they have one, for the words of the way in after a reload: that
      // alone, and nothing of the ticket, is kept in the browser.
      var HAS = 'gs:tickets:' + ctx.workspaceId;
      var has = false;
      try { has = !!config.tickets && window.localStorage.getItem(HAS) === '1'; } catch (_) {}

      function cfg() { return (chatEnabled && (!off || at) && config.tickets) || null; }
      function word(key) { return ((cfg() || {}).words || {})[key] || ''; }
      function speaks() { return Object.assign({ words: (config.tickets || {}).words }, forms.speaks(), { intl: localeTag(true) }); }
      function host(name) {
        if (!hosts[name]) (hosts[name] = document.createElement('div')).setAttribute('data-gs-ticket', name);
        return hosts[name];
      }
      /** What waits to be said for `cid`: in its composer, after what stands there. */
      function addDraft(cid, text) {
        if (text) setDraftFor(cid, getDraftFor(cid) ? getDraftFor(cid) + '\n' + text : text);
      }
      function drop(name) { var el = hosts[name]; if (el && el.parentNode) el.parentNode.removeChild(el); }
      /** then(status, answer) of GET /tickets, or of POST with `body`; 0 without one in 20 s. */
      function ask(body, then) {
        var over = false;
        function end(status, j) { if (!over) { over = true; then(status, j || {}); } }
        var url = ctx.apiBase + '/api/widget/tickets', spoken = forms.speaks().locale;
        setTimeout(function () { end(0); }, 20000);
        ctx.fetchWith(body ? url : url + '?workspace_id=' + encodeURIComponent(ctx.workspaceId) + '&locale=' + encodeURIComponent(spoken), body ? {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.assign({ workspace_id: ctx.workspaceId, locale: spoken, ui_language: config.language ? config.language.id : undefined }, body)),
        } : { method: 'GET' }).then(function (r) {
          return r.json().then(function (j) { end(r.status, j); }, function () { end(r.status); });
        }).catch(function () { end(0); });
      }

      // ─── What is known of a ticket ───
      function onScreen(cid) { return String(chatStore.get().conversationId) === String(cid); }
      /** What was said in the thread that is here, as the server has it. */
      function said() {
        return (chatStore.get().messages || []).filter(function (m) { return m.__id && m.senderType !== 'system' && !m.introLocal; });
      }
      function keep(cid, ticket) {
        var last = onScreen(cid) ? said().pop() : null;
        known[cid] = { ticket: ticket, after: last ? last.__id : onScreen(cid) ? '' : null };
      }
      function note(list, all) {
        if (all && !list.length) known = {};
        list.forEach(function (ticket) { keep(ticket.conversation_id, ticket); });
        has = list.length > 0 || (has && !all);
        try { if (has) window.localStorage.setItem(HAS, '1'); else window.localStorage.removeItem(HAS); } catch (_) {}
      }
      /**
       * Its state now: as the server said it, then by who wrote in its thread
       * since. An answer in a closed one opens it again: that is asked for.
       */
      function stateOf(cid) {
        var k = known[cid], state = k.ticket.state, lines = k.after !== null && onScreen(cid) ? said() : [];
        var first = k.after ? lines.map(function (m) { return m.__id; }).indexOf(k.after) + 1 : 0;
        if (k.after && !first) return state;
        lines.slice(first).forEach(function (m) {
          if (k.ticket.state === 'closed') {
            if (!k.asked) { k.asked = true; chatUI.loadConversationHistory(cid, repaintChat, isPastChat()); }
          } else if (m.sender === 'visitor') state = 'waiting_for_team';
          else if (state !== 'resolved') state = 'waiting_for_you';
        });
        return state;
      }

      // ─── Their page ───
      /** then(module), null when it or its stylesheet has not come in 8 s. */
      function withModule(then) {
        var over = false;
        function end(m) {
          if (over) return;
          over = true;
          mod = m || mod;
          then(m);
        }
        setTimeout(function () { end(null); }, 8000);
        load(function (m) { Promise.resolve().then(function () { end(m); }); });
      }
      function enter(next) {
        at = next;
        entering = true; // (its caller paints)
        if (page) page.enter(next);
        else {
          if (!early) { early = { then: null, said: null }; first(early); }
          if (next.form) forms.ahead();
          withModule(function (m) {
            if (m && !page) { page = m.core(hands); host('page').appendChild(page.node); }
            if (at !== next) return; // gone elsewhere meanwhile
            if (page) page.enter(next); else instead();
          });
        }
        entering = false;
      }
      /** `one` keeps the answer until the module takes it. */
      function first(one) {
        ask(null, function (status, j) { one.said = [status, j]; if (one.then) one.then(status, j); });
      }
      /** The page, over whatever the visitor sees; the chat while there are no tickets. */
      function go(next, back) {
        var tab = shellStore.get().activeTab;
        if (!cfg()) { goCurrent(); return; }
        if (back || tab !== 'tickets') from = back || tab;
        enter(Object.assign({ land: true }, next));
        switchTab('tickets');
      }
      function open(o) {
        o = o || {};
        var flow = o.source === 'flow', of = o.followUp && known[o.followUp];
        // What was typed in the chat and not sent goes along; with the ticket it leaves the composer (`moved`).
        var key = o.source === 'chat' && (o.followUp || currentDraftKey()), typed = key ? getDraftFor(key) : '';
        go({
          source: o.source || 'list', form: true, of: of ? of.ticket : null, said: o.said, typed: typed ? [key, typed] : null,
          department: flow ? flows.department() : ctx.departments.getSelectedId(), run: flow ? flows.run() : null, lead: o.lead,
        });
      }
      /** The composer's words that went into the form are where that went: they are there no longer. */
      function moved(opened) {
        var typed = opened.typed;
        if (typed && getDraftFor(typed[0]) === typed[1]) setDraftFor(typed[0], '');
      }
      function list(o) { go({ source: (o && o.source) || 'list' }); }
      /** `cid` is closed, and read: what was written in it and not sent (also `id`) waits for its follow-up. */
      function unsent(cid, id) { if (onScreen(cid)) addDraft(cid, chatUI.takeBack(id)); }
      /** Out of it, to where the visitor came from: a follow-up's closed ticket is read again. */
      function leave() {
        var of = at && at.of;
        if (!of || from !== 'chat') { switchTab(from); return; }
        pastCid = of.conversation_id;
        openConversation(pastCid, { past: true });
      }
      /** What of it is on screen: the template's frame with the kept node in it, or a skeleton until the page has something to show. */
      function paint() {
        var el = host('page');
        painted = true;
        if (!page || (!page.ready() && !body.contains(el))) {
          __paintedSkeleton = true;
          body.innerHTML = skeletonFor(at.form ? 'prechat' : 'list');
          return;
        }
        var html = Presentation.pageHtml('<div data-gs-ticket-here></div>');
        if (html !== frame || !body.contains(el)) {
          frame = html;
          body.innerHTML = html;
          var here = body.querySelector('[data-gs-ticket-here]');
          here.parentNode.replaceChild(el, here);
        }
        // What was pressed to open it is gone: it has the focus, unless the visitor is on the site by now.
        var held = document.activeElement;
        if (at.land && (!held || held === document.body || held === shadowRoot.host)) page.focus(at.row);
        at.land = false;
      }
      /** The chat, or its leave-a-message form, in the page's place, with what was written ({ message, name, email, phone }). */
      function instead(given) {
        var was = at || {};
        at = null;
        plain = true;
        function put() {
          var text = given && given.message;
          if (text) moved(was);
          if (deriveChatTabState().name === ENTRY_FLOW_STATE.OFFLINE_CONTACT) { if (given) chatUI.fallbackValues(given); }
          else if (text && !getDraftFor(currentDraftKey())) setDraftFor(currentDraftKey(), text);
          renderBody();
          restoreDraftToInput();
          if (was.run && !was.away) flows.failed();
          var field = !isCoarsePointer() && (body.querySelector('[data-fb="message"]') || msgInput);
          if (field) field.focus();
        }
        if (was.run) switchTab('chat');
        if (shellStore.get().activeTab === 'chat') put(); else goCurrent({ noIntro: true, then: put });
      }
      var hands = {
        words: function () { return (config.tickets || {}).words || {}; },
        speaks: speaks,
        t: t,
        forms: forms,
        identity: identity,
        read: function (then) {
          var one = early;
          early = null;
          if (!one) ask(null, then); else if (one.said) then(one.said[0], one.said[1]); else one.then = then;
        },
        send: ask,
        note: note,
        off: function () { off = true; },
        shown: function () { if (at && !entering && !body.contains(host('page'))) renderBody(); },
        back: function () { if (!page.back()) leave(); },
        message: function (given) { if (at) instead(given); },
        open: function (cid) {
          var closed = me.closed(cid);
          reads = lands = cid;
          pastCid = closed ? cid : null;
          openConversation(cid, { past: closed });
        },
        made: function (ticket, details, opened) {
          var cid = ticket.conversation_id;
          transport.sent(true);
          Util.activeHint(true);
          chatUI.contactGiven(details);
          moved(opened);
          chatUI.fallbackValues(Object.assign({ ticket: null }, opened.source === 'offline' || opened.away ? { message: '' } : null));
          // In the chat's own place, that place is the ticket's thread now: what is said of it has the page.
          if (opened.away && at) { from = chatFrom; at.land = true; switchTab('tickets'); }
          if (opened.run) flows.over(opened.run, 'ticket');
          pastCid = null;
          if (onScreen(cid)) chatUI.loadConversationHistory(cid, repaintChat); else openConversation(cid, { behind: true });
          loadConversations();
        },
        keep: function (cid, text, opened) {
          moved(opened);
          waits[cid] = text;
          chatUI.fallbackValues({ message: '', ticket: null });
          if (onScreen(cid)) chatUI.loadConversationHistory(cid, repaintChat);
        },
      };

      // ─── The ways in ───
      var TICKET = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M4 6h16v4a2 2 0 0 0 0 4v4H4v-4a2 2 0 0 0 0-4zM14 6v12" stroke-dasharray="none"/></svg>';
      /** The button of one place: the list when they have a ticket, else the form. */
      function door(name, mine, press) {
        var el = host(name);
        if (!el.firstChild) {
          el.innerHTML = '<button type="button" class="gs-ticket-way">' + TICKET + '<span></span></button>';
        }
        var b = el.firstChild;
        b.setAttribute('data-ticket-way', mine ? 'mine' : 'create');
        b.lastChild.textContent = word(mine ? 'mine' : 'create');
        b.onclick = press || function () { (mine ? list : open)({ source: name }); };
        return el;
      }

      // In the chat's menu (createMenuItems): a new one, except in a ticket's own thread, and theirs once there is one.
      (ctx.menuItems = ctx.menuItems || []).push(function () {
        if (!cfg()) return null;
        var items = [];
        if (!me.bar(chatStore.get().conversationId)) items.push({ id: 'ticket', order: 50, icon: TICKET, label: word('create'), run: function () { open({ source: 'chat' }); } });
        if (has) items.push({ id: 'tickets', order: 55, icon: TICKET, label: word('mine'), run: function () { list({ source: 'list' }); } });
        return items;
      });

      shellStore.subscribe(function (s) {
        if (s.activeTab !== 'chat') { reads = lands = null; plain = false; }
        if (s.isOpen && !wasOpen && at && page) page.again();
        wasOpen = !!s.isOpen;
      });

      var me = {
        // What a menu of the widget needs for its entry: on(), word('mine') and
        // list({ source: 'list' }) (docs/visitor-widget/P5.md §7.2).
        on: function () { return !!cfg(); },
        word: word,
        open: open,
        list: list,
        /** The ticket the thread `cid` is, with its state now; null when it is none. */
        bar: function (cid) { return cfg() && known[cid] ? Object.assign({}, known[cid].ticket, { state: stateOf(cid) }) : null; },
        /** It is a ticket that was closed: nothing is written in it any more. */
        closed: function (cid) { return !!known[cid] && known[cid].ticket.state === 'closed'; },
        /** `cid`'s history is in, with the ticket it is; what waited for that thread goes to its composer, unless it is in it. */
        loaded: function (cid, ticket) {
          var text = waits[cid];
          function flat(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
          delete waits[cid];
          if (ticket) note([Object.assign({}, ticket)]);
          if (me.closed(cid)) unsent(cid);
          if (!text || said().some(function (m) { return m.sender === 'visitor' && flat(m.body) === flat(text); })) return;
          addDraft(cid, text);
          restoreDraftToInput();
        },
        /** How the server says a conversation stands (the thread list, /poll, its end): open or pending, who wrote last says more. */
        told: function (cid, status) {
          if (!known[cid] || !status) return;
          var was = stateOf(cid), last = onScreen(cid) && said().pop(), over = /^(resolved|closed)$/;
          var state = over.test(status) ? status : !over.test(was) ? was : last && last.sender === 'visitor' ? 'waiting_for_team' : 'waiting_for_you';
          if (state === was) return;
          keep(cid, Object.assign({}, known[cid].ticket, { state: state }));
          if (onScreen(cid)) Promise.resolve().then(function () { if (state === 'closed') unsent(cid); repaintChat(); });
        },
        /**
         * The server took nothing: `sent.conversationId` was closed while that
         * message was on its way. Its words are in the follow-up, at once when
         * the visitor has that thread before them.
         */
        ended: function (sent, ticket) {
          var cid = sent.conversationId, here = onScreen(cid);
          if (ticket) note([ticket]);
          if (here) unsent(cid, sent.clientMessageId); else addDraft(cid, sent.text);
          if (here && shellStore.get().isOpen && shellStore.get().activeTab === 'chat') open({ source: 'chat', followUp: cid, lead: function () { return word('closedHint'); } });
        },
        /** Something came in: their list, when it is on screen, is read again a moment later (in a closed panel, once it is open). */
        again: function () {
          if (!at || timer) return;
          timer = setTimeout(function () { timer = null; if (at && page && wasOpen) page.again(); }, 3000);
        },
        /** At the end of home. */
        home: function () {
          var scroller = body && body.querySelector('.wy-home-scroll');
          if (!cfg()) { drop('home'); return; }
          if (!scroller || scroller.closest('.wy-skeleton')) return;
          var el = door('home', has);
          var after = langUi && langUi.node.parentNode === scroller ? langUi.node : null;
          if (el.parentNode !== scroller || el.nextSibling !== after) scroller.insertBefore(el, after);
        },
        /** Under the leave-a-message form, whose last row is in `parent`; what was typed there goes along. */
        beside: function (parent) {
          if (!cfg()) { drop('offline'); return; }
          parent.appendChild(door('offline', false, function () {
            if (!plain) { open({ source: 'offline', said: chatUI.fallbackValues() }); return; }
            plain = false;
            renderBody();
          }));
        },
        /** The workspace prefers a ticket to a message left, and the visitor did not ask for that one. */
        prefers: function () { return !plain && !!cfg() && cfg().mode === 'prefer'; },
        /** Where the leave-a-message form belongs: the ticket form, for a workspace that prefers it; false = that form. */
        away: function () {
          if (!me.prefers()) return false;
          if (!at || !at.away) {
            var run = flows.run();
            if (ctx.__quotaDraft) chatUI.fallbackValues({ message: ctx.__quotaDraft });
            ctx.__quotaDraft = '';
            enter({
              source: run ? 'flow' : 'offline', form: true, away: true, said: chatUI.fallbackValues(), run: run,
              department: (run && flows.department()) || ctx.departments.getSelectedId(),
              // The sentence that form begins with.
              lead: function () {
                return ctx.__quotaFull === true || (config.availability || {}).quota_full === true ? t('quotaFullIntro')
                  : offlineMessageOf(config) || presenceStore.get().introLabel || t('fallbackIntro');
              },
            });
          }
          paint();
          return true;
        },
        /** The tab `tickets`. */
        page: function () {
          if (!cfg()) { switchTab('home'); return; }
          if (!at) enter({ source: 'list', land: true });
          paint();
        },
        /** After each paint: whether the page is still up, and what stands in the chat. */
        stand: function () {
          if (!painted) at = null;
          painted = false;
          var cid = chatStore.get().conversationId;
          var zone = cfg() && inputBar && chatFrame && chatFrame.parentNode === body && !threadWaits() && inputBar.parentNode;
          var ticket = zone && me.bar(cid);
          if (ticket && !mod && !barAsked) { barAsked = true; withModule(function (m) { if (m) repaintChat(); }); }
          var lines = chatFrame && chatFrame.querySelector('.wy-chat-scroll-host');
          if (!ticket || !mod || !lines) drop('bar');
          else {
            var view = { screen: 'bar', ticket: ticket };
            if (bar) bar.set({ view: view });
            else {
              bar = mod.create(Object.assign({ view: view, on: { follow: function (id) { open({ source: 'chat', followUp: id }); } } }, speaks()));
              host('bar').appendChild(bar.node);
            }
            if (lines.previousSibling !== host('bar')) lines.parentNode.insertBefore(host('bar'), lines);
            // Opened from their page, which had the focus and is gone (never out of the composer or the site).
            if (String(lands) === String(cid)) {
              lands = null;
              if (!shadowRoot.activeElement && (!document.activeElement || document.activeElement === document.body)) bar.focus();
            }
          }
          // Beside a composer of theirs, or the offline message alone; never beside a form, a step or a ticket.
          var state = zone && !ticket && !isPastChat() && !flows.asks() && deriveChatTabState().name;
          var alone = state === ENTRY_FLOW_STATE.OFFLINE_NOTICE;
          if (!state || (!alone && (inputBar.style.display === 'none' || contextualNeedsPrechat()))) { drop('chat'); return; }
          var el = alone ? door('chat', false, function () { open({ source: 'offline' }); }) : door('chat', has);
          if (zone.firstChild !== el) zone.insertBefore(el, zone.firstChild);
        },
        /** "Back" of the page and of a thread opened from it. */
        returns: function () {
          var tab = shellStore.get().activeTab;
          if (tab === 'tickets') { if (page) hands.back(); else leave(); return true; }
          if (tab !== 'chat' || !reads || !onScreen(reads)) return false;
          go({ source: 'list', row: reads }, from);
          return true;
        },
        language: function () {
          off = false;
          early = null;
          if (!config.tickets) { at = null; if (shellStore.get().activeTab === 'tickets') switchTab('home'); return; }
          if (bar) bar.set(speaks());
          if (page) page.language();
        },
      };
      return me;
    }
    tickets = ctx.tickets = createTickets();

    // ─── The chat's menu and the visitor's other tabs (docs/visitor-widget/P6.md §6, §7) ───
    createMenuItems(ctx, [shellStore, chatStore, conversationsStore, identityStore, attachmentStore, uiPrefsStore, callSurfaceStore]);
    function callHere() { return /^(connecting|connected|reconnecting)$/.test(callSurfaceStore.get().phase); }
    /** The visitor's messages of the thread on screen that stand at one of `states`. */
    function ownAt(states) {
      return (chatStore.get().messages || []).some(function (m) { return m.sender === 'visitor' && states.test(m.status || ''); });
    }
    /** The conversation the visitor ended: what they had not sent goes, its closed line and its rating come, the other tabs hear of it. */
    function chatEnded(cid) {
      setPendingQuote(null);
      finishRecording(false);
      resetAttachment();
      hideThinkingIndicator();
      setDraftFor(cid, '');
      restoreDraftToInput();
      chatChanged(cid);
      ctx.tabs.tell({ v: 1, t: 'changed', cid: String(cid) });
    }
    /** `cid` is not as this tab last read it (begun, ended or rated, here or in another tab): it, its rating and the list are read again. */
    function chatChanged(cid) {
      if (String(chatStore.get().conversationId) === String(cid)) {
        chatUI.loadConversationHistory(cid, renderBody, isPastChat());
        ctx.rating.again(cid);
      }
      (function list() {
        if (conversationsStore.get().loading) { setTimeout(list, 500); return; }
        loadConversations(function () { if (shellStore.get().activeTab !== 'chat') renderBody(); });
      })();
    }
    /** Another tab read `cid` up to `at` (the server's time of its newest line there, 0: not known): its replies are not new here either, also those this tab has yet to hear of. */
    function readElsewhere(cid, at) {
      readTo[cid] = Math.max(readTo[cid] || 0, at);
      delete readOwed[cid];
      delete listedAt[cid];
      if (convMeta[cid]) convMeta[cid].unreadReplies = 0;
      conversationsStore.set({ items: convItems().map(function (c) { return String(c.id) === cid ? Object.assign({}, c, { unreadCount: 0 }) : c; }) });
      var per = Object.assign({}, notifyStore.get().perConversation);
      if (!per[cid]) return;
      delete per[cid];
      notifyStore.set({ perConversation: per, totalUnread: Object.keys(per).reduce(function (sum, id) { return sum + per[id]; }, 0) });
    }
    function speaks() { return Object.assign({ dates: localeTag(true) }, chatUI.forms.speaks()); }
    ctx.tabs = createTabs({
      ctx: ctx,
      speaks: speaks,
      say: say,
      note: function (text) { var ui = ctx.controls.ui(); if (ui) ui.note(text); else say(text); },
      /** This tab, for the window that is to take its place: the current conversation (never a past one) and what is typed. */
      here: function () {
        var cid = ownCid();
        return {
          loaded: !!conversationsStore.get().loaded,
          cid: cid ? String(cid) : null,
          knows: function (id) { return !!convItem(id); },
          text: msgInput && !isPastChat() ? msgInput.value : '',
          call: callHere(),
          busy: callHere() || recordingActive || attachmentStore.get().status === 'uploading',
          holds: attachmentStore.get().status !== 'idle' || !!pendingQuote,
        };
      },
      hush: function () { notify.stopRingtone('other_tab', true); },
      heard: function (m) {
        if (m.t === 'read') readElsewhere(m.cid, m.at);
        else if (m.t === 'changed') chatChanged(m.cid);
        else if (m.t === 'sound') uiPrefsStore.set({ soundEnabled: m.on });
      },
      /** What was typed in the page this window came from, or in the window that is gone. */
      draft: function (cid, text) { setDraftFor(cid || DRAFT_PENDING_KEY, text); restoreDraftToInput(); },
      /** In the window: the current conversation, whatever view it opened on. */
      show: function () { instance.setTab('chat'); },
      /** The window has it all now: the panel goes from the page, and the typed `text` it took along. */
      hide: function (text) {
        if (text && msgInput && msgInput.value === text) { msgInput.value = ''; syncDraftFromInput(); restoreDraftToInput(); }
        var has = ctx.tabs.here();
        if (has.busy || has.holds) return; // (begun, or picked, while the window was starting: it stays in sight)
        instance.close();
        if (shell && typeof shell.onOpenState === 'function') { try { shell.onOpenState(); } catch (_) { /* its own */ } }
      },
    });
    /** The conversation in `s` has ended: it closes with its closed line, unless the server's list, newer than that, has it live again (reopened, with nothing written since). */
    function threadEnded(s) {
      var line = ctx.rating.last(s);
      var c = line && convItem(s.conversationId);
      return !!line && !(liveConv(c) && Date.parse(metaOf(c).updatedAt) > line.serverAt);
    }
    ctx.controls = createControls({
      ctx: ctx, t: t, say: say, speaks: speaks,
      panel: panel,
      header: chatQ('[data-chat-header]'),
      own: !!(Presentation.features && Presentation.features.chatMenu),
      /** The conversation on screen: `past` is history, `ended` closed, `wrote`: the visitor has, in it, `any`: anybody has. */
      thread: function () {
        var s = chatStore.get();
        var cid = chatUI.isForcingNewConversation() ? null : s.conversationId;
        return { cid: cid ? String(cid) : null, past: isPastChat(), ended: threadEnded(s), wrote: ownAt(/^(?!sending$|failed$)/), any: !!(s.messages || []).length };
      },
      /** What is on its way, and has to arrive before the conversation can end. */
      pending: function () { return attachmentStore.get().status === 'uploading' ? 'upload' : ownAt(/^sending$/) ? 'sending' : ''; },
      /** Something typed, quoted, attached, recorded or not gone yet: an end deletes it. */
      unsaved: function () {
        return !!(msgInput && msgInput.value.trim()) || !!pendingQuote || recordingActive || attachmentStore.get().status !== 'idle' || ownAt(/^failed$/);
      },
      hold: chatUI.holdUnsent,
      release: function (gone) { chatUI.releaseUnsent(gone, renderBody); },
      calls: function () { return callHere() || ctx.tabs.callElsewhere(); },
      soundAllowed: !(config.features && config.features.notificationSound === false),
      sound: function (on) {
        if (typeof on === 'boolean') uiPrefsStore.set({ soundEnabled: on });
        return !!uiPrefsStore.get().soundEnabled;
      },
      ended: chatEnded,
      repaint: function () { if (shellStore.get().isOpen) renderBody(); },
    });
    // Their modules come with the visitor's first intent, a panel that opens;
    // the tabs' also with something to share: a reply to be read, a call.
    shellStore.subscribe(function (s) {
      if (s.isOpen) { ctx.controls.wake(); ctx.tabs.wake(); }
      if (!s.isOpen || s.activeTab !== 'chat') ctx.controls.close();
    });
    // Another thread: the menu and its question were about the one before.
    var ctlCid = chatStore.get().conversationId;
    chatStore.subscribe(function (s) {
      if (String(s.conversationId) === String(ctlCid)) return;
      ctlCid = s.conversationId;
      ctx.controls.close();
    });
    notifyStore.subscribe(function (s) { if (s.totalUnread > 0) ctx.tabs.wake(); });
    var callWas = false;
    callSurfaceStore.subscribe(function () {
      if (callHere() === callWas) return;
      callWas = !callWas;
      ctx.tabs.tell({ v: 1, t: 'call', on: callWas });
    });

    // ─── The place in the queue (`modules.queue`: the option `queuePlace` of
    // a template without features; the others have it in runtime-late.js) ───
    var queue = null;
    var queueAsked = false;
    function queueRow(s) {
      var mod = ModuleLoader.modules.queue;
      var msgs = s.messages || [];
      var i = mod && s.conversationId ? mod.queuedRow(msgs) : -1;
      return i < 0 ? null : { at: i, cid: String(s.conversationId), row: msgs[i].__id || i, away: (msgs[i].metadata || {}).reason === 'nobody_online' };
    }
    /** `view.queue` for the thread's queued line, null without a place to show. */
    ctx.queueView = function (s) {
      var r = queue && queueRow(s);
      var place = r && queue.get(r.cid, r.row);
      return place ? { at: r.at, position: place.position, waitMinutes: place.waitMinutes, away: r.away } : null;
    };
    function syncQueue() {
      if (queue) { queue.sync(); return; }
      if (queueAsked || !(config.modules && config.modules.queue)) return;
      if (!(chatStore.get().messages || []).some(function (m) { return m && m.metadata && m.metadata.kind === 'routing_in_queue'; })) return;
      queueAsked = true;
      ModuleLoader.loadFor(ctx, 'queue', 'runtime-queue.js', function (mod) {
        if (!mod || typeof mod.create !== 'function') return;
        var shown = function () { return readInView() && deriveChatTabState().name !== ENTRY_FLOW_STATE.HANDOFF_PRECHAT; };
        queue = mod.create({
          wanted: function () { return shown() ? queueRow(chatStore.get()) : null; },
          ask: function (cid, cb) {
            ctx.fetchWith(ctx.apiBase + '/api/widget/queue?workspace_id=' + encodeURIComponent(ctx.workspaceId) +
              '&conversation_id=' + encodeURIComponent(cid), { method: 'GET' }).then(function (r) {
              return r.json().catch(function () { return {}; }).then(function (j) { cb(r.status, j); });
            }).catch(function () { cb(0, {}); });
          },
          onChange: function () { if (shown()) renderBody(); },
        });
        queue.sync();
      });
    }
    // Another conversation asks at once, not when this one's turn comes.
    ConvEpoch.onChange(function () { if (queue) queue.stop(); });
    document.addEventListener('visibilitychange', syncQueue);

    // The panel opened: Help's list is asked for again (one that failed, or
    // is no longer fresh), and home gets its cards; closed, a video stops.
    var kbSawOpen = false;
    shellStore.subscribe(function (s) {
      var opened = s.isOpen && !kbSawOpen;
      kbSawOpen = !!s.isOpen;
      if (!s.isOpen) stopCardVideo();
      syncQueue();
      if (!opened || (s.activeTab !== 'home' && s.activeTab !== 'help')) return;
      kbUI.again();
      if (kbEnabled && kbUI.due()) renderBody();
      else if (s.activeTab === 'home') placeHomeEnd();
    });
    kbStore.subscribe(function () { panel.classList.toggle('kb-none', !!kbEnabled && kbNone()); });


    // Canonical entry-flow state names (spec §21). Internal naming only —
    // no visual/template redesign implied. See deriveChatTabState() below
    // for which of these the client can actually distinguish today.
    var ENTRY_FLOW_STATE = {
      AI_CHAT: 'AI_CHAT',
      HUMAN_WELCOME: 'HUMAN_WELCOME',
      PRECHAT_FOR_HUMAN: 'PRECHAT_FOR_HUMAN',
      HANDOFF_PRECHAT: 'HANDOFF_PRECHAT',
      OFFLINE_CONTACT: 'OFFLINE_CONTACT',
      // Away with the offline mode "show only the offline message": the
      // owner's message alone, no form and no composer.
      OFFLINE_NOTICE: 'OFFLINE_NOTICE',
      // CONNECTING_TO_AGENT / WAITING_UNASSIGNED / HUMAN_CONNECTED /
      // OFFLINE_SUBMITTED collapse to this: the widget has no
      // assignment/routing-outcome signal in /config or the message
      // stream to draw distinct chrome for them — today they're conveyed
      // purely via chat message text (server-side resolveHandoffAckMessage
      // / operator's own first reply / the offline form's own status
      // text). Naming it ACTIVE_THREAD is honest about that gap rather
      // than faking a distinction the client can't make.
      ACTIVE_THREAD: 'ACTIVE_THREAD',
    };

    // Contextual pre-chat (spec §4) — the most important entry-flow change:
    // when the AI is effectively visitor-facing (enabled, real auto-reply
    // mode, intro enabled — the same suppressGreeting signal the intro
    // request below trusts) and this is a fresh conversation with no
    // messages yet, the visitor goes STRAIGHT into AI chat with zero
    // friction, even if the owner has pre-chat fields turned on. Pre-chat
    // becomes relevant again the moment the conversation has any messages
    // (AI already said something, or a human handoff/welcome started).
    //
    // AI-online + Human-offline is a fully valid state (the AI can run
    // 24/7) — the offline contact form only takes over when there is
    // genuinely no one, human or AI, available to answer.
    function deriveChatTabState() {
      var ai = ctx.config && ctx.config.aiAgent;
      var aiActiveNow = !!(ai && ai.suppressGreeting === true);
      var msgs = chatStore.get().messages || [];
      var hasMsgs = msgs.length > 0;
      // While the AI still owns the conversation, pre-chat must never
      // interrupt the visitor — not on the first open and not mid-thread.
      // Contact details are only asked once the AI actually hands off to a
      // human (explicit escalation, an actual human reply, OR the AI's own
      // handoff-transition message — e.g. the visitor just typed "connect
      // me to a human" and the AI replied "sure, connecting you now").
      // That last case has NO human-sender message yet (no operator has
      // joined), so it was previously
      // invisible to this check — the server already tags exactly this
      // moment via conversation_messages.metadata.handoff === true on the
      // AI's own transitional message (see engine.ts's three handoff
      // insertAiMessage call sites, all pass handoff: true) — reuse that
      // signal instead of guessing from sender type alone.
      var handedOff = msgs.some(function (m) {
        var s = m && (m.senderType || m.sender || m.role || '');
        if (s === 'agent' || s === 'operator' || s === 'human') return true;
        return !!(m && m.metadata && m.metadata.handoff === true);
      });
      var aiOwnsThread = aiActiveNow && !handedOff;
      var flow = aiOwnsThread ? 'ai_entry' : (aiActiveNow ? 'ai_handoff' : 'human_entry');

      // A conversation whose history did not come exists all the same: no
      // form takes its place, and it can be written in.
      if (chatUI.threadMissing()) {
        return { name: ENTRY_FLOW_STATE.ACTIVE_THREAD, aiActiveNow: aiActiveNow, hasMsgs: hasMsgs, aiOwnsThread: aiOwnsThread };
      }

      // Simple billing phase 4 — the monthly chat quota is full: a new
      // conversation cannot start (with a human or the AI), so the
      // leave-a-message form owns the tab whatever offline_mode says. An
      // existing thread keeps working (replies never count against it).
      var quotaFull = ctx.__quotaFull === true
        || !!(ctx.config && ctx.config.availability && ctx.config.availability.quota_full === true);
      if (quotaFull && !hasMsgs && !chatStore.get().conversationId) {
        return { name: ENTRY_FLOW_STATE.OFFLINE_CONTACT, aiActiveNow: aiActiveNow, hasMsgs: hasMsgs, aiOwnsThread: aiOwnsThread };
      }
      // Nobody (human or AI) answers, and the owner chose to show only the
      // offline message: a new thread is that message, before any form.
      var pNow = presenceStore.get();
      if ((pNow.status === 'offline' || pNow.status === 'unavailable') && pNow.offlineMode === 'show_offline_message'
          && !hasMsgs && !aiActiveNow && !chatStore.get().conversationId) {
        return { name: ENTRY_FLOW_STATE.OFFLINE_NOTICE, aiActiveNow: aiActiveNow, hasMsgs: hasMsgs, aiOwnsThread: aiOwnsThread };
      }

      // Nobody (human or AI) answers a new thread and messages are taken: the
      // leave-a-message form at once, which asks for the details itself; a
      // pre-chat, which speaks of an operator, never comes before it.
      // A guided flow that ended with nobody there ends in that form too.
      if (flows && flows.leaves()) {
        return { name: ENTRY_FLOW_STATE.OFFLINE_CONTACT, aiActiveNow: aiActiveNow, hasMsgs: hasMsgs, aiOwnsThread: aiOwnsThread };
      }
      var asks = identity.shouldRequirePrechat(flow) && !ext('skip');
      var isOfflineFallbackMode = (pNow.status === 'offline' || pNow.status === 'unavailable')
        && (pNow.offlineMode === 'contact_fallback' || pNow.offlineMode === 'capture_message');
      // With no details, no fields of the workspace's own and no ticket to ask
      // for, a renderer feature may take the message in the thread instead (ext 'away').
      if (isOfflineFallbackMode && !hasMsgs && !aiActiveNow && (asks || (ctx.config.forms || {}).offline || (tickets && tickets.prefers()) || !ext('away'))) {
        return { name: ENTRY_FLOW_STATE.OFFLINE_CONTACT, aiActiveNow: aiActiveNow, hasMsgs: hasMsgs, aiOwnsThread: aiOwnsThread };
      }
      if (asks) {
        // Presentation choice — a full-page form may only take over the tab
        // when there is genuinely nothing to hide behind it. The moment the
        // thread already has messages (the classic case: the AI just handed
        // off to a human), the form MUST render as an inline card inside the
        // chat so the conversation the visitor already had stays visible —
        // this is the designed handoff experience. `handedOff` alone is not
        // enough: once a human takes over, `aiActiveNow` can flip to false
        // and the flow degrades to 'human_entry' mid-thread.
        var inlineCard = handedOff || hasMsgs;
        return {
          name: inlineCard ? ENTRY_FLOW_STATE.HANDOFF_PRECHAT : ENTRY_FLOW_STATE.PRECHAT_FOR_HUMAN,
          aiActiveNow: aiActiveNow,
          hasMsgs: hasMsgs,
          aiOwnsThread: aiOwnsThread,
        };

      }
      if (aiOwnsThread) {
        return { name: ENTRY_FLOW_STATE.AI_CHAT, aiActiveNow: aiActiveNow, hasMsgs: hasMsgs, aiOwnsThread: aiOwnsThread };
      }
      if (!aiActiveNow && !hasMsgs) {
        return { name: ENTRY_FLOW_STATE.HUMAN_WELCOME, aiActiveNow: aiActiveNow, hasMsgs: hasMsgs, aiOwnsThread: aiOwnsThread };
      }
      return { name: ENTRY_FLOW_STATE.ACTIVE_THREAD, aiActiveNow: aiActiveNow, hasMsgs: hasMsgs, aiOwnsThread: aiOwnsThread };
    }

    // Contextual replacement for raw identity.needsPrechat() at every call
    // site that GATES something (blocks history load, blocks focus/draft
    // restore) rather than just rendering the form. Using the raw,
    // flow-blind check at these points reproduces the exact class of bug
    // fixed in trySend() above: an AI_CHAT visitor for whom renderBody()
    // correctly skips pre-chat would still get silently blocked here since
    // raw needsPrechat() only looks at field-presence, never flow.
    function contextualNeedsPrechat() {
      var name = deriveChatTabState().name;
      return name === ENTRY_FLOW_STATE.PRECHAT_FOR_HUMAN || name === ENTRY_FLOW_STATE.HANDOFF_PRECHAT;
    }

    /**
     * Render wrapper that owns the skeleton→content handover. It records
     * whether the pass painted a skeleton; any pass that did not is, by
     * definition, real content, which permanently disarms cold-boot
     * skeletons for this session.
     */
    function renderBody() {
      __paintedSkeleton = false;
      var flowBack = flows && flows.hold();
      renderBodyInner();
      if (flowBack) flowBack();
      if (tickets) tickets.stand();
      if (callActions) callActions.place();
      ext('body');
      ctx.markTopics();
      syncQueue();
      stopUnseenRecording();
      // Every repaint can change the scroll geometry (a new bubble, a lazy
      // image finishing, a view swap), so the pill is re-evaluated after
      // layout rather than only on scroll.
      try { requestAnimationFrame(syncJumpButton); } catch (_) {}
      if (!__paintedSkeleton && body) {
        markUsableContent();
        // Let the crossfade play once, then drop the marker so subsequent
        // re-renders (new message, typing, presence) never re-animate.
        if (body.classList && body.classList.contains('wy-crossfade')) {
          setTimeout(function () {
            try { body.classList.remove('wy-crossfade'); } catch (_) {}
          }, 200);
        }
      }
    }
    var __paintedSkeleton = false;

    function renderBodyInner() {
      if (!body) return;
      syncHeaderBrand();
      // A full-bleed call covers the body completely, so the chat below it
      // is not hidden — it is made unreachable. `inert` takes it out of the
      // tab order and off the accessibility tree without unmounting it,
      // which is what lets minimizing hand the chat straight back with no
      // re-render and no scroll position lost. A MINIMIZED call leaves
      // everything usable: that is the whole point of minimizing.
      var __cs = callSurfaceStore.get();
      var __callCovers = __cs.phase !== 'idle' && !__cs.minimized;
      try {
        body.inert = __callCovers;
        if (__callCovers) body.setAttribute('aria-hidden', 'true');
        else body.removeAttribute('aria-hidden');
      } catch (_) {}
      var tab = shellStore.get().activeTab;
      syncViewChrome(tab);
      // Another view: home's video stops, and home paints anew on the way back.
      if (tab !== 'home') { stopCardVideo(); cardsHeld = false; }
      // A renderer with features paints its skeleton until runtime-ext.js is
      // in (or its short wait is over): one paint with them, not a flip.
      if (extWait) { extHeld = true; renderLoading(); return; }
      if (tab === 'home') {
        if (inputBar) inputBar.style.display = 'none';
        // Cold boot: the home surface changes shape once the visitor's own
        // threads arrive ("Start chat" → recent list + "Start new"). Painting
        // the empty variant first produced a visible flip on every reload, so
        // hold the skeleton until the thread list is resolved.
        //
        // THIS is the single call site for loadConversations() in the whole
        // render path (renderHome()/renderConversationList() are pure
        // renders of current store state and never call it themselves — a
        // prior version had them do so via their own retry callback, which
        // recursed synchronously into a stack overflow whenever the load
        // kept failing). The `!error` guard is what makes that impossible
        // here: once a load has failed, this branch stops calling
        // loadConversations() at all — subsequent attempts happen only via
        // scheduleConversationsRetry()'s single bounded timer or an
        // explicit user retry (retryConversationsLoad()), never from a
        // render. The `!loading` guard additionally means a re-entrant
        // renderBody() call while a request is already in flight just
        // repaints the skeleton instead of starting a second request.
        var homeConvState = conversationsStore.get() || {};
        if (chatEnabled && !homeConvState.loaded && !homeConvState.error) {
          renderLoading('home');
          if (!homeConvState.loading) {
            loadConversations(function () {
              if (shellStore.get().activeTab === 'home') renderBody();
            });
          }
          return;
        }
        // A renderer feature may wait for more (the visitor's name).
        if (ext('wait')) { renderLoading('home'); return; }
        renderHome();
        refreshListSoon('home');

        if (kbEnabled && kbUI.due()) {
          var homeKb = kbDrawn();
          kbUI.ensure(function () {
            if (shellStore.get().activeTab === 'home' && kbDrawn() !== homeKb) renderHome();
          });
        }
        return;
      }
      if (tab === 'list') {
        if (inputBar) inputBar.style.display = 'none';
        // Same contract as home — see the long comment there.
        var listConvState = conversationsStore.get() || {};
        if (!listConvState.loaded && !listConvState.error) {
          renderLoading('list');
          if (!listConvState.loading) {
            loadConversations(function () {
              if (shellStore.get().activeTab === 'list') renderBody();
            });
          }
          return;
        }
        renderConversationList();
        refreshListSoon('list');
        return;
      }
      if (tab === 'tickets') {
        if (inputBar) inputBar.style.display = 'none';
        tickets.page();
        return;
      }

      if (tab === 'chat') {
        if (!identityStore.get().loaded) { renderLoading('chat'); return; }
        // A past one's bar is drawn again on each of its passes, and goes at
        // once on any other (its skeleton below while the next one loads).
        var pastBar = chatQ('[data-past-bar]');
        if (pastBar && pastBar.parentNode) pastBar.parentNode.removeChild(pastBar);
        // Opening an existing thread: hold the chat skeleton until that
        // conversation's history lands, instead of painting an empty thread.
        if (chatStore.get().historyLoading && !(chatStore.get().messages || []).length) {
          renderLoading('chat');
          return;
        }

        // A closed conversation opened from history is read-only: its
        // messages, and the renderer's bar (the way to the current one) in
        // the composer's place. Nothing can be sent from it (attemptSend),
        // and the current one's quote waits for it, out of sight.
        if (replyPreviewEl) replyPreviewEl.hidden = !pendingQuote || isPastChat();
        if (isPastChat()) {
          if (inputBar) {
            var pp = presenceStore.get();
            inputBar.style.display = 'none';
            inputBar.insertAdjacentHTML('beforebegin', Presentation.pastBarHtml({
              current: !!currentConversation(),
              online: pp.status === 'online' && pp.liveChatEnabled !== false,
            }));
            var on = noChatToOffer() && inputBar.parentNode.querySelector('[data-chat-current]');
            if (on) on.hidden = true;
          }
          chatUI.renderChat(mountChatFrame() || body);
          return;
        }
        // The current one, first shown: it stays current a while after it ends.
        holdShown();

        // A guided flow under way has the tab: its steps stand in the thread
        // (flows.hold puts them there), with the composer under it. A form
        // it needs first, or ends in, is drawn as anywhere else, below.
        if (flows.turn()) {
          var flowState = deriveChatTabState().name;
          ext('lock', ENTRY_FLOW_STATE.ACTIVE_THREAD);
          // (Where only the offline message is offered, nothing can be written.)
          if (inputBar) inputBar.style.display = flowState === ENTRY_FLOW_STATE.OFFLINE_NOTICE ? 'none' : 'flex';
          chatUI.renderChat(mountChatFrame() || body);
          return;
        }

        // Phase 8H — department gate (chat). Multi mode shows a lightweight
        // selector BEFORE pre-chat. Single mode auto-binds in resolver.
        // General mode is a no-op. Resolved-once-per-session via store.
        if (!flows.shows() && renderDepartmentGateIfNeeded('chat')) return;

        // Entry-flow state (spec §21) — ONE deterministic decision point
        // instead of scattered/contradictory booleans. Every branch below
        // reads only from `state`.
        //   PRECHAT_FOR_HUMAN / HANDOFF_PRECHAT — pre-chat form owns the tab.
        //   OFFLINE_CONTACT   — dedicated offline capture form owns the tab.
        //   AI_CHAT / HUMAN_WELCOME / ACTIVE_THREAD — normal chat renders;
        //     these three are honestly collapsed into one render path
        //     (chatUI.renderChat) because the widget has no assignment/
        //     routing-outcome signal to draw distinct chrome for
        //     CONNECTING_TO_AGENT / WAITING_UNASSIGNED / HUMAN_CONNECTED —
        //     today those are conveyed purely via chat message text
        //     (resolveHandoffAckMessage server-side). The name is still
        //     derived and used below to decide the AI-intro request.
        var state = deriveChatTabState();
        // A renderer feature may keep a locked composer under the pre-chat card.
        var lockComposer = ext('lock', state.name);

        if (state.name === ENTRY_FLOW_STATE.PRECHAT_FOR_HUMAN || state.name === ENTRY_FLOW_STATE.HANDOFF_PRECHAT) {
          // Composer must be invisible while pre-chat is showing — visitor
          // cannot send a message until they've identified themselves.
          if (inputBar) inputBar.style.display = lockComposer ? 'flex' : 'none';
          var onPrechatSubmitted = function () {
            // Pre-chat just submitted → reveal composer for the now-identified visitor.
            if (inputBar) inputBar.style.display = 'flex';
            ext('prechat', identity);
            renderBody();
            if (msgInput) setTimeout(function () { msgInput.focus(); }, 100);
            // Phase 3 — AI Agent pre-chat intro. Fire-and-forget; never
            // blocks the chat. Backend enforces mode/intro_enabled and
            // dedupes by (conversation_id | session_id).
            // P0-AI — human pre-chat must NOT hand the visitor to an AI that
            // cannot answer. Same single guard as every other entry flow.
            try { if (canRequestVisitorAiIntro()) requestAiAgentIntro('prechat_submit'); } catch (_) {}

          };
          // HANDOFF_PRECHAT (mid-thread, after an AI conversation already
          // happened) renders fields inline, inside the message list, so the
          // prior conversation stays visible — the full-page form is only
          // for PRECHAT_FOR_HUMAN, the very first thing a visitor sees.
          // A renderer feature may ask in the thread for a first chat too
          // (ext 'inline', which also learns how to report the submit).
          var inline = ext('inline', onPrechatSubmitted);
          if (state.name === ENTRY_FLOW_STATE.HANDOFF_PRECHAT || inline) {
            chatUI.renderHandoffPrechatInline(mountChatFrame() || body, identity, ctx.locale, onPrechatSubmitted);
          } else {
            chatUI.renderPreChat(body, identity, ctx.locale, onPrechatSubmitted);
          }
          return;
        }

        if (state.name === ENTRY_FLOW_STATE.OFFLINE_NOTICE) {
          // The owner's offline message alone, as the empty thread's welcome
          // bubble (which every template draws), with no composer.
          if (inputBar) inputBar.style.display = 'none';
          // (No topic either: there is nobody to send one to.)
          var ownWelcome = config.welcomeMessage;
          var ownTopics = (config.templateOptions || {}).topics;
          config.welcomeMessage = offlineMessageOf(config) || t('offlineNotice');
          if (ownTopics) config.templateOptions.topics = [];
          try { chatUI.renderChat(mountChatFrame() || body); } finally {
            config.welcomeMessage = ownWelcome;
            if (ownTopics) config.templateOptions.topics = ownTopics;
          }
          return;
        }

        if (state.name === ENTRY_FLOW_STATE.OFFLINE_CONTACT) {
          // Contact-fallback form owns the input area — hide the chat composer.
          if (inputBar) inputBar.style.display = 'none';
          // (A workspace that prefers tickets has their form here.)
          if (tickets.away()) return;
          chatUI.renderContactFallback(body, identity, ctx.locale, presenceStore.get(), function () {
            renderBody();
          });
          return;
        }

        // AI_CHAT / HUMAN_WELCOME / ACTIVE_THREAD — composer visible.
        if (inputBar) inputBar.style.display = 'flex';
        // Phase 4 — already-identified visitors (no pre-chat needed) still
        // get the AI intro the first time they open chat with no history.
        // Backend dedupes by conversation/session so it's safe to call
        // every render — the in-flight guard prevents duplicate requests.
        try {
          // AI Proactive Nudge continuity — consume the pending flag exactly
          // once and keep it in module-scope state (window global is
          // cleared immediately) so it survives subsequent re-renders of
          // this same open cycle.
          if (window.__gs_pending_nudge_intro) {
            pendingNudgeIntro = window.__gs_pending_nudge_intro;
            window.__gs_pending_nudge_intro = null;
          }
          // Don't let the AI intro race ahead of a Smart Engagement
          // chat_message surface that is the reason this tab is open —
          // the visitor should see the operator-configured nudge first,
          // not have the AI cut in front of it. Once that surface is
          // dismissed, the next render (smartSurface null) fires normally.
          // A pending nudge intro suppresses the generic AI greeting the
          // same way — the visitor already saw this exact message in the
          // launcher bubble; a "Hi, I'm X…" greeting right after it would
          // be jarring and repetitive, and the nudge context must continue
          // the topic, not restart it.
          if (state.name === ENTRY_FLOW_STATE.AI_CHAT && !smartSurface && !pendingNudgeIntro) {
            if (canRequestVisitorAiIntro()) requestAiAgentIntro('chat_open');
          }
        } catch (_) {}
        chatUI.renderChat(mountChatFrame() || body);
        renderSmartDock();
        renderNudgeIntroBanner();
      } else if (tab === 'help') {
        if (inputBar) inputBar.style.display = 'none';
        // Knowledge Base cold entry: articles are fetched lazily, so paint the
        // KB skeleton first and swap it for the real list when it resolves.
        // A list read before is shown at once, and read again behind it.
        var drawn = '';
        var listed = false;
        var drawHelp = function () {
          var now = kbDrawn();
          listed = true;
          // Nothing new, or an article being read: the visitor's place stays.
          if (drawn && (drawn === now || kbUI.x.article || kbUI.x.loading)) return;
          drawn = now;
          kbUI.render(body);
          markUsableContent('articles');
        };
        kbUI.ensure(function () { if (shellStore.get().activeTab === 'help') drawHelp(); });
        if (listed) return;
        if (kbStore.get().loaded) drawHelp();
        else renderLoading('articles');
      }

    }

    // Pass 2 — re-render whenever the in-panel call surface changes so
    // status text, mic/cam state, and remote tracks paint immediately.
    callSurfaceStore.subscribe(function () { renderCallHost(); renderBody(); });
    callSurfaceStore.subscribe(notifySmartInteractionChange);
    shellStore.subscribe(notifySmartInteractionChange);
    chatStore.subscribe(function () {
      var msgs = chatStore.get().messages || [];
      for (var mi = 0; mi < msgs.length; mi++) {
        if (msgs[mi].sender === 'visitor') { visitorRepliedFlag = true; break; }
      }
      notifySmartInteractionChange();
    });

    // Re-render body when presence flips so fallback/normal swap takes effect.
    // Never under a visitor typing into a form (the leave-a-message or the
    // first one): it stays (the server takes it whatever the team's state by
    // then). (Any other repaint keeps what is typed: renderContactFallback.)
    presenceStore.subscribe(function () {
      var at = shellStore.get().activeTab;
      if (at === 'chat' && formTyped()) return;
      if (at === 'chat' || at === 'home') renderBody();
    });

    // ─── Wire transport events to UI ───
    //
    // Phase 4: This is the SINGLE source of truth for incoming-message side
    // effects. We never duplicate this elsewhere. From one event we:
    //   1. merge into chat store (existing behavior)
    //   2. update unread (per-conversation + global) — skip own messages,
    //      skip duplicates by id, skip when active conversation is visible
    //   3. show in-shell toast (panel closed)
    //   4. play optional sound (if user-enabled + has interacted)
    transport.on('message', function (payload) {
      // P0-4 — `payload.messages` is already filtered by the transport to the
      // ACTIVE conversation. `allMessages` still carries every frame so
      // unread counters and call-invitation scanning keep working for other
      // threads without those frames ever entering the active chat store.
      var incoming = (payload && payload.messages) || [];
      var allIncoming = (payload && payload.allMessages) || incoming;
      // One conversation: a fresh thread nobody wrote in takes the
      // conversation an answer of the team's comes in (an operator's
      // outreach; an answer reopens a closed one). A realtime frame carries
      // no status, so a system row (a close) never does; a /poll answer
      // gives its conversation's, and a closed one's old answers never do.
      if (oneChat() && !chatStore.get().conversationId) {
        for (var fi = 0; fi < allIncoming.length; fi++) {
          var fm = allIncoming[fi] || {};
          if (/^(agent|ai)$/.test(fm.sender_type || fm.role) && adoptLive(fm.conversation_id, payload.status || 'open')) break;
        }
      }
      var changed = chatUI.mergeIncoming(incoming);

      // Word-by-word reveal only for a message that just arrived live over
      // realtime/poll — never for bootstrapHistory's replay of the past,
      // which calls mergeIncoming directly and never touches this marker.
      if (changed) {
        var freshAiMsg = chatUI.getLastMergedAiMessage && chatUI.getLastMergedAiMessage();
        if (freshAiMsg) chatUI.startTypewriter(freshAiMsg);
      }
      // (Only a /poll answer says how its conversation stands.)
      if (incoming.length) tickets.told(incoming[0].conversation_id, payload.status);
      if (changed) tickets.again();
      if (changed && shellStore.get().activeTab === 'chat') renderBody();
      if (allIncoming.length) countIncoming(allIncoming);
      // A row under the closed line (a call invitation): the conversation may be live again, which its status says.
      if (changed && ctx.config.controls && ctx.config.controls.end && !closedRow(chatStore.get().messages.slice(-1)[0]) && threadEnded(chatStore.get())) loadConversations();
    });

    // Per conversation, the newest message in the thread list's last unread
    // count of it (syncUnreadFromList), until the visitor has read it.
    var listedAt = {};
    // Per conversation, the newest line the visitor has read in another tab.
    var readTo = {};
    /** Steps 2 to 4 above, for a frame's rows and for those a reload brought instead of one (threadMissed). */
    function countIncoming(allIncoming) {
      var ns = notifyStore.get();
      var seen = ns.lastMessageIds;
      var per = {};
      for (var k in ns.perConversation) {
        if (Object.prototype.hasOwnProperty.call(ns.perConversation, k)) per[k] = ns.perConversation[k];
      }
      var seenNext = {};
      for (var sk in seen) if (Object.prototype.hasOwnProperty.call(seen, sk)) seenNext[sk] = 1;

      var activeCid = chatStore.get().conversationId;
      var panelOpen = shellStore.get().isOpen;
      var activeTab = shellStore.get().activeTab;
      // A tab in the background is not looking at the chat, open or not:
      // the reply counts as unread there (title, badge, chime).
      var pageHidden = typeof document !== 'undefined' && document.hidden === true;

      var newCount = 0;
      var lastIncoming = null;
      // A new reply in the thread the visitor has open and in view: no
      // unread, but a screen reader still hears it (WCAG 4.1.3).
      var lastVisible = null;
      // The closed line arriving in that thread: heard, and nothing else (no
      // unread, title count, toast, chime or public event; once per row).
      var closedHeard = null;

      for (var i = 0; i < allIncoming.length; i++) {
        var m = allIncoming[i] || {};
        // Skip own messages (visitor/contact = the user themselves).
        var sender = m.role || m.sender || m.sender_type || 'agent';
        if (sender === 'visitor' || sender === 'contact') continue;
        if (closedRow(m)) {
          var closedCid = m.conversation_id || m.conversationId || activeCid;
          if (m.id && !seenNext[m.id] && panelOpen && activeTab === 'chat' && closedCid === activeCid && !pageHidden) closedHeard = m;
          if (m.id) seenNext[m.id] = 1;
          continue;
        }
        // De-dupe by stable id (prevents reconnect/poll from double-counting).
        var id = m.id || (m.time ? (m.time + ':' + (m.text || m.body || '')) : null);
        if (id) {
          if (seenNext[id]) continue;
          seenNext[id] = 1;
        }
        // Resolve cid for this message; fall back to active.
        var cid = m.conversation_id || m.conversationId || activeCid || '__default__';
        // Active conversation visible to the user → no unread bump.
        var isActiveVisible = panelOpen && activeTab === 'chat' && cid === activeCid && !pageHidden;
        if (cid !== '__default__' && (isActiveVisible || !(Date.parse(m.time) <= readTo[cid]))) readOwed[cid] = 1;
        // Every new line of the thread on screen counts on its "jump to
        // latest" pill, which moves only while the visitor is scrolled away
        // from it; another conversation's never does.
        if (cid === (activeCid || '__default__')) { try { noteUnseenForJump(); } catch (_) {} }
        if (isActiveVisible) { lastVisible = m; continue; }
        if (Date.parse(m.time) <= readTo[cid]) continue; // (read where the chat is, before it came here)
        // Read on the visitor's return to the page (the visibilitychange below).
        if (pageHidden && panelOpen && activeTab === 'chat' && cid === activeCid) unreadWhileHiddenCid = cid;
        // (The thread list, read again before this row came, may have counted it.)
        if (!(Date.parse(m.time) <= listedAt[cid])) per[cid] = (per[cid] || 0) + 1;
        newCount += 1;
        lastIncoming = m;
      }

      // Cap the de-dupe map so it can't grow unbounded across long sessions.
      var keys = Object.keys(seenNext);
      if (keys.length > 500) {
        var trimmed = {};
        for (var t2 = keys.length - 500; t2 < keys.length; t2++) trimmed[keys[t2]] = 1;
        seenNext = trimmed;
      }

      var total = 0;
      for (var ck in per) if (Object.prototype.hasOwnProperty.call(per, ck)) total += per[ck];
      notifyStore.set({ perConversation: per, totalUnread: total, lastMessageIds: seenNext });

      // ─── Call invitation ringtone ───────────────────────────────
      // Scan EVERY incoming message (not just newly-counted ones) for
      // system call_invitation events. Status === 'pending' starts the
      // ringtone; any other status stops it. This stays in sync whether
      // the invitation arrives fresh or as a status patch (joined /
      // expired / cancelled / declined).
      try {
        for (var ri = 0; ri < allIncoming.length; ri++) {
          var rm = allIncoming[ri] || {};
          var rmSender = rm.role || rm.sender || rm.sender_type || '';
          var rmMeta = rm.metadata || (rm.message && rm.message.metadata) || null;
          if (rmSender !== 'system' || !rmMeta || rmMeta.kind !== 'call_invitation') continue;
          if (invitationStatus(rmMeta) === 'pending') {
            if (notify.playRingtone) notify.playRingtone(rmMeta.invitation_id);
          } else if (notify.stopRingtone) {
            notify.stopRingtone('invitation_' + rmMeta.status, false, rmMeta.invitation_id);
          }
        }
      } catch (_) { /* never break on audio */ }

      // Read where it landed: the marker follows (a burst is one request).
      if (lastVisible) {
        markSeenSoon(activeCid, 1000);
        // (Their other tabs hear of it at once; the server's marker may wait.)
        ctx.tabs.tell({ v: 1, t: 'read', cid: String(activeCid), at: Date.parse(lastVisible.time) || 0 });
        // In front of the visitor (a window behind another one is not): no other tab of theirs rings for it.
        if (document.hasFocus()) ctx.tabs.seen(lastVisible.id);
      }
      if (closedHeard && !lastVisible && !(newCount > 0)) announceIncoming('', systemRowText(t, ctx.locale, 'conversation_closed', closedHeard.metadata));

      if (!(newCount > 0 && lastIncoming) && lastVisible) {
        // The open thread's reply: the typing row gives way to it, and it is
        // announced like any other (the bubble itself is in view).
        hideThinkingIndicator();
        var visMeta = lastVisible.metadata || (lastVisible.message && lastVisible.message.metadata) || null;
        var visIsSystem = !!((lastVisible.role === 'system' || lastVisible.sender_type === 'system') && visMeta && visMeta.kind);
        announceIncoming(
          aiOwnName(lastVisible.sender_type, lastVisible.sender_name) || lastVisible.from_name || (ctx.config.brandName || ''),
          visIsSystem ? systemRowText(t, ctx.locale, visMeta.kind, visMeta) : (lastVisible.text || lastVisible.body || ''),
        );
      }

      if (newCount > 0 && lastIncoming) {
        // What it reads as outside the thread: a system row (the queue
        // notice, a join) in the visitor's language, never the server's
        // English body; '' for a kind Core cannot write, which then shows
        // no toast and announces nothing (the chime and the counts stay).
        var lastMeta = lastIncoming.metadata || (lastIncoming.message && lastIncoming.message.metadata) || null;
        var lastIsSystem = !!((lastIncoming.role === 'system' || lastIncoming.sender_type === 'system') && lastMeta && lastMeta.kind);
        var lastText = lastIsSystem
          ? systemRowText(t, ctx.locale, lastMeta.kind, lastMeta)
          : (lastIncoming.text || lastIncoming.body || '');
        // Public API onMessage() — minimal, non-sensitive payload only
        // (no message id, no conversation id, no tokens). Mirrors the same
        // "new AND not currently visible" gate as the toast/announce below.
        try {
          if (window.__gs_public_events && window.__gs_public_events.emit) {
            window.__gs_public_events.emit('message', {
              text: lastText,
              senderType: lastIncoming.role || lastIncoming.sender || lastIncoming.sender_type || 'agent',
            });
          }
        } catch (_) {}
        hideThinkingIndicator();
        // Screen-reader announcement fires regardless of canToast below —
        // a sighted user viewing the open chat tab sees the new bubble
        // render; a screen-reader user needs the aria-live nudge either way.
        // An AI reply under the built-in name reads as the workspace's (aiOwnName).
        var lastSenderName = aiOwnName(lastIncoming.sender_type, lastIncoming.sender_name) || lastIncoming.from_name;
        announceIncoming(
          lastSenderName || (ctx.config.brandName || ''),
          lastText,
        );
        // Toast only when the user can't see the message (panel closed or KB tab).
        // Nor beside the chat's own window, which has it.
        var canToast = (!panelOpen || activeTab !== 'chat') && !ctx.tabs.there();
        // Silent only for a system row Core cannot write: an attachment
        // with no caption has no text either, and still toasts.
        if (canToast && (lastText || !lastIsSystem)) {
          var lastFile = lastIncoming.attachment;
          notify.showToast(lastSenderName || (ctx.config.brandName || ''), lastText || (lastFile ? attachmentPreviewText(lastFile.kind) : ''), lastIsSystem || !lastText);
        }
        ctx.tabs.chime(lastIncoming.id, notify.playBeep);
        // ─── Operator-initiated outreach: auto-open the panel ───
        // When the visitor receives an agent message but has never sent one
        // themselves, treat it as proactive outreach (operator clicked
        // "Start chat" from the Visitors page). Auto-open the chat panel so
        // the visitor immediately sees the incoming message instead of just
        // a launcher badge. We keep this gated to:
        //   • panel currently closed
        //   • zero visitor-authored messages in the merged history
        //   • we have an active conversation id (set by mergeIncoming via
        //     bootstrapHistory or polling's onConversation callback)
        // After the visitor replies once, this branch never fires again on
        // the same conversation (subsequent agent messages only buzz/toast).
        // Nor where the chat stands in a window of its own.
        if (!panelOpen && !ctx.tabs.there()) {
          var msgsNow = chatStore.get().messages || [];
          var hasVisitorMsg = false;
          for (var vm = 0; vm < msgsNow.length; vm++) {
            if (msgsNow[vm].sender === 'visitor') { hasVisitorMsg = true; break; }
          }
          if (!hasVisitorMsg) {
            // The public open() on the chat, quietly: nobody asked for it.
            shellStore.set({ activeTab: 'chat' });
            instance.open(true);
            // The loader mirrors the open state after its own calls; this
            // one it did not make (optional: an older loader has no such
            // callback).
            if (shell && typeof shell.onOpenState === 'function') {
              try { shell.onOpenState(); } catch (_) { /* its own */ }
            }
            renderBody();
          }
        }
      }
    }
    transport.on('reconnect', function () {
      Util.log('transport reconnect — refreshing history');
      // Capability-gated: only call history load if the driver supports it.
      if (transport.hasCapability && transport.hasCapability('supportsHistoryLoad')) {
        var repaint = function () {
          if (shellStore.get().activeTab === 'chat') renderBody();
        };
        // The thread on screen is reloaded, never swapped: the server's own
        // pick (its latest continuable thread) is only for a visitor with
        // none open, else another thread's messages would merge into this
        // one and the next message would go there.
        // One conversation: a past one is reloaded read-only, and with none
        // on screen the current one comes from the list, read again (its
        // subscriber adopts one the team started meanwhile).
        var activeCid = chatStore.get().conversationId;
        if (activeCid) chatUI.loadConversationHistory(activeCid, repaint, isPastChat());
        else if (oneChat()) loadConversations(function () {
          if (/^(home|list)$/.test(shellStore.get().activeTab)) renderBody();
        });
        else chatUI.bootstrapHistory(repaint);
      }
    });
    // The open thread's channel is live: its history is read once more, for a
    // reply published before that (with polling off nothing else brings it).
    transport.on('subscribed', function (e) {
      if (isPastChat() || String(chatStore.get().conversationId) !== String(e.conversationId)) return;
      function newest() { return chatStore.get().messages.slice(-1)[0] || {}; }
      var had = newest().__id;
      chatUI.loadConversationHistory(e.conversationId, function () {
        // A reply that came with it ends "thinking", as a live one does.
        if (newest().sender !== 'visitor' && newest().__id !== had) hideThinkingIndicator();
        repaintChat();
      });
    });
    // A live conversation /poll names while a fresh thread waits for its first message.
    transport.on('live', function (e) { adoptLive(e.conversationId, e.status); });
    // The server refuses the conversation on screen: a fresh thread takes its
    // place, with what the visitor wrote and had not gone (their live one, if
    // any, comes next).
    transport.on('denied', function (e) {
      if (pastInStore() || String(chatStore.get().conversationId) !== String(e.conversationId)) return;
      chatUI.park(null);
      chatUI.startNewConversation();
      chatUI.unpark(null, true, repaintChat);
      repaintChat();
    });
    transport.on('connectionstate', function (e) {
      Util.log('connection state →', e.state);
    });
    // What was written while the connection was being made goes as soon as
    // a send can (whichever path moved the connection state).
    transportStore.subscribe(function () { chatUI.flushQueued(renderBody); });
    // An operator read the visitor's messages: their ticks turn "seen".
    transport.on('seen', function (p) {
      if (chatUI.applySeen(p) && shellStore.get().activeTab === 'chat') renderBody();
    });
    // Presence/typing inbound hooks — only wire if driver advertises support.
    // Under the polling driver these are no-ops; future WS/SSE drivers can
    // emit real events without UI changes.
    // Phase 5 — wire presence layer (no-op for polling, real for realtime drivers
    // that advertise supportsPresence). Always publishes initial state.
    presence.wire();
    // Typing inbound hook — only wire if driver advertises support.
    // Operator typing renders a small "Support is typing…" indicator above
    // the composer; auto-hides after 3.5s. Visitor self-echo is filtered.
    var typingHideTimer = null;
    // The loader may draw the same signal on its launcher (the local kit's button:
    // its dots bob); optional, so an older loader simply ignores it.
    function launcherTyping(on) {
      if (shell && typeof shell.setOperatorTyping === 'function') {
        try { shell.setOperatorTyping(!!on); } catch (_) { /* cosmetic only */ }
      }
    }
    var launcherTypingTimer = null;
    function showOperatorTyping(p) {
      // The launcher shows it even while the panel (and its bar) is closed.
      launcherTyping(true);
      if (launcherTypingTimer) clearTimeout(launcherTypingTimer);
      launcherTypingTimer = setTimeout(function () { launcherTyping(false); }, 3500);
      // The current conversation's typing is not drawn in a past one read meanwhile.
      if (isPastChat()) return;
      // The event's typing operator (name, photo) for a visible typing row.
      ext('typing', 1, p);
      if (!typingRow || !typingLabel) return;
      typingRow.classList.remove('ai-thinking');
      typingLabel.textContent = t('typingOperator') || 'An operator is typing…';
      typingRow.hidden = false;
      if (typingHideTimer) clearTimeout(typingHideTimer);
      typingHideTimer = setTimeout(function () {
        if (typingRow) typingRow.hidden = true;
      }, 3500);
    }
    // A driver's capabilities are only known once the realtime negotiation
    // answers, after this line runs, so every template listens (`default`
    // draws it above its composer too); only a driver that supports typing emits.
    transport.on('typing', function (e) {
      var actor = e && e.payload && e.payload.actor;
      if (actor === 'visitor') return; // ignore self-echo
      showOperatorTyping(e && e.payload);
    });

    // ─── AI "thinking…" indicator ───
    // The AI has no realtime typing signal (it's request/response, not a
    // live stream) — this is triggered client-side the moment the visitor
    // sends something into an AI-owned thread. Unlike operator-typing above
    // (a transient bar over the composer), this renders AS A ROW INSIDE
    // THE MESSAGE LIST — chatStore.aiThinking + buildMessagesHtml's trailing
    // renderAiThinkingRow() — so it reads as "the AI's reply is on its way"
    // rather than a disconnected status line. Hidden as soon as any AI/
    // operator message actually arrives (see the newCount>0 branch in
    // transport.on('message') below), the team has the chat (setChatTeam) or
    // it ends, with a generous timeout as a safety
    // net so a provider failure or slow handoff never leaves it stuck.
    // It has its own timer: an operator's typing bar comes and goes beside it.
    var aiThinkingTimer = null;
    function setAiThinking(on) {
      if (aiThinkingTimer) { clearTimeout(aiThinkingTimer); aiThinkingTimer = null; }
      if (on) aiThinkingTimer = setTimeout(function () { setAiThinking(false); }, 25000);
      if (!!chatStore.get().aiThinking === on) return;
      chatStore.set({ aiThinking: on });
      if (shellStore.get().activeTab === 'chat') renderBody();
    }
    function lastSendFailed() {
      var msgs = chatStore.get().messages || [];
      return !!msgs.length && msgs[msgs.length - 1].status === 'failed';
    }
    // Nothing answers a message that has not gone (it waits for the
    // connection, or was refused): the row comes when it is sent again. Nor
    // does the AI in a chat the team has, though nobody wrote there yet.
    function showAiThinking() { setAiThinking(!lastSendFailed() && (!teamChat || teamChat !== String(chatStore.get().conversationId))); }
    // The conversation the team has (taken over, assigned, handed over), as the
    // server last said: a realtime event, /poll or the thread's history. A
    // backend that does not say (`team` undefined) changes nothing.
    var teamChat = null;
    function setChatTeam(p) {
      var cid = String((p && p.conversation_id) || '');
      if (!cid || typeof p.team !== 'boolean') return;
      if (p.team) {
        teamChat = cid;
        if (cid === String(chatStore.get().conversationId)) setAiThinking(false);
      } else if (teamChat === cid) teamChat = null;
    }
    transport.on('team', setChatTeam);
    // Nobody answers a chat that ended, until the visitor writes again.
    transport.on('ended', function (p) {
      if (p.conversation_id && String(p.conversation_id) === String(chatStore.get().conversationId)) setAiThinking(false);
      tickets.told(p.conversation_id, 'closed');
      tickets.again();
    });
    function hideThinkingIndicator() {
      if (typingHideTimer) { clearTimeout(typingHideTimer); typingHideTimer = null; }
      // Also clears a stray operator-typing bar, if one happened to be
      // showing at the same moment — same as the pre-refactor behavior.
      if (typingRow) typingRow.hidden = true;
      if (launcherTypingTimer) { clearTimeout(launcherTypingTimer); launcherTypingTimer = null; }
      launcherTyping(false);
      ext('typing');
      setAiThinking(false);
    }

    // ─── Boot sequence ───
    // First paint is always a skeleton of the surface the visitor will
    // actually land on — never a spinner and never loading copy.
    renderLoading(shellStore.get().activeTab || 'home');
    // Always hide the composer until identity resolves. Otherwise the
    // visitor sees an empty chat with a usable composer for one frame
    // before the pre-chat form takes over (flash of wrong UI).
    if (inputBar) inputBar.style.display = 'none';
    applyComposerState();

    // ─── Resume gate ───
    // The hinted thread is only honoured once the server's OWN thread list
    // says it is still live. Identity has to be resolved too (history loads
    // depend on it), so whichever of the two lands last runs the decision.
    var __resume = {
      target: __resumeConversationId,
      conversationsDone: false,
      identityDone: false,
      ran: false,
    };

    /**
     * Is the hinted thread still one the visitor can walk back into?
     * `open`/`pending` are live; `resolved`/`closed` are terminal and the
     * visitor starts from home instead. The status is read off the server's
     * own thread list — never guessed client-side.
     */
    function __resumeTargetIsLive() {
      if (!__resume.target) return false;
      var st = conversationsStore.get() || {};
      // A failed list load must never cost the visitor their open chat: we
      // could not check, so we keep them where they were. (Worst case they
      // land in a thread that was just resolved, which still renders fine —
      // far better than being thrown out of a live conversation by one
      // flaky request.)
      if (!st.loaded) return true;
      var items = st.items || [];
      for (var i = 0; i < items.length; i++) {
        if (String(items[i].id) === __resume.target) {
          var status = String(items[i].status || '');
          // One conversation: resolved is live too, and a closed one is still
          // this tab's while an answer in it is unseen or within its grace.
          if (oneChat()) return liveConv(items[i]) || repliesOf(items[i]) > 0 || graceConv(items[i]);
          return status === 'open' || status === 'pending';
        }
      }
      // Loaded, and the thread is not in it — it is not resumable.
      return false;
    }

    /**
     * Which conversation, if any, this boot should land the visitor in.
     *
     *  1. The per-tab hint, once the server's thread list confirms it is
     *     still live. This is the reload / close-and-reopen case.
     *  2. With no hint at all — a brand-new tab — the visitor's most
     *     recently updated LIVE thread, which is the first item the server
     *     already returns. Same rule as the hint path: still open means
     *     still resumable. A hint that names a NON-chat surface does not
     *     reach this branch: the visitor chose to leave the conversation in
     *     this tab, and a reload must not drag them back into it.
     *
     * A hint that turns out to be dead stops here rather than falling
     * through to (2): the visitor's last surface was a conversation that has
     * since been closed, and home is the honest answer to that.
     */
    function bootResumeTarget(canLoadHistory) {
      if (!canLoadHistory || contextualNeedsPrechat()) return null;
      if (__resumeConversationId) {
        return __resumeTargetIsLive() ? __resume.target : null;
      }
      // A hint that named some other surface is the visitor's own decision
      // to be out of the chat — never overrule it. (The chat without a
      // conversation is none: a page left before its first message was
      // answered never heard which live one that message made.)
      var unheard = __viewHint.tab === 'chat' && oneChat();
      if (__hadViewHint && !unheard) return null;
      var st = conversationsStore.get() || {};
      // Volunteering a surface the visitor did not ask for needs positive
      // proof, so an unverifiable list means "stay on home" here — unlike
      // the hint path, where it means "do not evict them".
      if (!st.loaded) return null;
      // One conversation: the current one (rules 1 and 2; a new tab holds none).
      var live = oneChat() ? currentConversation() : (st.items || []).filter(function (c) {
        var status = String(c.status || '');
        return status === 'open' || status === 'pending';
      })[0];
      return live && (!unheard || liveConv(live)) ? String(live.id) : null;
    }

    function __runBootHistory() {
      if (__resume.ran) return;
      if (!__resume.conversationsDone || !__resume.identityDone) return;
      __resume.ran = true;

      var canLoadHistory = !!(transport.hasCapability
        && transport.hasCapability('supportsHistoryLoad'));
      var target = bootResumeTarget(canLoadHistory);
      __resume.target = target;

      // Release the boot-time skeleton hold in ONE place. Whatever happens
      // below either re-arms it (openConversation, for the thread it really
      // loads) or paints immediately — no path may leave the chat surface
      // stuck on a skeleton.
      if (chatStore.get().historyLoading) chatStore.set({ historyLoading: false });

      if (target) {
        // Loads EXACTLY this thread (never a server-picked one) and puts the
        // chat surface up — the same path as tapping it in the list. The
        // read marker waits until the panel is genuinely open, so restoring
        // behind a closed launcher never eats an unread badge.
        var panelOnScreen = !!shellStore.get().isOpen;
        openConversation(target, { markRead: panelOnScreen });
        if (!panelOnScreen) __pendingReadCid = target;
        restoreDraftToInput();
        flows.resume(true);
        return;
      }

      // Nothing resumable: drop the optimistic chat surface before any real
      // content paints, so the visitor sees the front door, not an empty
      // thread they never opened.
      if (__resumeConversationId && shellStore.get().activeTab === 'chat') {
        switchTab('home');
      } else {
        renderBody();
      }
      flows.resume(__viewHint.tab === 'chat');

      // One conversation: the server's latest thread (/identity/history) is
      // never adopted. A fresh thread is armed (its first message goes with
      // force_new_conversation); a live current one a hint kept the visitor
      // out of is taken behind that surface (its frames, its toasts).
      if (oneChat()) { armFresh(); adoptCurrent(); return; }
      if (contextualNeedsPrechat() || !canLoadHistory) return;
      chatUI.bootstrapHistory(function () {
        if (shellStore.get().activeTab === 'chat') renderBody();
        // After history resolves, conversationId may exist — restore the
        // matching per-conversation draft into the composer.
        restoreDraftToInput();
      });
    }

    // 1) Identity → 2) Transport connect → 3) History (if supported)
    // The visitor's thread list is fetched in parallel (cookie-authenticated,
    // independent of identity resolution) so the home surface can paint its
    // final shape on the very first real render instead of flipping.
    loadConversations(function () {
      __resume.conversationsDone = true;
      if (shellStore.get().activeTab === 'home') renderBody();
      __runBootHistory();
    });
    identity.fetchMe(function () {

      // FSM: identity resolved → restoring_session
      if (fsm.get() === 'bootstrapping') fsm.transition('restoring_session', 'identity:resolved');
      renderBody();
      transport.connect();
      __resume.identityDone = true;
      __runBootHistory();
      if (!contextualNeedsPrechat()) {
        // Only into an open panel: a runtime booted silently (a reply on the
        // way, a Smart Engagement rule) never takes the host page's focus.
        if (msgInput) setTimeout(function () {
          if (shellStore.get().isOpen && !openedQuietly && transportStore.get().connectionState === 'online' && !inFlow() && !visitorIsIn()) { coreFocused = msgInput; msgInput.focus(); }
        }, 200);
      }
    });

    // ─── The visitor's unread replies, as the server counts them ───
    // The live count starts at this page view, so a reply that came while
    // the visitor was on another page, or an operator's first message
    // (Visitors → Start chat), was never counted: the thread list carries
    // each thread's unread replies (after the visitor's own read marker).
    // They go on the launcher (badge, page title) and, once per reply, as
    // the preview beside it; the thread the visitor has open in view counts
    // none, and a live count already higher is kept. The list also keeps the
    // loader's `gs_active` hint: set while a thread is open or pending, so
    // the next page view boots this runtime silently (loader.js). One
    // conversation: while one is live (resolved too) or an ended one holds an
    // unseen answer, kept on every change of the list (its subscriber), and
    // an ended one's count is its answers only (badgeOf).
    var __previewedKey = 'gs:previewed:' + (ctx.workspaceId || '');
    function syncUnreadFromList(rows) {
      if (!oneChat()) Util.activeHint(rows.some(function (c) { return c && (c.status === 'open' || c.status === 'pending'); }));
      var sh = shellStore.get();
      // The thread on screen, or the one this page is reopening (the view hint).
      var activeCid = chatStore.get().conversationId || __resumeConversationId;
      var viewing = sh.isOpen && sh.activeTab === 'chat' && !(typeof document !== 'undefined' && document.hidden);
      var ns = notifyStore.get();
      var per = {};
      for (var k in ns.perConversation) {
        if (Object.prototype.hasOwnProperty.call(ns.perConversation, k)) per[k] = ns.perConversation[k];
      }
      var newest = null;
      rows.forEach(function (c) {
        if (c && c.id && Number(c.unreadCount) > 0) readOwed[c.id] = 1;
        var n = c && c.id && !(viewing && c.id === activeCid) ? badgeOf(c) : 0;
        if (n <= 0) return;
        per[c.id] = Math.max(n, per[c.id] || 0);
        listedAt[c.id] = Date.parse(c.lastMessageAt) || 0;
        if (!c.outbound && (!newest || String(c.lastMessageAt || '') > String(newest.lastMessageAt || ''))) newest = c;
      });
      var total = 0;
      for (var ck in per) if (Object.prototype.hasOwnProperty.call(per, ck)) total += per[ck];
      if (total !== ns.totalUnread) notifyStore.set({ perConversation: per, totalUnread: total });
      if (viewing && activeCid && readOwed[activeCid]) markSeenSoon(null, 0);
      if (!newest || sh.isOpen || ctx.tabs.there()) return;
      // One preview per reply, whatever page the visitor goes on to.
      var mark = newest.id + '|' + (newest.lastMessageAt || '');
      var seen = '';
      try { seen = sessionStorage.getItem(__previewedKey) || ''; } catch (_) { seen = ''; }
      if (seen === mark) return;
      try { sessionStorage.setItem(__previewedKey, mark); } catch (_) { /* private mode: it may show again */ }
      var row = mapConversationVm(newest);
      notify.showToast(newest.operatorName || null, row.preview, row.previewDir !== 'auto');
    }

    // ─── Helper: clear unread for the currently-active conversation ───
    // Only the visible conversation is cleared; other conversations keep
    // their unread counts. Re-derives totalUnread from perConversation.
    function clearUnreadForActive() {
      if (threadWaits()) return; // its replies are not on screen yet
      var activeCid = chatStore.get().conversationId || '__default__';
      delete listedAt[activeCid];
      var ns = notifyStore.get();
      if (!ns.perConversation || !ns.perConversation[activeCid]) {
        // Still re-publish to refresh badge/title if total is stale.
        if (ns.totalUnread !== 0 && Object.keys(ns.perConversation || {}).length === 0) {
          notifyStore.set({ totalUnread: 0 });
        }
        return;
      }
      var per = {};
      for (var k in ns.perConversation) {
        if (Object.prototype.hasOwnProperty.call(ns.perConversation, k) && k !== activeCid) {
          per[k] = ns.perConversation[k];
        }
      }
      var total = 0;
      for (var ck in per) if (Object.prototype.hasOwnProperty.call(per, ck)) total += per[ck];
      notifyStore.set({ perConversation: per, totalUnread: total });
    }

    // When the user switches to the chat tab while panel is open, clear unread.
    // The thread's replies the marker does not cover yet are read now too.
    // (Also when the thread on screen changes without a tab change: openConversation.)
    function seenInView() {
      var s = shellStore.get();
      if (s.isOpen && s.activeTab === 'chat') {
        chatUI.retryThread();
        clearUnreadForActive();
        flushPendingRead();
        holdShown();
        var cid = chatStore.get().conversationId;
        if (cid && readOwed[cid]) markSeenSoon(null, 0);
      }
    }
    shellStore.subscribe(seenInView);
    // A reopened panel asks about the thread's rating again (rated in another tab).
    var rateWasOpen = !!shellStore.get().isOpen;
    shellStore.subscribe(function (sh) {
      if (sh.isOpen && !rateWasOpen && ctx.rating) ctx.rating.again(chatStore.get().conversationId);
      rateWasOpen = !!sh.isOpen;
    });
    // One conversation: opening the panel, or coming back to the page with
    // it open, re-reads the list (a conversation started, answered or
    // closed since, an operator's outreach).
    var listSawOpen = false;
    shellStore.subscribe(function (s) {
      if (s.isOpen && !listSawOpen) refreshListSoon(s.activeTab);
      listSawOpen = !!s.isOpen;
    });
    // Replies that came while the page was in the background counted as
    // unread (transport.on('message')): the visitor coming back to the open
    // thread has now seen them.
    var unreadWhileHiddenCid = null;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', function () {
        var sh = shellStore.get();
        // Gone to the background, maybe for good (a phone ends the page there).
        if (document.hidden) { markSeenNow(sh.isOpen && sh.activeTab === 'chat'); return; }
        if (sh.isOpen) refreshListSoon(sh.activeTab);
        if (!sh.isOpen || sh.activeTab !== 'chat') return;
        chatUI.retryThread();
        var cid = chatStore.get().conversationId;
        clearUnreadForActive();
        if (cid && unreadWhileHiddenCid === cid) markConversationRead(cid);
        else if (cid && readOwed[cid]) markSeenSoon(null, 0);
        unreadWhileHiddenCid = null;
      });
    }

    // ─── Renderer features (runtime-ext.js) ───
    // Requested now, alongside the visitor's identity and threads, which a
    // first paint waits for anyway: usually from the browser's cache, as the
    // loader fetched it with the template's files (/config names it as
    // `modules.ext` for such a template only). Until it is in,
    // renderBodyInner() paints the skeleton. At most 1.5 s: a stalled
    // request costs the features, not the panel (a failed one releases at
    // once), and a late module repaints with the data Core saw meanwhile.
    if (extWait) {
      var extSettle = function (mod) {
        try {
          // The instance's parts the module builds on, in the order of its
          // create() parameters (src/test/widget/runtimeExt.test.ts).
          if (mod) Ext = mod.create(
            Presentation, ctx, panel, chatQ, identity, chatUI, kbUI, ModuleLoader, ConvEpoch,
            shellStore, chatStore, presenceStore, conversationsStore, notifyStore, identityStore, kbStore,
            attachmentStore, transportStore, uiPrefsStore,
            renderBody, renderHome, switchTab, deriveChatTabState, setDraftFor, currentDraftKey, trySend,
            restoreDraftToInput, applyComposerState, syncAttachButton, showAiThinking, finishRecording,
            renderVoicePreview, extCalls
          );
        } catch (e) { Util.warn('Module failed: ext', e); }
        // Painted without it (failed, or not in yet), the template's controls
        // for these features would be dead: `.ext-off` lets its stylesheet
        // set them aside until a late module repaints.
        panel.classList.toggle('ext-off', !Ext);
        // Calls are kept for the module until its request settles (the
        // 1.5 s wait passes no module: it releases the paint only).
        if (mod !== undefined) extCalls = null;
        // Repaint what waited, or what was painted without a late module.
        var repaint = extWait ? extHeld : mod && Ext;
        extWait = false;
        if (repaint) renderBody();
      };
      setTimeout(extSettle, 1500);
      ModuleLoader.loadFor(ctx, 'ext', 'runtime-ext.js', extSettle);
    }

    // ─── Public API back to loader ───
    // open/close/toggle ALWAYS return the real, final open state so the
    // loader never has to guess (no `isOpen = !isOpen` dual-state drift).
    var instance = {
      // Test-only surface. Published ONLY when the page opted into test
      // instrumentation before the runtime loaded (same gate as the epoch);
      // production embeds never get these handles.
      __test: (typeof window !== 'undefined' && window.__GS_WIDGET_TEST_HOOKS__ === true) ? {
        send: function (text) {
          chatUI.sendMessage(text, function () {
            if (shellStore.get().activeTab === 'chat') renderBody();
          });
        },
        startNew: function () { startNewConversation(); },
        openConversation: function (cid) { openConversation(cid); },
        chatState: function () { return chatStore.get(); },
        setConnectionState: function (state) { transportStore.set({ connectionState: state }); },
        // Test-only equivalent of tapping the Recent Conversations "Retry"
        // button — needed because that button only renders in the
        // error+nothing-cached state; tests exercising a retry AFTER a
        // successful load (e.g. proving backoff-reset semantics) have no
        // DOM affordance to click.
        retryConversations: function () { retryConversationsLoad(); },
        // Drives the in-panel call surface through a phase directly.
        // A hermetic test can never reach a LiveKit server, so the only way
        // to exercise the connected/video layouts is to set the state the
        // engine would have set. This goes through the real store, so the
        // real renderCallSurface + real CSS do the work.
        callSurface: function (patch) { callSurfaceStore.set(patch); },
        language: ctx.language,
      } : undefined,
      refreshIdentity: function () { identity.fetchMe(function () { renderBody(); }); },
      /** Single source of truth for panel visibility. */
      isOpen: function () { return !!shellStore.get().isOpen; },

      // `quiet`: an open nobody asked for (a Smart Engagement rule set to
      // open the widget): the panel shows, the focus stays where the visitor
      // has it (a checkout form being filled keeps its keystrokes).
      open: function (quiet) {
        if (shellStore.get().isOpen) return true;
        shellStore.set({ isOpen: true });
        panel.removeAttribute('inert');
        panel.setAttribute('aria-hidden', 'false');
        syncPanelModal();
        if (launcher) launcher.classList.add('open');
        panel.classList.add('visible');
        transport.pollNow();
        // Hide any pending toast — user is now looking at the panel.
        notify.hideToast();
        // Phase 4: clear unread for the ACTIVE conversation only.
        if (shellStore.get().activeTab === 'chat') clearUnreadForActive();
        // Restore preserved draft on reopen (in-memory only)
        if (shellStore.get().activeTab === 'chat') restoreDraftToInput();
        coreFocused = shadowRoot && shadowRoot.activeElement;
        openedQuietly = quiet === true;
        if (openedQuietly) return true;
        // Focus has to LAND somewhere inside the panel, otherwise a keyboard
        // visitor is still on the launcher (or worse, on the host page) with
        // no way to reach the widget, and Escape has nothing to close.
        //
        // The composer is the right target only on a fine-pointer device: on
        // a phone, focusing a textarea summons the on-screen keyboard, which
        // eats half the panel before the visitor has decided to type.
        setTimeout(function () {
          // (Nor from the language selector the visitor went to meanwhile: with its list open, that closes it.)
          var onLang = langUi && shadowRoot && langUi.node.contains(shadowRoot.activeElement);
          if (!shellStore.get().isOpen || langListOpen() || onLang || inFlow() || visitorIsIn()) return;
          var wantsComposer = msgInput
            && !msgInput.disabled
            && !isCoarsePointer()
            && transportStore.get().connectionState === 'online'
            && !contextualNeedsPrechat();
          try {
            if (wantsComposer) msgInput.focus();
            else focusFirstInPanel();
          } catch (_) {}
        }, 300);
        return true;
      },
      close: function () {
        if (!shellStore.get().isOpen) return false;
        // A past conversation (read-only) is not what a reopen comes back
        // to: its history list is, and the current one is behind it meanwhile.
        if (pastInStore()) switchTab('list');
        // Capture any in-flight typed text before hiding
        syncDraftFromInput();
        shellStore.set({ isOpen: false });
        if (launcher) launcher.classList.remove('open');
        panel.classList.remove('visible');
        // Never leave focus stranded on a `pointer-events:none`, visually
        // hidden panel: hand it back to the control that opened it.
        try {
          var inPanel = shadowRoot && shadowRoot.activeElement
            && panel.contains(shadowRoot.activeElement);
          if (inPanel && launcher && launcher.style.display !== 'none') launcher.focus();
        } catch (_) {}
        panel.setAttribute('aria-hidden', 'true');
        panel.setAttribute('inert', '');
        panel.removeAttribute('aria-modal');
        return false;
      },
      toggle: function () {
        return shellStore.get().isOpen ? this.close() : this.open();
      },

      setUnread: function (count) {
        // Public bridge: sets the global counter directly (loader API parity).
        notify.setUnread(count);
      },
      setSoundEnabled: function (enabled) {
        uiPrefsStore.set({ soundEnabled: !!enabled });
      },
      // Introspection for future runtime-ui modules — provider-agnostic.
      getTransportCapabilities: function () {
        return transport.getCapabilities ? transport.getCapabilities() : {};
      },
      /** Programmatic tab switch (used by Smart Engagement CTA actions). */
      setTab: function (key, articleSlug) {
        var target = key === 'kb' ? 'help' : key;
        if (!target) return;
        if (target === 'chat' && oneChat()) goCurrent();
        else switchTab(target);
        if (articleSlug && kbUI && kbUI.openArticle) {
          try { kbUI.openArticle(articleSlug); } catch (_) {}
        }
      },
      /** A guided flow (a smart rule's action); one that cannot be started is the way into the chat. */
      startFlow: function (id) { if (!flows.start(id)) this.setTab('chat'); },
      /**
       * Smart Engagement — render a panel-bound proactive surface.
       * `surface` = { id, mode, title, body, ctaLabel, dismissible, onCta, onDismiss }
       */
      showSmart: function (surface) {
        if (!surface || !surface.body) return false;
        // A proactive surface must never interrupt real activity.
        var st = computeSmartInteractionState();
        if (st.conversationActive || st.callActive || st.prechatOpen) return false;
        if (surface.mode === 'open_widget') {
          this.open();
          return true;
        }
        smartSurface = surface;
        if (surface.mode === 'home_card') {
          switchTab('home');
        } else if (surface.mode === 'chat_message') {
          // A first message answering it names it: the server stores the
          // rule's own text as the conversation's first line (V-28), and
          // the locally drawn one goes (smartOpened).
          ctx.smartChatRule = surface.id ? { id: String(surface.id), locale: ctx.locale || null } : null;
          ctx.smartOpened = clearSmartSurface;
          if (oneChat()) goCurrent();
          else switchTab('chat');
          renderSmartDock();
        } else if (surface.mode === 'announcement') {
          renderSmartAnnounce();
        } else {
          smartSurface = null;
          return false;
        }
        return true;
      },
      hideSmart: function () { clearSmartSurface(); },
      /** Smart Engagement — real interaction state for the loader's evaluator. */
      getSmartInteractionState: function () { return computeSmartInteractionState(); },
      /** Subscribe to interaction changes; returns an unsubscribe function. */
      onSmartInteractionChange: function (listener) {
        if (typeof listener !== 'function') return function () {};
        smartInteractionListeners.push(listener);
        return function () {
          var i = smartInteractionListeners.indexOf(listener);
          if (i >= 0) smartInteractionListeners.splice(i, 1);
        };
      },
    };
    return instance;
  };

  // Bridge helpers mirrored on the namespace so the loader can reach them
  // without holding a reference to the instance closure.
  __gs_runtime.getSmartInteractionState = function () {
    var inst = __gs_runtime._instance;
    return inst && inst.getSmartInteractionState ? inst.getSmartInteractionState() : null;
  };
  __gs_runtime.onSmartInteractionChange = function (listener) {
    var inst = __gs_runtime._instance;
    return inst && inst.onSmartInteractionChange ? inst.onSmartInteractionChange(listener) : function () {};
  };

  // The widget's own words, for the dashboard's live preview
  // (WidgetLivePreview.tsx), which paints with them instead of a copy.
  __gs_runtime.t = I18n.t;
  // And the owner's own words stand in it by the same rules.
  __gs_runtime.ownText = ownText;
  __gs_runtime.ownWords = ownWords;
  // And its visitor forms carry the same privacy line.
  __gs_runtime.privacyLine = privacyLine;
  // The panel's live preview wears the accent by the same rule (WidgetLivePreview.tsx).
  __gs_runtime.readableAccent = Util.readableAccent;

  window.__gs_runtime = __gs_runtime;
})();
