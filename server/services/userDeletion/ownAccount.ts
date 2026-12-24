/**
 * What deleting a person's account means outside the database, for every way
 * to it: DELETE /api/account, the privacy page's "Delete my account"
 * (services/privacy/anonymizer.ts) and a Super Admin's deletion (worker.ts).
 *
 * The rows go in one transaction (delete_own_account, or admin_delete_user;
 * migrations 316 and 413). The files under users/<id>/ are left to the
 * deletion worker by a job that transaction writes (317c).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { publishCacheInvalidation } from '../../lib/cacheBus.js';
import { invalidateDepartmentCache } from '../calls/departments.js';
import { takeMemberOutOfCalls } from '../calls/memberCalls.js';
import { afterMemberReleased, releasedConversationIds } from '../chatRouting.js';
import { runInBackground } from '../jobs/background.js';
import { disconnectMember } from '../realtime/memberConnections.js';
import { deleteFile } from '../storage/index.js';

/** The object of an avatar only its old `avatars/<userId>/...` URL names, and the workspace it was written through. */
export async function legacyAvatarFile(
  config: ServerConfig,
  userId: string,
  avatarUrl: string | null | undefined,
): Promise<{ workspaceId: string; key: string } | null> {
  if (!avatarUrl) return null;
  const idx = avatarUrl.indexOf(`/avatars/${userId}/`);
  if (idx < 0) return null;
  // Such a photo was written through the person's first workspace.
  const { data } = await getServiceClient(config)
    .from('workspace_members')
    .select('workspace_id, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  const workspaceId = (data as { workspace_id?: string } | null)?.workspace_id;
  return workspaceId ? { workspaceId, key: avatarUrl.slice(idx + 1) } : null; // without the leading slash
}

/**
 * The rest of the platform hears that the person is gone: their name leaves
 * every widget's team stack on every process, no open connection of theirs
 * outlives the account, and in each workspace they were in the seat is free
 * and their open chats are announced and routed again, as for a member who is
 * removed. `result` is the deletion function's answer; one
 * from before migration 413 names no workspace. The routing runs in the
 * background, and nothing here throws.
 */
export function announceAccountDeleted(config: ServerConfig, userId: string, result: unknown): void {
  const named = (result as { workspaces_left?: unknown } | null)?.workspaces_left;
  const left = (Array.isArray(named) ? named : []) as Array<{ workspace_id: string; released_conversation_ids?: unknown }>;
  for (const { workspace_id } of left) invalidateDepartmentCache(workspace_id);
  publishCacheInvalidation([
    `user:${userId}`,
    ...left.flatMap(({ workspace_id }) => [`entitlements:${workspace_id}`, `widget:${workspace_id}`]),
  ]);
  void disconnectMember(config, userId);
  for (const { workspace_id, released_conversation_ids } of left) {
    const conversationIds = releasedConversationIds(released_conversation_ids);
    if (!conversationIds.length) continue;
    runInBackground('account-delete', () =>
      afterMemberReleased(config, { workspaceId: workspace_id, userId, conversationIds, method: 'member_removed' }));
  }
}

export type OwnAccountDeletion = { ok: true } | { ok: false; error: 'owns_workspaces' | 'last_platform_admin' };

type Refusal = Extract<OwnAccountDeletion, { ok: false }>['error'];

/** What delete_own_account would refuse now. It stays the judge: a read that failed refuses nothing. */
async function foreseenRefusal(config: ServerConfig, userId: string): Promise<Refusal | null> {
  const sb = getServiceClient(config);
  const [owned, admins] = await Promise.all([
    sb.from('workspaces').select('id').eq('owner_id', userId).limit(1),
    sb.from('user_roles').select('user_id').eq('role', 'admin').limit(2),
  ]);
  if (!owned.error && owned.data?.length) return 'owns_workspaces';
  if (!admins.error && admins.data?.length && admins.data.every((row) => row.user_id === userId)) return 'last_platform_admin';
  return null;
}

/**
 * A person's own account, whole or not at all. The caller has checked who
 * asks. A refusal changes nothing; a failure (which throws), or a refusal
 * nobody could foresee, nothing but the calls they are in. An account that is
 * gone already is `ok`: deleted is what was asked for.
 */
export async function deleteOwnAccount(config: ServerConfig, userId: string): Promise<OwnAccountDeletion> {
  const sb = getServiceClient(config);

  // Asked before their calls are touched.
  const refusal = await foreseenRefusal(config, userId);
  if (refusal) return { ok: false, error: refusal };

  // Their colleague calls end now, while the account the calls name still
  // exists: the colleague's phones stop ringing, or the colleague is not left
  // in an empty room (docs/operations/TEAM_CALLS.md). They leave the visitor
  // calls they are in too. Best effort: a failed read never keeps an account
  // somebody asked to delete.
  await takeMemberOutOfCalls(config, userId, null);

  // A photo from before the key column is outside users/<id>/, and only these
  // rows say where it is.
  const { data: photo } = await sb.from('profiles').select('avatar_url').eq('id', userId).maybeSingle();
  const legacyPhoto = await legacyAvatarFile(config, userId, (photo as { avatar_url?: string | null } | null)?.avatar_url);

  const { data, error } = await sb.rpc('delete_own_account', { _user_id: userId });
  if (error) throw new Error(`delete_own_account failed: ${error.message}`);
  const result = data as { ok?: boolean; error?: string } | null;
  if (!result?.ok) {
    if (result?.error === 'owns_workspaces' || result?.error === 'last_platform_admin') return { ok: false, error: result.error };
    if (result?.error !== 'user_not_found') throw new Error(`delete_own_account refused: ${result?.error ?? 'unknown'}`);
  }

  announceAccountDeleted(config, userId, result);
  if (legacyPhoto) {
    runInBackground('account-delete', () => deleteFile(config, legacyPhoto.workspaceId, legacyPhoto.key, { allowLegacyKey: true }));
  }
  return { ok: true };
}
