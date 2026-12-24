# Realtime Regression Checklist

**Status:** Frozen baseline — do not refactor the widget runtime or realtime
layer unless a new, reproducible bug is filed against this checklist.

Scope of the freeze:

- `public/widget/runtime.js`
- `public/widget/runtime-rt-centrifugo.js`
- `public/widget/runtime-rt-supabase.js`
- `public/widget/runtime-rt-resolver.js`
- `public/widget/loader.js`
- `src/realtime/providers/centrifugo.ts`
- `src/realtime/providers/supabase.ts`
- `src/realtime/providers/polling.ts`
- `src/realtime/keepSubscribed.ts`
- `src/realtime/resolveClientRealtimeProvider.ts`
- `src/realtime/index.ts`
- `server/services/realtime/**`
- `server/routes/realtime.ts`

Run the full checklist before shipping any change that touches the files
above, even if the change looks unrelated. All scenarios must pass on both
Centrifugo and Supabase realtime backends.

---

## How to enable debug logs

Logs are off by default in production. Enable per environment:

### Visitor widget (browser)

Any one of:

- Admin → Widget settings → toggle **Debug mode** (persistent, server-driven)
- DevTools console: `localStorage.setItem('gs:debug', '1')` then reload
- DevTools console: `window.__gs_debug = true` then reload

Disable with `localStorage.removeItem('gs:debug')` or unsetting the toggle.

All visitor logs are namespaced `[Widget Runtime]` and never include
tokens, JWTs, or PII — only IDs, vendor names, FSM state names, and
transition reasons.

### Operator inbox (browser)

- Per-tab: `localStorage.setItem('rt:debug', '1')` then reload
- Per-build: set `VITE_RT_DEBUG=1` before `vite build`

All operator logs are namespaced `[rt:<scope>]` (e.g. `[rt:centrifugo]`).

### Server (Node)

- Set `RT_DEBUG=1` in the server environment, restart the Express server.

Server logs are namespaced `[rt:server:<scope>]`. Warnings always print
regardless of the flag — they indicate a fallback or degraded transport.

---

## Regression scenarios (all must pass)

For each scenario, capture the visitor console, the operator console, and
the server log if you have one. Compare against the **expected** column.

### 1. First open (cold start)

- **Setup:** new incognito window, no prior session.
- **Action:** open a page with the widget, click the launcher, send one
  message.
- **Expected visitor lifecycle:**
  `idle → bootstrapping → restoring_session → connecting → subscribing → connected (driver:subscribed)`
- **Expected:** no `transport reconnect — refreshing history` during boot.
- **Expected:** message appears in the operator inbox in <1s.

### 2. Operator reply, then visitor reply

- **Setup:** scenario 1 completed, operator inbox open.
- **Action:** operator sends a reply; visitor sends a follow-up.
- **Expected:** visitor receives the operator reply with no FSM state
  change.
- **Expected:** visitor composer stays sendable; the follow-up arrives in
  the operator inbox in <1s.
- **Expected:** no `illegal transition` warnings.

### 3. Visitor refresh mid-conversation

- **Setup:** active conversation with messages in both directions.
- **Action:** visitor presses F5.
- **Expected lifecycle:**
  `idle → bootstrapping → restoring_session → connecting → subscribing → connected (driver:subscribed)`
- **Expected:** prior history reloads; composer is sendable; new messages
  flow both ways.
- **Expected:** no `transport reconnect — refreshing history` during the
  initial restore.

### 4. Operator refresh mid-conversation

- **Setup:** active conversation, operator viewing the thread.
- **Action:** operator presses F5.
- **Expected:** inbox list and the open conversation re-subscribe; no
  `socket_closed` per-channel error spam.
- **Expected:** one `subscribe` frame per channel on the socket, and one
  socket.
- **Expected:** operator can send a reply immediately after the inbox
  re-renders.

### 5. Background tab → return

- **Setup:** active visitor conversation, healthy connection.
- **Action:** switch to another tab for 30+ seconds, switch back.
- **Expected:** widget logs `[wake] skipped` (not a forced reconnect).
- **Expected:** no FSM transition; composer stays sendable.
- **Expected:** no `transport reconnect — refreshing history`.

### 6. Centrifugo restart

- **Setup:** active conversation on the Centrifugo backend.
- **Action:** restart the Centrifugo container/process.
- **Expected visitor:** transport drops, FSM transitions
  `connected → reconnecting → connecting → subscribing → connected`
  within the reconnect backoff window (≤30s).
- **Expected operator:** same recovery; `resubscribeAll` runs exactly
  once per successful socket open (verified by the per-connection
  generation guard).
- **Expected:** no token-refresh storm; at most one forced refresh per
  rejected connect.
- **Expected:** messages sent during the gap are flushed once
  `connected` is reached.
- **Expected:** replies published during the gap are in the visitor's thread
  once `connected` is reached (the history is read after the subscribe ack).

### 6a. A long operator session

- **Setup:** operator panel open and idle for more than 30 minutes (or a
  shorter `realtime_token_ttl_seconds`).
- **Action:** a visitor writes before, during and after the socket's rotation;
  then restart the backend while the panel loads, and once more while it is
  open.
- **Expected:** every message shows in <1s, also half an hour later. After the
  rotation each channel was joined with a new token. A panel that loaded while
  the backend was away is live within a minute of its return, without a reload.
- **Action:** suspend the member, or take their Inbox role, while their panel
  is open.
- **Expected:** the server ends their connection, the panel asks for new tokens
  once, and what is refused (403) is not asked for again.

### 7. The visitor's network goes away and comes back

- **Setup:** active visitor conversation, healthy connection.
- **Action:** in the browser's network tools go offline for a few seconds and
  back online; write a message meanwhile. Repeat with the machine's own network
  cut for a minute while the browser still says it is online.
- **Expected:** one new connection about a second after the browser says it is
  back online, and within 35 seconds of silence (the server's ping interval and
  10 seconds) when it says nothing; the message goes and missed replies are in
  the thread.

---

## Known invariants (do not break)

These are load-bearing properties verified by the scenarios above. If a
future change violates any of them, the change is wrong — fix the change,
do not amend the invariant.

1. **`onReconnect` means a real reconnect.** It must NOT fire on the first
   successful connect. (Widget: `firstConnectDone` in
   `runtime-rt-centrifugo.js`. Operator: same flag in
   `src/realtime/providers/centrifugo.ts`.) In the widget it fires after the
   conversation's subscribe ack, never at the connect reply: the runtime reads
   the history on it, and what is published before the ack would be missed.
2. **`subscribing → connected` requires a subscribe ack.** The driver
   must call `hooks.onSubscribed({ channel, conversationId })` and the
   FSM bridge must verify `conversationId` matches the active one. The first
   ack has the thread's history read once more. Nothing is sent while the
   state is `subscribing`, so a subscription that fails is tried again (1, 2,
   4 and 8 seconds), then `hooks.fallbackToPolling('subscribe_failed')`; one
   the server refuses goes there at once.
3. **Wake events never reconnect a healthy `connected` socket.**
   `WAKE_RECOVERABLE` excludes `connected`. Recovery is owned by the
   driver's own ping/onclose: a socket that hears nothing for the ping
   interval of the connect reply and 10 seconds more is replaced (the widget's
   driver, the loader's presence socket and the operator's provider alike).
4. **`resubscribeAll` is generation-guarded.** Each channel's join captures
   the generation it started on and starts over on the live socket when
   `conn.generation` advanced. No per-channel spam on a dead socket.
5. **Centrifugo error code `105` (already subscribed) is benign.** Both
   widget and operator treat it as success. It must never set inbox
   status to `error` or trigger reconnect.
6. **A channel the operator's panel wants is held, or being asked for.** Every
   socket joins it with a new token; an `unsubscribe` push, a failed token
   request or a failed subscribe is followed by another try (1 to 60 seconds)
   while the socket lives, and handlers hear `open` only once the channel is
   held. One socket and one connect at a time. A 403 is final for the channel
   on that socket, and ends the connection when it is the connection's.
6a. **No single failed request decides for a whole panel session.** A
   negotiation that failed is not remembered; subscribers go through
   `keepSubscribed`, which asks again (2 to 60 seconds) and moves to the
   transport the server names, both ways, within 30 seconds: when the policy
   epoch changes (a lock, a failover) or the policy answer names another vendor
   than the tab has (a saved change). While no push channel is open, the Inbox's
   lists (30 s) and open thread (15 s) are read on a timer.
7. **No Edge Functions.** All backend logic runs in the Express server
   under `server/`. See `.lovable/memory/features/architecture.md`.
8. **No widget state waits without an end.** What the visitor writes waits
   for the live connection 3 seconds (`DIRECT_WAIT_MS` in `runtime.js`), then
   goes over plain HTTP, one message at a time in the order written; one that
   does not get through waits again and is tried less and less often (30
   seconds at most), never given up while the connection is away. Its thread
   is polled beside the driver until the driver is live. `subscribing` goes
   over to polling after 20 seconds without an ack (`SUBSCRIBE_WAIT_MS`), a
   driver whose connection is not live after 45 seconds does too
   (`CONNECT_WAIT_MS`: past its first four tries, so a restart of the realtime
   server stays on it), after about 11 seconds in an open panel of a page that
   never was live (a network that blocks the socket). The strict policy polls
   nothing. A chat opened without a network is `offline` until the browser
   says it is back, and a driver that was replaced no longer changes the
   state.
9. **One bubble per message, in the server's order.** The server's copy of a
   message this tab sent takes that message's bubble, told by the key of its
   send (`metadata.client_message_id`, on every delivery path); rows are placed
   by the server's time, never the device's; a `/poll` answer moves nothing
   once the conversation it was asked for has changed.

---

## When a scenario fails

1. Enable debug logs on the affected side (visitor / operator / server).
2. Reproduce and capture the full log.
3. Identify which invariant above is violated.
4. Fix the root cause in the smallest possible diff. Do NOT widen the
   FSM transition table, do NOT add new wake triggers, and do NOT
   bypass the generation guard.
5. Re-run the entire checklist — not just the failing scenario.
6. Update this document if the fix introduces a new invariant worth
   protecting.
