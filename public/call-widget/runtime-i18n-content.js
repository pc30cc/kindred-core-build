/**
 * The workspace's own texts (its name, its departments, the form, its own
 * words) in the language the visitor switches to. l.js asks for this file
 * once the widget is mounted, and only where some are published in another
 * language (the bootstrap's `content_languages`; docs/visitor-widget/P2D.md §5.4).
 *
 * The texts are asked for first, then laid over the bootstrap, which the
 * engine reads, once it speaks that language: one whose file does not load
 * keeps the texts it had. The last pick wins; without an answer in 1.5 s the
 * engine switches, and the texts follow.
 *
 * Built, it carries the one hash the visitor languages' files share
 * (scripts/call-widget-hash.js).
 */
(function () {
  'use strict';
  var widget = window.CallCenterWidget;
  // The engine reads this very object.
  var bootstrap = widget.bootstrap;
  var set = widget.setLocale;
  var wanted = widget.locale;
  var texts = null;

  function lay(t) {
    var config = bootstrap.config;
    var had = { departments: bootstrap.departments, display_name: config.display_name, form: config.pre_call_form_schema, custom_texts: config.custom_texts };
    bootstrap.departments = t.departments;
    config.display_name = t.display_name;
    config.pre_call_form_schema = t.form;
    config.custom_texts = t.custom_texts;
    return had;
  }

  widget.setLocale = function (to) {
    var timer;
    function go(answer) {
      clearTimeout(timer);
      if (wanted !== to) return;
      texts = answer || texts;
      // Before the engine draws: the launcher is drawn once per language.
      var had = texts && lay(texts);
      set.call(widget, to);
      if (!had) return;
      // (Not yet: the engine is loading the language's file, and calls again.)
      if (widget.locale === to) texts = null; else lay(had);
    }
    if (wanted === to) { go(null); return; }
    // The engine's own too: an earlier pick's file, still on its way, is not spoken.
    widget.wantedLocale = wanted = to;
    texts = null;
    timer = setTimeout(function () { go(null); }, 1500);
    fetch(widget.apiBase + '/api/call-widget/content?workspaceId=' + encodeURIComponent(bootstrap.workspace_id) + '&locale=' + encodeURIComponent(to))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(go, function () { go(null); });
  };
})();
