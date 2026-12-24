/**
 * Phase 8H — Optional Departments (foundation).
 *
 * Pure read-side resolvers used by the routing engine to optionally
 * narrow eligible operators by department. The system MUST behave
 * identically when a workspace has no departments configured.
 *
 * Concepts:
 *   - Department          → workspace_departments row (enabled).
 *   - Department member   → workspace_department_members row.
 *   - General Pool        → workspace_members NOT in any department.
 *
 * All resolvers are cached per workspace for 30s. Cache is invalidated
 * by mutation paths (admin endpoints) — not by this module.
 *
 * A read that failed is never cached: until the next one succeeds the last
 * answer stands, however old, so a short database fault does not empty a
 * department or the team. With no earlier answer it reads as none.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { resolveRolePermissions, type RoleSlug } from './permissions.js';
import { listWorkspaceAvailability, isEligible } from './availability.js';
import { resolveLockState } from '../billing/locks/state.js';
import { isMemberLocked } from '../billing/locks/predicates.js';
import { blockedAccounts, isAccountBlocked } from '../auth/blockedAccounts.js';
import { isRoutableChatRole } from '../../../shared/chatRoles.js';
import { readWithColumnFallback } from '../../lib/missingColumn.js';

export type DepartmentChannel = 'chat' | 'audio' | 'video';

export interface DepartmentRow {
  id: string;
  workspace_id: string;
  name: string;
  enabled: boolean;
  chat_enabled: boolean;
  audio_enabled: boolean;
  video_enabled: boolean;
  sort_order: number;
}

const CACHE_TTL_MS = 30_000;

interface CacheEntry<T> { value: T; ts: number }
const deptCache = new Map<string, CacheEntry<DepartmentRow[]>>();
const memberCache = new Map<string, CacheEntry<string[]>>(); // key = department_id
const generalCache = new Map<string, CacheEntry<string[]>>(); // key = workspace_id
const fallbackCache = new Map<string, CacheEntry<FallbackPolicy>>(); // key = workspace_id
const memberRowsCache = new Map<string, CacheEntry<MemberRow[]>>(); // key = workspace_id

interface MemberRow {
  user_id: string;
  suspended: boolean;
  role: string | null;
  /** "Receive chats automatically" (migration 278); chat routing only. */
  receives_chats: boolean;
}

function fresh(e: CacheEntry<unknown>): boolean {
  return Date.now() - e.ts < CACHE_TTL_MS;
}

/** Drop all cached lookups for a workspace. Call from mutation routes. */
export function invalidateDepartmentCache(workspaceId: string): void {
  deptCache.delete(workspaceId);
  generalCache.delete(workspaceId);
  fallbackCache.delete(workspaceId);
  memberRowsCache.delete(workspaceId);
  // Department-member cache keyed by department_id — clear pessimistically.
  for (const k of Array.from(memberCache.keys())) memberCache.delete(k);
}

/**
 * List all enabled departments for a workspace, in display order.
 * Returns [] when none configured (the "no departments" mode).
 */
export async function resolveDepartments(
  config: ServerConfig,
  workspaceId: string,
): Promise<DepartmentRow[]> {
  const hit = deptCache.get(workspaceId);
  if (hit && fresh(hit)) return hit.value;

  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspace_departments')
    .select('id, workspace_id, name, enabled, chat_enabled, audio_enabled, video_enabled, sort_order')
    .eq('workspace_id', workspaceId)
    .eq('enabled', true)
    .order('sort_order', { ascending: true })
    .order('name', { ascending: true });

  if (error) return hit?.value ?? [];
  const value = (data ?? []) as DepartmentRow[];
  deptCache.set(workspaceId, { value, ts: Date.now() });
  return value;
}

/** Return user_ids belonging to a specific department. */
export async function resolveDepartmentMembers(
  config: ServerConfig,
  departmentId: string,
): Promise<string[]> {
  const hit = memberCache.get(departmentId);
  if (hit && fresh(hit)) return hit.value;

  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspace_department_members')
    .select('user_id')
    .eq('department_id', departmentId);

  if (error) return hit?.value ?? [];
  const value = (data ?? []).map((r: { user_id: string | null }) => r.user_id as string).filter(Boolean);
  memberCache.set(departmentId, { value, ts: Date.now() });
  return value;
}

/**
 * The workspace's members, whether each is suspended, their role and their
 * "Receive chats automatically" switch, cached like the lookups above (the
 * general pool, the last-resort fallback, the suspended filter and the chat
 * pool share this one read).
 */
async function resolveMemberRows(config: ServerConfig, workspaceId: string): Promise<MemberRow[]> {
  return (await readMemberRows(config, workspaceId)).rows;
}

/** The rows, and whether they are current: `read` is false when the read failed. */
async function readMemberRows(config: ServerConfig, workspaceId: string): Promise<{ rows: MemberRow[]; read: boolean }> {
  const hit = memberRowsCache.get(workspaceId);
  if (hit && fresh(hit)) return { rows: hit.value, read: true };
  // Before migration 278 there is no receives_chats: everyone receives
  // (calls never needed it), rather than a pool read as empty.
  const sb = getServiceClient(config);
  const { data, error } = await readWithColumnFallback(
    (columns) => sb.from('workspace_members').select(columns).eq('workspace_id', workspaceId),
    'user_id, suspended_at, role, receives_chats',
    'user_id, suspended_at, role',
    ['receives_chats'],
  );
  if (error) return { rows: hit?.value ?? [], read: false };
  const value = ((data ?? []) as Array<{
    user_id?: string | null;
    suspended_at?: string | null;
    role?: string | null;
    receives_chats?: boolean | null;
  }>)
    .filter((r) => !!r.user_id)
    .map((r) => ({
      user_id: String(r.user_id),
      suspended: !!r.suspended_at,
      role: r.role ?? null,
      receives_chats: r.receives_chats !== false,
    }));
  memberRowsCache.set(workspaceId, { value, ts: Date.now() });
  return { rows: value, read: true };
}

/**
 * The General Pool: workspace members NOT assigned to any department.
 * Always non-empty when the workspace itself has members.
 */
export async function resolveGeneralPool(
  config: ServerConfig,
  workspaceId: string,
): Promise<string[]> {
  const hit = generalCache.get(workspaceId);
  if (hit && fresh(hit)) return hit.value;

  const sb = getServiceClient(config);
  const [members, { data: assignments, error }] = await Promise.all([
    readMemberRows(config, workspaceId),
    sb.from('workspace_department_members').select('user_id').eq('workspace_id', workspaceId),
  ]);
  if ((error || !members.read) && hit) return hit.value;

  const inDept = new Set((assignments ?? []).map((r: { user_id: string | null }) => r.user_id as string));
  const value = members.rows.map((m) => m.user_id).filter((id) => id && !inDept.has(id));

  if (!error && members.read) generalCache.set(workspaceId, { value, ts: Date.now() });
  return value;
}

/** True if a department has the given channel enabled. */
export function departmentSupportsChannel(
  dept: DepartmentRow,
  channel: DepartmentChannel,
): boolean {
  if (channel === 'chat') return dept.chat_enabled;
  if (channel === 'audio') return dept.audio_enabled;
  if (channel === 'video') return dept.video_enabled;
  return false;
}

/**
 * The members routing must never pick: suspended ones (they cannot act on
 * the workspace), those whose account the platform blocked, and those whose
 * seat the plan has paused (simple billing phase 4, design §5: the most
 * recently joined past `max_agents`). Applied after the 30 s caches above, so
 * a pause or a ban counts at once; the lock state is the shared 60 s one, and
 * an unreadable state pauses nobody.
 */
async function routableMembers(
  config: ServerConfig,
  workspaceId: string,
  userIds: string[],
  suspended: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  const blocked = await blockedAccounts(config);
  const active = userIds.filter((id) => !suspended.has(id) && !blocked.has(id));
  if (!active.length) return active;
  const state = await resolveLockState(config, workspaceId, ['member']);
  if (!state.member?.locked) return active;
  return active.filter((id) => !isMemberLocked(state, id));
}

/**
 * Resolve the candidate user_id pool for a routing decision:
 *
 *   1. If departmentId is provided AND the department exists AND supports
 *      the channel AND has members → return those members.
 *   2. Otherwise → return the General Pool.
 *   3. If General Pool is empty (everyone is in a department but no
 *      department was selected) → return the union of ALL workspace
 *      members so the routing engine can still resolve. Owner fallback
 *      is handled by the caller.
 *
 * Returning [] means the workspace truly has no members.
 *
 * Suspended members, blocked accounts and members whose seat the plan has
 * paused are never candidates (routableMembers); a department or pool left with nobody else
 * falls through to the next step, as an empty one does.
 */
export async function resolveRoutingCandidates(
  config: ServerConfig,
  workspaceId: string,
  channel: DepartmentChannel,
  departmentId?: string | null,
): Promise<{ user_ids: string[]; source: 'department' | 'general' | 'all' }>
{
  // Cached (30 s, dropped by invalidateDepartmentCache on a suspension): no
  // query of its own on a routing call that the caches above answer.
  const rows = await resolveMemberRows(config, workspaceId);
  const suspended = new Set(rows.filter((r) => r.suspended).map((r) => r.user_id));

  if (departmentId) {
    const all = await resolveDepartments(config, workspaceId);
    const dept = all.find((d) => d.id === departmentId && departmentSupportsChannel(d, channel));
    if (dept) {
      const members = await routableMembers(config, workspaceId, await resolveDepartmentMembers(config, dept.id), suspended);
      if (members.length > 0) return { user_ids: members, source: 'department' };
    }
  }

  const general = await routableMembers(config, workspaceId, await resolveGeneralPool(config, workspaceId), suspended);
  if (general.length > 0) return { user_ids: general, source: 'general' };

  const all = rows.map((r) => r.user_id);
  return { user_ids: await routableMembers(config, workspaceId, all, suspended), source: 'all' };
}

/**
 * Who chat routing may give a conversation (owner decisions of 2026-10-21,
 * DECISIONS §3–§4): the owner and the team roles (shared/chatRoles.ts),
 * never staff; not suspended; seat not paused by the plan; "Receive chats
 * automatically" on.
 *
 *   team        every such member — the pool when no department was chosen,
 *               and the fallback when the chosen department has nobody
 *               available (unless the Super Admin turned the general pool
 *               off; the caller decides that).
 *   department  those of them in the chosen department, when it exists, is
 *               enabled and takes chats; null otherwise.
 *
 * Calls keep resolveRoutingCandidates above: their pool is unchanged.
 */
export async function resolveChatRoutingPool(
  config: ServerConfig,
  workspaceId: string,
  departmentId?: string | null,
): Promise<{ team: string[]; department: string[] | null }> {
  const rows = await resolveMemberRows(config, workspaceId);
  const receiving = rows
    .filter((r) => !r.suspended && r.receives_chats && isRoutableChatRole(r.role))
    .map((r) => r.user_id);
  const team = await routableMembers(config, workspaceId, receiving);
  if (!departmentId) return { team, department: null };
  const dept = (await resolveDepartments(config, workspaceId))
    .find((d) => d.id === departmentId && departmentSupportsChannel(d, 'chat'));
  if (!dept) return { team, department: null };
  const inDept = new Set(await resolveDepartmentMembers(config, dept.id));
  return { team, department: team.filter((id) => inDept.has(id)) };
}

/**
 * One member's chat-routing row (role, suspension, switch), from the same
 * cache. A blocked account reads as suspended: it cannot act here either.
 */
export async function resolveChatRoutingMember(
  config: ServerConfig,
  workspaceId: string,
  userId: string,
): Promise<{ role: string | null; suspended: boolean; receivesChats: boolean } | null> {
  const row = (await resolveMemberRows(config, workspaceId)).find((r) => r.user_id === userId);
  if (!row) return null;
  const suspended = row.suspended || await isAccountBlocked(config, userId);
  return { role: row.role, suspended, receivesChats: row.receives_chats };
}

// ---------------------------------------------------------------------------
// Phase 8H Completion — Fallback policy, widget visibility, diagnostics.
// ---------------------------------------------------------------------------

export interface FallbackPolicy {
  owner_fallback_enabled: boolean;
  owner_fallback_for_chat: boolean;
  owner_fallback_for_audio: boolean;
  owner_fallback_for_video: boolean;
  general_pool_enabled: boolean;
}

export const DEFAULT_FALLBACK_POLICY: FallbackPolicy = {
  owner_fallback_enabled: true,
  owner_fallback_for_chat: true,
  owner_fallback_for_audio: true,
  owner_fallback_for_video: true,
  general_pool_enabled: true,
};

/** Persisted on workspace_provider_settings keyed by ('department_routing'). */
export async function loadFallbackPolicy(
  config: ServerConfig,
  workspaceId: string,
): Promise<FallbackPolicy> {
  const hit = fallbackCache.get(workspaceId);
  if (hit && fresh(hit)) return hit.value;
  const stored = await readFallbackPolicy(config, workspaceId);
  if (stored.error) return hit?.value ?? DEFAULT_FALLBACK_POLICY;
  fallbackCache.set(workspaceId, { value: stored.value, ts: Date.now() });
  return stored.value;
}

async function readFallbackPolicy(
  config: ServerConfig,
  workspaceId: string,
): Promise<{ value: FallbackPolicy; error: { message: string } | null }> {
  const { data, error } = await getServiceClient(config)
    .from('workspace_provider_settings')
    .select('config')
    .eq('workspace_id', workspaceId)
    .eq('provider_type', 'department_routing')
    .maybeSingle();
  const cfg = (data?.config as Partial<FallbackPolicy>) || {};
  return { value: { ...DEFAULT_FALLBACK_POLICY, ...cfg }, error };
}

export async function saveFallbackPolicy(
  config: ServerConfig,
  workspaceId: string,
  patch: Partial<FallbackPolicy>,
): Promise<FallbackPolicy> {
  const sb = getServiceClient(config);
  // The stored policy itself: a patch laid over a guess would write the guess.
  const current = await readFallbackPolicy(config, workspaceId);
  if (current.error) throw new Error(current.error.message);
  const merged: FallbackPolicy = { ...current.value, ...patch };
  const { error } = await sb
    .from('workspace_provider_settings')
    .upsert(
      {
        workspace_id: workspaceId,
        provider_type: 'department_routing',
        provider_name: 'department_routing',
        enabled: true,
        config: merged,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'workspace_id,provider_type' },
    );
  if (error) throw new Error(error.message);
  fallbackCache.set(workspaceId, { value: merged, ts: Date.now() });
  return merged;
}

export function ownerFallbackAllowed(
  policy: FallbackPolicy,
  channel: DepartmentChannel,
): boolean {
  if (!policy.owner_fallback_enabled) return false;
  if (channel === 'chat') return policy.owner_fallback_for_chat;
  if (channel === 'audio') return policy.owner_fallback_for_audio;
  if (channel === 'video') return policy.owner_fallback_for_video;
  return false;
}

/**
 * Owner of the workspace (single user). Used as a last-resort fallback before
 * the queue/callback/offline branches kick in.
 */
export async function resolveWorkspaceOwnerId(
  config: ServerConfig,
  workspaceId: string,
): Promise<string | null> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('workspaces')
    .select('owner_id')
    .eq('id', workspaceId)
    .maybeSingle();
  return (data?.owner_id as string | null) ?? null;
}

export interface VisibleDepartment {
  id: string;
  name: string;
  sort_order: number;
  chat: boolean;
  audio: boolean;
  video: boolean;
  member_count: number;
  available_count: number;
  /**
   * Someone who answers this channel is there now. Chat: a routable member
   * (shared/chatRoles.ts) in `onlineIds`, when the caller passed them
   * (otherwise true: chat never needed presence to be offered); audio and
   * video: an available eligible member, which their visibility requires.
   */
  online: boolean;
}

/**
 * Build the widget-safe view of departments for a given channel. A department
 * is visible only if it's enabled for the channel AND has at least one
 * eligible member (with the right permissions and, for audio/video, an
 * available presence). For chat we relax presence — any eligible member is
 * enough.
 */
export async function resolveWidgetVisibleDepartments(
  config: ServerConfig,
  workspaceId: string,
  channel: DepartmentChannel,
  /** Chat: the members the widget counts as online (senderIdentity.ts availableOperatorIds). */
  opts: { onlineIds?: Set<string> } = {},
): Promise<VisibleDepartment[]> {
  const departments = await resolveDepartments(config, workspaceId);
  if (departments.length === 0) return [];

  const sb = getServiceClient(config);
  const { data: members } = await readWithColumnFallback(
    (columns) => sb.from('workspace_members').select(columns).eq('workspace_id', workspaceId),
    'user_id, role, suspended_at, receives_chats',
    'user_id, role, suspended_at',
    ['receives_chats'],
  );
  // A suspended member, or one whose seat the plan paused, never answers:
  // a department only they could serve is not offered to visitors.
  const memberRows = (members ?? []) as Array<{
    user_id: string;
    role?: string | null;
    suspended_at?: string | null;
    receives_chats?: boolean | null;
  }>;
  const receivesChats = new Map(memberRows.map((m) => [m.user_id, m.receives_chats !== false]));
  const routable = new Set(
    await routableMembers(
      config,
      workspaceId,
      memberRows.map((m) => m.user_id),
      new Set(memberRows.filter((m) => !!m.suspended_at).map((m) => m.user_id)),
    ),
  );
  const roleByUser = new Map<string, RoleSlug>();
  for (const m of memberRows) {
    if (!routable.has(m.user_id)) continue;
    roleByUser.set(m.user_id, (m.role || 'viewer') as RoleSlug);
  }

  // Availability is only required for audio/video. Compute once.
  const needAvailability = channel === 'audio' || channel === 'video';
  const availability = needAvailability
    ? await listWorkspaceAvailability(config, workspaceId)
    : [];
  const availMap = new Map(availability.map((a) => [a.user_id, a]));

  // Resolve per-role permissions once.
  const perRole = new Map<RoleSlug, Awaited<ReturnType<typeof resolveRolePermissions>>>();
  for (const role of new Set(roleByUser.values())) {
    perRole.set(role, await resolveRolePermissions(config, workspaceId, role));
  }

  function userEligible(userId: string): { eligible: boolean; available: boolean } {
    const role = roleByUser.get(userId);
    if (!role) return { eligible: false, available: false };
    const perms = perRole.get(role)!;
    if (channel === 'chat') {
      // Chat eligibility — the members chat routing may pick (the owner and
      // the team roles, receiving chats; resolveChatRoutingPool). We do NOT
      // require call-specific permissions for chat-only departments.
      const ok = isRoutableChatRole(role) && receivesChats.get(userId) === true;
      return { eligible: ok, available: ok };
    }
    if (!perms.can_join_queue_calls) return { eligible: false, available: false };
    if (channel === 'audio' && !perms.can_receive_audio_call)
      return { eligible: false, available: false };
    if (channel === 'video' && !perms.can_receive_video_call)
      return { eligible: false, available: false };
    const av = availMap.get(userId);
    if (!av) return { eligible: true, available: false };
    return { eligible: true, available: isEligible(av, channel) };
  }

  const out: VisibleDepartment[] = [];
  for (const d of departments) {
    if (!departmentSupportsChannel(d, channel)) continue;
    const memberIds = await resolveDepartmentMembers(config, d.id);
    let eligibleCount = 0;
    let availableCount = 0;
    let chatOnline = false;
    for (const uid of memberIds) {
      const r = userEligible(uid);
      if (r.eligible) eligibleCount++;
      if (r.available) availableCount++;
      if (r.eligible && opts.onlineIds?.has(uid) && isRoutableChatRole(roleByUser.get(uid))) chatOnline = true;
    }
    // Visibility rules per channel:
    //   chat  → any eligible member is enough
    //   audio → at least one available eligible member
    //   video → at least one available eligible member
    const visible = channel === 'chat'
      ? eligibleCount > 0
      : availableCount > 0;
    if (!visible) continue;
    out.push({
      id: d.id,
      name: d.name,
      sort_order: d.sort_order,
      chat: d.chat_enabled,
      audio: d.audio_enabled,
      video: d.video_enabled,
      member_count: eligibleCount,
      available_count: availableCount,
      online: channel === 'chat' ? (opts.onlineIds ? chatOnline : true) : availableCount > 0,
    });
  }
  return out;
}

export type WidgetDepartmentMode = 'general' | 'single' | 'multi';

export interface WidgetDepartmentResolution {
  mode: WidgetDepartmentMode;
  visible_departments: VisibleDepartment[];
  default_department_id: string | null;
}

export async function resolveWidgetDepartmentMode(
  config: ServerConfig,
  workspaceId: string,
  channel: DepartmentChannel,
  opts: { onlineIds?: Set<string> } = {},
): Promise<WidgetDepartmentResolution> {
  const visible = await resolveWidgetVisibleDepartments(config, workspaceId, channel, opts);
  if (visible.length === 0) {
    return { mode: 'general', visible_departments: [], default_department_id: null };
  }
  if (visible.length === 1) {
    return {
      mode: 'single',
      visible_departments: visible,
      default_department_id: visible[0].id,
    };
  }
  return { mode: 'multi', visible_departments: visible, default_department_id: null };
}

/**
 * Diagnostic snapshot for owner/admin debug surfaces. Explains WHY routing
 * resolves the way it does for a given channel. Safe to expose only to
 * privileged workspace roles.
 */
export interface DepartmentDiagnostics {
  channel: DepartmentChannel;
  total_departments: number;
  visible_departments: VisibleDepartment[];
  hidden_departments: Array<{ id: string; name: string; reason: string }>;
  general_pool_size: number;
  fallback_policy: FallbackPolicy;
  owner_id: string | null;
}

export async function buildDepartmentDiagnostics(
  config: ServerConfig,
  workspaceId: string,
  channel: DepartmentChannel,
): Promise<DepartmentDiagnostics> {
  const [departments, visible, generalPool, fallback, ownerId] = await Promise.all([
    resolveDepartments(config, workspaceId),
    resolveWidgetVisibleDepartments(config, workspaceId, channel),
    resolveGeneralPool(config, workspaceId),
    loadFallbackPolicy(config, workspaceId),
    resolveWorkspaceOwnerId(config, workspaceId),
  ]);
  const visibleIds = new Set(visible.map((v) => v.id));
  const hidden: Array<{ id: string; name: string; reason: string }> = [];
  for (const d of departments) {
    if (visibleIds.has(d.id)) continue;
    let reason = 'unavailable';
    if (!departmentSupportsChannel(d, channel)) reason = `channel_disabled:${channel}`;
    else {
      const members = await resolveDepartmentMembers(config, d.id);
      if (members.length === 0) reason = 'no_members';
      else reason = channel === 'chat' ? 'no_eligible_members' : 'no_available_members';
    }
    hidden.push({ id: d.id, name: d.name, reason });
  }
  return {
    channel,
    total_departments: departments.length,
    visible_departments: visible,
    hidden_departments: hidden,
    general_pool_size: generalPool.length,
    fallback_policy: fallback,
    owner_id: ownerId,
  };
}