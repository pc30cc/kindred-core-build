/*!
 * Call Center widget loader (standalone, independent from chat widget).
 * Embed:
 *   <script async src="https://YOUR_DOMAIN/call-widget/l.js"
 *           workspace-id="WS_ID"></script>
 * Or with a public key:
 *   <script async src="https://YOUR_DOMAIN/call-widget/l.js"
 *           public-key="cck_..."></script>
 */
(function () {
  'use strict';
  if (window.__CC_WIDGET_LOADED__) return;
  window.__CC_WIDGET_LOADED__ = true;

  // This build's content-hashed file names. scripts/call-widget-hash.js
  // writes them in when it ships this file (esbuild `define`), from the very
  // files it ships beside it in the same image, so a name here can never
  // point at another deploy's bytes. Those files are served immutable; this
  // loader is served `no-cache` (a bodiless 304 while unchanged).
  // The raw source (the API image's copy, dev, tests) has no build: it loads
  // every file by its fixed name, versioned by the bootstrap, as before.
  var BUILD = null;
  try { BUILD = typeof __CALL_WIDGET_BUILD__ === 'string' ? JSON.parse(__CALL_WIDGET_BUILD__) : null; } catch (_) {}
  // The visitor languages' files share one hash, "<hash> ar de pt-br".
  if (BUILD && BUILD.packs) BUILD.packs.split(' ').forEach(function (id, i, all) {
    if (i) BUILD.files['runtime-i18n-' + id + '.js'] = 'runtime-i18n-' + id + '.' + all[0] + '.js';
  });

  var s = document.currentScript || (function () {
    var arr = document.getElementsByTagName('script');
    return arr[arr.length - 1];
  })();
  var src = s.src || '';
  var origin = '';
  try { origin = new URL(src).origin; } catch (_) { origin = location.origin; }

  // Same opt-in debug convention as the chat widget (window.__gs_debug /
  // localStorage 'gs:debug') — this loader previously warned unconditionally
  // on embed misconfiguration and bootstrap failures, straight to every
  // visitor's production console.
  function dwarn() {
    if (window.__gs_debug !== true && stored('gs:debug') !== '1') return;
    console.warn.apply(console, arguments);
  }

  function attribute(name) { return s.getAttribute(name) || s.getAttribute('data-' + name); }
  var workspaceId = attribute('workspace-id');
  var publicKey = attribute('public-key');
  if (!workspaceId && !publicKey) {
    dwarn('[call-widget] missing workspace-id or public-key');
    return;
  }

  var apiBase = (s.getAttribute('api-base') || origin).replace(/\/$/, '');
  var embed = (workspaceId || publicKey) + ':' + apiBase;
  var activeSessionKey = 'ccw_active_call_session:' + embed;
  var activeSession = null;
  try { activeSession = sessionStorage.getItem(activeSessionKey); } catch (_) {}

  var qs = workspaceId
    ? 'workspaceId=' + encodeURIComponent(workspaceId)
    : 'publicKey=' + encodeURIComponent(publicKey);

  var head = document.head;
  var CALL_PATH = /^\/call-widget\/([a-z0-9.-]+)$/i;
  // Unhashed fallback: the bootstrap's version of the files (raw source), or a
  // per-load token once a hashed file failed to load (a stale loader meeting
  // a newer deploy: its names are gone, the fixed names are always there).
  var fallbackSuffix = '';
  var stale = false;

  function hashedName(path) {
    return BUILD && !stale && BUILD.files[path.slice(13)]; // after '/call-widget/'
  }
  /**
   * Requests a script by this build's hashed name, then once by its fixed
   * one (`done` either way): a file the mount can do without.
   */
  function injectPath(path, done) {
    var hashed = hashedName(path);
    var fixed = origin + path + (stale ? fallbackSuffix : versionQuery());
    inject(hashed ? assetUrl(path) : fixed, hashed && fixed, done);
  }
  /** URL of one /call-widget/ file: this build's hashed copy when it has one. */
  function assetUrl(path) {
    var hashed = hashedName(path);
    return hashed ? origin + '/call-widget/' + hashed : origin + path + fallbackSuffix;
  }

  var requested = {};   // path -> true once its <script> is in the page
  var pending = 0;      // scripts requested and not yet executed
  var failed = false;   // a hashed script did not load: retry by fixed names
  var bootstrap = null;
  var mounted = false;

  // Downloads in parallel, runs in insertion order (`async = false` on a
  // script element made by a script): registry, presentation, runtime.
  function loadScripts(paths) {
    for (var i = 0; i < paths.length; i++) {
      var path = paths[i];
      if (requested[path]) continue;
      requested[path] = true;
      pending++;
      var sc = document.createElement('script');
      sc.async = false;
      sc.src = assetUrl(path);
      sc.onload = sc.onerror = settle;
      if (hashedName(path)) sc.onerror = function () { failed = true; settle(); };
      head.appendChild(sc);
    }
  }
  function settle() {
    pending--;
    if (pending === 0 && failed && !stale) {
      stale = true;
      failed = false;
      fallbackSuffix = versionQuery() + '&t=' + Date.now();
      requested = {};
      loadScripts(scriptPaths());
      return;
    }
    tryMount();
  }

  function versionToken() {
    return encodeURIComponent(String((bootstrap && (bootstrap.assets_version || bootstrap.session)) || Date.now()).slice(0, 16));
  }
  function versionQuery() { return '?v=' + versionToken(); }
  function presentationAssets() {
    return (bootstrap && bootstrap.assets) || {};
  }
  function pathOr(value, fallback) {
    return CALL_PATH.test(value) ? value : fallback;
  }
  // The engine: this build's runtime-core.js (no strings) with one
  // language's runtime-i18n-<id>.js; runtime.js (all of them) without a
  // build or once a hashed file failed. The language started at once is the
  // visitor's pick (the engine's `ccw_locale`), else the bootstrap's default
  // when it has answered; tryMount adds the one the engine asks for.
  var CORE = '/call-widget/runtime-core.js';
  /** A language's file of this build, `pt-BR` being runtime-i18n-pt-br.js (falsy: none). */
  function localePath(locale) {
    var file = 'runtime-i18n-' + String(locale).toLowerCase() + '.js';
    return BUILD && BUILD.files[file] && '/call-widget/' + file;
  }
  function guessedLocale() {
    var i = (bootstrap && bootstrap.i18n) || {};
    var l = stored('ccw_locale');
    return l && (!i.available_locales || i.available_locales.indexOf(l) >= 0) ? l : i.default_locale;
  }
  function scriptPaths() {
    var a = presentationAssets();
    var core = hashedName(CORE);
    var paths = [
      pathOr(a.presentation_registry_url, '/call-widget/presentation-registry.js'),
      pathOr(a.presentation_script_url, '/call-widget/presentation-default.js'),
      core ? CORE : '/call-widget/runtime.js',
    ];
    var lang = core && localePath(guessedLocale());
    if (lang) paths.push(lang);
    return paths;
  }

  /** One script, async; its fallback URL once if it fails; `done` either way. */
  function inject(src, fallback, done, sdk) {
    var sc = document.createElement('script');
    sc.async = true;
    if (sdk) sc.setAttribute('data-cc-livekit-sdk', '1');
    sc.src = src;
    sc.onload = done;
    sc.onerror = function () { sc.remove(); if (fallback) inject(fallback, null, done, sdk); else done(); };
    head.appendChild(sc);
  }

  /** `load(done)` when it is asked for and `ready()` is not true yet; callers meanwhile share one load, and each hears `ready()`. */
  function shared(ready, load) {
    var waiting = null;
    return function (cb) {
      if (ready()) { cb(true); return; }
      if (waiting) { waiting.push(cb); return; }
      waiting = [cb];
      load(function () {
        var all = waiting;
        waiting = null;
        all.forEach(function (fn) { fn(ready()); });
      });
    };
  }

  // Media is only needed after a visitor enters a call. Keep the 159 KiB
  // SDK out of the host page's initial load and share concurrent requests.
  // This build's hashed copy (the chat widget's file: one cache entry for
  // both widgets); the fixed name when there is none, or once if it fails.
  var ensureLiveKitSdk = shared(function () { return !!(window.LivekitClient || window.LiveKit); }, function (done) {
    var fixed = origin + '/call-widget/vendor/livekit-client.umd.min.js';
    if (BUILD && BUILD.livekit && !stale) inject(origin + BUILD.livekit, fixed, done, 1);
    else inject(fixed, null, done, 1);
  });

  // The panel module (presentation-default-panel.js) is not a page-load
  // file: the presentation asks for it on the visitor's first intent (a
  // hover, a focus, a press) or for a call being restored. This build's
  // hashed copy, then once the fixed name as a new element; after both fail
  // the next intent tries again. Concurrent requests share one load.
  var ensurePanel = shared(function () { return !!window.__ccw_panel; }, function (done) {
    injectPath(pathOr(presentationAssets().presentation_panel_script_url, '/call-widget/presentation-default-panel.js'), done);
  });
  // A language the visitor switches to that the core was not run with (the
  // engine's `loadLocale`): this build's copy, then once the fixed name.
  function ensureLocale(locale, cb) {
    var path = localePath(locale);
    if (path) injectPath(path, cb); else cb();
  }

  function tryMount() {
    if (mounted || !bootstrap || pending > 0) return;
    var w = window.CallCenterWidget;
    if (!w || !w.mount) return;
    // The core's language for this bootstrap, before it mounts (once: a
    // file that ran without it mounts anyway, as the full engine would). One
    // asked for already and still missing: the engine names another.
    for (var i = 0; i < 2 && w.missingLocale; i++) {
      var lang = localePath(w.missingLocale(bootstrap));
      if (lang && !requested[lang]) { loadScripts([lang]); return; }
    }
    mounted = true;
    w.mount({
      apiBase: apiBase,
      origin: origin,
      assetsVersion: versionToken(),
      // Older runtimes/presentations build their stylesheet URLs from this.
      runtimeAssetSuffix: stale ? fallbackSuffix : versionQuery(),
      assetUrl: assetUrl,
      fontsUrl: (BUILD && BUILD.fonts && !stale) ? origin + BUILD.fonts : null,
      activeSessionKey: activeSessionKey,
      bootstrap: bootstrap,
      loadLiveKitSdk: ensureLiveKitSdk,
      loadPanel: ensurePanel,
      loadLocale: ensureLocale,
    });
    // The workspace has texts of its own in more than one language: the file
    // that brings them when the visitor switches (named with the
    // languages' own files: one hash for them all).
    if (bootstrap.content_languages) injectPath('/call-widget/runtime-i18n-content.js', function () {});
  }

  // A built loader starts the UI files without waiting for the bootstrap
  // (they are immutable, so a returning visitor has them already), but not
  // early inside the host page's load: a script requested before the page's
  // load event delays that event by its whole download. So: at once when the
  // page has already loaded, else at the page's load event or when the
  // bootstrap answers, whichever comes first. A bootstrap that answers
  // before the load event therefore still starts them inside it, as every
  // loader before the build did (the launcher needs them; a returning
  // visitor's cached files cost that event nothing). The bootstrap itself is
  // a fetch(), which never delays it.
  // Not where this browser last heard "disabled": a switched-off widget
  // costs the host page nothing but the bootstrap.
  var offKey = 'ccw_off:' + embed;
  /** A localStorage value: read, or written ('' removes it). */
  function stored(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key);
      if (value) localStorage.setItem(key, value); else localStorage.removeItem(key);
    } catch (_) {}
    return null;
  }

  // A browser that keeps no cookie of ours (Safari, Brave) is the same
  // visitor on its next page through the signed credential the bootstrap
  // answers with (server/services/widget/visitorIdentity.ts). It is kept where
  // the chat widget keeps it, so the two are one visitor as with the cookie,
  // and what clears it there clears it here. The chat widget's own answer
  // always wins: written only while the key still holds what was sent.
  // An embed by public key learns its workspace from the bootstrap.
  var wsKey = 'ccw_ws:' + publicKey;
  var visitorKey = 'gs:vc:' + (workspaceId || stored(wsKey));
  var sentVisitor = stored(visitorKey);
  // A call to restore opens its panel at mount: its module starts together
  // with the page-load files (same moment, not counted by the mount).
  function startFiles() {
    loadScripts(scriptPaths());
    if (activeSession) ensurePanel(function () {});
  }
  function early() { if (BUILD && !stored(offKey)) startFiles(); }
  if (document.readyState === 'complete') early();
  else window.addEventListener('load', early);

  var bootstrapHeaders = { 'Accept': 'application/json' };
  if (activeSession) bootstrapHeaders['x-cc-active-call'] = activeSession;
  if (sentVisitor) bootstrapHeaders['x-widget-visitor'] = sentVisitor;
  // A rate limit, a server error or no answer at all is asked again, once,
  // after the server's Retry-After (at most 10 s; 2 s when it names none)
  // plus a random half second, so visitors do not come back in step.
  var bootstrapRetried = false;
  function retryBootstrap(seconds) {
    if (bootstrapRetried) return false;
    setTimeout(requestBootstrap, Math.min(seconds > 0 ? seconds * 1000 : 2000, 10000) + Math.floor(Math.random() * 500));
    return (bootstrapRetried = true);
  }
  function requestBootstrap() {
    fetch(apiBase + '/api/call-widget/bootstrap?' + qs + '&locale=' + (stored('ccw_locale') || ''), {
      credentials: 'include',
      headers: bootstrapHeaders,
    })
      .then(function (r) {
        var answer = { ok: r.ok, status: r.status, retryAfter: r.headers.get('Retry-After') };
        return r.json().then(
          function (j) { answer.body = j; return answer; },
          function () { answer.ok = false; return answer; }
        );
      }, function (err) { return { status: 0, error: err }; })
      .then(function (resp) {
        var body = resp.body || {};
        if (!resp.ok || body.status !== 'ok') {
          // No answer at all is asked again without the visitor: an API that
          // does not take the header (a rollback) refuses it before it is sent.
          if (!resp.status) {
            delete bootstrapHeaders['x-widget-visitor'];
            sentVisitor = null;
          }
          var passing = !resp.status || resp.status === 429 || resp.status >= 500;
          if (passing && retryBootstrap(resp.retryAfter || body.retry_after || body.retryAfter)) return;
          // Switched off, unknown workspace or a site not allowed: remember
          // it (not a server error, a rate limit or no answer, which pass).
          if (resp.body && !passing) stored(offKey, '1');
          if (body.status === 'disabled') return; // silent: globally disabled
          dwarn('[call-widget] bootstrap failed', resp);
          return;
        }
        bootstrap = resp.body;
        stored(offKey, '');
        if (!workspaceId) {
          stored(wsKey, body.workspace_id);
          visitorKey = 'gs:vc:' + body.workspace_id;
        }
        // '' where the cookie arrives; an older API answers none: nothing is written.
        if (stored(visitorKey) === sentVisitor) stored(visitorKey, body.visitor_credential);
        if (!BUILD) fallbackSuffix = versionQuery();
        // A template whose files this build did not start (raw source, or a
        // template naming another script) is requested now; a module already
        // on its way is shared, not asked again.
        startFiles();
        tryMount();
      })
      .catch(function (err) {
        dwarn('[call-widget] bootstrap failed', err);
      });
  }
  requestBootstrap();
})();
