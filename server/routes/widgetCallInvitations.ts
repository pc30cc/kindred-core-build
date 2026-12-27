/**
 * Phase 9 — Widget-side Call Invitation routes.
 *
 * Mounted under /api/widget/call-invitations. Inherits widget CORS from the
 * parent router and enforces its own widget token + origin.
 *
 *   POST /:id/join     visitor accepts a pending invitation. Mints a real
 *                      call_session via the existing provider stack and
 *                      returns the LiveKit token + TURN bundle so the widget
 *                      runtime-call module can connect immediately.
 *   POST /:id/decline  visitor declines a pending invitation; flips status
 *                      and patches the system card.
 *   GET, POST /:id/screen-share, POST /:id/screen-share/stop
 *                      a screen shown in the invitation's call
 *                      (callScreenShare.ts).
 *
 * Strict rules:
 *   - Workspace + conversation ownership are verified via the existing
 *     widget security helpers. We never trust workspace_id from the body.
 *   - Tokens are minted via the existing provider resolver — there is NO
 *     second media path here.
 */
import { Router, Request, Response } from 'express';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { routeParam } from '../lib/routeParams.js';
import { resolveConversationSessionId } from '../services/visitors/networkProfile.js';
import {
  enforceWidgetToken,
  enforceOrigin,
  resolveWorkspaceId,
  verifyConversationOwnership,
  widgetRateLimit,
} from '../services/widget/security.js';
import {
  validateInvitationForJoin,
  declineInvitation,
  markInvitationJoined,
  releaseInvitationJoin,
  getInvitationById,
} from '../services/calls/invitations.js';
import {
  resolveEffectiveCallProvider,
  resolveCallProvider,
} from '../services/calls/providerResolver.js';
import { buildTokenNetworkBundle } from '../services/calls/participantToken.js';
import { loadLiveKitConfig, providesOwnRelay } from '../services/calls/livekitConfig.js';
import { CallProviderNotReadyError } from '../services/calls/providers/types.js';
import {
  loadCallControlPlane,
  loadWorkspaceCallOverrides,
} from '../services/calls/controlPlane.js';
import {
  CALL_ERROR_CODES,
  CALL_ERROR_HTTP_STATUS,
  callErrorBody,
  callErrorFromUnknown,
} from '../services/calls/errorCodes.js';
import { endCallSession } from '../services/calls/endSession.js';
import { mustDb } from '../utils/mustDb.js';
import {
  checkPlanConcurrencyCeiling,
  insertCallSessionWithinCeiling,
  planConcurrencyLimitReached,
  type PlanConcurrencyDecision,
} from '../services/calls/concurrencyLimit.js';
import { readVisitorCookie } from '../services/widget/visitorIdentity.js';
import { readShareCall, shareForToken, type ShareCall } from '../services/calls/screenShare.js';
import { mountScreenShare } from './callScreenShare.js';

/**
 * The plan refuses one more call (max_concurrent_calls, or a plan without
 * it): the widget's "calls are not available" answer, with what was hit and,
 * the caller being a visitor, not the plan's numbers.
 */
function planLimitBody(decision: PlanConcurrencyDecision) {
  return callErrorBody(
    CALL_ERROR_CODES.PROVIDER_NOT_READY,
    decision.reason === 'plan_limit_reached'
      ? 'The plan\'s concurrent call limit is reached.'
      : 'Calls are not available on this plan right now.',
    { details: { kind: decision.reason } },
  );
}

export const widgetCallInvitationsRouter = Router();

// Sub-router needs its own token + origin enforcement — the parent applies
// enforceWidgetToken/enforceOrigin globally only AFTER sub-routers are
// mounted, same pattern as widgetIdentityRouter.
widgetCallInvitationsRouter.use(enforceWidgetToken);
widgetCallInvitationsRouter.use(enforceOrigin);

async function loadOwnedInvitation(
  config: ServerConfig,
  req: Request,
  res: Response,
  /** Say a refusal in `code` too: on a 403 without one the widget renews its session and asks again. */
  coded = false,
): Promise<{ invitationId: string; workspaceId: string; callId: string | null } | null> {
  const refusal = (message: string) => ({
    ...callErrorBody(CALL_ERROR_CODES.INVITATION_ACCESS_DENIED, message),
    ...(coded ? { code: CALL_ERROR_CODES.INVITATION_ACCESS_DENIED } : {}),
  });
  const invitationId = routeParam(req.params.id);
  if (!invitationId) {
    res.status(400).json({ error: 'invalid_invitation_id' });
    return null;
  }
  // A GET has no body: it names the workspace in its address.
  const workspaceId = resolveWorkspaceId(req, res, req.body?.workspace_id ?? req.query.workspace_id);
  if (res.headersSent) return null;
  if (!workspaceId) {
    res.status(400).json({ error: 'workspace_id required' });
    return null;
  }

  const inv = await getInvitationById(config, invitationId);
  if (!inv) {
    res.status(404).json(refusal('Invitation not found.'));
    return null;
  }
  if (inv.workspace_id !== workspaceId) {
    res.status(CALL_ERROR_HTTP_STATUS.invitation_access_denied).json(refusal('Invitation does not belong to this workspace.'));
    return null;
  }

  // Visitor must own the conversation the invitation belongs to, proved by
  // the signed visitor only (the dvsid cookie or the visitor credential
  // header the widget sends): a visitor_id or session_id in the body is
  // anyone's to write, so it proves nothing (audit 2026-11-04, widgetapi-4).
  const signedVisitorId = readVisitorCookie(req, workspaceId)?.v ?? null;
  const ownership = signedVisitorId
    ? await verifyConversationOwnership(
      config,
      inv.conversation_id,
      workspaceId,
      signedVisitorId,
      null,
      req,
    )
    : { valid: false };
  if (!ownership.valid) {
    res.status(CALL_ERROR_HTTP_STATUS.invitation_access_denied).json(refusal('Visitor does not own this conversation.'));
    return null;
  }

  return { invitationId, workspaceId, callId: inv.call_session_id ?? null };
}

// ─── POST /:id/decline ──────────────────────────────────────────────────
widgetCallInvitationsRouter.post(
  '/:id/decline',
  widgetRateLimit('default'),
  async (req: Request, res: Response) => {
    const config = (req as Request & { serverConfig: ServerConfig }).serverConfig;
    const owned = await loadOwnedInvitation(config, req, res);
    if (!owned) return;

    const result = await declineInvitation(config, owned.invitationId);
    if (!result.ok) {
      return res.status(409).json({ error: result.reason || 'decline_failed' });
    }
    // As the visitor's card shows it: the row also says whose invitation it is.
    const inv = result.invitation;
    return res.json({
      invitation: inv ? { id: inv.id, status: inv.status, channel: inv.channel, expires_at: inv.expires_at } : undefined,
      status: inv?.status,
    });
  },
);

// ─── POST /:id/end ──────────────────────────────────────────────────────
//
// Pass A — Visitor-side end-call endpoint. Looks up the active call_session
// associated with the invitation, verifies the visitor owns the conversation
// (already done by loadOwnedInvitation), and delegates to the same
// idempotent endCallSession helper used by the operator. Realtime fan-out
// is performed inside the helper so the operator inbox immediately
// surfaces a 'call:ended' event with reason='visitor_ended'.
widgetCallInvitationsRouter.post(
  '/:id/end',
  widgetRateLimit('default'),
  async (req: Request, res: Response) => {
    const config = (req as Request & { serverConfig: ServerConfig }).serverConfig;
    const owned = await loadOwnedInvitation(config, req, res);
    if (!owned) return;
    // Resolve the call_session_id linked to this invitation.
    const inv = await getInvitationById(config, owned.invitationId);
    if (!inv) return res.status(404).json({ error: 'invitation_not_found' });
    if (!inv.call_session_id) {
      // Visitor never actually joined a session — nothing to end on the
      // call_sessions table. Treat as success so client UI returns to chat.
      return res.json({ ok: true, was_active: false });
    }
    const summary = await endCallSession(config, {
      callId: inv.call_session_id,
      reason: 'visitor_ended',
      endedBy: 'visitor',
      endedByUserId: null,
    });
    if (!summary.ok) return res.status(404).json({ error: 'not_found' });
    return res.json({ ok: true, ...summary });
  },
);

// ─── POST /:id/join ─────────────────────────────────────────────────────
//
// Validates that the invitation is still pending + not expired, then mints
// the actual call_session via the existing provider stack and returns the
// LiveKit bundle the widget runtime-call module needs to connect.
widgetCallInvitationsRouter.post(
  '/:id/join',
  widgetRateLimit('default'),
  async (req: Request, res: Response) => {
    const config = (req as Request & { serverConfig: ServerConfig }).serverConfig;
    const owned = await loadOwnedInvitation(config, req, res);
    if (!owned) return;

    // Validate invitation lifecycle (also flips to 'expired' if past TTL).
    const v = await validateInvitationForJoin(config, owned.invitationId);
    if (!v.ok) {
      const reason = (v as { ok: false; reason: string }).reason;
      if (reason === 'expired') {
        return res.status(CALL_ERROR_HTTP_STATUS.invitation_expired).json(
          callErrorBody(
            CALL_ERROR_CODES.INVITATION_EXPIRED,
            'Invitation has expired.',
          ),
        );
      }
      if (reason === 'already_joined') {
        return res.status(CALL_ERROR_HTTP_STATUS.invitation_already_joined).json(
          callErrorBody(
            CALL_ERROR_CODES.INVITATION_ALREADY_JOINED,
            'Invitation has already been joined.',
          ),
        );
      }
      // cancelled / declined / not_found / unknown — treat as access denied
      // so the widget always shows the same "this invitation is no longer
      // valid" UI without leaking lifecycle internals.
      return res.status(CALL_ERROR_HTTP_STATUS.invitation_access_denied).json(
        callErrorBody(
          CALL_ERROR_CODES.INVITATION_ACCESS_DENIED,
          'Invitation is no longer valid: ' + reason,
          { details: { reason } },
        ),
      );
    }
    const invitation = v.invitation;

    // Verify calls are enabled for this workspace + channel.
    try {
      const cp = await loadCallControlPlane(config);
      if (!cp.enabled) {
        return res.status(CALL_ERROR_HTTP_STATUS.provider_not_ready).json(
          callErrorBody(
            CALL_ERROR_CODES.PROVIDER_NOT_READY,
            'Voice/Video calls are disabled.',
          ),
        );
      }
      const overrides = await loadWorkspaceCallOverrides(config, invitation.workspace_id);
      if (invitation.channel === 'video' && !overrides.allow_video) {
        return res.status(CALL_ERROR_HTTP_STATUS.provider_not_ready).json(
          callErrorBody(
            CALL_ERROR_CODES.PROVIDER_NOT_READY,
            'Video calls are disabled for this workspace.',
            { details: { kind: 'video_disabled_for_workspace' } },
          ),
        );
      }
      if (invitation.channel === 'audio' && !overrides.allow_voice) {
        return res.status(CALL_ERROR_HTTP_STATUS.provider_not_ready).json(
          callErrorBody(
            CALL_ERROR_CODES.PROVIDER_NOT_READY,
            'Voice calls are disabled for this workspace.',
            { details: { kind: 'voice_disabled_for_workspace' } },
          ),
        );
      }

      // The plan's max_concurrent_calls, as every way of starting a call
      // checks it (calls.ts, callWidget.ts, team calls): first here, for a
      // clear answer, then again under the workspace's lock when the row is
      // written (migration 302, call_session_create).
      const conc = await checkPlanConcurrencyCeiling(config, invitation.workspace_id);
      if (!conc.allowed) return res.status(CALL_ERROR_HTTP_STATUS.provider_not_ready).json(planLimitBody(conc));

      // Resolve the configured call provider for this workspace.
      const { id: providerId, provider } = await resolveEffectiveCallProvider(
        config,
        invitation.workspace_id,
      );

      const sb = getServiceClient(config);
      // Canonical visitor-session link for an operator-initiated call: the
      // invitation already carries the conversation's session; fall back to
      // the shared conversation→session resolver for legacy invitations.
      const visitorSessionId =
        invitation.visitor_session_id ??
        (await resolveConversationSessionId(
          config,
          invitation.workspace_id,
          invitation.conversation_id,
        ));
      // Insert the call_session within the plan's concurrency, under the
      // workspace's lock (migration 302). Provider remains the resolved one.
      const created = await insertCallSessionWithinCeiling(sb, {
        workspace_id: invitation.workspace_id,
        provider: providerId,
        call_type: invitation.channel,
        context_type: 'conversation',
        context_id: invitation.conversation_id,
        visitor_session_id: visitorSessionId,
        state: 'connecting',
        initiated_by: invitation.created_by_user_id,
        initiated_by_type: 'operator',
        recording_enabled: false,
        recording_state: 'disabled',
        metadata: { invitation_id: invitation.id },
        started_at: new Date().toISOString(),
      }, conc.limit);
      if (created.verdict === 'limit_reached') {
        return res.status(CALL_ERROR_HTTP_STATUS.provider_not_ready).json(
          planLimitBody(planConcurrencyLimitReached(conc, created)),
        );
      }
      const inserted = created.verdict === 'created' ? created.call : null;
      if (!inserted) {
        console.warn('[widget-invitations/join] insert call_session failed:', created.verdict === 'error' ? created.message : 'no_row');
        return res.status(CALL_ERROR_HTTP_STATUS.room_create_failed).json(
          callErrorBody(
            CALL_ERROR_CODES.ROOM_CREATE_FAILED,
            'Failed to create call session.',
            { provider: providerId, details: { kind: 'call_session_create_failed' } },
          ),
        );
      }

      // Claim the invitation for this call before anything else is made
      // (audit 2026-11-04, widgetapi-7): a compare-and-set from 'pending', so
      // a double click or a second tab makes one call, and the other gets
      // "already joined" with its own row closed at once (it never counts as
      // a live call). Every later failure gives the invitation back.
      const claim = await markInvitationJoined(config, invitation.id, inserted.id);
      if (!claim.ok) {
        await sb.from('call_sessions')
          .update({ state: 'failed', ended_at: new Date().toISOString(), end_reason: 'failed', ended_by: 'system' })
          .eq('id', inserted.id);
        return res.status(CALL_ERROR_HTTP_STATUS.invitation_already_joined).json(
          callErrorBody(
            CALL_ERROR_CODES.INVITATION_ALREADY_JOINED,
            'Invitation has already been joined.',
          ),
        );
      }
      const giveBack = async () => {
        await sb.from('call_sessions')
          .update({ state: 'failed', ended_at: new Date().toISOString(), end_reason: 'failed', ended_by: 'system' })
          .eq('id', inserted.id)
          .in('state', ['pending', 'ringing', 'connecting', 'active']);
        await releaseInvitationJoin(config, invitation.id, inserted.id);
      };

      // Provision the provider room.
      let room;
      try {
        room = await provider.createRoom(config, {
          workspaceId: invitation.workspace_id,
          callSessionId: inserted.id,
          callType: invitation.channel,
          maxParticipants: cp.max_participants,
          recordingEnabled: false,
        });
        // Stored on the call, or nobody else could join it (the operator's
        // token is for the room the call names).
        await mustDb(
          await sb.from('call_sessions').update({ provider_room_id: room.providerRoomId }).eq('id', inserted.id),
          'call_sessions.update:join.room',
        );
      } catch (roomErr) {
        await giveBack();
        const mapped = callErrorFromUnknown(roomErr, {
          code: CALL_ERROR_CODES.ROOM_CREATE_FAILED,
          message: 'Provider room creation failed.',
          provider: providerId,
        });
        return res.status(mapped.status).json(mapped.body);
      }
      // Resolve visitor identity for token (same shape as /visitor-token).
      let visitorIdentity = 'visitor:' + invitation.conversation_id;
      try {
        if (invitation.visitor_session_id) {
          const { data: vs } = await sb
            .from('visitor_sessions')
            .select('visitor_id')
            .eq('id', invitation.visitor_session_id)
            .maybeSingle();
          const visitorId = (vs as { visitor_id?: string | null } | null)?.visitor_id;
          if (visitorId) visitorIdentity = 'visitor:' + visitorId;
        }
      } catch { /* fall through */ }

      // The call as it is now, for the screen that may be shown in it.
      const joined: ShareCall = {
        id: inserted.id, workspace_id: invitation.workspace_id, provider: providerId, provider_room_id: room.providerRoomId,
        state: 'connecting', recording_state: 'disabled',
      };
      const share = await shareForToken(config, joined, { side: 'visitor' }, req.body?.screen_share);

      // Mint the visitor participant token.
      let minted;
      try {
        minted = await provider.createParticipantToken(config, {
          callSessionId: inserted.id,
          providerRoomId: room.providerRoomId,
          participantId: visitorIdentity,
          participantType: 'visitor',
          displayName: 'Visitor',
          canPublish: true,
          canSubscribe: true,
          canPublishData: true,
          ttlSeconds: 600,
          ...(share ? { attributes: share.attributes } : {}),
        });
      } catch (mintErr) {
        await giveBack();
        const mapped = callErrorFromUnknown(mintErr, {
          code: CALL_ERROR_CODES.TOKEN_MINT_FAILED,
          message: 'Failed to mint participant token.',
          provider: providerId,
        });
        return res.status(mapped.status).json(mapped.body);
      }

      // Network bundle (URLs from resolver) + the relay, through the builder
      // every token route shares: it reads the stored secret (encrypted or
      // not), mints credentials for the whole call rather than this token's
      // ten minutes, and gives a visitor outside the relay's countries
      // `urls: []`, so they keep LiveKit's own TURN instead of losing it to
      // a relay they were not meant to use.
      const { network, turn, withheld } = await buildTokenNetworkBundle(config, inserted.id, 600, req);
      // A visitor the gate kept out of our relay is on LiveKit's own TURN
      // when LiveKit has a TURN domain (as issueParticipantToken reasons), so
      // their `urls: []` is no missing relay and must not be reported as one.
      // With no relay stored at all the warning stays what this route has
      // always answered, so a deployment without one (RESPOK) answers as before.
      const relayMissing =
        turn.urls.length === 0 &&
        !(withheld && providerId === 'livekit' && providesOwnRelay(await loadLiveKitConfig(config)));

      return res.json({
        invitation_id: invitation.id,
        call_id: inserted.id,
        call_type: invitation.channel,
        token: minted.token,
        expires_at: minted.expiresAt,
        ws_url: network.ws_url,
        rtc_url: network.rtc_url,
        turn: { urls: turn.urls, username: turn.username, credential: turn.credential },
        ice_policy: network.ice_policy,
        warnings: [
          ...(relayMissing ? [CALL_ERROR_CODES.TURN_MISSING] : []),
        ],
        ...(share ? { screen_share: await share.view(joined) } : {}),
      });
    } catch (err: unknown) {
      if (err instanceof CallProviderNotReadyError) {
        return res.status(CALL_ERROR_HTTP_STATUS.provider_not_ready).json(
          callErrorBody(
            CALL_ERROR_CODES.PROVIDER_NOT_READY,
            err.message,
            { provider: err.providerId },
          ),
        );
      }
      console.error('[widget-invitations/join] error:', err instanceof Error ? err.message : err);
      return res.status(500).json({ error: 'internal_error' });
    }
  },
);

// ─── A screen shown in the invitation's call ────────────────────────────
mountScreenShare(widgetCallInvitationsRouter, '/:id/screen-share', [widgetRateLimit('default')], async (req, res) => {
  const config = (req as Request & { serverConfig: ServerConfig }).serverConfig;
  const owned = await loadOwnedInvitation(config, req, res, true);
  return owned && { config, call: owned.callId ? await readShareCall(config, owned.callId) : null, who: { side: 'visitor' } };
});
