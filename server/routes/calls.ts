/**
 * Phase 8A — Voice/Video signaling routes.
 *
 * Workspace-scoped, auth required. All provider-specific work flows
 * through `resolveEffectiveCallProvider()` — these handlers contain ZERO
 * provider branching.
 *
 * Routes:
 *   POST /api/calls/create
 *   POST /api/calls/:id/invite
 *   POST /api/calls/:id/accept
 *   POST /api/calls/:id/reject
 *   POST /api/calls/:id/hangup
 *   POST /api/calls/:id/token
 *   GET  /api/calls/:id/state
 *   POST /api/calls/:id/recording/start
 *   POST /api/calls/:id/recording/stop
 *   GET, POST /api/calls/:id/screen-share, POST …/stop (callScreenShare.ts)
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import {
  resolveEffectiveCallProvider,
  resolveCallProvider,
  resolveCallProviderOrder,
} from '../services/calls/providerResolver.js';
import {
  loadCallControlPlane,
  loadWorkspaceCallOverrides,
} from '../services/calls/controlPlane.js';
import { loadEffectiveCallEntitlements } from '../services/calls/entitlementComposer.js';
import {
  checkPlanConcurrencyCeiling,
  insertCallSessionWithinCeiling,
  planConcurrencyLimitReached,
  planConcurrencyDenialBody,
} from '../services/calls/concurrencyLimit.js';
import {
  checkPlanMonthlyMinutesCeiling,
  planMinutesDenialBody,
} from '../services/calls/monthlyMinutesLimit.js';
import { CALL_PLAN_UNREADABLE_BODY, planCeilingStatus } from '../services/calls/planAnswers.js';
import { resolveConversationSessionId } from '../services/visitors/networkProfile.js';
import {
  getCallNetworkBundle,
  normalizeClientWsUrl,
} from '../services/calls/rtcResolver.js';
import { CallProviderNotReadyError, type CallProviderId, type CreateRoomResult } from '../services/calls/providers/types.js';
import { emitCallMetric } from '../services/calls/metrics.js';
import { publishConversationEvent } from '../services/realtime/publish.js';
import { markInCall, clearInCallOf } from '../services/calls/availability.js';
import {
  CALL_ERROR_CODES,
  CALL_ERROR_HTTP_STATUS,
  callErrorBody,
} from '../services/calls/errorCodes.js';
import {
  getLiveKitReadinessState,
  type LiveKitReadinessState,
} from '../services/calls/providers/livekitProvider.js';
import { getManifestDiagnostics } from '../services/widget/manifest.js';
import { loadLiveKitConfig, isMinimallyConfigured, providesOwnRelay } from '../services/calls/livekitConfig.js';
import { endCallSession, type EndCallReason } from '../services/calls/endSession.js';
import { buildTokenNetworkBundle, issueParticipantToken } from '../services/calls/participantToken.js';
import { TEAM_CALL_ENTRY_SOURCE } from '../services/calls/teamCall.js';
import { requireUser as requireSessionUser, authorizeWorkspaceAccess } from '../lib/workspaceAuth.js';
import { authorizeInboxAccess } from '../lib/inboxAccess.js';
import { callActionRefusal } from '../services/calls/permissions.js';
import type { CallActionKey } from '../../shared/callPermissions.js';
import { mustDb } from '../utils/mustDb.js';
import { isMemberParticipantType, publicMemberName } from '../services/calls/operatorIdentity.js';
import {
  RECORDING_RUNNING_STATES,
  RecordingStartRefused,
  claimRecordingStart,
  isRecordingRunning,
  recordingIdOf,
} from '../services/calls/recordingStart.js';
import { LIVE_CALL_STATES, closeQueueEntryOfEndedCall, isTerminalCallState } from '../services/calls/callStateGuards.js';
import {
  OPERATOR_ROLES,
  canOperateCall,
  getWorkspaceRole,
  isHttpStatusError,
} from '../services/callCenter/callOwnership.js';
import { isCallCenterEntrySource } from '../../shared/callCenter/entrySources.js';
import { canUseInbox } from '../../shared/chatRoles.js';
import { SCREEN_SHARE_ACTIVE } from '../../shared/callScreenShare.js';
import { endStaleShare, shareForToken } from '../services/calls/screenShare.js';
import { callRowForClient } from '../services/calls/callRowView.js';
import { mountScreenShare } from './callScreenShare.js';
import { routeParam } from '../lib/routeParams.js';

export const callsRouter = Router();

// ─── Local request/error typing helpers ────────────────────────────────
// Express's base Request has no knowledge of `serverConfig`, attached by
// this app's own middleware — declared once here instead of scattering
// `as any` through the router.
type ReqWithConfig = Request & { serverConfig: ServerConfig };

// Minimal call_sessions row shape — only the fields this file actually
// reads off a session object (not a model of the whole DB row).
interface CallSessionRow {
  id: string;
  workspace_id: string;
  provider: CallProviderId;
  provider_room_id: string | null;
  context_id: string | null;
  call_type: string;
  recording_enabled: boolean;
  metadata: Record<string, unknown> | null;
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Whether the member may take a call action (services/calls/permissions.ts: the
 * workspace's own setting for their role). A platform admin always may. False
 * when the refusal has been written.
 */
async function mayTakeCallAction(
  res: Response,
  config: ServerConfig,
  workspaceId: string,
  member: { userId: string; isAdmin: boolean },
  action: CallActionKey,
): Promise<boolean> {
  if (member.isAdmin) return true;
  const refusal = await callActionRefusal(config, workspaceId, member.userId, action);
  if (!refusal) return true;
  res.status(refusal.status).json(refusal.body);
  return false;
}

/**
 * What a member asks of a call on these routes (audit 2026-11-04, calls-3):
 * `read` its state; `operate` it (a room token, an accept, an invite, a
 * reject, an end, a recording). Reading needs membership; operating needs a
 * role that handles calls, and on a call-centre call (the call widget's)
 * the call-centre rule as the console has it (services/callCenter/
 * callOwnership.ts): only the operator holding it, the one it is offered
 * to, or an elevated role (owner, admin, team lead).
 */
type CallRouteAccess = 'read' | 'operate';

async function loadSessionWithMembership(
  req: Request,
  res: Response,
  config: ServerConfig,
  callId: string,
  access: CallRouteAccess = 'operate',
) {
  const sb = getServiceClient(config);
  const { data: session, error } = await sb
    .from('call_sessions')
    .select('*')
    .eq('id', callId)
    .maybeSingle();
  // A colleague call is not a call these routes may touch: it is between
  // its two members only, ends with an outcome of its own, and every one of
  // its moves has its own route (/api/team-calls, docs/operations/
  // TEAM_CALLS.md). Any other member of the workspace reaching it here could
  // take a token for the room, or end it without the outcome the apps read.
  if (error || !session || session.entry_source === TEAM_CALL_ENTRY_SOURCE) {
    res.status(404).json({ error: 'Call session not found' });
    return null;
  }
  const auth = await authorizeWorkspaceAccess(req, res, session.workspace_id);
  if (!auth) return null;
  if (access === 'operate' && !auth.isAdmin) {
    const role = await getWorkspaceRole(config, session.workspace_id, auth.userId);
    const callCentre = isCallCenterEntrySource(session.entry_source);
    // A chat call is the Inbox's: the roles that answer chats; a call-centre
    // call the call-centre operators'.
    const roleHandlesCalls = callCentre ? OPERATOR_ROLES.has(String(role)) : canUseInbox(role);
    if (!roleHandlesCalls) {
      res.status(403).json({ error: 'operator_permission_required' });
      return null;
    }
    if (callCentre) {
      const { data: queueRow } = await sb.from('call_queue_entries')
        .select('offered_to_user_id')
        .eq('call_session_id', session.id).eq('workspace_id', session.workspace_id).maybeSingle();
      try {
        await canOperateCall(config, session.workspace_id, auth.userId, session, 'join', queueRow, { role });
      } catch (e) {
        if (isHttpStatusError(e)) {
          res.status(e.httpStatus).json({ error: e.message });
          return null;
        }
        throw e;
      }
    }
  }
  return { session, userId: auth.userId, isAdmin: auth.isAdmin, sb };
}

/** A call that is over takes no token, accept or invite (it would come back, and bill again). */
function refuseFinishedCall(res: Response, session: { state?: string | null }): boolean {
  if (!isTerminalCallState(session.state)) return false;
  res.status(409).json({ error: 'call_not_active', state: session.state });
  return true;
}

function recordEvent(
  sb: ReturnType<typeof getServiceClient>,
  callId: string,
  eventType: string,
  actorType: 'visitor' | 'operator' | 'admin' | 'internal',
  actorId: string | null,
  payload: Record<string, unknown> = {},
) {
  return sb.from('call_events').insert({
    call_session_id: callId,
    event_type: eventType,
    actor_type: actorType,
    actor_id: actorId,
    payload,
  });
}

function handleProviderError(res: Response, err: unknown) {
  if (err instanceof CallProviderNotReadyError) {
    return res.status(CALL_ERROR_HTTP_STATUS.provider_not_ready).json(
      callErrorBody(
        CALL_ERROR_CODES.PROVIDER_NOT_READY,
        err.message,
        { provider: err.providerId },
      ),
    );
  }
  // The body did not parse: the caller's, not the provider's.
  if (err instanceof z.ZodError) return res.status(400).json({ error: 'invalid_body' });
  console.error('[calls] provider error:', err instanceof Error ? err.message : err);
  return res.status(500).json({ error: 'internal_error' });
}

/**
 * Mint a visitor-scoped participant token (NEVER reused for operators) and
 * publish a `type: 'call:incoming'` envelope on the per-conversation channel
 * so the widget rings instantly. Fully best-effort — if the publish fails,
 * the visitor's polling fallback picks up state=ringing within 2s.
 */
async function emitVisitorIncomingEnvelope(
  config: ServerConfig,
  sb: ReturnType<typeof getServiceClient>,
  session: CallSessionRow,
  inviterUserId: string,
): Promise<void> {
  if (!session.provider_room_id || !session.context_id) return;

  // Resolve visitor for token identity (so LiveKit identity is stable + auditable).
  let visitorIdentity = 'visitor:' + session.context_id;
  try {
    const { data: conv } = await sb
      .from('conversations')
      .select('visitor_session_id, contact_id')
      .eq('id', session.context_id)
      .eq('workspace_id', session.workspace_id)
      .maybeSingle();
    if (conv?.visitor_session_id) {
      const { data: vs } = await sb
        .from('visitor_sessions')
        .select('visitor_id')
        .eq('id', conv.visitor_session_id)
        .eq('workspace_id', session.workspace_id)
        .maybeSingle();
      if (vs?.visitor_id) visitorIdentity = 'visitor:' + vs.visitor_id;
    }
  } catch { /* fall through with conversation-based identity */ }

  // The operator's name as a visitor may see it (best-effort).
  const operatorName = (await publicMemberName(config, inviterUserId)) || null;

  // Mint a fresh visitor participant token.
  let visitorToken: { token: string; expiresAt: number } | null = null;
  try {
    const provider = resolveCallProvider(session.provider);
    const minted = await provider.createParticipantToken(config, {
      callSessionId: session.id,
      providerRoomId: session.provider_room_id,
      participantId: visitorIdentity,
      participantType: 'visitor',
      displayName: 'Visitor',
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      ttlSeconds: 600,
    });
    visitorToken = { token: minted.token, expiresAt: minted.expiresAt };
  } catch (err: unknown) {
    // Provider not ready → publish a degraded envelope so the widget can
    // surface the incoming call but the visitor will get token only via
    // the explicit accept path (state polling).
    console.warn('[calls] visitor token mint failed during invite:', err instanceof Error ? err.message : err);
  }

  // No request: this one is the operator's, and the relay's countries are
  // about the visitor. A relay limited to some countries is therefore left
  // out of this envelope; the visitor's own token routes (the invitation's
  // join, /visitor-token) pass the visitor's request and carry it.
  const { network, turn } = await buildTokenNetworkBundle(config, session.id, 600);

  await publishConversationEvent(
    config,
    session.workspace_id,
    session.context_id,
    {
      type: 'event',
      payload: {
        kind: 'call:incoming',
        call_id: session.id,
        call_type: session.call_type,
        operator_name: operatorName,
        ws_url: network.ws_url,
        rtc_url: network.rtc_url,
        token: visitorToken?.token ?? null,
        expires_at: visitorToken?.expiresAt ?? null,
        turn: {
          urls: turn.urls,
          username: turn.username,
          credential: turn.credential,
        },
        ice_policy: network.ice_policy,
        recording: !!session.recording_enabled,
      },
    },
  );
}

// ─── POST /api/calls/create ───────────────────────────────────────────────
// A call with a chat's visitor. One between members is a colleague call:
// POST /api/team-calls, with its own plan feature and its minutes counted.
const createSchema = z.object({
  workspace_id: z.string().uuid(),
  call_type: z.enum(['audio', 'video', 'screenshare', 'meeting']),
  context_type: z.literal('conversation'),
  context_id: z.string().uuid(),
  recording_enabled: z.boolean().optional(),
  metadata: z.record(z.unknown()).optional(),
});

/** What only the server writes in a call's metadata: whose call it is, and the recording it runs. */
const SERVER_CALL_METADATA_KEYS = ['workspace_id', 'call_session_id', 'call_type', 'recording_enabled', 'recording'];

/** The caller's own metadata, without the keys the server speaks for. */
function callerCallMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(metadata ?? {}).filter(([key]) => !SERVER_CALL_METADATA_KEYS.includes(key)),
  );
}

callsRouter.post('/create', async (req, res) => {
  try {
    const body = createSchema.parse(req.body);
    const config: ServerConfig = (req as ReqWithConfig).serverConfig;
    // A chat's call is made by a role that answers chats, allowed to start
    // this kind of call.
    const auth = await authorizeInboxAccess(req, res, body.workspace_id);
    if (!auth) return;
    if (!(await mayTakeCallAction(
      res, config, body.workspace_id, auth,
      body.call_type === 'video' ? 'can_start_video_call' : 'can_start_audio_call',
    ))) return;

    const cp = await loadCallControlPlane(config);
    if (!cp.enabled) {
      return res.status(409).json({ error: 'calls_disabled', message: 'Voice/Video disabled by admin.' });
    }
    const overrides = await loadWorkspaceCallOverrides(config, body.workspace_id);
    if (body.call_type === 'video' && !overrides.allow_video) {
      return res.status(409).json({ error: 'video_disabled_for_workspace' });
    }
    if (body.call_type === 'audio' && !overrides.allow_voice) {
      return res.status(409).json({ error: 'voice_disabled_for_workspace' });
    }
    const recordingRequested = body.recording_enabled ?? cp.recording_default_enabled;
    if (recordingRequested && !overrides.allow_recording) {
      return res.status(409).json({ error: 'recording_disabled_for_workspace' });
    }

    // Phase: Operator Call Route Split + Selective Gating —
    // strict deny-on-create on the operator /create boundary. The handler
    // is mixed by call_type; we split branch-by-branch via the canonical
    // composer (audio → eff.voice_enabled, video → eff.video_enabled).
    // Cleanup/status/finalize/in-flight branches in this file
    // (accept/reject/hangup/end/token/state/recording stop) remain
    // intentionally ungated so existing calls can be drained after a
    // plan downgrade. Recording start retains its own composer gate.
    const eff = await loadEffectiveCallEntitlements(config, body.workspace_id);
    const callTypeAllowed =
      body.call_type === 'video' ? eff.video_enabled : eff.voice_enabled;
    if (!callTypeAllowed) {
      if (eff.unreadable) return res.status(503).json(CALL_PLAN_UNREADABLE_BODY);
      return res.status(403).json({
        error: 'plan_forbidden',
        capability: body.call_type === 'video' ? 'voice_video.video' : 'voice_video.voice',
        upgrade_required: true,
      });
    }

    // Phase: max_concurrent_calls — Dual-Knob Activation.
    // Workspace-wide plan ceiling. INDEPENDENT of the widget-scoped
    // platform-admin knob enforced inside server/routes/callWidget.ts —
    // both ceilings may apply; this is the plan-side one. Runs BEFORE
    // any provider resolution / DB insert so denial leaves no
    // half-created call_sessions row behind.
    const conc = await checkPlanConcurrencyCeiling(config, body.workspace_id);
    if (!conc.allowed) {
      return res.status(planCeilingStatus(conc.reason)).json(planConcurrencyDenialBody(conc));
    }

    // Phase: max_call_minutes_per_month — Final Activation.
    // Workspace-wide monthly billable-minutes ceiling. Same boundary
    // as the concurrency check above and the same denial discipline:
    // runs BEFORE any provider resolution / DB insert so denial
    // leaves no half-created call_sessions row behind. Single source
    // of truth is workspace_usage_counters.call_minutes_used, written
    // exclusively by the DB trigger tg_call_sessions_bill_minutes.
    const mins = await checkPlanMonthlyMinutesCeiling(config, body.workspace_id);
    if (!mins.allowed) {
      return res.status(planCeilingStatus(mins.reason)).json(planMinutesDenialBody(mins));
    }

    const sb = getServiceClient(config);
    // The chat is this workspace's own: the call rings its visitor and
    // leaves its lines in it.
    const chat = await mustDb(
      await sb.from('conversations').select('id').eq('id', body.context_id).eq('workspace_id', body.workspace_id).maybeSingle(),
      'conversations.select:create',
    );
    if (!chat) return res.status(404).json({ error: 'conversation_not_found' });

    const { id: providerId, provider } = await resolveEffectiveCallProvider(
      config,
      body.workspace_id,
    );

    const metadata = callerCallMetadata(body.metadata);
    // Canonical visitor-session link. Operator-initiated calls always start
    // from a conversation, so the exact session that produced that thread is
    // the same one Inbox/Visitors resolve — reuse that helper instead of
    // picking "the contact's newest session" here.
    const visitorSessionId = await resolveConversationSessionId(config, body.workspace_id, body.context_id);
    // The plan ceiling again, race-free: counted and written under the
    // workspace's lock (migration 302), so two creations at limit − 1 do not
    // both pass the check above.
    const created = await insertCallSessionWithinCeiling(sb, {
      workspace_id: body.workspace_id,
      provider: providerId,
      call_type: body.call_type,
      context_type: body.context_type,
      context_id: body.context_id,
      visitor_session_id: visitorSessionId,
      state: 'pending',
      initiated_by: auth.userId,
      initiated_by_type: 'operator',
      recording_enabled: recordingRequested,
      // Nothing is recorded until a start claims it (recording/start).
      recording_state: 'disabled',
      metadata,
    }, conc.limit);
    if (created.verdict === 'limit_reached') {
      return res.status(429).json(planConcurrencyDenialBody(planConcurrencyLimitReached(conc, created)));
    }
    if (created.verdict !== 'created') {
      return res.status(500).json({ error: created.message || 'insert_failed' });
    }
    const inserted = created.call;

    let room: CreateRoomResult;
    try {
      room = await provider.createRoom(config, {
        workspaceId: body.workspace_id,
        callSessionId: inserted.id,
        callType: body.call_type,
        maxParticipants: cp.max_participants,
        recordingEnabled: recordingRequested,
        metadata,
      });
      await mustDb(
        await sb.from('call_sessions').update({ provider_room_id: room.providerRoomId }).eq('id', inserted.id),
        'call_sessions.update:create.room',
      );
    } catch (roomErr) {
      // Without a room of its own nobody can join the call: it is over, and
      // no longer counts among the workspace's live calls.
      await sb.from('call_sessions')
        .update({ state: 'failed', ended_at: new Date().toISOString(), end_reason: 'failed', ended_by: 'system' })
        .eq('id', inserted.id)
        .in('state', LIVE_CALL_STATES as unknown as string[]);
      throw roomErr;
    }

    await recordEvent(sb, inserted.id, 'created', 'operator', auth.userId, {
      provider: providerId,
      call_type: body.call_type,
    });

    emitCallMetric(config, {
      metric: 'call.create.success',
      workspaceId: body.workspace_id,
      provider: providerId,
      callId: inserted.id,
      callType: body.call_type,
    });

    res.json({
      id: inserted.id,
      provider: providerId,
      provider_room_id: room.providerRoomId,
      state: inserted.state,
    });
  } catch (err) {
    if (err instanceof z.ZodError) return handleProviderError(res, err);
    const reason = err?.message || 'unknown';
    try {
      const cfg: ServerConfig = (req as ReqWithConfig).serverConfig;
      emitCallMetric(cfg, {
        metric: err instanceof CallProviderNotReadyError ? 'call.provider.not_ready' : 'call.create.failure',
        provider: err instanceof CallProviderNotReadyError ? err.providerId : null,
        reason: String(reason).slice(0, 120),
      });
    } catch { /* never break the response */ }
    return handleProviderError(res, err);
  }
});

// ─── POST /api/calls/:id/invite ───────────────────────────────────────────
// Phase: /:id/invite Route-Shape Split + Selective Gating.
// The route was previously single-purpose in shape but mixed in semantics:
// the same handler served (a) genuinely new optional-participant adds and
// (b) reissue / recovery / re-ring against an already-allowed in-flight
// session. Per the deny-on-create / allow-on-continuity policy we split
// the handler by an explicit `reason` discriminator.
//
// Backward compatibility: callers that omit `reason` are treated as
// `'reissue'`. Rationale:
//   * `/api/calls/create` is the canonical deny-on-create boundary; an
//     existing call_session already passed plan gating at creation time.
//   * Re-inviting an existing participant on an in-flight session is
//     continuity behavior and MUST remain reachable after a downgrade.
//   * The only known internal caller (`callsApi.invite`) is migrated to
//     send `reason: 'new'` explicitly, so the legacy default does not
//     weaken gating for the known new-participant path.
const inviteSchema = z.object({
  participant_type: z.enum(['visitor', 'operator', 'admin', 'internal']),
  participant_id: z.string().uuid().nullable().optional(),
  reason: z.enum(['new', 'reissue']).optional(),
});
callsRouter.post('/:id/invite', async (req, res) => {
  const ctx = await loadSessionWithMembership(req, res, (req as unknown as ReqWithConfig).serverConfig, req.params.id);
  if (!ctx) return;
  if (refuseFinishedCall(res, ctx.session)) return;
  try {
    const body = inviteSchema.parse(req.body);
    // Compatibility default: missing `reason` → continuity-safe 'reissue'.
    const reason: 'new' | 'reissue' = body.reason ?? 'reissue';

    // Selective gating: ONLY the explicit new-participant branch consults
    // the canonical call entitlement composer. Reissue / recovery /
    // re-ring stays reachable so in-flight sessions are never stranded by
    // a plan downgrade. Mapping: session.call_type === 'video' →
    // eff.video_enabled, otherwise eff.voice_enabled. No new keys.
    if (reason === 'new') {
      const eff = await loadEffectiveCallEntitlements(
        (req as unknown as ReqWithConfig).serverConfig,
        ctx.session.workspace_id,
      );
      const allowed =
        ctx.session.call_type === 'video' ? eff.video_enabled : eff.voice_enabled;
      if (!allowed) {
        if (eff.unreadable) return res.status(503).json(CALL_PLAN_UNREADABLE_BODY);
        return res.status(403).json({
          error: 'plan_forbidden',
          capability:
            ctx.session.call_type === 'video'
              ? 'voice_video.video'
              : 'voice_video.voice',
          upgrade_required: true,
        });
      }
    }

    const { error } = await ctx.sb.from('call_participants').insert({
      call_session_id: ctx.session.id,
      participant_type: body.participant_type,
      participant_id: body.participant_id ?? null,
    });
    if (error) return res.status(500).json({ error: error.message });
    // Ringing only while nobody has answered: an invite to a call in
    // progress adds a participant and leaves the call as it is.
    await ctx.sb.from('call_sessions').update({ state: 'ringing' }).eq('id', ctx.session.id)
      .in('state', ['pending', 'ringing']);
    await recordEvent(ctx.sb, ctx.session.id, 'invited', 'operator', ctx.userId, {
      participant_type: body.participant_type,
      participant_id: body.participant_id ?? null,
      reason,
    });

    // ── Visitor invite → push call:incoming envelope to the widget ──────
    // Fire-and-forget: the route always returns ok:true so the operator UI
    // never stalls on a transport hiccup. The widget's polling fallback
    // (GET /api/widget/calls/:id/state) covers cases where realtime is
    // disabled or briefly down.
    if (
      body.participant_type === 'visitor' &&
      ctx.session.context_type === 'conversation' &&
      ctx.session.context_id
    ) {
      void emitVisitorIncomingEnvelope(
        (req as unknown as ReqWithConfig).serverConfig,
        ctx.sb,
        ctx.session,
        ctx.userId,
      ).catch((err) => {
        console.warn('[calls] incoming envelope publish failed:', err?.message || err);
      });
    }

    res.json({ ok: true });
  } catch (err) {
    return handleProviderError(res, err);
  }
});

// ─── POST /api/calls/:id/accept ───────────────────────────────────────────
callsRouter.post('/:id/accept', async (req, res) => {
  const ctx = await loadSessionWithMembership(req, res, (req as unknown as ReqWithConfig).serverConfig, req.params.id);
  if (!ctx) return;
  if (refuseFinishedCall(res, ctx.session)) return;
  // Answered once, from a call still waiting: an accept of a call in
  // progress changes nothing (its start stays its start).
  await ctx.sb
    .from('call_sessions')
    .update({ state: 'connecting', started_at: new Date().toISOString() })
    .eq('id', ctx.session.id)
    .in('state', ['pending', 'ringing']);
  await recordEvent(ctx.sb, ctx.session.id, 'accepted', 'operator', ctx.userId);
  // Phase 8D — operator becomes busy automatically.
  void markInCall((req as unknown as ReqWithConfig).serverConfig, ctx.session.workspace_id, ctx.userId, ctx.session.id)
    .catch(() => {/* never block accept on availability bookkeeping */});
  res.json({ ok: true });
});

// ─── POST /api/calls/:id/reject ───────────────────────────────────────────
callsRouter.post('/:id/reject', async (req, res) => {
  const ctx = await loadSessionWithMembership(req, res, (req as unknown as ReqWithConfig).serverConfig, req.params.id);
  if (!ctx) return;
  // From a live state only: a call that is over keeps its end (and is not
  // billed a second time).
  const { data: rejected } = await ctx.sb
    .from('call_sessions')
    .update({ state: 'ended', ended_at: new Date().toISOString() })
    .eq('id', ctx.session.id)
    .in('state', LIVE_CALL_STATES as unknown as string[])
    .select('id')
    .maybeSingle();
  if (!rejected) return res.status(409).json({ error: 'call_not_active' });
  await recordEvent(ctx.sb, ctx.session.id, 'rejected', 'operator', ctx.userId);
  // Nobody waits in the line for it any more, and nobody is in it.
  const config = (req as unknown as ReqWithConfig).serverConfig;
  await closeQueueEntryOfEndedCall(config, ctx.session.workspace_id, ctx.session.id);
  void clearInCallOf(config, ctx.session.workspace_id, ctx.session.id);
  if (ctx.session.provider_room_id) {
    try {
      await resolveCallProvider(ctx.session.provider).closeRoom(config, ctx.session.provider_room_id);
    } catch { /* best-effort */ }
  }
  res.json({ ok: true });
});

// ─── POST /api/calls/:id/hangup ───────────────────────────────────────────
callsRouter.post('/:id/hangup', async (req, res) => {
  const ctx = await loadSessionWithMembership(req, res, (req as unknown as ReqWithConfig).serverConfig, req.params.id);
  if (!ctx) return;
  // Pass A — delegate to the centralized idempotent end helper. Existing
  // callers expecting `{ ok: true }` keep working; new callers can read
  // duration_seconds + ended_by from the same response shape returned by
  // /end below.
  const summary = await endCallSession((req as unknown as ReqWithConfig).serverConfig, {
    callId: ctx.session.id,
    reason: 'operator_ended',
    endedBy: 'operator',
    endedByUserId: ctx.userId,
  });
  if (!summary.ok) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true, ...summary });
});

// ─── POST /api/calls/:id/end ──────────────────────────────────────────────
// Pass A — Operator-side canonical end endpoint. Idempotent. Body is
// optional; default reason = 'operator_ended'. Returns the full ended
// summary so the client can render duration immediately without polling.
const endSchema = z.object({
  reason: z
    .enum(['operator_ended', 'visitor_ended', 'system_ended', 'failed'])
    .optional(),
});
callsRouter.post('/:id/end', async (req, res) => {
  const ctx = await loadSessionWithMembership(req, res, (req as unknown as ReqWithConfig).serverConfig, req.params.id);
  if (!ctx) return;
  const parsed = endSchema.safeParse(req.body ?? {});
  const reason: EndCallReason = parsed.success && parsed.data.reason
    ? parsed.data.reason
    : 'operator_ended';
  // Operators may only attribute themselves or 'system_ended'/'failed'.
  const endedBy = reason === 'visitor_ended' ? 'visitor' :
    (reason === 'system_ended' || reason === 'failed') ? 'system' : 'operator';
  const summary = await endCallSession((req as unknown as ReqWithConfig).serverConfig, {
    callId: ctx.session.id,
    reason,
    endedBy,
    endedByUserId: endedBy === 'operator' ? ctx.userId : null,
  });
  if (!summary.ok) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true, ...summary });
});

// ─── POST /api/calls/:id/token ────────────────────────────────────────────
const tokenSchema = z.object({
  participant_type: z.enum(['visitor', 'operator', 'admin', 'internal']).default('operator'),
  /** Ignored: a member's token is always their own (calls-3). Kept so older clients still parse. */
  participant_id: z.string().uuid().optional(),
  display_name: z.string().max(100).optional(),
  ttl_seconds: z.number().int().min(60).max(3600).optional(),
  /** What this client can do with a shown screen; one that says nothing is answered as before there was any (screenShare.ts). */
  screen_share: z.unknown().optional(),
});
callsRouter.post('/:id/token', async (req, res) => {
  const ctx = await loadSessionWithMembership(req, res, (req as unknown as ReqWithConfig).serverConfig, req.params.id);
  if (!ctx) return;
  const config: ServerConfig = (req as unknown as ReqWithConfig).serverConfig;
  if (refuseFinishedCall(res, ctx.session)) return;
  try {
    const body = tokenSchema.parse(req.body ?? {});
    // A member asks for their own token only (audit 2026-11-04, calls-3):
    // never a visitor's (whose identity would carry the member's user id,
    // and who gets theirs from the widget's own routes), never another
    // member's (the same opaque identity would put that member out of the
    // room, LiveKit's DUPLICATE_IDENTITY). Whatever participant_id a client
    // sends, the token is the caller's.
    if (!isMemberParticipantType(body.participant_type)) {
      return res.status(403).json({ error: 'visitor_token_not_allowed' });
    }
    const participantId = ctx.userId;
    // The visitor may be in this room and sees every participant's identity
    // and name: a member joins under the opaque reference of their user on
    // this call (livekitProvider) and under their own profile name or none,
    // never the name a client asks for (the desktop apps send the e-mail when
    // there is no name).
    const displayName = await publicMemberName(config, participantId);
    const share = await shareForToken(config, ctx.session, { side: 'operator', userId: ctx.userId }, body.screen_share);
    const answer = await issueParticipantToken(config, ctx.session, {
      participantType: body.participant_type,
      participantId,
      displayName,
      ttlSeconds: body.ttl_seconds,
      attributes: share?.attributes,
      req,
    });
    res.status(answer.status).json(
      share && answer.status === 200 ? { ...answer.body, screen_share: await share.view(ctx.session) } : answer.body,
    );
  } catch (err) {
    if (err instanceof z.ZodError) return handleProviderError(res, err);
    try {
      emitCallMetric(config, {
        metric: 'call.token.failure',
        workspaceId: ctx.session.workspace_id,
        provider: ctx.session.provider,
        callId: ctx.session.id,
        reason: String(err?.message || 'unknown').slice(0, 120),
      });
    } catch { /* */ }
    return handleProviderError(res, err);
  }
});

// ─── GET /api/calls/:id/state ─────────────────────────────────────────────
callsRouter.get('/:id/state', async (req, res) => {
  const ctx = await loadSessionWithMembership(req, res, (req as unknown as ReqWithConfig).serverConfig, req.params.id, 'read');
  if (!ctx) return;
  try {
    let providerState = null;
    if (ctx.session.provider_room_id) {
      try {
        const provider = resolveCallProvider(ctx.session.provider);
        providerState = await provider.getRoomState((req as unknown as ReqWithConfig).serverConfig, ctx.session.provider_room_id);
      } catch {
        providerState = null;
      }
    }
    const { data: participants } = await ctx.sb
      .from('call_participants').select('*').eq('call_session_id', ctx.session.id);
    // `server_time`: a panel that comes back to the call counts from `connected_at` on its own clock.
    res.json({ session: callRowForClient(ctx.session), participants: participants ?? [], provider_state: providerState, server_time: new Date().toISOString() });
  } catch (err) {
    return handleProviderError(res, err);
  }
});

// ─── POST /api/calls/:id/recording/start ──────────────────────────────────
callsRouter.post('/:id/recording/start', async (req, res) => {
  const ctx = await loadSessionWithMembership(req, res, (req as unknown as ReqWithConfig).serverConfig, req.params.id);
  if (!ctx) return;
  if (!(await mayTakeCallAction(
    res, (req as unknown as ReqWithConfig).serverConfig, ctx.session.workspace_id, ctx, 'can_record_calls',
  ))) return;
  if (refuseFinishedCall(res, ctx.session)) return;
  // One recording at a time: asked again, the start answers with the one
  // there is (and no limit is counted for it).
  if (isRecordingRunning(ctx.session.recording_state) || ctx.session.recording_state === 'finalizing') {
    return answerRecordingStartRefused(res, new RecordingStartRefused(
      ctx.session.recording_state, recordingIdOf(ctx.session.metadata),
    ));
  }
  let claimed = false;
  try {
    // Phase: Call Route Enforcement Expansion — strict deny-on-create.
    // Recording start is a pure new-action boundary; recording stop and
    // session read/cancel/end remain ungated so any in-flight recording
    // can still be finalized after a plan downgrade. Composes
    // voice_video ∧ call_recording ∧ runtime.recording_enabled via the
    // canonical composer.
    const eff = await loadEffectiveCallEntitlements(
      (req as unknown as ReqWithConfig).serverConfig,
      ctx.session.workspace_id,
    );
    if (!eff.recording_enabled) {
      if (eff.unreadable) return res.status(503).json(CALL_PLAN_UNREADABLE_BODY);
      // The plan has recording but a Voice & Video switch is off: nothing to
      // upgrade, recording is off here (as the call center's route says it).
      if (eff.plan.voice_video && eff.plan.call_recording) {
        return res.status(409).json({ error: 'recording_disabled' });
      }
      return res.status(403).json({
        error: 'plan_forbidden',
        capability: 'call_recording',
        upgrade_required: true,
      });
    }
    // Numeric ceilings — count + storage. Lifetime occupancy semantics;
    // -1 = unlimited. Enforced before any provider call.
    {
      const { checkEntitlementFromDB } = await import('../middleware/featureGating.js');
      const { resolveUsage } = await import('../services/billing/usageResolvers.js');
      const { isUnreadableEntitlementReason } = await import('../services/billing/entitlementParse.js');
      // A ceiling or a count that could not be read is not "no limit": try again.
      const unreadable = (error: 'entitlement_status_unavailable' | 'usage_status_unavailable') =>
        res.status(503).json({ error, retryable: true });
      const cfg = (req as unknown as ReqWithConfig).serverConfig;
      const wsId = ctx.session.workspace_id;
      try {
        const countEnt = await checkEntitlementFromDB(cfg.supabaseUrl, cfg.supabaseServiceRoleKey, wsId, 'max_call_recordings');
        if (isUnreadableEntitlementReason(countEnt.reason)) return unreadable('entitlement_status_unavailable');
        if (countEnt.limit !== undefined && countEnt.limit !== -1) {
          const u = await resolveUsage(cfg, wsId, 'max_call_recordings');
          if (!u.supported) return unreadable('usage_status_unavailable');
          if (u.value >= countEnt.limit) {
            return res.status(403).json({ error: 'recording_count_limit_reached', limit: countEnt.limit, used: u.value, upgrade_required: true });
          }
        }
        const sizeEnt = await checkEntitlementFromDB(cfg.supabaseUrl, cfg.supabaseServiceRoleKey, wsId, 'max_call_recording_storage_mb');
        if (isUnreadableEntitlementReason(sizeEnt.reason)) return unreadable('entitlement_status_unavailable');
        if (sizeEnt.limit !== undefined && sizeEnt.limit !== -1) {
          const u = await resolveUsage(cfg, wsId, 'max_call_recording_storage_mb');
          if (!u.supported) return unreadable('usage_status_unavailable');
          if (u.value >= sizeEnt.limit) {
            return res.status(403).json({ error: 'recording_storage_limit_reached', limit_mb: sizeEnt.limit, used_mb: u.value, upgrade_required: true });
          }
        }
      } catch {
        return unreadable('entitlement_status_unavailable');
      }
    }
    const overrides = await loadWorkspaceCallOverrides((req as unknown as ReqWithConfig).serverConfig, ctx.session.workspace_id);
    if (!overrides.allow_recording) {
      return res.status(409).json({ error: 'recording_disabled_for_workspace' });
    }
    if (!ctx.session.provider_room_id) return res.status(409).json({ error: 'room_not_ready' });
    const provider = resolveCallProvider(ctx.session.provider);
    if (!provider.supportsRecording()) {
      return res.status(409).json({ error: 'provider_no_recording' });
    }
    const cp = await loadCallControlPlane((req as unknown as ReqWithConfig).serverConfig);
    // Fourth corrective pass, P0: for a real (LiveKit) provider this
    // persistence runs INSIDE startRecording() via `onStarted`, while it
    // still holds its workspace write lease — never after the call
    // returns, which would leave a window where Egress is running but
    // nothing in the DB records it yet. `persisted` guards against a
    // redundant second write for that case while still covering a
    // provider (jitsi/agora stubs) that ignores `onStarted` entirely and
    // needs the fallback below. recording_id is persisted on
    // call_sessions.metadata (not only logged to call_events, which —
    // unlike call_sessions — is hosted-only and absent on self-host) so
    // it's reliably resolvable later from a single, chain-agnostic
    // source — mirrors the shape server/services/callCenter/
    // recordingControl.ts's patchRecordingMeta() already uses for Call
    // Center recordings.
    let persisted = false;
    const persistRecordingStart = async (h: { recordingId: string }) => {
      // Sixth corrective pass, P0: real Supabase/PostgREST resolves a
      // failed UPDATE as `{ data, error }`, not a thrown exception. This
      // write is the durable record startRecording()'s double-failure
      // compensation logic depends on — `persisted=true` must only be
      // set once the write is CONFIRMED, never merely attempted, or the
      // provider believes durable persistence succeeded (skipping its own
      // compensating stop / lease-held-open path) when in fact nothing
      // was ever recorded. mustDb throws on `.error`, so a failure here
      // propagates to startRecording()'s onStarted catch block exactly
      // like a thrown exception always has.
      await mustDb(
        await ctx.sb.from('call_sessions').update({
          recording_enabled: true,
          recording_state: 'recording',
          metadata: { ...(ctx.session.metadata || {}), recording: { recording_id: h.recordingId } },
        }).eq('id', ctx.session.id),
        'call_sessions.update:persistRecordingStart',
      );
      persisted = true;
    };
    // Fifth corrective pass, P0: durable phase-1 intent, written BEFORE
    // the provider is ever asked to start — see startRecording()'s own
    // doc comment for why onStarted's compensation alone isn't enough
    // (a double failure there leaves the write lease deliberately held
    // open; this marker is what lets workspaceDeletion/worker.ts
    // discover and reconcile the Egress via LiveKit's own ListEgress even
    // with no recording_id ever recorded). 'pending' is an existing,
    // already-non-terminal recording_state — no new enum value needed.
    const handle = await provider.startRecording((req as unknown as ReqWithConfig).serverConfig, ctx.session.provider_room_id, {
      recordingType: cp.recording_default_type,
      workspaceId: ctx.session.workspace_id,
      callSessionId: ctx.session.id,
      onStarting: async () => {
        // Sixth corrective pass, P0: this is the durable phase-1 marker
        // the whole unknown-Egress reconciliation design (fifth pass)
        // depends existing BEFORE StartRoomCompositeEgress is ever
        // called. mustDb throws on a resolved `{error}` — livekitProvider.ts's
        // startRecording() awaits onStarting() sequentially before
        // issuing the Twirp call, so a thrown error here means Egress is
        // never started with no durable intent on record. It is also the
        // claim: of two starts at once, one goes on to the provider.
        await claimRecordingStart(ctx.sb, ctx.session.id, (row) => endStaleShare((req as unknown as ReqWithConfig).serverConfig, row));
        claimed = true;
      },
      onStarted: persistRecordingStart,
    });
    if (!persisted) await persistRecordingStart(handle);
    await recordEvent(ctx.sb, ctx.session.id, 'recording_start', 'operator', ctx.userId, { recording_id: handle.recordingId });
    emitCallMetric((req as unknown as ReqWithConfig).serverConfig, {
      metric: 'call.recording.start.success',
      workspaceId: ctx.session.workspace_id,
      provider: ctx.session.provider,
      callId: ctx.session.id,
    });
    res.json({ recording_id: handle.recordingId, status: handle.status });
  } catch (err) {
    if (err instanceof RecordingStartRefused) return answerRecordingStartRefused(res, err);
    // Fifth corrective pass: onStarting's 'pending' marker (above) must
    // never be left stuck if startRecording() throws before onStarted
    // ever runs (e.g. egress disabled, storage misconfigured) — clean it
    // up here so a future quiesceLiveKitEgress() reconciliation pass
    // isn't spent discovering a recording that in fact never started.
    // EXCEPT when the provider itself says reconciliation is still
    // needed (needsReconciliation — the double-failure case where Egress
    // may still be running): clearing the marker there would hide a
    // genuinely unresolved recording from quiesceLiveKitEgress()'s
    // provider-side discovery. Best-effort either way: this is cleanup,
    // not the write barrier itself. Only this start's own claim is given
    // back: a start that failed before it never touches the state.
    if (claimed && !(err instanceof CallProviderNotReadyError && err.needsReconciliation)) {
      try {
        // From the claim's own state only: LiveKit's event may have said by
        // now that it records, and then only the answer was lost.
        await ctx.sb.from('call_sessions').update({ recording_state: 'failed' }).eq('id', ctx.session.id)
          .eq('recording_state', 'pending');
      } catch { /* */ }
    }
    try {
      emitCallMetric((req as unknown as ReqWithConfig).serverConfig, {
        metric: 'call.recording.start.failure',
        workspaceId: ctx.session.workspace_id,
        provider: ctx.session.provider,
        callId: ctx.session.id,
        reason: String(err?.message || 'unknown').slice(0, 120),
      });
    } catch { /* */ }
    return handleProviderError(res, err);
  }
});

/** A start that found a recording already there: 200 with that one while it runs, 409 while it is being saved. A call that shows a screen starts none. */
function answerRecordingStartRefused(res: Response, refused: RecordingStartRefused) {
  if (isRecordingRunning(refused.state)) {
    return res.json({ recording_id: refused.recordingId, status: refused.state, idempotent: true });
  }
  return res.status(409).json({ error: refused.state === SCREEN_SHARE_ACTIVE ? SCREEN_SHARE_ACTIVE : 'recording_finalizing' });
}

/** Whether `recordingId` is a recording of this call: the one its start stored, or one of its call_recordings rows. */
async function isRecordingOfCall(
  sb: ReturnType<typeof getServiceClient>,
  session: { id: string; metadata?: Record<string, unknown> | null },
  recordingId: string,
): Promise<boolean> {
  if (recordingIdOf(session.metadata) === recordingId) return true;
  const { data } = await sb
    .from('call_recordings')
    .select('id')
    .eq('call_session_id', session.id)
    .eq('provider_recording_id', recordingId)
    .maybeSingle();
  return !!data;
}

// ─── POST /api/calls/:id/recording/stop ───────────────────────────────────
const stopSchema = z.object({ recording_id: z.string().min(1) });
callsRouter.post('/:id/recording/stop', async (req, res) => {
  const ctx = await loadSessionWithMembership(req, res, (req as unknown as ReqWithConfig).serverConfig, req.params.id);
  if (!ctx) return;
  if (!(await mayTakeCallAction(
    res, (req as unknown as ReqWithConfig).serverConfig, ctx.session.workspace_id, ctx, 'can_record_calls',
  ))) return;
  try {
    const body = stopSchema.parse(req.body);
    // Only this call's recording (audit 2026-11-04, calls-10): the provider's
    // stop takes any egress id, so the id must be one this call recorded.
    if (!(await isRecordingOfCall(ctx.sb, ctx.session, body.recording_id))) {
      return res.status(404).json({ error: 'recording_not_found' });
    }
    const provider = resolveCallProvider(ctx.session.provider);
    const handle = await provider.stopRecording((req as unknown as ReqWithConfig).serverConfig, body.recording_id);
    // The call's own state follows its current recording: being saved from
    // here on, unless its end was told already (LiveKit's webhook) or the
    // provider has no such recording any more.
    const current = recordingIdOf(ctx.session.metadata);
    if (!current || current === body.recording_id) {
      await ctx.sb.from('call_sessions')
        .update({ recording_state: handle.status === 'available' ? 'available' : 'finalizing' })
        .eq('id', ctx.session.id)
        .in('recording_state', [...RECORDING_RUNNING_STATES]);
    }
    await recordEvent(ctx.sb, ctx.session.id, 'recording_stop', 'operator', ctx.userId, { recording_id: body.recording_id });
    emitCallMetric((req as unknown as ReqWithConfig).serverConfig, {
      metric: 'call.recording.stop.success',
      workspaceId: ctx.session.workspace_id,
      provider: ctx.session.provider,
      callId: ctx.session.id,
    });
    res.json({ recording_id: handle.recordingId, status: handle.status });
  } catch (err) {
    if (err instanceof z.ZodError) return handleProviderError(res, err);
    try {
      emitCallMetric((req as unknown as ReqWithConfig).serverConfig, {
        metric: 'call.recording.stop.failure',
        workspaceId: ctx.session.workspace_id,
        provider: ctx.session.provider,
        callId: ctx.session.id,
        reason: String(err?.message || 'unknown').slice(0, 120),
      });
    } catch { /* */ }
    return handleProviderError(res, err);
  }
});

// ─── A screen shown in the call, of the chat and of the call center ───────
mountScreenShare(callsRouter, '/:id/screen-share', [], async (req, res, action) => {
  const config = (req as unknown as ReqWithConfig).serverConfig;
  const ctx = await loadSessionWithMembership(req, res, config, routeParam(req.params.id) ?? '', action === 'read' ? 'read' : 'operate');
  return ctx && { config, call: ctx.session, who: { side: 'operator', userId: ctx.userId } };
});

// ─── GET /api/calls/diagnostics ───────────────────────────────────────────
//
// Pass 1 — operator/admin readable end-to-end diagnostics for the call
// stack. Returns:
//   - selected provider order (workspace-scoped if workspace_id is given,
//     else global control-plane order)
//   - real LiveKit readiness from the cached probe (getLiveKitReadinessState)
//   - normalized rtc_url / ws_url
//   - turn presence + count (NEVER returns the credential)
//   - ice_policy
//   - livekitSdkUrl (manifest entry) + manifest source/version
//   - last LiveKit probe latency + error code (if any)
//
// Auth model: requires a valid Supabase user JWT. If `workspace_id` is
// passed via query string, we additionally enforce membership so a
// workspace-scoped diagnostic can't leak another workspace's provider
// override. Without `workspace_id` the response only reflects the global
// control plane state.
//
// Secrets are NEVER included. We only expose presence flags.
callsRouter.get('/diagnostics', async (req, res) => {
  const config: ServerConfig = (req as ReqWithConfig).serverConfig;
  const sb = getServiceClient(config);

  // Verify the caller is at least a signed-in user.
  const userId = await requireSessionUser(req, res);
  if (!userId) return;

  const workspaceId = (req.query.workspace_id as string | undefined)?.trim() || null;
  if (workspaceId) {
    const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
    if (!auth) return;
  }

  // Selected provider order — global if no workspace, else workspace-scoped.
  const cp = await loadCallControlPlane(config);
  let providerOrder: string[] = [];
  let selectedProvider: string | null = null;
  if (workspaceId) {
    providerOrder = await resolveCallProviderOrder(config, workspaceId);
    selectedProvider = providerOrder[0] || null;
  } else {
    providerOrder = [cp.primary_provider];
    if (
      cp.fallback_policy === 'lenient' &&
      cp.secondary_provider !== 'disabled' &&
      !providerOrder.includes(cp.secondary_provider)
    ) {
      providerOrder.push(cp.secondary_provider);
    }
    providerOrder = providerOrder.filter((p) => p !== 'disabled');
    selectedProvider = providerOrder[0] || null;
  }

  // Network bundle (URLs from resolver) — strictly normalized for the
  // client. Never include credentials.
  const network = await getCallNetworkBundle(config);
  const wsNormalized = normalizeClientWsUrl(network.ws_url);

  // LiveKit real readiness — uses 30s cache so polling is cheap.
  let livekitReadiness: LiveKitReadinessState | null = null;
  let livekitConfigured = false;
  // Hoisted beside `livekitConfigured` rather than read again further down:
  // the config is only in scope inside this try, and a load that throws has
  // to mean "no relay" the same way it means "not configured".
  let livekitOwnRelay = false;
  try {
    const lk = await loadLiveKitConfig(config);
    livekitConfigured = isMinimallyConfigured(lk);
    livekitOwnRelay = providesOwnRelay(lk);
  } catch {
    livekitConfigured = false;
    livekitOwnRelay = false;
  }
  try {
    livekitReadiness = await getLiveKitReadinessState(config);
  } catch (err: unknown) {
    livekitReadiness = {
      ready: false,
      configured: livekitConfigured,
      rtcUrl: null,
      lastProbeAt: null,
      latencyMs: null,
      errorCode: 'probe_failed',
      errorMessage: errMessage(err) || 'Probe failed',
    };
  }

  // Manifest + SDK URL.
  const manifest = getManifestDiagnostics();
  const sdkAssetName = manifest.livekitSdk;
  const sdkUrlMissing = !sdkAssetName;

  // Aggregate config status without leaking secrets.
  const turnUrlsCount = network.turn?.urls?.length || 0;
  // Same rule as the token endpoint: LiveKit's own TURN is a relay, even
  // though this app supplies none — it mints its credentials over the
  // signalling connection instead.
  const sfuRelay = selectedProvider === 'livekit' && livekitOwnRelay;
  const turnMissing = turnUrlsCount === 0 && !sfuRelay;

  // Surface canonical error codes the caller may want to react to.
  const errors: string[] = [];
  if (!cp.enabled) errors.push('calls_disabled');
  if (selectedProvider === 'livekit' && !livekitReadiness?.ready) {
    errors.push(CALL_ERROR_CODES.PROVIDER_NOT_READY);
  }
  if (turnMissing) errors.push(CALL_ERROR_CODES.TURN_MISSING);
  if (sdkUrlMissing) errors.push(CALL_ERROR_CODES.SDK_URL_MISSING);

  return res.json({
    workspace_id: workspaceId,
    control_plane: {
      enabled: cp.enabled,
      primary_provider: cp.primary_provider,
      secondary_provider: cp.secondary_provider,
      fallback_policy: cp.fallback_policy,
    },
    selected_provider: selectedProvider,
    provider_order: providerOrder,
    rtc_url: network.rtc_url,
    ws_url_raw: network.ws_url,
    ws_url_normalized: wsNormalized,
    ice_policy: network.ice_policy,
    region: network.region,
    turn: {
      urls_count: turnUrlsCount,
      // This app's own TURN, which is what `urls_count` counts. Reporting
      // the SFU's relay here instead would read as "present" beside a count
      // of zero and explain nothing.
      present: turnUrlsCount > 0,
      /** The SFU relays for itself; no TURN of ours is needed or wanted. */
      sfu_relay: sfuRelay,
      static_secret_present: !!network.turn?.static_secret_present,
      credential_type: network.turn?.credential_type ?? 'password',
    },
    livekit: {
      configured: livekitConfigured,
      ready: !!livekitReadiness?.ready,
      rtc_url: livekitReadiness?.rtcUrl ?? null,
      last_probe_at: livekitReadiness?.lastProbeAt
        ? new Date(livekitReadiness.lastProbeAt).toISOString()
        : null,
      latency_ms: livekitReadiness?.latencyMs ?? null,
      error_code: livekitReadiness?.errorCode ?? null,
      error_message: livekitReadiness?.errorMessage ?? null,
    },
    sdk: {
      livekit_sdk_url: sdkAssetName,
      manifest_source: manifest.source,
      manifest_loader_version: manifest.loaderVersion,
      manifest_is_fallback: manifest.isFallback,
      manifest_remote_status: manifest.remoteStatus,
    },
    errors,
  });
});