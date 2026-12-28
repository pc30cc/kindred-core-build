/**
 * Phase 8B - LiveKit webhook ingestion.
 *
 * LiveKit signs each webhook POST with a JWT in the Authorization header
 * (`Authorization: <jwt>`, no "Bearer" prefix per LiveKit spec). The token
 * is signed with the SAME api_secret used elsewhere (HS256). The body is a
 * sha256 hash that is also embedded as the `sha256` claim.
 *
 * We:
 *   1. Verify the JWT signature using livekit_config.api_secret
 *      (or webhook_secret if configured separately).
 *   2. Verify the body sha256 matches the JWT's `sha256` claim.
 *   3. Dedup using livekit_webhook_events (event id + sha).
 *   4. Apply effects to call_sessions / call_participants / call_recordings
 *      / call_events. All updates are idempotent.
 *
 * A colleague call (`entry_source = 'team_call'`, docs/operations/
 * TEAM_CALLS.md) has rules of its own, because its state is the apps' to
 * read and only teamCallLifecycle.ts moves it: `room_started` changes
 * nothing (its room is made while it rings); `participant_joined` makes an
 * answered call `active` once both members are in; `participant_left` after
 * the answer ends it (completed) — a member whose app died is ended here;
 * `room_finished` completes an answered call and never rewrites an ended,
 * missed or cancelled one. A room that starts again, or is joined, after its
 * call is over is closed at once (a kept token must not buy uncounted time).
 * The participants are recorded as for any call.
 *
 * Every other call (chat calls, the call widget's) follows the same rule
 * (audit 2026-11-04, calls-1; services/calls/callStateGuards.ts): a call
 * that is over never comes back. `room_started` makes a live call `active`;
 * for a call that is over (a visitor kept their join token and LiveKit made
 * the room again, `auto_create`) it closes the room and moves nothing, as a
 * `participant_joined` does. `room_finished` ends a live call once, from a
 * live state only, so the billing trigger adds its minutes once, and the
 * operator who held it is released (their active call count follows).
 *
 * A connection LiveKit drops because the same identity joined again
 * (`disconnectReason: DUPLICATE_IDENTITY` — a client's full reconnect after a
 * network change, or an app rejoining with a fresh token) is not that
 * participant leaving: the identity is still in the room, on its new
 * connection. Its `participant_left` is logged and changes nothing — no
 * `left_at`, no released busy-lock, and no colleague call ended under the
 * member who is still in it. Only the screen it showed is shown no more.
 *
 * A screen shown in a call (services/calls/screenShare.ts) follows who is in
 * the room: `participant_joined`, `participant_left`, `egress_started` and a
 * screen's `track_published` and `track_unpublished` are its too
 * (screenShareRoom.ts). Every other track's events change nothing.
 *
 * STRICT:
 *   - This is the ONLY route mounted without standard auth - LiveKit calls
 *     it directly. Membership check is impossible (no user). We rely
 *     entirely on the JWT signature for trust.
 *   - We accept the webhook only when the body sha matches; otherwise 401.
 *   - Replays are silently de-duped (200 OK with `dedup: true`).
 */
import { Router } from 'express';
import express from 'express';
import { createHash } from 'crypto';
import jwt from 'jsonwebtoken';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { loadLiveKitConfig } from '../services/calls/livekitConfig.js';
import { emitCallMetric } from '../services/calls/metrics.js';
import { markInCall, clearInCall, clearInCallOf } from '../services/calls/availability.js';
import {
  RETENTION_PENDING,
  resolveEffectiveRecordingRetentionDays,
  retentionStamp,
} from '../services/recordings/recordingRetention.js';
import { resolveStorageConfig } from '../services/storage/index.js';
import { assertCallRecordingKey, StorageKeyError } from '../services/storage/keys.js';
import { mustDb } from '../utils/mustDb.js';
import { parseParticipantIdentity, resolveParticipantId } from '../services/calls/operatorIdentity.js';
import { livekitRoomName } from '../services/calls/providers/livekitProvider.js';
import { takeOutIfGone } from '../services/calls/memberCalls.js';
import { isScreenSource } from '../services/calls/livekitTwirp.js';
import { RUNNING_EGRESS } from '../services/calls/recordingStart.js';
import { shareAfterRoomEvent } from '../services/calls/screenShareRoom.js';
import { TEAM_CALL_ENTRY_SOURCE } from '../services/calls/teamCall.js';
import {
  closeRoomOfFinishedTeamCall,
  onTeamCallParticipantJoined,
  onTeamCallParticipantLeft,
  onTeamCallRoomFinished,
} from '../services/calls/teamCallLifecycle.js';
import {
  LIVE_CALL_STATES,
  closeQueueEntryOfEndedCall,
  closeRoomOfFinishedCall,
  isTerminalCallState,
  syncAgentActiveCallCount,
} from '../services/calls/callStateGuards.js';

export const livekitWebhookRouter = Router();

/**
 * LiveKit webhook event shape (subset we care about).
 * https://docs.livekit.io/home/server/webhooks/
 */
export interface LiveKitWebhookEvent {
  event: string;
  id?: string;
  createdAt?: number;
  room?: {
    sid?: string;
    name?: string;
    metadata?: string;
    numParticipants?: number;
    creationTime?: number;
  };
  participant?: {
    sid?: string;
    identity?: string;
    name?: string;
    state?: string;
    metadata?: string;
    joinedAt?: number;
    /** What the client said of itself on its token (screenShare.ts); no `track_*` event carries it. */
    attributes?: Record<string, string>;
    /** What the connection may do, as it came in; no `track_*` event carries it either. */
    permission?: { canPublishSources?: Array<string | number> };
    /** Why LiveKit closed the connection (protojson: the enum's name; its number from older encoders). */
    disconnectReason?: string | number;
  };
  egressInfo?: {
    egressId?: string;
    roomName?: string;
    status?: string;
    error?: string;
    /** int64 fields: protojson sends them as strings; `duration` is in nanoseconds. */
    fileResults?: Array<{ filename?: string; size?: number | string; duration?: number | string }>;
  };
  track?: { sid?: string; type?: string; source?: string | number };
}

/** livekit.DisconnectReason DUPLICATE_IDENTITY, by name and by number. */
const DUPLICATE_IDENTITY: ReadonlySet<string | number> = new Set(['DUPLICATE_IDENTITY', 2]);

/** A `participant_left` for a connection the same identity's new one replaced. */
function isReplacedConnection(ev: LiveKitWebhookEvent): boolean {
  const reason = ev.participant?.disconnectReason;
  return reason !== undefined && DUPLICATE_IDENTITY.has(reason);
}

function parseRoomMetadata(raw: string | undefined): {
  workspace_id?: string;
  call_session_id?: string;
} {
  if (!raw) return {};
  try {
    const o = JSON.parse(raw);
    return {
      workspace_id: typeof o?.workspace_id === 'string' ? o.workspace_id : undefined,
      call_session_id: typeof o?.call_session_id === 'string' ? o.call_session_id : undefined,
    };
  } catch {
    return {};
  }
}

/**
 * Fifth corrective pass, P0 #3: real Supabase/PostgREST resolves queries as
 * `{ data, error }` — it does NOT throw on a failed write unless
 * `.throwOnError()` is explicitly used. Every `await sb...` in this file is
 * a thenable PostgREST builder, so an unchecked `await` silently swallows a
 * failed UPDATE/INSERT: applyEvent() would keep going, return
 * `{applied:true}`, and the webhook route would mark the event permanently
 * processed even though (for example) `call_sessions.recording_state` never
 * actually reached a terminal value — recreating the exact
 * deletion-quiescence wedge workspaceDeletion/worker.ts's
 * quiesceLiveKitEgress() depends on that column for. `mustDb` makes a
 * failed PostgREST response behave exactly like a thrown exception: it
 * throws, so the route's existing catch block (which marks the event
 * retryable and returns non-2xx) actually fires.
 */

interface WebhookCall {
  id: string;
  workspace_id: string;
  provider: string;
  entry_source: string | null;
  provider_room_id: string | null;
}

const WEBHOOK_CALL_COLUMNS = 'id, workspace_id, provider, entry_source, provider_room_id';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The room an event is about. Egress events carry no `room`: theirs is `egressInfo.roomName`. */
function eventRoomName(ev: LiveKitWebhookEvent): string | null {
  return ev.room?.name || ev.egressInfo?.roomName || null;
}

/**
 * Whether `roomName` is the call's room: the one stored on it, or, in the
 * moment between the room's creation and that write, the one its ids name.
 */
function isRoomOfCall(call: WebhookCall, roomName: string): boolean {
  return (call.provider_room_id || livekitRoomName(call.workspace_id, call.id)) === roomName;
}

/**
 * The call an event is about: the one whose room the event names. The room's
 * metadata carries the call id (createRoom), which finds the row by its key
 * and before the room is stored on it; a call found that way counts only when
 * the event's room is its own. Else the call is looked up by its stored room.
 *
 * Sixth corrective pass, P0 #3: both lookups previously destructured only
 * `data`, discarding `error` — a transient DB failure on this SELECT was
 * therefore indistinguishable from "no matching row exists". The caller
 * (`applyEvent`) would then return `{applied:false, reason:'session_not_found'}`,
 * a result the webhook route treats as a successfully resolved delivery:
 * the event gets marked processed and 200 is returned, so LiveKit never
 * retries — for an `egress_ended` event this can permanently strand
 * `call_sessions.recording_state` at a non-terminal value. Both lookups now
 * throw on a genuine `{error}` (fail closed, non-2xx, retryable) and only
 * return `null` when the query actually succeeded and found nothing.
 */
async function resolveCallSession(
  config: ServerConfig,
  ev: LiveKitWebhookEvent,
): Promise<WebhookCall | null> {
  const roomName = eventRoomName(ev);
  if (!roomName) return null;
  const sb = getServiceClient(config);
  const meta = parseRoomMetadata(ev.room?.metadata);
  if (meta.call_session_id && UUID.test(meta.call_session_id)) {
    const data = await mustDb(
      await sb
        .from('call_sessions')
        .select(WEBHOOK_CALL_COLUMNS)
        .eq('id', meta.call_session_id)
        .maybeSingle(),
      'call_sessions.select:resolveCallSession.byId',
    ) as WebhookCall | null;
    if (data && isRoomOfCall(data, roomName)) return data;
  }
  return await mustDb(
    await sb
      .from('call_sessions')
      .select(WEBHOOK_CALL_COLUMNS)
      .eq('provider_room_id', roomName)
      .maybeSingle(),
    'call_sessions.select:resolveCallSession.byRoomName',
  ) as WebhookCall | null;
}

/** The call's state and room, read fresh: whether it is over decides what an event may move. */
async function loadCallStateRow(
  config: ServerConfig,
  callId: string,
): Promise<{ state: string | null; provider: string | null; provider_room_id: string | null } | null> {
  const sb = getServiceClient(config);
  return mustDb(
    await sb
      .from('call_sessions')
      .select('state, provider, provider_room_id')
      .eq('id', callId)
      .maybeSingle(),
    'call_sessions.select:loadCallStateRow',
  ) as Promise<{ state: string | null; provider: string | null; provider_room_id: string | null } | null>;
}

/** `call_recordings.metadata.status` of an egress that is over; of one that still writes: RUNNING_EGRESS (recordingStart.ts). */
const FINISHED_EGRESS: ReadonlySet<unknown> = new Set([
  'EGRESS_COMPLETE', 'EGRESS_LIMIT_REACHED', 'EGRESS_FAILED', 'EGRESS_ABORTED', 'rejected',
]);

/**
 * The call_recordings row of an egress of this call, made when it is not there
 * yet: by egress_started, or by the first later event when that one was lost.
 *
 * Sixth corrective pass, P0: the lookup gates whether we INSERT — a swallowed
 * `{error}` would be misread as "no existing row" and risk a duplicate insert
 * (or, worse, silently skip the row that egress_ended needs to update). Fail
 * closed.
 */
async function ensureCallRecording(
  config: ServerConfig,
  session: WebhookCall,
  egId: string,
): Promise<Record<string, unknown>> {
  const sb = getServiceClient(config);
  const existing = await mustDb(
    await sb
      .from('call_recordings')
      .select('id, metadata')
      .eq('call_session_id', session.id)
      .eq('provider_recording_id', egId)
      .maybeSingle(),
    'call_recordings.select:ensureCallRecording',
  );
  if (existing) return (existing.metadata as Record<string, unknown> | null) ?? {};
  // Stamp retention_expires_at at insert time using the workspace's
  // currently-effective recording_retention_days. This locks
  // retention at recording creation — subsequent plan changes do
  // NOT re-stamp existing rows (documented in
  // docs/CALL_RECORDING_RETENTION.md). -1 / unlimited → NULL,
  // which the partial index + janitor query both treat as
  // "never expires". A plan that cannot be read now leaves the
  // row without an expiry, marked for the janitor to stamp.
  const eff = await resolveEffectiveRecordingRetentionDays(config, session.workspace_id);
  // Stamp storage_provider with the workspace's currently-effective
  // selected storage provider (canonical resolveStorageConfig path —
  // same resolver the read/playback/download/archive/janitor flows
  // use). Never hardcode a vendor here: doing so misreports the
  // backing store on multi-provider deployments and prevents
  // accurate provider audits. Legacy rows that pre-date this fix
  // keep their historical tag; read paths route by workspace
  // resolution, not by this column.
  let resolvedProvider = 'local';
  try {
    const sc = await resolveStorageConfig(config, session.workspace_id);
    if (sc?.provider) resolvedProvider = sc.provider;
  } catch {
    // Fall through with 'local' default — never block recording
    // ingest on provider resolution failure.
  }
  const metadata = {
    status: 'recording',
    retention_source: eff?.source ?? RETENTION_PENDING,
    storage_provider_source: 'workspace_effective',
  };
  await mustDb(
    await sb.from('call_recordings').insert({
      call_session_id: session.id,
      workspace_id: session.workspace_id,
      provider: session.provider,
      provider_recording_id: egId,
      recording_type: 'composite',
      storage_provider: resolvedProvider,
      storage_path: '', // populated on egress_ended with file path
      ...retentionStamp(new Date().toISOString(), eff),
      metadata,
    }),
    'call_recordings.insert:ensureCallRecording',
  );
  return metadata;
}

/** Whether another recording of the call is still being made: the call is recorded until the last one is over. */
async function hasOtherRunningRecording(config: ServerConfig, callId: string, egId: string): Promise<boolean> {
  const rows = await mustDb(
    await getServiceClient(config)
      .from('call_recordings')
      .select('provider_recording_id, metadata')
      .eq('call_session_id', callId),
    'call_recordings.select:hasOtherRunningRecording',
  );
  return (rows ?? []).some((r) => r.provider_recording_id !== egId
    && RUNNING_EGRESS.has((r.metadata as { status?: unknown } | null)?.status));
}

/**
 * Apply effects to DB. Each handler is idempotent.
 */
export async function applyEvent(
  config: ServerConfig,
  ev: LiveKitWebhookEvent,
): Promise<{ applied: boolean; reason?: string }> {
  const sb = getServiceClient(config);
  const session = await resolveCallSession(config, ev);
  if (!session) {
    return { applied: false, reason: 'session_not_found' };
  }

  const recordEvent = async (eventType: string, payload: Record<string, unknown> = {}) => {
    await mustDb(
      await sb.from('call_events').insert({
        call_session_id: session.id,
        event_type: 'lk.' + eventType,
        actor_type: 'internal',
        actor_id: null,
        payload: { ...payload, livekit_event_id: ev.id ?? null },
      }),
      `call_events.insert:${eventType}`,
    );
  };

  const teamCall = session.entry_source === TEAM_CALL_ENTRY_SOURCE;

  switch (ev.event) {
    case 'room_started': {
      // A colleague call's room is made while it rings: its start is the
      // answer, which the API records, not the room.
      if (teamCall) {
        await recordEvent('room_started', { sid: ev.room?.sid });
        // A room started again after its call ended is closed (see the
        // lifecycle's closeRoomOfFinishedTeamCall); while it rings it stays.
        await closeRoomOfFinishedTeamCall(config, session.id, ev.room?.name);
        return { applied: true };
      }
      // A call that is over never comes back (calls-1): a visitor keeping
      // their join token makes the room again (`auto_create`), and setting
      // the call `active` then would end it, and bill its minutes, a second
      // time on room_finished. Its room is closed instead.
      const current = await loadCallStateRow(config, session.id);
      if (!current || isTerminalCallState(current.state)) {
        await recordEvent('room_started', { sid: ev.room?.sid, after_end: true });
        await closeRoomOfFinishedCall(config, current, ev.room?.name);
        return { applied: true };
      }
      // The room exists (the operator may be in it); the call itself starts
      // when the visitor joins — participant_joined below, or the visitor's
      // join token — so connected_at is not stamped here.
      const startedIso = new Date(
        (ev.room?.creationTime ?? Math.floor(Date.now() / 1000)) * 1000,
      ).toISOString();
      const patch: Record<string, unknown> = {
        state: 'active',
        started_at: startedIso,
      };
      await mustDb(
        await sb.from('call_sessions').update(patch).eq('id', session.id)
          .in('state', LIVE_CALL_STATES as unknown as string[]),
        'call_sessions.update:room_started',
      );
      await recordEvent('room_started', { sid: ev.room?.sid });
      return { applied: true };
    }
    case 'room_finished': {
      if (teamCall) {
        const move = await onTeamCallRoomFinished(config, session.id);
        await move?.effects;
        await recordEvent('room_finished', { sid: ev.room?.sid });
        return { applied: true };
      }
      const { data: cur } = await sb
        .from('call_sessions')
        .select('started_at, connected_at, assigned_agent_id, entry_source')
        .eq('id', session.id)
        .maybeSingle();
      // The call's time runs from when the visitor was in it (as the
      // console's /end counts it), else from the room's start.
      const anchorIso = cur?.connected_at || cur?.started_at || null;
      const anchor = anchorIso ? new Date(anchorIso).getTime() : null;
      const duration = anchor ? Math.max(0, Math.round((Date.now() - anchor) / 1000)) : null;
      // Ended once, from a live state only: an over call keeps its end (and
      // the billing trigger adds its minutes once, calls-1).
      await mustDb(
        await sb
          .from('call_sessions')
          .update({
            state: 'ended',
            ended_at: new Date().toISOString(),
            ended_by: 'system',
            end_reason: 'system_ended',
            ...(duration !== null ? { duration_seconds: duration } : {}),
          })
          .eq('id', session.id)
          .in('state', LIVE_CALL_STATES as unknown as string[]),
        'call_sessions.update:room_finished',
      );
      await recordEvent('room_finished', { sid: ev.room?.sid });
      await closeQueueEntryOfEndedCall(config, session.workspace_id, session.id);
      // The operator who held it holds it no more (calls-6).
      if (cur?.assigned_agent_id) {
        await syncAgentActiveCallCount(config, session.workspace_id, cur.assigned_agent_id as string);
      }
      // Phase 8D — whoever is still marked as in this call is free.
      void clearInCallOf(config, session.workspace_id, session.id);
      return { applied: true };
    }
    case 'participant_joined': {
      const identity = ev.participant?.identity || '';
      // Best-effort: create/update a call_participants row keyed by identity.
      // Identity format set by livekitProvider: `${type}:${id}`; a member's id
      // is the opaque reference of their user on this call (the user id itself
      // on calls from before that release), resolved back to the user here.
      const ptype = parseParticipantIdentity(identity).type;
      const participantId = await resolveParticipantId(config, sb, {
        callSessionId: session.id, workspaceId: session.workspace_id, identity,
      });
      const memberId = ptype !== 'visitor' ? participantId : null;
      // Upsert pattern: try update first by provider_participant_id.
      const { data: existing } = await sb
        .from('call_participants')
        .select('id')
        .eq('call_session_id', session.id)
        .eq('provider_participant_id', identity)
        .maybeSingle();
      if (existing) {
        await sb
          .from('call_participants')
          .update({ joined_at: new Date().toISOString(), left_at: null, ...(memberId ? { participant_id: memberId } : {}) })
          .eq('id', existing.id);
      } else {
        await sb.from('call_participants').insert({
          call_session_id: session.id,
          participant_type: ptype,
          participant_id: participantId,
          provider_participant_id: identity,
          joined_at: new Date().toISOString(),
        });
      }
      await recordEvent('participant_joined', { identity, ...(memberId ? { user_id: memberId } : {}) });
      // Someone joined the room of a call that is over (a kept token): the
      // room is closed, which puts them out, and nothing of the call moves.
      if (!teamCall) {
        const current = await loadCallStateRow(config, session.id);
        if (current && isTerminalCallState(current.state)) {
          await closeRoomOfFinishedCall(config, current, ev.room?.name);
          return { applied: true };
        }
        // A member who lost their place since their token was made.
        if (await takeOutIfGone(config, { ...session, provider_room_id: eventRoomName(ev) }, identity, memberId)) {
          return { applied: true };
        }
      }
      // The visitor is in the call: it starts now (duration, billable minutes),
      // unless their join token already stamped it. First writer wins.
      if (ptype === 'visitor') {
        await sb.from('call_sessions')
          .update({ connected_at: new Date().toISOString() })
          .eq('id', session.id)
          .is('connected_at', null)
          .in('state', LIVE_CALL_STATES as unknown as string[]);
      }
      // Phase 8D — when an operator actually joins media, lock them as in-call.
      if (ptype === 'operator' && memberId) {
        void markInCall(config, session.workspace_id, memberId, session.id).catch(() => {});
      }
      // A colleague call is active once both of its members are in; a
      // member joining a call that is over is put out with its room.
      if (teamCall) {
        if (await closeRoomOfFinishedTeamCall(config, session.id, ev.room?.name)) {
          return { applied: true };
        }
        const move = await onTeamCallParticipantJoined(config, session.id);
        await move?.effects;
      }
      await shareAfterRoomEvent(config, session.id, ev);
      return { applied: true };
    }
    case 'participant_left': {
      const identity = ev.participant?.identity || '';
      // Of this connection, also when another one of theirs took its place.
      await shareAfterRoomEvent(config, session.id, ev);
      // The identity rejoined: its new connection is in the room (see top).
      if (isReplacedConnection(ev)) {
        await recordEvent('participant_left', {
          identity,
          sid: ev.participant?.sid ?? null,
          disconnect_reason: 'DUPLICATE_IDENTITY',
        });
        return { applied: true };
      }
      const ptype = parseParticipantIdentity(identity).type;
      const memberId = ptype !== 'visitor'
        ? await resolveParticipantId(config, sb, { callSessionId: session.id, workspaceId: session.workspace_id, identity })
        : null;
      await sb
        .from('call_participants')
        .update({ left_at: new Date().toISOString(), ...(memberId ? { participant_id: memberId } : {}) })
        .eq('call_session_id', session.id)
        .eq('provider_participant_id', identity);
      await recordEvent('participant_left', { identity, ...(memberId ? { user_id: memberId } : {}) });
      // Phase 8D — operator left media → release busy lock.
      if (ptype === 'operator' && memberId) {
        void clearInCall(config, session.workspace_id, memberId, session.id).catch(() => {});
      }
      // A member leaving an answered colleague call ends it for both.
      if (teamCall) {
        const move = await onTeamCallParticipantLeft(config, session.id);
        await move?.effects;
      }
      return { applied: true };
    }
    case 'egress_started': {
      const egId = ev.egressInfo?.egressId;
      if (egId) {
        const recording = await ensureCallRecording(config, session, egId);
        // Not over a stop already asked for, nor again for a recording that
        // is over: either way this event only arrived late.
        if (!FINISHED_EGRESS.has(recording.status)) {
          await mustDb(
            await sb.from('call_sessions').update({ recording_state: 'recording' }).eq('id', session.id)
              .neq('recording_state', 'finalizing'),
            'call_sessions.update:egress_started',
          );
          await shareAfterRoomEvent(config, session.id, ev);
        }
      }
      await recordEvent('egress_started', { egress_id: egId });
      return { applied: true };
    }
    case 'egress_ended':
    case 'egress_updated': {
      const egId = ev.egressInfo?.egressId;
      const status = ev.egressInfo?.status || '';
      const fileResult = (ev.egressInfo?.fileResults || [])[0];
      let isComplete = status === 'EGRESS_COMPLETE';
      let isFailed = status === 'EGRESS_FAILED' || status === 'EGRESS_ABORTED';

      // The filename LiveKit reports is untrusted input from the webhook
      // boundary — verify it belongs to THIS workspace/call session before
      // ever writing it to call_recordings.storage_path. A mismatch (wrong
      // prefix, wrong session, traversal, or any other shape) fails closed:
      // the path is never persisted and the recording is marked failed
      // rather than silently trusting whatever the payload claims.
      // See docs/STORAGE_ARCHITECTURE_AUDIT.md §11.
      let rejectedFilename: string | null = null;
      if (fileResult?.filename) {
        try {
          assertCallRecordingKey(session.workspace_id, session.id, fileResult.filename);
        } catch (err) {
          rejectedFilename = err instanceof StorageKeyError ? err.message : 'invalid_filename';
        }
      }
      // LiveKit stopped it at its own duration or size limit: it is over, and
      // what was recorded until then is a recording like any other.
      if (status === 'EGRESS_LIMIT_REACHED') {
        isComplete = !!fileResult?.filename;
        isFailed = !isComplete;
      }

      if (egId) {
        const patch: Record<string, unknown> = {};
        if (fileResult?.filename && !rejectedFilename) patch.storage_path = fileResult.filename;
        const size = Number(fileResult?.size);
        if (size > 0) patch.size_bytes = size;
        const nanoseconds = Number(fileResult?.duration);
        if (nanoseconds > 0) patch.duration_seconds = Math.round(nanoseconds / 1e9);
        if (rejectedFilename) {
          isFailed = true;
          isComplete = false;
        }
        if (Object.keys(patch).length || isComplete || isFailed) {
          // The recording whose start never reached us is stored here.
          const recording = await ensureCallRecording(config, session, egId);
          await mustDb(
            await sb
              .from('call_recordings')
              .update({
                ...patch,
                metadata: {
                  ...recording,
                  ...(rejectedFilename
                    ? { status: 'rejected', error: 'untrusted_filename', reason: rejectedFilename }
                    : { status, error: ev.egressInfo?.error ?? null }),
                },
              })
              .eq('call_session_id', session.id)
              .eq('provider_recording_id', egId),
            'call_recordings.update:egress_ended',
          );
        }
        if ((isComplete || isFailed) && !(await hasOtherRunningRecording(config, session.id, egId))) {
          // Fifth corrective pass, P0 #3: this write is THE terminal
          // signal workspaceDeletion/worker.ts's quiesceLiveKitEgress()
          // waits on. A silently-swallowed `{error}` here (unchecked
          // `await`) would leave recording_state stuck non-terminal
          // forever while the webhook route still marks the event
          // processed and returns 200 — critical enough to throw on any
          // failure rather than continue.
          await mustDb(
            await sb
              .from('call_sessions')
              .update({ recording_state: isFailed ? 'failed' : 'available' })
              .eq('id', session.id),
            'call_sessions.update:egress_ended_terminal',
          );
        }
      }
      await recordEvent('egress_' + (isFailed ? 'failed' : isComplete ? 'ended' : 'updated'), {
        egress_id: egId,
        status,
        ...(rejectedFilename ? { rejected_filename_reason: rejectedFilename } : {}),
      });
      return { applied: true };
    }
    case 'track_published':
    case 'track_unpublished': {
      if (!isScreenSource(ev.track?.source)) return { applied: false, reason: 'unhandled_event_type' };
      await shareAfterRoomEvent(config, session.id, ev);
      return { applied: true };
    }
    default:
      return { applied: false, reason: 'unhandled_event_type' };
  }
}

/**
 * Mounted with raw body parser so we can hash the exact bytes LiveKit signed.
 * Express's normal json() middleware would re-stringify and break the hash.
 */
livekitWebhookRouter.post(
  '/',
  express.raw({ type: '*/*', limit: '1mb' }),
  async (req, res) => {
    const config: ServerConfig = (req as unknown as { serverConfig: ServerConfig }).serverConfig;
    const rawBody: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');

    // 1. Resolve secret.
    const lk = await loadLiveKitConfig(config);
    const secret = lk.webhook_secret || lk.api_secret;
    if (!secret) {
      return res.status(503).json({ error: 'webhook_not_configured' });
    }

    // 2. Verify JWT (LiveKit sends the JWT in Authorization header, no "Bearer").
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : auth;
    if (!token) {
      return res.status(401).json({ error: 'missing_signature' });
    }
    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(token, secret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    } catch {
      return res.status(401).json({ error: 'invalid_signature' });
    }

    // 3. Verify body hash matches the sha256 claim.
    const expectedSha = createHash('sha256').update(rawBody).digest('base64');
    const claimSha = (payload as jwt.JwtPayload & { sha256?: unknown })?.sha256;
    if (typeof claimSha !== 'string' || claimSha !== expectedSha) {
      return res.status(401).json({ error: 'body_hash_mismatch' });
    }

    // 4. Parse event.
    let ev: LiveKitWebhookEvent;
    try {
      ev = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'invalid_body' });
    }
    if (!ev?.event) {
      return res.status(400).json({ error: 'missing_event_field' });
    }

    // 5. Dedup using livekit_webhook_events (event id + body hash).
    //
    // Fourth corrective pass, P0: a RECEIVED event and a SUCCESSFULLY
    // APPLIED event are not the same state. The previous version treated
    // "a row with this event_id exists" as permanent dedup — but the row
    // is inserted BEFORE applyEvent() runs, so a transient DB failure
    // inside applyEvent() (caught below, previously still answering 200)
    // left a permanent row with no successful application, and every
    // future retry of the SAME event (LiveKit does retry on non-2xx, but
    // this handler always returned 200) would be silently swallowed as
    // "already seen". For an egress_ended/egress_updated event this can
    // permanently strand call_sessions.recording_state at 'finalizing' —
    // which is exactly the state workspaceDeletion/worker.ts's
    // quiesceLiveKitEgress() waits on — wedging workspace deletion
    // forever. Only a row that is BOTH processed (processed_at set) AND
    // error-free (process_error null) short-circuits as dedup; anything
    // else (still in flight, or a prior attempt threw) is reprocessed —
    // safe because every applyEvent() handler is itself idempotent (see
    // this module's own doc comment).
    const sb = getServiceClient(config);
    const dedupKey = ev.id || expectedSha;
    const { data: existingRow, error: existingRowError } = await sb
      .from('livekit_webhook_events')
      .select('id, processed_at, process_error')
      .eq('event_id', dedupKey)
      .maybeSingle();
    if (existingRowError) {
      // A transient failure on the dedup lookup itself must never be
      // read as "no row yet" — that would fall through to the insert
      // branch below and risk a spurious unique-violation race against a
      // row that genuinely exists. Fail closed: non-2xx, LiveKit retries.
      console.error('[livekit-webhook] dedup lookup failed:', existingRowError.message);
      return res.status(500).json({ ok: false, error: 'dedup_lookup_failed' });
    }

    const alreadyProcessed = !!existingRow && !!existingRow.processed_at && !existingRow.process_error;
    if (alreadyProcessed) {
      emitCallMetric(config, {
        metric: 'call.webhook.dedup',
        provider: 'livekit',
        extra: { event_type: ev.event },
      });
      return res.status(200).json({ ok: true, dedup: true });
    }

    if (!existingRow) {
      // First delivery — insert the audit/dedup row before applying, so a
      // genuinely concurrent duplicate delivery (racing this exact
      // insert, not a retry of a previously-failed attempt) backs off
      // instead of double-applying.
      //
      // Fifth corrective pass, P0 #3: real Supabase/PostgREST resolves
      // this insert as `{ error }` rather than throwing — the previous
      // try/catch here would never actually catch a unique-violation or
      // any other DB failure in production, silently falling through as
      // if the insert had succeeded. Explicitly inspect the error and
      // differentiate: a unique violation on event_id (Postgres code
      // 23505) is the genuine concurrent-duplicate race this branch is
      // meant to catch — safe to treat as dedup. Any OTHER error (a
      // transient DB failure, connection drop, etc.) is NOT a duplicate —
      // treating it as one would silently drop an event that was never
      // actually recorded or applied. The try/catch is kept as defense in
      // depth for a genuine thrown exception (e.g. a network-level
      // failure the client library does throw for), handled the same way
      // as a non-unique-violation `{error}`: fail closed, non-2xx.
      let insertError: { message: string; code?: string } | null = null;
      try {
        const result = await sb.from('livekit_webhook_events').insert({
          event_id: dedupKey,
          event_type: ev.event,
          raw: ev as unknown as Record<string, unknown>,
          room_name: eventRoomName(ev),
          participant_identity: ev.participant?.identity ?? null,
          egress_id: ev.egressInfo?.egressId ?? null,
          signature_valid: true,
        });
        insertError = result.error;
      } catch (err: unknown) {
        insertError = { message: err instanceof Error ? err.message : String(err) };
      }
      if (insertError) {
        if (insertError.code === '23505') {
          // Concurrent duplicate delivery — the request that landed
          // first owns applying this event; back off rather than
          // double-apply. If ITS apply fails, a later genuine LiveKit
          // retry will find the row in a not-yet-processed state and
          // reprocess, per the logic above.
          emitCallMetric(config, {
            metric: 'call.webhook.dedup',
            provider: 'livekit',
            extra: { event_type: ev.event, race: true },
          });
          return res.status(200).json({ ok: true, dedup: true });
        }
        // A transient/genuine DB failure, NOT a duplicate — this event
        // was never recorded, so it must remain retryable rather than
        // being silently swallowed as if deduped.
        console.error('[livekit-webhook] dedup insert failed:', insertError.message);
        return res.status(500).json({ ok: false, error: 'dedup_insert_failed' });
      }
    }
    // else: existingRow is present but not yet successfully processed —
    // reprocessing is safe (idempotent handlers); at worst two concurrent
    // retries of a previously-failed event both re-apply harmlessly.

    emitCallMetric(config, {
      metric: 'call.webhook.received',
      provider: 'livekit',
      extra: { event_type: ev.event },
    });

    // 6. Apply.
    try {
      const result = await applyEvent(config, ev);
      // A non-throwing result (applied:true, or applied:false with a
      // reason like 'unhandled_event_type'/'session_not_found') is a
      // successfully resolved delivery either way — nothing to retry.
      await sb
        .from('livekit_webhook_events')
        .update({ processed_at: new Date().toISOString(), process_error: null })
        .eq('event_id', dedupKey);
      return res.status(200).json({ ok: true, applied: result.applied, reason: result.reason });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[livekit-webhook] apply failed:', message);
      await sb
        .from('livekit_webhook_events')
        .update({
          // processed_at stays NULL — this event is NOT permanently
          // resolved, so the dedup check above will reprocess it on the
          // next delivery attempt.
          processed_at: null,
          process_error: message.slice(0, 500) || 'apply_error',
        })
        .eq('event_id', dedupKey);
      // Non-2xx so LiveKit retries. A transient DB failure must never
      // permanently strand an event — e.g. recording_state stuck at
      // 'finalizing' forever, wedging workspace-deletion quiescence.
      return res.status(500).json({ ok: false, error: 'apply_error' });
    }
  },
);