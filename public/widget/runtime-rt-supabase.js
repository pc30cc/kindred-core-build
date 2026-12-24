/**
 * Widget Module: Realtime — Supabase Realtime driver.
 *
 * Consumes the SAME envelope shape
 * (`{ type: 'message' | 'typing' | 'seen', payload: {...} }`) used by
 * Centrifugo end-to-end, so the widget UI consumes one stable contract.
 *
 * SECURITY — Supabase Broadcast channels are public (anon key, no Supabase
 * Auth), so the canonical channel name (`ws:<workspace_id>:conv:<cid>`) is
 * NEVER joined directly: it is guessable. The server publishes on an
 * unguessable HMAC-derived topic and hands it out only via
 * POST /api/realtime/subscribe (`transport: 'supabase'`), after checking the
 * widget session AND that this visitor (signed HttpOnly cookie) owns the
 * conversation. No topic → no realtime for that conversation; polling
 * remains the safety net.
 *
 * Loads `@supabase/supabase-js` from a public CDN (esm.sh) on demand.
 * The anon key is already a public/publishable key — exposing it to the
 * widget is safe; service-role keys are NEVER sent to the browser.
 *
 * Drop-in for the same hook contract as runtime-rt-centrifugo.js:
 *   create(ctx, resolved, hooks) → driver
 *   driver: connect / disconnect / subscribeConversation /
 *           unsubscribeConversation / sendTyping /
 *           getCapabilities / hasCapability / getDriverName
 *
 * `resolved` must contain:
 *   { vendor: 'supabase', supabase_url, anon_key, capabilities? }
 */
(function () {
  'use strict';

  // Self-host friendly: never hardcode a third-party CDN. Operators that
  // want the Supabase realtime driver MUST expose the supabase-js bundle
  // from one of these sources, in order:
  //   1. window.__gs_supabase_client_factory          (already loaded)
  //   2. window.__gs_supabase_js_url                  (runtime override
  //      injected by the loader/runtime, e.g. the asset CDN configured in
  //      widget_platform_settings)
  //   3. <script data-supabase-js-url="…">           (data attribute on
  //      this asset's <script> tag, set by the loader when it knows the
  //      asset base URL)
  // If none of those resolve, the driver fails fast and the runtime falls
  // back to polling rather than pulling code from an unaudited third-party
  // origin (esm.sh / unpkg / jsDelivr).
  // An absolute https address (http only on this machine), as the browser
  // reads it: the module script below imports it, so nothing else (a
  // quote, a `javascript:` or relative address) may reach its source.
  function moduleUrl(raw) {
    try {
      var u = new URL(String(raw));
      if (u.protocol === 'https:' || (u.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(u.hostname))) return u.href;
    } catch (_) {}
    return null;
  }
  function resolveSupabaseJsUrl() {
    if (typeof window.__gs_supabase_js_url === 'string' && window.__gs_supabase_js_url) {
      return moduleUrl(window.__gs_supabase_js_url);
    }
    var scripts = document.getElementsByTagName('script');
    for (var i = 0; i < scripts.length; i++) {
      var s = scripts[i];
      if (!s || !s.getAttribute) continue;
      var attr = s.getAttribute('data-supabase-js-url');
      if (attr) return moduleUrl(attr);
    }
    return null;
  }
  var loadingClientLib = null;

  function loadSupabaseClient() {
    if (window.__gs_supabase_client_factory) {
      return Promise.resolve(window.__gs_supabase_client_factory);
    }
    if (loadingClientLib) return loadingClientLib;
    var supabaseJsUrl = resolveSupabaseJsUrl();
    if (!supabaseJsUrl) {
      // No self-hosted bundle URL configured — refuse to load from any
      // third-party CDN. Caller should fall back to polling.
      loadingClientLib = Promise.reject(new Error('supabase_js_url_unconfigured'));
      return loadingClientLib;
    }
    loadingClientLib = new Promise(function (resolve, reject) {
      // Use dynamic import via a module script — works in all evergreen browsers.
      var s = document.createElement('script');
      s.type = 'module';
      s.textContent =
        'import { createClient } from ' + JSON.stringify(supabaseJsUrl) + ';' +
        'window.__gs_supabase_client_factory = createClient;' +
        "window.dispatchEvent(new Event('__gs_supabase_lib_ready'));";
      var done = false;
      function onReady() {
        if (done) return;
        done = true;
        window.removeEventListener('__gs_supabase_lib_ready', onReady);
        if (window.__gs_supabase_client_factory) {
          resolve(window.__gs_supabase_client_factory);
        } else {
          reject(new Error('supabase_lib_missing'));
        }
      }
      window.addEventListener('__gs_supabase_lib_ready', onReady);
      s.onerror = function () {
        if (done) return;
        done = true;
        reject(new Error('supabase_lib_load_failed'));
      };
      // Safety timeout — fall back to polling if CDN is unreachable.
      setTimeout(function () {
        if (done) return;
        if (window.__gs_supabase_client_factory) onReady();
        else { done = true; reject(new Error('supabase_lib_timeout')); }
      }, 8000);
      document.head.appendChild(s);
    });
    return loadingClientLib;
  }

  function noop() {}

  function createSupabaseDriver(ctx, resolved, hooks) {
    var client = null;
    var manuallyClosed = false;
    var subscribedConversation = null;
    var channels = {}; // channel name → realtime channel handle
    var pendingBinds = {}; // channel name → true while its topic is being fetched
    var connected = false;

    var capabilities = Object.assign({
      driver: 'supabase',
      supportsRealtime: true,
      // Supabase Broadcast doesn't give us native typing/presence with the
      // same shape Centrifugo offers; widget treats these as best-effort.
      supportsTyping: false,
      supportsPresence: false,
      supportsHistoryLoad: true,
      supportsReconnectSignals: true,
    }, resolved.capabilities || {});

    function log() {
      if (!ctx || !ctx._log) return;
      try { ctx._log.apply(null, arguments); } catch (_) {}
    }

    function buildChannel(cid) {
      return 'ws:' + ctx.workspaceId + ':conv:' + cid;
    }

    function setState(s) {
      if (hooks.onConnectionState) hooks.onConnectionState(s);
    }

    // Widget session token — always read the CANONICAL latest value from the
    // shared token bus (same rule as the centrifugo driver).
    function currentToken() {
      try {
        var bus = (typeof window !== 'undefined') ? window.__gs_token : null;
        var t = bus && bus.get && bus.get();
        if (t) return t;
      } catch (_) {}
      return ctx.sessionToken || '';
    }

    /**
     * Ask the backend for the concrete (unguessable) topic of this
     * conversation. Resolves with the topic string, or null when the server
     * refuses (not this visitor's conversation, no secret configured, …).
     * A refused session (401/403: the token expired while the page slept)
     * is recovered once (the shared session manager), then asked again.
     */
    function fetchTopic(cid, isRetry) {
      if (typeof fetch !== 'function' || !ctx.apiBase) return Promise.resolve(null);
      var expectedPrefix = buildChannel(cid) + ':';
      var h = { 'Content-Type': 'application/json', 'X-Widget-Token': currentToken() };
      // The visitor credential, when this browser drops the dvsid cookie.
      try { if (window.__gs_token.vc) h['X-Widget-Visitor'] = window.__gs_token.vc; } catch (_) {}
      return fetch(ctx.apiBase + '/api/realtime/subscribe', {
        method: 'POST',
        credentials: 'include',
        headers: h,
        body: JSON.stringify({ workspace_id: ctx.workspaceId, conversation_id: cid, transport: 'supabase' }),
      })
        .then(function (r) {
          if (r && (r.status === 401 || r.status === 403) && !isRetry) {
            var recovered = null;
            try { recovered = ctx.recoverSession ? ctx.recoverSession() : window.__gs_token.recover(); } catch (_) { recovered = null; }
            return Promise.resolve(recovered).then(function (t) { return t ? fetchTopic(cid, true) : null; }, function () { return null; });
          }
          if (!r || !r.ok) return null;
          return r.json().then(function (data) {
            if (!data || data.vendor !== 'supabase' || typeof data.topic !== 'string') return null;
            // Only ever join a topic the server derived for THIS conversation.
            if (data.topic.indexOf(expectedPrefix) !== 0) return null;
            return data.topic;
          });
        })
        .catch(function () { return null; });
    }

    function ensureClient() {
      if (client) return Promise.resolve(client);
      var url = resolved.supabase_url;
      var key = resolved.anon_key;
      if (!url || !key) {
        return Promise.reject(new Error('supabase_config_missing'));
      }
      return loadSupabaseClient().then(function (createClient) {
        client = createClient(url, key, {
          auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false,
            // The host page may run the dashboard app (its own supabase-js).
            // A dedicated storage key + no-op lock keeps the two instances
            // from contending for the same Navigator LockManager lock.
            storageKey: 'gs-widget-no-auth',
            lock: function (_name, _timeout, fn) { return fn(); },
          },
          realtime: { params: { eventsPerSecond: 10 } },
        });
        return client;
      });
    }

    function unwrapPayload(msg) {
      // supabase-js delivers `{ payload: <whatever-was-sent> }`. Our server
      // publisher sends `{ type, event, payload: <envelope.payload> }`.
      // We accept both nested and flat shapes for forward-compat.
      if (!msg) return null;
      if (msg.payload && typeof msg.payload === 'object') {
        if (Object.prototype.hasOwnProperty.call(msg.payload, 'payload')) {
          return msg.payload.payload;
        }
        return msg.payload;
      }
      return msg;
    }

    function bindChannel(cid) {
      var name = buildChannel(cid);
      if (channels[name] || pendingBinds[name]) return;
      pendingBinds[name] = true;
      fetchTopic(cid).then(function (topic) {
        delete pendingBinds[name];
        // Unsubscribed / disconnected while the topic was in flight.
        if (manuallyClosed || !client || subscribedConversation !== cid || channels[name]) return;
        if (!topic) {
          log('[rt:supabase] no topic for conversation — staying on polling');
          if (hooks.fallbackToPolling) hooks.fallbackToPolling('supabase_topic_unavailable');
          return;
        }
        joinTopic(cid, name, topic);
      });
    }

    function joinTopic(cid, name, topic) {
      var ch = client.channel(topic, { config: { broadcast: { self: false, ack: false } } });
      // Track the handle immediately so unbind/disconnect can always remove it.
      channels[name] = ch;

      ch.on('broadcast', { event: 'message' }, function (msg) {
        var payload = unwrapPayload(msg);
        if (payload && hooks.onMessage) {
          hooks.onMessage({ channel: name, messages: [payload] });
        }
      });
      ch.on('broadcast', { event: 'typing' }, function (msg) {
        if (hooks.onTyping) hooks.onTyping({ channel: name, payload: unwrapPayload(msg) || {} });
      });
      ch.on('broadcast', { event: 'seen' }, function (msg) {
        var p = unwrapPayload(msg);
        if (!p) return;
        // An operator read the visitor's messages: their ids and when
        // (server/services/widget/visitorSeen.ts). The runtime marks them.
        if (p.message_ids && hooks.onSeen) hooks.onSeen(p);
        // A single message's copy (an older publisher): merged like a message.
        else if (p.id && hooks.onMessage) hooks.onMessage({ channel: name, messages: [p] });
      });

      // Phase 8B — `event` envelopes carry kind:'call:incoming' for ringing
      // the widget instantly, 'call:ended', 'message_reactions' and 'chat_team'
      // (the runtime's hooks). Every OTHER kind (note_added, conversation_updated,
      // …) is silently dropped — they have no widget UI surface. FSM untouched.
      ch.on('broadcast', { event: 'event' }, function (msg) {
        var p = unwrapPayload(msg);
        if (!p) return;
        try {
          if (p.kind === 'call:incoming') {
            if (window.__gs_call && typeof window.__gs_call.incoming === 'function') {
              window.__gs_call.incoming(p);
            } else if (window.__gs && typeof window.__gs.push === 'function') {
              window.__gs.push(['call:incoming', p]);
            }
          } else if (p.kind === 'call:ended') {
            // Pass A — server fan-out of operator/visitor hangup.
            if (window.__gs_call && typeof window.__gs_call.ended === 'function') {
              window.__gs_call.ended(p);
            }
          } else if (p.kind === 'message_reactions' && hooks.onReaction) {
            // A message's reactions changed: the runtime's hook.
            hooks.onReaction(p);
          } else if (p.kind === 'chat_team' && hooks.onTeam) {
            // Who answers the chat changed: the team, or the AI again.
            hooks.onTeam(p);
          }
        } catch (_) {}
      });

      ch.subscribe(function (status) {
        if (status === 'SUBSCRIBED') {
          if (ch.__gsRemoved) return; // unbound / disconnected meanwhile
          channels[name] = ch;
          if (!connected) {
            connected = true;
            setState('online');
          }
          // Fire subscribe-ack so the runtime FSM can complete
          // 'subscribing' → 'connected'. Mirrors centrifugo driver. The
          // runtime reads the thread on it, for what was published before.
          if (hooks.onSubscribed) {
            try { hooks.onSubscribed({ channel: name, conversationId: cid }); } catch (_) {}
          }
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          log('[rt:supabase] channel ' + name + ' status=' + status);
          if (channels[name] === ch) delete channels[name];
          if (!manuallyClosed && status !== 'CLOSED') {
            // Soft-degrade — let the runtime escalate to polling fallback if
            // nothing recovers. supabase-js auto-reconnects internally for
            // transient drops, so we don't tear down the client here.
            setState('reconnecting');
          }
        }
      });
    }

    function unbindChannel(cid) {
      var name = buildChannel(cid);
      var ch = channels[name];
      if (!ch) return;
      ch.__gsRemoved = true;
      try { client && client.removeChannel(ch); } catch (_) {}
      delete channels[name];
    }

    return {
      connect: function () {
        manuallyClosed = false;
        setState('connecting');
        ensureClient()
          .then(function () {
            if (manuallyClosed) return; // disconnected while the library loaded
            // The realtime socket opens lazily on first subscribe — flag
            // online once a channel reaches SUBSCRIBED. If no conversation
            // exists yet, we stay in `connecting` until one is bound.
            if (subscribedConversation) bindChannel(subscribedConversation);
            else {
              // No active conversation yet — treat as ready so the UI
              // doesn't sit on "connecting" forever. Actual liveness is
              // proven on first channel SUBSCRIBED.
              setState('online');
            }
          })
          .catch(function (err) {
            if (manuallyClosed) return;
            log('[rt:supabase] connect failed', err && err.message);
            if (hooks.fallbackToPolling) hooks.fallbackToPolling('supabase_init_failed');
          });
      },
      disconnect: function () {
        manuallyClosed = true;
        var names = Object.keys(channels);
        for (var i = 0; i < names.length; i++) {
          channels[names[i]].__gsRemoved = true;
          try { client && client.removeChannel(channels[names[i]]); } catch (_) {}
        }
        channels = {};
        pendingBinds = {};
        connected = false;
        if (client && client.realtime && client.realtime.disconnect) {
          try { client.realtime.disconnect(); } catch (_) {}
        }
        setState('idle');
      },
      subscribeConversation: function (cid) {
        if (!cid) return;
        subscribedConversation = cid;
        if (client) bindChannel(cid);
      },
      unsubscribeConversation: function (cid) {
        if (!cid) return;
        if (subscribedConversation === cid) subscribedConversation = null;
        if (client) unbindChannel(cid);
      },
      sendTyping: noop, // Best-effort no-op; widget UX doesn't depend on it.
      getCapabilities: function () {
        var copy = {};
        for (var k in capabilities) {
          if (Object.prototype.hasOwnProperty.call(capabilities, k)) copy[k] = capabilities[k];
        }
        return copy;
      },
      hasCapability: function (k) { return !!capabilities[k]; },
      getDriverName: function () { return 'supabase'; },
    };
  }

  window.__gs_mod_rt_supabase = { create: createSupabaseDriver };
})();
