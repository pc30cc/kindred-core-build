/**
 * Widget Module: the call center's own calls, offered inside the chat
 * (docs/visitor-widget/P7.md §7.2).
 *
 * Loaded by Core (ModuleLoader name `calls`, `config.modules.calls`) at the
 * panel's first open, only while the workspace turned it on (`config.calls
 * .actions`). It is a bridge to the call widget that is on this very page
 * (window.CallCenterWidget, of the same workspace, its bootstrap answered
 * `ok`): that widget's own server judged the plan, the owner's switch, the
 * team's presence and the site, and it makes the call. Without one there is
 * nothing here: this file never installs it, never asks a server, and keeps
 * nothing.
 *
 * Public API (window.__gs_mod_calls, v 1):
 *   create(options) -> { node, offers, items, run, busy, set, destroy }
 *     options  words        config.calls.words
 *              locale, dir  as config.language has them
 *              workspaceId  the chat's own
 *              chatCall()   true while a call of the chat is open on this page
 *              showChatCall()   brings that call to the front
 *              aside()      closes the chat's panel: the call widget's opens
 *              changed()    offers() or busy() says something else now
 *     node     the entries in the chat, <div data-gs-calls>, kept for good and
 *              hidden while there is nothing to offer
 *     offers() { voice, video, callback }: what a press would start right now
 *     items()  the same as entries of the chat's menu (ctx.menuItems)
 *     run(kind, departmentId?)   'voice' | 'video' | 'callback' | 'resume',
 *              inside the visitor's own click, nothing awaited before it
 *     busy()   a call of the call widget runs, or waits for an answer
 *     set({ words?, locale?, dir?, open? })   `open`: the chat's panel is on
 *              screen; the page is looked at then, and while what was begun
 *              in the call widget goes on
 *     destroy()   the call widget is left as it was found
 */
(function () {
  'use strict';

  var ORDER = { voice: 60, video: 61, callback: 62 };
  var KINDS = Object.keys(ORDER);
  // The call widget's own states (its runtime.js, STATES).
  var CALL = /^(loading|queue_waiting|in_call)$/;
  var WAITED = /^(queue_waiting|in_call)$/;
  var FORM = /^(pre_call|callback)_form$/;

  var HANDSET = '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.37 1.9.72 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.35 1.85.59 2.81.72A2 2 0 0 1 22 16.92z"/>';
  function icon(kind) {
    return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (kind === 'video' ? '<path d="m23 7-7 5 7 5z"/><rect x="1" y="5" width="15" height="14" rx="2"/>' : HANDSET) +
      (kind === 'callback' ? '<path d="M16 2v6h6M23 1l-7 7"/>' : '') + '</svg>';
  }

  function create(options) {
    var o = Object.assign({}, options);
    var words = o.words || {};
    var open = false;
    var timer = null;
    var held = null;      // the call widget whose calls begin through us, and what takes that back
    var release = [];
    var was = '';         // its state when last looked at
    var missed = false;   // a call that waited was not answered, and nothing was begun since
    var known = '';       // what changed() last told
    var drawn = '';       // what the row shows

    var node = document.createElement('div');
    node.className = 'gs-calls';
    node.setAttribute('data-gs-calls', '');
    node.setAttribute('role', 'group');
    node.hidden = true;
    var line = node.appendChild(document.createElement('p'));
    line.setAttribute('data-calls-say', '');
    line.setAttribute('role', 'status');

    // ─── The call widget of this page ───
    /** It, while it is this workspace's and its server let it run here; a page's own thing of that name is nothing. */
    function widget() {
      try {
        var c = window.CallCenterWidget;
        var b = c && c.root && c.bootstrap;
        return b && b.status === 'ok' && String(b.workspace_id) === String(o.workspaceId) && typeof c.startCall === 'function' ? c : null;
      } catch (_) { return null; }
    }
    /** Reads `ask(widget)`; `none` without one, or when it is not as we know it. */
    function read(ask, none) {
      var c = widget();
      try { return c ? ask(c) : none; } catch (_) { return none; }
    }
    function state() { return read(function (c) { return String(c.state); }, ''); }
    function busy() { return read(function (c) { return !!c.heldCall || CALL.test(c.state); }, false); }
    /** `away`: calls are taken here, by nobody right now. */
    function can() {
      var none = { voice: false, video: false, callback: false };
      if (busy() || o.chatCall() || o.elsewhere()) return none;
      return read(function (c) {
        var b = c.bootstrap;
        var caps = b.capabilities || {};
        var on = c.isOnline();
        return {
          voice: !!(on && caps.voice),
          video: !!(on && caps.video),
          callback: !!caps.callback && (on
            ? (b.callback_policy || {}).show_when_online !== false
            : ((b.config || {}).offline_behavior || 'show_callback') === 'show_callback'),
          away: !on && !!(caps.voice || caps.video),
        };
      }, none);
    }
    function offers() {
      var now = can();
      return { voice: now.voice, video: now.video, callback: now.callback };
    }

    // One call at a time: a call begun in the call widget itself, while the
    // chat has one, brings that one back instead (its panel lies over the
    // chat's). So does the form sent that was open before the chat's call
    // came, and it stays as it was filled in. The methods are the instance's
    // own only while this file is here.
    function hold(c) {
      if (c === held) return;
      letGo();
      if (!c) return;
      held = c;
      ['startCall', 'submitCall', 'takeCall'].forEach(function (name) { if (typeof c[name] === 'function') wrap(c, name); });
    }
    function wrap(c, name) {
      var real = c[name];
      var own = Object.prototype.hasOwnProperty.call(c, name);
      function mine() {
        if (o.chatCall()) {
          c.open = false;
          c.render();
          o.showChatCall();
          return;
        }
        missed = false;
        real.apply(c, arguments);
        look();
      }
      c[name] = mine;
      release.push(function () {
        if (c[name] !== mine) return;
        if (own) c[name] = real; else delete c[name];
      });
    }
    function letGo() {
      release.forEach(function (back) { try { back(); } catch (_) { /* the page's */ } });
      held = null;
      release = [];
    }

    // ─── What it does now ───
    function look() {
      try { hold(widget()); } catch (_) { /* it takes no method of ours: the server still allows one call */ }
      var now = state();
      if (now === 'error' && WAITED.test(was)) missed = true;
      else if (!now || now === 'ended' || (now !== was && CALL.test(now))) missed = false;
      was = now;
      draw();
      var next = JSON.stringify([offers(), busy()]);
      if (next !== known) {
        known = next;
        o.changed();
      }
      var due = open || missed || CALL.test(now) || FORM.test(now);
      if (due && !timer) timer = setInterval(look, 1000);
      if (!due && timer) { clearInterval(timer); timer = null; }
    }

    // ─── The row ───
    function draw() {
      var now = can();
      var here = busy();
      var does = o.chatCall() ? [] : here ? ['resume'] : KINDS.filter(function (kind) { return now[kind]; });
      var say = here || !does.length ? '' : missed ? 'missed' : now.away ? 'away' : '';
      var next = does + '|' + say;
      if (next === drawn) return;
      drawn = next;
      var at = node.getRootNode().activeElement;
      var had = at && node.contains(at) ? at.getAttribute('data-calls-do') : null;
      while (node.lastChild !== line) node.removeChild(node.lastChild);
      node.setAttribute('aria-label', words.region || '');
      node.setAttribute('dir', o.dir || 'ltr');
      if (o.locale) node.setAttribute('lang', o.locale);
      line.textContent = words[say] || '';
      does.forEach(function (kind) {
        var button = node.appendChild(document.createElement('button'));
        button.type = 'button';
        button.setAttribute('data-calls-do', kind);
        button.innerHTML = icon(kind) + '<span></span>';
        button.lastChild.textContent = words[kind] || '';
        button.addEventListener('click', function () { run(kind); });
      });
      node.hidden = !does.length;
      // The keyboard's place in the row stays in it.
      if (had) (node.querySelector('[data-calls-do="' + had + '"]') || node.querySelector('button') || node).focus();
    }

    // ─── A press ───
    /**
     * The keyboard follows into the call widget's panel, which shows once its
     * files are in: opened from here, it takes no focus by itself. Not when
     * the visitor has gone elsewhere meanwhile (on a phone the chat closes
     * with nothing to hold the focus: it is nowhere then).
     */
    function follow(c, from, left) {
      try {
        var panel = c.root.querySelector('[role="dialog"]');
        var at = document.activeElement;
        if (!panel || !c.open || (at && at !== from && at !== document.body)) return;
        if (!panel.hasAttribute('inert')) { panel.focus({ preventScroll: true }); return; }
      } catch (_) { return; }
      if (left) setTimeout(function () { follow(c, from, left - 1); }, 100);
    }
    function run(kind, departmentId) {
      if (o.chatCall()) { o.showChatCall(); return; }
      if (busy()) kind = 'resume';
      else if (o.elsewhere()) { look(); return; }
      var done = read(function (c) {
        c.open = true;
        if (kind === 'callback') {
          c.openCallback();
          var theirs = (c.bootstrap.departments || {}).callback || [];
          if (departmentId && theirs.some(function (d) { return d && String(d.id) === String(departmentId); })) c.formData.department_id = departmentId;
        } else if (kind === 'resume') {
          if (c.heldCall) c.takeCall();
        }
        c.render();
        if (kind === 'voice' || kind === 'video') c.startCall(kind);
        return c;
      }, null);
      look();
      if (!done) return;
      o.aside();
      follow(done, document.activeElement, 80);
    }

    return {
      node: node,
      offers: offers,
      items: function () {
        var now = can();
        return KINDS.filter(function (kind) { return now[kind]; }).map(function (kind) {
          return { id: kind, order: ORDER[kind], label: words[kind] || '', icon: icon(kind), run: function () { run(kind); } };
        });
      },
      run: run,
      busy: busy,
      set: function (next) {
        if (next.words) words = next.words;
        if (next.locale) o.locale = next.locale;
        if (next.dir) o.dir = next.dir;
        if (next.words || next.locale || next.dir) drawn = '';
        if (next.open != null) open = !!next.open;
        look();
      },
      destroy: function () {
        clearInterval(timer);
        letGo();
        if (node.parentNode) node.parentNode.removeChild(node);
      },
    };
  }

  window.__gs_mod_calls = { v: 1, create: create };
})();
