/**
 * Widget Module: Chat (cookie-based identity)
 *
 * IMPORTANT: All requests use `credentials: 'include'` so the HttpOnly `dvsid`
 * visitor cookie is sent automatically. We NEVER read or write visitor_id /
 * session_id / conversation_id from localStorage — the server is the only
 * source of truth for visitor identity.
 *
 * The runtime shell tracks the current `conversationId` in memory (received
 * from /identity/history or returned by /message). Polling is rebound when it
 * changes.
 */
(function () {
  'use strict';

  function buildUrl(base, path, params) {
    var qs = [];
    if (params) {
      for (var k in params) {
        if (params[k] !== undefined && params[k] !== null && params[k] !== '') {
          qs.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
        }
      }
    }
    return base + path + (qs.length ? '?' + qs.join('&') : '');
  }

  // Strip sensitive query params from a URL string. Returns sanitized string.
  // Used for the visitor's current page URL so we never leak tokens upstream.
  // The same rule as the server's (shared/pageUrlPrivacy.ts, kept equal by
  // src/test/widget/pageUrlPrivacy.test.ts): names match whatever their case,
  // and a name ending in a credential word (`reset_token`) counts too.
  var SENSITIVE_QS = ['token','access_token','refresh_token','id_token','code','otp','password','session','auth','key','secret','api_key','apikey','sig','signature','jwt','email','phone','mobile'];
  var SENSITIVE_QS_TAIL = /(^|[_-])(token|secret|password|passwd|pwd|apikey|jwt)$/;
  function sensitiveParam(name) {
    // `resetToken` ends in a word as `reset_token` does.
    return SENSITIVE_QS.indexOf(name.toLowerCase()) !== -1 || SENSITIVE_QS_TAIL.test(name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase());
  }
  function sanitizeUrl(raw) {
    if (!raw || typeof raw !== 'string') return null;
    try {
      var u = new URL(raw);
      u.hash = '';
      var sp = u.searchParams;
      var drop = [];
      sp.forEach(function (_v, k) { if (sensitiveParam(k) && drop.indexOf(k) === -1) drop.push(k); });
      for (var i = 0; i < drop.length; i++) sp.delete(drop[i]);
      var s = u.toString();
      if (s.length > 1000) s = s.slice(0, 1000);
      return s;
    } catch (_) { return null; }
  }
  // Normalize a string: trim + collapse internal whitespace + length cap.
  function normTitle(s) {
    if (!s || typeof s !== 'string') return null;
    var t = s.replace(/\s+/g, ' ').trim();
    if (!t) return null;
    return t.length > 300 ? t.slice(0, 300) : t;
  }
  // Read a meta tag's content by attribute name/value pair, safely.
  function readMeta(attr, val) {
    try {
      if (typeof document === 'undefined') return null;
      var el = document.querySelector('meta[' + attr + '="' + val + '"]');
      if (!el) return null;
      return normTitle(el.getAttribute('content') || '');
    } catch (_) { return null; }
  }
  function readH1() {
    try {
      if (typeof document === 'undefined') return null;
      var nodes = document.getElementsByTagName('h1');
      for (var i = 0; i < nodes.length && i < 5; i++) {
        var n = nodes[i];
        if (!n) continue;
        if (n.getAttribute && n.getAttribute('aria-hidden') === 'true') continue;
        var t = normTitle(n.textContent || '');
        if (t) return t;
      }
      return null;
    } catch (_) { return null; }
  }
  // Public-page-only title extraction. Never reads inputs, cookies, storage.
  function getSafePageTitle() {
    var t = readMeta('property', 'og:title');
    if (t) return { title: t, source: 'og:title' };
    t = readMeta('name', 'twitter:title');
    if (t) return { title: t, source: 'twitter:title' };
    t = readH1();
    if (t) return { title: t, source: 'h1' };
    try {
      if (typeof document !== 'undefined') {
        var d = normTitle(document.title || '');
        if (d) return { title: d, source: 'document.title' };
      }
    } catch (_) {}
    return { title: null, source: null };
  }
  function buildPageContext() {
    try {
      if (typeof window === 'undefined' || !window.location) return null;
      var loc = window.location;
      var url = sanitizeUrl(loc.href || '');
      if (!url) return null;
      var parsed = null;
      try { parsed = new URL(url); } catch (_) { parsed = null; }
      var titleInfo = getSafePageTitle();
      var ref = (typeof document !== 'undefined' && document.referrer) ? sanitizeUrl(document.referrer) : null;
      if (ref && ref.length > 1000) ref = ref.slice(0, 1000);
      var ctx = {
        currentPageUrl: url,
        currentPageOrigin: parsed ? parsed.origin : (loc.origin || null),
        currentPagePath: parsed ? parsed.pathname : (loc.pathname || null),
        currentPageTitle: titleInfo.title,
        referrer: ref,
      };
      // Non-enumerable-ish hint for debug only; not sent to backend.
      ctx.__titleSource = titleInfo.source;
      return ctx;
    } catch (_) { return null; }
  }

  // Phase 9 — gated debug. Visitor opts in with:
  //   localStorage.setItem('gs:debug', '1')
  // Used to verify in production that the page-aware payload is leaving
  // the browser. Never logs cookies, tokens, or sensitive query params.
  function isDebug() {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem('gs:debug') === '1'; }
    catch (_) { return false; }
  }
  function dbg() {
    if (!isDebug()) return;
    try { console.log.apply(console, arguments); } catch (_) {}
  }

  // A history that did not come (no connection, a 5xx, too many requests) is
  // no empty conversation: `failed`, beside the empty list, for the caller to
  // ask again. One the server refuses (gone, not this visitor's) stays empty:
  // asking again would not change it.
  function readHistory(r) {
    if (r.ok) return r.json();
    var e = new Error('history_http_' + r.status);
    e.status = r.status;
    throw e;
  }
  function historyFailed(conversationId, err) {
    var st = err && err.status;
    return { conversationId: conversationId, messages: [], failed: st !== 400 && st !== 403 && st !== 404 };
  }

  window.__gs_mod_chat = {
    sendMessage: function (opts) {
      var apiBase = opts.apiBase;
      var workspaceId = opts.workspaceId;
      // `opts.fetchWith`, when provided by the runtime, transparently injects
      // the current session token AND retries once with a fresh one on 401/403.
      // Falling back to a plain fetch keeps backward compatibility with any
      // caller that hasn't been upgraded yet.
      var fetchWith = opts.fetchWith || function (url, init) {
        init = init || {}; init.credentials = init.credentials || 'include';
        var h = init.headers || {}; h['X-Widget-Token'] = opts.sessionToken || '';
        init.headers = h; return fetch(url, init);
      };
      var conversationId = opts.conversationId || null;
      // Only meaningful when there is no conversationId: asks the server to
      // create a fresh thread instead of reusing the visitor's open one.
      var forceNewConversation = !conversationId && !!opts.forceNewConversation;

      var attachmentId = opts.attachmentId || null;
      var text = opts.text;
      var departmentId = opts.departmentId || null;
      // Stable across retries of the SAME composed message (caller-owned —
      // see runtime.js's sendMessage/resendMessage). Lets the backend treat
      // a resend as idempotent instead of inserting a second row.
      var clientMessageId = opts.clientMessageId || null;
      var replyToMessageId = opts.replyToMessageId || null;
      // { id, version, locale } of the Smart Engagement message answered (first message only).
      var smartRule = opts.smartRule || null;
      // { locale } of the AI greeting drawn before this first message (the
      // intro preview): the server stores its own copy before the message.
      var aiIntro = opts.aiIntro || null;
      var onReply = opts.onReply;
      var onConversation = opts.onConversation;
      // Phase 7 — receives { conversationId, messageId } once the backend
      // has accepted and persisted the message. Drives the sending → sent
      // lifecycle transition. Never invoked on failure.
      var onAccepted = opts.onAccepted;
      var onError = opts.onError;

      if (!apiBase || !workspaceId) {
        if (onError) onError('missing_config');
        return;
      }

      var pageCtx = buildPageContext();
      var titleSource = pageCtx ? pageCtx.__titleSource : null;
      // Strip debug-only hint before sending over the wire.
      var pageCtxOut = null;
      if (pageCtx) {
        pageCtxOut = {
          currentPageUrl: pageCtx.currentPageUrl,
          currentPageOrigin: pageCtx.currentPageOrigin,
          currentPagePath: pageCtx.currentPagePath,
          currentPageTitle: pageCtx.currentPageTitle,
          referrer: pageCtx.referrer,
        };
        // The product the store says this page shows: a hint the server reads again from that store.
        if (opts.pageProduct) pageCtxOut.product_id = opts.pageProduct;
      }
      dbg('[Widget Runtime] active message sender', { file: 'runtime-chat.js', path: '/api/widget/message' });
      dbg('[Widget Runtime] page_context built', pageCtxOut ? {
        currentPageUrl: pageCtxOut.currentPageUrl,
        currentPagePath: pageCtxOut.currentPagePath,
        currentPageTitle: pageCtxOut.currentPageTitle,
        titleSource: titleSource,
      } : null);
      dbg('[Widget Runtime] payload includes page_context', !!pageCtxOut);

      // AI Proactive Nudge continuity — consumed exactly once, by the first
      // message the server accepts after a nudge's CTA opened the widget (a
      // failed send gives it back, below, for its retry). The backend
      // re-reads topic/message from widget_ai_nudges by this id; nothing
      // here is trusted for content, only used as a lookup key.
      var nudgeCtxOut;
      try {
        if (window.__gs_pending_nudge_context) {
          nudgeCtxOut = window.__gs_pending_nudge_context;
          window.__gs_pending_nudge_context = null;
        }
      } catch (_) {}

      // Public API identify() (window.__gs.push(['identify', {...}])) —
      // reuses these same visitor_name/visitor_email/visitor_phone fields
      // the pre-chat form already sends; no separate identity mechanism.
      var identifyData = null;
      try { identifyData = window.__gs_identify_data || null; } catch (_) {}

      fetchWith(apiBase + '/api/widget/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: workspaceId,
          conversation_id: conversationId || undefined,
          force_new_conversation: forceNewConversation || undefined,
          // A closed ticket is said (409 `ticket_closed`), not written past.
          tickets: opts.tickets || undefined,
          attachment_id: attachmentId || undefined,
          client_message_id: clientMessageId || undefined,
          reply_to_message_id: replyToMessageId || undefined,
          visitor_name: (identifyData && identifyData.name) || undefined,
          visitor_email: (identifyData && identifyData.email) || undefined,
          visitor_phone: (identifyData && identifyData.phone) || undefined,

          message: text,
          department_id: departmentId || undefined,
          // Canonical key only. Backend still accepts the legacy `pageContext`
          // alias from older deployed runtimes for backward compatibility.
          page_context: pageCtxOut || undefined,
          nudge_context: nudgeCtxOut || undefined,
          smart_rule: smartRule || undefined,
          ai_intro: aiIntro || undefined,
          // The guided flow it was written in (runtime.js createFlows).
          flow_run: opts.flowRun || undefined,
          // The language the widget speaks, while the platform has visitor languages.
          ui_language: opts.uiLanguage || undefined,
        }),
      })
        .then(function (r) {
          if (!r.ok) {
            // Read the sanitized public body (status + server-issued `code`
            // only — never a raw Postgres error) so debug diagnostics below
            // can report *why* without exposing internals to the console.
            return r.json().catch(function () { return null; }).then(function (body) {
              var e = new Error('http_' + r.status);
              e.status = r.status;
              e.code = (body && body.code) || null;
              e.ticket = (body && body.ticket) || null;
              // A plan limit names its key (`feature`): a 403 for
              // max_conversations means the monthly chat quota is full, and
              // the runtime switches to the leave-a-message form.
              e.feature = (body && typeof body.feature === 'string') ? body.feature : null;
              // Why it failed, for the bubble (runtime.js sendFailure): a
              // 429's wait (body, else the Retry-After header), and the
              // fields a 400 names.
              var ra = body && Number(body.retry_after);
              if (!ra) { try { ra = Number(r.headers && r.headers.get && r.headers.get('Retry-After')); } catch (_) { ra = 0; } }
              e.retryAfter = ra || null;
              e.fields = (body && body.details && typeof body.details === 'object') ? Object.keys(body.details) : null;
              throw e;
            });
          }
          return r.json();
        })
        .then(function (data) {
          nudgeCtxOut = null;
          if (data.conversation_id && onConversation) {
            onConversation(data.conversation_id);
          }
          // Phase 7 — backend-confirmed acceptance. Triggers sending → sent.
          if (onAccepted) {
            onAccepted({
              conversationId: data.conversation_id || null,
              messageId: data.message_id || null,
              // The rule's line stored before this message (smart_rule).
              openingMessage: data.opening_message || null,
              // The server's own copy of the AI greeting (ai_intro).
              introMessage: data.intro_message || null,
              // The message went on in the visitor's live conversation, not
              // the one asked for (one current conversation per visitor):
              // the caller loads that thread.
              continued: data.continued === true,
            });
          }
          if (data.reply && onReply) onReply(data.reply);
        })
        .catch(function (err) {
          // gs:debug-gated only. SAFE fields alone: no widget/session token,
          // no visitor/session/contact id, no raw request headers, no
          // service-role key, no raw Postgres error — see the P0 message-send
          // incident postmortem this diagnostic was added for.
          dbg('[Widget Runtime] message_send failed', {
            operation: 'message_send',
            status: (err && err.status) || null,
            code: (err && err.code) || null,
            conversation_present: !!conversationId,
          });
          // Unless another nudge was clicked meanwhile: that one is newer.
          if (nudgeCtxOut && !window.__gs_pending_nudge_context) window.__gs_pending_nudge_context = nudgeCtxOut;
          if (onError) onError(err);
        });
    },

    /**
     * Smart history continuation. Reads HttpOnly cookie server-side and
     * returns the most recent conversation if it is within the workspace's
     * configured continue window. Returns conversation_id + messages (or null).
     */
    loadHistory: function (opts) {
      var apiBase = opts.apiBase;
      var workspaceId = opts.workspaceId;
      var fetchWith = opts.fetchWith || function (url, init) {
        init = init || {}; init.credentials = init.credentials || 'include';
        var h = init.headers || {}; h['X-Widget-Token'] = opts.sessionToken || '';
        init.headers = h; return fetch(url, init);
      };
      var onResult = opts.onResult; // ({ conversationId, messages, failed? })

      if (!apiBase || !workspaceId) return;

      fetchWith(buildUrl(apiBase, '/api/widget/identity/history', { workspace_id: workspaceId }), {})
        .then(readHistory)
        .then(function (data) {
          if (onResult) {
            onResult({
              conversationId: data.conversation_id || null,
              messages: data.messages || [],
            });
          }
        })
        .catch(function (err) {
          if (onResult) onResult(historyFailed(null, err));
        });
    },

    /**
     * Explicit, thread-scoped history load. Unlike `loadHistory` (which asks
     * the server "what is this visitor's most recent conversation?"), this
     * loads exactly the conversation the caller named and never adopts a
     * different one. Used when the visitor picks a thread from the list.
     */
    loadConversationHistory: function (opts) {
      var apiBase = opts.apiBase;
      var workspaceId = opts.workspaceId;
      var conversationId = opts.conversationId;
      var fetchWith = opts.fetchWith || function (url, init) {
        init = init || {}; init.credentials = init.credentials || 'include';
        var h = init.headers || {}; h['X-Widget-Token'] = opts.sessionToken || '';
        init.headers = h; return fetch(url, init);
      };
      var onResult = opts.onResult; // ({ conversationId, messages, failed? })

      if (!apiBase || !workspaceId || !conversationId) {
        if (onResult) onResult({ conversationId: conversationId || null, messages: [] });
        return;
      }

      fetchWith(buildUrl(apiBase, '/api/widget/history', {
        workspace_id: workspaceId,
        conversation_id: conversationId,
        // 1 asks for `assigned_operator` (a renderer that draws it); none
        // leaves the parameter out, and the answer as it always was.
        operator: opts.operator,
        // Likewise `ticket`, while the workspace has tickets.
        ticket: opts.ticket,
      }), {})
        .then(readHistory)
        .then(function (data) {
          if (onResult) {
            onResult({
              // Authoritative: the requested thread, never a server-resolved one.
              conversationId: conversationId,
              messages: data.messages || [],
              // { name, avatar, online } of the operator the thread is
              // assigned to, or null (an older backend sends none).
              assignedOperator: data.assigned_operator || null,
              // Whether the team has the chat (an older backend does not say).
              withTeam: data.with_team,
              // The visitor's ticket it is, while there are tickets.
              ticket: data.ticket || null,
            });
          }
        })
        .catch(function (err) {
          if (onResult) onResult(historyFailed(conversationId, err));
        });
    },



    startPolling: function (opts) {
      var apiBase = opts.apiBase;
      var workspaceId = opts.workspaceId;
      // Polling lives long enough that the token WILL expire mid-loop. We
      // route every tick through fetchWith() so refresh + retry happen
      // transparently, and we never freeze with a stale token.
      var fetchWith = opts.fetchWith || function (url, init) {
        init = init || {}; init.credentials = init.credentials || 'include';
        var h = init.headers || {}; h['X-Widget-Token'] = opts.sessionToken || '';
        init.headers = h; return fetch(url, init);
      };
      var getConversationId = opts.getConversationId; // function returning current cid
      var onMessages = opts.onMessages;
      var onConversation = opts.onConversation;
      var onTick = opts.onTick; // (ok: boolean) — connection health signal
      // `getInterval()` (preferred) is re-evaluated before EVERY tick, so a
      // caller can slow the cadence while the tab is hidden and have it
      // snap back to full speed the instant it's visible again — without
      // tearing down and recreating the poll loop. Falls back to a fixed
      // `interval` for backward compatibility.
      var getInterval = typeof opts.getInterval === 'function'
        ? opts.getInterval
        : function () { return opts.interval || 5000; };

      var stopped = false;
      var timer = null;
      var inFlight = false;

      function scheduleNext() {
        if (stopped) return;
        timer = setTimeout(tick, Math.max(1000, getInterval() || 5000));
      }

      // A deliberate open or return to the foreground needs one fresh read;
      // coalesce repeated events and never overlap an in-flight request.
      function pollNow() {
        if (stopped || inFlight) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(tick, 0);
      }
      function onVisibilityChange() {
        if (document.visibilityState === 'visible') {
          pollNow();
        } else if (timer) {
          clearTimeout(timer);
          timer = null;
          scheduleNext();
        }
      }
      if (typeof document !== 'undefined' && document.addEventListener) {
        document.addEventListener('visibilitychange', onVisibilityChange);
      }

      function tick() {
        timer = null;
        if (stopped || inFlight) return;
        inFlight = true;
        var cid = typeof getConversationId === 'function' ? getConversationId() : null;
        var url = buildUrl(apiBase, '/api/widget/poll', {
          workspace_id: workspaceId,
          conversation_id: cid || undefined,
        });

        fetchWith(url, {})
          .then(function (r) {
            if (stopped) return null;
            if (!r.ok) {
              var failed = new Error('poll_http_' + r.status);
              if (r.status !== 403 || !cid || !opts.onConversationDenied) throw failed;
              // The server names a conversation it refuses: it is dropped, so
              // the next tick asks for the visitor's own. Any other 403 (the
              // session, the page) says nothing about the conversation.
              return r.json().catch(function () {}).then(function (body) {
                if (!stopped && body && body.code === 'CONVERSATION_ACCESS_DENIED') opts.onConversationDenied(cid);
                throw failed;
              });
            }
            return r.json();
          })
          .then(function (data) {
            if (stopped || !data) return;
            // The conversation may have changed while this answer was on its
            // way (a message opened a new one, another was opened): what it
            // says about the one before moves nothing, the next poll asks.
            var now = typeof getConversationId === 'function' ? getConversationId() : null;
            var late = (now || null) !== (cid || null) && data.conversation_id !== now;
            if (!late && data.conversation_id && onConversation) {
              // With its status: a fresh thread adopts only a live one; and
              // whether the team has it.
              onConversation(data.conversation_id, data.status || null, data.with_team);
            }
            if (!late && onMessages && data.messages && data.messages.length > 0) {
              onMessages(data.messages);
            }
            // Phase 8B — polling-mode call detection. When realtime is down
            // and an operator initiates a call, the widget learns about it
            // here. Dispatch is idempotent — runtime-call dedupes by call_id.
            if (data.active_call && data.active_call.id) {
              try {
                if (window.__gs_call && typeof window.__gs_call.ringingFromPoll === 'function') {
                  window.__gs_call.ringingFromPoll(data.active_call);
                } else if (window.__gs && typeof window.__gs.push === 'function') {
                  window.__gs.push(['call:ringing-poll', data.active_call]);
                }
              } catch (_) {}
            }
            if (onTick) onTick(true);
          })
          .catch(function () { if (!stopped && onTick) onTick(false); })
          .then(function () { inFlight = false; scheduleNext(); });
      }

      scheduleNext();

      return {
        pollNow: pollNow,
        stop: function () {
          stopped = true;
          if (timer) { clearTimeout(timer); timer = null; }
          if (typeof document !== 'undefined' && document.removeEventListener) {
            document.removeEventListener('visibilitychange', onVisibilityChange);
          }
        },
      };
    },
  };
})();
