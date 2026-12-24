/**
 * Returns the current user's role within a workspace, or null if not a member.
 * Used by permission-aware UIs (e.g. canned responses settings).
 */
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/AuthContext';
import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';

const API_BASE = RESOLVED_API_BASE;

export type WorkspaceRole = 'owner' | 'admin' | 'agent' | string;

// Backed by GET /api/workspaces/:workspaceId/role (gs_session cookie) —
// direct supabase.from('workspace_members') relied on RLS scoped to
// auth.uid(), which is NULL without a Supabase Auth session.
export const workspaceRoleQuery = (workspaceId: string | undefined, userId: string | undefined) => ({
  queryKey: ['workspace-role', workspaceId, userId],
  queryFn: async (): Promise<WorkspaceRole | null> => {
    const res = await fetch(`${API_BASE}/api/workspaces/${workspaceId}/role`, {
      credentials: 'include',
      cache: 'no-store',
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }));
      throw Object.assign(new Error(body.error || `API error: ${res.status}`), { status: res.status });
    }
    const { role } = await res.json();
    return (role as WorkspaceRole) ?? null;
  },
  enabled: !!workspaceId && !!userId,
  staleTime: 60_000,
});

export function useWorkspaceRole(workspaceId: string | undefined) {
  const { user } = useAuth();
  return useQuery(workspaceRoleQuery(workspaceId, user?.id));
}

export function isWorkspaceAdmin(role: WorkspaceRole | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}
