/**
 * Widget Module: the visitor's language selector.
 *
 * Loaded by Core (ModuleLoader name `lang`, `config.modules.lang`) only while
 * the visitor has something to choose (`config.language.options`: two
 * languages or more, the workspace on "Automatic"), once the home screen is
 * drawn in an open panel or something else asks for the list. It draws the
 * button and its list and says what was picked; it reaches no network and no
 * storage. Core asks the server for the language and redraws the widget
 * (docs/visitor-widget/P2A.md §7).
 *
 * Public API (window.__gs_mod_lang, v 1):
 *   create({ options, current, words, onPick, onToggle }) -> { node, open, close, set }
 *     options    [{ id, name, dir }], config.language.options
 *     current    the id the widget speaks
 *     words      { title, change, failed }, in that language
 *     onPick(id) another language was picked
 *     onToggle(open)  the list opened or closed (optional)
 *     node       the element to put in the page (`.gs-lang`), kept for good
 *     open()     opens the list and puts the focus on the current language
 *     close(focus)  closes it; with true the focus returns to the button
 *     set({ current?, words?, busy?, error? })  redraws: the language after a
 *                switch, one on its way, one that failed
 */
(function () {
  'use strict';

  var uid = 0;
  var ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3Z"/></svg>';

  function el(tag, cls) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (tag === 'button') node.type = 'button';
    return node;
  }

  function create(opts) {
    var state = { current: opts.current, words: opts.words || {}, busy: false, error: false };
    var isOpen = false;
    var id = 'gs-lang-' + (++uid);
    var node = el('div', 'gs-lang');
    var button = el('button', 'gs-lang-btn');
    var label = el('span');
    // The frame has the round corners, the list in it scrolls: one element
    // doing both, in the panel's own round corners, is drawn with black ones
    // (Chromium).
    var frame = el('div', 'gs-lang-frame');
    var list = el('ul', 'gs-lang-list');
    var note = el('p', 'gs-lang-note');
    button.innerHTML = ICON;
    button.appendChild(label);
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-controls', id);
    label.setAttribute('dir', 'auto');
    list.id = id;
    frame.hidden = true;
    frame.appendChild(list);
    list.setAttribute('role', 'listbox');
    note.setAttribute('role', 'alert');
    var items = opts.options.map(function (o) {
      var item = el('li');
      item.setAttribute('role', 'option');
      item.setAttribute('lang', o.id);
      item.setAttribute('dir', o.dir);
      item.setAttribute('data-lang', o.id);
      item.tabIndex = -1;
      item.textContent = o.name;
      list.appendChild(item);
      return item;
    });
    // The list stands over its button, so it opens upwards at the end of home.
    node.appendChild(note);
    node.appendChild(frame);
    node.appendChild(button);

    function draw() {
      var now = opts.options.filter(function (o) { return o.id === state.current; })[0];
      label.textContent = now ? now.name : '';
      if (now) label.setAttribute('lang', now.id);
      button.setAttribute('aria-label', (state.words.change || '') + (now ? ': ' + now.name : ''));
      button.setAttribute('aria-expanded', String(isOpen));
      button.setAttribute('aria-busy', String(!!state.busy));
      list.setAttribute('aria-label', state.words.title || '');
      items.forEach(function (item) { item.setAttribute('aria-selected', String(item.getAttribute('data-lang') === state.current)); });
      note.textContent = state.error ? state.words.failed || '' : '';
    }
    function open() {
      if (state.busy) return;
      var was = isOpen;
      isOpen = true;
      frame.hidden = false;
      draw();
      if (!was && opts.onToggle) opts.onToggle(true);
      // Above its button, in the room home has there (nothing scrolls to what
      // is above the first line); below it when that is too little for a list.
      var home = node.parentNode;
      var room = home ? Math.floor(node.getBoundingClientRect().top - home.getBoundingClientRect().top + home.scrollTop) : 240;
      frame.classList.toggle('gs-lang-below', room < 150);
      list.style.maxHeight = room < 150 || room > 240 ? '' : room - 14 + 'px';
      // Whole, where home scrolls under a header of its own.
      if (frame.scrollIntoView) frame.scrollIntoView({ block: 'nearest' });
      focusAt(Math.max(0, items.findIndex(function (item) { return item.getAttribute('data-lang') === state.current; })));
    }
    function close(focus) {
      var was = isOpen;
      isOpen = false;
      frame.hidden = true;
      draw();
      if (focus) button.focus();
      if (was && opts.onToggle) opts.onToggle(false);
    }
    function focusAt(i) { items[(i + items.length) % items.length].focus(); }
    function pick(item) {
      var to = item.getAttribute('data-lang');
      close(true);
      if (to !== state.current && !state.busy) opts.onPick(to);
    }

    // The press takes no focus from the open list: it would close it (focusout)
    // before the click, which then opened it again (Safari gives a pressed
    // button no focus of its own).
    button.addEventListener('mousedown', function (ev) { if (isOpen) ev.preventDefault(); });
    button.addEventListener('click', function () { if (isOpen) close(true); else open(); });
    list.addEventListener('click', function (ev) {
      var item = ev.target && ev.target.closest && ev.target.closest('[data-lang]');
      if (item) pick(item);
    });
    list.addEventListener('keydown', function (ev) {
      var at = items.indexOf(ev.target);
      if (at < 0) return;
      if (ev.key === 'ArrowDown') focusAt(at + 1);
      else if (ev.key === 'ArrowUp') focusAt(at - 1);
      else if (ev.key === 'Home') focusAt(0);
      else if (ev.key === 'End') focusAt(items.length - 1);
      else if (ev.key === 'Enter' || ev.key === ' ') pick(items[at]);
      // Escape closes the list, not the panel under it.
      else if (ev.key === 'Escape') { close(true); ev.stopPropagation(); }
      else return;
      ev.preventDefault();
    });
    node.addEventListener('focusout', function (ev) {
      if (isOpen && !node.contains(ev.relatedTarget)) close();
    });
    draw();
    return {
      node: node,
      open: open,
      close: close,
      set: function (next) {
        for (var k in next) state[k] = next[k];
        draw();
      },
    };
  }

  window.__gs_mod_lang = { v: 1, create: create };
})();
