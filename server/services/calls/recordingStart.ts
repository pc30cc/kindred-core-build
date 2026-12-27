/**
 * Who may start a call's recording: one start at a time.
 *
 * `call_sessions.recording_state` says whether a recording of the call runs.
 * A start claims it: it moves to `pending` only from a state in which nothing
 * is recorded (`disabled`, `failed`, `available`), in one conditional write,
 * so of two starts at once one reaches the provider and the other finds the
 * recording already there. Whoever starts a recording claims it here first,
 * before the provider is asked (livekitProvider.startRecording's
 * `onStarting`).
 *
 * A recording takes the whole room, so it starts only while nobody shows a
 * screen (`screen_share`, migration 454; screenShare.ts claims the same row
 * the other way round): of a start and a share at once, one wins.
 */
import type { getServiceClient } from '../../supabase.js';
import { mustDb } from '../../utils/mustDb.js';
import { SCREEN_SHARE_ACTIVE, hasScreenShare } from '../../../shared/callScreenShare.js';
import type { ShareCall } from './screenShare.js';

type ServiceClient = ReturnType<typeof getServiceClient>;

/** States from which a recording may start. */
export const RECORDING_STARTS_FROM = ['disabled', 'failed', 'available'] as const;

/** States in which the call is being recorded, or about to be. */
export const RECORDING_RUNNING_STATES = ['pending', 'recording'] as const;

export function isRecordingRunning(state: unknown): boolean {
  return (RECORDING_RUNNING_STATES as readonly string[]).includes(String(state ?? ''));
}

/** The provider's id of the recording a call's metadata names, when known. */
export function recordingIdOf(metadata: unknown): string | null {
  const id = ((metadata as { recording?: { recording_id?: unknown } } | null | undefined)?.recording)?.recording_id;
  return typeof id === 'string' && id ? id : null;
}

/** `call_recordings.metadata.status` of a recording that still runs, or is being saved. */
export const RUNNING_EGRESS: ReadonlySet<unknown> = new Set(['recording', 'EGRESS_STARTING', 'EGRESS_ACTIVE', 'EGRESS_ENDING']);

/** The running recording LiveKit told us of, for a call whose own start never heard its id (the answer was lost). */
export async function runningRecordingId(sb: ServiceClient, callId: string): Promise<string | null> {
  const rows = await mustDb(
    await sb.from('call_recordings').select('provider_recording_id, metadata').eq('call_session_id', callId),
    'call_recordings.select:runningRecordingId',
  ) as Array<{ provider_recording_id: string | null; metadata: { status?: unknown } | null }> | null;
  return (rows ?? []).find((row) => row.provider_recording_id && RUNNING_EGRESS.has(row.metadata?.status))?.provider_recording_id ?? null;
}

/** The start was not claimed: the call is recorded already, a stopped recording is still being saved, or a screen is shown. */
export class RecordingStartRefused extends Error {
  constructor(
    /**
     * `pending` or `recording`: already recorded. `finalizing`: the last one
     * is still being saved. `screen_share_active`: somebody shows a screen.
     */
    public readonly state: string,
    /** The running recording's id, when known. */
    public readonly recordingId: string | null,
  ) {
    super(`recording_${state}`);
    this.name = 'RecordingStartRefused';
  }
}

/**
 * Claims the start of a recording for the call, or throws RecordingStartRefused.
 * The id of an earlier recording leaves the call's metadata with it: until the
 * provider names the new one, the running recording's id is not known.
 *
 * `metadata` is shared with other writers (the console's notes), so the write
 * compares `updated_at`, which every update moves, and starts over from a
 * fresh read when someone else wrote in between.
 *
 * [endStale] ends a share that is over although nobody said so, and says
 * whether the call shows nothing now (screenShare.ts endStaleShare). It is
 * asked once; a share it leaves refuses the start, and so does any share when
 * there is nobody to ask.
 */
export async function claimRecordingStart(
  sb: ServiceClient,
  callId: string,
  endStale: (call: ShareCall) => Promise<boolean> = async () => false,
): Promise<void> {
  let asked = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    // The whole row: before migration 454 it has no `screen_share`, and nobody shows.
    const call = await mustDb(
      await sb
        .from('call_sessions')
        .select('*')
        .eq('id', callId)
        .maybeSingle(),
      'call_sessions.select:claimRecordingStart',
    ) as (ShareCall & { recording_state: string; metadata: Record<string, unknown> | null; updated_at: string }) | null;
    if (!call) throw new Error('call_sessions.select:claimRecordingStart:not_found');
    if (!(RECORDING_STARTS_FROM as readonly string[]).includes(call.recording_state)) {
      throw new RecordingStartRefused(call.recording_state, recordingIdOf(call.metadata));
    }
    if (hasScreenShare(call.screen_share)) {
      if (asked || !(await endStale(call))) throw new RecordingStartRefused(SCREEN_SHARE_ACTIVE, null);
      asked = true;
      continue;
    }
    const metadata = call.metadata ?? {};
    const claim = sb
      .from('call_sessions')
      .update({
        recording_state: 'pending',
        metadata: {
          ...metadata,
          recording: { ...((metadata.recording as Record<string, unknown> | undefined) ?? {}), recording_id: null },
        },
      })
      .eq('id', callId)
      .eq('recording_state', call.recording_state)
      .eq('updated_at', call.updated_at);
    const claimed = await mustDb(
      await ('screen_share' in call ? claim.is('screen_share', null) : claim)
        .select('id')
        .maybeSingle(),
      'call_sessions.update:claimRecordingStart',
    );
    if (claimed) return;
  }
  throw new Error('call_sessions.update:claimRecordingStart:write_conflict');
}
