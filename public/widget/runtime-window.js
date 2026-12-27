/**
 * Widget Module: the visitor's tabs in step, and the chat in a window of its
 * own (docs/visitor-widget/P6.md §7).
 *
 * Loaded by Core (createTabs, ModuleLoader name `window`,
 * `config.modules.window`) only while `controls.window` is on, once a tab has
 * something to share: a panel that opens, a reply to be read, a call. It
 * reaches no network, and no storage but the ids Core lends it.
 *
 * The same file runs in the pages of the site and in the chat's own window.
 * That window is empty but for one frame, and the frame holds the chat, begun
 * by the site's own loader.js: a reload puts a new frame in the old one's
 * place, with nothing of the old chat (timers, connections) left behind.
 * What the page and the window know of each other stands in one object,
 * `window.__gs_window` of both the window and its frame:
 *   { v: 1, cid, draft, stale, fonts, state, gone, root, take }
 *     cid      the page's current conversation, or null
 *     draft    { cid, text } typed and not sent, or null
 *     stale, fonts   what loader.js says, and in which face, when it cannot start
 *     state    set in the window: 'ready' | 'other' (another visitor) | 'failed'
 *     gone     set in the window as it closes
 *     root     of a reload: the object the page holds
 *     take     set in the window once it is 'ready': take(draft), what was
 *              typed (or null: it was sent) after the window looked
 *
 * Public API (window.__gs_mod_window, v 1):
 *   accepts(value)   is it exactly one TabMessage (shared/widgetControls.ts)?
 *   create(lent) -> { tell, chime, seen, ring, quiet, callElsewhere, there, language }
 *     lent           docs/visitor-widget/P6.md §7.2
 *     tell(message)  a TabMessage for the other tabs
 *     chime(id, play)  play() in one tab only for the message `id`; play()
 *                    answers true when it was heard
 *     seen(id)       the visitor is reading it here: no tab rings for it
 *     ring(id, play)  play() the ringtone of the call invitation `id` in one
 *                    tab at a time; lent.hush() stops it
 *     quiet(id)      it is answered, or over: no tab rings for it
 *     callElsewhere()  a call is live in another tab of this visitor's
 *     there()        the chat's own window is open
 *     language()     another language: the item's words are new
 */
(function () {
  'use strict';

  // loader.js's: a phone, in either orientation. It has no windows.
  var PHONE_MQ = '(max-width:640px),(max-height:500px) and (pointer:coarse)';
  var SIZE = 'popup,width=420,height=680';
  /** How long a chat may take to stand in its window, and how often the page asks. */
  var READY_MS = 15000;
  var ASK_MS = 250;
  /** A window gone as soon as this was closed by what blocks windows, not by the visitor. */
  var BLOCKED_MS = 700;
  /** A live call is said this often, and believed for so long. */
  var BEAT_MS = 10000;
  var STALE_MS = 25000;
  /** A tab that would ring waits so long for one where the message is being read. */
  var SEEN_MS = 200;
  /** So many messages are remembered as rung for: a slow tab may be a few behind. */
  var RUNG = 8;
  var COUNT = /^\((?:9\+|\d)\) /; // Core's unread count before a page's title
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var PAGE = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body></body></html>';
  var ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M14 4h6v6M20 4l-8.5 8.5M10.5 5H6.5A2.5 2.5 0 0 0 4 7.5v10A2.5 2.5 0 0 0 6.5 20h10a2.5 2.5 0 0 0 2.5-2.5v-4"/></svg>';

  function accepts(m) {
    if (!m || typeof m !== 'object' || Array.isArray(m) || m.v !== 1) return false;
    var keys = Object.keys(m).sort().join();
    switch (m.t) {
      case 'hello': return keys === 't,v';
      case 'read': return keys === 'at,cid,t,v' && typeof m.cid === 'string' && UUID.test(m.cid) && typeof m.at === 'number' && m.at >= 0 && isFinite(m.at);
      case 'changed': return keys === 'cid,t,v' && typeof m.cid === 'string' && UUID.test(m.cid);
      case 'quiet': return keys === 'id,t,v' && typeof m.id === 'string' && UUID.test(m.id);
      case 'sound': case 'call': return keys === 'on,t,v' && typeof m.on === 'boolean';
      case 'win': return keys === 's,t,v' && (m.s === 'open' || m.s === 'here' || m.s === 'closed');
      default: return false;
    }
  }
  function phone() {
    try { return window.matchMedia(PHONE_MQ).matches; } catch (_) { return false; }
  }

  function create(lent) {
    var ctx = lent.ctx;
    var ws = ctx.workspaceId;
    /** This page is the chat in its own window (`top`), and what it was begun with. */
    var mark = window.__gs_window && window.__gs_window.v === 1 ? window.__gs_window : null;
    // Of a language switch that leaves no `controls` the words before it stay.
    var words = {};

    function w(key) {
      var c = lent.conf();
      if (c && c.words) words = c.words;
      return String(words[key] || '');
    }
    function heading() { return w('windowTitle').split('{name}').join(String(ctx.config.workspaceName || ctx.config.brandName || '')); }
    /** What the item says is another answer now. */
    function changed() { if (ctx.menuChanged) ctx.menuChanged(); }
    /** What is here and cannot go along to another window, as the word that says so; '' for nothing. */
    function stuck() {
      var h = lent.here();
      return h.busy ? 'windowBusy' : h.holds ? 'windowHolds' : '';
    }
    /** What is typed here and not sent, for whoever takes over. */
    function typed() {
      var h = lent.here();
      return h.text ? { cid: h.cid, text: h.text } : null;
    }

    // ═══ What the tabs say to each other: ids and preferences, never a text ═══
    var channel = null;
    var beat = 0;        // says again that a call is live here
    var calling = false;
    var until = 0;       // a call in another tab is believed until then
    var untilTimer = 0;
    var there = false;   // the chat's own window said it is open

    function connect() {
      try {
        channel = new BroadcastChannel('gs:chat:' + ws);
        channel.onmessage = function (e) {
          if (e.origin === (window.origin || location.origin) && accepts(e.data)) hear(e.data);
        };
      } catch (_) { channel = null; } // (an old browser: each tab by itself, the window works)
      say({ v: 1, t: 'hello' });
    }
    function say(m) {
      try { if (channel) channel.postMessage(m); } catch (_) { /* closed meanwhile */ }
    }
    function hear(m) {
      if (m.t === 'hello') {
        if (mark) say({ v: 1, t: 'win', s: 'here' });
        if (calling) say({ v: 1, t: 'call', on: true });
      } else if (m.t === 'call') {
        until = m.on ? Date.now() + STALE_MS : 0;
        clearTimeout(untilTimer);
        if (m.on) untilTimer = setTimeout(changed, STALE_MS + 50);
        changed();
      } else if (m.t === 'quiet') {
        over = m.id;
        if (bell && bell.id === m.id) { letGo(); lent.hush(); }
      } else if (m.t !== 'win') {
        lent.heard(m);
      } else if (mark) {
        // One window: a newer one takes this one's place, unless a call, a
        // recording or a file would end with it.
        if (m.s === 'open' && !again && !stuck()) { moved = true; window.top.close(); }
      } else {
        there = m.s !== 'closed';
        takeBack();
        changed();
      }
    }
    function tell(m) {
      if (m.t === 'call') {
        calling = m.on;
        clearInterval(beat);
        if (calling) beat = setInterval(function () { say(m); }, BEAT_MS);
      }
      say(m);
    }
    function callElsewhere() { return Date.now() < until; }

    // ═══ One ring for one message ═══
    function locked(fn) {
      var ran = false;
      function once() { if (!ran) { ran = true; fn(); } }
      try {
        // (Refused, or not there: a second tab may ring too, none stays silent.)
        navigator.locks.request('gs:chime:' + ws, once).catch(once);
      } catch (_) { once(); }
    }
    /** play() for the message `id` unless a tab did; it counts as rung for once play() says it was heard. */
    function ring(id, play) {
      locked(function () {
        var rung = lent.chimed.get().split(' ').filter(Boolean);
        if (rung.indexOf(id) < 0 && play() === true) lent.chimed.set([id].concat(rung).slice(0, RUNG).join(' '));
      });
    }

    // ═══ One ringtone for one call invitation ═══
    // It goes on until somebody answers, so the tab that rings holds a lock
    // meanwhile and the others wait for it: a tab that is closed gives it up
    // to the next. The chat's own window asks first.
    var bell = null; // { id, free }: an invitation this tab would ring for
    var over = '';   // the one answered last: a tab may hear of it, still open, later
    function call(id, play) {
      if (id === over) return;
      if (bell) { bell.id = id; return; }
      var mine = bell = { id: id, free: null };
      function begin() { if (bell === mine && !callElsewhere()) play(); }
      setTimeout(function () {
        if (bell !== mine) return;
        var asked = Date.now();
        try {
          navigator.locks.request('gs:ring:' + ws, function () {
            if (bell !== mine) return;
            // (After another tab's turn: the word that it was answered may still be on its way.)
            if (Date.now() - asked > 50) setTimeout(begin, SEEN_MS); else begin();
            return new Promise(function (done) { mine.free = done; });
          }).catch(begin);
        } catch (_) { begin(); } // (not there: a second tab may ring too, none stays silent)
      }, mark ? 0 : SEEN_MS);
    }
    function letGo() {
      var was = bell;
      bell = null;
      if (was && was.free) was.free();
    }

    // ═══ A page of ours in another window ═══
    /** An empty document with this page's own address and origin: document.open() is what gives it them. */
    function blank(win) {
      var doc = win.document;
      doc.open();
      doc.write(PAGE);
      doc.close();
      doc.body.style.margin = '0';
      speak(doc);
      return doc;
    }
    function speak(doc) {
      var said = lent.speaks();
      doc.documentElement.lang = said.locale;
      doc.documentElement.dir = said.dir;
    }
    /**
     * The chat, begun in a frame of `host` by the page's own loader. It gets
     * this page's address, so its origin, its storage and its visitor are
     * the page's too; no store's mark goes along (`data-commerce-*`: the
     * page keeps that link), and nothing is written as text into a tag.
     */
    function seat(host, begun, hidden) {
      var frame = host.document.createElement('iframe');
      frame.title = heading();
      frame.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;border:0' + (hidden ? ';visibility:hidden' : '');
      host.document.body.appendChild(frame);
      var win = frame.contentWindow;
      var doc = blank(win);
      doc.title = document.title.replace(COUNT, '');
      // A link without a target of its own never takes the chat's place.
      var base = doc.createElement('base');
      base.target = '_blank';
      doc.head.appendChild(base);
      win.__gs_window = begun;
      // Whom the site said the visitor is (the public identify()), as the page has it: in memory only.
      if (window.__gs_identify_data) win.__gs_identify_data = window.__gs_identify_data;
      var from = ctx.config._loader;
      var script = doc.createElement('script');
      script.charset = 'utf-8';
      if (from.nonce) script.nonce = from.nonce;
      script.setAttribute('data-workspace-id', ws);
      script.setAttribute('data-asset-base', ctx.config._assetBase || '');
      script.setAttribute('data-api-base', ctx.config._apiBase || '');
      script.onerror = function () { begun.state = 'failed'; };
      script.src = from.src;
      doc.head.appendChild(script);
      return frame;
    }
    function begin(cid, root) {
      return { v: 1, cid: cid, draft: typed(), stale: w('windowStale'), fonts: ctx.config.presentationFontsUrl || '', state: '', gone: false, root: root };
    }
    function textOf(draft) { return draft ? draft.text : ''; }
    /**
     * Until the chat begun as `begun` stands in `win` it is handed what is
     * typed here. done(true): it stands, and has all of it; done(false): it
     * does not; done(null): the visitor has closed the window meanwhile.
     */
    function follow(begun, win, done) {
      var last = Date.now() + READY_MS;
      var timer = setInterval(function () {
        var state = begun.state;
        var closed = win.closed || begun.gone;
        if (!state && !closed && Date.now() < last) { begun.draft = typed(); return; }
        clearInterval(timer);
        if (closed && (!state || state === 'ready')) { done(null); return; }
        if (state === 'ready') {
          // (Typed, or sent, here since it looked: a quarter of a second is a word.)
          var now = typed();
          if (textOf(now) !== textOf(begun.draft)) { begun.draft = now; begun.take(now); }
        }
        done(state === 'ready');
      }, ASK_MS);
    }

    // ═══ In a page of the site: the item, and the window it opens ═══
    var own = null; // { win, mark }: the window this page opened

    function open() {
      var win = null;
      try { win = window.open('', 'gs-chat-' + ws, SIZE); } catch (_) { /* refused */ }
      if (!win || win.closed) { lent.note(w('windowBlocked')); return; }
      var mine = null;
      try {
        var at = win.__gs_window;
        // Open already, or still starting: it only comes to the front.
        if (at && at.v === 1 && (at.state === 'ready' || own && own.mark === at)) { win.focus(); return; }
        mine = begin(lent.here().cid, null);
        blank(win).title = heading();
        win.__gs_window = mine;
        seat(win, mine);
      } catch (_) {
        // (It shows a page of somebody else's.)
        win.close();
        lent.note(w('windowFailed'));
        return;
      }
      own = { win: win, mark: mine };
      var began = Date.now();
      follow(mine, win, function (up) {
        if (up) {
          // The window has it all now.
          lent.hide(textOf(mine.draft));
          if (stuck()) lent.note(w(stuck())); // (picked, or begun, while it was starting: that stays here)
          mine.draft = null;
          changed();
          return;
        }
        own = null;
        if (up === null) {
          if (Date.now() - began < BLOCKED_MS) lent.note(w('windowBlocked'));
          return;
        }
        // (Unless another tab of the visitor's has begun it again since.)
        try { if (!win.__gs_window || win.__gs_window === mine) win.close(); } catch (_) { /* not ours any more */ }
        lent.note(w('windowFailed'));
      });
    }
    /** The window this page opened is gone: what was typed there and not sent is here again. */
    function takeBack() {
      if (!own || !own.mark.gone) return;
      var draft = own.mark.draft;
      own = null;
      if (draft && !lent.here().text) lent.draft(draft.cid, draft.text);
    }
    function isThere() { return there || !!own && !own.mark.gone && !own.win.closed && own.mark.state === 'ready'; }

    if (!mark) {
      ctx.menuItems.push(function () {
        var h = lent.here();
        // (`_loader`: a loader.js from before this one cannot start a window.)
        if (!ctx.config._loader || h.call || callElsewhere() || phone()) return null;
        var item = { id: 'window', order: 40, label: w(isThere() ? 'windowGo' : 'window'), icon: ICON, run: open };
        if (stuck()) { item.disabled = true; item.hint = w(stuck()); }
        return item;
      });
      changed(); // (this file may be the last to come)
      window.addEventListener('focus', takeBack);
    }

    // ═══ In the chat's own window ═══
    var root = mark && (mark.root || mark);
    var again = null;  // the start that takes this one's place: a reload
    var moved = false; // a newer window takes this one's place
    var escaped = false;
    var frame = window.frameElement;

    /** What was typed where this chat was begun goes on here. */
    function take(draft) { lent.draft(lent.here().cid, textOf(draft)); }
    /** The list is in: the page's conversation is this visitor's too, and the chat is on screen with what was typed. */
    function settle() {
      var h = lent.here();
      if (!h.loaded) { setTimeout(settle, ASK_MS); return; }
      if (mark.cid && h.cid !== mark.cid && !h.knows(mark.cid)) {
        mark.state = 'other';
        // The page closes it; the visitor may have left that page.
        setTimeout(function () { window.top.close(); }, 1000);
        return;
      }
      lent.show();
      if (mark.draft) take(mark.draft);
      mark.take = take;
      mark.state = 'ready';
    }
    /** The window's title is the chat's, with Core's count of new messages before it. */
    function retitle() { window.top.document.title = (COUNT.exec(document.title) || [''])[0] + heading(); }

    function keys(e) {
      if (e.key === 'Escape') {
        // It closes the panel of a page; a window is not lost to a stray key.
        escaped = true;
        setTimeout(function () { escaped = false; }, 0);
        return;
      }
      // By its letter, or by its place where the keyboard writes another script.
      var r = /^[a-z]$/i.test(e.key) ? /^r$/i.test(e.key) : e.code === 'KeyR';
      if (e.key !== 'F5' && !(r && (e.ctrlKey || e.metaKey) && !e.altKey)) return;
      e.preventDefault();
      reload();
    }
    /** The browser's own reload would leave this window empty: the chat begins again beside this one, which stays until that one stands. */
    function reload() {
      if (again || !frame) return;
      if (stuck()) { lent.note(w(stuck())); return; }
      var next = null;
      again = begin(null, root);
      function failed() {
        if (next && next.parentNode) next.parentNode.removeChild(next);
        again = null;
        frame.style.opacity = '';
        lent.note(w('windowStale'));
      }
      frame.style.opacity = '.6';
      try { next = seat(window.top, again, true); } catch (_) { failed(); return; }
      follow(again, window.top, function (up) {
        if (!up) { failed(); return; }
        window.top.removeEventListener('keydown', keys, true);
        next.style.visibility = '';
        next.contentWindow.focus();
        frame.parentNode.removeChild(frame); // (this page ends here)
      });
    }

    if (mark) {
      window.addEventListener('keydown', keys, true);
      window.top.addEventListener('keydown', keys, true);
      var shut = window.__gs_panel_close;
      window.__gs_panel_close = function () { if (!escaped && shut) shut(); };
      retitle();
      new MutationObserver(retitle).observe(document.querySelector('title'), { childList: true });
      settle();
    }

    // ═══ As this page goes, and comes back from the browser's memory ═══
    window.addEventListener('pagehide', function () {
      if (calling) say({ v: 1, t: 'call', on: false });
      // The window goes. (Of two chats in it, while it reloads, the one that stands says so.)
      if (mark && (mark === root || mark.state === 'ready') && !(again && again.state === 'ready')) {
        root.draft = typed();
        root.gone = true;
        if (!moved) say({ v: 1, t: 'win', s: 'closed' });
      }
      if (channel) channel.close();
      channel = null;
    });
    window.addEventListener('pageshow', function (e) {
      if (!e.persisted || channel) return;
      until = 0;
      there = false; // (it answers the hello)
      connect();
    });

    connect();
    if (mark) say({ v: 1, t: 'win', s: 'open' });

    return {
      tell: tell,
      chime: function (id, play) { setTimeout(function () { ring(id, play); }, SEEN_MS); },
      seen: function (id) { ring(id, function () { return true; }); },
      ring: call,
      quiet: function (id) {
        over = id;
        say({ v: 1, t: 'quiet', id: id });
        letGo();
      },
      callElsewhere: callElsewhere,
      there: isThere,
      language: function () {
        if (!mark) { changed(); return; }
        speak(document);
        speak(window.top.document);
        if (frame) frame.title = heading();
        retitle();
      },
    };
  }

  window.__gs_mod_window = { v: 1, accepts: accepts, create: create };
})();
