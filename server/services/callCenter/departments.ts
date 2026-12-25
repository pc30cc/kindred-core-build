/**
 * Call Center departments + agent presence service.
 *
 * Department management lives in the canonical Team & Departments system
 * (workspace_departments + workspace_department_members). This module is a
 * read-only adapter for the standalone Call Center plus presence/assignment
 * helpers. Mutations on department/agent records return management_moved
 * (HTTP 410) — callers must use /api/workspace-departments instead.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { resolveLockState } from '../billing/locks/state.js';
import { isMemberLocked } from '../billing/locks/predicates.js';
import { isAccountBlocked } from '../auth/blockedAccounts.js';
import { CALL_OPERATOR_ROLES, answeringOperators } from './operators.js';
import { syncAgentActiveCallCount } from '../calls/callStateGuards.js';

export type RoutingMode = 'broadcast' | 'round_robin' | 'least_busy';
export type AgentRole = 'agent' | 'supervisor';
export type PresenceStatus = 'available' | 'busy' | 'away' | 'offline';

export class DepartmentException extends Error {
  constructor(public readonly code: string, public readonly httpStatus = 400) {
    super(code);
    this.name = 'DepartmentException';
  }
}

const MANAGEMENT_MOVED = new DepartmentException('management_moved', 410);

/**
 * A department row as exposed to Call Center callers. Shape is preserved
 * for API compatibility (fields mirror the legacy call_center_departments
 * shape). Source of truth is workspace_departments.
 */
interface WorkspaceDepartmentRow {
  id: string;
  workspace_id: string;
  name: string;
  enabled?: boolean | null;
  sort_order?: number | null;
  cc_voice_enabled?: boolean | null;
  cc_video_enabled?: boolean | null;
  cc_callback_enabled?: boolean | null;
  cc_routing_mode?: string | null;
  cc_fallback_department_id?: string | null;
  created_at: string;
  updated_at: string;
}

interface CcDepartment {
  id: string;
  workspace_id: string;
  name: string;
  slug: null;
  description: null;
  color: null;
  icon: null;
  enabled: boolean;
  sort_order: number;
  routing_mode: RoutingMode;
  fallback_department_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  cc_voice_enabled: boolean;
  cc_video_enabled: boolean;
  cc_callback_enabled: boolean;
}

interface DepartmentMemberRow {
  user_id: string;
  call_center_role: string | null;
  call_center_priority: number | null;
  call_center_enabled: boolean | null;
  call_center_max_concurrent_calls: number | null;
  call_center_metadata: Record<string, unknown> | null;
  created_at: string;
}

function toCcDepartment(row: WorkspaceDepartmentRow | null | undefined): CcDepartment | null | undefined {
  if (!row) return row as null | undefined;
  // Switched on in Team & Departments, and for at least one channel here.
  const cc_enabled = row.enabled !== false && !!(row.cc_voice_enabled || row.cc_video_enabled || row.cc_callback_enabled);
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    name: row.name,
    slug: null, // canonical table has no slug
    description: null,
    color: null,
    icon: null,
    enabled: cc_enabled,
    sort_order: row.sort_order ?? 0,
    routing_mode: (row.cc_routing_mode as RoutingMode) || 'broadcast',
    fallback_department_id: row.cc_fallback_department_id ?? null,
    metadata: {},
    created_at: row.created_at,
    updated_at: row.updated_at,
    cc_voice_enabled: !!row.cc_voice_enabled,
    cc_video_enabled: !!row.cc_video_enabled,
    cc_callback_enabled: !!row.cc_callback_enabled,
  };
}

const DEPT_COLS =
  'id, workspace_id, name, enabled, sort_order, cc_voice_enabled, cc_video_enabled, cc_callback_enabled, cc_routing_mode, cc_fallback_department_id, cc_routing_state, created_at, updated_at';

/** Throws department_not_found if the canonical department does not exist. */
export async function assertDepartmentInWorkspace(
  config: ServerConfig,
  workspaceId: string,
  departmentId: string,
): Promise<void> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('workspace_departments')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('id', departmentId)
    .maybeSingle();
  if (!data) throw new DepartmentException('department_not_found', 404);
}

export async function listDepartments(config: ServerConfig, workspaceId: string) {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspace_departments')
    .select(DEPT_COLS)
    .eq('workspace_id', workspaceId)
    .or('cc_voice_enabled.eq.true,cc_video_enabled.eq.true,cc_callback_enabled.eq.true')
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data || []).map(toCcDepartment);
}

export async function getDepartment(
  config: ServerConfig, workspaceId: string, id: string,
) {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspace_departments')
    .select(DEPT_COLS)
    .eq('workspace_id', workspaceId)
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data ? toCcDepartment(data) : null;
}

// ── Department mutations: management_moved ─────────────────────────────────
// Accept any args so existing callers still type-check; runtime always throws.
export async function createDepartment(..._args: unknown[]): Promise<never> { throw MANAGEMENT_MOVED; }
export async function updateDepartment(..._args: unknown[]): Promise<never> { throw MANAGEMENT_MOVED; }
export async function deleteDepartment(..._args: unknown[]): Promise<never> { throw MANAGEMENT_MOVED; }

// ── Department agents (canonical workspace_department_members) ────────────
export async function listDepartmentAgents(
  config: ServerConfig, workspaceId: string, departmentId: string,
) {
  await assertDepartmentInWorkspace(config, workspaceId, departmentId);
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspace_department_members')
    .select('user_id, call_center_role, call_center_priority, call_center_enabled, call_center_max_concurrent_calls, call_center_metadata, created_at')
    .eq('workspace_id', workspaceId)
    .eq('department_id', departmentId)
    .order('call_center_priority', { ascending: false })
    .order('created_at', { ascending: true });
  if (error) throw error;
  return ((data || []) as DepartmentMemberRow[]).map((r) => ({
    workspace_id: workspaceId,
    department_id: departmentId,
    user_id: r.user_id,
    role: r.call_center_role,
    priority: r.call_center_priority,
    enabled: r.call_center_enabled,
    max_concurrent_calls: r.call_center_max_concurrent_calls,
    metadata: r.call_center_metadata || {},
    created_at: r.created_at,
  }));
}

export async function addDepartmentAgent(..._args: unknown[]): Promise<never> { throw MANAGEMENT_MOVED; }
export async function updateDepartmentAgent(..._args: unknown[]): Promise<never> { throw MANAGEMENT_MOVED; }
export async function removeDepartmentAgent(..._args: unknown[]): Promise<never> { throw MANAGEMENT_MOVED; }

// ── Agent presence (Call Center owned) ────────────────────────────────────
/**
 * The desk: every operator's status. One who cannot answer a call
 * (operators.ts: suspended, seat paused) reads offline, whatever they chose
 * last.
 */
export async function getAgentPresence(config: ServerConfig, workspaceId: string) {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('call_center_agent_presence')
    .select('*')
    .eq('workspace_id', workspaceId);
  if (error) throw error;
  const rows = (data || []) as Array<Record<string, unknown> & { user_id: string; status: string }>;
  if (!rows.length) return rows;
  const answering = new Set((await answeringOperators(config, workspaceId)).map((m) => m.user_id));
  return rows.map((row) => (answering.has(row.user_id) ? row : { ...row, status: 'offline' }));
}

export async function updateMyAgentPresence(
  config: ServerConfig,
  workspaceId: string,
  userId: string,
  status: PresenceStatus,
  statusMessage?: string | null,
) {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('call_center_agent_presence')
    .upsert(
      {
        workspace_id: workspaceId,
        user_id: userId,
        status,
        status_message: statusMessage ?? null,
        last_seen_at: new Date().toISOString(),
      },
      { onConflict: 'workspace_id,user_id' },
    )
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

async function ensurePresenceRow(
  config: ServerConfig, workspaceId: string, userId: string,
): Promise<void> {
  const sb = getServiceClient(config);
  await sb
    .from('call_center_agent_presence')
    .upsert(
      {
        workspace_id: workspaceId,
        user_id: userId,
        status: 'available',
        last_seen_at: new Date().toISOString(),
      },
      { onConflict: 'workspace_id,user_id', ignoreDuplicates: true },
    );
}

/**
 * An operator took a call: their active call count is set from the calls
 * they hold (callStateGuards.ts syncAgentActiveCallCount), never counted up,
 * so a call that ends any other way than the console's /end cannot leave it
 * high forever (audit 2026-11-04, calls-6).
 */
export async function incrementAgentActiveCallCount(
  config: ServerConfig, workspaceId: string, userId: string,
): Promise<void> {
  if (!userId) return;
  await ensurePresenceRow(config, workspaceId, userId);
  await syncAgentActiveCallCount(config, workspaceId, userId);
}

/** A call of this operator's ended or left them: their count, from the calls they still hold. */
export async function decrementAgentActiveCallCount(
  config: ServerConfig, workspaceId: string, userId: string | null | undefined,
): Promise<void> {
  if (!userId) return;
  await syncAgentActiveCallCount(config, workspaceId, userId);
}

/**
 * Validate that an agent UUID can be given a call: a workspace member with an
 * operator role (operators.ts), whatever department the call is in. When the
 * request names a department for them too ([departmentId]), they must take its
 * calls, or be the owner or an admin. A member who cannot act on the
 * workspace (suspended, seat paused, account blocked) could not answer it, and
 * is refused like someone who is not there.
 */
export async function assertAssignableAgent(
  config: ServerConfig,
  args: { workspaceId: string; agentId: string; departmentId?: string | null },
): Promise<void> {
  const { workspaceId, agentId, departmentId } = args;
  const sb = getServiceClient(config);
  const { data: member } = await sb
    .from('workspace_members')
    .select('role, suspended_at')
    .eq('workspace_id', workspaceId)
    .eq('user_id', agentId)
    .maybeSingle();
  if (!member || (member as { suspended_at?: string | null }).suspended_at
    || isMemberLocked(await resolveLockState(config, workspaceId, ['member']), agentId)
    || await isAccountBlocked(config, agentId)) {
    throw new DepartmentException('agent_not_found', 404);
  }
  const role = String((member as { role?: string | null }).role || '');
  if (!CALL_OPERATOR_ROLES.has(role)) {
    throw new DepartmentException('operator_permission_required', 403);
  }
  if (!departmentId || role === 'owner' || role === 'admin') return;
  const { data: dm } = await sb
    .from('workspace_department_members')
    .select('call_center_enabled')
    .eq('workspace_id', workspaceId)
    .eq('department_id', departmentId)
    .eq('user_id', agentId)
    .maybeSingle();
  if (!dm || (dm as { call_center_enabled?: boolean | null }).call_center_enabled === false) {
    throw new DepartmentException('operator_permission_required', 403);
  }
}
