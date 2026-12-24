/**
 * Who answers the call center's calls: the workspace's members with an
 * operator role (`requireCallOperator`, support agents included) who can act
 * on the workspace, that is neither suspended, nor on a seat the plan paused
 * (authorizeWorkspaceAccess refuses both), nor signed out for good by a block
 * of their account: a call given to one of them could not be answered. Routing,
 * the ring, assign and transfer (departments.ts `assertAssignableAgent`) and
 * the public presence follow it.
 *
 * Throws when the members cannot be read. An unreadable seat state pauses
 * nobody, as everywhere (billing/locks/state.ts).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { resolveLockState } from '../billing/locks/state.js';
import { isMemberLocked } from '../billing/locks/predicates.js';
import { blockedAccounts } from '../auth/blockedAccounts.js';

export const CALL_OPERATOR_ROLES: ReadonlySet<string> = new Set(['owner', 'admin', 'team_lead', 'agent', 'support_agent']);

export interface CallOperator {
  user_id: string;
  role: string | null;
  created_at?: string | null;
}

type MemberRow = { user_id: string | null; role: string | null; created_at?: string | null; suspended_at?: string | null };

/** The members who can answer a call now, whatever their status says; of [userIds] only, when given. */
export async function answeringOperators(
  config: ServerConfig,
  workspaceId: string,
  userIds?: string[],
): Promise<CallOperator[]> {
  if (userIds && !userIds.length) return [];
  let query = getServiceClient(config)
    .from('workspace_members')
    .select('user_id, role, created_at, suspended_at')
    .eq('workspace_id', workspaceId);
  if (userIds) query = query.in('user_id', userIds);
  const { data, error } = await query;
  if (error) throw error;
  const operators = ((data || []) as MemberRow[]).filter((m): m is MemberRow & { user_id: string } =>
    !!m.user_id && !m.suspended_at && CALL_OPERATOR_ROLES.has(String(m.role ?? '')));
  if (!operators.length) return [];
  const [seats, blocked] = await Promise.all([resolveLockState(config, workspaceId, ['member']), blockedAccounts(config)]);
  return operators.filter((m) => !isMemberLocked(seats, m.user_id) && !blocked.has(m.user_id));
}
