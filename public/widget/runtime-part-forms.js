/**
 * Core's part for the forms of the workspace's own (docs/visitor-widget/P3A.md
 * §5).
 *
 * Loaded only where /config has forms or tickets
 * (`config.modules['part-forms']`), with the files of the first open. Core's
 * seam for it (`corePart` in runtime.js) answers for it until it is in, and
 * for good where it is not. The parameters of create() are Core's own
 * variables, in the order Core gives them
 * (src/test/widget/runtimeParts.test.ts).
 */
(function () {
  'use strict';

  window['__gs_mod_part-forms'] = {
    v: 'e543',
    create: function (
      deps, Util, ModuleLoader, spokenBy, uploadFile
    ) {
  // The workspace's own forms (`config.forms`, docs/visitor-widget/P3A.md §5)
  // ════════════════════════════════════════════════════════════════════
  // Drawn by the lazy module runtime-form.js in a host of Core's,
  // <div data-gs-form="prechat|offline|chat">, in every template:
  //   prechat, offline   under the fields of that form (`place`), sent with
  //                      it as `form`; without the module it is that form alone
  //   chat               in the thread, each form in the place of its newest
  //                      `form_request` (`thread`)
  //   flow               a step of a guided flow (`place` with `more.form`
  //                      and `more.host`, createFlows), answered there
  //   ticket             a new ticket's (the same way, runtime-ticket.js); its
  //                      words and stylesheet come with `config.tickets` when
  //                      the workspace has no form of its own
  // A repaint puts the same node back, so what was entered and the focus stay
  // (`hold`). What is entered lives in the module; a copy without contact
  // details, agreements and files waits in sessionStorage for a reload.
  function createForms(deps) {
    var ctx = deps.ctx;
    var placed = {};      // 'prechat' | 'offline' -> its slot
    var asked = {};       // a form_request's message id -> what is known of it
    var styled = 0;       // 0 not asked, 1 on its way, 2 settled, 3 failed
    var modWaits = null;

    function cfg() {
      var tickets = ctx.config.tickets;
      return ctx.config.forms || (tickets ? { words: tickets.formWords, styleUrl: tickets.formStyleUrl } : null);
    }
    function word(key) { return ((cfg() || {}).words || {})[key] || ''; }
    /** How the widget speaks, for the module: its id ('fa', 'pt-BR'), direction and Intl's name for it. */
    function language() {
      return spokenBy(ctx);
    }
    /** The module, once it and its stylesheet settled; null when either did not come. */
    function load(cb) {
      if (modWaits) { modWaits.push(cb); return; }
      if (styled === 2) { ModuleLoader.loadFor(ctx, 'form', 'runtime-form.js', cb); return; }
      modWaits = [cb];
      var mod = null, left = 2;
      function done() {
        if (--left) return;
        var all = modWaits;
        modWaits = null;
        all.forEach(function (fn) { fn(styled === 2 ? mod : null); });
      }
      (function link(href, retry) {
        var el = document.createElement('link');
        el.rel = 'stylesheet';
        el.setAttribute('data-gs-forms', '');
        el.onload = function () { styled = 2; done(); };
        el.onerror = function () {
          if (el.parentNode) el.parentNode.removeChild(el);
          if (retry) link(retry); else done();
        };
        el.href = href;
        ctx.shell.shadowRoot.appendChild(el);
      })(cfg().styleUrl || styleFallback(), cfg().styleUrl && styleFallback());
      ModuleLoader.loadFor(ctx, 'form', 'runtime-form.js', function (m) {
        mod = m && m.v === 1 && typeof m.create === 'function' ? m : null;
        done();
      });
    }
    // By its content hash, else by its canonical name (moduleSources).
    function styleFallback() {
      return ctx.assetBase + '/widget/runtime-form.css?v=' + encodeURIComponent(ctx.config.loaderVersion || ctx.config._loaderVersion || 'dev');
    }

    // ─── The draft of a reload ───
    function draftKey(id) { return 'gs:form:' + ctx.workspaceId + ':' + id; }
    function dropDraft(id) { try { window.sessionStorage.removeItem(draftKey(id)); } catch (_) {} }
    function keepable(f) { return !f.contact && f.type !== 'agreement' && f.type !== 'attachment'; }
    function saveDraft(slot) {
      clearTimeout(slot.timer);
      slot.timer = setTimeout(function () {
        if (!slot.ui || slot.over) return;
        var given = slot.ui.values(), values = {}, any = false;
        slot.form.fields.forEach(function (f) {
          // An unticked box is how it began.
          if (keepable(f) && given[f.id] != null && given[f.id] !== false) { values[f.id] = given[f.id]; any = true; }
        });
        if (!any) { dropDraft(slot.form.id); return; }
        try { window.sessionStorage.setItem(draftKey(slot.form.id), JSON.stringify({ revision: slot.form.revision, values: values })); } catch (_) {}
      }, 400);
    }
    /** What was kept, or null: a form that lost a field or an option since starts empty. */
    function readDraft(form) {
      var kept = null;
      try { kept = JSON.parse(window.sessionStorage.getItem(draftKey(form.id))); } catch (_) {}
      if (!kept || !kept.values) return null;
      var fits = Object.keys(kept.values).every(function (id) {
        var f = form.fields.filter(function (x) { return x.id === id && keepable(x); })[0];
        return f && (!f.options || [].concat(kept.values[id]).every(function (v) { return f.options.some(function (o) { return o.id === v; }); }));
      });
      if (!fits) { dropDraft(form.id); return null; }
      return kept.values;
    }

    // ─── One form on screen ───
    function hostOf(placement) {
      var host = document.createElement('div');
      host.setAttribute('data-gs-form', placement);
      // Reading or writing in it, the thread does not run to its end.
      host.addEventListener('focusin', deps.reading);
      return host;
    }
    /** The words of its buttons: { submit: 'send' } → { submit: 'Send' }. */
    function labels(actions) {
      var out = {};
      if (!actions) return undefined;
      Object.keys(actions).forEach(function (k) { out[k] = word(actions[k]); });
      return out;
    }
    /**
     * `more`: actions, only, values (an edit), begin(draft) (the values it
     * starts with, over what a reload kept), known(), enter(), send().
     * `then(ok)` waits in it for what is on its way.
     */
    function slotOf(placement, form, host, more) {
      // (`more.slot`: what Core gave for it while this file was on its way.)
      var slot = Object.assign(more.slot || {}, { placement: placement, form: form, host: host, ui: null, then: null, failed: false, over: false, o: more });
      // (Never before the caller has it: a module already in answers at once.)
      load(function (mod) { Promise.resolve().then(function () {
        if (slot.over) return;
        var kept = more.values ? null : readDraft(form);
        var limits = ctx.config.attachments || {};
        try {
          slot.ui = mod && mod.create(Object.assign({
            form: slot.form, words: cfg().words, values: more.values || (more.begin ? more.begin(kept) : kept) || {}, only: more.only, actions: labels(more.actions),
            file: { maxMb: limits.maxSizeMb || 10, accept: (limits.allowedMimes || []).join(',') },
            has: function () { return (slot.o.known && slot.o.known()) || {}; },
            onChange: function () { if (!more.values) saveDraft(slot); settle(slot); },
            onSubmit: function () { if (slot.o.enter) slot.o.enter(); },
            onCancel: more.cancel,
            onUpload: function (file, done) {
              var on = true;
              uploadFile(ctx, file, deps.conversation(), function () { return on; }).then(function (id) {
                if (!on || !id) return;
                done('', id);
                settle(slot);
              }, function (err) {
                if (!on) return;
                done({ 'File type not allowed': 'fileType', 'File too large': 'fileTooLarge' }[err && err.message] || 'fileFailed');
                settle(slot);
              });
              return function () { on = false; };
            },
          }, language()));
        } catch (_) { slot.ui = null; }
        slot.failed = !slot.ui;
        if (slot.ui) {
          slot.host.appendChild(slot.ui.node);
          if (kept) slot.ui.set({ notice: word('draftBack') });
        }
        if (slot.o.drawn) slot.o.drawn(slot);
        settle(slot);
      }); });
      return slot;
    }
    /** What waited for the module or for a file goes on, once neither is on its way. */
    function settle(slot) {
      if (!slot.then || (!slot.failed && (!slot.ui || slot.ui.waiting()))) return;
      var then = slot.then;
      slot.then = null;
      clearTimeout(slot.late);
      then(slot.ui ? slot.ui.check() : true);
    }
    /**
     * then(ok): its answers can be sent; false = the visitor was told what is
     * missing. A module that has not come in 8 s counts as failed: a slow
     * file never keeps a visitor from the chat.
     */
    function ready(slot, then) {
      if (!slot || slot.over) { then(true); return; }
      slot.then = then;
      settle(slot);
      if (slot.then && !slot.ui) late(slot, function () { settle(slot); });
    }
    function late(slot, then) {
      slot.late = setTimeout(function () {
        if (slot.ui || slot.over) return;
        slot.failed = slot.over = true;
        then();
      }, 8000);
    }
    /**
     * The id a request is known by at the server: kept while the same words
     * are sent again, a new one once anything was corrected. An answer that
     * was lost on its way never makes the server take the correction for it.
     */
    function idFor(holder, said) {
      var words = JSON.stringify(said);
      if (!holder.sid || holder.said !== words) { holder.sid = Util.uuid(); holder.said = words; }
      return holder.sid;
    }
    /** `form` of a POST: undefined when none is asked, or none could be drawn. `beside`: what goes with it. */
    function answersOf(slot, beside) {
      if (!slot || !slot.ui || slot.over) return undefined;
      var values = slot.ui.values(), sentences = {};
      // What an agreement said here is what is kept of it.
      slot.form.fields.forEach(function (f) { if (f.type === 'agreement') sentences[f.id] = f.label; });
      return {
        id: slot.form.id, client_submission_id: idFor(slot, [values, beside]), revision: slot.form.revision,
        locale: language().locale, answers: values, asked: slot.form.fields.map(function (f) { return f.id; }), sentences: sentences,
      };
    }
    function close(slot) {
      if (!slot || slot.over) return;
      slot.over = true;
      clearTimeout(slot.timer);
      clearTimeout(slot.late);
      if (slot.ui) slot.ui.destroy();
      if (slot.host.parentNode && slot.placement !== 'chat' && !slot.o.host) slot.host.parentNode.removeChild(slot.host);
    }
    /** What the server said of the form itself; true = shown in it. */
    function refused(slot, answer) {
      if (!slot || !slot.ui || slot.over || !answer) return false;
      var now = answer.form && answer.form.fields && answer.form.fields.length ? answer.form : null;
      if (answer.error === 'form_changed' && !now && placed[slot.placement] === slot) {
        // Asked no more: what it stands in goes on without it.
        if (cfg()) cfg()[slot.placement] = null;
        sent(slot);
        return false;
      }
      if (answer.error === 'form_changed' && now) {
        slot.form = now;
        if (placed[slot.placement] === slot && cfg()) cfg()[slot.placement] = now;
        slot.ui.set({ busy: false, form: now, notice: word('changed') });
        slot.ui.focus();
        return true;
      }
      if (answer.form === true && answer.field) {
        slot.ui.set({ busy: false, error: { field: answer.field, code: answer.error } });
        return true;
      }
      return false;
    }

    // ─── Inside the pre-chat form and the leave-a-message form ───
    /**
     * The workspace's fields of `placement`, before `before` in `parent`; the
     * slot, or null when it asks nothing more. `more.known()`: the contact
     * details given beside it, `more.enter()`: Enter in one of its lines.
     * `more.form` in `more.host` (a guided flow's step): that form, there.
     */
    function place(placement, parent, before, more) {
      var form = more.form || (cfg() || {})[placement];
      var slot = placed[placement];
      if (slot && (!form || slot.form.id !== form.id)) { close(slot); slot = placed[placement] = null; }
      if (!form || !cfg() || !(parent || more.host)) return null;
      if (slot) Object.assign(slot.o, more);
      else slot = placed[placement] = slotOf(placement, form, more.host || hostOf(placement), Object.assign({}, more));
      if (!more.host) parent.insertBefore(slot.host, before);
      else if (slot.form !== form) {
        // The same form as the server has it now (another language, a change).
        slot.form = form;
        if (slot.ui) slot.ui.set(Object.assign({ form: form, words: cfg().words, actions: labels(slot.o.actions) }, language()));
      }
      if (slot.ui && slot.o.drawn) slot.o.drawn(slot);
      return slot;
    }
    /** Its answers are in: the next one is a new form. */
    function sent(slot) {
      if (!slot) return;
      dropDraft(slot.form.id);
      leave(slot);
    }
    /** It is on screen no more; what was entered waits in its draft. */
    function leave(slot) {
      if (!slot) return;
      close(slot);
      if (placed[slot.placement] === slot) placed[slot.placement] = null;
    }

    // ─── In a thread ───
    // A request is one of: loading, open (being filled in), sent (answered:
    // the answers' message, and "edit" while they may change), gone (said
    // so), text (its message reads as it is: not available, or not reached).
    function call(method, path, body, cb) {
      var url = ctx.apiBase + '/api/widget/forms/' + path;
      var init = { method: method };
      if (body) {
        init.headers = { 'Content-Type': 'application/json' };
        init.body = JSON.stringify(Object.assign({ workspace_id: ctx.workspaceId }, body));
      }
      ctx.fetchWith(url, init).then(function (r) {
        return r.json().then(function (j) { return [r.status, j]; }, function () { return [r.status, null]; });
      }).then(function (a) { cb(a[0], a[1] || {}); }, function () { cb(0, {}); });
    }
    function kind(m) { return m.metadata && m.metadata.kind; }
    /** Its answers' newest message on screen, after the request; -1 = none. */
    function answersAt(msgs, from, submissionId) {
      for (var i = msgs.length - 1; i > from; i--) {
        if (kind(msgs[i]) === 'form_answers' && msgs[i].metadata.submission_id === submissionId) return i;
      }
      return -1;
    }
    function ask(rec) {
      var cid = rec.cid;
      rec.state = rec.slot || rec.sub ? rec.state : 'loading';
      call('GET', encodeURIComponent(rec.formId) + '?workspace_id=' + encodeURIComponent(ctx.workspaceId) + '&conversation_id=' + encodeURIComponent(cid) +
        '&locale=' + encodeURIComponent(language().locale), null, function (status, j) {
        if (asked[rec.id] !== rec || rec.state === 'sending') return;
        if (status !== 200 || !j.form) {
          // Its message says what was asked; another paint half a minute on asks again when the server did not answer.
          if (!rec.slot && !rec.sub) rec.state = 'text';
          rec.again = status === 404 ? 0 : Date.now() + 30000;
        } else if (rec.slot) {
          // The same form in another language.
          rec.slot.form = rec.form = j.form;
          if (rec.slot.ui) rec.slot.ui.set({ form: j.form });
        } else {
          rec.form = j.form;
          var msgs = deps.messages();
          var at = msgs.map(function (m) { return m.__id; }).indexOf(rec.id);
          // Answers older than this request answered an earlier one of the same form.
          rec.sub = j.submission && (rec.fresh || answersAt(msgs, at, j.submission.id) >= 0) ? j.submission : null;
          rec.state = rec.sub ? 'sent' : 'open';
        }
        deps.repaint();
      });
    }
    function openSlot(rec) {
      rec.host.textContent = '';
      rec.slot = slotOf('chat', rec.form, rec.host, {
        actions: { submit: 'send' }, known: deps.known,
        enter: function () { submitChat(rec); },
        drawn: function (slot) {
          if (!slot.ui) { rec.state = 'text'; rec.slot = null; }
          deps.repaint();
          // Of several, the newest is what the thread runs to.
          if (slot.ui && live()[0] === rec) deps.shown(rec.host);
        },
      });
    }
    function submitChat(rec) {
      var slot = rec.slot;
      ready(slot, function (ok) {
        if (!ok) return;
        var body = answersOf(slot);
        delete body.id;
        body.conversation_id = rec.cid;
        begin(rec);
        call('POST', encodeURIComponent(rec.formId) + '/submissions', body, function (status, j) {
          if (status === 200 && j.submission) { dropDraft(rec.formId); answered(rec, j.submission); return; }
          failed(rec, status, j);
        });
      });
    }
    function begin(rec) {
      rec.state = 'sending';
      rec.slot.ui.set({ busy: true, notice: '' });
    }
    function answered(rec, submission) {
      var focused = hasFocus(rec);
      close(rec.slot);
      rec.slot = null;
      rec.sub = submission;
      rec.state = 'sent';
      rec.fresh = true;
      deps.sent(rec.cid);
      deps.repaint();
      if (focused) focusLine(rec);
    }
    function focusLine(rec) { var p = rec.host.firstChild; if (p) p.focus(); }
    function hasFocus(rec) { return rec.host.contains(rec.host.getRootNode().activeElement); }
    function failed(rec, status, j) {
      var slot = rec.slot;
      rec.state = 'open';
      if (refused(slot, j)) return;
      if (j.error === 'form_not_found' || j.error === 'conversation_closed' || j.error === 'edit_over' || j.error === 'form_changed') {
        var focused = hasFocus(rec);
        close(slot);
        rec.slot = null;
        if (j.error === 'form_not_found' && !rec.sub) dropDraft(rec.formId);
        rec.over = word(rec.sub ? 'editOver' : 'gone');
        rec.state = 'gone';
        deps.repaint();
        if (focused) focusLine(rec);
        return;
      }
      if (j.error === 'form_conflict' && j.submission) {
        // Changed in another tab: those answers, to be looked at again.
        close(slot);
        rec.slot = null;
        rec.sub = j.submission;
        edit(rec, word('changed'));
        return;
      }
      slot.ui.set({ busy: false, notice: word('failed') });
    }
    /** Changing the answers that may change, in the place of the form. */
    function edit(rec, notice) {
      var values = {}, only = rec.form.fields.filter(function (f) { return f.editable; }).map(function (f) { return f.id; });
      (rec.sub.answers || []).forEach(function (a) { values[a.field] = a.value; });
      var sending = {};
      rec.state = 'open';
      function over() { close(rec.slot); rec.slot = null; rec.state = 'sent'; deps.repaint(); focusLine(rec); }
      rec.slot = slotOf('chat', rec.form, rec.host, {
        values: values, only: only, actions: { submit: 'save', cancel: 'cancel' }, known: deps.known,
        cancel: over,
        enter: function () {
          ready(rec.slot, function (ok) {
            if (!ok) return;
            var answers = rec.slot.ui.values();
            // Emptied is an answer too; left out, the server would keep what was there.
            only.forEach(function (id) { if (answers[id] === undefined) answers[id] = null; });
            var body = { client_edit_id: idFor(sending, answers), expected_revision: rec.sub.revision, answers: answers, locale: language().locale };
            begin(rec);
            call('PATCH', 'submissions/' + encodeURIComponent(rec.sub.id), body, function (status, j) {
              if (status === 200 && j.submission) answered(rec, j.submission); else failed(rec, status, j);
            });
          });
        },
        drawn: function (slot) {
          // The line with "edit" stood until the form came.
          rec.line = null;
          if (rec.host.firstChild !== (slot.ui || {}).node) rec.host.removeChild(rec.host.firstChild);
          if (!slot.ui) { over(); return; }
          if (notice) slot.ui.set({ notice: notice });
          deps.repaint();
          slot.ui.focus();
        },
      });
    }
    /** The line under the answers: that they were sent, and the way to change them. */
    function line(rec) {
      var said = rec.state === 'gone' ? rec.over : rec.fresh ? word('sent') : '';
      var button = rec.state === 'sent' && rec.sub.editable && rec.form.fields.some(function (f) { return f.editable; });
      var key = said + '|' + (button ? word('edit') : '');
      if (rec.line === key && rec.host.firstChild) return;
      rec.line = key;
      rec.host.textContent = '';
      var p = document.createElement('p');
      p.className = 'gs-form-line';
      p.tabIndex = -1;
      p.setAttribute('role', 'status');
      p.textContent = said;
      if (button) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = word('edit');
        b.addEventListener('click', function () { b.disabled = true; edit(rec); });
        p.appendChild(b);
      }
      rec.host.appendChild(p);
    }
    /** The thread's live requests, newest first: the last one of each form, while the conversation can be written in. */
    function live() {
      var out = [], seen = {}, cid = deps.conversation();
      if (!ctx.config.forms || !deps.open() || !cid) return out;
      var msgs = deps.messages();
      for (var i = msgs.length - 1; i >= 0; i--) {
        var id = msgs[i].__id, formId = kind(msgs[i]) === 'form_request' && msgs[i].metadata.form_id;
        if (!id || !formId || seen[formId]) continue;
        seen[formId] = true;
        var rec = asked[id] || filling(formId, cid) || { formId: formId, cid: cid, host: hostOf('chat'), state: '' };
        // Asked again while it is being filled in: the same form goes on at the new place.
        if (rec.id !== id) { delete asked[rec.id]; rec.id = id; asked[id] = rec; }
        rec.at = i;
        out.push(rec);
      }
      return out;
    }
    function filling(formId, cid) {
      for (var id in asked) if (asked[id].formId === formId && asked[id].cid === cid && asked[id].slot && !asked[id].sub) return asked[id];
      return null;
    }
    /** After each paint of the messages in `root`: every live form stands where it belongs. */
    function thread(root) {
      var recs = live();
      Array.prototype.forEach.call(root.querySelectorAll('.gs-form-asked'), function (el) { el.classList.remove('gs-form-asked'); });
      for (var id in asked) if (recs.indexOf(asked[id]) < 0 && asked[id].host.parentNode) asked[id].host.parentNode.removeChild(asked[id].host);
      recs.forEach(function (rec) { stand(root, rec); });
    }
    function stand(root, rec) {
      if (!rec.state || (rec.state === 'text' && rec.again && rec.again < Date.now())) { rec.again = 0; ask(rec); }
      if (rec.state === 'open' && !rec.slot) openSlot(rec);
      if (rec.state === 'gone' || (rec.state === 'sent' && !rec.slot)) line(rec);
      function rowOf(m) {
        var at = root.querySelector('[data-msg-reply="' + String(m.__id).replace(/["\\]/g, '') + '"]');
        return at && at.closest('.msg-row');
      }
      var msgs = deps.messages(), row = rowOf(msgs[rec.at]);
      var drawn = rec.slot && rec.slot.ui && !rec.sub;
      // The form says what its message says.
      if (row) row.classList.toggle('gs-form-asked', !!drawn);
      var under = rec.sub ? answersAt(msgs, rec.at, rec.sub.id) : -1;
      row = (under >= 0 && rowOf(msgs[under])) || row;
      var shown = rec.host.firstChild && rec.state !== 'text';
      if (!row || !shown) { if (rec.host.parentNode) rec.host.parentNode.removeChild(rec.host); return; }
      if (row.nextSibling !== rec.host) row.parentNode.insertBefore(rec.host, row.nextSibling);
    }

    return {
      place: place,
      ready: ready,
      /** Asks for the module before it is known what it will draw. */
      ahead: function () { if (cfg()) load(function () {}); },
      /** then(), once it has not come for 8 s (the stepped pre-chat waits for nothing else). */
      late: late,
      answers: answersOf,
      refused: refused,
      sent: sent,
      leave: leave,
      thread: thread,
      /** Something of the visitor's stands in one of them. */
      typed: function (root) {
        return Object.keys(placed).some(function (p) {
          var slot = placed[p];
          if (!slot || !slot.ui || !root.contains(slot.host)) return false;
          var v = slot.ui.values();
          return Object.keys(v).some(function (id) { return v[id] !== false; });
        });
      },
      /** The widget speaks another language: every form on screen too, with what was entered. */
      language: function () {
        if (!cfg()) return;
        Object.keys(placed).forEach(function (p) {
          var slot = placed[p], form = cfg()[p];
          if (!slot || !form || form.id !== slot.form.id) return;
          slot.form = form;
          if (slot.ui) slot.ui.set(Object.assign({ form: form, words: cfg().words, actions: labels(slot.o.actions) }, language()));
        });
        Object.keys(asked).forEach(function (id) {
          var rec = asked[id];
          if (!rec.state || rec.state === 'text' || rec.state === 'gone') { delete asked[id]; return; }
          if (rec.slot && rec.slot.ui) rec.slot.ui.set(Object.assign({ words: cfg().words, actions: labels(rec.slot.o.actions) }, language()));
          if (rec.state !== 'sending') ask(rec);
        });
      },
    };
  }

  return createForms(deps);
    },
  };
})();
