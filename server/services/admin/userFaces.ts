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
  const pastedOf = (row: Row) => (typeof row.logo_url === 'string' && row.logo_url.trim() ? row.logo_url.trim() : null);
  // Only a stored logo needs its workspace's storage provider (two reads
  // each): look those up together, and nothing for the rest.
  const stored = (data as Row[]).filter((row) => row.logo_storage_key && !pastedOf(row)).map((row) => String(row.workspace_id));
  if (stored.length > 0) await resolver.prewarmWorkspaces(stored);
  for (const row of data as Row[]) {
    const id = String(row.workspace_id);
    const url = pastedOf(row) || (await resolver.workspace(id, (row.logo_storage_key as string | null) ?? null));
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

/** `user id -> { full_name, avatar_url }` for the given users. */
async function userCardMap(
  resolver: StorageUrlResolver,
  sb: SupabaseClient,
  userIds: string[],
): Promise<Map<string, { full_name: string | null; avatar_url: string | null }>> {
  const out = new Map<string, { full_name: string | null; avatar_url: string | null }>();
  if (userIds.length === 0) return out;
  const { data, error } = await sb.from('profiles').select('id, full_name, avatar_storage_key').in('id', userIds);
  if (error || !Array.isArray(data)) return out;
  for (const row of await hydrateUserAvatars(resolver, data as Array<{ id: string; full_name?: string | null; avatar_storage_key?: string | null }>)) {
    out.set(String(row.id), { full_name: row.full_name ?? null, avatar_url: row.avatar_url ?? null });
  }
  return out;
}

/**
 * Super Admin → Workspaces, the list: each row gets its logo in `logo_url`
 * and its owner's name and photo (`owner_full_name`, `owner_avatar_url`).
 */
export async function attachWorkspaceListFaces(
  config: ServerConfig,
  sb: SupabaseClient,
  rows: Row[],
): Promise<Row[]> {
  try {
    if (rows.length === 0) return rows;
    const { data: states } = await sb.from('workspaces').select('id, status').in('id', rows.map((r) => String(r.id ?? '')).filter(Boolean));
    const statusOf = new Map(((states ?? []) as Row[]).map((r) => [String(r.id), r.status]));
    for (const row of rows) row.status = statusOf.get(String(row.id)) ?? null;
    const resolver = createStorageUrlResolver(config);
    const logos = await workspaceLogoMap(resolver, sb, rows.map((r) => String(r.id ?? '')).filter(Boolean));
    const owners = await userCardMap(resolver, sb, [...new Set(rows.map((r) => String(r.owner_id ?? '')).filter(Boolean))]);
    for (const row of rows) {
      row.logo_url = logos.get(String(row.id)) ?? null;
      const owner = owners.get(String(row.owner_id ?? ''));
      row.owner_full_name = owner?.full_name ?? null;
      row.owner_avatar_url = owner?.avatar_url ?? null;
    }
  } catch {
    // Best effort (see the header).
  }
  return rows;
}

/**
 * Finance → Accounts: each listed workspace's logo (`logo_url`), so the
 * accounts read like the Workspaces page. Best effort, as above.
 */
export async function attachAccountListLogos(
  config: ServerConfig,
  sb: SupabaseClient,
  rows: Row[],
): Promise<Row[]> {
  try {
    if (rows.length === 0) return rows;
    const ids = [...new Set(rows.map((r) => String(r.workspace_id ?? '')).filter(Boolean))];
    const logos = await workspaceLogoMap(createStorageUrlResolver(config), sb, ids);
    for (const row of rows) row.logo_url = logos.get(String(row.workspace_id)) ?? null;
  } catch {
    // Best effort (see the header).
  }
  return rows;
}

/**
 * Plans → Subscriptions: each row gets `workspace` (`id`, `name`, `slug`,
 * `logo_url`), so the list names the workspace instead of its id. Read in
 * batches of 200 ids; a workspace that is gone leaves `workspace` null. Best
 * effort: on any error the rows go out as they came.
 */
export async function attachSubscriptionWorkspaces(
  config: ServerConfig,
  sb: SupabaseClient,
  rows: Row[],
): Promise<Row[]> {
  try {
    const ids = [...new Set(rows.map((r) => String(r.workspace_id ?? '')).filter(Boolean))];
    if (ids.length === 0) return rows;
    const named = new Map<string, { name: string | null; slug: string | null }>();
    const logos = new Map<string, string>();
    const resolver = createStorageUrlResolver(config);
    for (let i = 0; i < ids.length; i += 200) {
      const batch = ids.slice(i, i + 200);
      const { data, error } = await sb.from('workspaces').select('id, name, slug').in('id', batch);
      if (error) throw error;
      for (const w of (data ?? []) as Row[]) {
        named.set(String(w.id), {
          name: typeof w.name === 'string' ? w.name : null,
          slug: typeof w.slug === 'string' ? w.slug : null,
        });
      }
      for (const [id, url] of await workspaceLogoMap(resolver, sb, batch)) logos.set(id, url);
    }
    for (const row of rows) {
      const id = String(row.workspace_id ?? '');
      const w = named.get(id);
      row.workspace = w ? { id, name: w.name, slug: w.slug, logo_url: logos.get(id) ?? null } : null;
    }
  } catch {
    // Best effort (see the header).
  }
  return rows;
}

/** Finance → one account: its workspace's logo (`workspace.logo_url`). Best effort. */
export async function attachAccountDetailLogo(
  config: ServerConfig,
  sb: SupabaseClient,
  workspace: { id: string; logo_url?: string | null },
): Promise<void> {
  try {
    const logos = await workspaceLogoMap(createStorageUrlResolver(config), sb, [workspace.id]);
    workspace.logo_url = logos.get(workspace.id) ?? null;
  } catch {
    // Best effort (see the header).
  }
}

/**
 * One workspace: its logo (`logo_url`, whether pasted or stored), every
 * member's photo (`members[].avatar_url`) and the owner's photo.
 */
export async function attachWorkspaceDetailFaces(
  config: ServerConfig,
  sb: SupabaseClient,
  workspaceId: string,
  detail: { members?: Row[] | null; owner?: Row | null; logo_url?: string | null },
): Promise<void> {
  try {
    const resolver = createStorageUrlResolver(config);
    const logos = await workspaceLogoMap(resolver, sb, [workspaceId]);
    detail.logo_url = logos.get(workspaceId) ?? null;
    const members = Array.isArray(detail.members) ? detail.members : [];
    const ids = [...new Set([...members.map((m) => String(m.user_id ?? '')), String(detail.owner?.id ?? '')].filter(Boolean))];
    const cards = await userCardMap(resolver, sb, ids);
    for (const m of members) m.avatar_url = cards.get(String(m.user_id ?? ''))?.avatar_url ?? null;
    if (detail.owner) detail.owner.avatar_url = cards.get(String(detail.owner.id ?? ''))?.avatar_url ?? null;
  } catch {
    // Best effort (see the header).
  }
}
