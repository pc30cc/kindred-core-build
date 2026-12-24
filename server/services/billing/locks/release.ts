// ============================================================================
// SIMPLE BILLING phase 4 — a locked agent's open chats go back to the queue
// (docs/billing/SIMPLE_BILLING.md: "the most recently joined are deactivated
// and their open chats return to the queue"; design §5).
//
// The one write the lock design makes on purpose: billing_release_locked_agent_chats
// unassigns the open and pending chats of the members ranked past the seat
// limit (nothing while the kill switch is off), and each released chat is
// announced and routed again. An upgrade does not hand them back.
//
// Called after an applied plan change (account/plans.ts afterPlanChange), by
// the hourly job, and after a member is changed or removed (ranks shift).
// ============================================================================

import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { disconnectMember } from '../../realtime/memberConnections.js';
import { announceRelease, routeConversationToOperator } from '../../chatRouting.js';
import { memberLockedUserIds } from './predicates.js';

const PAGE = 1000;

/** Whose connections were closed for their paused seat, by workspace: once per pause, not at every run. */
const closedFor = new Map<string, Set<string>>();

/** A paused seat reads nothing any more, live connections included. */
function closeConnectionsOf(config: ServerConfig, workspaceId: string, locked: string[]): void {
  const before = closedFor.get(workspaceId);
  const now = new Set(locked);
  if (now.size) closedFor.set(workspaceId, now);
  else closedFor.delete(workspaceId);
  for (const userId of locked) {
    if (before?.has(userId)) continue;
    // Not closed (Centrifugo did not answer): the next run asks again.
    void disconnectMember(config, userId).then((closed) => { if (!closed) now.delete(userId); });
  }
}

/** Who holds each open or pending chat of these members now: the release only returns the chats. */
async function holdersOf(config: ServerConfig, workspaceId: string, userIds: string[]): Promise<Map<string, string>> {
  const holders = new Map<string, string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await getServiceClient(config)
      .from('conversations')
      .select('id, assigned_to')
      .eq('workspace_id', workspaceId)
      .in('assigned_to', userIds)
      .in('status', ['open', 'pending'])
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    for (const row of (data ?? []) as Array<{ id: string; assigned_to: string }>) holders.set(row.id, row.assigned_to);
    if ((data ?? []).length < PAGE) return holders;
  }
}

/**
 * Releases the locked agents' open chats of `workspaceId` and routes each
 * again. Returns the released conversation ids. Never throws.
 */
export async function releaseLockedAgentChats(config: ServerConfig, workspaceId: string): Promise<string[]> {
  if (config.selfHostBillingUnlimited === true || !workspaceId) return [];
  let ids: string[] = [];
  let holders = new Map<string, string>();
  try {
    const locked = [...await memberLockedUserIds(config, workspaceId)];
    closeConnectionsOf(config, workspaceId, locked);
    if (locked.length) holders = await holdersOf(config, workspaceId, locked);
  } catch (e) {
    console.warn('[billing-locks] reading who holds the chats failed:', e instanceof Error ? e.message : e);
  }
  try {
    const { data, error } = await getServiceClient(config).rpc('billing_release_locked_agent_chats', { p_workspace_id: workspaceId });
    if (error) throw new Error(error.message || 'release failed');
    ids = (Array.isArray(data) ? data : [])
      .map((row) => (typeof row === 'string' ? row : (row as Record<string, unknown> | null)?.billing_release_locked_agent_chats))
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  } catch (e) {
    console.warn('[billing-locks] releasing locked agents\' chats failed:', e instanceof Error ? e.message : e);
    return [];
  }
  for (const conversationId of ids) {
    try {
      announceRelease(config, {
        workspaceId, conversationIds: [conversationId], from: holders.get(conversationId) ?? null, method: 'seat_locked',
      });
      await routeConversationToOperator(config, { workspaceId, conversationId });
    } catch (e) {
      console.warn('[billing-locks] re-routing a released chat failed:', conversationId, e instanceof Error ? e.message : e);
    }
  }
  return ids;
}
