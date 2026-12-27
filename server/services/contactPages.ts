/**
 * The contacts list a page at a time: `GET /api/contacts?limit=…`, for a
 * client that reads more as its list is scrolled. Without `limit` the route
 * answers with every contact, as before.
 *
 * A page is read by key (created_at, id) from the last row of the one before
 * it (index contacts_ws_created_id_idx), so the last page costs what the
 * first does, and a contact added meanwhile moves nothing.
 */
import { z } from 'zod';
import type { getServiceClient } from '../supabase.js';
import { beforeRow, parseThreadBefore } from '../lib/threadCursor.js';

export const CONTACTS_PAGE_MAX = 100;

const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(CONTACTS_PAGE_MAX),
  shelf: z.enum(['all', 'known', 'anonymous']).default('all'),
  q: z.string().trim().max(200).default(''),
});

export interface ContactsPageRequest {
  limit: number;
  /** Everybody, those who left a name, an address or a number, or the others. */
  shelf: 'all' | 'known' | 'anonymous';
  /** Words to find in the name, the address, the number or the code. */
  q: string;
  before: { createdAt: string; id: string } | null;
}

/** Null when no page was asked for, 'invalid' when what was asked is malformed. */
export function parseContactsPage(query: Record<string, unknown>): ContactsPageRequest | null | 'invalid' {
  if (query.limit === undefined) return null;
  const parsed = pageQuery.safeParse(query);
  const before = parseThreadBefore(query.before, query.before_id);
  if (!parsed.success || before === 'invalid') return 'invalid';
  return { limit: parsed.data.limit, shelf: parsed.data.shelf, q: parsed.data.q, before };
}

/**
 * The text anywhere in a column, as a quoted `.or()` value: never filter
 * syntax, and no wildcard but an asterisk typed, which has no spelling of its
 * own there and stands for any one character.
 */
function containing(text: string): string {
  const literal = text.replace(/[\\%_*]/g, (m) => (m === '*' ? '_' : `\\${m}`));
  return `"*${literal.replace(/[\\"]/g, (m) => `\\${m}`)}*"`;
}

type Client = ReturnType<typeof getServiceClient>;
type ContactRow = Record<string, unknown> & { id: string; workspace_id: string; created_at?: string };

const SAYS_WHO = ['name', 'email', 'phone'] as const;

/** Narrowed to a shelf: a blank field says as little as an empty one. */
function onShelf<Q extends { or(filters: string): Q }>(query: Q, shelf: ContactsPageRequest['shelf']): Q {
  if (shelf === 'known') return query.or(SAYS_WHO.map((c) => `${c}.neq.""`).join(','));
  if (shelf === 'anonymous') return SAYS_WHO.reduce((q, c) => q.or(`${c}.is.null,${c}.eq.""`), query);
  return query;
}

export async function readContactsPage(
  sb: Client,
  workspaceId: string,
  page: ContactsPageRequest,
): Promise<{ rows: ContactRow[]; next: { before: string; before_id: string } | null; error: { message: string } | null }> {
  let query = onShelf(sb.from('contacts').select('*').eq('workspace_id', workspaceId), page.shelf);
  if (page.q) {
    const like = containing(page.q);
    query = query.or([...SAYS_WHO, 'visitor_code'].map((c) => `${c}.ilike.${like}`).join(','));
  }
  if (page.before) query = beforeRow(query, page.before.createdAt, page.before.id);
  // One more than asked for says whether there is another page.
  const { data, error } = await query
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(page.limit + 1);
  if (error) return { rows: [], next: null, error };
  const read = (data || []) as ContactRow[];
  const rows = read.slice(0, page.limit);
  const last = rows[rows.length - 1];
  const next = read.length > page.limit && last ? { before: String(last.created_at), before_id: last.id } : null;
  return { rows, next, error: null };
}

/** How many there are and how many said who they are, for the head of the list. */
export async function countContacts(
  sb: Client,
  workspaceId: string,
): Promise<{ all: number; known: number; anonymous: number } | null> {
  const count = (shelf: ContactsPageRequest['shelf']) =>
    onShelf(sb.from('contacts').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId), shelf);
  const [all, known] = await Promise.all([count('all'), count('known')]);
  if (all.error || known.error || all.count === null || known.count === null) return null;
  return { all: all.count, known: known.count, anonymous: Math.max(0, all.count - known.count) };
}
