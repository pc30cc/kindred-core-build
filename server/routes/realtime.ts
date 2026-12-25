/**
 * REALTIME ROUTES — split into:
 *   • Public-ish (widget): /api/realtime/connect
 *       - requires valid widget session (X-Widget-Token + workspace_id)
 *       - returns { vendor, ws_url, token, capabilities, fallback_policy } if Centrifugo,
 *         or { vendor: 'polling_builtin', capabilities } if fallback/disabled.
 *   • Admin: /api/realtime/admin/*
 *       - read/update global realtime provider config (admin-only)
 *       - test connection
 *       - audit list
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { boundedArray } from '../lib/boundedZod.js';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import {
  resolveRealtimeProvider,
  readRealtimeConfig,
  settingsErrorStatus,
  saveRealtimeConfig,
  maskedConfig,
  getCentrifugoDriver,
  CentrifugoDriver,
  invalidateRealtimeCache,
  assignRealtimeEndpoint,
  listNodes,
  addNode,
  updateNode,
  removeNode,
  setNodeDraining,
  getClusterHealth,
  invalidateNodeHealth,
  effectiveNodeStatus,
  selectNode,
  resolveDeploymentMode,
  normalizeNodes,
  supabaseRealtimeAvailable,
  type RealtimeProviderConfig,
} from '../services/realtime/index.js';
import { verifySessionToken, verifyConversationOwnership, readWidgetToken } from '../services/widget/security.js';
import { readVisitorCookie } from '../services/widget/visitorIdentity.js';
import { perfHttpMiddleware } from '../services/observability/perf.js';
import {
  getRequestOrigin,
  getWorkspaceOriginRules,
} from '../services/widget/public.js';
import { isOriginAllowed } from '../utils/domain.js';
import { getClientIp } from '../utils/clientIp.js';
import {
  buildChannelName,
  buildInboxChannelName,
  buildVisitorsChannelName,
  channelBelongsToWorkspace,
  isInboxChannel,
  isVisitorsChannel,
  isOperatorPresenceChannel,
  buildOperatorPresenceChannelName,
  buildOperatorUserChannelName,
  buildVisitorPresenceChannelName,
  buildVisitorPresenceSubject,
  isVisitorPresenceChannel,
  VISITOR_PRESENCE_CHANNEL_VERSION,
  VISITOR_PRESENCE_BATCH_MAX,
  type CentrifugoConfig,
} from '../services/realtime/types.js';
import {
  deriveSupabaseTopic,
  RealtimeChannelSecretUnavailableError,
  type RealtimeTopicAudience,
} from '../services/realtime/channelTopic.js';

import {
  resolveVisitorPresenceMode,
  getVisitorPresenceMetrics,
} from '../services/visitors/presenceSource.js';

import {
  touchVisitorCandidate,
  getCandidateIndexMetrics,
} from '../services/visitors/candidateIndex.js';


import { issueVisitorPresenceLease } from '../services/visitors/presenceLease.js';

import { loadWidgetPlatformRuntimeSettings } from '../services/widget/platformSettings.js';
import { emitMetric } from '../services/observability/metrics.js';
import { getMonitoringCollector } from '../services/observability/collector/index.js';
import { realtimeControlRouter } from './realtimeControl.js';
import { resolveEffectivePolicy } from '../services/realtime/effectivePolicy.js';
import { resolveActiveTransport } from '../services/realtime/activeTransport.js';
import { recordRealtimeProviderAudit } from '../services/realtime/providerAudit.js';
import { authorizeWorkspaceAccess, requirePlatformAdmin, serverConfigOf } from '../lib/workspaceAuth.js';
import { INBOX_NOT_ALLOWED, mayUseInbox } from '../lib/inboxAccess.js';
import { isLoginAsUserRequest } from '../services/auth/requestSession.js';
import { refusedFieldsOf } from '../lib/refusedFields.js';

export const realtimeRouter = Router();

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? '');
}

/**
 * Optional client hint: the caller is the Supabase transport and needs the
 * concrete (unguessable) broadcast topic for the channel instead of a
 * Centrifugo subscription token. Only ever honored AFTER the endpoint's own
 * authentication/authorization has passed. Absent → Centrifugo behavior,
 * byte-identical to before.
 */
const transportHintSchema = z.enum(['supabase']).optional();

/**
 * Reply with the Supabase topic for an already-authorized channel. Fails
 * closed with 503 when no topic secret is configured — the client then
 * stays on polling instead of joining a guessable public channel.
 */
function sendSupabaseTopic(
  res: Response,
  channel: string,
  audience: RealtimeTopicAudience,
): Response {
  try {
    const topic = deriveSupabaseTopic(channel, audience);
    return res.json({ vendor: 'supabase', channel, topic });
  } catch (err) {
    if (err instanceof RealtimeChannelSecretUnavailableError) {
      return res.status(503).json({ error: 'Realtime channel secret unavailable' });
    }
    return res.status(403).json({ error: 'Channel not allowed' });
  }
}

// Phase 6A — Realtime Control Plane (admin-only). Mounted before the
// dynamic /admin/* handlers below so it gets first match on /admin/control*.
realtimeRouter.use('/admin/control', realtimeControlRouter);

/**
 * Enforce that the requesting browser origin is in the workspace's
 * dynamic allow-list (workspace_domains + widget_settings.allowed_domains).
 *
 * This is the SOLE gatekeeper for cross-origin realtime access — Centrifugo
 * itself runs with permissive `allowed_origins=*` so we can scale to any
 * customer domain without redeploying. All authorization happens here.
 *
 * Returns true on allow, false on deny (response already sent).
 */
async function enforceWorkspaceOrigin(
  req: Request,
  res: Response,
  config: ServerConfig,
  workspaceId: string,
): Promise<boolean> {
  const origin = getRequestOrigin(req);
  // No Origin header (e.g. server-to-server, curl) → allow; widget token still required.
  if (!origin) return true;
  try {
    const { domains, allowSubdomains } = await getWorkspaceOriginRules(config, workspaceId);
    // Empty allow-list → workspace hasn't configured domains yet; permit
    // (matches widgetCorsMiddleware bootstrap behavior).
    if (!domains.length) return true;
    if (isOriginAllowed(origin, domains, allowSubdomains)) return true;
    res.status(403).json({ error: 'Origin not allowed for this workspace' });
    return false;
  } catch (err) {
    console.error('[realtime] origin lookup failed:', err);
    // Fail-closed for realtime — origin lookup failure must NOT silently allow.
    res.status(503).json({ error: 'Origin verification unavailable' });
    return false;
  }
}

// ─────────────────────────────────────────────────────────────────────
//  PUBLIC: /api/realtime/connect
//  Issues a connection token to a widget visitor.
// ─────────────────────────────────────────────────────────────────────
const connectSchema = z.object({
  workspace_id: z.string().uuid(),
  conversation_ids: boundedArray(z.string().uuid(), 50).optional(),
  // Explicit client-declared lifecycle stage, mirroring operatorConnectSchema.
  // The widget runtime only ever sends 'initial' (first negotiation) or
  // 'reconnect' (its Centrifugo driver's scheduleReconnect, which only fires
  // after a real socket close) — it has no proactive-refresh path today.
  // 'policy_poll' is accepted for schema symmetry but never sent here.
  // Defaults to 'initial' so an older/cached widget bundle that omits this
  // field is never miscounted as a reconnect.
  intent: z.enum(['initial', 'refresh', 'reconnect', 'policy_poll']).optional().default('initial'),
});

/**
 * GET /api/realtime/supabase-config — where the optional Supabase Realtime
 * transport lives: the project URL and its public (anon) key, the same pair
 * /connect hands the widget. The dashboard reads it here instead of shipping
 * a project baked into its bundle, so one build serves any install. 404 when
 * this install offers no Supabase Realtime — always under
 * DATABASE_MODE=postgres-only, whatever SUPABASE_* is left set; the dashboard
 * then uses the next transport in the provider order (Centrifugo, and polling
 * only when Centrifugo is unreachable).
 */
realtimeRouter.get('/supabase-config', (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  res.set('Cache-Control', 'no-store');
  if (!supabaseRealtimeAvailable(config)) {
    return res.status(404).json({ error: 'supabase_realtime_not_configured' });
  }
  return res.json({ supabase_url: config.supabaseUrl, anon_key: config.supabaseAnonKey });
});

realtimeRouter.post('/connect', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  try {
    const parsed = connectSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid request' });
    }

    // Authorize the visitor — same security model as the rest of the widget API.
    const widgetToken = req.headers['x-widget-token'] as string | undefined;
    if (!widgetToken) return res.status(401).json({ error: 'Missing widget token' });
    const tokRes = verifySessionToken(widgetToken);
    if (!tokRes.valid || tokRes.workspaceId !== parsed.data.workspace_id) {
      return res.status(401).json({ error: 'Invalid widget session' });
    }

    // Dynamic per-workspace origin enforcement (replaces static Centrifugo allowlist).
    if (!(await enforceWorkspaceOrigin(req, res, config, parsed.data.workspace_id))) return;

    // Visitor identity comes from HttpOnly cookie (cross-tab/device safe).
    const visitor = readVisitorCookie(req, parsed.data.workspace_id);
    const subjectId = visitor?.v || `vt_${tokRes.nonce || 'anon'}`;

    // Reconnect-labeling fix: the client already declared its own lifecycle
    // stage. Only 'reconnect' — a real socket close, per the driver's
    // scheduleReconnect — increments realtime.reconnect_attempt. The TTL
    // map is used only to dedupe near-simultaneous reconnect reports for
    // the same visitor, never to override the client's declared intent.
    if (parsed.data.intent === 'reconnect') {
      const { duplicate, hadPriorGrant } = getMonitoringCollector().validateReconnect(
        parsed.data.workspace_id,
        subjectId,
      );
      if (!duplicate) {
        emitMetric(config, {
          metric: 'realtime.reconnect_attempt',
          workspaceId: parsed.data.workspace_id,
          driver: 'centrifugo',
          source: 'widget',
          tags: { endpoint: 'connect', had_prior_grant: String(hadPriorGrant) },
        });
      }
    }

    const [resolved, effective_policy] = await Promise.all([
      resolveActiveTransport(config),
      // Not the call channels: this answer has never carried them.
      resolveEffectivePolicy(config, { workspaceId: parsed.data.workspace_id, callChannels: null }),
    ]);

    // Phase 6C — force_polling overrides any vendor selection so the
    // widget runtime's existing polling_builtin branch takes over without
    // any FSM / runtime change. Existing widgets ignore unknown payload
    // fields, so embedding `effective_policy` is additive.
    if (effective_policy.force_polling) {
      emitMetric(config, {
        metric: 'realtime.fallback_engaged',
        workspaceId: parsed.data.workspace_id,
        driver: 'polling_builtin',
        tags: { source: 'effective_policy:force_polling' },
      });
      return res.json({
        vendor: 'polling_builtin',
        capabilities: { supportsRealtime: false, supportsTyping: false, supportsPresence: false, supportsHistoryLoad: true, supportsReconnectSignals: true },
        fallback_policy: resolved.fallback_policy,
        source: 'fallback',
        effective_policy,
      });
    }

    // Disabled / strict-failed → tell client realtime is not available.
    if (resolved.effective_vendor === 'disabled') {
      return res.json({
        vendor: 'disabled',
        capabilities: resolved.capabilities,
        fallback_policy: resolved.fallback_policy,
        source: resolved.source,
        effective_policy,
      });
    }

    // Polling fallback / built-in → no token needed; widget keeps polling.
    if (resolved.effective_vendor === 'polling_builtin') {
      // The platform being on polling (a lock, a failover) is not this
      // connection falling back.
      if (effective_policy.effective_provider === 'centrifugo') {
        emitMetric(config, {
          metric: 'realtime.fallback_engaged',
          workspaceId: parsed.data.workspace_id,
          driver: 'polling_builtin',
          tags: { source: resolved.source },
        });
      }
      return res.json({
        vendor: 'polling_builtin',
        capabilities: resolved.capabilities,
        fallback_policy: resolved.fallback_policy,
        source: resolved.source,
        effective_policy,
      });
    }

    // Supabase Realtime → expose the public/anon key + URL so the widget
    // can open a Realtime websocket directly. The anon key is a public
    // (publishable) key and is already shipped to the dashboard browser
    // bundle today; the service-role key is NEVER sent to the client.
    // The anon key alone grants nothing useful: every broadcast goes to an
    // unguessable HMAC-derived topic (services/realtime/channelTopic.ts),
    // which the widget obtains per conversation from /subscribe after the
    // cookie-based ownership check.
    if (resolved.effective_vendor === 'supabase') {
      return res.json({
        vendor: 'supabase',
        supabase_url: config.supabaseUrl,
        anon_key: config.supabaseAnonKey,
        capabilities: resolved.capabilities,
        fallback_policy: resolved.fallback_policy,
        source: resolved.source,
        effective_policy,
      });
    }


    // Centrifugo → issue HMAC connection token.
    const driver = await getCentrifugoDriver(config);
    if (!driver) {
      // Should not happen because resolver already validated config + health,
      // but fail-closed regardless.
      return res.json({
        vendor: 'polling_builtin',
        capabilities: { supportsRealtime: false, supportsTyping: false, supportsPresence: false, supportsHistoryLoad: true, supportsReconnectSignals: true },
        fallback_policy: resolved.fallback_policy,
        source: 'fallback',
        effective_policy,
      });
    }

    // Subject = stable visitor id (multi-tenant safe).
    const platform = await loadWidgetPlatformRuntimeSettings(config);
    const tokenInfo = driver.issueConnectionToken({
      sub: subjectId,
      workspace_id: parsed.data.workspace_id,
      conversation_ids: parsed.data.conversation_ids,
      expires_in_seconds: platform.realtime.tokenTtlSeconds,
    });
    // Topology-aware endpoint assignment. Mode 1 → the single ws_url,
    // Mode 2 → the node the router picked, Mode 3 → the load balancer URL.
    // The browser still opens the WebSocket DIRECTLY; no PostgreSQL write
    // happens on this path.
    const assignment = await assignRealtimeEndpoint(config);
    if (!assignment.ws_url) {
      emitMetric(config, {
        metric: 'realtime.fallback_engaged',
        workspaceId: parsed.data.workspace_id,
        driver: 'polling_builtin',
        tags: { source: `assignment:${assignment.reason}` },
      });
      return res.json({
        vendor: 'polling_builtin',
        capabilities: { supportsRealtime: false, supportsTyping: false, supportsPresence: false, supportsHistoryLoad: true, supportsReconnectSignals: true },
        fallback_policy: resolved.fallback_policy,
        source: 'fallback',
        effective_policy,
      });
    }
    emitMetric(config, {
      metric: 'realtime.token_minted',
      workspaceId: parsed.data.workspace_id,
      driver: 'centrifugo',
      tags: {
        kind: 'connect',
        ttl_s: platform.realtime.tokenTtlSeconds,
        mode: assignment.mode,
        node: assignment.node_id ?? 'single',
      },
    });
    getMonitoringCollector().recordGrant(
      parsed.data.workspace_id,
      subjectId,
      platform.realtime.tokenTtlSeconds * 1000,
    );

    return res.json({
      vendor: 'centrifugo',
      ws_url: assignment.ws_url,
      node_id: assignment.node_id,
      deployment_mode: assignment.mode,
      token: tokenInfo.token,
      expires_at: tokenInfo.expires_at,
      channels: tokenInfo.channels,
      capabilities: resolved.capabilities,
      fallback_policy: resolved.fallback_policy,
      public_config: resolved.public_config,
      source: resolved.source,
      effective_policy,
    });
  } catch (err) {
    console.error('[realtime/connect] error:', err);
    emitMetric(config, {
      metric: 'realtime.token_refresh_failed',
      driver: 'centrifugo',
      source: 'widget',
      tags: { endpoint: 'connect', reason: 'internal_error' },
    });
    return res.status(500).json({ error: 'Internal error' });
  }
});

// ─────────────────────────────────────────────────────────────────────
//  PUBLIC: /api/realtime/reconnect-signal
//
//  Lightweight reconnect telemetry for the "genuine first reconnect with
//  a still-valid token" case: the driver's socket closed unexpectedly but
//  the connection token hasn't expired, so it reuses the existing token
//  and reopens the socket directly — no new negotiation needed. Without
//  this endpoint that case would never reach the server at all, silently
//  undercounting real reconnects. This endpoint does ONLY bookkeeping —
//  no Centrifugo token is minted here, on purpose, so a metrics-only call
//  never forces unnecessary token churn.
// ─────────────────────────────────────────────────────────────────────
const reconnectSignalSchema = z.object({ workspace_id: z.string().uuid() });

realtimeRouter.post('/reconnect-signal', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  try {
    const parsed = reconnectSignalSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid request' });

    const widgetToken = req.headers['x-widget-token'] as string | undefined;
    if (!widgetToken) return res.status(401).json({ error: 'Missing widget token' });
    const tokRes = verifySessionToken(widgetToken);
    if (!tokRes.valid || tokRes.workspaceId !== parsed.data.workspace_id) {
      return res.status(401).json({ error: 'Invalid widget session' });
    }
    if (!(await enforceWorkspaceOrigin(req, res, config, parsed.data.workspace_id))) return;

    const visitor = readVisitorCookie(req, parsed.data.workspace_id);
    const subjectId = visitor?.v || `vt_${tokRes.nonce || 'anon'}`;

    const { duplicate, hadPriorGrant } = getMonitoringCollector().validateReconnect(
      parsed.data.workspace_id,
      subjectId,
    );
    if (!duplicate) {
      emitMetric(config, {
        metric: 'realtime.reconnect_attempt',
        workspaceId: parsed.data.workspace_id,
        driver: 'centrifugo',
        source: 'widget',
        tags: { endpoint: 'reconnect-signal', had_prior_grant: String(hadPriorGrant) },
      });
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error('[realtime/reconnect-signal] error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

// ─────────────────────────────────────────────────────────────────────
//  PUBLIC: /api/realtime/visitor-presence
//
//  Visitor LIVE PRESENCE negotiation. The widget loader holds a subscription
//  to its sharded presence channel for as long as the page is open; that
//  membership IS the presence signal, so the backend no longer needs a
//  database heartbeat to know the visitor is here.
//
//  Security:
//    • the session id is verified to belong to this workspace AND to this
//      visitor's HttpOnly cookie identity — a client-supplied id is never
//      trusted;
//    • the channel name is derived server-side from the verified session id
//      (no client-chosen channel, no cross-workspace shard);
//    • the `vp` namespace must have allow_presence_for_client=false, so a
//      visitor can never enumerate the other visitors sharing its shard.
// ─────────────────────────────────────────────────────────────────────
const visitorPresenceSchema = z.object({
  workspace_id: z.string().uuid(),
  session_id: z.string().uuid(),
});

realtimeRouter.post('/visitor-presence', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  try {
    const parsed = visitorPresenceSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid request' });
    const { workspace_id: workspaceId, session_id: sessionId } = parsed.data;

    // The header, or — from a loader that knows this server reads it — the
    // `widget_token` field of a CORS-simple text/plain body (readWidgetToken):
    // the same token, checked below exactly like the header.
    const widgetToken = readWidgetToken(req);
    if (!widgetToken) return res.status(401).json({ error: 'Missing widget token' });
    const tokRes = verifySessionToken(widgetToken);
    if (!tokRes.valid || tokRes.workspaceId !== workspaceId) {
      return res.status(401).json({ error: 'Invalid widget session' });
    }
    if (!(await enforceWorkspaceOrigin(req, res, config, workspaceId))) return;

    // Realtime presence must actually be the authoritative source; otherwise
    // the widget keeps its database heartbeat and we mint nothing.
    if ((await resolveVisitorPresenceMode(config, workspaceId)) !== 'realtime') {
      return res.json({ vendor: 'database', presence: false });
    }

    // Server-authorized identity: the session row must belong to this
    // workspace and (when the visitor cookie is present) to this visitor.
    const sb = getServiceClient(config);
    const { data: session } = await sb
      .from('visitor_sessions')
      .select('id, workspace_id, visitor_id')
      .eq('id', sessionId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    if (!session) {
      emitMetric(config, {
        metric: 'realtime.channel_ownership_reject',
        workspaceId,
        driver: 'centrifugo',
        tags: { reason: 'session_not_in_workspace', endpoint: 'visitor-presence' },
      });
      return res.status(403).json({ error: 'Session not accessible' });
    }
    // FAIL-CLOSED identity. A widget session token proves only "our server
    // issued a token for this workspace"; it is not a visitor identity. The
    // HttpOnly visitor cookie is, so presence requires it and requires it to
    // match the session row. Without this, a caller holding a bootstrap token
    // could enumerate session ids and mint presence for someone else.
    const visitor = readVisitorCookie(req, workspaceId);
    const identityOk = !!visitor?.v && !!session.visitor_id && visitor.v === session.visitor_id;
    if (!identityOk) {
      emitMetric(config, {
        metric: 'realtime.channel_ownership_reject',
        workspaceId,
        driver: 'centrifugo',
        tags: {
          reason: visitor?.v ? 'session_visitor_mismatch' : 'missing_visitor_cookie',
          endpoint: 'visitor-presence',
        },
      });
      return res.status(403).json({ error: 'Session not accessible' });
    }

    const driver = await getCentrifugoDriver(config);
    if (!driver) return res.json({ vendor: 'database', presence: false });

    const assignment = await assignRealtimeEndpoint(config);
    if (!assignment.ws_url) {
      return res.json({ vendor: 'database', presence: false, reason: assignment.reason });
    }

    // One channel per session (scheme v2): the visitor can only ever be a
    // member of its own channel, so shard-mates cannot be observed and the
    // operator-side read stays proportional to the page size.
    const channel = buildVisitorPresenceChannelName(workspaceId, sessionId);
    if (!isVisitorPresenceChannel(channel, workspaceId)) {
      return res.status(500).json({ error: 'Channel derivation failed' });
    }
    const sub = buildVisitorPresenceSubject(sessionId);
    const platform = await loadWidgetPlatformRuntimeSettings(config);
    const ttl = platform.realtime.tokenTtlSeconds;

    const conn = driver.issueConnectionToken({
      sub,
      workspace_id: workspaceId,
      expires_in_seconds: ttl,
    });
    const subTok = driver.issueSubscriptionToken({
      sub,
      channel,
      workspaceId,
      expiresInSeconds: ttl,
    });
    // Per-session lease: the widget presents it on every heartbeat while its
    // subscription is open, which is what authorizes skipping the DB write.
    const lease = issueVisitorPresenceLease(workspaceId, sessionId);

    // Candidacy refresh — EPHEMERAL index only (Redis sorted set in Mode 2/3,
    // Centrifugo active channels in Mode 1). PostgreSQL is never written here:
    // a periodic per-session UPDATE is the very write load this architecture
    // removed, and it would also corrupt `visitor_presence.updated_at`, which
    // the UI reads as genuine activity recency.
    void touchVisitorCandidate(config, workspaceId, sessionId, lease.expires_at);




    return res.json({
      vendor: 'centrifugo',
      presence: true,
      ws_url: assignment.ws_url,
      node_id: assignment.node_id ?? null,
      token: conn.token,
      channel,
      sub_token: subTok.token,
      expires_at: conn.expires_at,
      presence_lease: lease.lease,
      lease_expires_at: lease.expires_at,
    });

  } catch (err) {
    console.error('[realtime/visitor-presence] error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

// Public-ish channel subscription token issuer.
//
// Authorization (both vendors):
//   1. valid widget session token for this workspace;
//   2. request origin in the workspace allow-list;
//   3. the conversation must belong to THIS visitor — proven with the signed
//      HttpOnly `dvsid` cookie identity (verifyConversationOwnership with no
//      client-supplied visitor/session id). A widget token alone only proves
//      "our server issued a token for this workspace", which anyone can get
//      from bootstrap, so it must never unlock an arbitrary conversation.
// Then: Centrifugo → channel-scoped subscription token (unchanged);
//       Supabase (`transport: 'supabase'`) → the visitor-audience topic.
const subscribeSchema = z.object({
  workspace_id: z.string().uuid(),
  conversation_id: z.string().uuid(),
  transport: transportHintSchema,
});

// `realtime.subscribe_failed` (here and in the operator routes) counts the
// server's own failures only: a request that is not valid, or not signed in,
// says nothing about realtime, and the alerts and the failover read this count.
realtimeRouter.post('/subscribe', perfHttpMiddleware('realtime.subscribe'), async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  try {
    const parsed = subscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid request' });
    }

    const widgetToken = req.headers['x-widget-token'] as string | undefined;
    if (!widgetToken) return res.status(401).json({ error: 'Missing widget token' });
    const tokRes = verifySessionToken(widgetToken);
    if (!tokRes.valid || tokRes.workspaceId !== parsed.data.workspace_id) {
      return res.status(401).json({ error: 'Invalid widget session' });
    }

    // Dynamic per-workspace origin enforcement.
    if (!(await enforceWorkspaceOrigin(req, res, config, parsed.data.workspace_id))) return;

    const visitor = readVisitorCookie(req, parsed.data.workspace_id);
    const subjectId = visitor?.v || `vt_${tokRes.nonce || 'anon'}`;

    // Authorize: the conversation must be in this workspace AND owned by the
    // visitor identified by the signed HttpOnly cookie. No client-supplied
    // visitor_id / session_id is consulted (both are forgeable).
    const ownership = await verifyConversationOwnership(
      config,
      parsed.data.conversation_id,
      parsed.data.workspace_id,
      null,
      null,
      req,
    );
    // Nobody was refused: the widget asks again after a 5xx, and takes a 403
    // for an answer.
    if (ownership.failed) {
      emitMetric(config, {
        metric: 'realtime.subscribe_failed',
        workspaceId: parsed.data.workspace_id,
        driver: parsed.data.transport === 'supabase' ? 'supabase' : 'centrifugo',
        source: 'widget',
        tags: { endpoint: 'subscribe', reason: 'ownership_read_failed' },
      });
      return res.status(503).json({ error: 'ownership_unavailable' });
    }
    if (!ownership.valid) {
      emitMetric(config, {
        metric: 'realtime.channel_ownership_reject',
        workspaceId: parsed.data.workspace_id,
        conversationId: parsed.data.conversation_id,
        driver: parsed.data.transport === 'supabase' ? 'supabase' : 'centrifugo',
        tags: {
          reason: visitor?.v ? 'conversation_not_owned' : 'missing_visitor_cookie',
          endpoint: 'subscribe',
        },
      });
      return res.status(403).json({ error: 'Conversation not accessible' });
    }

    // Strict channel naming — never trust client-supplied channel names.
    const channel = buildChannelName(parsed.data.workspace_id, parsed.data.conversation_id);

    if (parsed.data.transport === 'supabase') {
      if (!channelBelongsToWorkspace(channel, parsed.data.workspace_id)) {
        return res.status(403).json({ error: 'Channel not allowed' });
      }
      return sendSupabaseTopic(res, channel, 'visitor');
    }

    const driver = await getCentrifugoDriver(config);
    if (!driver) {
      return res.json({ vendor: 'polling_builtin' });
    }
    if (!channelBelongsToWorkspace(channel, parsed.data.workspace_id)
        || isInboxChannel(channel, parsed.data.workspace_id)
        || isVisitorsChannel(channel, parsed.data.workspace_id)
        || isOperatorPresenceChannel(channel, parsed.data.workspace_id)) {
      emitMetric(config, {
        metric: 'realtime.channel_ownership_reject',
        workspaceId: parsed.data.workspace_id,
        conversationId: parsed.data.conversation_id,
        driver: 'centrifugo',
        tags: { reason: 'channel_pattern_invalid', endpoint: 'subscribe' },
      });
      // Defense in depth: widget tokens MUST NEVER be issued for the
      // operator-only inbox or visitors channels. Schema already prevents
      // this (the channel name does not match :conv:<uuid>) but we reject
      // explicitly.
      return res.status(403).json({ error: 'Channel not allowed' });
    }
    const platform = await loadWidgetPlatformRuntimeSettings(config);
    const tk = driver.issueSubscriptionToken({
      sub: subjectId,
      channel,
      workspaceId: parsed.data.workspace_id,
      expiresInSeconds: platform.realtime.tokenTtlSeconds,
    });
    emitMetric(config, {
      metric: 'realtime.token_minted',
      workspaceId: parsed.data.workspace_id,
      conversationId: parsed.data.conversation_id,
      driver: 'centrifugo',
      tags: { kind: 'subscribe', ttl_s: platform.realtime.tokenTtlSeconds },
    });
    return res.json({ vendor: 'centrifugo', channel, token: tk.token, expires_at: tk.expires_at });
  } catch (err) {
    console.error('[realtime/subscribe] error:', err);
    emitMetric(config, {
      metric: 'realtime.subscribe_failed',
      driver: 'centrifugo',
      source: 'widget',
      tags: { endpoint: 'subscribe', reason: 'internal_error' },
    });
    return res.status(500).json({ error: 'Internal error' });
  }
});

// ─────────────────────────────────────────────────────────────────────
//  OPERATOR (inbox): /api/realtime/operator-connect | /operator-subscribe
//  Auth = first-party gs_session cookie (authorizeWorkspaceAccess) + workspace membership.
//  Lets the workspace inbox subscribe to the SAME conversation channels
//  the visitor widget uses, so agent↔visitor messages flow live both ways.
// ─────────────────────────────────────────────────────────────────────
const operatorConnectSchema = z.object({
  workspace_id: z.string().uuid(),
  // Reconnect-labeling fix: the client explicitly identifies its own
  // Centrifugo lifecycle stage rather than the server guessing from a TTL
  // heuristic. 'initial' — first negotiation for this tab
  // (resolveClientRealtimeProvider.ts). 'refresh' — proactive re-negotiation
  // on a still-healthy socket, ~2min ahead of token expiry
  // (centrifugo.ts's scheduleTokenRefresh). 'reconnect' — re-negotiation
  // after the socket actually closed (centrifugo.ts's scheduleReconnect).
  // 'policy_poll' — useEffectivePolicy's 30s heartbeat, unrelated to the
  // connection lifecycle. Only 'reconnect' can increment
  // realtime.reconnect_attempt. Defaults to 'initial' so an older client
  // that omits this field is never miscounted as a reconnect.
  intent: z.enum(['initial', 'refresh', 'reconnect', 'policy_poll']).optional().default('initial'),
});
const operatorSubscribeSchema = z.object({
  workspace_id: z.string().uuid(),
  conversation_id: z.string().uuid(),
  transport: transportHintSchema,
});

/**
 * A workspace member's session. `inbox`: a channel that carries
 * conversations (one conversation's, or the inbox list's, whose `message`
 * envelopes hold the text): only roles with an Inbox (shared/chatRoles.ts),
 * else 403 `inbox_not_allowed`, as the Inbox's routes answer.
 */
async function authorizeOperator(req: Request, res: Response, config: ServerConfig, workspaceId: string, opts: { inbox?: boolean } = {}) {
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return null;
  if (opts.inbox && !mayUseInbox(auth)) {
    res.status(403).json(INBOX_NOT_ALLOWED);
    return null;
  }
  // Operator presence reads `op_<user>` as that person being here. A Super
  // Admin looking at their panel ("Login as user") gets the same channels
  // under a name presence does not read.
  const subject = `${(await isLoginAsUserRequest(config, req)) ? 'view' : 'op'}_${auth.userId}`;
  return { id: auth.userId, subject };
}

realtimeRouter.post('/operator-connect', perfHttpMiddleware('realtime.operator_connect'), async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  try {
    const parsed = operatorConnectSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid request' });
    const user = await authorizeOperator(req, res, config, parsed.data.workspace_id);
    if (!user) return;
    const subjectId = user.subject;
    const platform = await loadWidgetPlatformRuntimeSettings(config);
    const tokenTtlMs = platform.realtime.tokenTtlSeconds * 1000;

    if (parsed.data.intent === 'policy_poll') {
      // useEffectivePolicy's heartbeat — reads effective_policy only, not a
      // realtime lifecycle event. Never counted as a reconnect attempt.
      emitMetric(config, {
        metric: 'realtime.policy_poll',
        workspaceId: parsed.data.workspace_id,
        source: 'operator',
        tags: { endpoint: 'operator-connect' },
      });
    } else if (parsed.data.intent === 'reconnect') {
      // Reconnect-labeling fix: the client already declared this is a real
      // reconnect (its socket actually closed — see the schema comment
      // above). The TTL map is used only to dedupe near-simultaneous
      // reconnect reports for the same operator (e.g. multiple tabs racing
      // the same disconnect), never to override the client's intent.
      const { duplicate, hadPriorGrant } = getMonitoringCollector().validateReconnect(
        parsed.data.workspace_id,
        subjectId,
      );
      if (!duplicate) {
        emitMetric(config, {
          metric: 'realtime.reconnect_attempt',
          workspaceId: parsed.data.workspace_id,
          driver: 'centrifugo',
          source: 'operator',
          tags: { endpoint: 'operator-connect', had_prior_grant: String(hadPriorGrant) },
        });
      }
    }
    // 'initial' and 'refresh' are not reconnects — no metric emitted.

    // Phase 6C — derive the public effective policy snapshot so the
    // operator client can honor failover/degradation decisions on every
    // (re)connect without a separate round-trip.
    const [resolved, effective_policy] = await Promise.all([
      resolveActiveTransport(config),
      // Not the call channels: this answer has never carried them.
      resolveEffectivePolicy(config, { workspaceId: parsed.data.workspace_id, callChannels: null }),
    ]);

    // If policy says force polling, short-circuit BEFORE we mint a
    // Centrifugo connection token — the client must not open WS.
    if (effective_policy.force_polling) {
      return res.json({
        vendor: 'polling_builtin',
        capabilities: { supportsRealtime: false, supportsTyping: false, supportsPresence: false, supportsHistoryLoad: true, supportsReconnectSignals: true },
        effective_policy,
      });
    }

    if (resolved.effective_vendor !== 'centrifugo') {
      // For supabase / polling / disabled the operator client uses the
      // matching provider and never receives a centrifugo token.
      return res.json({
        vendor: resolved.effective_vendor,
        capabilities: resolved.capabilities,
        effective_policy,
      });
    }
    const driver = await getCentrifugoDriver(config);
    if (!driver) return res.json({ vendor: 'polling_builtin', effective_policy });
    const tk = driver.issueConnectionToken({
      sub: subjectId,
      workspace_id: parsed.data.workspace_id,
      expires_in_seconds: platform.realtime.tokenTtlSeconds,
    });
    // Topology-aware endpoint assignment (same contract in all three modes).
    const assignment = await assignRealtimeEndpoint(config);
    if (!assignment.ws_url) {
      return res.json({
        vendor: 'polling_builtin',
        capabilities: { supportsRealtime: false, supportsTyping: false, supportsPresence: false, supportsHistoryLoad: true, supportsReconnectSignals: true },
        effective_policy,
      });
    }
    if (parsed.data.intent !== 'policy_poll') {
      getMonitoringCollector().recordGrant(parsed.data.workspace_id, subjectId, tokenTtlMs);
    }
    return res.json({
      vendor: 'centrifugo',
      ws_url: assignment.ws_url,
      node_id: assignment.node_id,
      deployment_mode: assignment.mode,
      token: tk.token,
      expires_at: tk.expires_at,
      capabilities: resolved.capabilities,
      effective_policy,
    });
  } catch (err) {
    console.error('[realtime/operator-connect]', err);
    emitMetric(config, {
      metric: 'realtime.token_refresh_failed',
      driver: 'centrifugo',
      source: 'operator',
      tags: { endpoint: 'operator-connect', reason: 'internal_error' },
    });
    res.status(500).json({ error: 'Internal error' });
  }
});

// ─────────────────────────────────────────────────────────────────────
//  ADMIN: /api/realtime/operator-reconnect-signal
//
//  Operator-side sibling of /reconnect-signal above — see that endpoint's
//  comment for why it exists. Reports a genuine reconnect (socket lost,
//  token still valid, no re-negotiation needed) without minting a new
//  Centrifugo token.
// ─────────────────────────────────────────────────────────────────────
const operatorReconnectSignalSchema = z.object({ workspace_id: z.string().uuid() });

realtimeRouter.post('/operator-reconnect-signal', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  try {
    const parsed = operatorReconnectSignalSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid request' });
    const user = await authorizeOperator(req, res, config, parsed.data.workspace_id);
    if (!user) return;
    const subjectId = user.subject;

    const { duplicate, hadPriorGrant } = getMonitoringCollector().validateReconnect(
      parsed.data.workspace_id,
      subjectId,
    );
    if (!duplicate) {
      emitMetric(config, {
        metric: 'realtime.reconnect_attempt',
        workspaceId: parsed.data.workspace_id,
        driver: 'centrifugo',
        source: 'operator',
        tags: { endpoint: 'operator-reconnect-signal', had_prior_grant: String(hadPriorGrant) },
      });
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error('[realtime/operator-reconnect-signal] error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

realtimeRouter.post('/operator-subscribe', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  try {
    const parsed = operatorSubscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid request' });
    }
    const user = await authorizeOperator(req, res, config, parsed.data.workspace_id, { inbox: true });
    if (!user) return;

    const sb = getServiceClient(config);
    const { data: conv } = await sb.from('conversations')
      .select('id, workspace_id').eq('id', parsed.data.conversation_id).maybeSingle();
    if (!conv || conv.workspace_id !== parsed.data.workspace_id) {
      emitMetric(config, {
        metric: 'realtime.channel_ownership_reject',
        workspaceId: parsed.data.workspace_id,
        conversationId: parsed.data.conversation_id,
        driver: 'centrifugo',
        source: 'operator',
        tags: { reason: 'conversation_not_in_workspace', endpoint: 'operator-subscribe' },
      });
      return res.status(404).json({ error: 'Conversation not in workspace' });
    }
    const channel = buildChannelName(parsed.data.workspace_id, parsed.data.conversation_id);
    if (parsed.data.transport === 'supabase') {
      if (!channelBelongsToWorkspace(channel, parsed.data.workspace_id)) {
        return res.status(403).json({ error: 'Channel not allowed' });
      }
      return sendSupabaseTopic(res, channel, 'operator');
    }
    const driver = await getCentrifugoDriver(config);
    if (!driver) return res.json({ vendor: 'polling_builtin' });
    if (!channelBelongsToWorkspace(channel, parsed.data.workspace_id)) {
      emitMetric(config, {
        metric: 'realtime.channel_ownership_reject',
        workspaceId: parsed.data.workspace_id,
        conversationId: parsed.data.conversation_id,
        driver: 'centrifugo',
        source: 'operator',
        tags: { reason: 'channel_pattern_invalid', endpoint: 'operator-subscribe' },
      });
      return res.status(403).json({ error: 'Channel not allowed' });
    }
    const platform = await loadWidgetPlatformRuntimeSettings(config);
    const tk = driver.issueSubscriptionToken({
      sub: user.subject, channel, workspaceId: parsed.data.workspace_id,
      expiresInSeconds: platform.realtime.tokenTtlSeconds,
    });
    emitMetric(config, {
      metric: 'realtime.token_minted',
      workspaceId: parsed.data.workspace_id,
      conversationId: parsed.data.conversation_id,
      driver: 'centrifugo',
      source: 'operator',
      tags: { kind: 'operator-subscribe', ttl_s: platform.realtime.tokenTtlSeconds },
    });
    return res.json({ vendor: 'centrifugo', channel, token: tk.token, expires_at: tk.expires_at });
  } catch (err) {
    console.error('[realtime/operator-subscribe]', err);
    emitMetric(config, {
      metric: 'realtime.subscribe_failed',
      driver: 'centrifugo',
      source: 'operator',
      tags: { endpoint: 'operator-subscribe', reason: 'internal_error' },
    });
    res.status(500).json({ error: 'Internal error' });
  }
});

// ─────────────────────────────────────────────────────────────────────
//  OPERATOR (live presence): /api/realtime/operator-presence-subscribe
//
//  Mints a subscription token for the operator-only presence channel
//  `ws:<workspace_id>:operators`. Membership of this channel IS the live
//  presence signal read back server-side via the Centrifugo presence API
//  (server/services/widget/operatorPresenceSource.ts), which is why the
//  operator panel subscribes only while its tab is visible.
//
//  Auth: session + workspace membership. The presence identity (`sub`)
//  is derived from the authenticated session — a client-supplied user id
//  is never trusted. Widget/visitor tokens can never reach this endpoint,
//  and /realtime/subscribe explicitly refuses this channel shape.
// ─────────────────────────────────────────────────────────────────────
const operatorPresenceSubscribeSchema = z.object({
  workspace_id: z.string().uuid(),
  transport: transportHintSchema,
});

realtimeRouter.post('/operator-presence-subscribe', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  try {
    const parsed = operatorPresenceSubscribeSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid request' });
    const user = await authorizeOperator(req, res, config, parsed.data.workspace_id);
    if (!user) return;

    const channel = buildOperatorPresenceChannelName(parsed.data.workspace_id);
    if (parsed.data.transport === 'supabase') return sendSupabaseTopic(res, channel, 'operator');
    const driver = await getCentrifugoDriver(config);
    if (!driver) return res.json({ vendor: 'polling_builtin' });
    const platform = await loadWidgetPlatformRuntimeSettings(config);
    const tk = driver.issueSubscriptionToken({
      sub: user.subject,
      channel,
      workspaceId: parsed.data.workspace_id,
      expiresInSeconds: platform.realtime.tokenTtlSeconds,
    });
    return res.json({ vendor: 'centrifugo', channel, token: tk.token, expires_at: tk.expires_at });
  } catch (err) {
    console.error('[realtime/operator-presence-subscribe]', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

// ─────────────────────────────────────────────────────────────────────
//  OPERATOR (own channel): /api/realtime/operator-user-subscribe
//
//  Mints a subscription token for the calling operator's private channel
//  `ws:<workspace_id>:user:<user_id>`, which carries team-chat activity for
//  that operator alone (ids only — the text is read over REST).
//
//  Auth: session + workspace membership. The user id is the session's; the
//  body cannot name one (the schema has no such field), so this endpoint can
//  only ever hand an operator their own channel.
// ─────────────────────────────────────────────────────────────────────
const operatorUserSubscribeSchema = z.object({
  workspace_id: z.string().uuid(),
  transport: transportHintSchema,
});

realtimeRouter.post('/operator-user-subscribe', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  try {
    const parsed = operatorUserSubscribeSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid request' });
    const user = await authorizeOperator(req, res, config, parsed.data.workspace_id);
    if (!user) return;

    const channel = buildOperatorUserChannelName(parsed.data.workspace_id, user.id);
    if (parsed.data.transport === 'supabase') return sendSupabaseTopic(res, channel, 'operator');
    const driver = await getCentrifugoDriver(config);
    if (!driver) return res.json({ vendor: 'polling_builtin' });
    const platform = await loadWidgetPlatformRuntimeSettings(config);
    const tk = driver.issueSubscriptionToken({
      sub: user.subject,
      channel,
      workspaceId: parsed.data.workspace_id,
      expiresInSeconds: platform.realtime.tokenTtlSeconds,
    });
    return res.json({ vendor: 'centrifugo', channel, token: tk.token, expires_at: tk.expires_at });
  } catch (err) {
    console.error('[realtime/operator-user-subscribe]', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

// ─────────────────────────────────────────────────────────────────────
//  OPERATOR (inbox list): /api/realtime/operator-inbox-subscribe
//  Phase 5 — Subscribes the workspace inbox to the operator-only
//  channel `ws:<workspace_id>:inbox`. Carries `event` envelopes for
//  conversation-list updates (status, priority, assignee, tags).
//
//  Auth: Supabase user JWT + workspace membership. Widget tokens can
//  never reach this endpoint and could not subscribe to this channel
//  even if they tried (`/realtime/subscribe` rejects inbox channel names).
// ─────────────────────────────────────────────────────────────────────
const operatorInboxSubscribeSchema = z.object({
  workspace_id: z.string().uuid(),
  transport: transportHintSchema,
});

realtimeRouter.post('/operator-inbox-subscribe', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  try {
    const parsed = operatorInboxSubscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid request' });
    }
    const user = await authorizeOperator(req, res, config, parsed.data.workspace_id, { inbox: true });
    if (!user) return;

    const channel = buildInboxChannelName(parsed.data.workspace_id);
    if (parsed.data.transport === 'supabase') return sendSupabaseTopic(res, channel, 'operator');
    const driver = await getCentrifugoDriver(config);
    if (!driver) return res.json({ vendor: 'polling_builtin' });
    const platform = await loadWidgetPlatformRuntimeSettings(config);
    const tk = driver.issueSubscriptionToken({
      sub: user.subject, channel, workspaceId: parsed.data.workspace_id,
      expiresInSeconds: platform.realtime.tokenTtlSeconds,
    });
    return res.json({ vendor: 'centrifugo', channel, token: tk.token, expires_at: tk.expires_at });
  } catch (err) {
    console.error('[realtime/operator-inbox-subscribe]', err);
    emitMetric(config, {
      metric: 'realtime.subscribe_failed',
      driver: 'centrifugo',
      source: 'operator',
      tags: { endpoint: 'operator-inbox-subscribe', reason: 'internal_error' },
    });
    res.status(500).json({ error: 'Internal error' });
  }
});

// ─────────────────────────────────────────────────────────────────────
//  OPERATOR (visitor intelligence): /api/realtime/operator-visitors-subscribe
//  Issues a Centrifugo subscription token for the operator-only channel
//  `ws:<workspace_id>:visitors`. Carries `event` envelopes with
//  payload.kind = 'visitor.upsert' | 'visitor.remove' for the live
//  Visitors page (list + map).
// ─────────────────────────────────────────────────────────────────────
const operatorVisitorsSubscribeSchema = z.object({
  workspace_id: z.string().uuid(),
  transport: transportHintSchema,
});

realtimeRouter.post('/operator-visitors-subscribe', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  try {
    const parsed = operatorVisitorsSubscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid request' });
    }
    const user = await authorizeOperator(req, res, config, parsed.data.workspace_id);
    if (!user) return;

    const channel = buildVisitorsChannelName(parsed.data.workspace_id);
    if (parsed.data.transport === 'supabase') return sendSupabaseTopic(res, channel, 'operator');
    const driver = await getCentrifugoDriver(config);
    if (!driver) return res.json({ vendor: 'polling_builtin' });
    const platform = await loadWidgetPlatformRuntimeSettings(config);
    const tk = driver.issueSubscriptionToken({
      sub: user.subject, channel, workspaceId: parsed.data.workspace_id,
      expiresInSeconds: platform.realtime.tokenTtlSeconds,
    });
    return res.json({ vendor: 'centrifugo', channel, token: tk.token, expires_at: tk.expires_at });
  } catch (err) {
    console.error('[realtime/operator-visitors-subscribe]', err);
    emitMetric(config, {
      metric: 'realtime.subscribe_failed',
      driver: 'centrifugo',
      source: 'operator',
      tags: { endpoint: 'operator-visitors-subscribe', reason: 'internal_error' },
    });
    res.status(500).json({ error: 'Internal error' });
  }
});

// ─────────────────────────────────────────────────────────────────────
//  ADMIN: /api/realtime/admin/*
// ─────────────────────────────────────────────────────────────────────
async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const userId = await requirePlatformAdmin(req, res);
  if (!userId) return;
  res.locals.adminUserId = userId;
  next();
}

/** The platform-admin id `requireAdmin` verified for this request. */
function adminUserIdOf(res: Response): string | null {
  const id: unknown = res.locals.adminUserId;
  return typeof id === 'string' ? id : null;
}

/**
 * Visitor-presence diagnostics (Super Admin → Providers → Realtime).
 *
 * Exposes the presence MODE plus the write-discipline counters, so an operator
 * can prove the architecture invariant at a glance:
 * `db_liveness_writes_while_realtime_healthy` MUST stay 0.
 */
realtimeRouter.get('/admin/visitor-presence', requireAdmin, async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  try {
    const workspaceId = typeof req.query.workspace_id === 'string' ? req.query.workspace_id : undefined;
    const mode = await resolveVisitorPresenceMode(config, workspaceId);
    res.json({
      mode,
      channel_scheme: VISITOR_PRESENCE_CHANNEL_VERSION,
      channel_pattern: 'vp:v2:{workspace_id}:{session_id}',
      batch_max: VISITOR_PRESENCE_BATCH_MAX,

      metrics: getVisitorPresenceMetrics(),
      candidate_index: getCandidateIndexMetrics(),
    });

  } catch (err) {
    console.error('[realtime/admin/visitor-presence] error:', err);
    res.status(500).json({ error: 'Internal error' });
  }
});

realtimeRouter.get('/admin/config', requireAdmin, async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  try {
    res.json({ config: maskedConfig(await readRealtimeConfig(config)) });
  } catch (err) {
    console.error('[realtime/admin/config GET] error:', err);
    res.status(settingsErrorStatus(err, 500)).json({ error: errMessage(err) || 'Internal error' });
  }
});

const adminUpdateSchema = z.object({
  vendor: z.enum(['centrifugo', 'polling_builtin', 'disabled']),
  enabled: z.boolean().optional(),
  fallback_policy: z.enum(['lenient', 'strict']).optional(),
  centrifugo: z.object({
    ws_url: z.string().url().optional(),
    api_url: z.string().url().optional(),
    api_key: z.string().optional(),
    token_hmac_secret: z.string().optional(),
    allowed_origins: boundedArray(z.string(), 500).optional(),
    connect_timeout_ms: z.number().int().min(1000).max(60000).optional(),
    subscribe_timeout_ms: z.number().int().min(1000).max(60000).optional(),
    presence_enabled: z.boolean().optional(),
    typing_enabled: z.boolean().optional(),
    token_ttl_seconds: z.number().int().min(60).max(3600).optional(),
    // Topology (additive — omitting these keeps the stored value, and a
    // config that never had them behaves exactly as before: single_memory).
    deployment_mode: z.enum(['single_memory', 'app_routed_redis', 'load_balanced_redis']).optional(),
    load_balancer_ws_url: z.string().url().optional().or(z.literal('')),
  }).optional(),
});

realtimeRouter.put('/admin/config', requireAdmin, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const adminUserId = adminUserIdOf(res);
    const parsed = adminUpdateSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid payload', details: parsed.error.flatten(), fields: refusedFieldsOf(parsed.error) });

    const prev = await readRealtimeConfig(config);

    // Merge: keep previously stored secrets if the new payload omits them
    // (so admins can update non-secret fields without re-entering keys). With
    // another vendor the whole block stays as stored, unused, for the way back.
    const mergedCentrifugo = parsed.data.vendor === 'centrifugo'
      ? mergeCentrifugo(prev.centrifugo, parsed.data.centrifugo)
      : prev.centrifugo;
    if (parsed.data.vendor === 'centrifugo' && (!mergedCentrifugo?.api_key || !mergedCentrifugo.token_hmac_secret)) {
      return res.status(400).json({ error: 'Centrifugo needs its API key and token HMAC secret' });
    }

    const next: RealtimeProviderConfig = {
      vendor: parsed.data.vendor,
      enabled: parsed.data.enabled !== false,
      fallback_policy: parsed.data.fallback_policy ?? prev.fallback_policy,
      fallback_vendor: 'polling_builtin',
      centrifugo: mergedCentrifugo,
    };

    // ── Safe activation (§52/§53) ────────────────────────────────────
    // A topology change is only accepted when it can actually serve
    // traffic. On failure the PREVIOUS config stays active — nothing is
    // written. `force: true` allows an explicitly audited override.
    if (next.vendor === 'centrifugo') {
      const nextMode = resolveDeploymentMode(next.centrifugo);
      const prevMode = resolveDeploymentMode(prev.centrifugo);
      const force = req.body?.force === true;
      if (nextMode !== prevMode || nextMode !== 'single_memory') {
        const check = await preflightTopology(next);
        if (!check.ok && !force) {
          await recordRealtimeProviderAudit(config, {
            changed_by: adminUserId,
            action: 'preflight_failed',
            vendor: next.vendor,
            prev_vendor: prev.vendor,
            result: 'failed',
            error_message: check.errors.join('; ').slice(0, 500),
          });
          return res.status(400).json({ error: 'Preflight failed', preflight: check });
        }
      }
    }

    await saveRealtimeConfig(config, next);


    // Audit (masked diff only)
    await recordRealtimeProviderAudit(config, {
      changed_by: adminUserId,
      action: 'configure',
      vendor: next.vendor,
      prev_vendor: prev.vendor,
      config_diff: diffMask(prev, next),
      result: 'success',
      ip_address: getClientIp(req),
    });

    res.json({ ok: true, config: maskedConfig(next) });
  } catch (err) {
    console.error('[realtime/admin/config PUT] error:', err);
    res.status(settingsErrorStatus(err, 500)).json({ error: errMessage(err) || 'Internal error' });
  }
});

realtimeRouter.post('/admin/test', requireAdmin, async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  let cfg: RealtimeProviderConfig;
  try {
    cfg = await readRealtimeConfig(config);
  } catch (err) {
    // Nothing was probed, so this is not the provider's status.
    return res.status(settingsErrorStatus(err, 500)).json({ error: errMessage(err) || 'Internal error' });
  }
  try {
    const adminUserId = adminUserIdOf(res);

    if (cfg.vendor !== 'centrifugo' || !cfg.centrifugo) {
      return res.json({ status: 'unknown', message: 'No active Centrifugo provider to test' });
    }
    const c = cfg.centrifugo;
    if (!c.ws_url || !c.api_url || !c.api_key || !c.token_hmac_secret) {
      return res.json({ status: 'down', message: 'Centrifugo configuration incomplete' });
    }
    const driver = new CentrifugoDriver(c as CentrifugoConfig);
    const h = await driver.health();
    if (h.status !== 'healthy') {
      // Phase 3 — surface upstream Centrifugo socket failure as a
      // server-observable ws_error / socket_closed signal. The admin
      // observability panel uses this to alert on backend outages without
      // needing a widget beacon.
      emitMetric(config, {
        metric: h.status === 'down' ? 'realtime.socket_closed' : 'realtime.ws_error',
        driver: 'centrifugo',
        source: 'server',
        tags: { endpoint: 'admin-test', status: h.status, reason: (h.message || 'unknown').slice(0, 64) },
      });
    }
    await recordRealtimeProviderAudit(config, {
      changed_by: adminUserId,
      action: 'test',
      vendor: cfg.vendor,
      result: h.status === 'healthy' ? 'success' : 'failed',
      error_message: h.status !== 'healthy' ? h.message : null,
    });
    res.json({ status: h.status, message: h.message, checked_at: Date.now() });
  } catch (err) {
    emitMetric(config, {
      metric: 'realtime.ws_error',
      driver: 'centrifugo',
      source: 'server',
      tags: { endpoint: 'admin-test', reason: 'exception' },
    });
    res.status(500).json({ status: 'down', message: errMessage(err) });
  }
});

realtimeRouter.get('/admin/resolved', requireAdmin, async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const resolved = await resolveRealtimeProvider(config);
  res.json(resolved);
});

realtimeRouter.get('/admin/audit', requireAdmin, async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const sb = getServiceClient(config);
  // Read here, not through admin_list_realtime_audit(): that function asks
  // auth.uid() for the admin, which is nobody for the server's own role.
  // requireAdmin has already checked.
  const { data, error } = await sb
    .from('realtime_provider_audit')
    .select('id, action, vendor, prev_vendor, config_diff, result, error_message, changed_by, created_at')
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) {
    console.error('[realtime] change log read failed:', error.message);
    return res.status(500).json({ error: 'change_log_read_failed' });
  }
  res.json({ entries: data ?? [] });
});

realtimeRouter.post('/admin/refresh', requireAdmin, (_req, res) => {
  invalidateRealtimeCache();
  invalidateNodeHealth();
  res.json({ ok: true });
});

// ─────────────────────────────────────────────────────────────────────
//  ADMIN: Centrifugo node registry (app_routed_redis / load_balanced_redis)
//  Super-admin only (requireAdmin = requirePlatformAdmin). Cluster secrets
//  are never returned here — a node record holds public URLs only.
// ─────────────────────────────────────────────────────────────────────
const nodeInputSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  name: z.string().min(1).max(80).optional(),
  ws_url: z.string().url(),
  api_url: z.string().url(),
  enabled: z.boolean().optional(),
  node_name: z.string().min(1).max(120).optional(),
  accepting_new_connections: z.boolean().optional(),
  draining: z.boolean().optional(),
  weight: z.number().min(0).max(1000).optional(),
  region: z.string().max(64).optional(),
});
const nodePatchSchema = nodeInputSchema.partial().omit({ id: true });

async function auditNodeAction(
  req: Request,
  res: Response,
  action: string,
  detail: Record<string, unknown>,
  result: 'success' | 'failed' = 'success',
  errorMessage?: string,
) {
  const config: ServerConfig = serverConfigOf(req);
  try {
    await recordRealtimeProviderAudit(config, {
      changed_by: adminUserIdOf(res),
      action,
      vendor: 'centrifugo',
      // Node records carry no secrets, so the diff is safe to store as-is.
      config_diff: detail,
      result,
      error_message: errorMessage ?? null,
      ip_address: getClientIp(req),
    });
  } catch (err) {
    console.warn('[realtime/admin/nodes] audit insert failed:', err);
  }
}

/** Node list + live health (cached; forced refresh with ?refresh=1). */
realtimeRouter.get('/admin/nodes', requireAdmin, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const cfg = await readRealtimeConfig(config);
    const nodes = await listNodes(config);
    const health = nodes.length
      ? await getClusterHealth(nodes, cfg.centrifugo?.api_key || '', { force: req.query.refresh === '1' })
      : {};
    res.json({
      deployment_mode: resolveDeploymentMode(cfg.centrifugo),
      load_balancer_ws_url: cfg.centrifugo?.load_balancer_ws_url ?? null,
      nodes: nodes.map((n) => ({
        ...n,
        health: health[n.id] ?? null,
        effective_status: effectiveNodeStatus(n, health[n.id]),
      })),
    });
  } catch (err) {
    res.status(500).json({ error: errMessage(err) || 'Internal error' });
  }
});

realtimeRouter.post('/admin/nodes', requireAdmin, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = nodeInputSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid node', details: parsed.error.flatten(), fields: refusedFieldsOf(parsed.error) });
    const nodes = await addNode(config, parsed.data as Parameters<typeof addNode>[1]);
    await auditNodeAction(req, res, 'node_add', { id: parsed.data.id ?? null, ws_url: parsed.data.ws_url });
    res.json({ ok: true, nodes });
  } catch (err) {
    res.status(settingsErrorStatus(err, 400)).json({ error: errMessage(err) || 'Internal error' });
  }
});

realtimeRouter.put('/admin/nodes/:id', requireAdmin, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = nodePatchSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid patch', details: parsed.error.flatten(), fields: refusedFieldsOf(parsed.error) });
    const nodes = await updateNode(config, req.params.id, parsed.data);
    await auditNodeAction(req, res, 'node_update', { id: req.params.id, patch: parsed.data });
    res.json({ ok: true, nodes });
  } catch (err) {
    res.status(settingsErrorStatus(err, 400)).json({ error: errMessage(err) || 'Internal error' });
  }
});

realtimeRouter.delete('/admin/nodes/:id', requireAdmin, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const nodes = await removeNode(config, req.params.id);
    await auditNodeAction(req, res, 'node_remove', { id: req.params.id });
    res.json({ ok: true, nodes });
  } catch (err) {
    res.status(settingsErrorStatus(err, 400)).json({ error: errMessage(err) || 'Internal error' });
  }
});

/**
 * Drain / resume. Draining stops NEW assignments to the node; existing
 * WebSocket connections are deliberately left alone and migrate on their
 * own natural reconnect (no forced disconnect, no reconnect storm).
 */
realtimeRouter.post('/admin/nodes/:id/drain', requireAdmin, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const draining = req.body?.draining !== false;
    const nodes = await setNodeDraining(config, req.params.id, draining);
    await auditNodeAction(req, res, draining ? 'node_drain' : 'node_resume', { id: req.params.id });
    res.json({ ok: true, nodes });
  } catch (err) {
    res.status(settingsErrorStatus(err, 400)).json({ error: errMessage(err) || 'Internal error' });
  }
});

/** Probe a single node (forced, bypasses the health cache). */
realtimeRouter.post('/admin/nodes/:id/test', requireAdmin, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const cfg = await readRealtimeConfig(config);
    const nodes = await listNodes(config);
    const node = nodes.find((n) => n.id === req.params.id);
    if (!node) return res.status(404).json({ error: 'Node not found' });
    const health = await getClusterHealth([node], cfg.centrifugo?.api_key || '', { force: true });
    res.json({ node_id: node.id, health: health[node.id] ?? null });
  } catch (err) {
    res.status(500).json({ error: errMessage(err) || 'Internal error' });
  }
});

/** Probe every node at once. */
realtimeRouter.post('/admin/nodes/test-all', requireAdmin, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const cfg = await readRealtimeConfig(config);
    const nodes = await listNodes(config);
    const health = await getClusterHealth(nodes, cfg.centrifugo?.api_key || '', { force: true });
    res.json({ health });
  } catch (err) {
    res.status(500).json({ error: errMessage(err) || 'Internal error' });
  }
});

/** Preflight the CURRENT stored config without changing anything. */
realtimeRouter.post('/admin/preflight', requireAdmin, async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const cfg = await readRealtimeConfig(config);
    res.json(await preflightTopology(cfg));
  } catch (err) {
    res.status(settingsErrorStatus(err, 500)).json({ error: errMessage(err) || 'Internal error' });
  }
});



// ─── helpers ────────────────────────────────────────────────────────

export interface TopologyPreflight {
  ok: boolean;
  mode: string;
  errors: string[];
  warnings: string[];
  checks: Record<string, { ok: boolean; detail?: string }>;
}

/**
 * Preflight for a topology before it is activated (§53).
 *
 *  single_memory       — the classic single-node requirements.
 *  app_routed_redis    — ≥1 healthy node, the SHARED cluster API key must be
 *                        accepted by every node, and with ≥2 nodes the nodes
 *                        must actually see each other through the Redis
 *                        engine (each node's `info` reports the whole
 *                        cluster) plus a real cross-node publish.
 *  load_balanced_redis — a valid public LB WebSocket URL.
 */
export async function preflightTopology(cfg: RealtimeProviderConfig): Promise<TopologyPreflight> {
  const c = cfg.centrifugo || {};
  const mode = resolveDeploymentMode(c);
  const errors: string[] = [];
  const warnings: string[] = [];
  const checks: TopologyPreflight['checks'] = {};

  if (!c.token_hmac_secret) errors.push('Cluster HMAC token secret is missing');
  if (!c.api_key) errors.push('Cluster API key is missing');
  checks.cluster_secrets = { ok: !!c.token_hmac_secret && !!c.api_key };

  if (mode === 'single_memory') {
    const ok = !!(c.ws_url && c.api_url);
    if (!ok) errors.push('WebSocket URL and API URL are required');
    checks.single_node_urls = { ok };
    if (ok && c.api_key) {
      const h = await new CentrifugoDriver(c as CentrifugoConfig).info();
      checks.node_health = { ok: h.status === 'healthy', detail: h.message };
      if (h.status !== 'healthy') errors.push(`Centrifugo unreachable: ${h.message}`);
    }
    return { ok: errors.length === 0, mode, errors, warnings, checks };
  }

  if (mode === 'load_balanced_redis') {
    const lb = c.load_balancer_ws_url?.trim();
    checks.load_balancer_url = { ok: !!lb, detail: lb };
    if (!lb) errors.push('Load balancer WebSocket URL is required');
  }

  const nodes = normalizeNodes(c.nodes);
  const enabled = nodes.filter((n) => n.enabled);
  checks.nodes_registered = { ok: nodes.length > 0, detail: `${nodes.length} node(s)` };
  if (mode === 'app_routed_redis' && !enabled.length) {
    errors.push('At least one enabled node is required for app-routed mode');
  }
  if (mode === 'load_balanced_redis' && !nodes.length) {
    warnings.push('No nodes registered — health of the pool behind the load balancer cannot be verified');
  }

  // Node names must be unique — two nodes reporting the same Centrifugo
  // runtime name make per-node load attribution ambiguous.
  const nameCounts = new Map<string, number>();
  nodes.forEach((n) => nameCounts.set(n.node_name, (nameCounts.get(n.node_name) ?? 0) + 1));
  const dupes = [...nameCounts.entries()].filter(([, c]) => c > 1).map(([n]) => n);
  checks.node_names_unique = { ok: dupes.length === 0, detail: dupes.join(', ') || undefined };
  if (dupes.length) errors.push(`Duplicate Centrifugo node names: ${dupes.join(', ')}`);

  if (enabled.length && c.api_key) {
    const health = await getClusterHealth(enabled, c.api_key, { force: true });
    const healthy = enabled.filter((n) => health[n.id]?.status === 'healthy');
    // Every healthy node answered with the SHARED cluster API key — an
    // unauthorized key yields a non-healthy probe, so this is real evidence.
    checks.shared_api_key_accepted = {
      ok: healthy.length === enabled.length,
      detail: `${healthy.length}/${enabled.length} accepted the shared API key`,
    };
    checks.healthy_nodes = { ok: healthy.length > 0, detail: `${healthy.length}/${enabled.length} healthy` };
    if (!healthy.length) errors.push('No healthy node could be reached with the shared cluster API key');
    if (healthy.length < enabled.length && healthy.length) {
      warnings.push('Some nodes rejected the shared API key or were unreachable');
    }

    for (const n of enabled) {
      const h = health[n.id];
      if (h && h.status !== 'healthy') warnings.push(`Node ${n.id}: ${h.status} — ${h.message ?? 'no detail'}`);
    }

    // Every registered node's configured runtime name must actually appear in
    // the cluster discovery reply of the node that answered.
    const unmatched = healthy.filter((n) => health[n.id]?.node_name_matched === false).map((n) => n.node_name);
    checks.node_names_discovered = {
      ok: unmatched.length === 0,
      detail: unmatched.length ? `not seen in cluster info: ${unmatched.join(', ')}` : undefined,
    };
    if (unmatched.length) {
      errors.push(
        `Node name(s) not found in Centrifugo cluster discovery: ${unmatched.join(', ')} — ` +
          'set CENTRIFUGO_NAME to the same value as the registry node name',
      );
    }

    if (healthy.length >= 2) {
      // Redis coordination proof: with a shared Redis engine every node
      // reports the whole cluster in `info`, so num_nodes > 1 on a node can
      // only happen when the engine is genuinely shared. We assert this on
      // EVERY healthy node, not just the first one.
      const seen = healthy.map((n) => ({ id: n.id, nodes: health[n.id]?.cluster_nodes ?? 1 }));
      const coordinated = seen.every((s) => s.nodes >= healthy.length);
      checks.redis_coordination = {
        ok: coordinated,
        detail: seen.map((s) => `${s.id}→${s.nodes}`).join(', '),
      };
      if (!coordinated) {
        errors.push('Nodes do not all see the full cluster — a shared Redis engine could not be proven');
      }

      // Publish ACCEPTANCE only. A synchronous admin request has no subscriber
      // attached to another node, so end-to-end cross-node DELIVERY is NOT
      // proven here — that is covered by the integration test suite
      // (scripts/realtime/cross-node-integration.mjs). We do not claim more
      // than we measured.
      const driverA = new CentrifugoDriver({ ...(c as CentrifugoConfig), api_url: healthy[0].api_url });
      const pub = await driverA.publish(`ws:preflight:conv:${Date.now()}`, { kind: 'preflight' });
      checks.publish_accepted = { ok: pub.ok, detail: pub.error };
      if (!pub.ok) errors.push(`Publish through ${healthy[0].id} failed: ${pub.error}`);
      checks.cross_node_delivery_verified = {
        ok: false,
        detail: 'not verifiable from a synchronous admin preflight — run the cross-node integration test',
      };

      checks.presence_enabled = { ok: c.presence_enabled !== false };
      if (c.presence_enabled === false) warnings.push('Presence is disabled — operator live presence will use the database fallback');
    } else if (mode === 'app_routed_redis') {
      warnings.push('Only one healthy node — cross-node publish/presence was not verified');
    }

    // Router sanity: the selection layer must be able to return a node.
    const picked = selectNode(nodes, health);
    checks.router_can_select = { ok: !!picked.node, detail: picked.node?.id ?? picked.reason };
    if (mode === 'app_routed_redis' && !picked.node) {
      errors.push(`Node router cannot select any node (${picked.reason})`);
    }
  }


  return { ok: errors.length === 0, mode, errors, warnings, checks };
}


type CentrifugoConfigPatch = Record<string, unknown>;

function mergeCentrifugo(
  prev: Partial<CentrifugoConfig> | undefined,
  next: CentrifugoConfigPatch | undefined,
): Partial<CentrifugoConfig> {
  const result: CentrifugoConfigPatch = { ...(prev || {}) };
  if (!next) return result as Partial<CentrifugoConfig>;
  for (const k of Object.keys(next)) {
    const v = next[k];
    // Empty or masked secret values mean "do not change".
    if ((k === 'api_key' || k === 'token_hmac_secret') && (v === '' || v == null || isMaskedSecretValue(v))) continue;
    result[k] = v;
  }
  return result as Partial<CentrifugoConfig>;
}

function isMaskedSecretValue(value: unknown): boolean {
  return typeof value === 'string' && value.includes('•');
}

function diffMask(prev: RealtimeProviderConfig, next: RealtimeProviderConfig): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (prev.vendor !== next.vendor) out.vendor = { from: prev.vendor, to: next.vendor };
  if (prev.enabled !== next.enabled) out.enabled = { from: prev.enabled, to: next.enabled };
  if (prev.fallback_policy !== next.fallback_policy) out.fallback_policy = { from: prev.fallback_policy, to: next.fallback_policy };
  if (next.centrifugo) {
    const cdiff: Record<string, unknown> = {};
    const fields: Array<keyof NonNullable<RealtimeProviderConfig['centrifugo']>> = ['ws_url', 'api_url', 'allowed_origins', 'connect_timeout_ms', 'subscribe_timeout_ms', 'presence_enabled', 'typing_enabled', 'token_ttl_seconds'];
    for (const f of fields) {
      const pv = prev.centrifugo?.[f];
      const nv = next.centrifugo[f];
      if (JSON.stringify(pv) !== JSON.stringify(nv)) cdiff[f] = { from: pv, to: nv };
    }
    if (next.centrifugo.api_key && next.centrifugo.api_key !== prev.centrifugo?.api_key) cdiff.api_key = '***changed***';
    if (next.centrifugo.token_hmac_secret && next.centrifugo.token_hmac_secret !== prev.centrifugo?.token_hmac_secret) cdiff.token_hmac_secret = '***changed***';
    if (Object.keys(cdiff).length) out.centrifugo = cdiff;
  }
  return out;
}
