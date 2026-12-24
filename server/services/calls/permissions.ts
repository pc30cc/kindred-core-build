/**
 * Phase 8C — Call-channel role permissions.
 *
 * Resolution, for each (role, key) of shared/callPermissions.ts:
 *   0. A fixed cell: the owner and admins may always start, record and
 *      transfer calls; a viewer never.
 *   1. The workspace's row (workspace_id = the workspace).
 *   2. The platform's row (workspace_id IS NULL).
 *   3. The role's default.
 * A role without a column (the other staff roles) is granted nothing. Cached
 * for 30s per workspace+role to keep the call hot path off the DB.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import {
  CALL_PERMISSION_KEYS,
  defaultCallPermission,
  fixedCallPermission,
  isCallPermissionRole,
  type CallActionKey,
  type CallPermissionKey,
} from '../../../shared/callPermissions.js';

export type { CallPermissionKey };

export const ALL_CALL_PERMISSIONS: CallPermissionKey[] = [...CALL_PERMISSION_KEYS];

/** A `workspace_role` value. */
export type RoleSlug = string;

export type PermissionMap = Record<CallPermissionKey, boolean>;

function permissionMap(value: (key: CallPermissionKey) => boolean): PermissionMap {
  return Object.fromEntries(CALL_PERMISSION_KEYS.map((key) => [key, value(key)])) as PermissionMap;
}

const NOTHING_GRANTED: PermissionMap = permissionMap(() => false);

const CACHE_TTL_MS = 30_000;
const cache = new Map<string, { value: PermissionMap; ts: number }>();

// An id is the same workspace in capitals, as a caller may write it.
function cacheKey(workspaceId: string, roleSlug: string): string {
  return `${workspaceId.toLowerCase()}::${roleSlug}`;
}

export function invalidatePermissionCache(workspaceId?: string): void {
  if (!workspaceId) { cache.clear(); return; }
  for (const k of Array.from(cache.keys())) {
    if (k.startsWith(cacheKey(workspaceId, ''))) cache.delete(k);
  }
}

/** The role's permissions, or null when they could not be read. */
async function readRolePermissions(
  config: ServerConfig,
  workspaceId: string,
  roleSlug: RoleSlug,
): Promise<PermissionMap | null> {
  if (!isCallPermissionRole(roleSlug)) return { ...NOTHING_GRANTED };
  const key = cacheKey(workspaceId, roleSlug);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) return hit.value;

  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('role_permissions')
    .select('permission_key, granted, workspace_id')
    .eq('role_slug', roleSlug)
    .or(`workspace_id.is.null,workspace_id.eq.${workspaceId}`);
  // Never kept: the next request reads again.
  if (error) return null;

  const rows = (Array.isArray(data) ? data : []) as Array<{ permission_key: string; granted: boolean; workspace_id: string | null }>;
  // The rows read are the platform's (no workspace) and this workspace's.
  const rowOf = (permission: CallPermissionKey, platform: boolean) =>
    rows.find((r) => r.permission_key === permission && (r.workspace_id === null) === platform);
  const map = permissionMap((permission) => {
    const row = rowOf(permission, false) ?? rowOf(permission, true);
    return fixedCallPermission(roleSlug, permission)
      ?? (row ? !!row.granted : defaultCallPermission(roleSlug, permission));
  });
  cache.set(key, { value: map, ts: Date.now() });
  return map;
}

/**
 * Resolve effective permissions for a single (workspace, role) pair. A read
 * that failed grants nothing, to this request only.
 */
export async function resolveRolePermissions(
  config: ServerConfig,
  workspaceId: string,
  roleSlug: RoleSlug,
): Promise<PermissionMap> {
  return (await readRolePermissions(config, workspaceId, roleSlug)) ?? { ...NOTHING_GRANTED };
}

/**
 * Resolve permissions for the user's role inside a workspace. `unreadable`:
 * they could not be read, so nothing is granted and nothing was decided.
 */
export async function resolveUserCallPermissions(
  config: ServerConfig,
  workspaceId: string,
  userId: string,
): Promise<PermissionMap & { role: RoleSlug | null; unreadable?: true }> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspace_members')
    .select('role')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) return { ...NOTHING_GRANTED, role: null, unreadable: true };
  const role = (data?.role ?? null) as RoleSlug | null;
  if (!role) return { ...NOTHING_GRANTED, role: null };
  const perms = await readRolePermissions(config, workspaceId, role);
  if (!perms) return { ...NOTHING_GRANTED, role, unreadable: true };
  return { ...perms, role };
}

/**
 * Why this member may not take a call action, as the answer to send, or null
 * when they may. A platform admin holds no role here: the caller lets them
 * through before asking.
 */
export async function callActionRefusal(
  config: ServerConfig,
  workspaceId: string,
  userId: string,
  action: CallActionKey,
): Promise<{ status: 403 | 503; body: { error: string; permission?: CallActionKey; retryable?: true } } | null> {
  const permissions = await resolveUserCallPermissions(config, workspaceId, userId);
  // The owner and admins need no setting to be read.
  if (permissions.role && fixedCallPermission(permissions.role, action)) return null;
  if (permissions.unreadable) return { status: 503, body: { error: 'call_permissions_unavailable', retryable: true } };
  if (permissions[action]) return null;
  return { status: 403, body: { error: 'call_permission_denied', permission: action } };
}
