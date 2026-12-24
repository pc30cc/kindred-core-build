/**
 * Widget Module: Realtime — Centrifugo driver (v5 bidirectional JSON protocol).
 *
 * Speaks the official Centrifugo v5 client protocol over a raw WebSocket,
 * WITHOUT pulling in centrifuge-js. Frame shape is field-based, NOT
 * `{method, params}` RPC. That earlier RPC shape caused Centrifugo to reply
 * with `bad request` and immediately disconnect, producing the reconnect loop.
 *
 * Protocol summary (JSON, one command per line, '\n'-delimited batches):
 *
 *   Connect:
 *     → { "id": 1, "connect": { "token": "<JWT>", "name": "widget" } }
 *     ← { "id": 1, "connect": { "client": "...", "version": "...", "ttl": 600, "ping": 25 } }
 *
 *   Subscribe (private channel needs a sub token):
 *     → { "id": 2, "subscribe": { "channel": "ws:<ws>:conv:<cid>", "token": "<JWT>" } }
 *     ← { "id": 2, "subscribe": { "recoverable": false, ... } }
 *
 *   Unsubscribe:
 *     → { "id": 3, "unsubscribe": { "channel": "ws:<ws>:conv:<cid>" } }
 *
 *   Publish (only if server allow_publish=true on namespace):
 *     → { "id": 4, "publish": { "channel": "...", "data": { ... } } }
 *
 *   Ping (server → client): { } (empty object). Client replies with { }.
 *   It comes every `ping` seconds of the connect reply. A network that went
 *   away closes no socket, so its absence is how a dead one is known.
 *
 *   Push (server → client):
 *     ← { "push": { "channel": "...", "pub": { "data": { ... } } } }
 *     ← { "push": { "channel": "...", "join": { "info": { ... } } } }
 *     ← { "push": { "channel": "...", "leave": { "info": { ... } } } }
 *
 * Application convention for our own payloads (set by backend `publish`):
 *   { "type": "message" | "typing", "payload": { ... } }
 *
 * Security:
 *   - Browser NEVER receives the Centrifugo admin API key.
 *   - Backend issues the connection token via /api/realtime/connect.
 *   - Backend issues per-channel subscription tokens via /api/realtime/subscribe.
 *
 * Strict drop-in for the runtime transport contract:
 *   connect / disconnect / subscribeConversation / unsubscribeConversation
 *   sendTyping / getCapabilities / hasCapability / getDriverName
 */
(function () {
  'use strict';

  function noop() {}

  function createCentrifugoDriver(ctx, resolved, hooks) {
    var ws = null;
    var manuallyClosed = false;
    var reconnectAttempt = 0;
    var reconnectTimer = null;
    var pingTimer = null;             // runs out when the server went silent
    var pingEveryMs = 0;              // how often this socket's server pings
    var nextCmdId = 1;
    var pending = {};                 // id → { resolve, reject, timeout }
    var subscribedChannels = {};      // channel → true
    var subscribedConversation = null;
    var subscribing = null;           // the subscription on its way: { cid, tries, timer }
    var connectToken = resolved.token;
    var connectTokenExpiresAt = resolved.expires_at || 0;
    var wsUrl = resolved.ws_url;
    var clientId = null;
    /**
     * `firstConnectDone` flips to true the FIRST time the Centrifugo
     * `connect` reply lands; from then on a connect is a way back.
     *
     * Semantics: `onReconnect` MUST mean "we were connected, dropped, and
     * came back, and the conversation is live again". The runtime reads the
     * thread then, for what was published meanwhile, so it fires after the
     * conversation's subscribe ack (`cameBack` waits for it): a read at the
     * connect reply would miss what is published before the ack. It must NOT
     * fire on the initial connect; the first ack is `onSubscribed` alone
     * (`reconnected: false`).
     */
    var firstConnectDone = false;
    var cameBack = false;

    // ── Widget-session auth accounting (Fix 6) ────────────────────────
    // A 401/403 from /api/realtime/connect is NOT a transport problem: the
    // widget session token is stale. Retrying the negotiation with the same
    // bad token is what produced the endless `POST /api/realtime/connect
    // 401` storm in production. Auth failures are handled by handing over
    // to the canonical widget-session recovery, and are bounded.
    var authRecoveryInflight = null;
    var authRecoveries = 0;
    var MAX_AUTH_RECOVERIES = 3;
    var authStopped = false;        // bounded degraded state, no reconnects

    var capabilities = Object.assign({
      driver: 'centrifugo',
      supportsRealtime: true,
      supportsTyping: !!(resolved.public_config && resolved.public_config.typing_enabled),
      supportsPresence: !!(resolved.public_config && resolved.public_config.presence_enabled),
      supportsHistoryLoad: true,
      supportsReconnectSignals: true,
      // Whether the widget is allowed to publish directly into the
      // conversation channel from the browser. Defaults to false because
      // our standard Centrifugo namespace is consume-only for visitors
      // (publish goes through the backend). Without this guard, the widget
      // emits `command('publish', ...)` for every keystroke and Centrifugo
      // floods server logs with code 103 "insufficient permission".
      // Backend can opt-in by setting `public_config.allow_client_publish`.
      allowClientPublish: !!(resolved.public_config && resolved.public_config.allow_client_publish),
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

    // ── Widget session token (always read the CANONICAL latest value) ──
    // The shared bus is the single source of truth; ctx.sessionToken is a
    // mirrored snapshot kept only for backwards compatibility.
    function currentToken() {
      try {
        var bus = (typeof window !== 'undefined') ? window.__gs_token : null;
        var t = bus && bus.get && bus.get();
        if (t) return t;
      } catch (_) {}
      return ctx.sessionToken || '';
    }

    /**
     * Hand control to the canonical widget-session recovery (single-flight).
     * Resolves with a fresh token, or null when the session cannot be
     * re-established.
     */
    function recoverWidgetSession() {
      if (authRecoveryInflight) return authRecoveryInflight;
      var p;
      try {
        if (ctx.recoverSession) p = Promise.resolve(ctx.recoverSession());
        else if (typeof window !== 'undefined' && window.__gs_token && window.__gs_token.recover) {
          p = Promise.resolve(window.__gs_token.recover());
        } else p = Promise.resolve(null);
      } catch (_) { p = Promise.resolve(null); }
      authRecoveryInflight = p.then(function (t) {
        authRecoveryInflight = null;
        return t || null;
      }, function () { authRecoveryInflight = null; return null; });
      return authRecoveryInflight;
    }

    /** Enter bounded degraded mode — no further realtime auth attempts. */
    function stopOnAuthFailure(reason) {
      if (authStopped || manuallyClosed) return;
      authStopped = true;
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      log('[rt:centrifugo] realtime auth unrecoverable → degraded', reason);
      setState('offline');
      if (hooks.fallbackToPolling) hooks.fallbackToPolling(reason || 'auth_failed');
    }

    // ── Backend token endpoints ─────────────────────────────────────────
    // The visitor credential rides along when the loader holds one (a
    // browser that drops the dvsid cookie: server visitorIdentity.ts).
    function authHeaders() {
      var h = { 'Content-Type': 'application/json', 'X-Widget-Token': currentToken() };
      try { if (window.__gs_token.vc) h['X-Widget-Visitor'] = window.__gs_token.vc; } catch (_) {}
      return h;
    }
    // A refused session (401/403: the token expired while the page slept)
    // is recovered once, then asked again with the fresh token; it used to
    // leave the conversation without live messages until the next refresh.
    // Resolves with { channel, token }; null when it may work the next time
    // (a 5xx, a 429, a dropped request); 'refused' when it will not (the
    // session, the conversation, or a server without Centrifugo now).
    function fetchSubToken(cid, isRetry) {
      return fetch(ctx.apiBase + '/api/realtime/subscribe', {
        method: 'POST',
        credentials: 'include',
        headers: authHeaders(),
        body: JSON.stringify({ workspace_id: ctx.workspaceId, conversation_id: cid }),
      })
        .then(function (r) {
          if ((r.status === 401 || r.status === 403) && !isRetry && !authStopped) {
            return recoverWidgetSession().then(function (t) { return t ? fetchSubToken(cid, true) : 'refused'; });
          }
          if (!r.ok) return r.status >= 500 || r.status === 429 || r.status === 408 ? null : 'refused';
          return r.json().then(function (data) {
            if (!data || data.vendor !== 'centrifugo' || !data.token) return 'refused';
            return { channel: data.channel || buildChannel(cid), token: data.token };
          });
        })
        .catch(function () { return null; });
    }

    // intent: 'initial' (no token yet — see connect() below) or 'reconnect'
    // (scheduleReconnect, which only fires after ws.onclose — a real drop).
    // Returns true (negotiated), false (transport/other failure — normal
    // bounded reconnect applies) or the string 'auth_failed' (widget session
    // could not be recovered — the caller must NOT keep retrying).
    function refreshConnectToken(intent, opts) {
      opts = opts || {};
      if (authStopped) return Promise.resolve('auth_failed');
      return fetch(ctx.apiBase + '/api/realtime/connect', {
        method: 'POST',
        credentials: 'include',
        headers: authHeaders(),
        body: JSON.stringify({ workspace_id: ctx.workspaceId, intent: intent || 'initial' }),
      })
        .then(function (r) {
          if (r.status === 401 || r.status === 403) {
            // Widget session auth failure — never re-attempt realtime with
            // the same token. Recover the session ONCE, then retry the
            // negotiation exactly once with the fresh token.
            if (opts.isRetry) return 'auth_failed';
            if (authRecoveries >= MAX_AUTH_RECOVERIES) return 'auth_failed';
            authRecoveries += 1;
            return recoverWidgetSession().then(function (t) {
              if (!t) return 'auth_failed';
              return refreshConnectToken(intent, { isRetry: true });
            });
          }
          if (!r.ok) return false;
          return r.json().then(function (data) {
            if (data && data.vendor === 'centrifugo' && data.token) {
              connectToken = data.token;
              connectTokenExpiresAt = data.expires_at || 0;
              wsUrl = data.ws_url || wsUrl;
              authRecoveries = 0;
              return true;
            }
            // The platform was moved off Centrifugo (a lock, a failover, a
            // saved change): the chat polls. A Centrifugo that is only down is tried again.
            var use = data && data.effective_policy && data.effective_policy.effective_provider;
            if (data && data.vendor && data.vendor !== 'centrifugo' && (data.source === 'global_default' || data.source === 'disabled' || (use && use !== 'centrifugo'))) { stopOnAuthFailure('other_transport'); return 'auth_failed'; }
            return false;
          }, function () { return false; });
        })
        .catch(function () { return false; });
    }

    // Lightweight reconnect telemetry — the "genuine first reconnect with a
    // still-valid token" case. Reports the reconnect WITHOUT negotiating
    // (and thus minting) a new token, since the existing one is about to be
    // reused directly by openSocket(). Fire-and-forget: never blocks or
    // delays the actual reconnect.
    function sendReconnectSignal() {
      fetch(ctx.apiBase + '/api/realtime/reconnect-signal', {
        method: 'POST',
        credentials: 'include',
        headers: authHeaders(),
        body: JSON.stringify({ workspace_id: ctx.workspaceId }),
      }).catch(function () {});
    }

    // ── Wire send (one JSON object per frame; Centrifugo accepts both
    //    single-frame and '\n'-delimited batches) ────────────────────────
    function rawSend(obj) {
      if (!ws || ws.readyState !== 1) return false;
      try { ws.send(JSON.stringify(obj)); return true; } catch (_) { return false; }
    }

    /**
     * Send a Centrifugo command using the v5 field-based shape.
     *   commandKey: 'connect' | 'subscribe' | 'unsubscribe' | 'publish' | 'ping' | ...
     *   commandBody: command-specific object
     * Returns a Promise resolving with the matching reply body or rejecting on error.
     */
    function command(commandKey, commandBody, opts) {
      opts = opts || {};
      return new Promise(function (resolve, reject) {
        var id = nextCmdId++;
        var frame = { id: id };
        frame[commandKey] = commandBody || {};
        var timeout = setTimeout(function () {
          if (pending[id]) {
            delete pending[id];
            reject(new Error(commandKey + '_timeout'));
          }
        }, opts.timeoutMs || 8000);
        pending[id] = {
          key: commandKey,
          resolve: function (v) { clearTimeout(timeout); resolve(v); },
          reject: function (e) { clearTimeout(timeout); reject(e); },
        };
        if (!rawSend(frame)) {
          clearTimeout(timeout);
          delete pending[id];
          reject(new Error('socket_not_open'));
        }
      });
    }

    // ── Frame handling ──────────────────────────────────────────────────
    function handleFrame(frame) {
      if (!frame || typeof frame !== 'object') return;

      // Server ping is an empty object {}. Reply with empty object.
      if (!frame.id && !frame.push && !frame.error) {
        // Treat any non-id, non-push frame as ping/keepalive.
        rawSend({});
        return;
      }

      // Reply to a previous command.
      if (frame.id && pending[frame.id]) {
        var p = pending[frame.id];
        delete pending[frame.id];
        if (frame.error) {
          p.reject(frame.error);
        } else {
          // Reply body lives under the same key as the command, e.g. frame.connect, frame.subscribe.
          var body = frame[p.key] || {};
          p.resolve(body);
        }
        return;
      }

      // Server push.
      if (frame.push) {
        var ch = frame.push.channel;
        var pub = frame.push.pub;
        var join = frame.push.join;
        var leave = frame.push.leave;
        var disconnect = frame.push.disconnect;

        if (pub && pub.data) {
          var data = pub.data;
          // Phase 5 — operator-only `event` envelopes (kind: conversation_updated,
          // note_added, etc.) are published to per-conversation channels for the
          // Inbox UI. The widget MUST ignore them: notes/timeline are private
          // and these envelopes have no widget-facing meaning. Defensive guard
          // so future operator-only types remain forward-safe.
          if (data && data.type === 'event') {
            // Phase 8B — the widget acts on four event kinds: `call:incoming`
            // and `call:ended` (the call sidecar), `message_reactions` and
            // `chat_team` (the runtime's hooks). Every other kind (conversation_updated,
            // note_added, …) is silently dropped. Neither dispatch touches the
            // chat FSM or transport store.
            try {
              var p = data.payload;
              if (p && p.kind === 'call:incoming' && window.__gs_call && typeof window.__gs_call.incoming === 'function') {
                window.__gs_call.incoming(p);
              } else if (p && p.kind === 'call:incoming' && window.__gs && typeof window.__gs.push === 'function') {
                // Module not yet loaded — queue via the loader's command bus.
                window.__gs.push(['call:incoming', p]);
              }
              // Pass A — server-pushed call:ended → close the visitor's
              // call surface and append a local "Operator ended the call"
              // system message. Sidecar dispatch only.
              if (p && p.kind === 'call:ended' && window.__gs_call && typeof window.__gs_call.ended === 'function') {
                window.__gs_call.ended(p);
              }
              // A message's reactions changed: the runtime's hook (only a
              // template drawing reactions does anything with it).
              if (p && p.kind === 'message_reactions' && hooks.onReaction) hooks.onReaction(p);
              // Who answers the chat changed: the team, or the AI again.
              if (p && p.kind === 'chat_team' && hooks.onTeam) hooks.onTeam(p);
            } catch (_) {}
          } else if (data && data.type === 'message' && hooks.onMessage) {
            hooks.onMessage({ channel: ch, messages: [data.payload] });
          } else if (data && data.type === 'typing' && hooks.onTyping) {
            hooks.onTyping({ channel: ch, payload: data.payload });
          } else if (data && data.type === 'seen' && hooks.onSeen) {
            // An operator read the visitor's messages: their ids and when
            // (server/services/widget/visitorSeen.ts). The runtime marks them.
            hooks.onSeen(data.payload);
          } else if (data && data.type === 'call:incoming') {
            // Forward-safe: legacy publishers may emit the call envelope at
            // the top level instead of nested under `event`. Same dispatch.
            try {
              var p2 = data.payload || data;
              if (window.__gs_call && typeof window.__gs_call.incoming === 'function') {
                window.__gs_call.incoming(p2);
              } else if (window.__gs && typeof window.__gs.push === 'function') {
                window.__gs.push(['call:incoming', p2]);
              }
            } catch (_) {}
          }
        }
        if ((join || leave) && hooks.onPresence) {
          hooks.onPresence({ channel: ch, join: join, leave: leave });
        }
        if (disconnect) {
          log('[rt:centrifugo] server disconnect push', disconnect);
        }
      }
    }

    // ── Reconnect ───────────────────────────────────────────────────────
    function scheduleReconnect() {
      if (manuallyClosed) return;
      // Bounded degraded mode after unrecoverable widget-session auth
      // failure: no more sockets, no more /connect calls, no 401 storm.
      if (authStopped) return;
      reconnectAttempt += 1;
      var baseDelay = Math.min(30000, 1000 * Math.pow(2, Math.min(reconnectAttempt, 5)));
      // Phase 6C — apply the effective policy reconnect backoff multiplier
      // so admins can stretch reconnect spacing during overload events.
      // Hard-cap at 60s (2x baseline) so a misconfigured multiplier can
      // never produce minute-scale stalls. Preserve the existing jitter
      // style by adding ±15% randomness to avoid synchronized retries.
      var mult = 1;
      try {
        var p = (typeof window !== 'undefined') ? window.__gs_policy : null;
        var raw = p && Number(p.reconnect_backoff_multiplier);
        if (isFinite(raw) && raw >= 1 && raw <= 10) mult = raw;
      } catch (_) {}
      var scaled = Math.min(60000, baseDelay * mult);
      var jitter = Math.round(scaled * (0.85 + Math.random() * 0.30));
      var delay = Math.max(0, jitter);
      setState('reconnecting');
      reconnectTimer = setTimeout(function () {
        reconnectTimer = null;

        // Decide whether we MUST re-negotiate before opening a new socket.
        // We don't trust the local `connectTokenExpiresAt` alone — server
        // clock skew or a previous server-side rejection of our token can
        // leave us with a "locally fresh" but server-rejected token, which
        // would loop forever. Force a refresh when:
        //   1) we have no token, OR
        //   2) the token is at/near expiry by our clock (60s lead), OR
        //   3) we've already failed to (re)open the socket at least once
        //      (reconnectAttempt > 1) — the previous failure was almost
        //      certainly a token issue at the server.
        var localExpired = !connectToken || Date.now() > (connectTokenExpiresAt - 60000);
        var mustRefreshDueToFailure = reconnectAttempt > 1;

        if (!firstConnectDone) {
          // No successful Centrifugo CONNECT ack has EVER landed for this
          // client instance — by definition there is nothing to
          // "reconnect" to yet. Every retry here is initial-connection
          // recovery: no reconnect signal, no intent:'reconnect', ever.
          // WebSocket onopen / a live socket / token presence are NOT
          // proof of a prior connection — only a successful `connect`
          // reply (see firstConnectDone's assignment in openSocket) is.
          if (localExpired || mustRefreshDueToFailure) {
            refreshConnectToken('initial').then(function (ok) {
              if (ok === 'auth_failed') { stopOnAuthFailure('realtime_auth_failed'); return; }
              if (!ok) {
                log('[rt:centrifugo] initial token fetch failed; will retry');
                scheduleReconnect();
                return;
              }
              openSocket();
            });
          } else {
            openSocket();
          }
          return;
        }

        // firstConnectDone === true: a previously established connection
        // was genuinely lost — real reconnect accounting applies.
        if (localExpired || mustRefreshDueToFailure) {
          refreshConnectToken('reconnect').then(function (ok) {
            if (ok === 'auth_failed') { stopOnAuthFailure('realtime_auth_failed'); return; }
            if (!ok) {
              log('[rt:centrifugo] token refresh failed; will retry');
              scheduleReconnect();
              return;
            }
            openSocket();
          });
        } else {
          // Genuine first reconnect with a still-valid token: the socket
          // was unexpectedly lost and we're about to reuse the existing
          // token rather than re-negotiate. Report it via the lightweight
          // signal so it isn't silently undercounted — no token remint
          // needed purely for telemetry.
          sendReconnectSignal();
          openSocket();
        }
      }, delay);
    }

    function rejectAllPending(reason) {
      var ids = Object.keys(pending);
      for (var i = 0; i < ids.length; i++) {
        try { pending[ids[i]].reject(new Error(reason || 'socket_closed')); } catch (_) {}
      }
      pending = {};
    }

    /**
     * Anything the server says shows the socket is alive. When nothing comes
     * for its ping interval and 10 seconds more, the socket is given up and
     * a new one opened.
     */
    function heardFromServer() {
      if (pingTimer) { clearTimeout(pingTimer); pingTimer = null; }
      if (!pingEveryMs) return;
      pingTimer = setTimeout(function () {
        log('[rt:centrifugo] no ping from the server');
        releaseSocket('ping_timeout');
        scheduleReconnect();
      }, pingEveryMs + 10000);
    }

    /**
     * Lets go of the socket, closed or not: from here on nothing it says is
     * heard (its handlers compare themselves with `ws`), however late the
     * browser gets to closing it. Centrifugo needs every channel subscribed
     * again on the next one.
     */
    function releaseSocket(reason) {
      var old = ws;
      ws = null;
      clientId = null;
      pingEveryMs = 0;
      heardFromServer();
      stopSubscribing();
      rejectAllPending(reason);
      subscribedChannels = {};
      if (old) { try { old.close(); } catch (_) {} }
    }

    function openSocket() {
      // Disconnected while a token was on its way, or already connected.
      if (manuallyClosed || ws) return;
      if (!wsUrl || !connectToken) {
        log('[rt:centrifugo] missing url/token → fallback to polling');
        if (hooks.fallbackToPolling) hooks.fallbackToPolling('no_token');
        return;
      }
      if (typeof WebSocket === 'undefined') {
        if (hooks.fallbackToPolling) hooks.fallbackToPolling('no_websocket');
        return;
      }
      var sock;
      try {
        sock = ws = new WebSocket(wsUrl);
      } catch (e) {
        log('[rt:centrifugo] WS construct failed', e);
        scheduleReconnect();
        return;
      }
      setState('connecting');

      sock.onopen = function () {
        if (sock !== ws) return;
        // v5 connect frame — field-based, NOT {method,params}.
        command('connect', { token: connectToken, name: 'widget' }, { timeoutMs: 10000 })
          .then(function (reply) {
            clientId = (reply && reply.client) || null;
            pingEveryMs = (reply && reply.ping > 0) ? reply.ping * 1000 : 0;
            heardFromServer();
            reconnectAttempt = 0;
            setState('online');
            if (firstConnectDone) cameBack = true;
            firstConnectDone = true;
            // Re-subscribe to the active conversation if any: its ack tells
            // the runtime we are back, else this does.
            if (subscribedConversation) doSubscribe(subscribedConversation);
            else reportReconnect();
          })
          .catch(function (err) {
            if (sock !== ws) return; // closed meanwhile, and dealt with
            log('[rt:centrifugo] connect rejected', err);
            // If server rejected our token (code 109 / message contains
            // "expired"/"token"), invalidate the local expiry so the next
            // reconnect cycle ALWAYS fetches a fresh one.
            var msg = (err && (err.message || err.reason)) || '';
            var code = err && err.code;
            if (code === 109 || /token|expired|unauthorized/i.test(String(msg))) {
              connectTokenExpiresAt = 0;
              connectToken = '';
            }
            releaseSocket('connect_rejected');
            scheduleReconnect();
          });
      };

      sock.onmessage = function (ev) {
        if (sock !== ws) return;
        heardFromServer();
        var raw = ev.data;
        // Centrifugo can batch frames separated by '\n'.
        var lines = String(raw == null ? '' : raw).split('\n');
        for (var i = 0; i < lines.length; i++) {
          var line = lines[i];
          if (!line) continue;
          var parsed = null;
          try { parsed = JSON.parse(line); } catch (_) { continue; }
          handleFrame(parsed);
        }
      };

      sock.onclose = function () {
        if (sock !== ws) return;
        releaseSocket('socket_closed');
        scheduleReconnect();
      };

      sock.onerror = function () {
        log('[rt:centrifugo] socket error');
      };
    }

    // ── Subscriptions ───────────────────────────────────────────────────
    // One subscription is on its way at a time, the active conversation's.
    // Until its ack the runtime holds the visitor's messages, so a failure
    // that may pass is tried again (with a new token, spread out: a deploy
    // makes every visitor subscribe at once), and one that does not hands
    // the chat to polling.
    var SUBSCRIBE_RETRY_MS = [1000, 2000, 4000, 8000];

    function stopSubscribing() {
      if (subscribing && subscribing.timer) clearTimeout(subscribing.timer);
      subscribing = null;
    }

    function doSubscribe(cid) {
      if (subscribedChannels[buildChannel(cid)] || (subscribing && subscribing.cid === cid)) return;
      stopSubscribing();
      subscribing = { cid: cid, tries: 0, timer: null };
      trySubscribe(subscribing);
    }

    // `job` is `subscribing` until it is done, given up (the conversation was
    // left, the socket closed) or replaced by another conversation's.
    function trySubscribe(job) {
      job.timer = null;
      fetchSubToken(job.cid).then(function (tk) {
        if (subscribing !== job) return;
        if (tk === 'refused') return giveUpSubscribing();
        if (!tk) return retrySubscribe(job);
        command('subscribe', { channel: tk.channel, token: tk.token }, { timeoutMs: 8000 })
          .then(function () { onSubscribeAck(job, tk.channel); }, function (err) {
            // 105: this socket is subscribed already.
            if (err && err.code === 105) return onSubscribeAck(job, tk.channel);
            if (subscribing !== job) return;
            log('[rt:centrifugo] subscribe failed', tk.channel, err);
            retrySubscribe(job);
          });
      });
    }

    function retrySubscribe(job) {
      var wait = SUBSCRIBE_RETRY_MS[job.tries++];
      if (!wait) return giveUpSubscribing();
      job.timer = setTimeout(function () { trySubscribe(job); }, Math.round(wait * (0.75 + Math.random() * 0.5)));
    }

    function giveUpSubscribing() {
      stopSubscribing();
      if (hooks.fallbackToPolling) hooks.fallbackToPolling('subscribe_failed');
    }

    function onSubscribeAck(job, channel) {
      subscribedChannels[channel] = true;
      if (subscribing !== job) {
        // Left while the command was on its way: the channel is left again.
        if (subscribedConversation !== job.cid) doUnsubscribe(job.cid);
        return;
      }
      subscribing = null;
      // Fire the subscribe-ack hook so the runtime FSM can transition
      // 'subscribing' → 'connected'. Without this signal the widget
      // stays in 'subscribing' forever after refresh, leaving the
      // composer non-sendable even though incoming pushes work.
      if (hooks.onSubscribed) {
        try { hooks.onSubscribed({ channel: channel, conversationId: job.cid, reconnected: cameBack }); } catch (_) {}
      }
      reportReconnect();
    }

    function reportReconnect() {
      if (!cameBack) return;
      cameBack = false;
      if (hooks.onReconnect) hooks.onReconnect();
    }

    function doUnsubscribe(cid) {
      var channel = buildChannel(cid);
      if (!subscribedChannels[channel]) return;
      // Left from here on: opened again before the answer, it is subscribed
      // again (the server takes a socket's commands in their order).
      delete subscribedChannels[channel];
      command('unsubscribe', { channel: channel }).catch(noop);
    }

    return {
      connect: function () {
        manuallyClosed = false;
        // If we have no token yet (resolver gave one already, but be defensive), fetch one.
        authStopped = false;
        authRecoveries = 0;
        if (!connectToken) {
          refreshConnectToken('initial').then(function (ok) {
            if (ok === 'auth_failed') { stopOnAuthFailure('realtime_auth_failed'); return; }
            openSocket();
          });
        } else {
          openSocket();
        }
      },
      disconnect: function () {
        manuallyClosed = true;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        releaseSocket('manual_disconnect');
        setState('idle');
      },
      subscribeConversation: function (cid) {
        if (!cid) return;
        subscribedConversation = cid;
        if (ws && ws.readyState === 1) doSubscribe(cid);
      },
      unsubscribeConversation: function (cid) {
        if (!cid) return;
        if (subscribedConversation === cid) subscribedConversation = null;
        if (subscribing && subscribing.cid === cid) stopSubscribing();
        if (ws && ws.readyState === 1) doUnsubscribe(cid);
      },
      sendTyping: function (payload) {
        if (!capabilities.supportsTyping) return;
        // Backend-mediated typing is the default. Skip the direct publish
        // attempt entirely unless the namespace explicitly allows it —
        // otherwise Centrifugo logs `attempt to publish without
        // sufficient permission (code 103)` for every keystroke.
        if (!capabilities.allowClientPublish) return;
        if (!payload || !payload.conversationId) return;
        if (!ws || ws.readyState !== 1) return;
        var channel = buildChannel(payload.conversationId);
        // Field-based publish frame. Will be rejected silently if namespace
        // doesn't have allow_publish — that's fine, typing is best-effort.
        command('publish', {
          channel: channel,
          data: { type: 'typing', payload: { ts: Date.now() } },
        }, { timeoutMs: 3000 }).catch(noop);
      },
      getCapabilities: function () {
        var copy = {};
        for (var k in capabilities) {
          if (Object.prototype.hasOwnProperty.call(capabilities, k)) copy[k] = capabilities[k];
        }
        return copy;
      },
      hasCapability: function (k) { return !!capabilities[k]; },
      getDriverName: function () { return 'centrifugo'; },
    };
  }

  window.__gs_mod_rt_centrifugo = { create: createCentrifugoDriver };
})();
