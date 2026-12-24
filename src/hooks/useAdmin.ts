import { useAuth } from '@/features/auth/AuthContext';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { API_BASE } from '@/lib/api';

export async function adminFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || `Request failed: ${res.status}`), { status: res.status, body });
  return body as T;
}

export function useIsGlobalAdmin() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['global-admin', user?.id],
    queryFn: async () => {
      const { isAdmin } = await adminFetch<{ isAdmin: boolean }>('/api/admin-status/is-admin');
      return isAdmin;
    },
    enabled: !!user,
  });
}

/** Three real phone states, filtered server-side (never after pagination). */
export type AdminPhoneStatusFilter = 'all' | 'verified' | 'unverified' | 'no_phone';

export type AdminVerificationMethod = 'sms_otp' | 'admin_manual' | null;

export interface AdminProfileRow {
  id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  company_name: string | null;
  website_domain: string | null;
  ai_mode: string | null;
  preferred_locale: string | null;
  signup_locale: string | null;
  signup_ip: string | null;
  created_at: string | null;
  updated_at: string | null;
  workspace_count: number;
  roles: string[];
  /** Masked only — the list never carries a full number. */
  phone_masked: string | null;
  phone_verified: boolean;
  phone_verified_at: string | null;
  phone_verification_method: AdminVerificationMethod;
  /** The logo of the oldest workspace the user owns, when it has one. */
  workspace_logo_url?: string | null;
}

export interface AdminWorkspaceRow {
  id: string;
  name: string;
  slug: string;
  owner_id: string;
  owner_email: string;
  member_count: number;
  contact_count: number;
  conversation_count: number;
  created_at: string;
  updated_at: string;
  owner_phone_masked: string | null;
  owner_phone_verified: boolean;
  owner_phone_verified_at: string | null;
  owner_phone_verification_method: AdminVerificationMethod;
  /** The workspace's logo, pasted or stored (derived by the server). */
  logo_url?: string | null;
  owner_full_name?: string | null;
  owner_avatar_url?: string | null;
  /** 'deleting' from the moment its deletion was asked for. */
  status?: string | null;
}

export function useAdminProfiles(
  limit = 50,
  offset = 0,
  search = '',
  sort = 'newest',
  phoneStatus: AdminPhoneStatusFilter = 'all',
) {
  return useQuery({
    queryKey: ['admin-profiles', limit, offset, search, sort, phoneStatus],
    queryFn: async () => {
      const params = new URLSearchParams({
        limit: String(limit), offset: String(offset), search, sort, phoneStatus,
      });
      const { profiles } = await adminFetch<{ profiles: AdminProfileRow[] }>(`/api/admin/management/users?${params}`);
      return profiles ?? [];
    },
  });
}

/** The profile a user page shows (admin_get_user_detail). */
export interface AdminUserProfile {
  id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  company_name: string | null;
  website_domain: string | null;
  preferred_locale: string | null;
  signup_locale: string | null;
  ai_mode: string | null;
  signup_ip: string | null;
  created_at: string;
  [column: string]: unknown;
}

export function useAdminUserDetail(userId: string | null) {
  return useQuery({
    queryKey: ['admin-user-detail', userId],
    queryFn: () => adminFetch<{
      profile: AdminUserProfile;
      roles: string[];
      workspaces: Array<{ id: string; name: string; slug: string; role: string; created_at: string; logo_url?: string | null }>;
      account: { id: string; name: string; slug: string; role: string } | null;
    }>(`/api/admin/management/users/${userId}`),
    enabled: !!userId,
  });
}

export function useAdminProfileCount(search = '', phoneStatus: AdminPhoneStatusFilter = 'all') {
  return useQuery({
    queryKey: ['admin-profile-count', search, phoneStatus],
    queryFn: async () => {
      const params = new URLSearchParams({ search, phoneStatus });
      const { count } = await adminFetch<{ count: number }>(`/api/admin/management/users/count?${params}`);
      return count;
    },
  });
}

export function useAdminWorkspaces(
  limit = 50,
  offset = 0,
  search = '',
  sort = 'newest',
  phoneStatus: AdminPhoneStatusFilter = 'all',
) {
  return useQuery({
    queryKey: ['admin-workspaces', limit, offset, search, sort, phoneStatus],
    queryFn: async () => {
      const params = new URLSearchParams({
        limit: String(limit), offset: String(offset), search, sort, phoneStatus,
      });
      const { workspaces } = await adminFetch<{ workspaces: AdminWorkspaceRow[] }>(`/api/admin/management/workspaces?${params}`);
      return workspaces ?? [];
    },
  });
}

export function useAdminWorkspaceCount(search = '', phoneStatus: AdminPhoneStatusFilter = 'all') {
  return useQuery({
    queryKey: ['admin-workspace-count', search, phoneStatus],
    queryFn: async () => {
      const params = new URLSearchParams({ search, phoneStatus });
      const { count } = await adminFetch<{ count: number }>(`/api/admin/management/workspaces/count?${params}`);
      return count;
    },
  });
}

/** The workspace a Workspaces page shows (admin_get_workspace_detail). */
export interface AdminWorkspaceRecord {
  id: string;
  name: string;
  slug: string;
  owner_id: string | null;
  account_id: string | null;
  default_locale: string | null;
  status?: string | null;
  created_at: string;
  [column: string]: unknown;
}

export interface AdminWorkspaceBranding {
  platform_name: string | null;
  primary_color: string | null;
  accent_color: string | null;
  support_email: string | null;
  legal_name: string | null;
  logo_url?: string | null;
  [column: string]: unknown;
}

export interface AdminWorkspaceWidgetSettings {
  enabled: boolean | null;
  chat_enabled: boolean | null;
  kb_enabled: boolean | null;
  visitor_tracking_enabled: boolean | null;
  position: string | null;
  primary_color: string | null;
  [column: string]: unknown;
}

export function useAdminWorkspaceDetail(workspaceId: string | null) {
  return useQuery({
    queryKey: ['admin-workspace-detail', workspaceId],
    queryFn: () => adminFetch<{
      workspace: AdminWorkspaceRecord;
      members: Array<{ id: string; user_id: string; role: string; created_at: string; email: string; full_name: string | null; avatar_url?: string | null }>;
      owner?: { id: string; email: string | null; full_name: string | null; avatar_url?: string | null } | null;
      /** The workspace's logo, pasted or stored (derived by the server). */
      logo_url?: string | null;
      branding: AdminWorkspaceBranding | null;
      widget_settings: AdminWorkspaceWidgetSettings | null;
      contact_count: number;
      conversation_count: number;
    }>(`/api/admin/management/workspaces/${workspaceId}`),
    enabled: !!workspaceId,
  });
}

/**
 * Queues the deletion (202): the server's worker empties the storage, then
 * the database. useAdminWorkspaceDeletion follows it.
 */
export function useAdminDeleteWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (workspaceId: string) =>
      adminFetch(`/api/admin/management/workspaces/${workspaceId}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-workspace-deletion'] });
      qc.invalidateQueries({ queryKey: ['admin-workspaces'] });
      qc.invalidateQueries({ queryKey: ['admin-workspace-count'] });
      qc.invalidateQueries({ queryKey: ['admin-workspace-detail'] });
    },
  });
}

export interface AdminWorkspaceDeletionJob {
  id: string;
  status: 'pending' | 'storage_cleanup' | 'db_cleanup' | 'completed' | 'failed';
  error_message: string | null;
}

/** The latest deletion job of a workspace, read again until it ends. */
export function useAdminWorkspaceDeletion(workspaceId: string | null) {
  return useQuery({
    queryKey: ['admin-workspace-deletion', workspaceId],
    queryFn: async () => {
      const { job } = await adminFetch<{ job: AdminWorkspaceDeletionJob | null }>(
        `/api/admin/management/workspaces/${workspaceId}/deletion-status`,
      );
      return job ?? null;
    },
    enabled: !!workspaceId,
    refetchInterval: (q) => (['completed', 'failed'].includes(q.state.data?.status ?? '') ? false : 5_000),
  });
}

/** Starts a failed deletion again, from where it stopped. */
export function useAdminRetryWorkspaceDeletion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (workspaceId: string) =>
      adminFetch(`/api/admin/management/workspaces/${workspaceId}/deletion-retry`, { method: 'POST' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin-workspace-deletion'] }),
  });
}

export function useAdminUserRoles(userId: string) {
  return useQuery({
    queryKey: ['admin-user-roles', userId],
    queryFn: async () => {
      const { roles } = await adminFetch<{ roles: Array<{ role: string; [column: string]: unknown }> }>(`/api/admin/management/users/${userId}/roles`);
      return roles;
    },
    enabled: !!userId,
  });
}

export function useAssignRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: 'admin' | 'moderator' | 'user' }) =>
      adminFetch(`/api/admin/management/users/${userId}/roles`, {
        method: 'POST',
        body: JSON.stringify({ role }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-user-roles'] });
      qc.invalidateQueries({ queryKey: ['admin-profiles'] });
    },
  });
}

export function useRemoveRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: 'admin' | 'moderator' | 'user' }) =>
      adminFetch(`/api/admin/management/users/${userId}/roles/${role}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-user-roles'] });
    },
  });
}

export function useBootstrapAdmin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const { promoted } = await adminFetch<{ promoted: boolean }>('/api/admin-status/bootstrap', { method: 'POST' });
      return promoted;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['global-admin'] });
    },
  });
}

export function useAdminFeatureFlags() {
  return useQuery({
    queryKey: ['admin-feature-flags'],
    queryFn: async () => {
      const { flags } = await adminFetch<{ flags: Array<{ id: string; key: string; description: string | null; enabled: boolean | null; [column: string]: unknown }> }>('/api/admin/management/feature-flags');
      return flags;
    },
  });
}

export interface AdminAuditLogRow {
  id: string;
  workspace_id: string | null;
  user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  old_value: unknown;
  new_value: unknown;
  ip_address: string | null;
  created_at: string;
  actor_email: string | null;
  actor_name: string | null;
  workspace_name: string | null;
}

export interface AdminAuditLogFilters {
  limit?: number;
  offset?: number;
  search?: string;
  /** The rows' names whose words on the page hold `search`, by commas. */
  searchActions?: string;
  searchEntityTypes?: string;
  /** One name, or the several that read the same, by commas. */
  action?: string;
  entityType?: string;
  from?: string;
  to?: string;
}

export function useAdminAuditLogs(filters: AdminAuditLogFilters = {}) {
  const { limit = 50, offset = 0, search = '', searchActions = '', searchEntityTypes = '', action = '', entityType = '', from = '', to = '' } = filters;
  return useQuery({
    queryKey: ['admin-audit-logs', limit, offset, search, searchActions, searchEntityTypes, action, entityType, from, to],
    queryFn: async () => {
      const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
      if (search) params.set('search', search);
      if (searchActions) params.set('searchActions', searchActions);
      if (searchEntityTypes) params.set('searchEntityTypes', searchEntityTypes);
      if (action) params.set('action', action);
      if (entityType) params.set('entityType', entityType);
      if (from) params.set('from', from);
      if (to) params.set('to', to);
      return adminFetch<{
        logs: AdminAuditLogRow[];
        total: number;
        facets: { actions: string[]; entityTypes: string[] };
      }>(`/api/admin/management/audit-logs?${params}`);
    },
    placeholderData: (prev) => prev,
  });
}


export function useAdminRuntimeConfig() {
  return useQuery({
    queryKey: ['admin-runtime-config'],
    queryFn: async () => {
      const { config } = await adminFetch<{ config: Array<{ key: string; value: unknown; [column: string]: unknown }> }>('/api/admin/management/runtime-config');
      return config;
    },
  });
}
