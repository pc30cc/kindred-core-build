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
 */
import type { getServiceClient } from '../../supabase.js';
import { mustDb } from '../../utils/mustDb.js';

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

/** The start was not claimed: the call is recorded already, or a stopped recording is still being saved. */
export class RecordingStartRefused extends Error {
  constructor(
    /** `pending` or `recording`: already recorded. `finalizing`: the last one is still being saved. */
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
 */
export async function claimRecordingStart(sb: ServiceClient, callId: string): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const call = await mustDb(
      await sb
        .from('call_sessions')
        .select('recording_state, metadata, updated_at')
        .eq('id', callId)
        .maybeSingle(),
      'call_sessions.select:claimRecordingStart',
    ) as { recording_state: string; metadata: Record<string, unknown> | null; updated_at: string } | null;
    if (!call) throw new Error('call_sessions.select:claimRecordingStart:not_found');
    if (!(RECORDING_STARTS_FROM as readonly string[]).includes(call.recording_state)) {
      throw new RecordingStartRefused(call.recording_state, recordingIdOf(call.metadata));
    }
    const metadata = call.metadata ?? {};
    const claimed = await mustDb(
      await sb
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
        .eq('updated_at', call.updated_at)
        .select('id')
        .maybeSingle(),
      'call_sessions.update:claimRecordingStart',
    );
    if (claimed) return;
  }
  throw new Error('call_sessions.update:claimRecordingStart:write_conflict');
}
