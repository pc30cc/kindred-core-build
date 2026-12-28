/**
 * Widget Module: a visitor's tickets (docs/visitor-widget/P5.md §7).
 *
 * Loaded by Core (ModuleLoader name `ticket`, `config.modules.ticket`) only
 * once the visitor opens their tickets, the ticket form or a conversation that
 * is one. It draws what it is given and says what the visitor wants; it
 * reaches no network and no storage. The form's fields are runtime-form.js's,
 * put by Core into `formHost`.
 *
 * Public API (window.__gs_mod_ticket, v 1):
 *   create(options) -> { node, formHost, set, focus, destroy }
 *     options  words      config.tickets.words
 *              locale, dir, intl   as config.language has them (`intl` with
 *                         the calendar the widget's dates are in)
 *              view       what to draw (below)
 *              on         { create, open(conversationId), follow(conversationId),
 *                           send, back, retry, message }: each only called by
 *                         a person's press
 *     view     { screen: 'loading' }
 *              { screen: 'failed', problem: word key, way? }
 *              { screen: 'list', tickets: VisitorTicket[], closed }
 *              { screen: 'form', of?: reference, lead?: a sentence above it,
 *                busy?, problem?: word key, way?: 'back' | 'message' }
 *              { screen: 'done', ticket, text }
 *              { screen: 'bar', ticket }  above the thread of a ticket
 *     node     the element to put in the page, kept for good
 *     formHost the element Core places the form in; in the page while `screen`
 *              is 'form'
 *     set({ view?, words?, locale?, dir?, intl? })   what did not change is
 *              left alone, the focus included
 *     focus(conversationId?)   the screen itself, named by what it is or
 *              says; or the row of that ticket, where the visitor was
 *   core(hands) -> their page, as Core shows it: which screen comes when, and
 *              what the server's answers mean (below)
 */
(function () {
  'use strict';

  var STATES = { waiting_for_team: 'stateTeam', waiting_for_you: 'stateYou', resolved: 'stateResolved', closed: 'stateClosed' };

  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }

  function create(options) {
    var o = Object.assign({}, options);
    var node = make('section', 'gs-ticket');
    var top = node.appendChild(make('div', 'gk-part'));
    var foot = node.appendChild(make('div', 'gk-part'));
    var formHost = make('div');
    var wrong = make('p', 'gk-bad'); // kept: what is put in it is heard
    var drawn = null;                // what stands there: [its key, the words it is in]
    node.tabIndex = -1;
    formHost.setAttribute('data-gs-form', 'ticket');
    wrong.setAttribute('role', 'alert');

    function say(key) { return (o.words || {})[key] || ''; }
    /** Somebody's own words: they run in their own direction. */
    function own(cls, text) {
      var el = make('bdi', cls, text);
      el.dir = 'auto';
      return el;
    }
    function number(n) { try { return new Intl.NumberFormat(o.intl || o.locale).format(n); } catch (_) { return String(n); } }
    function day(iso) {
      var at = new Date(iso);
      try {
        return new Intl.DateTimeFormat(o.intl || o.locale, {
          day: 'numeric', month: 'short', year: at.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
        }).format(at);
      } catch (_) { return ''; }
    }
    /** A sentence with a reference in it: text to copy, left to right in any language. */
    function named(key, reference) {
      var p = make('p', 'gk-soft');
      var parts = say(key).split('{ref}');
      var ref = make('bdi', 'gk-ref', reference);
      ref.dir = 'ltr';
      ref.setAttribute('data-ticket-ref', '');
      p.appendChild(document.createTextNode(parts[0]));
      p.appendChild(ref);
      p.appendChild(document.createTextNode(parts[1] || ''));
      return p;
    }
    function button(cls, what, given) {
      var b = make('button', cls, say({ open: 'view', follow: 'followUp' }[what] || what));
      b.type = 'button';
      b.setAttribute('data-ticket-do', what);
      // (Not `disabled` while busy: the pressed one keeps the focus.)
      b.onclick = function () { if (b.getAttribute('aria-disabled') !== 'true' && (o.on || {})[what]) o.on[what](given); };
      return b;
    }
    /** Its state, in words. */
    function state(ticket) {
      var el = make('span', 'gk-state', say(STATES[ticket.state]));
      el.setAttribute('data-ticket-state', ticket.state);
      return el;
    }
    function row(ticket) {
      var li = make('li', 'gk-row');
      var b = li.appendChild(button('gk-open', 'open', ticket.conversation_id));
      var line = make('span', 'gk-line gk-soft');
      b.textContent = '';
      b.setAttribute('data-ticket-row', ticket.conversation_id);
      b.appendChild(own('gk-name', ticket.subject));
      b.appendChild(line);
      line.appendChild(state(ticket));
      line.appendChild(make('span', '', day(ticket.updated_at)));
      if (ticket.unread > 0) line.appendChild(make('span', 'gk-new', say('unread').split('{n}').join(number(ticket.unread))));
      li.appendChild(named('reference', ticket.reference));
      return li;
    }

    var SCREENS = {
      loading: function () { for (var i = 0; i < 3; i++) top.appendChild(make('div', 'gk-wait')); },
      failed: function (v) {
        top.appendChild(wrong);
        // (Gone for good, there is nothing to try again.)
        if (v.problem !== 'gone') foot.appendChild(button('gk-go', 'retry'));
        if (v.way) foot.appendChild(button('gk-way', v.way));
      },
      list: function (v) {
        top.appendChild(make('h2', 'gk-h', say('mine')));
        if (!v.tickets.length) top.appendChild(make('p', 'gk-soft', say('empty')));
        top.appendChild(v.closed ? make('p', 'gk-note', say(v.closed)) : button('gk-go', 'create'));
        if (!v.tickets.length) return;
        var list = foot.appendChild(make('ul', 'gk-list'));
        v.tickets.forEach(function (ticket) { list.appendChild(row(ticket)); });
      },
      form: function (v) {
        if (v.lead) top.appendChild(make('p', 'gk-lead')).appendChild(own('', v.lead));
        if (v.of) top.appendChild(named('followOf', v.of));
        foot.appendChild(wrong);
        foot.appendChild(button('gk-go', 'send'));
        if (v.way) foot.appendChild(button('gk-way', v.way));
      },
      done: function (v) {
        top.appendChild(make('p', 'gk-lead gk-done')).appendChild(own('', v.text || say('done')));
        top.appendChild(own('gk-name', v.ticket.subject));
        top.appendChild(named('reference', v.ticket.reference));
        foot.appendChild(button('gk-go', 'open', v.ticket.conversation_id));
      },
      bar: function (v) {
        var line = top.appendChild(make('div', 'gk-line'));
        line.appendChild(own('gk-name', v.ticket.subject));
        line.appendChild(state(v.ticket));
        top.appendChild(named('reference', v.ticket.reference));
        if (v.ticket.state === 'resolved') top.appendChild(make('p', 'gk-soft', say('resolvedHint')));
        if (v.ticket.state !== 'closed') return;
        top.appendChild(make('p', 'gk-soft', say('closedHint')));
        foot.appendChild(button('gk-way', 'follow', v.ticket.conversation_id));
      },
    };
    /** What a screen reader calls it. */
    function nameOf(v) {
      return v.screen === 'form' ? say('create') : v.screen === 'done' ? v.text || say('done')
        : v.screen === 'failed' ? say(v.problem) : v.screen === 'bar' ? v.ticket.subject + '. ' + say(STATES[v.ticket.state]) : say('mine');
    }

    function draw() {
      var v = o.view;
      var key = JSON.stringify([v.screen, v.tickets, v.closed, v.of, v.lead, v.way, v.ticket, v.text, v.screen === 'failed' && v.problem, o.locale, o.intl]);
      node.dir = o.dir || 'ltr';
      node.lang = o.locale || '';
      node.setAttribute('data-ticket-screen', v.screen);
      node.setAttribute('aria-label', nameOf(v));
      if (v.busy || v.screen === 'loading') node.setAttribute('aria-busy', 'true'); else node.removeAttribute('aria-busy');
      if (!drawn || drawn[0] !== key || drawn[1] !== o.words) {
        drawn = [key, o.words];
        var at = node.getRootNode().activeElement;
        // The control that has the focus has it afterwards too, or the screen has.
        var held = at && (top.contains(at) || foot.contains(at)) && function (el) {
          return ['data-ticket-do', 'data-ticket-row'].every(function (name) { return el.getAttribute(name) === at.getAttribute(name); });
        };
        top.textContent = foot.textContent = '';
        if (v.screen !== 'form') { if (formHost.parentNode) node.removeChild(formHost); }
        else if (!formHost.parentNode) node.insertBefore(formHost, foot);
        SCREENS[v.screen](v);
        if (held) (Array.prototype.filter.call(node.querySelectorAll('[data-ticket-do]'), held)[0] || node).focus({ preventScroll: true });
      }
      wrong.textContent = v.problem ? say(v.problem) : '';
      // (The way out too: of a double press, the second may land on it once a line above is gone.)
      if (v.screen === 'form') Array.prototype.forEach.call(foot.querySelectorAll('button'), function (b) { b.setAttribute('aria-disabled', String(!!v.busy)); });
    }
    draw();
    return {
      node: node,
      formHost: formHost,
      set: function (next) { Object.assign(o, next); draw(); },
      focus: function (cid) {
        var row = cid && Array.prototype.filter.call(foot.querySelectorAll('[data-ticket-row]'), function (el) { return el.getAttribute('data-ticket-row') === cid; })[0];
        (row || node).focus({ preventScroll: !row });
      },
      destroy: function () { node.remove(); },
    };
  }

  // ─── Their page ───
  /**
   * `H`, Core's hands (createTickets in runtime.js):
   *   words(), speaks()   config.tickets.words; { locale, dir, intl }
   *   read(then), send(body, then)   GET and POST /api/widget/tickets;
   *              then(status, answer), 0 without one
   *   forms, identity     Core's own: the form's module and its draft; the
   *              workspace's privacy line
   *   note(tickets, all)  what this page knows of now (`all`: they have no other)
   *   shown()             another screen is up
   *   open(conversationId), back()   that thread; where the visitor came from
   *   made(ticket, contact, opened)  it was sent, with these details of theirs
   *              ({ name, email, phone }); `opened`: how the page was
   *   keep(conversationId, text, opened)   what was written waits in that thread
   *   message(said)       the chat, or the leave-a-message form, instead, with
   *              what was written ({ message, name, email, phone }) and `ticket`,
 *              the request whose answer never came
   *   off()               the server says there are no tickets here
   * The page: enter(opened), back() -> it stepped back within itself, again()
   * (something came in), language(), ready(), focus(conversationId?), node.
   * `opened`: { source, form: the form is wanted, of: the closed ticket it
   * goes on from, said: what stands in the leave-a-message form (as `message`
   * has it), typed: [_, what stands in the composer], which an empty
   * description takes (null: it holds other words), department, lead(): the
   * sentence above the form, away: it stands in the place of the
   * leave-a-message form, run: the guided flow it was opened from }.
   */
  function core(H) {
    var opened = {};
    var now = { screen: 'loading' };
    var data = null;     // what the server said last: { tickets, form, closed }
    var slot = null;     // the form, once it is placed (Core's createForms)
    var kept = {};       // what was written in it, while it is not
    var waits = false;   // its module is on its way
    var sending = false;
    var unheard = null;  // the id of a request that was not answered: it may have made its ticket
    var readings = 0;
    var ui = create(Object.assign({
      words: H.words(), view: now,
      on: {
        create: function () { opened = Object.assign({}, opened, { source: 'list', form: true, of: null }); form(); ui.focus(); },
        open: H.open,
        send: send,
        back: H.back,
        retry: function () { show({ screen: 'loading' }); read(); },
        message: instead,
      },
    }, H.speaks()));

    function show(view) { now = view; ui.set({ view: view }); H.shown(); }
    function list() { show({ screen: 'list', tickets: data.tickets, closed: data.closed }); }
    function problem(key) { show(Object.assign({}, now, { busy: false, problem: key })); }
    /** The words of a ticket as its first message has them (shared/visitorTickets.ts, ticketBody). */
    function written(said) {
      var subject = said.subject || '', text = said.description || '';
      return subject && text && subject !== text ? subject + '\n\n' + text : text || subject;
    }
    function values() { return slot && slot.ui ? slot.ui.values() : kept; }
    /** The details of theirs in it, as the leave-a-message form names them. */
    function contact(said) {
      var out = {};
      ['name', 'email', 'phone'].forEach(function (k) { if (said['contact' + k]) out[k] = said['contact' + k]; });
      return out;
    }
    /**
     * What was written elsewhere, into the form; the subject written here is
     * not said twice. `was`: what the composer had put there before.
     */
    function take(said, was) {
      var here = values(), next = {}, text = said.message || '';
      var ours = !!here.subject && (text + '\n\n').indexOf(here.subject + '\n\n') === 0;
      if (ours || text) next.description = ours ? text.slice(here.subject.length + 2) : text;
      ['name', 'email', 'phone'].forEach(function (k) { if (said[k]) next['contact' + k] = said[k]; });
      if (opened.typed && was && here.description === was) next.description = opened.typed[1];
      if (opened.department && !here.department) next.department = opened.department;
      if (!opened.typed && !Object.keys(next).length) return;
      close();
      Object.assign(kept, next);
    }
    /** The form leaves the screen; what was written stays. */
    function close() {
      kept = Object.assign({}, values());
      waits = false;
      H.forms.leave(slot);
      slot = null;
      bare();
    }
    /** The next form stands above its privacy line again. */
    function bare() {
      var box = consentBox();
      if (box) box.parentNode.removeChild(box);
    }
    /** Without a ticket: what was written goes along. */
    function instead() {
      close();
      H.message(Object.assign({ message: written(kept), ticket: unheard }, contact(kept)));
    }

    /** The form, once its module is in: until then the screen that was, or a skeleton. */
    function form(wrong) {
      var fresh = !slot;
      slot = H.forms.place('ticket', null, null, {
        form: data.form || (slot && slot.form), host: ui.formHost, enter: send,
        begin: function (draft) {
          var was = Object.assign({}, draft, kept), typed = opened.typed && opened.typed[1];
          if (typed && !was.description) was.description = typed;
          if (typed && was.description.indexOf(typed) < 0) opened.typed = null;
          return was;
        },
        drawn: function (it) {
          if (!it.ui) { instead(); return; }
          if (!waits) return;
          waits = false;
          form();
        },
      });
      if (!slot) { instead(); return; }
      if (!slot.ui) {
        waits = true;
        if (fresh) H.forms.late(slot, instead);
        if (now.screen !== 'loading') show({ screen: 'loading' });
        return;
      }
      H.identity.privacyInto(ui.formHost);
      show({
        screen: 'form', of: (opened.of || {}).reference, lead: opened.lead && opened.lead(), way: opened.away ? 'message' : 'back',
        busy: sending, problem: wrong,
      });
    }
    function settle() {
      if (opened.form && (data.form || sending)) form(now.problem);
      // (In that form's place, nothing to open is that form.)
      else if (opened.away && data.closed !== 'busy') instead();
      else list();
    }

    function read() {
      var mine = ++readings;
      H.read(function (status, j) {
        if (mine !== readings) return;
        if (status === 200 && j.tickets) {
          // The same form is left as it stands, with the focus in it.
          if (data && JSON.stringify(data.form) === JSON.stringify(j.form)) j.form = data.form;
          data = j;
          H.note(j.tickets, true);
          if (now.screen === 'done') return;
          if (now.screen === 'form' && (data.form || written(values()))) {
            // Written in it, it stays, with what stands in its way by now.
            form(data.closed || (now.problem === 'busy' || now.problem === 'hidden' ? '' : now.problem));
          } else {
            var held = ui.formHost.contains(ui.node.getRootNode().activeElement);
            settle();
            if (held) ui.focus();
          }
        } else if (status === 403) gone();
        else if (!data) show({ screen: 'failed', problem: status === 401 ? 'session' : 'loadFailed', way: opened.away ? 'message' : '' });
      });
    }
    /** No tickets here any more: said, with the way that is left. */
    function gone() { H.off(); show({ screen: 'failed', problem: 'gone', way: 'message' }); }

    // ─── Sending ───
    // One ticket for one form: the id of the request stays while the same
    // words are sent again (Core's idFor), so a second press, an answer that
    // was lost or a failure never makes another.
    function send(again) {
      if (sending || !slot || !slot.ui) return;
      sending = true;
      slot.ui.set({ busy: true });
      show(Object.assign({}, now, { busy: true, problem: '' }));
      H.forms.ready(slot, function (complete) {
        if (H.identity.consentMissing()) {
          H.identity.consentError(consentBox(), H.t('privacyConsentRequired'), !complete);
          complete = false;
        }
        // (As it was opened for this one: the visitor may be elsewhere by the answer.)
        var mine = opened, follows = (mine.of || {}).conversation_id;
        var given = complete && H.forms.answers(slot, [mine.source, follows]);
        if (!given) { rest(); return; }
        var body = { client_ticket_id: given.client_submission_id, revision: given.revision, answers: given.answers, source: mine.source };
        if (follows) body.follow_up_of = follows;
        if (mine.run) body.flow_run = mine.run;
        if (H.identity.privacyAccepted()) body.privacy_consent = true;
        H.send(body, function (status, j) {
          if (!status || status > 499) unheard = body.client_ticket_id;
          rest();
          answered(status, j, given.answers, mine, again === true);
        });
      });
    }
    function consentBox() { return ui.formHost.querySelector('[data-prechat-privacy]'); }
    function rest() {
      sending = false;
      if (slot && slot.ui) slot.ui.set({ busy: false });
      if (now.screen === 'form') problem('');
    }
    function answered(status, j, said, mine, again) {
      var why = j.error || j.code;
      if (status === 200 && j.ticket) {
        over(j.ticket);
        show({ screen: 'done', ticket: j.ticket, text: j.text });
        H.made(j.ticket, contact(said), mine);
        ui.focus();
      } else if (why === 'ticket_key_reused' && !again) {
        slot.sid = null;
        send(true);
      } else if (why === 'ticket_open' && j.ticket) {
        // Theirs is not closed yet (this very one, when its answer was lost
        // before a reload): it is shown, and what was written waits there.
        over(j.ticket);
        opened = Object.assign({}, opened, { form: false });
        H.keep(j.ticket.conversation_id, written(said), mine);
        list();
        ui.focus();
        read();
      } else if (status === 403 && (why === 'tickets_disabled' || why === 'CHAT_NOT_ENABLED')) gone();
      else if (why === 'form_changed' && j.form) {
        data.form = j.form;
        H.forms.refused(slot, j);
      } else if (H.forms.refused(slot, j)) return;
      else if (why === 'privacy_consent_required' && (form(), consentBox())) H.identity.consentError(consentBox(), H.t('privacyConsentRequired'));
      else {
        // (The ticket it went on from cannot be named any more: a new one.)
        if (why === 'CONVERSATION_ACCESS_DENIED') opened = Object.assign({}, opened, { of: null });
        // Said in the form, which is up again when the visitor went to their list meanwhile.
        form(status === 401 ? 'session' : status === 429 ? 'wait' : why === 'offline_capture_disabled' ? 'hidden' : 'failed');
      }
    }
    /** `ticket` is theirs and not closed yet: no other one now, and the next form is an empty one. */
    function over(ticket) {
      unheard = null;
      H.forms.sent(slot);
      slot = null;
      kept = {};
      bare();
      data = {
        tickets: [ticket].concat(data.tickets.filter(function (x) { return x.conversation_id !== ticket.conversation_id; })),
        form: null, closed: 'busy',
      };
      H.note([ticket]);
    }

    return {
      node: ui.node,
      focus: ui.focus,
      ready: function () { return now.screen !== 'loading'; },
      enter: function (next) {
        var was = (opened.typed || [])[1];
        opened = next;
        if (sending) opened.typed = null; else take(next.said || {}, was);
        now = Object.assign({}, now, { problem: '' });
        if (data && (data.form || !next.form)) settle(); else if (now.screen !== 'loading') show({ screen: 'loading' });
        read();
      },
      back: function () {
        if (now.screen !== 'form' || opened.away || !data || !data.tickets.length) return false;
        opened = Object.assign({}, opened, { form: false });
        list();
        ui.focus();
        return true;
      },
      again: function () { if (now.screen === 'list') read(); },
      language: function () {
        bare();
        // The owner's own sentence is in the language it was sent in.
        if (now.screen === 'done') now = Object.assign({}, now, { text: '' });
        ui.set(Object.assign({ words: H.words(), view: now }, H.speaks()));
        // The form's own words at once, its labels with the next reading.
        if (slot && data) data.form = Object.assign({}, data.form || slot.form);
        if (now.screen === 'form') form(now.problem);
        read();
      },
    };
  }

  window.__gs_mod_ticket = { v: 1, create: create, core: core };
})();
