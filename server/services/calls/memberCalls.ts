/**
 * The calls of a member who lost their place in a workspace (suspended or
 * removed) or on the platform (blocked, or the account deleted): their
 * colleague calls are hung up, and they are taken out of the visitor calls
 * they answer or are in, under every identity a member can have there
 * (operatorIdentity.ts). A join token outlives the change, so this is what
 * ends their part of a call. Best effort, never throws; the visitor's call
 * itself is left to the call centre's own rules for an operator who is gone.
 */
import type { ServerConfig } from '../../config.js';
import { keyPage, readRowsByKey } from '../../lib/pagedRows.js';
import { getServiceClient } from '../../supabase.js';
import { LIVE_CALL_STATES } from './callStateGuards.js';
import { memberParticipantIdentity, type MemberParticipantType } from './operatorIdentity.js';
import { resolveCallProvider } from './providerResolver.js';
import type { CallProviderId } from './providers/types.js';
import { TEAM_CALL_ENTRY_SOURCE } from './teamCall.js';
import { endTeamCallsOfMember } from './teamCallLifecycle.js';

/** `workspaceId` null: in every workspace (the account itself is blocked). */
export async function takeMemberOutOfCalls(config: ServerConfig, userId: string, workspaceId: string | null): Promise<void> {
  try {
    await endTeamCallsOfMember(config, userId, workspaceId);
  } catch (err) {
    console.warn('[calls] ending a member\'s colleague calls failed:', err instanceof Error ? err.message : err);
  }
  try {
    for (const { call, identities } of await visitorCallsOf(config, userId, workspaceId)) {
      const provider = resolveCallProvider(call.provider as CallProviderId);
      for (const identity of identities) {
        try {
          // Nobody in the room under it is no error (livekitProvider.ts).
          await provider.revokeParticipant(config, call.provider_room_id as string, identity);
        } catch (err) {
          console.warn('[calls] taking a member out of a call failed:', call.id, err instanceof Error ? err.message : err);
        }
      }
    }
  } catch (err) {
    console.warn('[calls] reading a member\'s calls failed:', err instanceof Error ? err.message : err);
  }
}

const MEMBER_TYPES = ['operator', 'admin', 'internal'] as const satisfies readonly MemberParticipantType[];
/** Calls asked for at a time. */
const CALLS_CHUNK = 200;

interface LiveCall {
  id: string;
  provider: string | null;
  provider_room_id: string | null;
  entry_source: string | null;
  assigned_agent_id: string | null;
}

/**
 * The running visitor calls this member answers or has joined, each with the
 * identities they can be in its room under: one per type, and those the
 * webhook recorded for them (calls from before the opaque reference).
 */
async function visitorCallsOf(config: ServerConfig, userId: string, workspaceId: string | null): Promise<Array<{ call: LiveCall; identities: Set<string> }>> {
  const sb = getServiceClient(config);
  const { data: live, error } = await readRowsByKey<LiveCall>('id', (after, size) => {
    const calls = sb.from('call_sessions')
      .select('id, provider, provider_room_id, entry_source, assigned_agent_id')
      .in('state', [...LIVE_CALL_STATES]);
    return keyPage(workspaceId ? calls.eq('workspace_id', workspaceId) : calls, 'id', after, size);
  });
  if (error) throw new Error(error.message);
  const rooms = live.filter((call) => call.provider && call.provider_room_id && call.entry_source !== TEAM_CALL_ENTRY_SOURCE);

  const recorded = new Map<string, string[]>();
  for (let at = 0; at < rooms.length; at += CALLS_CHUNK) {
    const { data, error: readError } = await sb.from('call_participants')
      .select('call_session_id, provider_participant_id')
      .eq('participant_id', userId)
      .in('call_session_id', rooms.slice(at, at + CALLS_CHUNK).map((call) => call.id));
    // The calls they answer are known without it.
    if (readError) console.warn('[calls] reading the calls a member joined failed:', readError.message);
    for (const row of (data ?? []) as Array<{ call_session_id: string; provider_participant_id: string | null }>) {
      recorded.set(row.call_session_id, [...(recorded.get(row.call_session_id) ?? []), ...(row.provider_participant_id ? [row.provider_participant_id] : [])]);
    }
  }
  return rooms.filter((call) => call.assigned_agent_id === userId || recorded.has(call.id)).map((call) => ({
    call,
    identities: new Set([...MEMBER_TYPES.map((type) => memberParticipantIdentity(config, call.id, type, userId)), ...(recorded.get(call.id) ?? [])]),
  }));
}
