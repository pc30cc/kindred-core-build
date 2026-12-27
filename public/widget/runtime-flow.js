/**
 * Widget Module: a guided flow of the workspace's own (docs/visitor-widget/P3B.md §5).
 *
 * Loaded by Core (ModuleLoader name `flow`, `config.modules.flow`) only once a
 * visitor starts a flow, or comes back to one they had started. It draws what
 * the server says has been seen and what can be answered now, and reports what
 * is pressed; it reaches no network and no storage, and decides nothing about
 * where a step leads. The panel's preview runs this same file.
 *
 * Public API (window.__gs_mod_flow, v 1):
 *   create(options) -> { node, set, focus, placed, destroy }
 *     options  state      FlowState (shared/widgetFlows.ts)
 *              words      config.flows.words
 *              locale, dir   as config.language has them
 *              onAct(act)    a FlowAct without its form: { do: 'choose', choice },
 *                         { do: 'department', department_id }, { do: 'back' },
 *                         { do: 'restart' } or { do: 'human' }. Not called
 *                         while `busy`
 *              onArticle(slug)   shows a help article in the widget
 *              team       somebody is there now (below)
 *              onForm(host, block)   puts the form of a step (block.form) into
 *                         `host`, a kept element: Core mounts runtime-form.js
 *              ticket, onTicket()   the button of a step `ticket` and what it
 *                         opens; without its words there is no button
 *     node     the element to put in the page, kept for good
 *     set({ state?, busy?, notice?, words?, ticket?, locale?, dir?, team? }): `notice` is a key
 *              of the words or a sentence ('' clears it), announced politely. A new state
 *              moves the focus to the first step that is new in it (a message,
 *              then the question after it) only when the focus was in the module
 *     focus()  the current step; focus(true) the first that is new
 *     placed() after `node` was moved in the page: its cards go back to where
 *              they were scrolled to
 *
 * While `state.outcome` is 'offline' the leave-a-message form stands under it:
 * only the last answer and the hand-over text are drawn, with the ways back,
 * and the way to a person once `team` says somebody is there. A flow that
 * finished offers a new start and a person: `restart` is then Core's to begin.
 */
(function () {
  'use strict';

  var SHOWN = 6;

  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }
  /** The workspace's own words: they run in their own direction. */
  function own(tag, cls, text) {
    var node = make(tag, cls);
    node.appendChild(make('bdi', '', text)).dir = 'auto';
    return node;
  }
  function say(text, values) {
    return String(text || '').replace(/\{(\w+)\}/g, function (all, key) { return key in values ? values[key] : all; });
  }

  function create(options) {
    var o = options;
    var words = o.words || {};
    var state = o.state;
    var busy = false;
    var opened = false;
    var team = !!o.team;
    var fresh = 0; // the first step the last state brought
    var landing = null;
    var strip = null;
    var scrolled = 0; // how far the current cards were moved
    var node = make('section', 'gs-flow');
    var list = node.appendChild(make('div', 'gw-list'));
    var note = node.appendChild(make('p', 'gw-note'));
    var nav = node.appendChild(make('div', 'gw-nav'));
    var hint = node.appendChild(make('p', 'gw-note'));
    var host = make('div', 'gw-form');
    note.setAttribute('role', 'status');
    host.setAttribute('data-gs-form', 'flow');

    function live() { return state.status === 'active'; }
    function away() { return live() && state.outcome === 'offline'; }
    function done() { return !live() && state.outcome === 'finished'; }
    function act(what) { if (!busy && (live() || done())) o.onAct(what); }
    function way(key) {
      var b = button('gw-n', words[key], function () { act({ do: key }); });
      b.setAttribute('data-flow-do', key);
      return b;
    }
    function button(cls, label, press) {
      var b = own('button', cls, label);
      b.type = 'button';
      b.onclick = press;
      return b;
    }
    function choice(c, live) {
      var el;
      if (c.url) {
        el = own('a', 'gw-c gw-link', c.label);
        el.href = c.url;
        el.target = '_blank';
        el.rel = 'noopener noreferrer';
      } else {
        el = button('gw-c', c.label, function () { if (c.article) o.onArticle(c.article); else act({ do: 'choose', choice: c.id }); });
      }
      el.setAttribute('data-flow-choice', c.id);
      return el;
    }
    function choices(into, all, live) {
      // In a step that was passed only what leads out of the flow still works.
      if (!live) all = all.filter(function (c) { return c.url || c.article; });
      if (!all.length) return;
      var row = into.appendChild(make('div', 'gw-row'));
      all.forEach(function (c, i) {
        var el = row.appendChild(choice(c, live));
        if (live && !opened && all.length > SHOWN && i >= SHOWN) el.hidden = true;
      });
      if (!live || opened || all.length <= SHOWN) return;
      var more = row.appendChild(button('gw-c gw-more', say(words.more, { n: all.length }), function () {
        opened = true;
        draw();
        list.querySelectorAll('[data-flow-current] [data-flow-choice]')[SHOWN].focus();
      }));
      more.setAttribute('aria-expanded', 'false');
    }
    /** Previous and next, for cards that do not all fit. */
    function moves(el, cards) {
      var bar = el.appendChild(make('div', 'gw-row gw-moves'));
      var ends = ['previous', 'next'].map(function (key, i) {
        var b = bar.appendChild(button('gw-n', words[key], function () {
          if (b.getAttribute('aria-disabled') === 'true') return;
          var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          var by = (cards.firstChild.offsetWidth + 10) * (i ? 1 : -1) * (o.dir === 'rtl' ? -1 : 1);
          cards.scrollTo({ left: cards.scrollLeft + by, behavior: calm ? 'auto' : 'smooth' });
        }));
        b.setAttribute('data-flow-move', key);
        return b;
      });
      strip = {
        put: function () { cards.scrollLeft = scrolled; strip.look(); },
        look: function () {
          var room = cards.scrollWidth - cards.clientWidth;
          var at = Math.abs(cards.scrollLeft);
          bar.hidden = room < 2;
          // (Not `disabled`: the pressed one keeps the focus at the end.)
          ends[0].setAttribute('aria-disabled', String(at < 6));
          ends[1].setAttribute('aria-disabled', String(at > room - 6));
        },
      };
      cards.onscroll = function () { if (cards.isConnected) { scrolled = cards.scrollLeft; strip.look(); } };
      if (window.ResizeObserver) new ResizeObserver(strip.look).observe(cards);
      strip.look();
    }
    function block(b, live, i) {
      var el = make('div', 'gw-b');
      el.setAttribute('data-flow-step', b.step);
      el.setAttribute('role', 'group');
      el.tabIndex = -1;
      if (live) el.setAttribute('data-flow-current', '');
      if (b.text) {
        el.appendChild(own('p', 'gw-t', b.text)).id = 'gw-t' + i;
        el.setAttribute('aria-labelledby', 'gw-t' + i);
      } else el.setAttribute('aria-label', words.region || '');
      if (b.type === 'choices' && (live || b.style === 'buttons')) choices(el, b.choices, live);
      if (b.type === 'department' && live) {
        choices(el, b.departments, live);
        el.querySelectorAll('[data-flow-choice]').forEach(function (d) {
          d.onclick = function () { act({ do: 'department', department_id: d.getAttribute('data-flow-choice') }); };
        });
      }
      if (b.type === 'cards') {
        var cards = el.appendChild(make('ul', 'gw-cards'));
        cards.tabIndex = 0;
        cards.setAttribute('aria-label', b.text || words.region || '');
        b.cards.forEach(function (c, i) {
          var card = cards.appendChild(make('li', 'gw-card'));
          card.setAttribute('aria-label', say(words.card, { n: i + 1, total: b.cards.length }));
          if (c.image) { var img = card.appendChild(make('img')); img.src = c.image.src; img.alt = c.image.alt; img.loading = 'lazy'; img.onerror = img.remove; }
          card.appendChild(own('strong', 'gw-h', c.title));
          if (c.body) card.appendChild(own('p', 'gw-t', c.body));
          choices(card, c.actions, live);
        });
        if (live) moves(el, cards);
      }
      if (b.chosen) el.appendChild(own('p', 'gw-chosen', say(words.chosen, { choice: b.chosen })));
      if (b.sent) el.appendChild(make('p', 'gw-chosen', words.sent));
      if (b.type === 'form' && live && b.form) { el.appendChild(host); o.onForm(host, b); }
      if (b.type === 'ticket' && live && o.ticket) el.appendChild(make('div', 'gw-row')).appendChild(button('gw-c', o.ticket, o.onTicket)).setAttribute('data-flow-ticket', '');
      return el;
    }
    function draw() {
      var last = state.blocks.length - 1;
      var offline = away();
      var from = 0;
      if (offline) for (from = last; from > 0 && !state.blocks[from].chosen && !state.blocks[from].sent;) from--;
      list.textContent = '';
      strip = null;
      state.blocks.forEach(function (b, i) {
        if (i < from) return;
        var el = list.appendChild(block(b, i === last && live() && !offline && !b.chosen && !b.sent, i));
        if (i <= Math.max(fresh, from)) landing = el;
      });
      nav.textContent = '';
      [['back', live() && state.can_back], ['restart', done() || live() && (state.step > 0 || offline)], ['human', done() || live() && (!offline || team)]].forEach(function (x) {
        if (x[1]) nav.appendChild(way(x[0]));
      });
      hint.textContent = live() && !offline ? words.write || '' : '';
      if (strip) strip.put();
      node.setAttribute('aria-label', words.region || '');
      node.lang = o.locale || '';
      node.dir = o.dir || 'ltr';
    }
    function focus(first) {
      var at = first && landing || list.querySelector('[data-flow-current]') || list.lastChild;
      if (at) at.focus();
    }
    draw();
    return {
      node: node,
      focus: focus,
      set: function (next) {
        var held = node.contains(node.getRootNode().activeElement);
        if ('busy' in next) { busy = !!next.busy; node.setAttribute('aria-busy', String(busy)); }
        if ('notice' in next) note.textContent = next.notice ? words[next.notice] || next.notice : '';
        if (next.words) words = next.words;
        if (next.ticket) o.ticket = next.ticket;
        if (next.locale) o.locale = next.locale;
        if (next.dir) o.dir = next.dir;
        if (next.state) {
          if (next.state.step !== state.step) {
            opened = false;
            scrolled = 0;
            var now = next.state.blocks;
            for (fresh = 0; fresh < now.length - 1 && (state.blocks[fresh] || {}).step === now[fresh].step;) fresh++;
          }
          state = next.state;
        }
        if ('team' in next && !!next.team !== team) {
          team = !!next.team;
          var person = nav.querySelector('[data-flow-do="human"]');
          if (away()) { if (team) nav.appendChild(way('human')); else if (person) person.remove(); }
        }
        if (!next.state && !next.words && !next.dir) return;
        draw();
        if (held && next.state) focus(true);
      },
      placed: function () { if (strip) strip.put(); },
      destroy: function () { node.remove(); },
    };
  }

  window.__gs_mod_flow = { v: 1, create: create };
})();
