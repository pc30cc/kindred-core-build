/**
 * Centrifugo client adapter.
 *
 * Wraps the existing Centrifugo v5 bidirectional JSON protocol used by
 * the visitor widget runtime. Connection negotiation and per-channel
 * subscription tokens are obtained from the backend
 * (`/api/realtime/operator-connect`, `/api/realtime/operator-subscribe`)
 * — the same routes the Inbox already uses today, so the wire contract
 * is unchanged.
 *
 * Per-workspace singleton: one WebSocket multiplexes all channel
 * subscriptions in the same browser tab. This avoids opening N sockets
 * when the operator navigates between conversations.
 *
 * The rules of its life, all kept below:
 *   • One connect at a time (`connecting`), one current socket (`conn.ws`);
 *     whatever another socket still says is ignored.
 *   • A new socket joins every wanted channel with a NEW channel token. A
 *     token is used once, right after it was minted, so a channel never
 *     expires before the next planned rotation and always follows the
 *     person's rights of the moment.
 *   • The server taking a channel away (`unsubscribe` push) or the connection
 *     (`disconnect` push, close) means: get new tokens and join again.
 *   • A channel that could not be joined is tried again with backoff while the
 *     socket lives; its subscribers hear 'open' only once it is really held.
 *     The first one refused with "permission denied" has the connection
 *     negotiated anew, once: a channel token and a connection token go
 *     together only when both were minted for the same person.
 *   • A 403 is final: that channel is not asked for again on this socket, and
 *     a refused connection ends. Subscribers hear 'error' with the reason
 *     'refused' and do not retry either.
 */

import { fetchPlatformPublicConfig } from '@/lib/platformPublicConfig';
import type {
  ClientRealtimeProvider,
  NormalizedMessagePayload,
  OperatorEventPayload,
  RealtimeHandlers,
  RealtimeNegotiation,
  RealtimeSubscription,
} from '../types';
import { rtDebug, rtWarn } from '../debug';
import { getReconnectBackoffMultiplier } from '../policySnapshot';
import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';
import { doubtAccess } from '@/lib/accessWatch';

const API_BASE = (RESOLVED_API_BASE as string | undefined) || '';

/**
 * How long before a token's `expires_at` we proactively refresh it.
 * Server now issues 30min TTLs by default; refreshing 2min ahead gives
 * us plenty of margin even on a tab the browser has throttled to 1Hz
 * setTimeout while it was backgrounded.
 */
const TOKEN_REFRESH_LEAD_MS = 120_000;

/** The soonest a refresh runs: a failed one is tried again this much later. */
const TOKEN_REFRESH_RETRY_MS = 30_000;

/** Backoff schedule (ms) for socket reconnect attempts. Capped at 30s. */
const RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

/** Backoff schedule (ms) for one channel that could not be joined on a healthy socket. */
const CHANNEL_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 60_000];

/** The server ends a member's connection with this when their rights changed (server/services/realtime/memberConnections.ts). */
const RIGHTS_CHANGED_CODE = 4100;

/** A connection, and a channel, held this long starts its backoff over when it is lost. */
const CONNECTION_STEADY_MS = 10_000;
const CHANNEL_STEADY_MS = 60_000;

/**
 * Phase 2 — runtime hardening knobs read once per tab from the public
 * `widget_platform_settings` row. These are SAFETY caps and pacing
 * controls; the values fall back to safe defaults if the read fails or
 * the row is missing. Never throws.
 *
 *   • reconnectJitterPct: ±N% jitter applied to RECONNECT_DELAYS_MS so
 *     N tabs from the same operator (or N visitors after a regional
 *     network blip) don't all hammer /api/realtime/*-connect at the
 *     identical millisecond and trigger a thundering herd.
 *   • pendingMax: hard cap on the per-socket `pending` map so a stuck
 *     server can't grow that map unboundedly during a long outage.
 *   • messageDedupeEnabled / Window: drop duplicate `push` frames for
 *     the same `payload.id` before fan-out. Centrifugo CAN replay a
 *     push on resubscribe (rare, but documented), and any future
 *     bridge from a different transport could re-emit the same id.
 *     The ring is per channel and bounded.
 */
interface ClientHardeningSettings {
  reconnectJitterPct: number;
  pendingMax: number;
  messageDedupeEnabled: boolean;
  messageDedupeWindow: number;
}

const HARDENING_DEFAULTS: ClientHardeningSettings = {
  reconnectJitterPct: 20,
  pendingMax: 256,
  messageDedupeEnabled: true,
  messageDedupeWindow: 200,
};

let hardeningCache: ClientHardeningSettings | null = null;
let hardeningInflight: Promise<ClientHardeningSettings> | null = null;

function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const i = Math.trunc(n);
  if (i < min) return min;
  if (i > max) return max;
  return i;
}

async function loadHardening(): Promise<ClientHardeningSettings> {
  if (hardeningCache) return hardeningCache;
  if (hardeningInflight) return hardeningInflight;
  hardeningInflight = (async () => {
    try {
      // The server's sanitized projection (get_widget_platform_settings) —
      // the raw table holds secrets (alert_webhook_secret) and never leaves it.
      const data = (await fetchPlatformPublicConfig()).realtime;
      const value: ClientHardeningSettings = data
        ? {
            reconnectJitterPct: clampInt(data.realtime_reconnect_jitter_pct, 0, 50, 20),
            pendingMax: clampInt(data.realtime_pending_max, 32, 4096, 256),
            messageDedupeEnabled: data.realtime_message_dedupe_enabled !== false,
            messageDedupeWindow: clampInt(data.realtime_message_dedupe_window, 16, 4096, 200),
          }
        : HARDENING_DEFAULTS;

      hardeningCache = value;
      return value;
    } catch {
      hardeningCache = HARDENING_DEFAULTS;
      return HARDENING_DEFAULTS;
    } finally {
      hardeningInflight = null;
    }
  })();
  return hardeningInflight;
}

/**
 * Synchronous accessor — returns the cached value or the safe default.
 * Used inside hot paths (onmessage / scheduleReconnect) where we don't
 * want to await. The async loader is kicked off the first time a
 * connection is built.
 */
function getHardeningSync(): ClientHardeningSettings {
  return hardeningCache || HARDENING_DEFAULTS;
}

/** Apply ±jitterPct% jitter to a base delay. Always >= 0. */
function jitter(baseMs: number, jitterPct: number): number {
  if (!jitterPct || jitterPct <= 0) return baseMs;
  const span = baseMs * (jitterPct / 100);
  const offset = (Math.random() * 2 - 1) * span;
  return Math.max(0, Math.round(baseMs + offset));
}

/**
 * Returns true if `id` was already seen on the channel whose ring this is
 * within the dedupe window — caller should drop the frame. Otherwise records
 * the id and returns false. Bounded ring per channel.
 */
function rememberAndCheckSeen(ring: Map<string, true>, id: string, window: number): boolean {
  if (ring.has(id)) return true;
  ring.set(id, true);
  // Evict oldest entries beyond the window.
  while (ring.size > window) {
    const firstKey = ring.keys().next().value as string | undefined;
    if (firstKey === undefined) break;
    ring.delete(firstKey);
  }
  return false;
}

interface SubscribeResponse {
  vendor: 'centrifugo' | 'polling_builtin';
  channel?: string;
  token?: string;
  expires_at?: number;
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/**
 * What a token route answered. `refused` (403, or 404 for a conversation that
 * is not there) is the server's decision about this person's rights today:
 * final, never asked again in a loop. Everything else that is not an answer
 * (network, 5xx, 429, a 401 while the session changes) is worth another try.
 */
type Answer<T> = { kind: 'ok'; body: T } | { kind: 'refused' } | { kind: 'failed' };

async function postRealtime<T>(route: string, body: Record<string, string>): Promise<Answer<T>> {
  try {
    const res = await fetch(`${API_BASE}${route}`, {
      credentials: 'include',
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
    if (res.status === 403 || (res.status === 404 && 'conversation_id' in body)) return { kind: 'refused' };
    if (!res.ok) return { kind: 'failed' };
    return { kind: 'ok', body: (await res.json()) as T };
  } catch {
    return { kind: 'failed' };
  }
}

/**
 * Fetch a fresh connection negotiation. Callers pass the real lifecycle
 * stage explicitly — 'refresh' for the proactive re-negotiation on a
 * still-healthy socket, 'reconnect' after an established socket closed,
 * 'initial' while no CONNECT was ever acknowledged. Independent of the
 * provider's cached negotiation so a long-lived tab never gets stuck on a
 * stale token.
 */
function negotiateConnect(
  workspaceId: string,
  intent: 'initial' | 'refresh' | 'reconnect',
): Promise<Answer<RealtimeNegotiation>> {
  return postRealtime('/api/realtime/operator-connect', { workspace_id: workspaceId, intent });
}

/**
 * A fresh subscription token for one channel. The member's own channel
 * (`ws:<wsId>:user:<userId>`: colleague calls, team chat) is minted for the
 * session's user only, so the user id in its name is never sent: asking for
 * another member's channel answers with this member's, which is not the
 * channel asked for and is never subscribed (attemptJoin).
 */
function requestChannelToken(parsed: ParsedChannel): Promise<Answer<SubscribeResponse>> {
  const workspace = { workspace_id: parsed.workspaceId };
  switch (parsed.kind) {
    case 'conversation':
      return postRealtime('/api/realtime/operator-subscribe', { ...workspace, conversation_id: parsed.conversationId });
    case 'inbox':
      return postRealtime('/api/realtime/operator-inbox-subscribe', workspace);
    case 'operators':
      return postRealtime('/api/realtime/operator-presence-subscribe', workspace);
    case 'user':
      return postRealtime('/api/realtime/operator-user-subscribe', workspace);
    default:
      return postRealtime('/api/realtime/operator-visitors-subscribe', workspace);
  }
}

/**
 * Parse a workspace channel and decide which subscription endpoint to use.
 *  - ws:<wsId>:conv:<convId> → per-conversation token endpoint
 *  - ws:<wsId>:inbox         → operator inbox token endpoint
 *  - ws:<wsId>:visitors      → operator visitors token endpoint
 *  - ws:<wsId>:operators     → operator presence token endpoint
 *  - ws:<wsId>:user:<uid>    → the member's own channel (operator-user-subscribe)
 */
type ParsedChannel =
  | { kind: 'conversation'; workspaceId: string; conversationId: string }
  | { kind: 'inbox'; workspaceId: string }
  | { kind: 'visitors'; workspaceId: string }
  | { kind: 'operators'; workspaceId: string }
  | { kind: 'user'; workspaceId: string; userId: string };

function parseChannel(channel: string): ParsedChannel | null {
  let m = /^ws:([^:]+):conv:(.+)$/.exec(channel);
  if (m) return { kind: 'conversation', workspaceId: m[1], conversationId: m[2] };
  m = /^ws:([^:]+):inbox$/.exec(channel);
  if (m) return { kind: 'inbox', workspaceId: m[1] };
  m = /^ws:([^:]+):visitors$/.exec(channel);
  if (m) return { kind: 'visitors', workspaceId: m[1] };
  m = /^ws:([^:]+):operators$/.exec(channel);
  if (m) return { kind: 'operators', workspaceId: m[1] };
  m = /^ws:([^:]+):user:([^:]+)$/.exec(channel);
  if (m) return { kind: 'user', workspaceId: m[1], userId: m[2] };
  return null;
}

/** A Centrifugo protocol frame, as far as this client reads one. */
interface CentrifugoFrame {
  id?: number;
  error?: { code?: number | string; message?: string };
  /** The connect reply: how often the server pings, in seconds. */
  connect?: { ping?: number };
  push?: {
    channel?: string;
    pub?: { data?: { type?: string; payload?: Record<string, unknown> } };
    /** The server took this one channel away; the socket stays open. */
    unsubscribe?: { code?: number; reason?: string };
    disconnect?: { code?: number; reason?: string };
  };
  [key: string]: unknown;
}

/** What a caught error may carry (Centrifugo errors add `code`, sockets `reason`). */
type ErrorLike = { message?: string; reason?: string; code?: number | string } | null | undefined;

/** One wanted channel: who listens to it and where it stands. */
interface ChannelEntry {
  channel: string;
  parsed: ParsedChannel;
  handlers: Set<RealtimeHandlers>;
  /**
   * The socket generation on which the server acknowledged this channel
   * (0: not held). A new socket bumps `generation`, so a value from an older
   * socket simply stops matching. This is what stops the same channel being
   * subscribed twice on one socket (Centrifugo answers 105).
   */
  subscribedGen: number;
  /** When it was last acknowledged, and until when its token holds it. */
  joinedAt: number;
  expiresAt: number;
  /** The join in flight: a second caller waits on it instead of sending its own frame. */
  joining: Promise<void> | null;
  attempt: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  /**
   * Phase 2 — message dedupe ring. Bounded by messageDedupeWindow from
   * platform settings. Plain Map (insertion order) lets us evict the oldest
   * in O(1) without a separate LRU lib. Released with the entry.
   */
  seen: Map<string, true>;
}

/** The tab's one connection of a workspace. */
interface SharedConnection {
  /** The current socket. Null between two of them. */
  ws: WebSocket | null;
  /** True from the CONNECT ack of `ws` until it is dropped. */
  connected: boolean;
  /**
   * A connect is under way (negotiation, socket, CONNECT). Set before the
   * first await and cleared at its end, so nothing arms a second one.
   */
  connecting: boolean;
  /** Settles once the first connect ended, either way. Never rejects. */
  ready: Promise<void>;
  /** Told when `ws` is dropped: ends the wait for its CONNECT. */
  onDropped: (() => void) | null;
  nextId: number;
  pending: Record<number, (reply: CentrifugoFrame) => void>;
  channels: Map<string, ChannelEntry>;
  /** Workspace this connection belongs to (for token refresh). */
  workspaceId: string;
  /** Currently negotiated connection token + expiry (ms epoch). */
  token: string;
  tokenExpiresAt: number;
  wsUrl: string;
  /** Reconnect bookkeeping. `connectedAt`: when `ws` was acknowledged. */
  connectedAt: number;
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  refreshTimer: ReturnType<typeof setTimeout> | null;
  /** Set true when the last subscriber left, or the server refused the connection. */
  disposed: boolean;
  /**
   * Monotonic generation counter — incremented every time a NEW socket is
   * opened. Async tasks (notably a channel's join) capture the generation
   * they started with and start over the moment they detect the live
   * generation has moved on.
   */
  generation: number;
  /**
   * Set right before refreshConnection() intentionally drops the socket to
   * rotate onto a freshly-negotiated token. The connect that follows must NOT
   * negotiate again nor report a real reconnect (nothing was unexpectedly
   * lost) — consumed (read once, reset to false) by scheduleReconnect's very
   * next timer callback.
   */
  rotating: boolean;
  /**
   * True once this shared connection has completed at least one successful
   * Centrifugo CONNECT handshake. This is the ONLY source of truth for
   * "did a connection ever exist" — token presence, a live WebSocket,
   * onopen firing, or reconnectAttempt are NOT proof, since all of those
   * can happen while the very first CONNECT is still pending or gets
   * rejected. Before this flips true, scheduleReconnect's retries are
   * initial-connection recovery and must emit zero reconnect telemetry.
   */
  everConnected: boolean;
  /** Its token was replaced over a "permission denied" once: not again. */
  deniedOnce: boolean;
}

/** Keyed by workspace: a new assignment of the socket URL never opens a second one beside the first. */
const sharedConns = new Map<string, SharedConnection>();

type Status = Parameters<NonNullable<RealtimeHandlers['onStatus']>>[0];

function tell(entry: ChannelEntry, status: Status, reason?: string): void {
  // A copy: a subscriber may leave while it is being told.
  for (const h of [...entry.handlers]) h.onStatus?.(status, reason ? { reason } : undefined);
}

function tellAll(conn: SharedConnection, status: Status, reason?: string): void {
  for (const entry of [...conn.channels.values()]) tell(entry, status, reason);
}

/** True when `entry` is already subscribed on the live socket. */
function isJoined(conn: SharedConnection, entry: ChannelEntry): boolean {
  return conn.connected && entry.subscribedGen === conn.generation;
}

function buildConnection(workspaceId: string, negotiation: RealtimeNegotiation): SharedConnection {
  const conn: SharedConnection = {
    ws: null,
    connected: false,
    connecting: false,
    ready: Promise.resolve(),
    onDropped: null,
    nextId: 1,
    pending: {},
    channels: new Map(),
    workspaceId,
    token: negotiation.token!,
    // Server emits `expires_at` already in epoch milliseconds
    // (see server/services/realtime/centrifugo.ts: `expires_at: exp * 1000`).
    // Do NOT multiply again — doing so produced a value ~1.78e21 which,
    // when passed to setTimeout in `scheduleTokenRefresh`, exceeded the
    // 32-bit timer max and was clamped to ~1ms by the browser, causing
    // a steady-state 2s connect/refresh storm against /api/realtime/operator-connect.
    tokenExpiresAt: negotiation.expires_at || Date.now() + 9 * 60_000,
    wsUrl: negotiation.ws_url!,
    connectedAt: 0,
    reconnectAttempt: 0,
    reconnectTimer: null,
    refreshTimer: null,
    disposed: false,
    generation: 0,
    rotating: false,
    everConnected: false,
    deniedOnce: false,
  };
  // Phase 2 — kick off the hardening-settings prefetch (non-blocking).
  // First connection on this tab will use defaults; subsequent reconnects
  // pick up the platform-configured values.
  void loadHardening();
  // The provider has just negotiated this token and address.
  conn.ready = connect(conn, false);
  return conn;
}

/** End the connection for good: nobody listens any more, or it was refused. */
function disposeConnection(conn: SharedConnection): void {
  conn.disposed = true;
  if (sharedConns.get(conn.workspaceId) === conn) sharedConns.delete(conn.workspaceId);
  if (conn.reconnectTimer) { clearTimeout(conn.reconnectTimer); conn.reconnectTimer = null; }
  for (const entry of conn.channels.values()) {
    if (entry.retryTimer) { clearTimeout(entry.retryTimer); entry.retryTimer = null; }
  }
  if (conn.ws) dropSocket(conn, conn.ws);
}

/**
 * One connect, from the negotiation (when asked for) to the channels: opens
 * the socket, performs the Centrifugo `connect` handshake and joins every
 * wanted channel. Never rejects: whatever ends it early arms the next try.
 */
async function connect(conn: SharedConnection, negotiate: boolean): Promise<void> {
  conn.connecting = true;
  try {
    if (!negotiate || await renegotiate(conn)) {
      if (!conn.disposed) await openSocket(conn);
    }
  } finally {
    conn.connecting = false;
  }
  if (!conn.connected) {
    scheduleReconnect(conn);
    return;
  }
  await resubscribeAll(conn);
}

/**
 * Fresh connection token and address. Multi-node topology: after any
 * transport FAILURE the client must ask the backend for a FRESH assignment
 * instead of retrying the same endpoint — that is how a drained or lost
 * Centrifugo node hands its clients over without a forced disconnect. In
 * single-node mode this simply returns the same ws_url.
 */
async function renegotiate(conn: SharedConnection): Promise<boolean> {
  // The memoized resolver must not hand the lost connection's token to a
  // later connection either. (Imported here: the resolver imports this file.)
  void import('../resolveClientRealtimeProvider')
    .then(({ invalidateClientRealtimeCache }) => invalidateClientRealtimeCache(conn.workspaceId))
    .catch(() => { /* noop */ });
  // Until a CONNECT was acknowledged there is nothing to "reconnect" to:
  // every retry before that is initial-connection recovery, never counted as
  // a reconnect (see `everConnected`).
  const fresh = await negotiateConnect(conn.workspaceId, conn.everConnected ? 'reconnect' : 'initial');
  if (conn.disposed) return false;
  if (fresh.kind === 'refused') {
    refuseConnection(conn);
    return false;
  }
  if (!applyNegotiation(conn, fresh)) {
    rtWarn('centrifugo', 'token negotiation failed; will retry', { everConnected: conn.everConnected });
    return false;
  }
  return true;
}

function applyNegotiation(conn: SharedConnection, fresh: Answer<RealtimeNegotiation>): boolean {
  if (fresh.kind !== 'ok' || !fresh.body?.token) return false;
  conn.token = fresh.body.token;
  // expires_at is already epoch ms from the server — do not scale.
  conn.tokenExpiresAt = fresh.body.expires_at || Date.now() + 9 * 60_000;
  if (fresh.body.ws_url) conn.wsUrl = fresh.body.ws_url;
  return true;
}

/** The server no longer lets this person connect: said once, not asked again. */
function refuseConnection(conn: SharedConnection): void {
  rtWarn('centrifugo', 'connection refused by the server');
  const entries = [...conn.channels.values()];
  disposeConnection(conn);
  for (const entry of entries) tell(entry, 'error', 'refused');
}

/** Open a socket and wait for its CONNECT. Leaves `conn.connected` set, or the socket dropped. */
function openSocket(conn: SharedConnection): Promise<void> {
  return new Promise<void>((resolve) => {
    // Any in-flight async task bound to the PREVIOUS generation will compare
    // its captured generation against this new value and start over.
    conn.generation += 1;
    let ws: WebSocket;
    try {
      ws = new WebSocket(conn.wsUrl);
    } catch (err) {
      rtWarn('centrifugo', 'socket could not be created', { error: String((err as ErrorLike)?.message || err) });
      resolve();
      return;
    }
    conn.ws = ws;
    conn.onDropped = resolve;
    attachSocketHandlers(conn, ws);
    ws.addEventListener('open', async () => {
      if (conn.ws !== ws) return;
      try {
        await sendOnConn(conn, 'connect', { token: conn.token, name: 'inbox' });
      } catch (err) {
        // Refused, or no answer: a socket without a CONNECT is of no use, and
        // left open the server would end it later, over its replacement.
        rtWarn('centrifugo', 'connect failed', { error: String((err as ErrorLike)?.message || err) });
        dropSocket(conn, ws);
        return;
      }
      if (conn.ws !== ws) return;
      conn.connected = true;
      conn.everConnected = true;
      conn.connectedAt = Date.now();
      scheduleTokenRefresh(conn);
      resolve();
    }, { once: true });
  });
}

function attachSocketHandlers(conn: SharedConnection, ws: WebSocket): void {
  // A network that went away closes no socket. The connect reply says how
  // often the server pings: nothing at all for that long and 10 seconds more
  // is a dead socket, whose end is handled now, whenever the browser closes it.
  let pingEveryMs = 0;
  let silentTimer: ReturnType<typeof setTimeout> | null = null;
  const heardFromServer = () => {
    if (silentTimer) clearTimeout(silentTimer);
    silentTimer = pingEveryMs ? setTimeout(() => {
      if (conn.ws !== ws) return;
      rtWarn('centrifugo', 'no ping from the server');
      dropSocket(conn, ws);
    }, pingEveryMs + 10_000) : null;
  };
  ws.onmessage = (ev) => {
    if (conn.ws !== ws) return;
    heardFromServer();
    const lines = String(ev.data || '').split('\n');
    for (const line of lines) {
      if (!line) continue;
      let frame: CentrifugoFrame;
      try {
        frame = JSON.parse(line);
      } catch {
        continue;
      }
      // Centrifugo keepalive (empty object) → echo back.
      if (!frame.id && !frame.push && !frame.error) {
        try {
          ws.send('{}');
        } catch {
          /* noop */
        }
        continue;
      }
      if (Number(frame.connect?.ping) > 0) {
        pingEveryMs = Number(frame.connect?.ping) * 1000;
        heardFromServer();
      }
      if (frame.id && conn.pending[frame.id]) {
        const cb = conn.pending[frame.id];
        delete conn.pending[frame.id];
        cb(frame);
        continue;
      }
      if (frame.push?.channel) {
        const entry = conn.channels.get(frame.push.channel);
        if (!entry) continue;
        if (frame.push.pub?.data) deliver(entry, frame.push.pub.data);
        // The channel's token ran out, or the server took the channel away:
        // the socket stays open and says nothing more about it.
        else if (frame.push.unsubscribe) channelLost(conn, entry, frame.push.unsubscribe);
      }
      // Centrifugo server may push a disconnect frame before it closes the
      // socket. The connect that follows negotiates afresh in every case.
      if (frame.push?.disconnect) {
        rtWarn('centrifugo', 'server disconnect push', {
          code: frame.push.disconnect.code,
          reason: frame.push.disconnect.reason,
        });
      }
    }
  };
  ws.onclose = (ev?: CloseEvent) => {
    if (silentTimer) { clearTimeout(silentTimer); silentTimer = null; }
    if (conn.ws !== ws) return;
    rtDebug('centrifugo', 'socket closed', { code: ev?.code, reason: ev?.reason });
    dropSocket(conn, ws);
    if (ev?.code === RIGHTS_CHANGED_CODE) doubtAccess('rights');
  };
  ws.onerror = () => {
    if (conn.ws !== ws) return;
    rtWarn('centrifugo', 'socket error');
    tellAll(conn, 'error');
    // onclose will follow → reconnect logic runs there.
  };
}

/** Fan one publication out to the channel's subscribers. */
function deliver(entry: ChannelEntry, data: { type?: string; payload?: Record<string, unknown> }): void {
  const handlers = [...entry.handlers];
  if (data?.type === 'message' && data.payload) {
    const payload = data.payload as unknown as NormalizedMessagePayload;
    // Phase 2 — message dedupe. Centrifugo can replay a recent push
    // on resubscribe; drop duplicates by payload.id before fan-out.
    const { messageDedupeEnabled, messageDedupeWindow } = getHardeningSync();
    const payloadId = (payload as { id?: unknown } | null)?.id;
    if (messageDedupeEnabled && payloadId
      && rememberAndCheckSeen(entry.seen, String(payloadId), messageDedupeWindow)) return;
    handlers.forEach((h) => h.onMessage?.(payload));
  } else if (data?.type === 'typing') {
    handlers.forEach((h) => h.onTyping?.(data.payload || {}));
  } else if (data?.type === 'seen') {
    handlers.forEach((h) => h.onSeen?.(data.payload || {}));
  } else if (data?.type === 'event' && data.payload) {
    // Phase 5 — operator-only event envelope.
    handlers.forEach((h) => h.onEvent?.(data.payload as unknown as OperatorEventPayload));
  }
  // Unknown envelope types are silently dropped (forward-safe).
}

/**
 * The end of the current socket, whoever noticed it: its close, its silence, a
 * CONNECT that failed, a rotation, the last subscriber leaving. Nothing it
 * says afterwards counts.
 */
function dropSocket(conn: SharedConnection, ws: WebSocket): void {
  if (conn.ws !== ws) return;
  ws.onmessage = null;
  ws.onclose = null;
  ws.onerror = null;
  // Lost right after it connected, again and again: not in a tight loop.
  if (conn.connected && Date.now() - conn.connectedAt >= CONNECTION_STEADY_MS) conn.reconnectAttempt = 0;
  conn.ws = null;
  conn.connected = false;
  if (conn.refreshTimer) { clearTimeout(conn.refreshTimer); conn.refreshTimer = null; }
  try { ws.close(); } catch { /* noop */ }
  // Reject any in-flight commands so callers don't hang forever.
  const pending = Object.values(conn.pending);
  conn.pending = {};
  for (const cb of pending) {
    try { cb({ error: { message: 'socket_closed' } }); } catch { /* noop */ }
  }
  const dropped = conn.onDropped;
  conn.onDropped = null;
  dropped?.();
  if (conn.disposed) return;
  tellAll(conn, 'closed');
  scheduleReconnect(conn);
}

function scheduleReconnect(conn: SharedConnection): void {
  // While a connect is under way its own end arms the next try; a second one
  // would open a second socket beside the first.
  if (conn.disposed || conn.reconnectTimer || conn.connecting || conn.connected) return;
  // If no subscribers remain, there's nothing to reconnect for.
  if (conn.channels.size === 0) return;
  const baseDelay = RECONNECT_DELAYS_MS[Math.min(conn.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
  const delay = backoff(baseDelay);
  conn.reconnectAttempt += 1;
  rtDebug('centrifugo', 'scheduling reconnect', { attempt: conn.reconnectAttempt, baseDelayMs: baseDelay, delayMs: delay });
  tellAll(conn, 'connecting');
  conn.reconnectTimer = setTimeout(() => {
    conn.reconnectTimer = null;
    if (conn.disposed) return;
    // A rotation we caused ourselves is not a failure: refreshConnection has
    // just negotiated a fresh token and ws_url and dropped the socket on
    // purpose to pick them up; nothing was lost and no node drained. A second
    // negotiation here would tag itself intent:'reconnect' and inflate the
    // reconnect metric with events the client manufactured. In every other
    // case we don't trust the token we hold: the server may have rejected it,
    // or ended the connection because this person's rights changed.
    const rotation = conn.rotating && Date.now() < conn.tokenExpiresAt - TOKEN_REFRESH_LEAD_MS;
    conn.rotating = false;
    void connect(conn, !rotation);
  }, delay);
}

/**
 * Phase 6C — multiply the base delay by the effective policy multiplier
 * BEFORE jitter, then cap at 60s so a misconfigured multiplier can never
 * produce minute-scale stalls. Phase 2 — ±jitterPct% randomness so a
 * region-wide outage doesn't produce N tabs reconnecting at the identical
 * millisecond.
 */
function backoff(baseDelay: number): number {
  const scaled = Math.min(60_000, baseDelay * getReconnectBackoffMultiplier());
  return jitter(scaled, getHardeningSync().reconnectJitterPct);
}

/**
 * Plan the rotation: ahead of the first token to run out, the connection's or
 * a channel's. When that moment has passed already (a refresh that failed, a
 * token that was nearly spent on arrival) it runs a little later.
 */
function scheduleTokenRefresh(conn: SharedConnection): void {
  if (conn.refreshTimer) { clearTimeout(conn.refreshTimer); conn.refreshTimer = null; }
  if (!conn.connected) return;
  let expiresAt = conn.tokenExpiresAt;
  for (const entry of conn.channels.values()) {
    if (isJoined(conn, entry)) expiresAt = Math.min(expiresAt, entry.expiresAt);
  }
  const msUntil = expiresAt - Date.now() - TOKEN_REFRESH_LEAD_MS;
  conn.refreshTimer = setTimeout(() => {
    conn.refreshTimer = null;
    void refreshConnection(conn);
  }, Math.max(msUntil, TOKEN_REFRESH_RETRY_MS));
}

async function refreshConnection(conn: SharedConnection): Promise<void> {
  const ws = conn.ws;
  if (!ws || !conn.connected) return;
  const fresh = await negotiateConnect(conn.workspaceId, 'refresh');
  // The socket ended meanwhile: its reconnect negotiates for itself.
  if (conn.ws !== ws) return;
  if (fresh.kind === 'refused') {
    refuseConnection(conn);
    return;
  }
  if (!applyNegotiation(conn, fresh)) {
    rtWarn('centrifugo', 'proactive token refresh failed; will retry');
    scheduleTokenRefresh(conn);
    return;
  }
  // Centrifugo v5 supports in-place connection token refresh via the
  // `refresh` command — but our backend re-issues full negotiations and
  // the server-side TTL is generous. Simpler & safer: just rotate the
  // socket. The reconnect path rejoins everything with fresh channel tokens.
  rtDebug('centrifugo', 'rotating socket for token refresh');
  conn.rotating = true;
  dropSocket(conn, ws);
}

/** Join every wanted channel on the socket that has just connected. */
async function resubscribeAll(conn: SharedConnection): Promise<void> {
  await Promise.all([...conn.channels.values()].map((entry) => joinChannel(conn, entry)));
}

/** Join `entry` on the live socket, unless it is held already. Never rejects. */
function joinChannel(conn: SharedConnection, entry: ChannelEntry): Promise<void> {
  if (entry.joining) return entry.joining;
  if (!conn.connected || isJoined(conn, entry)) return Promise.resolve();
  if (entry.retryTimer) { clearTimeout(entry.retryTimer); entry.retryTimer = null; }
  entry.joining = attemptJoin(conn, entry);
  return entry.joining;
}

async function attemptJoin(conn: SharedConnection, entry: ChannelEntry): Promise<void> {
  try {
    let tokenRefused = false;
    // Starts over when the socket was replaced on the way, so the channel is
    // joined on the one that lives; a socket that is down ends it, and its
    // successor's connect joins the channel.
    while (conn.connected && conn.channels.get(entry.channel) === entry) {
      const generation = conn.generation;
      const onThisSocket = () => conn.connected && conn.generation === generation;

      const answer = await requestChannelToken(entry.parsed);
      if (!onThisSocket()) continue;
      if (conn.channels.get(entry.channel) !== entry) return;
      const sub = answer.kind === 'ok' ? answer.body : null;
      if (answer.kind === 'refused' || (sub?.token && sub.channel !== entry.channel)) {
        rtWarn('centrifugo', 'channel refused', { channel: entry.channel });
        tell(entry, 'error', 'refused');
        return;
      }
      if (!sub?.token || sub.vendor !== 'centrifugo') {
        retryChannel(conn, entry, 'subscribe_token_unavailable');
        return;
      }

      try {
        await sendOnConn(conn, 'subscribe', { channel: entry.channel, token: sub.token });
      } catch (err) {
        if (!onThisSocket()) continue;
        const code = Number((err as ErrorLike)?.code) || 0;
        const msg = String((err as ErrorLike)?.message || err);
        // Already-subscribed is BENIGN: the server holds the channel for us.
        if (code !== 105 && !/already\s*subscribed/i.test(msg)) {
          // A token the server does not take gets one immediate replacement.
          if (!tokenRefused && (code === 109 || /token|expired|unauthorized|401/i.test(msg))) {
            tokenRefused = true;
            continue;
          }
          // Permission denied, with a token the backend has just minted: the
          // connection's own may be another person's. It is negotiated anew
          // once, and the new socket joins every channel; a refusal after
          // that is this channel's alone.
          if (code === 103 && !conn.deniedOnce && conn.ws) {
            conn.deniedOnce = true;
            rtWarn('centrifugo', 'channel denied; negotiating the connection anew', { channel: entry.channel });
            dropSocket(conn, conn.ws);
            return;
          }
          retryChannel(conn, entry, msg);
          return;
        }
      }
      if (!onThisSocket()) continue;
      if (conn.channels.get(entry.channel) !== entry) {
        // Everyone left while the subscribe was out. Whoever came back since
        // has a join of their own, which keeps the channel.
        if (!conn.channels.has(entry.channel)) leaveChannel(conn, entry.channel);
        return;
      }
      entry.subscribedGen = generation;
      entry.joinedAt = Date.now();
      // Server emits epoch ms — do not scale (see buildConnection note).
      entry.expiresAt = sub.expires_at || Date.now() + 9 * 60_000;
      scheduleTokenRefresh(conn);
      tell(entry, 'open');
      return;
    }
  } finally {
    entry.joining = null;
  }
}

/** The channel is not held while the socket is healthy: join it again after a while. */
function retryChannel(conn: SharedConnection, entry: ChannelEntry, reason: string): void {
  const base = CHANNEL_RETRY_DELAYS_MS[Math.min(entry.attempt, CHANNEL_RETRY_DELAYS_MS.length - 1)];
  entry.attempt += 1;
  rtWarn('centrifugo', 'channel not joined; will retry', { channel: entry.channel, error: reason, attempt: entry.attempt });
  if (entry.retryTimer) clearTimeout(entry.retryTimer);
  entry.retryTimer = setTimeout(() => {
    entry.retryTimer = null;
    void joinChannel(conn, entry);
  }, backoff(base));
  tell(entry, 'error', reason);
}

/** The server took a held channel away: get a new token and join it again. */
function channelLost(conn: SharedConnection, entry: ChannelEntry, push: { code?: number; reason?: string }): void {
  if (!isJoined(conn, entry)) return;
  rtDebug('centrifugo', 'channel taken away by the server', { channel: entry.channel, code: push.code, reason: push.reason });
  entry.subscribedGen = 0;
  if (Date.now() - entry.joinedAt < CHANNEL_STEADY_MS) {
    // Lost right after it was joined: not in a tight loop.
    retryChannel(conn, entry, 'unsubscribed');
    return;
  }
  entry.attempt = 0;
  tell(entry, 'closed', 'unsubscribed');
  void joinChannel(conn, entry);
}

/** Best-effort unsubscribe; the socket may already be closed. */
function leaveChannel(conn: SharedConnection, channel: string): void {
  if (conn.connected) sendOnConn(conn, 'unsubscribe', { channel }).catch(() => {});
}

function sendOnConn(conn: SharedConnection, key: string, body: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const ws = conn.ws;
    if (!ws || ws.readyState !== 1) return reject(new Error('socket_not_open'));
    // Phase 2 — hard cap on in-flight pending callbacks. Prevents the
    // pending map from growing unboundedly during a long-running server
    // hang where replies never arrive. Drop the oldest entry (it would
    // have timed out on its own in 8s anyway).
    const { pendingMax } = getHardeningSync();
    const pendingKeys = Object.keys(conn.pending);
    if (pendingKeys.length >= pendingMax) {
      const oldestId = Number(pendingKeys[0]);
      const cb = conn.pending[oldestId];
      delete conn.pending[oldestId];
      try { cb({ error: { message: 'pending_cap_exceeded' } }); } catch { /* noop */ }
    }
    const id = conn.nextId++;
    const frame: Record<string, unknown> = { id };
    frame[key] = body;
    const timeout = setTimeout(() => {
      delete conn.pending[id];
      reject(new Error(`${key}_timeout`));
    }, 8000);
    conn.pending[id] = (reply) => {
      clearTimeout(timeout);
      if (reply?.error) {
        // Build a real Error so callers (and our reconnect heuristics) get
        // a stable `.message`. Centrifugo error shape: { code, message }.
        const e = reply.error;
        const err = Object.assign(new Error(e?.message || `centrifugo_error_${e?.code || 'unknown'}`), { code: e?.code });
        reject(err);
      }
      else resolve(reply?.[key] ?? {});
    };
    try {
      ws.send(JSON.stringify(frame));
    } catch (err) {
      clearTimeout(timeout);
      delete conn.pending[id];
      reject(err);
    }
  });
}

export class CentrifugoClientProvider implements ClientRealtimeProvider {
  readonly vendor = 'centrifugo' as const;
  private negotiation: RealtimeNegotiation;

  constructor(negotiation: RealtimeNegotiation) {
    if (!negotiation.ws_url || !negotiation.token) {
      throw new Error('centrifugo_negotiation_incomplete');
    }
    this.negotiation = negotiation;
  }

  /**
   * Listen to a channel for as long as the handle is kept: the connection
   * joins it now, or as soon as it can, and again after every loss. Resolves
   * once the first try ended; only an unknown channel name throws.
   */
  async subscribe(channel: string, handlers: RealtimeHandlers): Promise<RealtimeSubscription> {
    const parsed = parseChannel(channel);
    if (!parsed) throw new Error(`invalid_channel:${channel}`);

    let conn = sharedConns.get(parsed.workspaceId);
    if (!conn) {
      conn = buildConnection(parsed.workspaceId, this.negotiation);
      sharedConns.set(parsed.workspaceId, conn);
    }
    const live = conn;

    // Registered BEFORE anything is awaited: a connect that lands meanwhile
    // joins the channel, and a sibling leaving cannot end the connection.
    let entry = live.channels.get(channel);
    if (!entry) {
      entry = {
        channel,
        parsed,
        handlers: new Set(),
        subscribedGen: 0,
        joinedAt: 0,
        expiresAt: 0,
        joining: null,
        attempt: 0,
        retryTimer: null,
        seen: new Map(),
      };
      live.channels.set(channel, entry);
    }
    const mine = entry;
    // Its own object: the same handlers may be subscribed twice for a moment.
    const slot: RealtimeHandlers = { ...handlers };
    mine.handlers.add(slot);

    slot.onStatus?.('connecting');
    if (isJoined(live, mine)) {
      // A hook re-mount, or a second hook on the channel: no second frame.
      slot.onStatus?.('open');
    } else {
      // The first connect joins what was registered before it landed; after
      // that each new channel is joined here, or by the next connect.
      if (live.everConnected) await joinChannel(live, mine);
      else await live.ready;
    }

    return {
      unsubscribe: () => {
        if (!mine.handlers.delete(slot) || mine.handlers.size > 0) return;
        if (live.channels.get(channel) !== mine) return;
        live.channels.delete(channel);
        if (mine.retryTimer) { clearTimeout(mine.retryTimer); mine.retryTimer = null; }
        if (isJoined(live, mine)) leaveChannel(live, channel);
        // If no channels remain, close the shared socket to free resources.
        if (live.channels.size === 0) disposeConnection(live);
      },
    };
  }
}
