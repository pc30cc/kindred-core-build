/**
 * The calls of a member who lost their place in a workspace (suspended or
 * removed) or on the platform (blocked): their colleague calls are hung up,
 * and they are taken out of the visitor calls they answer. A join token
 * outlives the change, so this is what ends their part of a call. Best effort,
 * never throws; the visitor's call itself is left to the call centre's own
 * rules for an operator who is gone.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { LIVE_CALL_STATES } from './callStateGuards.js';
import { memberParticipantIdentity } from './operatorIdentity.js';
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
    let query = getServiceClient(config)
      .from('call_sessions')
      .select('id, provider, provider_room_id, entry_source')
      .eq('assigned_agent_id', userId)
      .in('state', [...LIVE_CALL_STATES]);
    if (workspaceId) query = query.eq('workspace_id', workspaceId);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    for (const call of (data ?? []) as Array<{ id: string; provider: string | null; provider_room_id: string | null; entry_source: string | null }>) {
      if (!call.provider || !call.provider_room_id || call.entry_source === TEAM_CALL_ENTRY_SOURCE) continue;
      try {
        await resolveCallProvider(call.provider as CallProviderId).revokeParticipant(
          config,
          call.provider_room_id,
          memberParticipantIdentity(config, call.id, 'operator', userId),
        );
      } catch (err) {
        console.warn('[calls] taking a member out of a call failed:', call.id, err instanceof Error ? err.message : err);
      }
    }
  } catch (err) {
    console.warn('[calls] reading a member\'s calls failed:', err instanceof Error ? err.message : err);
  }
}
