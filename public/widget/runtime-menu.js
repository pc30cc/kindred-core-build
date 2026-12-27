/**
 * Widget Module: the chat's menu and what stands in it (docs/visitor-widget/P6.md §6).
 *
 * Loaded by Core (createControls, ModuleLoader name `menu`,
 * `config.modules.menu`) when the visitor first opens the panel, and only
 * while /config has `controls`. It draws the ⋯ of a template without a menu of
 * its own, offers the items End chat, print, language, sound, past chats and
 * transcript through `ctx.menuItems`, asks before an end or a mail, and draws
 * the rating's scale the workspace chose. It reaches no network and no
 * storage: Core lends it what does (createControls, lend()).
 *
 * Public API (window.__gs_mod_menu, v 1):
 *   create(lent) -> { refresh, close, language, note, transcript, scale }
 *     lent           docs/visitor-widget/P6.md §6.3
 *     refresh()      asks the providers again and redraws what changed
 *     close()        the menu and its question go; nothing is answered
 *     language()     another language: the words of lent.conf() are new
 *     note(text)     one line shown in the panel for a while, and read out
 *     transcript(opener)  asks whether the transcript goes to the masked address
 *     scale(vm)      the rating's buttons as HTML, for a renderer's card:
 *                    vm { rating, done, busy, names: [5 words] }; each button
 *                    keeps the hook data-csat-rate="1".."5"
 *
 * Hooks, the same as in a template with a menu of its own (t1, t2):
 * [data-chat-menu-toggle], [data-chat-menu], [data-chat-menu-action="<id>"];
 * the questions: [data-chat-sheet="end|transcript"] with [data-sheet-keep],
 * [data-sheet-go] and the status line [data-sheet-say]; the line of note():
 * [data-chat-note].
 */
(function () {
  'use strict';

  var uid = 0;
  /** An end that waits for the visitor's last message asks this often, a second apart. */
  var TRIES = 20;
  /** What was sent cannot be called back: for so long its question cannot be put away either (a request may never be answered). */
  var HELD_MS = 10000;
  var NOTE_MS = 6000;

  function p(d) { return '<path d="' + d + '"/>'; }
  function svg(inner, size, width) {
    return '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="' + width +
      '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
  }
  function icon(inner) { return svg(inner, 18, 1.8); }
  var MORE = svg(p('M5 12h.01M12 12h.01M19 12h.01'), 20, 3);
  var HISTORY = icon(p('M3.5 12a8.5 8.5 0 1 0 2.5-6L3.5 8.5M3.5 4v4.5H8M12 7.5V12l3 2'));
  var BELL = 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 20.5h4';
  var GLOBE = icon('<circle cx="12" cy="12" r="8.5"/>' + p('M3.5 12h17M12 3.5c2.4 2.5 3.6 5.3 3.6 8.5s-1.2 6-3.6 8.5c-2.4-2.5-3.6-5.3-3.6-8.5s1.2-6 3.6-8.5z'));
  var PRINTER = icon(p('M7 8.5V4h10v4.5M7 17H4.5a1 1 0 0 1-1-1v-6.5a1 1 0 0 1 1-1h15a1 1 0 0 1 1 1V16a1 1 0 0 1-1 1H17M7 14h10v6H7z'));
  var MAIL = icon('<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/>' + p('m4.5 7.5 7.5 5.5 7.5-5.5'));
  var END = icon(p('M6 4.5h12a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5h-5.5L8 20.5v-4H6A2.5 2.5 0 0 1 3.5 14V7A2.5 2.5 0 0 1 6 4.5zM9.8 8.3l4.4 4.4M14.2 8.3l-4.4 4.4'));
  // The rating's marks: a star, and the five faces, very bad to great.
  var STAR = svg(p('M12 3.6l2.5 5.1 5.6.8-4 3.9 1 5.6-5.1-2.6-5 2.6 1-5.6-4.1-3.9 5.6-.8z'), 28, 1.6);
  var FACE = '<circle cx="12" cy="12" r="8.5"/><path d="M9 10h.01M15 10h.01" stroke-width="2.6"/>';
  var MOUTHS = [
    p('M8.5 16.4c1-1.1 2.2-1.7 3.5-1.7s2.5.6 3.5 1.7'),
    p('M9 15.8c.9-.6 1.9-.9 3-.9s2.1.3 3 .9'),
    p('M9 15.2h6'),
    p('M9 14.3c.8.8 1.8 1.3 3 1.3s2.2-.5 3-1.3'),
    '<path d="M8.4 13.6c.9 1.7 2.1 2.6 3.6 2.6s2.7-.9 3.6-2.6z" fill="currentColor"/>',
  ];

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fill(text, vars) {
    text = String(text || '');
    for (var k in vars) text = text.split('{' + k + '}').join(vars[k]);
    return text;
  }
  function make(cls) {
    var node = document.createElement('div');
    node.className = 'gs-ctl ' + cls;
    return node;
  }
  function focusOn(el, scroll) { if (el) { try { el.focus({ preventScroll: !scroll }); } catch (_) {} } }
  function put(node, text) { if (node.textContent !== text) node.textContent = text; }

  function create(lent) {
    var ctx = lent.ctx;
    var panel = lent.panel;
    var header = lent.header;
    var root = panel.getRootNode();
    // Of a language switch that leaves no `controls` the words before it stay.
    var words = {};

    function conf() {
      var c = lent.conf() || {};
      if (c.words) words = c.words;
      return c;
    }
    function w(key, vars) { return fill(words[key], vars); }
    function active() { return root.activeElement; }
    function digits(n) {
      try { return new Intl.NumberFormat(lent.speaks().intl).format(n); } catch (_) { return String(n); }
    }
    /** What a provider says is another answer now: whoever draws the menu asks again. */
    function changed() { if (ctx.menuChanged) ctx.menuChanged(); else refresh(); }
    /** The chat's view: a template's colours are on it, and it covers the panel. */
    function view() { return (header && header.closest('.wy-view')) || panel; }
    function toThread() {
      var thread = view().querySelector('[data-chat-messages]');
      if (!thread) return;
      thread.tabIndex = -1;
      focusOn(thread);
    }

    // ═══ What this module offers (docs/visitor-widget/P6.md §6.1) ═══
    ctx.menuItems.push(function () {
      var c = conf();
      var th = lent.thread();
      var items = [];
      function add(id, order, label, glyph, run, more) {
        var item = { id: id, order: order, label: label, icon: glyph, run: run };
        for (var k in more) item[k] = more[k];
        items.push(item);
      }
      // A template with a menu of its own has the first two in it already.
      if (c.menu && !lent.own && !th.past) {
        var nav = ctx.convNav;
        if (nav && nav.pastCount() > 0) {
          var fresh = nav.pastUnread();
          add('history', 10, lent.t('wyPastConversations'), HISTORY, function () { nav.openHistory('chat'); }, { hint: fresh > 0 ? w('newReplies', { n: digits(fresh) }) : '' });
        }
        if (lent.sound.allowed) {
          var on = !!lent.sound.on();
          add('sound', 20, w('sound'), icon(p(BELL + (on ? '' : 'M4 4l16 16'))), function () { lent.sound.set(!lent.sound.on()); }, { checked: on });
        }
      }
      if (c.menu && ctx.language) {
        var lang = ctx.language;
        var now = lang.options.filter(function (o) { return o.id === lang.current; })[0];
        add('language', 30, lent.t('langTitle'), GLOBE, function () { lang.open(); }, { hint: now ? now.name : '' });
      }
      if (c.export && th.cid && th.any) {
        add('pdf', 70, w('pdf'), PRINTER, print, making ? { disabled: true, hint: w('pdfWait') } : {});
      }
      if (!lent.own && offer(th.cid)) {
        var kept = ctx.rating.of(th.cid);
        var tr = kept.tr || 'idle';
        add('transcript', 80, tr === 'sent' ? w('transcriptSent', { email: '\u2066' + kept.to + '\u2069' }) : w(tr === 'failed' || tr === 'no' ? 'transcriptFailed' : 'transcript'),
          MAIL, transcript, { disabled: /^(sending|sent|no)$/.test(tr) });
      }
      if (c.end && th.cid && !th.past && !th.ended && th.wrote) {
        add('end', 90, w('end'), END, askEnd, lent.calls() ? { danger: true, disabled: true, hint: w('endCall') } : { danger: true });
      }
      return items;
    });

    // ═══ The ⋯ and its list, where the template has none ═══
    var box = null;     // the button and its list: made once, in the page while there is something to offer
    var toggle, frame, list;
    var drawn = '';     // the list as it stands
    var isOpen = false;

    function row(it) {
      var sw = typeof it.checked === 'boolean';
      return '<button type="button" role="menuitem' + (sw ? 'checkbox" aria-checked="' + it.checked : '') + '" data-chat-menu-action="' + esc(it.id) + '" tabindex="-1"' +
        (it.disabled ? ' aria-disabled="true"' : '') + (it.danger ? ' data-danger' : '') + '>' + (it.icon || '') +
        '<span>' + esc(it.label) + (it.hint ? ' <small>' + esc(it.hint) + '</small>' : '') + '</span>' + (sw ? '<i class="gs-sw" aria-hidden="true"></i>' : '') + '</button>';
    }
    function rows() { return Array.prototype.slice.call(list.querySelectorAll('[data-chat-menu-action]')); }
    function idOf(el) { return el && el.getAttribute ? el.getAttribute('data-chat-menu-action') : null; }

    function build() {
      box = make('gs-menu');
      box.innerHTML = '<button type="button" class="gs-menu-btn" data-chat-menu-toggle aria-haspopup="menu" aria-expanded="false">' + MORE + '</button>' +
        // The frame has the round corners, the list in it scrolls: one element
        // doing both, in the panel's own round corners, is drawn with black
        // ones (Chromium). What scrolls is a stop for Tab unless told not to be.
        '<div class="gs-menu-frame" role="menu" data-chat-menu hidden><div class="gs-menu-list" tabindex="-1"></div></div>';
      toggle = box.firstChild;
      frame = box.lastChild;
      list = frame.firstChild;
      // The press takes no focus from the open list: that would close it
      // before the click (Safari gives a pressed button no focus of its own).
      box.addEventListener('mousedown', function (ev) { if (isOpen) ev.preventDefault(); });
      box.addEventListener('click', press);
      // Arrows move through the items (from the ⋯ too), Home and End to the ends.
      box.addEventListener('keydown', function (ev) {
        var k = ev.key;
        if (!isOpen || (k !== 'ArrowDown' && k !== 'ArrowUp' && k !== 'Home' && k !== 'End')) return;
        var all = rows();
        var n = all.length;
        var i = all.indexOf(active());
        var up = k === 'ArrowUp' || k === 'End';
        ev.preventDefault();
        focusOn(all[k === 'Home' ? 0 : k === 'End' ? n - 1 : i < 0 ? (up ? n - 1 : 0) : (i + (up ? n - 1 : 1)) % n], true);
      });
      // Tab (or anything else) taking the focus out of it closes it.
      box.addEventListener('focusout', function () {
        setTimeout(function () { if (isOpen && !box.contains(active())) setOpen(false); }, 0);
      });
      label();
    }
    function label() {
      toggle.setAttribute('aria-label', w('more'));
      frame.setAttribute('aria-label', w('more'));
    }
    function setOpen(on, focusIt) {
      if (on === isOpen) return;
      isOpen = on;
      if (on) draw();
      if (isOpen !== on) return; // (nothing is offered any more)
      frame.hidden = !on;
      toggle.setAttribute('aria-expanded', String(on));
      if (on) fit();
      if (focusIt) focusOn(on ? rows()[0] : toggle);
    }
    /** A list longer than the panel has room for scrolls in its frame. */
    function fit() {
      list.style.maxHeight = '';
      var room = Math.floor(panel.getBoundingClientRect().bottom - list.getBoundingClientRect().top) - 20;
      if (room > 0 && list.offsetHeight > room) list.style.maxHeight = room + 'px';
    }
    function press(ev) {
      var t = ev.target && ev.target.closest ? ev.target : null;
      if (!t) return;
      if (t.closest('[data-chat-menu-toggle]')) { setOpen(!isOpen, true); return; }
      var el = t.closest('[data-chat-menu-action]');
      if (!el || el.getAttribute('aria-disabled') === 'true') return;
      var id = idOf(el);
      // Run by its id, inside this press; one that nobody offers any more does nothing, and goes.
      var item = ctx.menuNow().filter(function (it) { return it.id === id && !it.disabled; })[0];
      if (item) {
        // On or off is seen where it stands: the list stays.
        if (typeof item.checked !== 'boolean') setOpen(false, true);
        item.run(toggle);
      }
      refresh();
    }
    function draw() {
      var html = ctx.menuNow().map(row).join('');
      if (!html) {
        if (!box || !box.parentNode) return;
        var had = box.contains(active());
        isOpen = false;
        frame.hidden = true;
        toggle.setAttribute('aria-expanded', 'false');
        header.removeChild(box);
        if (had) toThread();
        return;
      }
      if (!box) build();
      if (html !== drawn) {
        // The list is written whole: what had the focus in it gets it back; an item gone, the ⋯.
        var at = active();
        var id = list.contains(at) ? idOf(at) : null;
        drawn = html;
        list.innerHTML = html;
        if (isOpen) fit();
        if (id) focusOn(rows().filter(function (el) { return idOf(el) === id; })[0] || toggle, true);
      }
      // After the title, before what only a screen reader has (and the panel's own close, over the header's end).
      if (box.parentNode !== header) header.insertBefore(box, header.querySelector('[data-presence]'));
    }
    function refresh() {
      if (sheet && sheet.kind === 'end' && !ending && lent.thread().ended) shut(true); // (somebody else ended it)
      if (lent.own || !header) return;
      draw();
      // What the server says of this chat's transcript comes with its
      // rating's answer: asked for once the chat is on screen.
      Promise.resolve().then(function () {
        var cid = conf().transcript && header.isConnected ? lent.thread().cid : null;
        if (cid) ctx.rating.ask(cid);
      });
    }
    if (!lent.own && header) {
      ctx.menuChanged = refresh;
      ctx.rating.seen = refresh;
    }

    // ═══ A question over the thread ═══
    // { kind, node, opener, act, keep, go, text, say, timer, left,
    //   held (0: both buttons work, 1: only the safe one, 2: none) }
    var sheet = null;

    /** `text` is HTML; the safe answer has the focus, the other one does `act(sheet)`. */
    function ask(kind, opener, title, text, safe, go, act) {
      close();
      var id = 'gs-ctl-' + (++uid);
      var node = make('gs-over');
      node.innerHTML = '<div class="gs-sheet" tabindex="-1" role="' + (kind === 'end' ? 'alertdialog' : 'dialog') + '" aria-modal="true" data-chat-sheet="' + kind + '" aria-labelledby="' + id + '-t" aria-describedby="' + id + '-d">' +
        '<h3 id="' + id + '-t">' + esc(title) + '</h3><div id="' + id + '-d">' + text + '</div>' +
        '<p data-sheet-say role="status" aria-live="polite"></p>' +
        '<div class="gs-sheet-b"><button type="button" data-sheet-keep>' + esc(safe) + '</button>' +
        '<button type="button" data-sheet-go' + (kind === 'end' ? ' data-danger' : '') + '>' + esc(go) + '</button></div></div>';
      sheet = {
        kind: kind, node: node, opener: opener, act: act, timer: 0, left: 0, held: 0,
        keep: node.querySelector('[data-sheet-keep]'), go: node.querySelector('[data-sheet-go]'),
        text: node.querySelector('h3 + div'), say: node.querySelector('[data-sheet-say]'),
      };
      node.addEventListener('click', function (ev) {
        var s = sheet;
        if (!s || s.node !== node) return;
        if (s.keep.contains(ev.target) || ev.target === node) keep();
        else if (s.go.contains(ev.target) && !s.held) s.act(s);
      });
      view().appendChild(node);
      focusOn(sheet.keep);
    }
    function keep() { if (sheet.held < 2) shut(true); }
    /** The question goes; with `back` the focus to what asked it, or to the thread when that is gone. */
    function shut(back) {
      var s = sheet;
      if (!s) return;
      sheet = null;
      clearTimeout(s.timer);
      if (s.node.parentNode) s.node.parentNode.removeChild(s.node);
      if (!back) return;
      focusOn(s.opener);
      if (!panel.contains(active())) toThread();
    }
    function hold(s, held) {
      clearTimeout(s.timer);
      s.held = held;
      s.keep.setAttribute('aria-disabled', String(held > 1));
      s.go.setAttribute('aria-disabled', String(held > 0));
      s.go.setAttribute('aria-busy', String(held > 1));
      if (held > 1) s.timer = setTimeout(function () { hold(s, 1); }, HELD_MS);
    }
    /** Nothing is left to send: the safe button closes, and has the focus. */
    function settle(s) {
      hold(s, 0);
      s.go.hidden = true;
      s.keep.textContent = lent.t('close');
      focusOn(s.keep);
    }
    panel.addEventListener('keydown', function (ev) {
      var s = sheet;
      if (s ? ev.target.closest('[data-call-host]') : !isOpen) return; // (a call over it has its own keys)
      var tab = s && ev.key === 'Tab';
      if (!tab && ev.key !== 'Escape') return;
      // Before the panel's own Escape (it closes the widget) and Tab (on a phone it goes round the whole panel).
      ev.preventDefault();
      ev.stopPropagation();
      if (tab) focusOn(active() === s.keep && !s.go.hidden ? s.go : s.keep);
      else if (s) keep();
      else setOpen(false, true);
    }, true);
    panel.addEventListener('click', function (ev) {
      if (isOpen && !box.contains(ev.target)) setOpen(false);
      // The line would lie over the list, in a template's own menu too.
      if (line && ev.target.closest('[data-chat-menu-toggle]')) note('');
    }, true);

    // ═══ End chat ═══
    var ending = false; // Core has a request of this under way
    function askEnd(opener) {
      ask('end', opener, w('endTitle'), '<p>' + esc(w('endText')) + '</p>' + (lent.unsaved() ? '<p data-sheet-unsent>' + esc(w('endUnsent')) + '</p>' : ''),
        w('endStay'), w('end'), function (s) { s.left = TRIES; end(); });
    }
    function end() {
      if (!ending) {
        ending = true;
        if (lent.thread().cid) lent.end(ended); else ended('failed');
      }
      // (An answer that came at once has said what there is to say.)
      if (ending) { hold(sheet, 2); put(sheet.say, w('endBusy')); }
    }
    /** What became of it, said in the question open now, if there is one: the visitor may have closed the panel meanwhile. */
    function ended(what) {
      var s = sheet && sheet.kind === 'end' ? sheet : null;
      ending = false;
      if (what === 'closed') {
        if (s) { shut(); toThread(); }
        lent.say(w('endDone'));
        return;
      }
      if (!s) { note(w(what === 'call' ? 'endCall' : 'endFailed')); return; }
      if (what === 'busy' && s.left > 0) {
        s.left -= 1;
        hold(s, 1);
        put(s.say, w('endSending'));
        s.timer = setTimeout(end, 1000);
        return;
      }
      hold(s, 0);
      put(s.say, w(what === 'call' ? 'endCall' : 'endFailed'));
    }

    // ═══ The printout ═══
    var making = false;
    function print() {
      if (making) return;
      making = true;
      note(w('pdfWait'));
      lent.print(function (what) {
        making = false;
        note(what === 'shown' ? '' : w('pdfFailed'));
        changed();
      });
      changed();
    }

    // ═══ The transcript by email ═══
    /** What the server offers for this conversation, or null; kept with its rating's answer once it was asked for. */
    function offer(cid) {
      var kept = conf().transcript && cid ? ctx.rating.of(cid) : null;
      var got = kept && kept.srv && kept.srv.transcript;
      return got && got.available && got.to || kept && kept.tr && kept.tr !== 'idle' ? got || {} : null;
    }
    /** A sentence with the address in it, as HTML: it is an isolated left-to-right run (the server's masked one). */
    function mailed(key, to) {
      var parts = w(key).split('{email}');
      return esc(parts[0]) + '<b dir="ltr">' + esc(to) + '</b>' + esc(parts[1]);
    }
    function transcript(opener) {
      var cid = lent.thread().cid;
      var kept = cid && offer(cid) ? ctx.rating.of(cid) : null;
      if (!kept || !kept.srv || !kept.srv.transcript || !kept.srv.transcript.to || /^(sending|sent|no)$/.test(kept.tr || '')) return;
      ask('transcript', opener, w('transcript'), '<p>' + mailed('transcriptAsk', kept.srv.transcript.to) + '</p>', w('cancel'), w('transcriptSend'), function (s) {
        var to = kept.srv.transcript;
        var zone = null;
        try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (_) {}
        kept.tr = 'sending';
        hold(s, 2);
        put(s.say, '');
        // The address the visitor said yes to, not the one it may have become since.
        ctx.rating.call(cid, 'transcript', { confirm: to.confirm || '', locale: ctx.locale, tz: zone }, function (status, j) {
          var said;
          if (status === 409 && j.error === 'recipient_changed' && j.to) {
            kept.tr = 'idle';
            kept.srv.transcript = { available: true, to: String(j.to), confirm: j.confirm };
            said = mailed('transcriptChanged', j.to);
          } else if (status === 200) {
            kept.tr = 'sent';
            kept.to = String(j.to || to.to);
            said = mailed('transcriptSent', kept.to);
          } else {
            // A try later can work (the network, the mail provider, the pace);
            // the limits, a missing address or a switched-off part cannot.
            kept.tr = !status || status >= 500 && status !== 503 || status === 429 && j.error !== 'limit_reached' && j.error !== 'workspace_limit' ? 'failed' : 'no';
            said = esc(w('transcriptFailed'));
          }
          if (sheet === s) {
            s.say.innerHTML = said;
            if (kept.tr === 'failed') hold(s, 0);
            else if (kept.tr === 'idle') { s.text.hidden = true; hold(s, 0); focusOn(s.keep); }
            else { s.text.hidden = true; settle(s); }
          } else if (kept.tr !== 'idle') note(w(kept.tr === 'sent' ? 'transcriptSent' : 'transcriptFailed', { email: '\u2066' + kept.to + '\u2069' }));
          ctx.rating.show(cid);
        });
        ctx.rating.show(cid);
      });
    }

    // ═══ One line, for what happens outside the thread ═══
    var line = null;
    var lineTimer = 0;
    function note(text) {
      clearTimeout(lineTimer);
      if (line && line.parentNode) line.parentNode.removeChild(line);
      line = null;
      if (!text) return;
      line = make('gs-note');
      line.setAttribute('data-chat-note', '');
      line.textContent = text;
      // Under the chat's header, however tall it is; else where one ends.
      var bar = header && header.isConnected ? header.getBoundingClientRect() : null;
      if (bar && bar.height) line.style.top = Math.round(bar.bottom - panel.getBoundingClientRect().top) + 8 + 'px';
      panel.appendChild(line);
      lent.say(text);
      lineTimer = setTimeout(function () { note(''); }, NOTE_MS);
    }

    // ═══ The rating's look ═══
    function scale(vm) {
      var look = conf().rating;
      var html = '';
      if (vm.done && !vm.rating) return '';
      for (var i = 1; i <= 5; i++) {
        var mark = look === 'numbers' ? '<b>' + digits(i) + '</b>' : look === 'faces' ? svg(FACE + MOUTHS[i - 1], 28, 1.6) : STAR;
        // Rated, it is the answer given and nothing to press.
        html += vm.done ? '<i' + ((look === 'stars' ? i <= vm.rating : i === vm.rating) ? ' class="on"' : '') + '>' + mark + '</i>'
          : '<button type="button" data-csat-rate="' + i + '" aria-pressed="' + (i === vm.rating) + '"' + (vm.busy ? ' disabled' : '') +
            ' aria-label="' + esc(look === 'numbers' ? w('scaleItem', { n: digits(i), name: vm.names[i - 1] }) : vm.names[i - 1]) + '">' + mark + '</button>';
      }
      // Of a number nobody knows by itself which end is the good one.
      if (look === 'numbers' && !vm.done) html += '<p aria-hidden="true"><span>' + esc(vm.names[0]) + '</span><span>' + esc(vm.names[4]) + '</span></p>';
      return '<div class="gs-ctl gs-rate" data-rate-style="' + esc(look) + '"' + (vm.done ? ' aria-hidden="true"' : ' role="group"') + '>' + html + '</div>';
    }

    function close() {
      if (isOpen) setOpen(false);
      shut();
    }
    conf();
    return {
      refresh: refresh,
      close: close,
      language: function () {
        close();
        note('');
        conf();
        if (box) label();
        refresh();
      },
      note: note,
      transcript: transcript,
      scale: scale,
    };
  }

  window.__gs_mod_menu = { v: 1, create: create };
})();
