/**
 * A chat's call whose visitor is alone in it ends.
 *
 * An operator who reloads the panel, or whose computer or phone went away,
 * leaves the visitor in the room: `room_finished` does not come while they
 * are in it, so the call ran on in silence, took a place among the calls at
 * once and counted minutes. The visitor who does not come is waited for
 * 45 seconds by whoever is in the call (OperatorCallContext, the Live Desk's
 * console, the apps); this is the same time the other way round.
 *
 * So, every 15 seconds, a chat call the visitor has been in is ended by the
 * system when no member of the workspace has been in it for that long, by the
 * room's own record (`call_participants`, livekitWebhook.ts), and the room,
 * asked then, shows the visitor and no member. A member in the room (a lost
 * webhook), a provider that does not answer or has no listing: the call goes
 * on. An empty room is LiveKit's to finish (`room_finished`, and behind it
 * staleActiveSweep.ts). The call centre's calls have a line and a desk of
 * their own, and colleague calls their own ticker.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { acquireTickerLease, releaseTickerLease } from '../observability/tickerLease.js';
import { endCallSession } from './endSession.js';
import { parseParticipantIdentity } from './operatorIdentity.js';
import { resolveCallProvider } from './providerResolver.js';
import type { CallProviderId } from './providers/types.js';

export const VISITOR_ALONE_MS = 45_000;
const BATCH = 1000;
const SWEEP_MS = 15_000;
const SWEEP_LEASE = 'call_visitor_alone';

interface CallRow {
  id: string;
  provider: string | null;
  provider_room_id: string | null;
  connected_at: string | null;
  started_at: string | null;
}
interface ParticipantRow {
  call_session_id: string;
  provider_participant_id: string | null;
  joined_at: string | null;
  left_at: string | null;
}

/** A member of the workspace, by their identity in a room (never a recorder, whose identity is its own). */
function isMember(identity: string | null): boolean {
  const { type, uuid, ref } = parseParticipantIdentity(identity ?? '');
  return type !== 'visitor' && !!(uuid || ref);
}

/** The chat calls no member has been in for VISITOR_ALONE_MS, as recorded. */
async function callsWithoutMember(config: ServerConfig, now: number): Promise<CallRow[]> {
  const sb = getServiceClient(config);
  const since = new Date(now - VISITOR_ALONE_MS).toISOString();
  const { data, error } = await sb
    .from('call_sessions')
    .select('id, provider, provider_room_id, connected_at, started_at')
    .in('state', ['connecting', 'active'])
    .eq('entry_source', 'chat')
    .not('provider_room_id', 'is', null)
    .lt('connected_at', since)
    .order('connected_at', { ascending: false })
    .limit(BATCH);
  const calls = (data ?? []) as CallRow[];
  if (error || calls.length === 0) return [];
  const { data: parts, error: partsError } = await sb
    .from('call_participants')
    .select('call_session_id, provider_participant_id, joined_at, left_at')
    .in('call_session_id', calls.map((c) => c.id));
  if (partsError) return [];
  const members = ((parts ?? []) as ParticipantRow[]).filter((p) => isMember(p.provider_participant_id));
  return calls.filter((call) => !members.some((p) => p.call_session_id === call.id
    && (!p.left_at || Date.parse(p.left_at) > now - VISITOR_ALONE_MS)));
}

/** One pass; the number of calls it ended. Exported for its tests. Never throws. */
export async function endChatCallsLeftToTheVisitor(config: ServerConfig, now: number = Date.now()): Promise<number> {
  let ended = 0;
  let leased = false;
  try {
    const calls = await callsWithoutMember(config, now);
    if (!calls.length) return 0;
    leased = await acquireTickerLease(config, SWEEP_LEASE);
    if (!leased) return 0;
    const unreachable = new Set<string | null>();
    for (const call of calls) {
      if (unreachable.has(call.provider)) continue;
      try {
        const identities = await resolveCallProvider(call.provider as CallProviderId)
          .listRoomIdentities?.(config, call.provider_room_id as string);
        if (!identities?.length || identities.some(isMember)) continue;
      } catch (err) {
        unreachable.add(call.provider);
        console.warn('[calls] a call left to its visitor: room not listed:', err instanceof Error ? err.message : err);
        continue;
      }
      const result = await endCallSession(config, { callId: call.id, reason: 'system_ended', endedBy: 'system' });
      if (result.ok && result.was_active) ended += 1;
    }
  } catch (err) {
    console.warn('[calls] calls left to their visitor not swept:', err instanceof Error ? err.message : err);
  } finally {
    if (leased) await releaseTickerLease(config, SWEEP_LEASE).catch(() => {});
  }
  return ended;
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startVisitorAloneSweep(config: ServerConfig): void {
  if (timer) return;
  let running = false;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    void endChatCallsLeftToTheVisitor(config).finally(() => { running = false; });
  }, SWEEP_MS);
  timer.unref?.();
}
