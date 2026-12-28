/**
 * Widget Module: a form of the workspace's own (docs/visitor-widget/P3A.md §5).
 *
 * Loaded by Core (ModuleLoader name `form`, `config.modules.form`) only where
 * one is asked: with the pre-chat form or the leave-a-message form in place,
 * or once a form sent into the chat is on screen. It draws the fields, reads
 * and checks what the visitor enters and says it; it reaches no network and no
 * storage. Core sends the answers, uploads the file and keeps the draft.
 *
 * Public API (window.__gs_mod_form, v 1):
 *   create(options) -> null (nothing is drawn: as if the file had failed) or
 *                      { node, values, check, waiting, set, focus, destroy }
 *     options  form       PublicForm (shared/widgetForms.ts)
 *              words      config.forms.words
 *              locale, dir, intl   as config.language has them
 *              values     { fieldId: value } to begin with (a draft, an edit)
 *              only       field ids to draw (an edit), else all
 *              actions    { submit, cancel } labels; none = the form stands
 *                         inside another one, which has the button
 *              file       { maxMb, accept } (config.attachments)
 *              has        function () -> { email, phone }: contact details the
 *                         form around it, or the visitor, already gave
 *              onChange(values)   after every change
 *              onSubmit(values)   the button, once check() is true; without
 *                         `actions`, Enter in a one-line field (unchecked:
 *                         the form around it checks both)
 *              onCancel()
 *              onUpload(file, done) -> stop; done(errorWord, attachmentId),
 *                         the word a key of config.forms.words (`fileFailed`)
 *     node     the element to put in the page, kept for good (Core puts the
 *              same one back after a repaint)
 *     values() { fieldId: value } as shared/widgetForms.ts reads them: ISO
 *              dates, option ids, booleans, an attachment's id
 *     waiting() a file is still on its way: Core waits for it before sending
 *     check()  true, or false with every wrong field marked, the summary
 *              announced and the first one focused
 *     set({ busy?, error?: { field, code }, notice?, form?, words?, locale?,
 *           dir?, intl?, actions?, only? }): what was entered stays where the
 *           field, and the option, still exist; an agreement in other
 *           words (another version, another language) is empty again
 */
(function () {
  'use strict';

  var serial = 0;
  var EMAIL = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9-]*\.)+[A-Z]{2,}$/i;
  // Characters (shared/widgetForms.ts, FORM_LIMITS).
  var MAX = { short_text: 200, long_text: 2000, email: 254, phone: 32 };
  var DAY = 864e5;

  /** A phone or a day as the server stores it, whatever keyboard typed it (Core's Util.asciiDigits). */
  function digits(text) {
    return String(text).replace(/[۰-۹٠-٩\u0966-\u096f\uff08\uff09\uff0b\uff0d\uff0e\uff10-\uff19\u2212\u30fc]/g, function (c) {
      c = c.charCodeAt(0);
      return c > 0xff00 ? String.fromCharCode(c - 0xfee0) : c > 0x2000 ? '-' : String((c > 0x960 ? c - 6 : c) & 15);
    });
  }
  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }

  /** With words of the workspace's in it: they run in their own direction, wherever the form's language starts its lines. */
  function own(tag, cls, text) {
    var node = make(tag, cls);
    node.appendChild(make('bdi', '', text)).dir = 'auto';
    return node;
  }

  // ─── Days, in the language's own calendar ───
  // Jalali in Persian, Gregorian in every other language; `Intl` knows both.
  function calendarOf(locale) { return locale === 'fa' ? 'persian' : 'gregory'; }
  function partsOf(at, calendar) {
    var out = {};
    new Intl.DateTimeFormat('en-US', { calendar: calendar, timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' })
      .formatToParts(at).forEach(function (p) { out[p.type] = parseInt(p.value, 10); });
    return out;
  }
  /** The day as 2026-12-26, or '' when the calendar has no such day (never moved to another). */
  function toIso(year, month, day, calendar) {
    var persian = calendar === 'persian';
    // Close to it, then the day that reads the same in that calendar.
    var near = persian ? Date.UTC(year + 621, 2, 21) + ((month - 1) * 30.5 + day - 1) * DAY : Date.UTC(year, month - 1, day);
    for (var i = -4; i <= 4; i++) {
      var at = new Date(Math.floor(near / DAY) * DAY + i * DAY);
      if (isNaN(at.getTime())) return '';
      var p = partsOf(at, calendar);
      if (p.year === year && p.month === month && p.day === day) {
        var iso = at.toISOString().slice(0, 10);
        return iso >= '1900-01-01' && iso <= '2100-12-31' ? iso : '';
      }
    }
    return '';
  }

  function create(o) {
    if (!o || !o.form || !o.form.fields) return null;
    var uid = 'gf' + (++serial) + '-';
    var w = o.words || {};
    var node = make('div', 'gs-form');
    var fields = [];   // what is drawn: { f, row, get, put, bad, focus, error }
    var alertEl, noteEl, submitBtn, cancelBtn;
    var kept = {};     // what was entered, across a change of language or of the form
    var files = {};    // field id -> { file, name, state: 'up' | 'fail' | 'done', why, id, stop }
    var busy = false, gone = false, note = '';

    function say(key) { return w[key] || ''; }
    function changed() {
      kept = values();
      if (o.onChange) o.onChange(kept);
    }

    // ─── One field ───
    function row(f) {
      var one = { f: f, id: uid + f.id };
      var grouped = f.type === 'radio' || f.type === 'multi_select' || f.type === 'contact_preference' || f.type === 'date';
      var ticked = f.type === 'checkbox' || f.type === 'agreement';
      var box = one.row = make(grouped ? 'fieldset' : 'div', 'gf-f');
      var label = own(grouped ? 'legend' : ticked ? 'span' : 'label', 'gf-l', f.label);
      label.id = one.id + '-l';
      if (!f.required) label.appendChild(make('span', 'gf-o', ' (' + say('optional') + ')'));
      if (!grouped && !ticked) label.htmlFor = one.id;
      if (!ticked) box.appendChild(label);

      var helpText = f.help || (f.type === 'multi_select' ? say('chooseSome') : '');
      var help = helpText ? own('p', 'gf-h', helpText) : null;
      if (help) { help.id = one.id + '-h'; if (!ticked) box.appendChild(help); }
      var err = make('p', 'gf-e');
      err.id = one.id + '-e';

      // What carries the error and the help for a screen reader.
      var said = [];
      function described(wrong) {
        var ids = (help ? help.id : '') + (wrong ? ' ' + err.id : '');
        said.forEach(function (el) {
          if (ids) el.setAttribute('aria-describedby', ids.trim()); else el.removeAttribute('aria-describedby');
          if (wrong) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid');
        });
      }
      one.error = function (code) {
        one.wrong = code || '';
        err.textContent = code ? wordOf(f, code) : '';
        described(!!code);
      };
      /** Put right. With the last of them nothing is marked, and the line that says so goes too: only its place stays, for what is being typed in must not move. */
      one.mend = function () {
        if (!one.wrong) return;
        one.error('');
        if (!fields.some(function (x) { return x.wrong; })) alertEl.style.visibility = 'hidden';
      };
      function touched() { one.mend(); changed(); }
      function control(el, on) {
        el.id = el.id || one.id;
        if (f.required && el.type !== 'radio' && !(el.type === 'checkbox' && grouped)) el.setAttribute('aria-required', 'true');
        el.addEventListener(on, touched);
        said.push(el);
        return el;
      }

      BUILD[f.type](one, box, control, label, touched, said);
      if (ticked && help) box.appendChild(help);
      box.appendChild(err);
      described(false);
      return one;
    }

    function wordOf(f, code) {
      var own = code === 'field_invalid' && { email: 'emailInvalid', phone: 'phoneInvalid', date: 'dateInvalid' }[f.type];
      return code === 'fileTooLarge' ? say(code).split('{max}').join(numeral((o.file || {}).maxMb)) : say(own || code) || say('field_invalid');
    }
    function numeral(n) { try { return new Intl.NumberFormat(o.intl || o.locale).format(n); } catch (_) { return String(n); } }

    /** Enter sends, as in any form (in a text area it is a new line), but not the one that ends a word of an input method (229: Safari's). */
    function enterSends(el) {
      el.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        submit();
      });
    }

    function textField(one, box, control) {
      var f = one.f, long = f.type === 'long_text';
      var el = make(long ? 'textarea' : 'input', 'gf-c');
      if (long) el.rows = 3;
      else {
        el.type = f.type === 'phone' ? 'tel' : f.type === 'email' ? 'email' : 'text';
        enterSends(el);
      }
      el.dir = f.type === 'phone' || f.type === 'email' ? 'ltr' : 'auto';
      if (f.contact) el.autocomplete = f.type === 'phone' ? 'tel' : f.type === 'email' ? 'email' : 'name';
      if (f.placeholder) el.placeholder = f.placeholder;
      box.appendChild(control(el, 'input'));
      one.get = function () {
        var text = el.value.trim();
        return f.type === 'phone' ? digits(text) : text;
      };
      one.put = function (v) { el.value = v == null ? '' : String(v); };
      one.bad = function (v) {
        if (Array.from(v).length > MAX[f.type]) return 'field_too_long';
        if (f.type === 'email') return EMAIL.test(v) ? '' : 'field_invalid';
        if (f.type === 'phone') return /^\+?\d{6,20}$/.test(v.replace(/[\s\-().]/g, '')) ? '' : 'field_invalid';
      };
      one.focus = function () { el.focus(); };
    }

    function option(value, text) {
      var el = make('option', '', text);
      el.value = value;
      return el;
    }
    function selectField(one, box, control) {
      var f = one.f, el = make('select', 'gf-c');
      el.appendChild(option('', f.placeholder || say('choose')));
      (f.options || []).forEach(function (opt) { el.appendChild(option(opt.id, opt.label)).dir = 'auto'; });
      box.appendChild(control(el, 'change'));
      one.get = function () { return el.value; };
      // An option that is gone leaves the field unanswered.
      one.put = function (v) { el.value = String(v || ''); if (el.selectedIndex < 0) el.value = ''; };
      one.focus = function () { el.focus(); };
    }

    function choiceField(one, box, control, label, touched, said) {
      var f = one.f, many = f.type === 'multi_select';
      var options = f.type === 'contact_preference'
        ? [['chat', 'prefChat'], ['email', 'prefEmail'], ['phone', 'prefPhone']].map(function (p) { return { id: p[0], label: say(p[1]) }; })
        : f.options || [];
      var boxes = options.map(function (opt, i) {
        var line = make('label', 'gf-p'), el = make('input');
        el.type = many ? 'checkbox' : 'radio';
        el.name = one.id;
        el.value = opt.id;
        el.id = one.id + '-' + i;
        line.appendChild(control(el, 'change'));
        line.appendChild(own('span', '', opt.label));
        box.appendChild(line);
        return el;
      });
      if (!many) {
        // One answer: the group carries the error, not each of its buttons.
        said.length = 0;
        said.push(box);
        box.setAttribute('role', 'radiogroup');
        if (f.required) box.setAttribute('aria-required', 'true');
      }
      one.get = function () {
        var on = boxes.filter(function (b) { return b.checked; }).map(function (b) { return b.value; });
        return many ? on : on[0] || '';
      };
      one.put = function (v) {
        boxes.forEach(function (b) { b.checked = many ? Array.isArray(v) && v.indexOf(b.value) >= 0 : b.value === v; });
      };
      one.focus = function () { (boxes.filter(function (b) { return b.checked; })[0] || boxes[0]).focus(); };
    }

    function tickField(one, box, control, label) {
      var f = one.f, line = make('label', 'gf-p'), el = make('input');
      el.type = 'checkbox';
      line.appendChild(control(el, 'change'));
      line.appendChild(label);
      box.appendChild(line);
      if (f.url && /^https:\/\//i.test(f.url)) {
        var link = make('a', 'gf-a', say('policy'));
        link.href = f.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.setAttribute('aria-describedby', label.id);
        box.appendChild(link);
      }
      one.get = function () { return el.checked; };
      one.put = function (v) { el.checked = v === true; };
      one.focus = function () { el.focus(); };
    }

    function dateField(one, box, control, label, touched, said) {
      var f = one.f, calendar = calendarOf(o.locale), line = make('div', 'gf-d'), parts = {};
      function part(name, el) {
        el.id = one.id + '-' + name;
        el.className = 'gf-c gf-' + name;
        parts[name] = control(el, name === 'month' ? 'change' : 'input');
        // Its name stands over it: a hint would not fit so narrow a field.
        var cell = make('label', 'gf-h gf-p' + name, say(name));
        cell.appendChild(el);
      }
      ['day', 'year'].forEach(function (name) {
        var el = make('input');
        el.type = 'text';
        el.inputMode = 'numeric';
        el.maxLength = name === 'day' ? 2 : 4;
        enterSends(el);
        part(name, el);
      });
      var month = make('select');
      month.appendChild(option('', ''));
      var names = new Intl.DateTimeFormat(o.intl || o.locale, { calendar: calendar, timeZone: 'UTC', month: 'long' });
      for (var m = 1; m <= 12; m++) {
        month.appendChild(option(String(m), names.format(new Date(toIso(calendar === 'persian' ? 1400 : 2021, m, 10, calendar) + 'T00:00:00Z'))));
      }
      part('month', month);
      // In the order the language writes a day.
      new Intl.DateTimeFormat(o.intl || o.locale, { calendar: calendar, year: 'numeric', month: 'long', day: 'numeric' }).formatToParts(new Date())
        .forEach(function (p) { if (parts[p.type]) line.appendChild(parts[p.type].parentNode); });
      ['day', 'month', 'year'].forEach(function (name) { if (!line.contains(parts[name])) line.appendChild(parts[name].parentNode); });
      box.appendChild(line);

      one.get = function () {
        var d = digits(parts.day.value.trim()), mo = month.value, y = digits(parts.year.value.trim());
        if (!d && !mo && !y) return '';
        var iso = /^\d{1,2}$/.test(d) && mo && /^\d{4}$/.test(y) ? toIso(+y, +mo, +d, calendar) : '';
        // Not a day (yet): as it was entered, so that a draft keeps it; never sent.
        return iso || [y, mo, d].join('/');
      };
      one.put = function (v) {
        var iso = /^\d{4}-\d\d-\d\d$/.test(v || ''), raw = String(v || '').split('/');
        var p = iso ? partsOf(new Date(v + 'T00:00:00Z'), calendar) : { year: raw[0], month: raw[1], day: raw[2] };
        parts.year.value = p.year || '';
        month.value = p.month || '';
        parts.day.value = p.day || '';
      };
      one.bad = function (v) {
        if (v.indexOf('/') >= 0) return 'field_invalid';
        // A day either side for the visitor's own clock, as on the server.
        var today = Date.now(), at = Date.parse(v + 'T00:00:00Z');
        if (f.range === 'past' && at > today + DAY) return 'date_past_only';
        if (f.range === 'future' && at < today - 2 * DAY) return 'date_future_only';
      };
      one.focus = function () { line.querySelector('.gf-c').focus(); };
    }

    function fileField(one, box, control, label, touched, said) {
      var f = one.f, limit = o.file || {};
      var input = make('input', 'gf-x');
      input.type = 'file';
      if (limit.accept) input.accept = limit.accept;
      // The button is the control: named by the label and its own words.
      var pick = make('button', 'gf-b');
      pick.type = 'button';
      pick.id = one.id;
      said.push(pick);
      pick.setAttribute('aria-labelledby', label.id + ' ' + one.id);
      var line = make('div', 'gf-fl'), status = make('span', 'gf-fs');
      status.setAttribute('role', 'status');
      var again = make('button', 'gf-t', say('fileRetry')), remove = make('button', 'gf-t', say('fileRemove'));
      again.type = remove.type = 'button';
      [input, pick, line].forEach(function (el) { box.appendChild(el); });
      [status, again, remove].forEach(function (el) { line.appendChild(el); });

      function draw() {
        var it = files[f.id];
        pick.textContent = say(it ? 'fileReplace' : 'fileChoose');
        status.textContent = !it ? '' : (it.name ? it.name + ' · ' : '') + (it.state === 'up' ? say('fileUploading') : it.state === 'done' ? say('fileAttached') : wordOf(f, it.why));
        line.hidden = !it;
        line.setAttribute('data-state', it ? it.state : '');
        again.hidden = !it || it.state !== 'fail' || it.why !== 'fileFailed';
      }
      function drop() {
        var it = files[f.id];
        delete files[f.id];
        if (it && it.state === 'up' && it.stop) it.stop();
      }
      function send(file) {
        drop();
        var it = files[f.id] = { file: file, name: file.name, state: 'up' };
        var accepted = !limit.accept || String(limit.accept).split(',').some(function (kind) {
          kind = kind.trim().toLowerCase();
          return !file.type || kind === file.type.toLowerCase() || (/\/\*$/.test(kind) && file.type.toLowerCase().indexOf(kind.slice(0, -1)) === 0)
            || (kind.charAt(0) === '.' && String(file.name).toLowerCase().slice(-kind.length) === kind);
        });
        function done(why, id) {
          if (files[f.id] !== it || gone) return;
          it.state = why || !id ? 'fail' : 'done';
          it.why = why || 'fileFailed';
          it.id = id;
          redraw();
          changed();
        }
        one.mend();
        if (limit.maxMb && file.size > limit.maxMb * 1048576) done('fileTooLarge');
        else if (!accepted) done('fileType');
        else if (!o.onUpload) done('fileFailed');
        else { draw(); it.stop = o.onUpload(file, done); }
      }
      // The field may have been drawn anew (another language) while a file was on its way.
      function redraw() { fields.forEach(function (x) { if (x.f.id === f.id && x.draw) x.draw(); }); }
      one.draw = draw;
      pick.addEventListener('click', function () { input.click(); });
      input.addEventListener('change', function () {
        var file = input.files && input.files[0];
        input.value = '';
        if (file) send(file);
      });
      again.addEventListener('click', function () { send(files[f.id].file); pick.focus(); });
      remove.addEventListener('click', function () { drop(); draw(); touched(); pick.focus(); });
      one.get = function () { var it = files[f.id]; return it && it.state === 'done' ? it.id : ''; };
      one.put = function (v) {
        if (v && !files[f.id]) files[f.id] = { name: '', state: 'done', id: v };
        draw();
      };
      one.held = function () { var it = files[f.id]; return !it ? '' : it.state === 'up' ? 'up' : it.state === 'fail' ? it.why : ''; };
      one.clear = drop;
      one.focus = function () { pick.focus(); };
      draw();
    }

    var BUILD = {
      short_text: textField, long_text: textField, email: textField, phone: textField,
      department: selectField, dropdown: selectField, radio: choiceField, multi_select: choiceField, contact_preference: choiceField,
      checkbox: tickField, agreement: tickField, date: dateField, attachment: fileField,
    };

    // ─── The whole form ───
    function values() {
      var out = {};
      fields.forEach(function (one) {
        var v = one.get();
        if (v === '' || (Array.isArray(v) && !v.length)) return;
        out[one.f.id] = v;
      });
      return out;
    }

    /** The line over the fields. */
    function alarm(text) {
      alertEl.style.visibility = '';
      alertEl.textContent = text;
    }

    /** Every wrong field, in order. A file on its way is not wrong: Core waits for it. */
    function findings() {
      var given = values(), known = o.has ? o.has() || {} : {}, wrong = [];
      fields.forEach(function (one) {
        var f = one.f, v = given[f.id], held = one.held && one.held();
        var code = held === 'up' ? '' : held
          || (v == null || v === false ? (f.required ? 'field_required' : '') : (one.bad && one.bad(v)) || '');
        if (!code && f.type === 'contact_preference' && (v === 'email' || v === 'phone') && !known[v]
          && !fields.some(function (x) { return x.f.type === v && given[x.f.id]; })) code = 'contact_missing';
        if (code) wrong.push({ one: one, code: code });
      });
      return wrong;
    }
    function check() {
      var wrong = findings();
      fields.forEach(function (one) { one.error(''); });
      wrong.forEach(function (x) { x.one.error(x.code); });
      alarm(wrong.length ? say('errors') : '');
      if (wrong.length) wrong[0].one.focus();
      return !wrong.length;
    }
    function submit() {
      if (busy || !o.onSubmit) return;
      // Inside another form its button answers for both.
      if (!o.actions) { o.onSubmit(values()); return; }
      if (check()) o.onSubmit(values());
    }
    function setBusy() {
      if (busy) node.setAttribute('aria-busy', 'true'); else node.removeAttribute('aria-busy');
      if (submitBtn) {
        submitBtn.disabled = busy;
        submitBtn.textContent = busy ? say('sending') : o.actions.submit;
      }
      if (cancelBtn) cancelBtn.disabled = busy;
    }

    function draw() {
      var form = o.form;
      node.textContent = '';
      if (o.dir) node.dir = o.dir;
      node.setAttribute('role', 'group');
      if (form.title) {
        var title = own('p', 'gf-title', form.title);
        title.id = uid + 'title';
        node.setAttribute('aria-labelledby', title.id);
        node.appendChild(title);
      } else node.removeAttribute('aria-labelledby');
      if (form.intro) node.appendChild(own('p', 'gf-h gf-intro', form.intro));
      noteEl = make('p', 'gf-n', note);
      noteEl.setAttribute('role', 'status');
      alertEl = make('p', 'gf-e');
      alertEl.setAttribute('role', 'alert');
      node.appendChild(noteEl);
      node.appendChild(alertEl);
      fields = form.fields.filter(function (f) { return BUILD[f.type] && (!o.only || o.only.indexOf(f.id) >= 0); }).map(row);
      fields.forEach(function (one) {
        one.put(kept[one.f.id]);
        node.appendChild(one.row);
      });
      submitBtn = cancelBtn = null;
      if (o.actions) {
        var bar = make('div', 'gf-act');
        submitBtn = make('button', 'gf-go', o.actions.submit);
        submitBtn.type = 'button';
        submitBtn.addEventListener('click', submit);
        bar.appendChild(submitBtn);
        if (o.actions.cancel) {
          cancelBtn = make('button', 'gf-t', o.actions.cancel);
          cancelBtn.type = 'button';
          cancelBtn.addEventListener('click', function () { if (o.onCancel) o.onCancel(); });
          bar.appendChild(cancelBtn);
        }
        node.appendChild(bar);
      }
      setBusy();
    }

    kept = o.values || {};
    try { draw(); } catch (_) { return null; }
    if (!fields.length) return null;

    return {
      node: node,
      values: values,
      check: check,
      /** A file on its way: the answers wait for it. */
      waiting: function () { return fields.some(function (one) { return one.held && one.held() === 'up'; }); },
      focus: function () { (fields.filter(function (one) { return one.wrong; })[0] || fields[0]).focus(); },
      set: function (to) {
        if (to.notice != null) { note = to.notice; noteEl.textContent = note; }
        if (to.busy != null) busy = !!to.busy;
        if (to.form || to.words) {
          var wrong = {};
          fields.forEach(function (one) { wrong[one.f.id] = one.wrong; });
          kept = values();
          if (to.form) fields.forEach(function (one) {
            var f = one.f, now = to.form.fields.filter(function (x) { return x.id === f.id; })[0];
            // A yes is to the sentence that was read, never to the one after it.
            if (f.type === 'agreement' && now && (now.label !== f.label || now.url !== f.url || now.purpose !== f.purpose)) delete kept[f.id];
          });
          ['form', 'words', 'locale', 'dir', 'intl', 'actions', 'only'].forEach(function (key) { if (to[key]) o[key] = to[key]; });
          w = o.words || {};
          draw();
          // A new language keeps what was said to be wrong; a changed form is checked when it is sent.
          if (!to.form || to.words) fields.forEach(function (one) { if (wrong[one.f.id]) one.error(wrong[one.f.id]); });
        } else if (to.busy != null) setBusy();
        if (to.error) {
          var hit = fields.filter(function (one) { return one.f.id === to.error.field; })[0];
          alarm(say(hit ? 'errors' : 'field_invalid'));
          if (hit) { hit.error(to.error.code); hit.focus(); }
        }
      },
      destroy: function () {
        gone = true;
        fields.forEach(function (one) { if (one.clear) one.clear(); });
        if (node.parentNode) node.parentNode.removeChild(node);
      },
    };
  }

  window.__gs_mod_form = { v: 1, create: create };
})();
