/**
 * Core's part for a visitor's tickets (docs/visitor-widget/P5.md §7.2).
 *
 * Loaded only where /config has tickets (`config.modules['part-tickets']`),
 * with the files of the first open. Core's seam for it (`corePart` in
 * runtime.js) answers for it until it is in, and for good where it is not. The
 * parameters of create() are Core's own variables, in the order Core gives
 * them (src/test/widget/runtimeParts.test.ts).
 */
(function () {
  'use strict';

  window['__gs_mod_part-tickets'] = {
    v: 'bcfa',
    create: function (
      Util, lazyPart, offlineMessageOf, Presentation, ctx, config, shadowRoot, t, chatEnabled, body, chatFrame, inputBar,
      msgInput, core, lang, flows, shellStore, chatStore, presenceStore, transport, identity, chatUI, renderBody, repaintChat,
      skeletonFor, switchTab, goCurrent, openConversation, loadConversations, threadWaits, isPastChat, deriveChatTabState,
      contextualNeedsPrechat, currentDraftKey, getDraftFor, setDraftFor, restoreDraftToInput, localeTag, isCoarsePointer
    ) {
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
        // (Its step's own button, or the menu's entry while one is under way in this thread.)
        var run = o.source === 'flow' || (o.source === 'chat' && !o.followUp) ? flows.run() : null, of = o.followUp && known[o.followUp];
        // What was typed in the chat and not sent goes along; with the ticket it leaves the composer (`moved`).
        var key = o.source === 'chat' && (o.followUp || currentDraftKey()), typed = key ? getDraftFor(key) : '';
        go({
          source: o.source || 'list', form: true, of: of ? of.ticket : null, said: o.said, typed: typed ? [key, typed] : null,
          department: (run && flows.department()) || ctx.departments.getSelectedId(), run: run, lead: o.lead,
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
        core.pastCid = of.conversation_id;
        openConversation(core.pastCid, { past: true });
      }
      /** What of it is on screen: the template's frame with the kept node in it, or a skeleton until the page has something to show. */
      function paint() {
        var el = host('page');
        painted = true;
        if (!page || (!page.ready() && !body.contains(el))) {
          core.paintedSkeleton = true;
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
          if (deriveChatTabState().name === core.ENTRY_FLOW_STATE.OFFLINE_CONTACT) { if (given) chatUI.fallbackValues(given); }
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
          core.pastCid = closed ? cid : null;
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
          if (opened.away && at) { from = core.chatFrom; at.land = true; switchTab('tickets'); }
          if (opened.run) flows.over(opened.run, 'ticket');
          core.pastCid = null;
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
         * the visitor has that thread before them. (True: seen to.)
         */
        ended: function (sent, ticket) {
          var cid = sent.conversationId, here = onScreen(cid);
          if (ticket) note([ticket]);
          if (here) unsent(cid, sent.clientMessageId); else addDraft(cid, sent.text);
          if (here && shellStore.get().isOpen && shellStore.get().activeTab === 'chat') open({ source: 'chat', followUp: cid, lead: function () { return word('closedHint'); } });
          return true;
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
          var after = lang.at(scroller);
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
          var alone = state === core.ENTRY_FLOW_STATE.OFFLINE_NOTICE;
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

    return createTickets();
    },
  };
})();
