/**
 * Core's part for the visitor's choice of language (docs/visitor-widget/P2A.md
 * §7).
 *
 * Loaded only where /config has languages to choose from
 * (`config.modules['part-lang']`), with the files of the first open. Core's
 * seam for it (`corePart` in runtime.js) answers for it until it is in, and
 * for good where it is not. The parameters of create() are Core's own
 * variables, in the order Core gives them
 * (src/test/widget/runtimeParts.test.ts).
 */
(function () {
  'use strict';

  window['__gs_mod_part-lang'] = {
    v: '5a5e',
    create: function (
      Util, ModuleLoader, I18n, ext, ownText, resolvePresentation, treeOf, everyIn, Presentation, ctx, config, shell,
      shadowRoot, t, say, panel, body, langOptions, langSwitch, langShell, langMade, langFrame, shellVm, brandName, msgInput,
      typingLabel, emojiPickerEl, replyPreviewAuthorEl, core, home, shellStore, attachmentStore, conversationsStore,
      callSurfaceStore, departmentStore, chatUI, kbUI, notify, presence, renderBody, renderHome, switchTab, dressPanel,
      applyComposerState, syncAttachButton, syncJumpButton, renderAttachmentPreview, renewHeadLines, callHost, renderCallHost,
      resolveDepartmentMode, mapConversationVm
    ) {
  /** Do two trees (their elements in order) hold the same elements? */
  function sameShape(a, b) {
    return a.length === b.length && a.every(function (el, i) {
      return el.tagName === b[i].tagName && el.children.length === b[i].children.length;
    });
  }
  /**
   * The words of a markup already on screen, in another language: `live` its
   * elements as they were made, `was` and `next` the same markup fresh in the
   * old and in the new language (sameShape). Only what differs between the
   * two is written, and only where the page still says the old one: what
   * Core, a module or the visitor put there since stays theirs.
   */
  function relabel(live, was, next) {
    live.forEach(function (el, i) {
      var a = was[i];
      var b = next[i];
      var names = {};
      [a, b].forEach(function (x) { Array.prototype.forEach.call(x.attributes, function (at) { names[at.name] = 1; }); });
      Object.keys(names).forEach(function (n) {
        var old = a.getAttribute(n);
        var to = b.getAttribute(n);
        if (old === to || el.getAttribute(n) !== old) return;
        if (to === null) el.removeAttribute(n); else el.setAttribute(n, to);
      });
      if (a.childNodes.length === b.childNodes.length && el.childNodes.length === a.childNodes.length) {
        Array.prototype.forEach.call(a.childNodes, function (node, j) {
          var there = el.childNodes[j];
          var to = b.childNodes[j];
          if (node.nodeType === 3 && to.nodeType === 3 && there.nodeType === 3 && there.nodeValue === node.nodeValue && to.nodeValue !== node.nodeValue) there.nodeValue = to.nodeValue;
        });
      } else if (!a.children.length && el.textContent === a.textContent) el.textContent = b.textContent;
    });
  }

    // ─── The visitor's language (`config.language`, docs/visitor-widget/P2A.md §7) ───
    // The selector is runtime-lang.js's, asked for with its stylesheet once
    // home is drawn in an open panel, and stands at the end of home. A switch
    // asks the server for the widget in the other language and says what is on
    // screen anew where it stands: the visitor, the conversation, what they
    // wrote, chose or are sending are never touched.
    var langUi = null;       // the selector, once it and its stylesheet settled
    var langAsked = null;    // what waits for it, while it is on its way
    var langHeld = false;    // a repaint of home waits for the list to close
    var langPick = 0;        // the latest pick: an older one's answer is dropped
    var langBusy = false;
    var langCurrent = config.language.id;
    function langWords() { return { title: t('langTitle'), change: t('langChange'), failed: t('langFailed') }; }
    function langListOpen() { return !!langUi && !!langUi.node.querySelector('[aria-expanded="true"]'); }
    function focusLanguage() {
      var button = langUi && langUi.node.isConnected && langUi.node.querySelector('button');
      try { if (button) button.focus({ preventScroll: true }); } catch (_) {}
    }
    /** The selector for `then(ui)`; never called when the module or its stylesheet does not come. */
    function withLanguageUi(then) {
      if (langUi) { then(langUi); return; }
      if (langAsked) { langAsked.push(then); return; }
      langAsked = [then];
      var mod = null;
      var styled = false;
      function settle() {
        if (!mod || !styled || langUi) return;
        langUi = mod.create({
          options: langOptions, current: langCurrent, words: langWords(), onPick: pickLanguage,
          // Home's repaint that waited for the list (not under the pick itself:
          // the focus is on its way back to the button).
          onToggle: function (open) {
            if (open || !langHeld) return;
            setTimeout(function () {
              if (!langHeld || langListOpen()) return;
              langHeld = false;
              if (shellStore.get().activeTab === 'home') renderHome();
            }, 0);
          },
        });
        langUi.set({ busy: langBusy });
        langAsked.forEach(function (fn) { fn(langUi); });
      }
      (function link(href) {
        if (!href) return;
        var el = document.createElement('link');
        el.rel = 'stylesheet';
        el.setAttribute('data-gs-lang', '');
        el.onload = function () { styled = true; settle(); };
        // By its content hash, else by its canonical name (moduleSources).
        el.onerror = function () {
          if (el.parentNode) el.parentNode.removeChild(el);
          if (href === config.language.styleUrl) link(ctx.assetBase + '/widget/runtime-lang.css?v=' + encodeURIComponent(config.loaderVersion || 'dev'));
        };
        el.href = href;
        shadowRoot.appendChild(el);
      })(config.language.styleUrl);
      ModuleLoader.loadFor(ctx, 'lang', 'runtime-lang.js', function (m) {
        mod = m && m.v === 1 && typeof m.create === 'function' ? m : null;
        settle();
      });
    }
    function placeLanguage() {
      if (!langSwitch || !shellStore.get().isOpen || shellStore.get().activeTab !== 'home') return;
      if (!langUi) { if (!langAsked) withLanguageUi(placeLanguage); return; }
      var scroller = body && body.querySelector('.wy-home-scroll');
      if (!scroller || scroller.closest('.wy-skeleton')) return;
      if (scroller.lastChild !== langUi.node) scroller.appendChild(langUi.node);
    }
    /** `url` (or, when that fails, its canonical name) run once as a script; `done(ok)`. */
    function loadLanguageFile(id, url, done) {
      if (I18n.has(id)) { done(true); return; }
      // Only from where this widget's own files come.
      function originOf(u) { try { return new URL(u, window.location.href).origin; } catch (_) { return ''; } }
      var from = originOf(url);
      if (!url || !from || (from !== originOf(config.modules.lang) && from !== originOf(ctx.assetBase || config.modules.lang))) { done(false); return; }
      function end(ok) { done(ok && I18n.has(id)); }
      (function inject(src, canonical) {
        var script = document.createElement('script');
        script.src = src;
        script.async = true;
        script.onload = function () { end(true); };
        script.onerror = function () {
          if (script.parentNode) script.parentNode.removeChild(script);
          if (canonical !== src) inject(canonical, canonical); else end(false);
        };
        document.head.appendChild(script);
      })(url, String(url).replace(/\.[0-9a-f]{6,16}\.js$/, '.js?v=' + encodeURIComponent(config.loaderVersion || 'dev')));
    }
    /** The template's faces for `locale`, as the loader waits for them before a first paint (half a second at most). */
    function prepareLanguage(locale) {
      var registry = window.__gs_presentation_registry;
      var desc = registry && registry.resolve(config.templateId);
      var mod = desc && window[desc.globalKey];
      try { return Promise.resolve(mod.prepare({ locale: locale, templateId: config.templateId })).catch(function () {}); }
      catch (_) { return Promise.resolve(); }
    }
    /** Asks for the widget in language `id` and speaks it; a newer pick makes this one stale. */
    function pickLanguage(id) {
      // The recording's bar and its file belong to the language they began in.
      if (!langSwitch || core.recordingActive || core.recordPending || !langOptions.some(function (o) { return o.id === id; })) return;
      if (id === langCurrent && !langBusy) return;
      var my = ++langPick;
      var fresh = null;
      setLangBusy(true);
      function stale() { return my !== langPick; }
      // Its whole way, the answer and the file: one that never comes must not keep the list shut.
      var timer = setTimeout(function () { failed(new Error('timeout')); }, 15000);
      function failed(e) {
        clearTimeout(timer);
        if (stale()) return;
        langPick++;
        Util.warn('language switch failed', e && e.message);
        langBusy = false;
        if (langUi) langUi.set({ busy: false, error: true });
        // Its own note is an alert; without the selector on screen, said here.
        if (!langUi || !langUi.node.isConnected) say(t('langFailed'));
      }
      ctx.fetchWith(ctx.apiBase + '/api/widget/config?workspace_id=' + encodeURIComponent(ctx.workspaceId) + '&ui_language=' + encodeURIComponent(id), { method: 'GET' })
        .then(function (r) { if (!r.ok) throw new Error('config_failed_' + r.status); return r.json(); })
        .then(function (body) {
          // Another language than the one asked for: it is not offered any more.
          if (!body || !body.language || body.language.id !== id) throw new Error('language_not_offered');
          fresh = body;
          if (stale()) return;
          return Promise.all([
            new Promise(function (resolve, reject) {
              loadLanguageFile(id, body.language.packUrl, function (ok) { if (ok) resolve(); else reject(new Error('language_file')); });
            }),
            prepareLanguage(id),
          ]);
        })
        .then(function () {
          if (stale()) return;
          clearTimeout(timer);
          if (core.recordingActive || core.recordPending || !speak(fresh)) throw new Error('language_markup');
          try { window.localStorage.setItem('gs:lang:' + ctx.workspaceId, id); } catch (_) {}
          setLangBusy(false);
          say(t('langChanged'));
        })
        .catch(failed);
    }
    function setLangBusy(on) {
      langBusy = on;
      if (langUi) langUi.set({ current: langCurrent, words: langWords(), busy: on, error: false });
    }
    // What of /config is in a language, and nothing else of it.
    var LANG_KEYS = ['locale', 'widgetLanguage', 'language', 'launcherText', 'welcomeMessage', 'availability', 'teamMembers',
      'platformBrandName', 'platformName', 'poweredBy', 'templateOptions', 'homeCards', 'greetingMessage',
      'replyTimeText', 'placeholderText', 'offlineMessage', 'fab', 'forms', 'flows', 'shop', 'tickets', 'controls', 'calls'];
    /** The workspace's words that are kept elsewhere: the engine's rules (it holds the list, so each is changed in place), the hand-over's line. */
    function speakContent(fresh) {
      if (config.aiAgent && fresh.aiAgent) config.aiAgent.handoffPrechatMessageLocalized = fresh.aiAgent.handoffPrechatMessageLocalized;
      var said = {};
      ((fresh.smart || {}).rules || []).forEach(function (rule) { said[rule.id] = rule.content_config; });
      ((config.smart || {}).rules || []).forEach(function (rule) { if (said[rule.id]) rule.content_config = said[rule.id]; });
      core.ownPlaceholder = String(config.placeholderText || '').trim();
    }
    /** The departments' names in the new language; those on screen stay until they are here, and what is on its way is in the old one. */
    function renameDepartments() {
      var s = departmentStore.get();
      var asked = ['chat', 'audio', 'video'].filter(function (ch) {
        return s._inflight[ch] || (s.modes[ch] && (s.modes[ch].visible_departments || []).length);
      });
      if (!asked.length) return;
      departmentStore.set({ _inflight: {} });
      asked.forEach(function (ch) { resolveDepartmentMode(ch, true); });
    }
    /** Speaks the language of `fresh` (its /config) from now on; false, with nothing changed, when the template's markup is another in it. */
    function speak(fresh) {
      var from = ctx.locale;
      var pickerHtml = function () { return emojiPickerEl && emojiPickerEl.children.length && Presentation.emojiPickerHtml ? Presentation.emojiPickerHtml() : ''; };
      var was = Object.assign({ picker: everyIn(treeOf(pickerHtml())) }, langMade);
      var before = {};
      LANG_KEYS.concat('words', 'ownWords', 'dir', 'intl', 'point').forEach(function (k) { before[k] = config[k]; });
      LANG_KEYS.forEach(function (k) { config[k] = fresh[k]; });
      ctx.locale = shellVm.locale = fresh.locale;
      var next = resolvePresentation(ctx, t);
      var shape = {
        shell: everyIn(treeOf(next.shellHtml(shellVm))), frame: everyIn(treeOf(next.chatFrameHtml ? next.chatFrameHtml(shellVm) : '')),
      };
      if (!sameShape(was.shell, shape.shell) || !sameShape(was.frame, shape.frame) || langShell.length !== was.shell.length || langFrame.length !== was.frame.length) {
        Object.assign(config, before);
        ctx.locale = shellVm.locale = from;
        return false;
      }
      langSwitch.swap(next);
      langMade = shape;
      langCurrent = ctx.language.current = fresh.language.id;
      speakContent(fresh);
      relabel(langShell, was.shell, shape.shell);
      relabel(langFrame, was.frame, shape.frame);
      if (was.picker.length) {
        var picker = everyIn(treeOf(pickerHtml()));
        var shown = everyIn(emojiPickerEl);
        if (sameShape(was.picker, picker) && shown.length === picker.length) relabel(shown, was.picker, picker);
      }
      dressPanel();
      panel.setAttribute('aria-label', brandName || t('chat'));
      core.welcomeMessage = config.welcomeMessage || t('welcomeFallback');
      home.language();
      // The composer's own text: the owner's, else the template's.
      var fieldAt = langFrame.indexOf(msgInput);
      var fieldText = core.ownPlaceholder ? ownText(core.ownPlaceholder, ctx.locale) : fieldAt < 0 ? '' : shape.frame[fieldAt].getAttribute('placeholder') || '';
      if (msgInput && core.ownPlaceholder) {
        msgInput.setAttribute('placeholder', fieldText);
        if (msgInput.hasAttribute('aria-label')) msgInput.setAttribute('aria-label', core.ownPlaceholder);
      }
      if (typingLabel) typingLabel.textContent = I18n.translate(from, ctx.locale, typingLabel.textContent) || typingLabel.textContent;
      // What waits in the composer (their own words quoted too), the connection's line, the call.
      if (core.pendingQuote && core.pendingQuote.author === I18n.t(from, 'you')) {
        core.pendingQuote.author = t('you');
        if (replyPreviewAuthorEl) replyPreviewAuthorEl.textContent = core.pendingQuote.author;
      }
      var pending = attachmentStore.get();
      if (pending.status === 'error' && pending.why) attachmentStore.set({ error: pending.why() }); else renderAttachmentPreview();
      notify.relabel();
      relabelCall(from);
      // The list's lines are worded when it is read; what was seen since stays seen.
      var items = conversationsStore.get().items || [];
      if (items.length && core.convRows.length) {
        conversationsStore.set({ items: items.map(function (it) {
          var row = core.convRows.filter(function (r) { return r.id === it.id; })[0];
          return row ? Object.assign(mapConversationVm(row), { unreadCount: it.unreadCount }) : it;
        }) });
      }
      presence.apply(config.availability);
      renewHeadLines();
      applyComposerState();
      syncAttachButton();
      syncJumpButton();
      ext('language', fieldText);
      chatUI.forms.language();
      chatUI.shop.language();
      ctx.flows.language();
      ctx.tickets.language();
      ctx.controls.language();
      ctx.tabs.language();
      ctx.calls.language();
      // The questions the AI offers and the help list are asked for again.
      chatUI.x[0].loaded = false;
      kbUI.reread();
      renameDepartments();
      if (shell && typeof shell.onLanguage === 'function') { try { shell.onLanguage(); } catch (_) { /* its own */ } }
      // The view on screen, at the place it was read to.
      var scroller = body && body.querySelector('.wy-home-scroll, .wy-list-scroll');
      var at = scroller && scroller.scrollTop;
      langHeld = false;
      renderBody();
      scroller = at && body.querySelector('.wy-home-scroll, .wy-list-scroll');
      if (scroller) scroller.scrollTop = at;
      return true;
    }
    /** The call on screen, said in the new language where it stands: its video, sound and controls stay. */
    function relabelCall(from) {
      var host = callHost();
      var cs = callSurfaceStore.get();
      var surface = host && host.querySelector('[data-call-surface]');
      if (!surface) return;
      // (Ended, it is drawn anew: nothing plays in it.)
      if (cs.phase === 'ended' || cs.phase === 'failed') surface.removeAttribute('data-call-sig');
      else everyIn(surface).forEach(function (el) {
        ['aria-label', 'title'].forEach(function (n) {
          var to = I18n.translate(from, ctx.locale, el.getAttribute(n));
          if (to) el.setAttribute(n, to);
        });
      });
      renderCallHost();
    }
    /**
     * The visitor's language for whatever else offers it (null while there is
     * nothing to choose): the choices, the one in use, `open()` shows the
     * list, `pick(id)` changes it.
     */
    ctx.language = {
      options: langOptions,
      current: langCurrent,
      open: function () {
        switchTab('home');
        withLanguageUi(function (ui) { placeLanguage(); if (ui.node.isConnected) ui.open(); });
      },
      pick: pickLanguage,
    };

    return {
      place: placeLanguage,
      /** Home is not painted anew under the open list: it is once that closes. */
      hold: function () {
        if (!langListOpen()) return false;
        langHeld = true;
        return true;
      },
      listOpen: langListOpen,
      /** The focus is in the selector. */
      focused: function () { return !!langUi && langUi.node.contains(shadowRoot.activeElement); },
      focus: focusLanguage,
      /** The selector while it stands in `scroller`: what else home ends with goes before it. */
      at: function (scroller) { return langUi && langUi.node.parentNode === scroller ? langUi.node : null; },
    };
    },
  };
})();
