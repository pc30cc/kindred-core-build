/**
 * Call Center — operator-controlled recording start/stop (CC-2F).
 *
 * Standalone Call Center only (entry_source = 'call_widget').
 * Never reaches into chat-call recording flow in routes/calls.ts.
 *
 * STRICT:
 *   - Fail-closed if recording capability is not effectively enabled.
 *   - Never returns or persists storage paths, signed URLs, or provider secrets.
 *   - Only the internal recording_id (provider opaque handle) is stored.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { resolveEffectiveCallProvider } from '../calls/providerResolver.js';
import {
  computeRecordingCapability,
  type RecordingCapability,
} from './recording.js';
import {
  getOrCreateWorkspaceSettings,
  getPlatformCallCenterSettings,
} from './settings.js';
import { checkEntitlementFromDB } from '../../middleware/featureGating.js';
import { isUnreadableEntitlementReason } from '../billing/entitlementParse.js';
import { resolveUsage } from '../billing/usageResolvers.js';
import { CallProviderNotReadyError } from '../calls/providers/types.js';
import { RecordingStartRefused, claimRecordingStart, isRecordingRunning, recordingIdOf, runningRecordingId } from '../calls/recordingStart.js';
import { endStaleShare, type ShareCall } from '../calls/screenShare.js';
import { mustDb } from '../../utils/mustDb.js';
import { SCREEN_SHARE_ACTIVE, hasScreenShare } from '../../../shared/callScreenShare.js';

export type RecordingType = 'composite' | 'individual' | 'audio_only';

export type RecordingControlError =
  | 'not_found'
  | 'wrong_entry_source'
  | 'recording_disabled'
  | 'recording_consent_missing'
  | 'provider_not_supported'
  | 'provider_not_configured'
  | 'room_not_ready'
  | 'recording_not_active'
  | 'recording_finalizing'
  // Somebody shows a screen in the call: it is not recorded meanwhile.
  | typeof SCREEN_SHARE_ACTIVE
  | 'recording_start_failed'
  | 'recording_stop_failed'
  | 'recording_count_limit_reached'
  | 'recording_storage_limit_reached'
  // The plan or its usage could not be read: 503, to be tried again.
  | 'entitlement_status_unavailable'
  | 'usage_status_unavailable';

export class RecordingControlException extends Error {
  constructor(
    public readonly code: RecordingControlError,
    public readonly httpStatus: number,
    message?: string,
  ) {
    super(message || code);
    this.name = 'RecordingControlException';
  }
}

/** checkEntitlementFromDB, where a ceiling that could not be read refuses the start and never reads as "no limit". */
const readableEntitlement: typeof checkEntitlementFromDB = async (...args) => {
  const ent = await checkEntitlementFromDB(...args);
  if (isUnreadableEntitlementReason(ent.reason)) {
    throw new RecordingControlException('entitlement_status_unavailable', 503, ent.reason);
  }
  return ent;
};

interface CallRow extends ShareCall {
  id: string;
  workspace_id: string;
  state: string;
  entry_source: string | null;
  provider: string | null;
  provider_room_id: string | null;
  recording_enabled: boolean;
  recording_state: string;
  metadata: Record<string, unknown>;
}

async function loadCall(
  config: ServerConfig,
  workspaceId: string,
  callId: string,
): Promise<CallRow> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('call_sessions')
    .select('*')
    .eq('id', callId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!data) throw new RecordingControlException('not_found', 404);
  if (data.entry_source !== 'call_widget') {
    throw new RecordingControlException('wrong_entry_source', 403);
  }
  return data as CallRow;
}

async function loadCapability(
  config: ServerConfig,
  workspaceId: string,
): Promise<RecordingCapability> {
  const platform = await getPlatformCallCenterSettings(config);
  const ws = await getOrCreateWorkspaceSettings(config, workspaceId);
  return computeRecordingCapability(config, workspaceId, platform, ws);
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function errCode(e: unknown): string | undefined {
  return e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : undefined;
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function maskRecordingId(id: string | null | undefined): string | null {
  if (!id) return null;
  const s = String(id);
  if (s.length <= 8) return s.slice(0, 2) + '…';
  return s.slice(0, 4) + '…' + s.slice(-4);
}

function recMeta(call: CallRow): Record<string, unknown> {
  const m = call.metadata || {};
  return (m.recording as Record<string, unknown>) || {};
}

/**
 * Sixth corrective pass, P0: real Supabase/PostgREST resolves a failed
 * query as `{ data, error }`, not a thrown exception. This function backs
 * `persistRecordingStart` (`onStarted`, the post-start recording_id
 * write) for the Call Center recording flow (the phase-1 'pending' intent
 * before it is claimRecordingStart, recordingStart.ts) — an unchecked
 * `.error` here defeats the entire two-phase durable-intent design: the
 * caller would believe persistence succeeded (setting `persisted=true`)
 * when in fact nothing was ever recorded. Both the metadata read and the
 * update now throw on `.error` via `mustDb`, so a failure here propagates
 * exactly like a thrown exception always has — including into
 * livekitProvider.ts's `onStarted` catch block, which is what triggers
 * its compensating `StopEgress` call.
 *
 * `patch` and `topLevel` may read the row's `recording_state` as it is at the
 * write: a provider event may have moved it since the caller read the call.
 */
async function patchRecordingMeta(
  config: ServerConfig,
  callId: string,
  patch: Record<string, unknown> | ((recordingState: string) => Record<string, unknown>),
  topLevel: Record<string, unknown> | ((recordingState: string) => Record<string, unknown>) = {},
): Promise<void> {
  const sb = getServiceClient(config);
  // `metadata` is one jsonb column shared with the operator wrap-up notes
  // (`routes/callCenter.ts` POST /calls/:id/notes). A plain
  // read-modify-write would let whichever UPDATE landed second drop the
  // other writer's key — losing a note, or losing `recording_id` while
  // Egress is still running, which is exactly the stranded-state the
  // two-phase design above exists to prevent. `trg_call_sessions_updated_at`
  // bumps `updated_at` on every UPDATE, so it doubles as a version stamp:
  // compare-and-set on it, and re-read + re-merge when another writer won.
  for (let attempt = 0; attempt < 4; attempt++) {
    const prev = await mustDb(
      await sb.from('call_sessions').select('metadata, updated_at, recording_state').eq('id', callId).maybeSingle(),
      'call_sessions.select:patchRecordingMeta',
    );
    const meta = (prev?.metadata as Record<string, unknown>) || {};
    const now = String(prev?.recording_state ?? '');
    const recording = { ...((meta.recording as Record<string, unknown>) || {}), ...(typeof patch === 'function' ? patch(now) : patch) };
    const columns = typeof topLevel === 'function' ? topLevel(now) : topLevel;
    const updated = await mustDb(
      await sb
        .from('call_sessions')
        .update({ ...columns, metadata: { ...meta, recording } })
        .eq('id', callId)
        .eq('updated_at', (prev as { updated_at?: string } | null)?.updated_at ?? '')
        .select('id')
        .maybeSingle(),
      'call_sessions.update:patchRecordingMeta',
    );
    if (updated) return;
  }
  // Exhausting the retries is a genuine persistence failure and must
  // propagate exactly like a thrown `.error` always has — callers depend on
  // that to run their compensating StopEgress / 'failed' marker paths.
  throw new Error('call_sessions.update:patchRecordingMeta:write_conflict');
}

async function logEvent(
  config: ServerConfig,
  workspaceId: string,
  callId: string,
  eventType:
    | 'recording_start_requested'
    | 'recording_started'
    | 'recording_stop_requested'
    | 'recording_stopped'
    | 'recording_failed',
  actorId: string | null,
  payload: Record<string, unknown>,
): Promise<void> {
  const sb = getServiceClient(config);
  try {
    await sb.from('call_events').insert({
      call_session_id: callId,
      event_type: eventType,
      actor_type: actorId ? 'operator' : 'internal',
      actor_id: actorId,
      payload,
    });
  } catch { /* best-effort */ }
  // Realtime publish intentionally omitted: realtime.ts CallCenterEventType is
  // a closed set; recording_* events are persisted to call_events for the
  // detail timeline and do not need cross-tab fan-out in this pass.
  void workspaceId;
}

export interface StartArgs {
  workspaceId: string;
  callId: string;
  actorUserId: string;
  recordingType?: RecordingType;
}

export interface StartResult {
  ok: true;
  recording_state: 'recording' | 'pending';
  /** Null while the recording that was asked for before this start has no id yet (`idempotent`). */
  recording_id_masked: string | null;
  has_artifact: boolean;
  provider: string;
  started_at: string;
  /** The call was being recorded already: this is that recording, and no other was started. */
  idempotent?: boolean;
}

/**
 * One recording at a time (recordingStart.ts): a start that finds one answers
 * with it while it runs, and waits (409) while a stopped one is being saved or
 * while a screen is shown.
 */
function alreadyStarted(call: CallRow, refused: RecordingStartRefused): StartResult {
  if (!isRecordingRunning(refused.state)) {
    throw new RecordingControlException(refused.state === SCREEN_SHARE_ACTIVE ? SCREEN_SHARE_ACTIVE : 'recording_finalizing', 409);
  }
  const meta = recMeta(call);
  return {
    ok: true,
    recording_state: refused.state as 'recording' | 'pending',
    recording_id_masked: maskRecordingId(refused.recordingId),
    has_artifact: !!refused.recordingId,
    provider: String(call.provider || meta.provider || ''),
    started_at: refused.recordingId ? String(meta.started_at || '') : '',
    idempotent: true,
  };
}

export async function startCallCenterRecording(
  config: ServerConfig,
  args: StartArgs,
): Promise<StartResult> {
  const call = await loadCall(config, args.workspaceId, args.callId);

  if (isRecordingRunning(call.recording_state) || call.recording_state === 'finalizing') {
    return alreadyStarted(call, new RecordingStartRefused(call.recording_state, recordingIdOf(call.metadata)));
  }

  // Capability + consent gating.
  const cap = await loadCapability(config, args.workspaceId);
  if (!cap.effective_enabled) {
    if (cap.reason === 'provider_not_supported') {
      throw new RecordingControlException('provider_not_supported', 409);
    }
    if (cap.reason === 'provider_not_configured') {
      throw new RecordingControlException('provider_not_configured', 409);
    }
    throw new RecordingControlException('recording_disabled', 409);
  }
  const meta = recMeta(call);
  if (cap.consent_required && !meta.consent_given) {
    throw new RecordingControlException('recording_consent_missing', 409);
  }

  // Plan-level numeric ceilings — count + storage. Lifetime occupancy
  // semantics (deletes free capacity). -1 = unlimited.
  try {
    const countEnt = await readableEntitlement(
      config.supabaseUrl,
      config.supabaseServiceRoleKey,
      args.workspaceId,
      'max_call_recordings',
    );
    if (countEnt.limit !== undefined && countEnt.limit !== -1) {
      const usage = await resolveUsage(config, args.workspaceId, 'max_call_recordings');
      if (usage.supported && usage.value >= countEnt.limit) {
        throw new RecordingControlException(
          'recording_count_limit_reached',
          403,
          `limit=${countEnt.limit} used=${usage.value}`,
        );
      }
      if (!usage.supported) throw new RecordingControlException('usage_status_unavailable', 503, usage.reasonIfUnsupported);
    }
    const sizeEnt = await readableEntitlement(
      config.supabaseUrl,
      config.supabaseServiceRoleKey,
      args.workspaceId,
      'max_call_recording_storage_mb',
    );
    // The plan's size, never past the platform's own ceiling per workspace
    // (Super Admin → Call Center).
    const platformMb = (await getPlatformCallCenterSettings(config)).max_recording_storage_mb;
    const sizes = [sizeEnt.limit, platformMb].filter((n): n is number => typeof n === 'number' && n >= 0);
    if (sizes.length) {
      const limitMb = Math.min(...sizes);
      const usage = await resolveUsage(config, args.workspaceId, 'max_call_recording_storage_mb');
      if (usage.supported && usage.value >= limitMb) {
        throw new RecordingControlException(
          'recording_storage_limit_reached',
          403,
          `limit_mb=${limitMb} used_mb=${usage.value}`,
        );
      }
      if (!usage.supported) throw new RecordingControlException('usage_status_unavailable', 503, usage.reasonIfUnsupported);
    }
  } catch (e: unknown) {
    if (e instanceof RecordingControlException) throw e;
    // Fail-closed on entitlement RPC errors.
    throw new RecordingControlException(
      'entitlement_status_unavailable',
      503,
      `entitlement_check_failed:${errMessage(e)}`,
    );
  }

  // Room must exist + call must be in a recordable state.
  if (!call.provider_room_id) {
    throw new RecordingControlException('room_not_ready', 409);
  }
  if (!['active', 'ringing', 'connecting'].includes(call.state)) {
    throw new RecordingControlException('room_not_ready', 409);
  }

  // The claim below decides it for good; asked here too, a call that shows a
  // screen keeps no trace of a recording that never began.
  if (hasScreenShare(call.screen_share) && !(await endStaleShare(config, call))) {
    throw new RecordingControlException(SCREEN_SHARE_ACTIVE, 409);
  }

  await logEvent(config, args.workspaceId, args.callId, 'recording_start_requested', args.actorUserId, {
    recording_type: args.recordingType || 'composite',
  });

  let providerId: string;
  let handle;
  // Fourth corrective pass, P0: for a real (LiveKit) provider this
  // persistence runs INSIDE startRecording() via `onStarted`, while it
  // still holds its workspace write lease — never after the call
  // returns, which would leave a window where Egress is running but
  // nothing in the DB records it yet. `persisted` guards against a
  // redundant second write for that case while still covering a provider
  // (jitsi/agora stubs) that ignores `onStarted` entirely.
  let persisted = false;
  /** This start, not another's, moved the call to 'pending'. */
  let claimed = false;
  let startedAt = '';
  let newState: 'recording' | 'pending' = 'pending';
  const persistRecordingStart = async (h: { recordingId: string; status: string }) => {
    startedAt = new Date().toISOString();
    // LiveKit may report 'pending' or 'recording' — only flip column to
    // 'recording' when provider confirms. Pending stays as the claim left
    // it: LiveKit's event may have moved it to 'recording' by now.
    newState = h.status === 'recording' ? 'recording' : 'pending';
    await patchRecordingMeta(config, args.callId, {
      state: newState,
      started_at: startedAt,
      stopped_at: null,
      recording_id: h.recordingId,
      artifact_id: h.recordingId,
      provider: providerId,
      last_error: null,
    }, {
      recording_enabled: true,
      ...(claimed && newState === 'pending' ? {} : { recording_state: newState }),
    });
    persisted = true;
  };
  try {
    const r = await resolveEffectiveCallProvider(config, args.workspaceId);
    providerId = r.id;
    handle = await r.provider.startRecording(config, call.provider_room_id, {
      recordingType: args.recordingType || 'composite',
      workspaceId: args.workspaceId,
      callSessionId: args.callId,
      // Fifth corrective pass, P0: durable phase-1 intent written BEFORE
      // the provider is asked to start — see livekitProvider.ts's
      // startRecording() doc comment for why onStarted's own
      // compensation isn't sufficient on its own. It is also the claim: of
      // two starts at once, one goes on to the provider.
      onStarting: async () => {
        await claimRecordingStart(getServiceClient(config), args.callId, (row) => endStaleShare(config, row));
        claimed = true;
      },
      onStarted: persistRecordingStart,
    });
  } catch (e: unknown) {
    if (e instanceof RecordingStartRefused) {
      return alreadyStarted(await loadCall(config, args.workspaceId, args.callId), e);
    }
    // Only this start's own claim is given back: one that failed before it
    // leaves the state alone, which may be another start's by now.
    // EXCEPT when the provider says reconciliation is still needed (the
    // double-failure case — Egress may still be running): clearing the
    // non-terminal marker there would hide it from
    // quiesceLiveKitEgress()'s provider-side discovery.
    if (claimed && !(e instanceof CallProviderNotReadyError && e.needsReconciliation)) {
      // Best-effort: this is cleanup after `e` was already thrown, not
      // the primary write barrier — a secondary failure here must never
      // mask the original error. Leaving the row at its current
      // non-terminal state (rather than 'failed') on a failed cleanup
      // write is also safe by design, not a regression: 'pending' stays
      // discoverable by workspaceDeletion/worker.ts's
      // findActiveEgressForRoom() reconciliation exactly like an
      // unresolved double-failure case.
      // From the claim's own state only: LiveKit's event may have said by now
      // that it records, and then only the answer was lost.
      const last_error = String(errCode(e) || errMessage(e) || 'start_failed').slice(0, 200);
      try {
        await patchRecordingMeta(
          config, args.callId,
          (now) => (now === 'pending' ? { state: 'failed', last_error } : { state: now, last_error }),
          (now) => (now === 'pending' ? { recording_state: 'failed' } : {}),
        );
      } catch { /* see comment above */ }
    }
    await logEvent(config, args.workspaceId, args.callId, 'recording_failed', args.actorUserId, {
      phase: 'start',
      message: errMessage(e).slice(0, 200),
    });
    throw new RecordingControlException('recording_start_failed', 502, errMessage(e));
  }

  if (!persisted) await persistRecordingStart(handle);

  await logEvent(config, args.workspaceId, args.callId, 'recording_started', args.actorUserId, {
    recording_id_masked: maskRecordingId(handle.recordingId),
    provider: providerId,
    state: newState,
  });

  return {
    ok: true,
    recording_state: newState,
    recording_id_masked: maskRecordingId(handle.recordingId)!,
    has_artifact: true,
    provider: providerId,
    started_at: startedAt,
  };
}

export interface StopArgs {
  workspaceId: string;
  callId: string;
  actorUserId: string;
}

export interface StopResult {
  ok: true;
  recording_state: 'finalizing' | 'available' | 'failed';
  recording_id_masked: string;
  has_artifact: true;
  stopped_at: string;
}

export async function stopCallCenterRecording(
  config: ServerConfig,
  args: StopArgs,
): Promise<StopResult> {
  const call = await loadCall(config, args.workspaceId, args.callId);
  const running = isRecordingRunning(call.recording_state);
  const rid = running ? recordingIdOf(call.metadata) ?? await runningRecordingId(getServiceClient(config), args.callId) : null;
  if (!rid) {
    throw new RecordingControlException('recording_not_active', 409);
  }

  await logEvent(config, args.workspaceId, args.callId, 'recording_stop_requested', args.actorUserId, {
    recording_id_masked: maskRecordingId(rid),
  });

  let handle;
  try {
    const r = await resolveEffectiveCallProvider(config, args.workspaceId);
    handle = await r.provider.stopRecording(config, rid);
  } catch (e: unknown) {
    // The recording may still run: its state stays, so it can be stopped
    // again (and workspace deletion keeps waiting for it). Best-effort, as
    // in startCallCenterRecording's catch block: a secondary persistence
    // failure here must never mask the original stop failure `e`.
    try {
      await patchRecordingMeta(config, args.callId, {
        last_error: String(errCode(e) || errMessage(e) || 'stop_failed').slice(0, 200),
      });
    } catch { /* see comment above */ }
    await logEvent(config, args.workspaceId, args.callId, 'recording_failed', args.actorUserId, {
      phase: 'stop',
      message: errMessage(e).slice(0, 200),
    });
    throw new RecordingControlException('recording_stop_failed', 502, errMessage(e));
  }

  const stoppedAt = new Date().toISOString();
  const newState: 'finalizing' | 'available' | 'failed' =
    handle.status === 'available' ? 'available'
      : handle.status === 'failed' ? 'failed'
      : 'finalizing';
  // Its end may have been told already (LiveKit's webhook): that stays.
  await patchRecordingMeta(config, args.callId, {
    state: newState,
    stopped_at: stoppedAt,
    last_error: null,
  }, (now) => (isRecordingRunning(now) ? { recording_state: newState } : {}));

  await logEvent(config, args.workspaceId, args.callId, 'recording_stopped', args.actorUserId, {
    recording_id_masked: maskRecordingId(rid),
    state: newState,
  });

  return {
    ok: true,
    recording_state: newState,
    recording_id_masked: maskRecordingId(rid)!,
    has_artifact: true,
    stopped_at: stoppedAt,
  };
}

export interface StatusArgs {
  workspaceId: string;
  callId: string;
}

export interface RecordingStatus {
  recording_enabled: boolean;
  recording_state: string;
  consent_given: boolean;
  consent_at: string | null;
  provider: string | null;
  recording_id_masked: string | null;
  has_artifact: boolean;
  playback_available: false;
  download_available: false;
  started_at: string | null;
  stopped_at: string | null;
  reason?: string;
  capability: {
    effective_enabled: boolean;
    consent_required: boolean;
    provider_supported: boolean;
    provider_configured: boolean;
    reason?: string;
  };
  last_error?: string | null;
}

export async function getCallCenterRecordingStatus(
  config: ServerConfig,
  args: StatusArgs,
): Promise<RecordingStatus> {
  const call = await loadCall(config, args.workspaceId, args.callId);
  const meta = recMeta(call);
  const cap = await loadCapability(config, args.workspaceId);
  const rid: string | null = meta.recording_id ? String(meta.recording_id) : null;
  return {
    recording_enabled: !!call.recording_enabled,
    recording_state: String(call.recording_state || 'disabled'),
    consent_given: !!meta.consent_given,
    consent_at: asString(meta.consent_at) || null,
    provider: asString(meta.provider) || call.provider || null,
    recording_id_masked: maskRecordingId(rid),
    has_artifact: !!rid,
    playback_available: false,
    download_available: false,
    started_at: asString(meta.started_at) || null,
    stopped_at: asString(meta.stopped_at) || null,
    reason: cap.reason,
    capability: {
      effective_enabled: cap.effective_enabled,
      consent_required: cap.consent_required,
      provider_supported: cap.provider_supported,
      provider_configured: cap.provider_configured,
      reason: cap.reason,
    },
    last_error: asString(meta.last_error) || null,
  };
}