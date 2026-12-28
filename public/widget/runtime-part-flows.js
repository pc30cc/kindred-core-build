/**
 * Core's part for the guided flows (docs/visitor-widget/P3B.md §5.2).
 *
 * Loaded only where /config has flows (`config.modules['part-flows']`), with
 * the files of the first open. Core's seam for it (`corePart` in runtime.js)
 * answers for it until it is in, and for good where it is not. The parameters
 * of create() are Core's own variables, in the order Core gives them
 * (src/test/widget/runtimeParts.test.ts).
 */
(function () {
  'use strict';

  window['__gs_mod_part-flows'] = {
    v: '520c',
    create: function (
      Util, lazyPart, ConvEpoch, ctx, config, shadowRoot, t, say, chatEnabled, body, chatMessagesHost, core, shellStore,
      identityStore, chatStore, presenceStore, transport, identity, chatUI, kbUI, renderBody, switchTab, goCurrent, oneChat,
      isPastChat, startNewConversation, giveDepartment, contextualNeedsPrechat, clearSmartSurface, notifySmartInteractionChange,
      currentDraftKey, getDraftFor, setDraftFor, restoreDraftToInput
    ) {
    // ─── Guided flows (`config.flows`, docs/visitor-widget/P3B.md §5.2) ───
    // A topic, a contact card or a smart rule starts one by its id. The server
    // decides where every step leads; the lazy runtime-flow.js draws what it
    // answers into one node of Core's, <div data-gs-flow>, which every repaint
    // of the thread puts back: at its end, or above what was written since the
    // flow began. Nothing the visitor answers is kept in the browser, only
    // which run a reload asks for.
    function createFlows() {
      var forms = chatUI.forms;
      // The one on screen. at: 'wait' (the chat is on its way), 'gate' (a form
      // before any chat), 'load', 'on', 'line' (a sentence in its place).
      // cid/epoch: the conversation it stands in; from: how many messages were
      // there before it; past: it ended, and the thread goes on under it;
      // asks: the pre-chat form comes first; form: the leave-a-message form does.
      var flow = null;
      var load = lazyPart(ctx, 'flow', 'data-gs-flows', function () { return config.flows.styleUrl; });
      var reading = false; // an article opened from a step
      var host = document.createElement('div');
      host.setAttribute('data-gs-flow', '');
      // Reading or answering in it, the thread does not run to its end.
      host.addEventListener('focusin', chatUI.reading);
      var KEY = 'gs:flow:' + ctx.workspaceId;

      function word(key) { return ((config.flows || {}).words || {})[key] || ''; }
      function active() { return !!(flow && flow.state && flow.state.status === 'active'); }
      /** The conversation on screen is the one it stands in (a thread that begins or is adopted meanwhile takes it along). */
      function here() {
        if (!flow || flow.at === 'wait' || isPastChat()) return false;
        var cid = chatStore.get().conversationId || null;
        var epoch = ConvEpoch.get();
        if (epoch === flow.epoch) flow.cid = cid;
        else if (String(cid) === String(flow.cid)) flow.epoch = epoch;
        else return false;
        return true;
      }
      function leaves() { return here() && (!!flow.form || active() && flow.state.outcome === 'offline'); }
      function run() { return here() && active() ? flow.state.run_id : null; }
      /** Somebody is there for the visitor now, as far as the widget knows. */
      function team() {
        var p = presenceStore.get();
        return p.status === 'online' && p.liveChatEnabled !== false && ctx.__quotaFull !== true && !(config.availability || {}).quota_full;
      }
      presenceStore.subscribe(function () { if (flow && flow.ui) flow.ui.set({ team: team() }); });
      function keep(on) {
        try {
          if (on) window.sessionStorage.setItem(KEY, JSON.stringify({ run: flow.state.run_id, v: 1 }));
          else window.sessionStorage.removeItem(KEY);
        } catch (_) {}
      }
      function drop() {
        if (!flow) return;
        clearTimeout(flow.timer);
        clearTimeout(flow.again);
        forms.leave(flow.slot);
        if (flow.ui) flow.ui.destroy();
        if (host.parentNode) host.parentNode.removeChild(host);
        host.textContent = '';
        flow = null;
      }

      // ─── The server ───
      /** cb(status, json), 0 without an answer. One that may still pass is asked again after 1 and 3 seconds: every request is safe to repeat. */
      function call(method, path, body, cb) {
        var mine = flow;
        (function attempt(n) {
          var over = false;
          var timer = setTimeout(function () { end(0, {}); }, 15000);
          function end(status, j) {
            if (over) return;
            over = true;
            clearTimeout(timer);
            if (mine !== flow) return;
            if ((!status || status >= 500) && n < 2) { setTimeout(function () { if (mine === flow) attempt(n + 1); }, n ? 3000 : 1000); return; }
            cb(status, j || {});
          }
          var init = { method: method };
          if (body) {
            init.headers = { 'Content-Type': 'application/json' };
            init.body = JSON.stringify(Object.assign({ workspace_id: ctx.workspaceId, locale: forms.speaks().locale }, body));
          }
          ctx.fetchWith(ctx.apiBase + '/api/widget/flows/' + path, init).then(function (r) {
            return r.json().then(function (j) { end(r.status, j); }, function () { end(r.status, null); });
          }).catch(function () { end(0, {}); });
        })(0);
      }
      function readState(cb) {
        call('GET', 'current?workspace_id=' + encodeURIComponent(ctx.workspaceId) + '&locale=' + encodeURIComponent(forms.speaks().locale), null, cb);
      }
      // ─── What the visitor does ───
      function start(id) {
        if (!id || !chatEnabled || !config.flows || (config.flows.ids || []).indexOf(id) < 0) return false;
        if (here() && flow.id === id && flow.at !== 'line' && !(flow.state && !active())) {
          if (shellStore.get().activeTab !== 'chat') goCurrent({ noIntro: true });
          return true;
        }
        drop();
        // The surface that offered it has done its work.
        if (core.smartSurface) clearSmartSurface();
        var mine = flow = { id: id, sid: Util.uuid(), at: 'wait', land: true };
        function ready() {
          if (flow !== mine) return;
          stand('gate');
          flow.from = (chatStore.get().messages || []).length;
          switchTab('chat');
          notifySmartInteractionChange();
        }
        if (shellStore.get().activeTab === 'chat' && !isPastChat()) ready();
        else if (oneChat()) goCurrent({ noIntro: true, then: ready });
        else { startNewConversation(); ready(); }
        return true;
      }
      function stand(at) {
        flow.at = at;
        flow.cid = chatStore.get().conversationId || null;
        flow.epoch = core.noIntroEpoch = ConvEpoch.get();
      }
      function begin() {
        var mine = flow, mod = null, state = null;
        flow.at = 'load';
        function failed(key) { if (flow === mine && mine.at === 'load') line(key); }
        function both() { if (flow === mine && mine.at === 'load' && mod && state) { clearTimeout(mine.timer); draw(mod); take(state, ''); } }
        flow.timer = setTimeout(function () { failed('failed'); }, 8000);
        load(function (m) { mod = m; if (m) both(); else failed('failed'); });
        call('POST', 'start', { flow_id: flow.id, start_id: flow.sid }, function (status, j) {
          state = j.state;
          if (status === 200 && state) both(); else failed(status === 404 || status === 410 ? 'gone' : 'failed');
        });
      }
      function draw(mod) {
        flow.at = 'on';
        host.textContent = '';
        flow.make = function (state) {
          var spoken = forms.speaks();
          flow.ui = mod.create({
            state: state, words: config.flows.words, locale: spoken.locale, dir: spoken.dir, team: team(), ticket: ctx.tickets.word('create'),
            onAct: act, onArticle: article, onForm: askForm, onTicket: function () { ctx.tickets.open({ source: 'flow' }); },
          });
          host.appendChild(flow.ui.node);
        };
      }
      /** `state` is where the visitor stands now; `notice`: what to say of it (a key of the words). */
      function take(state, notice) {
        var was = flow.state;
        flow.state = state;
        flow.form = false;
        var on = active();
        var last = state.blocks[state.blocks.length - 1] || {};
        if (flow.slot && !(on && last.form && last.form.id === flow.slot.form.id && last.step === flow.slot.step)) { forms.leave(flow.slot); flow.slot = null; }
        // Ended with a conversation, the thread is what goes on.
        flow.past = !on && (state.outcome !== 'finished' || !!state.conversation_id);
        if (!on && state.outcome === 'human') notice = 'handed';
        keep(on);
        if (flow.ui) flow.ui.set({ state: state, busy: false, notice: notice }); else { flow.make(state); if (notice) flow.ui.set({ notice: notice }); }
        giveDepartment(state.department_id);
        if (state.conversation_id && (!was || was.step !== state.step || String(flow.cid) !== String(state.conversation_id))) join(state.conversation_id);
        renderBody();
        show();
        // What was pressed to start it is gone: its first step has the focus,
        // unless the visitor is writing something by now.
        if (flow.land) {
          var held = shadowRoot.activeElement;
          flow.land = false;
          if (host.isConnected && !(held && held.value)) flow.ui.focus(true);
        }
        notifySmartInteractionChange();
      }
      /** The conversation its answers are in, as after a message was sent: on screen, live, its rows read. */
      function join(cid) {
        var s = chatStore.get();
        transport.sent(true);
        if (String(s.conversationId) === String(cid)) { chatUI.loadConversationHistory(cid, renderBody); return; }
        if (s.conversationId) transport.unsubscribeConversation(s.conversationId);
        ConvEpoch.adopt(cid);
        flow.from = 0;
        chatStore.set({
          freshIntent: false, conversationId: cid, seenIds: {}, historyLoading: true,
          messages: s.conversationId ? [] : s.messages.filter(function (m) { return !m.introLocal; }),
        });
        flow.cid = cid;
        transport.subscribeConversation(cid);
        Util.activeHint(true);
        chatUI.loadConversationHistory(cid, function () {
          chatStore.set({ historyLoading: false });
          renderBody();
        });
      }
      function act(what) {
        if (!flow || flow.busy || flow.at !== 'on') return;
        var mine = flow, state = flow.state;
        // Finished, it is begun anew; a person is asked for as in the middle of it.
        if (!active() && what.do === 'restart') { if (!start(flow.id)) line('gone'); return; }
        // The leave-a-message form came for what they wrote, not for a step: back is where they wrote it.
        if (what.do === 'back' && flow.form && state.outcome !== 'offline') {
          flow.form = false;
          flow.ui.set({ state: state });
          if (flow.said && !getDraftFor(currentDraftKey())) setDraftFor(currentDraftKey(), flow.said);
          renderBody();
          restoreDraftToInput();
          show();
          return;
        }
        // Pressed again after a failure, it is the same act: the first try may have arrived.
        var same = JSON.stringify([state.step, what]);
        if (!flow.last || flow.last.same !== same) flow.last = { same: same, id: Util.uuid() };
        flow.busy = true;
        flow.ui.set({ busy: true, notice: '' });
        call('POST', 'runs/' + encodeURIComponent(state.run_id) + '/act', Object.assign({
          action_id: flow.last.id, step: state.step, node: state.node, conversation_id: here() ? flow.cid : null,
        }, what), function (status, j) {
          mine.busy = false;
          var slot = what.do === 'form' ? mine.slot : null;
          if (slot && !(status === 200 || j.error === 'flow_stale')) {
            if (forms.refused(slot, j)) { mine.ui.set({ busy: false }); return; }
            // (A form that asks nothing any more is gone from its slot: the server says where that leads.)
            if (j.error === 'form_changed') { mine.slot = null; readState(function (s2, j2) { if (j2.state) take(j2.state, ''); else line(s2 === 200 ? 'gone' : 'failed'); }); return; }
            if (slot.ui) slot.ui.set({ busy: false });
          }
          if (j.state && (status === 200 || status === 409 || (status === 410 && j.state.outcome !== 'replaced'))) {
            if (slot && j.state.node !== state.node) { forms.sent(slot); mine.slot = null; }
            take(j.state, status === 200 ? '' : 'moved');
            return;
          }
          if (status === 404 || status === 410) { line('gone'); return; }
          mine.ui.set({ busy: false, notice: status === 403 ? t('msgFailClosed') : 'failed' });
        });
      }
      /** The form of a step, drawn and checked by runtime-form.js as anywhere else; its answers are the act. */
      function askForm(el, block) {
        var mine = flow;
        flow.slot = forms.place('flow', null, null, {
          form: block.form, host: el, actions: { submit: 'send' },
          known: function () { return identityStore.get().contact || {}; },
          enter: function () {
            var slot = mine.slot;
            forms.ready(slot, function (complete) {
              if (!complete || flow !== mine || mine.busy) return;
              var given = forms.answers(slot);
              if (!given) return;
              delete given.id;
              delete given.locale;
              slot.ui.set({ busy: true, notice: '' });
              act(Object.assign({ do: 'form' }, given));
            });
          },
          drawn: function (slot) {
            if (flow !== mine) return;
            if (!slot.ui) mine.ui.set({ notice: 'failed' });
            if (chatUI.sticks()) show();
          },
        });
        if (flow.slot) flow.slot.step = block.step;
      }
      function article(slug) {
        switchTab('help');
        reading = true;
        if (kbUI.openArticle) kbUI.openArticle(slug);
      }
      shellStore.subscribe(function (s) { if (s.activeTab !== 'help') reading = false; });
      /** It cannot go on: said in its place, with the way that is left (the form under it, when that is up, is one itself). */
      function line(key) {
        clearTimeout(flow.timer);
        forms.leave(flow.slot);
        flow.slot = null;
        if (flow.ui) flow.ui.destroy();
        flow.ui = null;
        flow.state = null;
        flow.at = 'line';
        flow.says = key;
        flow.form = false;
        keep(false);
        host.innerHTML = '<div class="wy-empty" role="status"><p>' + Util.escapeHtml(word(key)) + '</p><button type="button" class="wy-btn wy-btn-outline">' +
          Util.escapeHtml(key === 'gone' ? word('human') : t('convRetry')) + '</button></div>';
        host.querySelector('button').addEventListener('click', function () {
          if (key === 'gone') { drop(); ctx.startWith(word('human')); return; }
          host.textContent = '';
          flow.at = 'gate';
          renderBody();
        });
        renderBody();
        show();
        say(word(key));
        notifySmartInteractionChange();
      }

      // ─── In the thread ───
      function threadRoot() { return chatMessagesHost && body.contains(chatMessagesHost) ? chatMessagesHost : body; }
      /** Shows the step to be answered. */
      function show() {
        if (!host.isConnected || leaves()) return;
        chatUI.showStep(threadRoot(), active() ? host.querySelector('[data-flow-current]') : null);
      }
      /** The row of the first message from `at` on that has one; null = none. */
      function rowFrom(list, at) {
        var msgs = chatStore.get().messages || [];
        var rows = list.querySelectorAll('[data-msg-reply]');
        var after = 0;
        // (Every spoken row has this button, in the messages' order; not every message has its id yet.)
        for (var i = at; i < msgs.length; i++) {
          var m = msgs[i];
          if (String(m.body || '').trim() && (m.senderType !== 'system' || (m.metadata || {}).kind === 'offline_received_local')) after++;
        }
        var button = after && rows[rows.length - after];
        return button ? button.closest('.msg-row') : null;
      }
      /** Where it stands in what was just painted: [parent, before], or null. */
      function spot() {
        if (!here() || shellStore.get().activeTab !== 'chat' || flow.asks || (flow.at !== 'on' && flow.at !== 'line')) return null;
        // (The ticket form, where it has the place of the leave-a-message form.)
        var ticket = body.querySelector('[data-gs-ticket="page"]');
        if (ticket) return [ticket.parentNode, ticket];
        if (body.querySelector('[data-fb-submit]')) {
          var top = body.querySelector('.prechat-intro, .prechat-fields');
          return top && [top.parentNode, top];
        }
        var list = threadRoot().querySelector('.messages');
        if (!list || list.closest('.wy-skeleton')) return null;
        var msgs = chatStore.get().messages || [];
        if (flow.from == null) {
          if (chatStore.get().historyLoading) return null;
          flow.from = msgs.length;
        }
        var from = flow.from;
        // What the team reads of it says the same: not twice on this screen.
        // (The visitor's rows name no run: it is the newest such row, once
        // this one has a conversation or the row came after it began.)
        var chose = !!flow.state && flow.state.blocks.some(function (b) { return b.chosen || b.sent; });
        for (var i = msgs.length - 1; chose && i >= (flow.state.conversation_id ? 0 : from); i--) {
          if ((msgs[i].metadata || {}).kind !== 'flow_summary') continue;
          from = i;
          var own = msgs[i].__id && list.querySelector('[data-msg-reply="' + String(msgs[i].__id).replace(/["\\]/g, '') + '"]');
          if (own && own.closest('.msg-row')) own.closest('.msg-row').classList.add('gs-flow-said');
          break;
        }
        return [list, rowFrom(list, from)];
      }

      return {
        start: start,
        run: run,
        shows: here,
        leaves: leaves,
        /** It is what the visitor is asked now. */
        asks: function () { return here() && !flow.past && flow.at !== 'line'; },
        /** What a step led to did not come: said there, with its other ways. */
        failed: function () { if (flow && flow.ui) flow.ui.set({ notice: 'failed' }); },
        department: function () { return flow && flow.state ? flow.state.department_id : null; },
        /** Whether it has the chat tab in this paint; what comes before it (a form) is asked first. */
        turn: function () {
          if (!here()) return false;
          if (flow.asks && contextualNeedsPrechat()) return false;
          flow.asks = false;
          if (flow.at === 'gate') {
            if (identity.prechatTiming() === 'always' && contextualNeedsPrechat()) return false;
            begin();
          }
          // The monthly quota filled up under what was written: the form has the words.
          if (ctx.__quotaDraft && flow.at === 'on') flow.form = true;
          return (flow.at === 'load' || flow.at === 'on') && !flow.past && !leaves();
        },
        /** The pre-chat form comes before what the visitor just wrote. */
        ask: function () { if (here() && flow.at === 'on') flow.asks = true; },
        /** Nobody is there for what they wrote: the leave-a-message form, with it. */
        away: function (text) {
          ctx.__quotaDraft = flow.said = text;
          flow.form = true;
          if (active()) flow.ui.set({ state: Object.assign({}, flow.state, { outcome: 'offline', can_back: true }) });
          renderBody();
        },
        /** The visitor ended conversation `cid`: what stands in it goes with it. */
        closed: function (cid) {
          if (!flow || !here() || String(flow.cid) !== String(cid)) return;
          keep(false);
          drop();
        },
        /** Run `id` ended with what the visitor wrote or left. */
        over: function (id, outcome) {
          if (!flow || !flow.state || flow.state.run_id !== id) return;
          flow.state = Object.assign({}, flow.state, { status: 'ended', outcome: outcome });
          flow.past = true;
          flow.form = false;
          keep(false);
          forms.leave(flow.slot);
          flow.slot = null;
          flow.ui.set({ state: flow.state, busy: false, notice: '' });
          renderBody();
          show();
          notifySmartInteractionChange();
        },
        /** Before a repaint of the panel: what puts it back afterwards, with the focus and the place read to. */
        hold: function () {
          if (!flow || !body) return null;
          var was = host.isConnected;
          var top = threadRoot().scrollTop;
          var back = forms.hold(body);
          return function () {
            var at = spot();
            threadRoot().classList.toggle('gs-flow-on', !!at && flow.at === 'on' && active());
            if (!at) { if (host.parentNode) host.parentNode.removeChild(host); return; }
            var before = at[1] === host ? host.nextSibling : at[1];
            if (host.parentNode !== at[0] || host.nextSibling !== before) {
              at[0].insertBefore(host, before);
              if (flow.ui && flow.ui.placed) flow.ui.placed();
            }
            if (!at[0].classList.contains('messages')) { back(); return; }
            var root = threadRoot();
            chatUI.follow(root);
            if (!was) show();
            else if (!chatUI.sticks()) root.scrollTop = top;
            back();
          };
        },
        /** "Back" in an article a step opened. */
        returns: function () {
          if (!reading || !here() || shellStore.get().activeTab !== 'help') return false;
          switchTab('chat');
          if (flow.ui) flow.ui.focus();
          return true;
        },
        language: function () {
          if (!flow || !config.flows) return;
          var spoken = forms.speaks();
          if (flow.at === 'line') { line(flow.says); return; }
          if (!flow.ui) return;
          flow.ui.set({ words: config.flows.words, locale: spoken.locale, dir: spoken.dir, ticket: ctx.tickets.word('create') });
          // Its steps in this language, from where the visitor stands.
          readState(function (status, j) { if (j.state && !flow.busy && j.state.run_id === flow.state.run_id) take(j.state, ''); });
        },
        /** A reload in the middle of one (`inChat`: the chat was on screen). */
        resume: function (inChat) {
          var kept = null;
          try { kept = window.sessionStorage.getItem(KEY); } catch (_) {}
          if (!kept || flow) return;
          if (!config.flows) { keep(false); return; }
          readState(function (status, j) {
            if (flow || !status || status >= 500) return;
            if (!j.state) { keep(false); return; }
            var mine = flow = { id: j.state.flow_id, sid: Util.uuid(), at: 'load', from: null };
            stand('load');
            load(function (mod) {
              if (flow !== mine) return;
              if (!mod) { drop(); return; }
              draw(mod);
              take(j.state, '');
              if (inChat && active() && shellStore.get().activeTab === 'home') goCurrent({ noIntro: true });
            });
          });
        },
      };
    }

    return createFlows();
    },
  };
})();
