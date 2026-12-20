/**
 * Super Admin → Users: the faces of the people and workspaces listed.
 *
 * A profile photo is stored as `profiles.avatar_storage_key` and its link is
 * derived for whichever storage provider holds it (services/storage/
 * urlResolver.ts); the admin RPCs only carry the old `avatar_url` column,
 * which nothing writes any more, so the list showed no photos. A workspace
 * logo lives on `workspace_branding` (a pasted URL or one of our keys), as
 * GET /api/workspaces resolves it.
 *
 * Both are best effort: a failed lookup leaves the row as the RPC gave it
 * (the silhouette or the workspace mark is drawn), never an error.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../../config.js';
import { createStorageUrlResolver, hydrateUserAvatars, type StorageUrlResolver } from '../storage/urlResolver.js';

type Row = Record<string, unknown>;

/** `workspace id -> logo link` for the given workspaces. */
export async function workspaceLogoMap(
  resolver: StorageUrlResolver,
  sb: SupabaseClient,
  workspaceIds: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (workspaceIds.length === 0) return out;
  const { data, error } = await sb
    .from('workspace_branding')
    .select('workspace_id, logo_url, logo_storage_key')
    .in('workspace_id', workspaceIds);
  if (error || !Array.isArray(data)) return out;
  if (data.some((r) => (r as Row).logo_storage_key)) await resolver.prewarmWorkspaces(workspaceIds);
  for (const row of data as Row[]) {
    const id = String(row.workspace_id);
    const pasted = typeof row.logo_url === 'string' && row.logo_url.trim() ? row.logo_url.trim() : null;
    const url = pasted || (await resolver.workspace(id, (row.logo_storage_key as string | null) ?? null));
    if (url) out.set(id, url);
  }
  return out;
}

/** `user id -> photo link` for the users who have one. */
async function userPhotoMap(
  resolver: StorageUrlResolver,
  sb: SupabaseClient,
  userIds: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (userIds.length === 0) return out;
  const { data, error } = await sb.from('profiles').select('id, avatar_storage_key').in('id', userIds);
  if (error || !Array.isArray(data)) return out;
  for (const row of await hydrateUserAvatars(resolver, data as Array<{ id: string; avatar_storage_key?: string | null }>)) {
    if (row.id && row.avatar_url) out.set(String(row.id), row.avatar_url);
  }
  return out;
}

/**
 * The list: each row gets its photo in `avatar_url` and, when the user owns a
 * workspace with a logo, the logo of their oldest one in `workspace_logo_url`.
 */
export async function attachUserListFaces(
  config: ServerConfig,
  sb: SupabaseClient,
  rows: Row[],
): Promise<Row[]> {
  try {
    const ids = rows.map((r) => String(r.id ?? '')).filter(Boolean);
    if (ids.length === 0) return rows;
    const resolver = createStorageUrlResolver(config);
    const photos = await userPhotoMap(resolver, sb, ids);

    const firstOwned = new Map<string, string>();
    const { data: owned, error } = await sb
      .from('workspaces')
      .select('id, owner_id, created_at')
      .in('owner_id', ids)
      .order('created_at', { ascending: true });
    if (!error && Array.isArray(owned)) {
      for (const w of owned as Row[]) {
        const owner = String(w.owner_id);
        if (!firstOwned.has(owner)) firstOwned.set(owner, String(w.id));
      }
    }
    const logos = await workspaceLogoMap(resolver, sb, [...new Set(firstOwned.values())]);

    for (const row of rows) {
      const id = String(row.id ?? '');
      row.avatar_url = photos.get(id) ?? row.avatar_url ?? null;
      const ws = firstOwned.get(id);
      row.workspace_logo_url = (ws && logos.get(ws)) || null;
    }
  } catch {
    // Best effort (see the header).
  }
  return rows;
}

/** One user: their photo, and each of their workspaces' logo in `logo_url`. */
export async function attachUserDetailFaces(
  config: ServerConfig,
  sb: SupabaseClient,
  userId: string,
  detail: { profile?: Row | null; workspaces?: Row[] | null },
): Promise<void> {
  try {
    const resolver = createStorageUrlResolver(config);
    if (detail.profile) {
      const photos = await userPhotoMap(resolver, sb, [userId]);
      detail.profile.avatar_url = photos.get(userId) ?? detail.profile.avatar_url ?? null;
    }
    const workspaces = Array.isArray(detail.workspaces) ? detail.workspaces : [];
    const logos = await workspaceLogoMap(resolver, sb, workspaces.map((w) => String(w.id ?? '')).filter(Boolean));
    for (const w of workspaces) w.logo_url = logos.get(String(w.id)) ?? null;
  } catch {
    // Best effort (see the header).
  }
}
