/**
 * Members of one workspace who never see each other (owner, 2026-11-04: one
 * new member must not see one colleague, and that colleague must not see them
 * either).
 *
 * A pair in `workspace_member_hidden_pairs` (migration 295) hides the two
 * members from each other, both ways, on every surface a member is shown to
 * a teammate:
 *   - the team chat: the colleague list (web panel, iPhone, Android), the
 *     thread and sending (as if the other were not a member);
 *   - colleague calls: neither can ring the other;
 *   - the team list (GET /api/workspace-members) and the team's presence
 *     (GET /api/availability/team/:workspaceId), for the two of them only;
 *   - the call center's desk (its presence, status and department lists) and
 *     handing a call on (as if the other were not a member), and the Inbox's
 *     department directory (who is in each);
 *   - the operator activity report (GET /api/operator-activity/:id/stats),
 *     when one of the two is an admin who opens it;
 *   - the app icon's badge (push/recipients.ts): a hidden colleague's unread
 *     lines are not counted, since the reader cannot open that thread.
 * Everyone else, the owner and admins included, still sees both. A pair
 * goes with either membership (ON DELETE CASCADE).
 *
 * The rule is this file. Before migration 295 there are no pairs (the table
 * is missing, nobody is hidden); any other failed read throws, so a list is
 * never served on a guess.
 */
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';

const TABLE = 'workspace_member_hidden_pairs';

type PairRow = { user_a: string; user_b: string };

/**
 * An id as the database writes it. A uuid compares equal there in either
 * letter case; here the ids are compared as text, so the rule reads one form.
 */
function canonicalId(id: string): string {
  return id.toLowerCase();
}

/** The table is not there yet (migration 295 not applied). */
function isMissingTable(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null | undefined;
  const code = String(e?.code ?? '');
  if (code !== '42P01' && code !== 'PGRST205') return false;
  return String(e?.message ?? '').includes(TABLE);
}

/**
 * The members of [workspaceId] hidden from [userId] (and who [userId] is
 * hidden from: a pair works both ways). Empty for nearly everyone.
 */
export async function hiddenMembersFor(
  config: ServerConfig,
  workspaceId: string,
  userId: string,
): Promise<Set<string>> {
  const hidden = new Set<string>();
  if (!workspaceId || !userId) return hidden;
  // A workspace has a handful of pairs at most: read them all, keep [userId]'s.
  const { data, error } = await getServiceClient(config)
    .from(TABLE)
    .select('user_a, user_b')
    .eq('workspace_id', workspaceId);
  if (error) {
    if (isMissingTable(error)) return hidden;
    throw new Error(`team_visibility_read_failed: ${(error as { message?: string }).message ?? 'unknown'}`);
  }
  const me = canonicalId(userId);
  for (const row of (data ?? []) as PairRow[]) {
    if (row.user_a === me && row.user_b) hidden.add(row.user_b);
    else if (row.user_b === me && row.user_a) hidden.add(row.user_a);
  }
  return hidden;
}

/** Whether [a] and [b], members of [workspaceId], are hidden from each other. */
export async function areHiddenFromEachOther(
  config: ServerConfig,
  workspaceId: string,
  a: string,
  b: string,
): Promise<boolean> {
  if (!a || !b || canonicalId(a) === canonicalId(b)) return false;
  return (await hiddenMembersFor(config, workspaceId, a)).has(canonicalId(b));
}

/**
 * For each of [workspaceIds], the members hidden from [userId] (both ways).
 * Only workspaces where [userId] is in a pair are in the map, so it is empty
 * for nearly everyone. One read for every workspace, for the app icon's
 * badge (push/recipients.ts), which counts across a member's workspaces.
 */
export async function hiddenMembersByWorkspace(
  config: ServerConfig,
  workspaceIds: readonly string[],
  userId: string,
): Promise<Map<string, Set<string>>> {
  const byWorkspace = new Map<string, Set<string>>();
  const ids = [...new Set(workspaceIds.filter(Boolean))];
  if (!ids.length || !userId) return byWorkspace;
  const { data, error } = await getServiceClient(config)
    .from(TABLE)
    .select('workspace_id, user_a, user_b')
    .in('workspace_id', ids);
  if (error) {
    if (isMissingTable(error)) return byWorkspace;
    throw new Error(`team_visibility_read_failed: ${(error as { message?: string }).message ?? 'unknown'}`);
  }
  const me = canonicalId(userId);
  for (const row of (data ?? []) as Array<PairRow & { workspace_id: string }>) {
    const other = row.user_a === me ? row.user_b : row.user_b === me ? row.user_a : null;
    if (!other || !row.workspace_id) continue;
    const set = byWorkspace.get(row.workspace_id) ?? new Set<string>();
    set.add(other);
    byWorkspace.set(row.workspace_id, set);
  }
  return byWorkspace;
}
