# Realtime Vendor Security Recommendation

**Status:** Formal recommendation, not yet enacted. The production default
provider registration (`src/providers/bootstrap.ts`:
`providerRegistry.setActive('realtime', 'supabase')`) has **not** been
changed by this document. This predates the GoTrue-off cutover work and is
recorded here per that closure pass's instruction to document it formally
without blocking the cutover on it.

## Update — unguessable Supabase topics (C8 / H1 fix)

The "channel name is the only boundary" gap below is closed without Supabase
Auth:

- The Supabase publisher (`server/services/realtime/publishers/supabase.ts`)
  no longer broadcasts on canonical names. Each canonical channel maps to
  `<canonical>:<base64url(HMAC-SHA256(key, "v1|<audience>|<canonical>"))[0..32]>`
  (`server/services/realtime/channelTopic.ts`). Conversation channels get a
  separate operator topic and visitor topic, so a visitor cannot inject
  broadcasts that operators receive; operator-only channels have no visitor
  topic at all.
- Key: `REALTIME_CHANNEL_SECRET` (≥ 32 chars), else derived from
  `SUPABASE_SERVICE_ROLE_KEY`; with neither, publishing and topic hand-out
  fail closed (polling).
- Clients never compute topics. Operators get them from
  `/api/realtime/operator-{subscribe,inbox-subscribe,visitors-subscribe,presence-subscribe}`
  with `transport: 'supabase'` (session + workspace membership). The widget
  gets its conversation topic from `/api/realtime/subscribe` with
  `transport: 'supabase'`.
- `/api/realtime/subscribe` (both vendors) now also requires that the visitor
  identified by the signed HttpOnly `dvsid` cookie owns the conversation
  (`verifyConversationOwnership`, no client-supplied ids), instead of only
  checking the conversation is in the token's workspace.

The recommendation to prefer Centrifugo still stands (per-subscription
tokens, revocation on expiry), but Supabase is no longer publicly readable.

## Update: a change of rights ends open connections (2026-12)

The token routes check rights when they mint a token. After a member is
suspended or removed, changes role, loses their seat to the plan, is blocked,
or has their sessions revoked (sign out everywhere, password change, account
deletion), the server also closes their Centrifugo connections
(`server/services/realtime/memberConnections.ts`, the server API's
`disconnect` for `op_<user id>`), once the change is committed. It is best
effort and uses a code in 4000-4499, "connect again": the client asks for new
tokens, which are given by today's rights, so whoever may still read a channel
is back within seconds. A 403 for a channel is final for that channel. A paused
seat's connections are closed once per pause, not at every run of the hourly
job. For about two hours after another transport is saved (the longest a token
lives), sockets opened on Centrifugo before it are still published to, and
still closed this way.

What stays: a connection or subscription token that was already minted is
valid until it expires (`tokenTtlSeconds`, 1800 by default, 300 at the
least; Super Admin). Our clients ask for new tokens after this disconnect, the
connection's and every channel's (a panel tab opened before this release does
so for the connection only, until it is reloaded); a shorter lifetime narrows
it for any other client. Supabase Realtime has no such call, so there a kept
topic is readable until its key rotates.

A suspended, removed or blocked member's calls end too
(`server/services/calls/memberCalls.ts`): colleague calls are hung up, and the
member is taken out of the visitor calls they answer or have joined.

## Finding (original, pre-fix)

Supabase Realtime broadcast channels, as currently wired, are **not
authorized per-subscriber**. The practical access-control boundary for a
conversation's live message stream is knowledge of its channel name —
nothing else.

Evidence:

- Channel names are deterministic and computed client-side from two IDs
  neither of which is a secret to begin with:
  `ws:<workspace_id>:conv:<conversation_id>` — `buildChannelName()` in
  `server/services/realtime/types.ts:84-87`. `workspace_id` is embedded in
  the public widget loader/bootstrap payload; `conversation_id` is handed
  to the visitor's own browser and is also visible to any operator viewing
  the inbox.
- The client-side Supabase adapter (`src/realtime/providers/supabase.ts:29`)
  calls `supabase.channel(channel, { config: { broadcast: { self: false,
  ack: false } } })` and subscribes directly — no server-issued, per-channel
  token is requested or presented.
- No `realtime.messages` RLS policy or broadcast-authorization migration
  exists in this repository (`grep -rl "realtime.messages\|realtime_authorization\|broadcast.*authorization"
  database/migrations supabase/migrations` returns nothing), which is the
  mechanism Supabase Realtime uses to gate broadcast channel access.
  Without it, `supabase.channel(name)` succeeds for anyone holding a valid
  Supabase client (including the public anon key) who can name the
  channel.

Net effect: an actor who can enumerate or guess a `conversation_id` UUID
(36 hex characters — not brute-forceable, but potentially learnable from
logs, referrer leakage, a compromised extension, or a workspace member who
is not supposed to see a specific conversation) can subscribe to that
conversation's live message/typing/seen broadcast without ever being
checked against workspace membership.

## Contrast: Centrifugo

Centrifugo, the alternate realtime vendor already implemented in this
codebase, does not have this gap:

- Every operator connection is negotiated through
  `POST /api/realtime/operator-connect` /
  `operator-subscribe` / `operator-inbox-subscribe` /
  `operator-visitors-subscribe` (`server/routes/realtime.ts`), each gated
  by `authorizeOperator()` → `authorizeWorkspaceAccess()` — a first-party
  `gs_session` cookie check plus a `workspace_members` lookup, executed
  server-side, before any subscription token is issued
  (`server/routes/realtime.ts:364-368`).
- The token returned is scoped by the server to the specific channel(s)
  the caller is authorized for (`server/services/realtime/centrifugo.ts`),
  not a bare channel name the client can pick for itself.

This is the correct shape for a production authorization boundary; the
Supabase broadcast path is not.

## Recommendation

- **Production default: Centrifugo.** It should be the vendor new
  self-hosted deployments land on, and the one documented as supported.
- **Supabase Realtime: legacy/deprecated.** Keep the adapter
  (`src/realtime/providers/supabase.ts`) and the server-side publisher
  (`server/services/realtime/publishers/supabase.ts`) working — some
  self-hosted operators may not have a Centrifugo deployment available —
  but stop treating it as an equally-safe alternative. It should not be
  the default for new installs, and existing installs relying on it should
  be flagged as running with a weaker realtime authorization boundary
  until they either switch to Centrifugo or a Supabase Realtime broadcast
  authorization migration is added.

## Why this is not enacted in this pass

`src/providers/bootstrap.ts` currently sets `realtime` → `supabase` as the
active provider, and `docs/REALTIME_REGRESSION_CHECKLIST.md` documents a
**frozen baseline**: "do not refactor the widget runtime or realtime layer
unless a new, reproducible bug is filed against this checklist," and "all
scenarios must pass on both Centrifugo and Supabase realtime backends."
Switching the production default is a functional change to a frozen
subsystem and needs its own regression pass proving Centrifugo-by-default
is equivalent for every scenario in that checklist (visitor widget
bootstrap on both vendors, operator inbox live updates, typing/seen
receipts, reconnect/failover behavior, polling fallback). That is out of
scope for the GoTrue-off closure pass, which is about authentication
runtime dependencies, not realtime vendor selection — the auth migration
work does not touch or depend on which realtime vendor is active.

## Suggested follow-up (separate task)

1. Run the full `docs/REALTIME_REGRESSION_CHECKLIST.md` suite with
   `providerRegistry.setActive('realtime', 'centrifugo')` as the default
   and confirm parity with the current Supabase-default baseline.
2. Flip the default in `bootstrap.ts` once parity is confirmed.
3. Either add a Supabase Realtime broadcast-authorization migration
   (`realtime.messages` RLS) for installs that keep using it, or mark it
   explicitly deprecated in the admin Providers UI
   (`src/pages/admin/ProvidersPage.tsx` → `AdminRealtimeCard`) with a
   visible warning about the unauthenticated-channel gap documented above.
