/**
 * Widget Module: late Core features
 *
 * Core's code for what a template draws AFTER its first paint (the "late
 * pack", docs/operations/WIDGET_TEMPLATE_RULES.md §2): runtime-ext.js asks
 * for this file together with the renderer's extras
 * (`presentation-<renderer>-x.js`) once the first paint is done, or at once
 * when a control needs them, and only for a renderer whose descriptor names
 * extras (`default` and `intl` never download it). The two are applied
 * together or not at all, so a feature here never runs without its markup
 * and its markup is never drawn without it. Gated like runtime-ext.js: each
 * feature only for a renderer declaring it (`api.feat(name)`).
 *
 *   csat       the rating card's transcript link (`view.csat.transcript`):
 *              drawn while the workspace offers it (`config.controls.transcript`)
 *              and the server does for this conversation; pressed, it asks
 *              runtime-menu.js, which asks the visitor and sends. The rating
 *              itself is Core's for every template (runtime.js `ctx.rating`:
 *              GET and POST …/csat, `view.csat`, the card's controls), whose
 *              answer the link and the menu read
 *   chatMenu   the chat bar's ⋯ (`vm.menu` for `chatHeaderHtml`): what the
 *              widget's parts offer (Core's registry, `ctx.menuNow()`,
 *              docs/visitor-widget/P6.md §6: each is run by its id, and an id
 *              nobody offers does nothing), and between them, by their order,
 *              the pack's own: the notification sounds on/off (20; Core's
 *              `uiPrefsStore.soundEnabled`, remembered for this visitor in
 *              localStorage `gs:sound:<workspace>`), the transcript by email
 *              (80, as the card's link), and with one conversation (Core's
 *              `ctx.convNav`, the renderer's or its extras' `pastChats`) the
 *              earlier ones (10), with their unseen answers (`n`), also on a
 *              fresh thread, never in one
 *   reactions  a message's reactions (`metadata.reactions` for
 *              `messagesHtml`, `view.react`): GET …/conversations/:id/reactions
 *              when a thread shows (again after 60 s and after a reconnect),
 *              the live `message_reactions` event (hook `reaction`, the newest
 *              `at` wins), and the visitor's heart `[data-msg-react]` toggled
 *              at once and confirmed (or undone) by POST …/reactions
 *   prechatSteps  the pre-chat one question at a time (template option
 *              `prechatMode: 'steps'`): the questions and answers in the thread
 *              (`R.prechatStepsHtml` in the card's place), the step in the
 *              composer's place (`R.prechatStepBoxHtml`), one POST
 *              /api/widget/identity/prechat at the end; a conversation keeps
 *              the mode its pre-chat first showed in
 *   awayThread the message left while the team is away, in the thread: the
 *              first one goes to POST /api/widget/offline-messages (its
 *              `client_message_id` makes a retry safe), the automated reply
 *              under it (`view.awayReply`) asks for an email (POST
 *              /api/widget/identity/offline-email); later ones go as any message
 *   queuePosition  the visitor's place in the queue on the queued row
 *              (`view.queue`): GET /api/widget/queue every 30 s while that
 *              row is the thread's last word and the thread is on screen
 *   instantAnswers  help articles that answer the message being written, over
 *              the composer (`R.kbSuggestHtml`, its tray put in here), until the
 *              team (an operator or the AI, not its greeting) first answers:
 *              GET /api/widget/kb-suggest (runtime-kb.js) once the typing
 *              stopped for 400 ms (never inside an IME composition; the request
 *              before it aborted; answers kept per draft), a row opens its
 *              article and back returns to the chat and its draft; Escape
 *              closes the tray for that draft; a refusal (429) or a failure
 *              stops asking for 30 s
 *   dlProgress an attachment's bytes read as they come (runtime.js hook
 *              `media`): `.dl-on` and `--dl` (0..1) on its download control
 *              or voice note while they do; without a length, Core's own read
 *   emojiSearch the picker's search field (shown here): the keywords
 *              (runtime-emoji.js, ModuleLoader name `emoji`) loaded on its first
 *              use, what does not match hidden (a group with nothing left, and
 *              a repeat of an emoji already shown), Enter picks the first one,
 *              Escape empties the field before it closes the picker
 *   (any)      a search result's `snippet` and `matches` (the server's, with
 *              `match=words`) for `kbHtml`
 *
 * Public API (window.__gs_mod_late): `v`, the version of the contract with
 * runtime-ext.js (the `api` below; runtime-ext refuses another version, so
 * a canonical-name fallback from another deploy never half-applies), and
 * create(api) → this module's instance. `api` is runtime-ext's own surface:
 * the instance's parts as runtime-ext.js names them (P, ctx, panel, chatQ,
 * the stores, renderBody, ModuleLoader, …), its helpers (feat, each,
 * onClick, wrap, paintChatHeader) and `on(hook, fn)`, which registers `fn`
 * on one of the hooks runtime.js runs (`ext('<hook>', a, b)`). runtime-ext
 * runs its own handler first, then the ones registered here in order: each
 * gets `(a, b, answer so far)` and an answer of its own (anything but
 * undefined) replaces it, so a handler may consume a call (true) or
 * override a value. create() registers handlers and starts nothing else.
 *
 * Brand-neutral: it ships in every build as is.
 */
(function () {
  'use strict';

  /**
   * A widget API request: `done(status, json)`, status 0 when the request
   * itself failed. `body` null: a GET (`path` carries its query).
   */
  function request(api, path, body, done) {
    var ctx = api.ctx;
    var init = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method: 'GET' };
    try {
      ctx.fetchWith(ctx.apiBase + path, init).then(function (r) {
        return r.json().then(function (j) { return [r.status, j]; }, function () { return [r.status, null]; });
      }).then(function (a) { done(a[0], a[1] || {}); }, function () { done(0, {}); });
    } catch (_) { done(0, {}); }
  }
  function enc(v) { return encodeURIComponent(v == null ? '' : v); }
  /** A plain thread is on screen (not a pre-chat, a form or another view). */
  function threadShown(api) {
    var st = api.deriveChatTabState().name;
    var sh = api.shellStore.get();
    return !!sh.isOpen && sh.activeTab === 'chat' && (st === 'AI_CHAT' || st === 'HUMAN_WELCOME' || st === 'ACTIVE_THREAD');
  }
  /** Repaints a plain thread on screen, unless pre-chat fields being filled in would be repainted. */
  function repaintThread(api) {
    var a = api.panel.getRootNode().activeElement;
    if (threadShown(api) && !(a && a.hasAttribute && a.hasAttribute('data-prechat'))) api.renderBody();
  }
  /** `scroll`: what `el` stands in may scroll to it (a long list). */
  function focusOn(el, scroll) { if (el) { try { el.focus({ preventScroll: !scroll }); } catch (_) {} } }
  // The server's rule (zod's `.email()`), as Core's Util.isValidEmail.
  var EMAIL_RE = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-\.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9\-]*\.)+[A-Z]{2,}$/i;
  /** Core's Util.asciiDigits. */
  function ascii(text) {
    return text.replace(/[۰-۹٠-٩\u0966-\u096f\uff08\uff09\uff0b\uff0d\uff0e\uff10-\uff19\u2212\u30fc]/g, function (c) {
      c = c.charCodeAt(0);
      return c > 0xff00 ? String.fromCharCode(c - 0xfee0) : c > 0x2000 ? '-' : String((c > 0x960 ? c - 6 : c) & 15);
    });
  }

  // ═══ After a chat (`csat`, `chatMenu`) ═══
  function afterChat(api) {
    var ctx = api.ctx;
    var config = ctx.config || {};
    var chatStore = api.chatStore;
    var shellStore = api.shellStore;
    var uiPrefsStore = api.uiPrefsStore;
    var panel = api.panel;
    var root = panel.getRootNode();
    var menuOn = api.feat('chatMenu');
    // One conversation (Core's ctx.convNav), with a ⋯ that draws the
    // history item (the renderer's `pastChats`, or its extras').
    var histOn = !!ctx.convNav && (api.feat('pastChats') || !!(api.extras && api.extras.pastChats));
    function opts() { return config.templateOptions || {}; }
    function active() { return root.activeElement; }

    // The rating is Core's (ctx.rating: the answer of GET …/csat per
    // conversation, its requests and the card's repaint); here the
    // transcript, which reads the same answer, and the bar's menu.
    var R = ctx.rating;
    var convFor = R.of;
    /** runtime-menu.js's part while the workspace offers the transcript by email: it asks the visitor and sends it. Else nothing of it is drawn. */
    function mail() {
      return config.controls && config.controls.transcript && opts().transcriptEmail !== false && ctx.controls ? ctx.controls.ui() : null;
    }
    /** What the server says of `cid`'s transcript comes with its rating's answer. */
    function askOffer(cid) { if (cid && mail()) R.ask(cid); }
    /** The card's and the menu's transcript: null unless the server offers it (or it was asked for). */
    function transcriptVm(c) {
      var t = c.srv && c.srv.transcript;
      if (!mail() || (c.tr || 'idle') === 'idle' && !(t && t.available && t.to)) return null;
      return { state: c.tr || 'idle', to: c.to || (t && t.to) || '' };
    }
    /**
     * `el` as an item's `run` gets it, the element the focus goes back to.
     * The bar and the card are rewritten whole: a focus given to it later
     * goes to what `now()` finds in its place.
     */
    function lasting(el, now) {
      if (el) el.focus = function (how) {
        var to = root.contains(el) ? el : now();
        if (to) HTMLElement.prototype.focus.call(to, how);
      };
      return el;
    }
    R.seen = function () { api.paintChatHeader(); };
    // A repaint gives the card's link its focus back (Core gives the card's
    // own controls theirs; a link gone, sent or refused: the card).
    var keepLink = false;
    api.wrap('messagesHtml', function (orig, s, extra, view) {
      if (view && view.csat) view.csat.transcript = transcriptVm(convFor(s.conversationId));
      var a = active();
      keepLink = !!(a && a.hasAttribute && a.hasAttribute('data-csat-transcript'));
      return orig(s, extra, view);
    });
    // The card's transcript link, delegated on the thread's host (bound once).
    api.on('wired', function (host) {
      var link = keepLink && host.querySelector('[data-csat] [data-csat-transcript]');
      keepLink = false;
      if (link && !link.disabled) focusOn(link);
      if (host.__gsLate) return;
      host.__gsLate = 1;
      host.addEventListener('click', function (ev) {
        var el = ev.target && ev.target.closest ? ev.target.closest('[data-csat-transcript]') : null;
        var ui = el && mail();
        if (ui) ui.transcript(lasting(el, function () { return host.querySelector('[data-csat-transcript]:not([disabled])') || host.querySelector('[data-csat]'); }));
      });
    });

    // ── The chat bar's menu (`chatMenu`) ──
    var header = api.chatQ('[data-chat-header]');
    var soundKey = 'gs:sound:' + ctx.workspaceId;
    var soundAllowed = !(config.features && config.features.notificationSound === false);
    var menuOpen = false;
    var menuCid = null;
    var keepHead = null;
    // The visitor's own choice from an earlier visit.
    if (menuOn && soundAllowed) {
      try { if (window.localStorage.getItem(soundKey) === '0') uiPrefsStore.set({ soundEnabled: false }); } catch (_) {}
    }
    function dots() { return header.querySelector('[data-chat-menu-toggle]'); }
    /** What the widget's parts offer now (Core's registry). */
    function offered() { return ctx.menuNow ? ctx.menuNow() : []; }
    function menuVm(vm) {
      if (!menuOn || !header || !vm) return null;
      var cid = chatStore.get().conversationId;
      // [order, item]: the parts' items, with a thread or without one, and the pack's own among them.
      var all = offered().map(function (it) {
        return [it.order || 0, { action: it.id, label: it.label, icon: it.icon, hint: it.hint, danger: !!it.danger, disabled: !!it.disabled }];
      });
      // One conversation (`pastChats`): the earlier ones, from any thread
      // but a past one (a fresh thread too).
      var hist = histOn && !vm.past ? Number(vm.pastCount) || 0 : 0;
      var thread = !!cid && !vm.isNew;
      // Of the pack's own alone there is no ⋯ without a thread, nor while the
      // bar stands for the team after a pre-chat, nobody assigned yet
      // (`vm.prechat`, boards 08·a-c draw none).
      if (!all.length && (!thread && !hist || vm.prechat && !(vm.operator && vm.operator.name))) return null;
      if (hist) all.push([10, { action: 'history', n: Number(vm.pastUnread) || 0 }]);
      // A past thread (history) is read, not followed: no sound there.
      if (soundAllowed && !vm.past) all.push([20, { action: 'sound', on: !!uiPrefsStore.get().soundEnabled }]);
      // Without the sound item the transcript may be all there is, and a menu
      // that is not there is never opened: its offer is asked for now.
      else if (thread) askOffer(cid);
      var tr = thread && transcriptVm(convFor(cid));
      if (tr) all.push([80, { action: 'transcript', state: tr.state, to: tr.to }]);
      all.sort(function (a, b) { return a[0] - b[0]; });
      return all.length ? { open: menuOpen && menuCid === cid, items: all.map(function (a) { return a[1]; }) } : null;
    }
    /** A list longer than the panel has room for scrolls in it (and is no stop for Tab, which what scrolls is). */
    function fit() {
      var list = menuOpen && header.querySelector('[data-chat-menu]');
      var room = list ? Math.floor(panel.getBoundingClientRect().bottom - list.getBoundingClientRect().top) - 12 : 0;
      if (room > 0 && list.offsetHeight > room) { list.style.maxHeight = room + 'px'; list.style.overflowY = 'auto'; list.tabIndex = -1; }
    }
    /** The behaviour hook that finds `el` again in a repainted bar (its first `data-*`), or null. */
    function hookOf(el) {
      for (var i = 0, at = (el && el.attributes) || []; i < at.length; i++) {
        var a = at[i];
        if (a.name.indexOf('data-') === 0 && !/["\\]/.test(a.value)) return '[' + a.name + (a.value ? '="' + a.value + '"' : '') + ']';
      }
      return null;
    }
    api.wrap('chatHeaderHtml', function (orig, vm) {
      vm = vm || {};
      vm.menu = menuVm(vm);
      if (!vm.menu) menuOpen = false;
      // The bar is rewritten whole: what had the focus in it (the back
      // button, the ⋯, an item) gets it back; an item gone, the ⋯.
      var el = active();
      // (Painted twice in one go, the second paint finds no focus: the first one's is still to come back.)
      if (el) keepHead = header && header.contains(el) ? hookOf(el) : null;
      if (keepHead || menuOpen) {
        Promise.resolve().then(function () {
          var sel = keepHead;
          keepHead = null;
          fit();
          if (sel && header) focusOn(header.querySelector(sel) || (sel.indexOf('data-chat-menu') > 0 ? dots() : null), menuOpen);
        });
      }
      return orig(vm);
    });
    function setMenu(open, focusIt) {
      if (!open === !menuOpen) return;
      menuOpen = !!open;
      menuCid = chatStore.get().conversationId;
      if (open) askOffer(menuCid);
      api.paintChatHeader();
      fit();
      if (!focusIt) return;
      keepHead = null;
      focusOn(open ? header.querySelector('[data-chat-menu-action]') : dots());
    }
    if (menuOn && header) {
      header.addEventListener('click', function (ev) {
        var t = ev.target && ev.target.closest ? ev.target : null;
        if (t && t.closest('[data-chat-menu-toggle]')) { setMenu(!menuOpen, true); return; }
        var item = t && t.closest('[data-chat-menu-action]');
        if (!item || item.getAttribute('aria-disabled') === 'true') return;
        var id = item.getAttribute('data-chat-menu-action');
        if (id === 'history') {
          setMenu(false);
          if (ctx.convNav) ctx.convNav.openHistory('chat');
          return;
        }
        if (id === 'sound') {
          var on = !uiPrefsStore.get().soundEnabled;
          uiPrefsStore.set({ soundEnabled: on });
          try { if (on) window.localStorage.removeItem(soundKey); else window.localStorage.setItem(soundKey, '0'); } catch (_) {}
          if (ctx.tabs) ctx.tabs.tell({ v: 1, t: 'sound', on: on });
          return;
        }
        // Every other item is run by its id, inside this press; one that
        // nobody offers (any more) does nothing, and goes.
        var ui = id === 'transcript' && mail();
        var part = !ui && offered().filter(function (it) { return it.id === id && !it.disabled; })[0];
        if (!ui && !part) { api.paintChatHeader(); return; }
        setMenu(false, true);
        var from = lasting(dots(), dots);
        if (ui) ui.transcript(from); else part.run(from);
      });
      // Arrows move through the items (from the ⋯ too), Home and End to the ends.
      header.addEventListener('keydown', function (ev) {
        var items = header.querySelectorAll('[data-chat-menu-action]');
        var n = items.length;
        var k = ev.key;
        if (!menuOpen || !n || (k !== 'ArrowDown' && k !== 'ArrowUp' && k !== 'Home' && k !== 'End')) return;
        var i = Array.prototype.indexOf.call(items, active());
        var up = k === 'ArrowUp' || k === 'End';
        var to = k === 'Home' ? 0 : k === 'End' ? n - 1 : i < 0 ? (up ? n - 1 : 0) : (i + (up ? n - 1 : 1)) % n;
        ev.preventDefault();
        focusOn(items[to], true);
      });
      // Tab (or anything else) taking the focus out of the bar closes it.
      header.addEventListener('focusout', function () {
        if (!menuOpen) return;
        setTimeout(function () {
          var a = active();
          if (menuOpen && !keepHead && !(a && header.contains(a))) setMenu(false);
        }, 0);
      });
      // Escape closes it first (never the widget), and a press anywhere else.
      panel.addEventListener('keydown', function (ev) {
        if (!menuOpen || ev.key !== 'Escape') return;
        ev.preventDefault();
        ev.stopPropagation();
        setMenu(false, true);
      }, true);
      panel.addEventListener('click', function (ev) {
        var t = ev.target;
        if (menuOpen && !(t && t.closest && t.closest('[data-chat-menu], [data-chat-menu-toggle]'))) setMenu(false);
      }, true);
      // The sound item follows Core's preference, whoever changes it (the host page too).
      uiPrefsStore.subscribe(function () { if (menuOpen) api.paintChatHeader(); });
      // What the parts offer is another answer now (Core's registry says so).
      ctx.menuChanged = function () {
        var ui = ctx.controls && ctx.controls.ui();
        if (ui) ui.refresh();
        api.paintChatHeader();
      };
    }

    // Another thread, another view or a closed panel closes the menu; a
    // reopened panel asks the server again (a rating given elsewhere), as
    // does a new address on the contact (the transcript's recipient). A
    // thread that comes to exist (its first message answered) or another
    // one repaints the bar: the ⋯ is the conversation's, and the bar's own
    // signature does not know it.
    var barCid = chatStore.get().conversationId;
    chatStore.subscribe(function (s) {
      if (String(s.conversationId) === String(barCid)) return;
      barCid = s.conversationId;
      if (menuOpen) setMenu(false);
      else if (menuOn) api.paintChatHeader();
    });
    shellStore.subscribe(function (s) {
      if (menuOpen && (!s.isOpen || s.activeTab !== 'chat')) setMenu(false);
    });
    var email = ((api.identityStore.get() || {}).contact || {}).email || '';
    api.identityStore.subscribe(function (s) {
      var next = ((s || {}).contact || {}).email || '';
      if (next === email) return;
      email = next;
      R.again();
    });
  }

  // ═══ Reactions (`reactions`) ═══
  // Reactions live beside the messages, never in them: a map by message id
  // for the conversation on screen, handed to the renderer as
  // `metadata.reactions` only inside its messagesHtml, so the stores, the
  // histories and `default` never see them.
  function reactions(api) {
    var ctx = api.ctx;
    var chatStore = api.chatStore;
    var root = api.panel.getRootNode();
    var HEART = '❤️';
    var cid = null;     // the conversation the maps are about
    var lists = {};     // message id -> [{ emoji, count, mine }]
    var ats = {};       // message id -> `at` of the state in hand
    var busy = {};      // message id -> a toggle on its way
    var shown = {};     // badges already on screen (no second pop)
    var readAt = 0;     // when the conversation's reactions were last read (0: read again)
    var seq = 0;
    var refocus = null;
    function forConv(c) {
      c = c == null ? null : String(c);
      if (c === cid) return;
      cid = c;
      lists = {};
      ats = {};
      busy = {};
      readAt = 0;
    }
    /** Keeps the newest state: one older than the state in hand is ignored. */
    function setList(id, list, at) {
      if (at != null && ats[id] > at) return false;
      if (at != null) ats[id] = at;
      if (list && list.length) lists[id] = list; else delete lists[id];
      return true;
    }
    function norm(list, mineKey) {
      return (Array.isArray(list) ? list : []).map(function (r) {
        return { emoji: String(r && r.emoji || ''), count: Math.floor(Number(r && r.count)) || 0, mine: !!(r && r[mineKey]) };
      });
    }
    function read() {
      var c = cid;
      var my = ++seq;
      readAt = Date.now();
      request(api, '/api/widget/conversations/' + enc(c) + '/reactions?workspace_id=' + enc(ctx.workspaceId), null, function (status, j) {
        if (my !== seq || c !== cid || status !== 200) return;
        var got = j.reactions || {};
        var id;
        for (id in lists) if (!busy[id] && !Object.prototype.hasOwnProperty.call(got, id)) setList(id, [], j.at);
        for (id in got) if (Object.prototype.hasOwnProperty.call(got, id) && !busy[id]) setList(id, norm(got[id], 'mine'), j.at);
        paint();
      });
    }
    // Read when a thread is on screen: a new one, or one read over a minute ago.
    function maybeRead() {
      var c = chatStore.get().conversationId;
      if (!c || !threadShown(api)) return;
      forConv(c);
      if (!readAt || Date.now() - readAt > 60000) read();
    }
    api.wrap('messagesHtml', function (orig, s, extra, view) {
      if (view) {
        view.react = true;
        var mine = cid && String(chatStore.get().conversationId) === cid;
        if (mine && Object.keys(lists).length) {
          s = Object.assign({}, s, { messages: (s.messages || []).map(function (m) {
            var list = m && m.__id && lists[m.__id];
            return list ? Object.assign({}, m, { metadata: Object.assign({}, m.metadata, { reactions: list }) }) : m;
          }) });
        }
      }
      return orig(s, extra, view);
    });
    // The heart: on screen at once, then the server's answer (or the state before).
    function toggle(el) {
      // A past conversation (history) is read, not answered.
      if (ctx.convNav && ctx.convNav.past()) return;
      var id = el.getAttribute('data-msg-id');
      var emoji = el.getAttribute('data-msg-react') || HEART;
      // The thread on screen (a heart above a pre-chat card is one too).
      forConv(chatStore.get().conversationId);
      var c = cid;
      if (!id || !c || busy[id]) return;
      var before = lists[id] || [];
      var atBefore = ats[id];
      var on = !before.some(function (r) { return r.emoji === emoji && r.mine; });
      var found = false;
      var next = before.map(function (r) {
        if (r.emoji !== emoji) return r;
        found = true;
        return { emoji: r.emoji, count: r.count + (on ? 1 : -1), mine: on };
      }).filter(function (r) { return r.count > 0; });
      if (!found && on) next.push({ emoji: emoji, count: 1, mine: true });
      busy[id] = 1;
      setList(id, next, null);
      paint(true);
      request(api, '/api/widget/conversations/' + enc(c) + '/reactions', { workspace_id: ctx.workspaceId, message_id: id, emoji: emoji, on: on }, function (status, j) {
        if (c !== cid) return;
        busy[id] = 0;
        if (status === 200 && Array.isArray(j.reactions)) setList(id, norm(j.reactions, 'mine'), j.at);
        // Not saved: the state before, unless a newer one came meanwhile.
        else if (ats[id] === atBefore) setList(id, before, null);
        paint();
      });
    }
    // A paint draws the hearts anew: the one with the keyboard focus gets it
    // back (`wired` below), whatever changed its row (the toggle, the
    // server's answer, a live event, a read). `all`: any chat view (a heart
    // above a pre-chat card too), else a plain thread only.
    function paint(all) {
      var a = root.activeElement;
      refocus = a && a.hasAttribute && a.hasAttribute('data-msg-react') ? a.getAttribute('data-msg-id') : null;
      if (all) api.renderBody(); else repaintThread(api);
      refocus = null;
    }
    api.panel.addEventListener('click', function (ev) {
      var el = ev.target && ev.target.closest ? ev.target.closest('[data-msg-react]') : null;
      if (el && api.panel.contains(el)) toggle(el);
    });
    // Another visitor tab or an operator reacted (the visitor's own reaction is `visitor`).
    api.on('reaction', function (p) {
      if (!p || cid == null || String(p.conversation_id) !== cid || !p.message_id) return;
      if (setList(String(p.message_id), norm(p.reactions, 'visitor'), Number(p.at) || 0)) paint();
    });
    api.on('wired', function (host) {
      // A badge already on screen does not pop in again.
      api.each(host, '.react[data-msg-id]', function (b) {
        var k = b.getAttribute('data-msg-id') + '|' + b.textContent;
        if (shown[k]) b.classList.add('no-enter');
        shown[k] = 1;
      });
      if (refocus) {
        focusOn(host.querySelector('[data-msg-react][data-msg-id="' + refocus.replace(/[^\w-]/g, '') + '"]'));
        refocus = null;
      }
    });
    // After every paint (a thread shown again repaints nothing when it did
    // not change) and when the panel opens again.
    api.on('body', maybeRead);
    api.shellStore.subscribe(function () { maybeRead(); });
    // A reconnect may have missed events: read again.
    var online = api.transportStore.get().connectionState === 'online';
    var wasOnline = online;
    api.transportStore.subscribe(function (t) {
      var now = t.connectionState === 'online';
      if (now && !online && wasOnline) { readAt = 0; maybeRead(); }
      if (now) wasOnline = true;
      online = now;
    });
    return maybeRead;
  }

  // ═══ The pre-chat one question at a time (`prechatSteps`) ═══
  function steps(api) {
    var ctx = api.ctx;
    var identity = api.identity;
    var P = api.P;
    var root = api.panel.getRootNode();
    var zone = api.chatQ('[data-composer-zone]');
    var inputBar = api.chatQ('[data-input-bar]');
    var prechatValues = api.chatUI.x[4];
    if (!zone || !inputBar || typeof P.prechatStepBoxHtml !== 'function') return;
    // The edition's prefix for a number typed without one (no workspace country exists).
    var PREFIX = ctx.config.edition === 'international' ? '' : '+98';
    var PRECHAT = { PRECHAT_FOR_HUMAN: 1, HANDOFF_PRECHAT: 1 };
    // The mode this conversation's pre-chat showed in first: a card (or the
    // form) already on screen when this module came keeps its mode.
    var mode = api.panel.querySelector('[data-prechat]') || api.chatQ('[data-prechat]') ? 'card' : null;
    var st = null;          // the steps in progress
    var done = null;        // Core's "submitted" for the pre-chat on screen
    var skipped = false;    // every step skipped: no pre-chat for this page
    var state = null;       // the chat tab's state, as the last paint saw it
    var painted = false;    // this paint drew the steps
    var box = null;
    var boxSig = null;
    // The workspace's own fields (config.forms.prechat): one more step after
    // the questions, the form itself in the thread with its own button.
    var forms = api.chatUI.forms;
    var held = null;        // its focus and place, across a paint of the thread
    function asksForm() { return !st.editing && !!(ctx.config.forms || {}).prechat; }
    function on() {
      return mode !== 'card' && (ctx.config.templateOptions || {}).prechatMode === 'steps';
    }
    function start(editing) {
      var v = prechatValues();
      st = {
        keys: ['name', 'email', 'phone'].filter(function (k) { return identity.isAsked(k); }),
        i: 0, log: [], answers: {}, drafts: { name: v.name, email: v.email, phone: v.phone },
        busy: false, error: false, editing: editing, focus: editing || state === 'PRECHAT_FOR_HUMAN',
      };
      // Only the workspace's own fields: its step is the first.
      st.form = !st.keys.length && asksForm();
      api.paintChatHeader();
    }
    function stop() {
      st = null;
      api.paintChatHeader();
    }
    /** The answer as the server takes it, or null when it is not one. */
    function check(key, raw) {
      if (key === 'name') return raw.slice(0, 120);
      if (key === 'email') return EMAIL_RE.test(raw) ? raw : null;
      // Any keyboard's digits, spaces and punctuation; 00 or + is a
      // country code, else the edition's prefix without the leading zeros.
      // An Iranian number is ten digits, never beginning with 0, whether
      // typed with +98, 0098, 98 or 0 before them, or with both.
      var d = ascii(raw).replace(/[\s\-().]/g, '');
      var ten = PREFIX && /^(?:(?:\+|00)?98)?0?([1-9]\d{9})$/.exec(d);
      d = ten ? PREFIX + ten[1] : /^00/.test(d) ? '+' + d.slice(2) : d.charAt(0) === '+' || !PREFIX ? d : PREFIX + d.replace(/^0+/, '');
      return /^\+?\d{6,20}$/.test(d) ? d : null;
    }
    function firstName() {
      var n = String(st.answers.name || ((api.identityStore.get() || {}).contact || {}).name || '').trim();
      return n ? n.split(/\s+/)[0] : '';
    }
    function answer(skip) {
      if (!st || st.busy) return;
      var key = st.keys[st.i];
      var raw = String(st.drafts[key] || '').trim();
      if (skip) {
        if (identity.isRequired(key)) return;
        st.answers[key] = null;
        st.log.push({ key: key, skip: true });
      } else {
        if (!raw) return;
        var val = check(key, raw);
        st.log.push({ key: key, value: raw, ok: val != null, why: 'invalid' });
        if (val == null) { api.renderBody(); return; }
        st.answers[key] = val;
      }
      st.error = false;
      // The next step not answered yet (after a refusal from the server, the
      // later answers stand); none: the details go to the server.
      for (var i = 0; i < st.keys.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(st.answers, st.keys[i])) { st.i = i; st.focus = true; api.renderBody(); return; }
      }
      if (asksForm()) {
        st.form = st.focus = true;
        api.renderBody();
      } else submit();
    }
    /** The form's step: sent once it is complete, or without it when it did not come. */
    function sendForm() {
      if (!st || st.busy) return;
      forms.ready(st.slot, function (complete) { if (complete && st && !st.busy) submit(); });
    }
    function placeForm() {
      var rows = root.querySelectorAll('[data-chat-messages] .msg-row');
      var last = rows[rows.length - 1];
      // (No row: a first chat with nothing else to ask.)
      var list = last ? last.parentNode : root.querySelector('[data-chat-messages] .messages');
      if (!list) return;
      st.slot = forms.place('prechat', list, last && last.nextSibling, {
        actions: { submit: 'send' },
        known: function () { return st ? st.answers : {}; },
        enter: sendForm,
        drawn: function (slot) {
          if (!st || !st.form) return;
          if (!slot.ui) { if (!st.busy) submit(); return; }
          // Its privacy line, before its button.
          if (!slot.host.querySelector('[data-prechat-privacy]')) identity.privacyInto(slot.ui.node, slot.ui.node.lastChild);
          slot.host.setAttribute('data-gs-form-step', '');
          if (st.focus) { st.focus = false; slot.ui.focus(); }
        },
      });
      if (!st.slot || st.slot.over || st.slot.failed) {
        // Switched off, or not come: the details alone.
        if (!st.busy) submit();
      } else if (st.slot.ui) st.slot.ui.set({ busy: st.busy });
      else if (!st.waits) {
        st.waits = true;
        forms.late(st.slot, function () { if (st && st.form && !st.busy) submit(); });
      }
    }
    function submit() {
      var a = st.answers;
      var asks = st.slot && forms.answers(st.slot, [a.name, a.email, a.phone]);
      if (!a.name && !a.email && !a.phone && !asks) {
        // Nothing given (every step was optional): the chat opens without;
        // the saved details being edited stay as they were.
        if (st.editing) api.showPrechatSummary(identity);
        else skipped = true;
        stop();
        api.renderBody();
        focusOn(api.chatQ('[data-msg-input]'));
        return;
      }
      st.busy = true;
      st.error = false;
      api.renderBody();
      var editing = st.editing;
      identity.submitPrechat({ name: a.name || '', email: a.email || '', phone: a.phone || '', form: asks }, function (ok, resp) {
        if (!st) return;
        st.busy = false;
        if (ok) {
          forms.sent(st.slot);
          var cb = done;
          stop();
          if (editing) {
            api.showPrechatSummary(identity);
            api.renderBody();
            focusOn(api.chatQ('[data-msg-input]'));
          } else if (cb) cb();
          return;
        }
        // A field the server refused goes back to its step; anything else
        // is said under the step, to try again.
        resp = resp || {};
        if (st.slot && forms.refused(st.slot, resp)) return;
        var f = resp.field || st.keys.filter(function (k) { return resp.details && resp.details[k]; })[0];
        var at = f ? st.keys.indexOf(f) : -1;
        // The consent box (Core says it under the box): nothing else to say.
        if (at < 0) {
          st.error = f !== 'privacy';
          if (st.form && st.error && st.slot && st.slot.ui) st.slot.ui.set({ notice: ctx.config.forms.words.failed });
        }
        else {
          st.i = at;
          st.form = false;
          delete st.answers[f];
          st.log.push({ key: f, value: String(st.drafts[f] || '').trim(), ok: false, why: /_required$/.test(resp.error || '') ? 'required' : 'invalid' });
          st.focus = true;
        }
        api.renderBody();
      });
    }
    // The card's place: the steps, for a pre-chat (or the saved details
    // being edited) whose conversation did not show a card first.
    api.wrap('handoffPrechatCardHtml', function (orig, idt, contact, locale, subtitle, anim) {
      if (!on()) {
        mode = mode || 'card';
        return orig(idt, contact, locale, subtitle, anim);
      }
      mode = 'steps';
      var editing = !PRECHAT[state];
      if (!st) start(editing);
      painted = true;
      if (st.form) held = forms.hold(api.chatQ('[data-chat-messages]'));
      var handoff = state === 'HANDOFF_PRECHAT';
      return P.prechatStepsHtml({
        key: st.keys[st.i], log: st.log, firstName: firstName(),
        intro: handoff ? subtitle : '', introAnimate: handoff && !!anim,
      });
    });
    // A pre-chat state paints the chat view with the steps (a first chat too)
    // and no composer.
    api.on('inline', function (cb) {
      done = cb;
      return on();
    });
    api.on('lock', function (name) {
      state = name;
      painted = false;
      if (PRECHAT[name] && on()) return false;
    });
    api.on('skip', function (a, b, out) { return out || skipped || undefined; });
    // While the steps show, the chat bar is the conversation's, not "new conversation".
    api.wrap('chatHeaderHtml', function (orig, vm) {
      if (st && vm) vm.isNew = false;
      return orig(vm);
    });
    function boxVm() {
      var key = st.keys[st.i];
      return {
        key: key, n: st.i + 1, total: st.keys.length + (asksForm() ? 1 : 0), optional: !identity.isRequired(key),
        value: st.drafts[key] || '', prefix: key === 'phone' ? PREFIX : '', busy: st.busy, error: st.error,
      };
    }
    // After every paint of the chat tab: the step in the composer's place,
    // made again only when the step itself changed (typing in it, a new
    // message or a typing row repaint the thread, never the step).
    api.on('body', function () {
      if (api.shellStore.get().activeTab !== 'chat') return;
      var formStep = painted && st && st.form;
      if (formStep) {
        placeForm();
        if (held) held();
        held = null;
        if (!st) return;
      }
      var vm = painted && st && !st.form ? boxVm() : null;
      // Editing the saved details: the steps take the composer's place too.
      if (vm && st.editing) inputBar.style.display = 'none';
      var sig = vm ? [vm.key, vm.n, vm.total, vm.busy, vm.error].join('|') : null;
      if (sig === boxSig) return;
      var had = box && box.contains(root.activeElement);
      if (box && box.parentNode) box.parentNode.removeChild(box);
      box = null;
      boxSig = sig;
      if (!vm) return;
      inputBar.insertAdjacentHTML('beforebegin', P.prechatStepBoxHtml(vm));
      box = inputBar.previousElementSibling;
      // The workspace's privacy line (and consent box), under the step.
      if (box && identity.privacyInto) identity.privacyInto(box, null);
      var input = box && box.querySelector('[data-prechat-step-input]');
      if (input && (had || st.focus)) {
        focusOn(input);
        try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) {}
      }
      st.focus = false;
    });
    // The step's controls, delegated on the composer zone (bound once).
    var composing = false;
    zone.addEventListener('input', function (ev) {
      var el = ev.target;
      if (!st || !el || !el.hasAttribute || !el.hasAttribute('data-prechat-step-input')) return;
      st.drafts[st.keys[st.i]] = el.value || '';
      var send = box && box.querySelector('[data-prechat-step-submit]');
      if (send) send.disabled = st.busy || !String(el.value || '').trim();
    });
    zone.addEventListener('compositionstart', function () { composing = true; });
    zone.addEventListener('compositionend', function () { composing = false; });
    zone.addEventListener('keydown', function (ev) {
      var el = ev.target;
      // An IME's Enter commits its word.
      if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229 || composing || !el || !el.hasAttribute || !el.hasAttribute('data-prechat-step-input')) return;
      ev.preventDefault();
      answer(false);
    });
    zone.addEventListener('click', function (ev) {
      var el = ev.target && ev.target.closest ? ev.target.closest('[data-prechat-step-submit], [data-prechat-step-skip]') : null;
      if (el) answer(el.hasAttribute('data-prechat-step-skip'));
    });
    // A new conversation (or another one) starts its pre-chat afresh.
    function reset() { mode = null; if (st) stop(); }
    // In another language the step on screen is drawn again, its answer kept.
    api.on('language', function () {
      boxSig = box ? '' : boxSig;
      var line = st && st.slot && st.slot.host.querySelector('[data-prechat-privacy]');
      if (line) line.parentNode.removeChild(line);
    });
    var startNew = api.chatUI.startNewConversation;
    api.chatUI.startNewConversation = function () {
      var out = startNew.apply(this, arguments);
      reset();
      return out;
    };
    // Back in a conversation, its pre-chat's mode again.
    var modes = {};
    var shownCid = api.chatStore.get().conversationId;
    api.chatStore.subscribe(function (s) {
      var c = s.conversationId;
      if (c && shownCid && String(c) !== String(shownCid) && !(st && st.busy)) {
        modes[shownCid] = mode;
        reset();
        mode = modes[c] || null;
      }
      if (c) shownCid = c;
    });
  }

  // ═══ The message left while the team is away (`awayThread`) ═══
  function away(api) {
    var ctx = api.ctx;
    var config = ctx.config || {};
    var chatStore = api.chatStore;
    var presenceStore = api.presenceStore;
    var identityStore = api.identityStore;
    var root = api.panel.getRootNode();
    var msgInput = api.chatQ('[data-msg-input]');
    var placeholder = msgInput ? msgInput.getAttribute('placeholder') : null;
    var invited = false;    // the composer shows the renderer's "add more" text
    var captured = {};      // local ids of the messages sent as the message left away
    var card = { status: 'ask', value: '', error: '' };
    var keep = null;        // the e-mail field's focus and caret across a repaint
    // The leave-a-message form already on screen keeps the tab while it is.
    var formFirst = !!api.panel.querySelector('[data-fb="message"]');
    function awayOn() {
      if (formFirst && api.panel.querySelector('[data-fb="message"]')) return false;
      formFirst = false;
      var p = presenceStore.get();
      var av = config.availability || {};
      var ai = config.aiAgent;
      // The workspace's offline mode as createPresence publishes it (a
      // capture unless it hides the widget or only shows a message);
      // 'accept_messages' is the store's value until presence publishes.
      var m = p.offlineMode;
      return p.status === 'offline' && p.liveChatEnabled !== false
        && m !== 'accept_messages' && m !== 'hide_widget' && m !== 'show_offline_message'
        && !(ai && ai.suppressGreeting === true)
        && ctx.__quotaFull !== true && av.quota_full !== true;
    }
    function contact() { return (identityStore.get() || {}).contact || {}; }
    // Away, the chat tab stays the thread with the composer open; attaching
    // waits for the conversation (the message left away takes no file).
    api.on('away', function (kind) {
      if (!awayOn()) return;
      return kind === 'attach' ? !!chatStore.get().conversationId : true;
    });
    // A conversation's first message, away: the message left for the team.
    // What the visitor writes while it is on its way waits for it (each
    // capture would be a conversation of its own), then goes as any message
    // of that conversation: Core's retry, once marked as not sent. When the
    // first one fails in a way a retry may pass (no connection, too many at
    // once, a 5xx), the ones after it keep waiting for it (`held`, Retry
    // without a resend of their own, so none opens the conversation before
    // it): its retry, Core's or the visitor's (on any of them), takes them.
    var later = null;
    var failedFirst = null, held = [];
    // In order; a held one sent again keeps its place.
    function queue(id, cbs) {
      for (var i = 0; i < later.length; i += 2) if (later[i] === id) { later[i + 1] = cbs; return; }
      later.push(id, cbs);
    }
    api.on('send', function (req, cbs) {
      if (req.conversationId) return;
      var id = req.clientMessageId;
      if (later) { queue(id, cbs); return true; }
      if (failedFirst && id !== failedFirst) {
        var first = failedFirst;
        failedFirst = null;
        api.chatUI.resendMessage(first, api.renderBody);
        if (later) { queue(id, cbs); return true; }
      }
      if (id === failedFirst) failedFirst = null;
      if (!awayOn() || req.attachmentId) return;
      var c = contact();
      var body = { workspace_id: ctx.workspaceId, message: req.text, locale: ctx.locale || 'en', honeypot: '', client_message_id: req.clientMessageId };
      if (c.name) body.name = c.name;
      if (c.email) body.email = c.email;
      if (c.phone) body.phone = c.phone;
      if (req.departmentId) body.department_id = req.departmentId;
      if (ctx.config.language) body.ui_language = ctx.config.language.id;
      if (req.flowRun) body.flow_run = req.flowRun;
      captured[id] = 1;
      later = [];
      for (var k = 0; k < held.length; k++) if (held[k] !== id) later.push(held[k], null);
      held = [];
      // Core's transport rule: an answer for a conversation left meanwhile is dropped.
      var epoch = api.ConvEpoch.get();
      request(api, '/api/widget/offline-messages', body, function (status, j) {
        var next = later;
        later = null;
        if (!api.ConvEpoch.valid(epoch)) return;
        var ok = status === 200 && j.conversation_id;
        var retry = !ok && (!status || status === 429 || status >= 500);
        if (ok) {
          cbs.onConversation(j.conversation_id);
          // `continued`: left in the visitor's live conversation (another tab's).
          cbs.onAccepted({ messageId: j.message_id || null, continued: j.continued === true });
        } else cbs.onError({ status: status, feature: j.feature || j.code });
        if (retry) failedFirst = id;
        for (var i = 0; i < next.length; i += 2) {
          if (next[i + 1]) next[i + 1].onError(ok ? {} : 'queued');
          if (retry) held.push(next[i]);
          // Accepted: into its conversation. Refused for good: the next one is the first.
          else api.chatUI.resendMessage(next[i], api.renderBody);
        }
      });
      return true;
    });
    /** The automated reply's view-model: under the message left away (this page's, or a history's). */
    function replyVm(s) {
      var msgs = s.messages || [];
      for (var i = 0; i < msgs.length; i++) {
        var m = msgs[i];
        if (m.sender !== 'visitor' || !(captured[m.localId] || (m.metadata && m.metadata.source === 'offline_capture'))) continue;
        if (m.status === 'sending' || m.status === 'failed') return null;
        var email = String(contact().email || '');
        // The email step promises the reply by email: drawn only while
        // visitor email is switched on (config.visitorEmail,
        // shared/visitorEmail.ts); else the reply says it comes here.
        if (config.visitorEmail !== true) return { at: i, email: '', value: '', error: '', skip: true, status: 'skipped' };
        return {
          at: i, email: email, value: card.value, error: card.error, skip: !api.identity.isRequired('email'),
          status: email && card.status !== 'saving' ? 'saved' : card.status === 'saved' ? 'ask' : card.status,
        };
      }
      return null;
    }
    api.wrap('messagesHtml', function (orig, s, extra, view) {
      if (view) {
        view.away = awayOn();
        view.awayReply = replyVm(s);
        var a = root.activeElement;
        keep = a && a.hasAttribute && a.hasAttribute('data-fb') ? { a: a.selectionStart, b: a.selectionEnd } : null;
      }
      return orig(s, extra, view);
    });
    function saveEmail(input) {
      var c = chatStore.get().conversationId;
      var v = String(input.value || '').trim();
      card.value = v;
      if (card.status === 'saving' || !c) return;
      if (!EMAIL_RE.test(v)) {
        card.error = 'invalidEmail';
        api.renderBody();
        return;
      }
      card.status = 'saving';
      card.error = '';
      api.renderBody();
      request(api, '/api/widget/identity/offline-email', { workspace_id: ctx.workspaceId, conversation_id: c, email: v }, function (status, j) {
        if (status === 200) {
          var prev = contact();
          card.status = 'saved';
          identityStore.set({ identityState: 'identified', contact: Object.assign({}, prev, { id: j.contact_id || prev.id || null, email: v }) });
        } else {
          card.status = 'ask';
          card.error = status === 400 ? 'invalidEmail' : 'fallbackError';
        }
        repaintThread(api);
      });
    }
    // The card's controls, on the panel (bound once, before any card is drawn).
    api.panel.addEventListener('submit', function (ev) {
      var form = ev.target;
      if (!form || !form.closest || !form.closest('.away-reply')) return;
      ev.preventDefault();
      var input = form.querySelector('[data-fb="email"]');
      if (input) saveEmail(input);
    });
    api.panel.addEventListener('input', function (ev) {
      var el = ev.target;
      if (el && el.closest && el.closest('.away-reply') && el.hasAttribute('data-fb')) {
        card.value = el.value || '';
        if (card.error) { card.error = ''; el.setAttribute('aria-invalid', 'false'); }
      }
    });
    api.panel.addEventListener('click', function (ev) {
      var el = ev.target && ev.target.closest ? ev.target.closest('[data-fb-skip]') : null;
      if (!el || !el.closest('.away-reply')) return;
      card.status = 'skipped';
      api.renderBody();
      focusOn(msgInput);
    });
    api.on('wired', function (host) {
      var field = host.querySelector('.away-reply [data-fb="email"]');
      // The field the visitor was in, back with its caret (a status read out
      // stays where it is).
      if (keep && field && !root.activeElement) {
        focusOn(field);
        try { field.setSelectionRange(keep.a, keep.b); } catch (_) {}
      }
      keep = null;
      // Its card's error, said where the field is described.
      if (card.error && field) field.setAttribute('aria-invalid', 'true');
    });
    // While away, the composer invites more (a renderer naming that text in
    // the thread on screen); back to its own words otherwise.
    api.on('body', function () {
      var row = api.shellStore.get().activeTab === 'chat' && api.chatQ('[data-chat-messages] [data-ph-away]');
      var more = row && awayOn() ? row.getAttribute('data-ph-away') : null;
      if (msgInput && (more || invited)) msgInput.setAttribute('placeholder', more || placeholder || '');
      invited = !!more;
    });
    api.on('language', function (text) { placeholder = text; });
    // The composer and the tab follow presence and the conversation.
    var wasAway = awayOn();
    function sync() {
      api.applyComposerState();
      api.syncAttachButton();
    }
    presenceStore.subscribe(function () {
      var now = awayOn();
      if (now === wasAway) return;
      wasAway = now;
      sync();
      if (api.shellStore.get().activeTab === 'chat') api.renderBody();
    });
    var hadConv = chatStore.get().conversationId;
    chatStore.subscribe(function (s) {
      var c = s.conversationId;
      if (String(c) === String(hadConv)) return;
      // Another conversation's reply starts over (the one just made keeps it).
      if (c && hadConv) card = { status: 'ask', value: '', error: '' };
      if (!c !== !hadConv) sync();
      hadConv = c;
    });
    var startNew = api.chatUI.startNewConversation;
    api.chatUI.startNewConversation = function () {
      var out = startNew.apply(this, arguments);
      card = { status: 'ask', value: '', error: '' };
      return out;
    };
    // This module comes after Core set the composer for the away team.
    sync();
  }

  // ═══ The place in the queue (`queuePosition`) ═══
  function queue(api) {
    var ctx = api.ctx;
    var chatStore = api.chatStore;
    var shellStore = api.shellStore;
    var q = null;        // { cid, row, position, waitMinutes }
    var timer = null;
    var asking = false;
    var over = {};       // queued rows the server said are not waiting any more
    var place = null;    // the place this paint shows (`placeQueue`)
    /** Index of the queued row that is the thread's last word on routing, else -1. */
    function queuedRow(msgs) {
      for (var i = msgs.length - 1; i >= 0; i--) {
        var m = msgs[i];
        var k = m.metadata && m.metadata.kind;
        if (k === 'routing_in_queue') return i;
        if (k === 'routing_agent_joined' || k === 'conversation_transferred' || k === 'conversation_closed'
          || (m.sender !== 'visitor' && (m.senderType === 'agent' || m.senderType === 'operator' || m.senderType === 'human'))) return -1;
      }
      return -1;
    }
    /** The queued row worth asking about now: the thread on screen, the panel open, the page visible. */
    function wanted() {
      var s = chatStore.get();
      var sh = shellStore.get();
      var msgs = s.messages || [];
      var i = s.conversationId && sh.isOpen && sh.activeTab === 'chat' && document.visibilityState !== 'hidden' ? queuedRow(msgs) : -1;
      return i < 0 || over[msgs[i].__id || i] ? null : { cid: String(s.conversationId), row: msgs[i].__id || i };
    }
    function poll() {
      clearTimeout(timer);
      timer = null;
      var w = wanted();
      if (!w || asking) return;
      asking = true;
      request(api, '/api/widget/queue?workspace_id=' + enc(ctx.workspaceId) + '&conversation_id=' + enc(w.cid), null, function (status, j) {
        asking = false;
        var next = q;
        if (status === 200) {
          var n = Math.floor(Number(j.position)) || 0;
          next = n > 0 ? { cid: w.cid, row: w.row, position: n, waitMinutes: Math.floor(Number(j.wait_minutes)) || null } : null;
          if (!next) over[w.row] = 1;
        } else if (status > 399 && status < 500 && status !== 429) over[w.row] = 1; // refused: not asked again
        // The next ask is planned before the repaint (which would ask again).
        if (wanted()) timer = setTimeout(poll, 30000);
        if (JSON.stringify(next) !== JSON.stringify(q)) { q = next; repaintThread(api); putPlace(); }
      });
    }
    api.wrap('messagesHtml', function (orig, s, extra, view) {
      var i = view && q ? queuedRow(s.messages || []) : -1;
      place = null;
      if (i >= 0 && q.cid === String(chatStore.get().conversationId) && (s.messages[i].__id || i) === q.row) {
        view.queue = place = { at: i, position: q.position, waitMinutes: q.waitMinutes, away: s.messages[i].metadata.reason === 'nobody_online' };
      }
      return orig(s, extra, view);
    });
    // Asked when such a row is shown, then every 30 s while it is wanted.
    api.on('body', function () { if (!timer && !asking) poll(); });
    // A renderer without room for the line has it put in after the paint (P1.md §8),
    // and after an answer: the thread's own markup is the same then, so its
    // repaint changed nothing and wired nothing. (The thread is looked up: the
    // one on screen may have been painted before this file came.)
    function putPlace() { if (api.extras.placeQueue) api.extras.placeQueue(api.panel.querySelector('[data-chat-messages]'), place); }
    api.on('wired', putPlace);
    document.addEventListener('visibilitychange', function () { if (!timer && !asking) poll(); });
    // A closed panel or another view pauses it; back, it asks at once.
    shellStore.subscribe(function () {
      if (!wanted()) { clearTimeout(timer); timer = null; } else if (!timer && !asking) poll();
    });
    return poll;
  }

  // ═══ Help articles while the first message is written (`instantAnswers`) ═══
  function suggest(api) {
    var ctx = api.ctx;
    var config = ctx.config || {};
    var chatStore = api.chatStore;
    var shellStore = api.shellStore;
    var kbUI = api.kbUI;
    var zone = api.chatQ('[data-composer-zone]');
    var input = api.chatQ('[data-msg-input]');
    var bar = api.chatQ('[data-input-bar]');
    if (!zone || !input || !bar || (config.features || {}).knowledgeBase === false) return;
    var cache = {};       // draft -> its articles, for this page in this language
    var html = '';        // the tray on screen ('' none)
    var timer = null;
    var abort = null;     // the request on its way (to abort for a newer one)
    var asking = null;    // the draft it asks about
    var seq = 0;
    var composing = false;
    var dismissed = null; // the draft whose tray Escape closed
    var pausedUntil = 0;  // after a refusal or a failure
    var opening = false;  // a row's article is being opened
    var fromChat = false; // the article on screen came from the tray
    /** The draft as asked about: lower case, one space, at most 120 characters. */
    function draft() { return String(input.value || '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 120); }
    function teamAnswered() {
      return (chatStore.get().messages || []).some(function (m) {
        return m.sender !== 'visitor' && m.senderType !== 'system' && !(m.metadata && m.metadata.source === 'ai_agent_intro');
      });
    }
    /** The tray may show for draft `q`: the chat on screen, the composer open, the team silent so far. */
    function wanted(q) {
      var sh = shellStore.get();
      return !!sh.isOpen && sh.activeTab === 'chat' && !input.disabled && !bar.classList.contains('is-locked') && bar.style.display !== 'none'
        && q.replace(/[\s!-\/:-@[-`{-~،؛؟«»…]+/g, '').length >= 3 && q !== dismissed && !teamAnswered();
    }
    function paint(results) {
      var next = results && results.length ? api.P.kbSuggestHtml({ results: results }) || '' : '';
      if (next === html) return;
      var old = zone.querySelector('[data-kb-suggest]');
      if (old) old.parentNode.removeChild(old);
      html = next;
      if (next) zone.insertAdjacentHTML('afterbegin', next);
    }
    function hide() { paint(null); }
    function ask(q) {
      if (abort) { try { abort.abort(); } catch (_) {} }
      var ctl = null;
      try { ctl = new AbortController(); } catch (_) {}
      var my = ++seq;
      var kept = cache;
      abort = ctl;
      asking = q;
      api.ModuleLoader.loadFor(ctx, 'kb', 'runtime-kb.js', function () {
        var mod = api.ModuleLoader.modules.kb;
        if (!mod || !mod.suggestArticles || my !== seq) { if (my === seq) asking = null; return; }
        mod.suggestArticles({
          apiBase: ctx.apiBase, workspaceId: ctx.workspaceId, locale: ctx.locale, fetchWith: ctx.fetchWith,
          query: q, limit: 2, signal: ctl ? ctl.signal : null,
          onResult: function (r) {
            if (my === seq) abort = asking = null;
            if (r.ok) kept[q] = r.results || [];
            // Refused (the pace) or failed: quietly nothing, for a while.
            else { pausedUntil = Date.now() + 30000; hide(); return; }
            onDraft();
          },
        });
      });
    }
    /** The draft changed (or what the tray depends on): its answer at once, else asked after a pause. */
    function onDraft() {
      clearTimeout(timer);
      timer = null;
      var q = draft();
      if (!wanted(q)) { hide(); return; }
      if (Object.prototype.hasOwnProperty.call(cache, q)) { paint(cache[q]); return; }
      // Its answer is on its way already.
      if (composing || Date.now() < pausedUntil || asking === q) return;
      timer = setTimeout(function () {
        timer = null;
        if (draft() === q && wanted(q)) ask(q);
      }, 400);
    }
    input.addEventListener('compositionstart', function () { composing = true; });
    input.addEventListener('compositionend', function () { composing = false; onDraft(); });
    input.addEventListener('input', function (e) { if (!(composing || (e && e.isComposing))) onDraft(); });
    // Escape closes the tray (for this draft) before anything else it would close.
    zone.addEventListener('keydown', function (e) {
      var tray = zone.querySelector('[data-kb-suggest]');
      if (e.key !== 'Escape' || !tray || composing || e.isComposing || (e.target !== input && !tray.contains(e.target))) return;
      e.preventDefault();
      e.stopPropagation();
      dismissed = draft();
      hide();
      focusOn(input);
    });
    // A row opens its article in the help view; back from it returns here.
    zone.addEventListener('click', function (e) {
      var row = e.target && e.target.closest ? e.target.closest('[data-kb-suggest] [data-kb-action="open"]') : null;
      var slug = row && row.getAttribute('data-kb-slug');
      if (!slug) return;
      hide();
      opening = true;
      api.switchTab('help');
      kbUI.openArticle(slug);
    });
    // The articles of the language before are not this one's: neither what is kept nor what is on its way.
    api.on('language', function () {
      if (abort) { try { abort.abort(); } catch (_) {} }
      abort = asking = null;
      seq++;
      cache = {};
      hide();
      onDraft();
    });
    api.on('kbOpen', function () { fromChat = opening; opening = false; });
    // runtime-ext.js stepped back already (the article closed): the chat, not the list.
    api.on('kbBack', function () {
      if (!fromChat) return;
      fromChat = false;
      // An article still on its way is not painted over the chat.
      if (kbUI.x.loading) kbUI.resetToList();
      api.switchTab('chat');
      onDraft();
      return true;
    });
    // A message sent (the draft empties), the team's first answer, another
    // view or thread: the tray follows.
    chatStore.subscribe(function () { if (html || draft()) onDraft(); });
    shellStore.subscribe(function (sh) {
      if (sh.activeTab !== 'help') fromChat = false;
      if (html || draft()) onDraft();
    });
  }

  // ═══ A download's progress (`dlProgress`) ═══
  // Core hands over an attachment's response before reading it (hook
  // `media`): with a length (its header, else the size the message says)
  // and a readable body, its chunks are read here, `.dl-on` and `--dl`
  // (0..1, at most once a frame) on the attachment's controls meanwhile
  // (looked up each time: a repaint never keeps an old one), and the bytes
  // go back to Core as the blob it caches. The transfer itself is Core's
  // shared one (the thread's next paint uses it): never aborted halfway.
  function downloads(api) {
    function sizeOf(id) {
      var m = (api.chatStore.get().messages || []).filter(function (x) { return x.attachment && String(x.attachment.id) === id; })[0];
      return m ? Number(m.attachment.size_bytes) || 0 : 0;
    }
    /** The controls showing attachment `id`: its download link, its voice note. */
    function hosts(id) {
      var out = [];
      var root = api.chatQ('[data-chat-messages]');
      if (root) api.each(root, '[data-att-download], [data-att-media-src]', function (el) {
        if (el.getAttribute('data-att-download') !== id && el.getAttribute('data-att-media-src') !== id) return;
        var host = el.closest('[data-audio-player]') || (el.hasAttribute('data-att-download') ? el : null);
        if (host && out.indexOf(host) < 0) out.push(host);
      });
      return out;
    }
    function paint(id, f) {
      hosts(id).forEach(function (el) {
        el.classList.toggle('dl-on', f != null);
        if (f != null) { el.style.setProperty('--dl', f.toFixed(3)); el.setAttribute('aria-busy', 'true'); }
        else { el.style.removeProperty('--dl'); el.removeAttribute('aria-busy'); }
      });
    }
    api.on('media', function (r, id) {
      id = String(id);
      var total = (r && r.headers && Number(r.headers.get('content-length'))) || sizeOf(id);
      if (!total || !r.body || typeof r.body.getReader !== 'function' || typeof Blob === 'undefined') return;
      var reader = r.body.getReader();
      var type = r.headers.get('content-type') || '';
      var parts = [];
      var got = 0;
      var frame = 0;
      return new Promise(function (resolve, reject) {
        function pump() {
          reader.read().then(function (c) {
            if (c.done) {
              if (frame) cancelAnimationFrame(frame);
              paint(id, null);
              resolve(new Blob(parts, { type: type }));
              return;
            }
            parts.push(c.value);
            got += c.value.length;
            if (!frame) frame = requestAnimationFrame(function () { frame = 0; paint(id, Math.min(1, got / total)); });
            pump();
          }, function (e) {
            if (frame) cancelAnimationFrame(frame);
            paint(id, null);
            reject(e);
          });
        }
        pump();
      });
    });
  }

  // ═══ The emoji picker's search (`emojiSearch`) ═══
  /**
   * Search form of a text: lower case (Turkish I / İ / ı as one i, as a phone
   * capitalises them), one Persian ی / ک / ا, no ZWNJ or vowel marks, Latin digits.
   */
  function emojiNorm(s) {
    return ascii(String(s || '').toLowerCase()).replace(/ı/g, 'i').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک')
      .replace(/[آأإ]/g, 'ا').replace(/ة/g, 'ه').replace(/ؤ/g, 'و')
      .replace(/[‌‍ـً-ٰٟ\u0307]/g, '');
  }
  function emojiFind(api) {
    var picker = api.chatQ('[data-emoji-picker]');
    var btn = api.chatQ('[data-emoji-btn]');
    if (!picker || !btn) return;
    var words = null;     // emoji -> its keywords, searchable (runtime-emoji.js)
    var asked = false;
    function field() { return picker.querySelector('[data-emoji-search]'); }
    /** Shows what matches the field (everything while the keywords load, or without them). */
    function filter() {
      var el = field();
      var q = el && words ? emojiNorm(el.value).split(/\s+/).filter(Boolean) : [];
      var seen = {};
      picker.classList.toggle('is-searching', !!q.length);
      api.each(picker, '[data-emoji-group]', function (g) {
        var any = false;
        api.each(g, '[data-emoji]', function (b) {
          var e = b.getAttribute('data-emoji');
          var kw = words && words[e];
          var ok = !q.length || (!seen[e] && !!kw && q.every(function (t) { return kw.some(function (w) { return w.indexOf(t) === 0; }); }));
          if (ok && q.length) seen[e] = 1;
          b.hidden = !ok;
          any = any || ok;
        });
        g.hidden = !any;
      });
      var none = picker.querySelector('[data-emoji-none]');
      if (none) none.hidden = !q.length || picker.querySelector('[data-emoji]:not([hidden])') != null;
    }
    function load() {
      if (asked) return;
      asked = true;
      api.ModuleLoader.loadFor(api.ctx, 'emoji', 'runtime-emoji.js', function (mod) {
        var el = field();
        if (!mod || mod.v !== 1 || typeof mod.list !== 'string' || !Array.isArray(mod.words)) {
          // No keywords: no search (never a field that finds nothing), the whole grid.
          if (el) { el.value = ''; el.parentNode.hidden = true; }
          filter();
          return;
        }
        // Each emoji's words in every language, as the search compares them.
        var langs = mod.words.map(function (w) { return String(w).split('|'); });
        words = {};
        mod.list.split(' ').forEach(function (e, i) {
          words[e] = emojiNorm(langs.map(function (l) { return l[i] || ''; }).join(' ')).split(/\s+/).filter(Boolean);
        });
        filter();
      });
    }
    // The field comes with the extras' grid (painted right after this module is in).
    Promise.resolve().then(function () {
      var el = field();
      if (el) el.parentNode.hidden = false;
    });
    picker.addEventListener('focusin', function (e) { if (e.target === field()) load(); });
    picker.addEventListener('input', function (e) {
      if (e.target !== field()) return;
      load();
      filter();
    });
    picker.addEventListener('keydown', function (e) {
      var el = field();
      if (e.target !== el || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        var first = el.value.trim() && picker.querySelector('[data-emoji]:not([hidden])');
        if (first && words) first.click();
      } else if (e.key === 'Escape' && el.value) {
        // A query first; an empty field lets the picker close.
        e.preventDefault();
        e.stopPropagation();
        el.value = '';
        filter();
      }
    });
    // Opened again: the whole grid.
    btn.addEventListener('click', function () {
      var el = field();
      if (picker.hidden || !el || !el.value) return;
      el.value = '';
      filter();
    });
  }

  // ═══ The workspace's topics on home, put in by a renderer's extras, where the
  // workspace asked for them (`homeTopics`, P2C.md §4.4) ═══
  function homeTopics(api) {
    // (As /config last said them: a change of language brings them anew.)
    var topics = function () { return (api.ctx.config.templateOptions || {}).topics || []; };
    if (!topics().length) return function () {};
    var offered = false;   // this paint of home offers the chat
    function place() {
      var home = api.shellStore.get().activeTab === 'home' && api.panel.querySelector('.wy-home-scroll');
      if (home && !home.closest('.wy-skeleton')) api.extras.placeHomeTopics(home, offered ? topics() : []);
    }
    api.wrap('homeHtml', function (orig, vm) { offered = !!vm.chatEnabled; return orig(vm); });
    api.on('view', place);
    // The home already on screen was painted before this.
    return function () { if (api.shellStore.get().activeTab === 'home') api.renderBody(); };
  }

  function create(api) {
    var kicks = [];
    if (api.feat('csat') || api.feat('chatMenu')) afterChat(api);
    if (api.feat('reactions')) kicks.push(reactions(api));
    if (api.feat('prechatSteps')) steps(api);
    if (api.feat('awayThread')) away(api);
    var opts = (api.ctx.config || {}).templateOptions || {};
    if (api.feat('queuePosition') || (opts.queuePlace && api.extras.placeQueue)) kicks.push(queue(api));
    if (opts.homeTopics && api.extras.placeHomeTopics) kicks.push(homeTopics(api));
    if (api.feat('instantAnswers')) suggest(api);
    if (api.feat('dlProgress')) downloads(api);
    if (api.feat('emojiSearch')) emojiFind(api);
    // A search's own words and its window of the summary, as the server cut them.
    api.on('kbVm', function (vm) {
      var got = api.kbStore.get().searchResults || [];
      (vm.results || []).forEach(function (r, i) {
        var a = got[i];
        if (a && a.slug === r.slug) { r.snippet = a.snippet || null; r.matches = Array.isArray(a.matches) ? a.matches : null; }
      });
    });
    // Once the pack is in (right after this), a thread already on screen
    // gets what it adds: its data asked for, and one repaint.
    Promise.resolve().then(function () {
      kicks.forEach(function (k) { k(); });
      repaintThread(api);
    });
    return {};
  }

  window.__gs_mod_late = { v: 4, create: create };
})();
