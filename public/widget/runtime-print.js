/**
 * Widget Module: the visitor's conversation as a document for the browser's
 * own print window (docs/visitor-widget/P6.md §8).
 *
 * Loaded by Core (createControls, ModuleLoader name `print`,
 * `config.modules.print`) when the visitor asks for it, never before. The
 * rows come from the server, which leaves out everything the visitor does not
 * see; every text goes in as text. It reaches no network and no storage.
 *
 * The document stands in a hidden frame of this page, with an address of its
 * own (about:srcdoc) for the browsers that print a document's address at a
 * sheet's foot; Chromium prints the page's there, which runtime-print.css
 * leaves no room. Nothing is said or sent when the visitor cancels.
 *
 * Public API (window.__gs_mod_print, v 1):
 *   create(paper) -> { print }
 *     paper          { words, locale, dir, dates, name, you, ai, system(row), sheets }
 *                    (docs/visitor-widget/P6.md §8.2)
 *     print(chat, done)  chat: ChatExport (shared/widgetControls.ts);
 *                    done('shown') once the print window was asked for,
 *                    done('failed') when the document could not be made
 */
(function () {
  'use strict';

  /** The stylesheets and the faces may take so long; without them it is only plainer. */
  var READY_MS = 4000;
  /** The frame of a print window nobody answers goes after so long. */
  var KEEP_MS = 600000;
  /** A message of so many lines stays on one sheet; a longer one may go on on the next. */
  var LINES = 12;
  /** As wide as the text of an A4 sheet (runtime-print.css's margins), so a line breaks here where it does on paper. */
  var FRAME = 'display:block!important;visibility:hidden!important;position:fixed;top:0;left:-9999px;width:182mm;height:260mm;border:0';
  var DAY = { dateStyle: 'full' };
  var HOUR = { timeStyle: 'short' };
  var BOTH = { dateStyle: 'long', timeStyle: 'short' };

  /** The printout before this one, or the one on its way: { frame, timer }. */
  var last = null;
  function drop() {
    if (!last) return;
    var was = last;
    last = null;
    clearTimeout(was.timer);
    window.removeEventListener('pointerdown', drop, true);
    window.removeEventListener('keydown', drop, true);
    if (was.frame.parentNode) was.frame.parentNode.removeChild(was.frame);
  }

  /** `text` as a file can be called: nothing that cannot be seen or turns it round, nothing a path is made of. */
  function fileName(text) {
    var seen = Array.from(text).filter(function (c) {
      var n = c.charCodeAt(0);
      return !(n < 32 || (n > 126 && n < 160) || n === 0x061c || n === 0x200e || n === 0x200f || (n > 0x2029 && n < 0x202f) || (n > 0x2065 && n < 0x206a));
    });
    return seen.slice(0, 120).join('').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function create(paper) {
    var words = paper.words || {};

    function add(parent, tag, cls, text) {
      var node = parent.ownerDocument.createElement(tag);
      if (cls) node.className = cls;
      if (text) node.textContent = text;
      parent.appendChild(node);
      return node;
    }
    function moment(iso, how) {
      var at = new Date(iso);
      try { return new Intl.DateTimeFormat(paper.dates, how).format(at); } catch (_) { return at.toLocaleString(); }
    }
    /** A day's heading. (Intl's own Persian one is the wrong way round: «۱۴۰۵ آذر ۲۹, یکشنبه».) */
    function dayOf(iso) {
      return paper.locale === 'fa' ? moment(iso, { weekday: 'long' }) + ' ' + moment(iso, { dateStyle: 'long' }) : moment(iso, DAY);
    }
    function time(parent, iso, how) {
      add(parent, 'time', '', moment(iso, how)).setAttribute('datetime', iso);
    }
    /** One of our sentences, with what fill(line) adds in the place of its {slot}. */
    function sentence(parent, tag, cls, key, slot, fill) {
      var line = add(parent, tag, cls);
      var parts = String(words[key] || '').split('{' + slot + '}');
      line.appendChild(document.createTextNode(parts[0]));
      if (parts.length > 1) fill(line);
      line.appendChild(document.createTextNode(parts[1] || ''));
    }
    /** A name or a number of its own direction. */
    function own(text) { return function (line) { add(line, 'bdi', '', text); }; }
    function number(n) {
      try { return new Intl.NumberFormat(paper.dates).format(n); } catch (_) { return String(n); }
    }

    function row(main, r) {
      if (r.who === 'system') {
        var says = paper.system(r);
        if (!says) return;
        var line = add(main, 'p', 'gs-doc-line');
        add(line, 'span', '', says);
        line.appendChild(document.createTextNode(' '));
        time(line, r.at, HOUR);
        return;
      }
      var box = add(main, 'section', 'gs-doc-row');
      box.setAttribute('data-who', r.who);
      var head = add(box, 'p', 'gs-doc-who');
      add(head, 'b', '', r.who === 'visitor' ? paper.you : r.name || (r.who === 'ai' ? paper.ai : words.docTeam)).dir = 'auto';
      head.appendChild(document.createTextNode(' '));
      time(head, r.at, HOUR);
      if (r.text) add(box, 'p', 'gs-doc-text', r.text).dir = 'auto';
      if (r.file) sentence(box, 'p', 'gs-doc-file', 'docFile', 'name', own(r.file));
    }

    function write(doc, chat) {
      var html = doc.documentElement;
      html.lang = paper.locale;
      html.dir = paper.dir;
      html.className = 'gs-doc';
      doc.title = fileName(String(words.docTitle || '').split('{name}').join(paper.name));
      var head = add(doc.body, 'header', 'gs-doc-head');
      sentence(head, 'h1', '', 'docTitle', 'name', own(paper.name));
      function when(key, iso) {
        if (iso) sentence(head, 'p', '', key, 'date', function (line) { time(line, iso, BOTH); });
      }
      when('docStarted', chat.started_at);
      when('docEnded', chat.ended_at);
      when('docPrinted', new Date().toISOString());
      if (chat.truncated) sentence(head, 'p', 'gs-doc-older', 'docOlder', 'n', own(number(chat.rows.length)));
      var main = add(doc.body, 'main', '');
      var day = '';
      chat.rows.forEach(function (r) {
        var now = dayOf(r.at);
        if (now !== day) add(main, 'h2', '', now);
        day = now;
        row(main, r);
      });
    }

    /** cb() once the stylesheets are in and the faces they ask for, or READY_MS later. */
    function dress(doc, cb) {
      var left = paper.sheets.length + 1;
      var timer = setTimeout(ready, READY_MS);
      function ready() {
        if (!cb) return;
        var fn = cb;
        cb = null;
        clearTimeout(timer);
        fn();
      }
      function one() {
        if (--left > 0) return;
        void doc.body.offsetHeight; // (laid out, it asks for its faces)
        if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(ready, ready); else ready();
      }
      paper.sheets.forEach(function (pair) {
        (function link(href, next) {
          var el = add(doc.head, 'link', '');
          el.rel = 'stylesheet';
          el.onload = one;
          el.onerror = function () {
            doc.head.removeChild(el);
            if (next && next !== href) link(next); else one();
          };
          el.href = href;
        })(pair[0], pair[1]);
      });
      one();
    }

    /** The browser's print window. Some take the file's name from the frame's title, some from the page's: both have it meanwhile. */
    function show(win) {
      var doc = win.document;
      Array.prototype.forEach.call(doc.querySelectorAll('.gs-doc-text'), function (text) {
        var line = parseFloat(win.getComputedStyle(text).lineHeight);
        if (text.offsetHeight / line > LINES + .5) text.parentNode.classList.add('gs-doc-long');
      });
      var pages = [document];
      try { if (window.top !== window && window.top.document) pages.push(window.top.document); } catch (_) { /* another site's */ }
      var were = pages.map(function (page) { return page.title; });
      win.addEventListener('afterprint', function () {
        // Safari says so while its window is still open: the frame goes once
        // the visitor is back at the page.
        window.addEventListener('pointerdown', drop, true);
        window.addEventListener('keydown', drop, true);
      });
      pages.forEach(function (page) { page.title = doc.title; });
      try { win.print(); } finally {
        // (Unless the page has given itself another one since.)
        pages.forEach(function (page, i) { if (page.title === doc.title) page.title = were[i]; });
      }
    }

    return {
      print: function (chat, done) {
        drop();
        var frame = document.createElement('iframe');
        var mine = last = { frame: frame, timer: setTimeout(failed, READY_MS) };
        function failed() {
          if (last === mine) drop();
          if (done) done('failed');
          done = null;
        }
        frame.setAttribute('data-gs-print', '');
        frame.setAttribute('aria-hidden', 'true');
        frame.tabIndex = -1;
        frame.style.cssText = FRAME;
        frame.onload = function () {
          frame.onload = null;
          clearTimeout(mine.timer);
          try {
            write(frame.contentDocument, chat);
            dress(frame.contentDocument, function () {
              if (last !== mine) { failed(); return; }
              mine.timer = setTimeout(drop, KEEP_MS);
              try { show(frame.contentWindow); } catch (_) { failed(); return; }
              done('shown');
            });
          } catch (_) { failed(); }
        };
        frame.srcdoc = '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>';
        document.body.appendChild(frame);
      },
    };
  }

  window.__gs_mod_print = { v: 1, create: create };
})();
