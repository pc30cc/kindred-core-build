/**
 * Core's part for the call center's calls in the chat and a screen shown in a
 * call (docs/visitor-widget/P7.md §7): what places, feeds and asks for the two
 * lazy modules runtime-calls.js and runtime-share.js.
 *
 * Loaded only where /config has calls (`config.modules['part-calls']`), with
 * the files of the first open. Core's seam for it (`corePart` in runtime.js)
 * answers for it until it is in, and for good where it is not. The parameters
 * of create() are Core's own variables, in the order Core gives them
 * (src/test/widget/runtimeParts.test.ts).
 */
(function () {
  'use strict';

  window['__gs_mod_part-calls'] = {
    v: 'd04c',
    create: function (
      Util, lazyPart, ctx, config, shell, shellDiv, body, chatFrame, chatMessagesHost, chatQ, core, shellStore,
      callSurfaceStore, chatUI, renderBody, isPastChat, callHost, setCallMinimized, focusFirstInPanel,
      closePanelFromWithin
    ) {
    var callWords = {};
    /** How both speak now: the platform's words of `config.calls` (the last there were), and the widget's language. */
    function callSpeech() {
      callWords = (config.calls || {}).words || callWords;
      var says = chatUI.forms.speaks();
      return { words: callWords, locale: says.locale, dir: says.dir };
    }

    // Showing a screen, in the chat's menu.
    var SCREEN = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>';
    /**
     * What a call under way asks of its invitation's own routes (a shown
     * screen, runtime-share.js): a promise of { status, body }, status 0
     * without an answer in 15 s, never rejected. `last`: the page is going,
     * and the request must outlive it.
     */
    function askCallInvitation(invitationId, method, path, more, last) {
      var c = chatUI.callInvitationContext();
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
      var load = lazyPart(ctx, 'share', 'data-gs-call-style', function () { return (config.calls || {}).shareStyleUrl; });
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
              return askCallInvitation(whose, method, '/screen-share' + path, body, last || leaving);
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
          id: 'share', order: 65, label: callWords[shows ? 'stop' : 'share'], icon: SCREEN,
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

    // ─── The call center's calls in the chat (`config.calls.actions`, docs/visitor-widget/P7.md §7.2, §7.4) ───
    // The lazy runtime-calls.js is a bridge to the call widget of this very
    // page: Core never puts one there. It places the module's row, lends the
    // chat's menu its entries, lets "book a time" without a page ask for a
    // callback through it, and holds both widgets to one call at a time.
    function createCallActions() {
      var load = lazyPart(ctx, 'calls', 'data-gs-call-style', function () { return (config.calls || {}).styleUrl; });
      var ui = null;
      var seen = false; // the panel is open

      /** A call of the chat is open on this page, or being joined. */
      function chatCall() {
        return shellDiv.isConnected && (/^(connecting|connected|reconnecting)$/.test(callSurfaceStore.get().phase) || chatUI.joining());
      }
      /** That call to the front, and the keyboard with it. */
      function showChatCall() {
        if (!shellStore.get().isOpen) {
          core.instance.open(true);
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
      function follow() {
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
      }
      shellStore.subscribe(follow);
      follow(); // (this file may come once the panel is open)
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

    var share = config.calls.share ? createCallShare() : silent('warm ready begin sync watch language');
    var actions = config.calls.actions ? createCallActions() : silent('busy run place language');
    /** One of the two that is off: it answers nothing. */
    function silent(names) {
      var none = { offers: function () { return {}; } };
      names.split(' ').forEach(function (name) { none[name] = function () {}; });
      return none;
    }
    return {
      warm: share.warm,
      ready: share.ready,
      begin: share.begin,
      sync: share.sync,
      watch: share.watch,
      offers: actions.offers,
      busy: actions.busy,
      run: actions.run,
      place: actions.place,
      language: function () { actions.language(); share.language(); },
    };
    },
  };
})();
