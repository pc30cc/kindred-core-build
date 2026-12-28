/**
 * Core's part for what a visitor can do with their chat
 * (docs/visitor-widget/P6.md §6, §7): the menu's items, End chat, the
 * printout, the rating's look, the other tabs.
 *
 * Loaded only where /config has controls, or tickets (an item of the menu)
 * (`config.modules['part-controls']`), with the files of the first open.
 * Core's seam for it (`corePart` in runtime.js) answers for it until it is in,
 * and for good where it is not. The parameters of create() are Core's own
 * variables, in the order Core gives them
 * (src/test/widget/runtimeParts.test.ts).
 */
(function () {
  'use strict';

  window['__gs_mod_part-controls'] = {
    v: 'bfaf',
    create: function (
      Util, lazyPart, plainAsset, systemRowText, Presentation, ctx, config, shell, t, say, panel, chatQ, msgInput, core,
      shellStore, chatStore, conversationsStore, identityStore, attachmentStore, uiPrefsStore, callSurfaceStore, notifyStore,
      chatUI, notify, renderBody, loadConversations, isPastChat, ownCid, convItems, convItem, liveConv, metaOf, localeTag,
      DRAFT_PENDING_KEY, setDraftFor, syncDraftFromInput, restoreDraftToInput, setPendingQuote, resetAttachment,
      finishRecording, hideThinkingIndicator
    ) {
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
    var draw = ctx.menuChanged || null; // who draws the menu (it may have come before this file)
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
    // (The visitor's own choice from an earlier visit is read in runtime.js: it holds before this file is in.)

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
      ctx.flows.closed(cid);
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
      core.readTo[cid] = Math.max(core.readTo[cid] || 0, at);
      delete core.readOwed[cid];
      delete core.listedAt[cid];
      if (core.convMeta[cid]) core.convMeta[cid].unreadReplies = 0;
      conversationsStore.set({ items: convItems().map(function (c) { return String(c.id) === cid ? Object.assign({}, c, { unreadCount: 0 }) : c; }) });
      var per = Object.assign({}, notifyStore.get().perConversation);
      if (!per[cid]) return;
      delete per[cid];
      notifyStore.set({ perConversation: per, totalUnread: Object.keys(per).reduce(function (sum, id) { return sum + per[id]; }, 0) });
    }
    function speaks() { return Object.assign({ dates: localeTag(true) }, chatUI.forms.speaks()); }
    Object.assign(ctx.tabs, createTabs({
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
          busy: callHere() || core.recordingActive || attachmentStore.get().status === 'uploading',
          holds: attachmentStore.get().status !== 'idle' || !!core.pendingQuote,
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
      show: function () { core.instance.setTab('chat'); },
      /** The window has it all now: the panel goes from the page, and the typed `text` it took along. */
      hide: function (text) {
        if (text && msgInput && msgInput.value === text) { msgInput.value = ''; syncDraftFromInput(); restoreDraftToInput(); }
        var has = ctx.tabs.here();
        if (has.busy || has.holds) return; // (begun, or picked, while the window was starting: it stays in sight)
        core.instance.close();
        if (shell && typeof shell.onOpenState === 'function') { try { shell.onOpenState(); } catch (_) { /* its own */ } }
      },
    }));
    /** The conversation in `s` has ended: it closes with its closed line, unless the server's list, newer than that, has it live again (reopened, with nothing written since). */
    function threadEnded(s) {
      var line = ctx.rating.last(s);
      var c = line && convItem(s.conversationId);
      return !!line && !(liveConv(c) && Date.parse(metaOf(c).updatedAt) > line.serverAt);
    }
    Object.assign(ctx.controls, createControls({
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
        return !!(msgInput && msgInput.value.trim()) || !!core.pendingQuote || core.recordingActive || attachmentStore.get().status !== 'idle' || ownAt(/^failed$/) || !!chatUI.forms.typed(panel);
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
    }));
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

    // This file came after the panel had opened: what that brings, now.
    if (shellStore.get().isOpen) { ctx.controls.wake(); ctx.tabs.wake(); }
    if (ctx.menuChanged) ctx.menuChanged();
    return { threadEnded: threadEnded };
    },
  };
})();
