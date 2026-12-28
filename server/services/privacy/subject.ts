/**
 * What belongs to the subject of a privacy job, read the same way for the
 * export and the erasure.
 *
 * A browser can be shared: its visitor id is then linked to more than one
 * contact (identity_merges keeps the older link). A session, conversation,
 * call or callback that names another contact is that contact's, whatever
 * visitor id or session it came through. A visitor id another contact has
 * now does not stand for the subject: what carries only that id (a visit or
 * a chat with no contact, a nudge, a read marker) may be the other person's,
 * so it is left alone, and the job says how many such ids there were.
 *
 * Every read is paged by key to the end, and its error fails the job.
 */
import type { ServiceClient } from '../../supabase.js';
import { keyPage, readRowsByKey } from '../../lib/pagedRows.js';
import { filterValueList } from '../../lib/filterValues.js';
import type { ResolvedSubject } from './types.js';

export type Row = Record<string, unknown>;
type DbError = { code?: string; message?: string } | null | undefined;

/** conversation_attachments.uploaded_by_type of the person written to: 'visitor' in the widget, 'contact' in every channel. */
export const SUBJECT_UPLOADER_TYPES = ['visitor', 'contact'];

/** A table this database does not have (an older chain). */
export function relationMissing(error: DbError): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205';
}

/** Id lists in bounded slices (a long `in.(…)` filter stays a short request). */
export function slices<T>(ids: T[], size = 100): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Query = ReturnType<ReturnType<ServiceClient['from']>['select']>;

/**
 * Every row of `table` (its key is `id`) that one of `values` selects: `where`
 * adds the filter for one slice of them. Each row once, in the order of ids.
 */
export async function readAllBy(
  sb: ServiceClient,
  table: string,
  columns: string,
  values: string[],
  where: (query: Query, slice: string[]) => Query,
): Promise<Row[]> {
  const out = new Map<string, Row>();
  for (const slice of slices(values)) {
    const { data, error } = await readRowsByKey<Row>('id', (after, size) =>
      keyPage(where(sb.from(table).select(columns), slice), 'id', after, size) as unknown as PromiseLike<{ data: Row[] | null; error: DbError & object | null }>);
    if (relationMissing(error)) return [];
    if (error) throw new Error(`reading ${table} failed: ${error.message}`);
    for (const row of data) out.set(String(row.id), row);
  }
  return [...out.values()].sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
}

function merge(...lists: Row[][]): Row[] {
  return [...new Map(lists.flat().map((row) => [String(row.id), row])).values()];
}

const metadataOf = (row: Row): Row => (row.metadata && typeof row.metadata === 'object' ? row.metadata as Row : {});

/** Whether a row that names `contactId` may be the subject's: it names nobody, or the subject. */
function isOwn(subject: ResolvedSubject, contactId: unknown): boolean {
  return contactId === null || contactId === undefined || subject.contact_ids.includes(String(contactId));
}

/**
 * Which of `ids` another contact has now: their sessions name it (as the
 * widget reads it, visitorContact.ts), or, with no session that names
 * anybody, the newest link does.
 */
async function idsOfOthers(sb: ServiceClient, wsId: string, subject: ResolvedSubject, ids: string[]): Promise<Set<string>> {
  const linked = await readAllBy(sb, 'visitor_sessions', 'id,visitor_id,contact_id', ids, (q, slice) =>
    q.eq('workspace_id', wsId).filter('visitor_id', 'in', filterValueList(slice)).not('contact_id', 'is', null));
  const others = new Set(linked.filter((s) => !isOwn(subject, s.contact_id)).map((s) => String(s.visitor_id)));
  const named = new Set(linked.map((s) => String(s.visitor_id)));
  const merges = await readAllBy(sb, 'identity_merges', 'id,visitor_id,contact_id,merged_at', ids.filter((id) => !named.has(id)), (q, slice) =>
    q.eq('workspace_id', wsId).filter('visitor_id', 'in', filterValueList(slice)));
  const newest = new Map<string, Row>();
  for (const m of merges) {
    const known = newest.get(String(m.visitor_id));
    if (!known || Date.parse(String(m.merged_at)) > Date.parse(String(known.merged_at))) newest.set(String(m.visitor_id), m);
  }
  for (const [id, m] of newest) if (!isOwn(subject, m.contact_id)) others.add(id);
  return others;
}

/** The subject's visitor sessions; `columns` includes id, contact_id and visitor_id. */
export async function readSubjectSessions(sb: ServiceClient, wsId: string, subject: ResolvedSubject, columns: string): Promise<Row[]> {
  const byVisitor = await readAllBy(sb, 'visitor_sessions', columns, subject.visitor_ids, (q, ids) =>
    q.eq('workspace_id', wsId).filter('visitor_id', 'in', filterValueList(ids)));
  const byContact = await readAllBy(sb, 'visitor_sessions', columns, subject.contact_ids, (q, ids) =>
    q.eq('workspace_id', wsId).in('contact_id', ids));
  const others = await idsOfOthers(sb, wsId, subject, subject.visitor_ids);
  return merge(byVisitor, byContact).filter((s) => isOwn(subject, s.contact_id) && (s.contact_id != null || !others.has(String(s.visitor_id))));
}

/** The visitor ids of the subject (resolved, and of their sessions): those that stand for them alone, and those another contact has now. */
export async function subjectVisitorIds(sb: ServiceClient, wsId: string, subject: ResolvedSubject, sessions: Row[]): Promise<{ own: string[]; shared: string[] }> {
  const ids = [...new Set([...subject.visitor_ids, ...sessions.map((s) => s.visitor_id).filter(Boolean).map(String)])];
  const others = await idsOfOthers(sb, wsId, subject, ids);
  return { own: ids.filter((id) => !others.has(id)), shared: ids.filter((id) => others.has(id)) };
}

/** The subject's conversations: with their contact, from their sessions, or carrying their visitor id only. `columns` includes id and contact_id. */
export async function readSubjectConversations(
  sb: ServiceClient, wsId: string, subject: ResolvedSubject, links: Omit<SubjectLinks, 'conversationIds'>, columns: string,
): Promise<Row[]> {
  const byContact = await readAllBy(sb, 'conversations', columns, subject.contact_ids, (q, ids) =>
    q.eq('workspace_id', wsId).in('contact_id', ids));
  const bySession = await readAllBy(sb, 'conversations', columns, links.sessionIds, (q, ids) =>
    q.eq('workspace_id', wsId).in('visitor_session_id', ids));
  const byVisitor = await readAllBy(sb, 'conversations', columns, links.visitorIds, (q, ids) =>
    q.eq('workspace_id', wsId).filter('metadata->>visitor_id', 'in', filterValueList(ids)));
  return merge(byContact, bySession, byVisitor).filter((c) => isOwn(subject, c.contact_id));
}

export interface SubjectLinks {
  visitorIds: string[];
  sessionIds: string[];
  conversationIds: string[];
}

/**
 * The subject's calls: in one of their conversations or sessions, or made
 * with their contact, visitor id or e-mail. `columns` includes id and metadata.
 */
export async function readSubjectCalls(sb: ServiceClient, wsId: string, subject: ResolvedSubject, links: SubjectLinks, columns: string): Promise<Row[]> {
  const read = (values: string[], where: (q: Query, ids: string[]) => Query) =>
    readAllBy(sb, 'call_sessions', columns, values, (q, ids) => where(q.eq('workspace_id', wsId), ids));
  const found = merge(
    await read(links.conversationIds, (q, ids) => q.eq('context_type', 'conversation').in('context_id', ids)),
    await read(links.sessionIds, (q, ids) => q.in('visitor_session_id', ids)),
    await read(subject.contact_ids, (q, ids) => q.in('metadata->>contact_id', ids)),
    await read(links.visitorIds, (q, ids) => q.filter('metadata->>visitor_id', 'in', filterValueList(ids))),
    await read(subject.emails, (q, ids) => q.filter('visitor_email', 'in', filterValueList(ids))),
  );
  return found.filter((c) => isOwn(subject, metadataOf(c).contact_id));
}

/** The subject's callback requests, found like their calls. `columns` includes id, contact_id and metadata. */
export async function readSubjectCallbacks(sb: ServiceClient, wsId: string, subject: ResolvedSubject, links: SubjectLinks, columns: string): Promise<Row[]> {
  const read = (values: string[], where: (q: Query, ids: string[]) => Query) =>
    readAllBy(sb, 'callback_requests', columns, values, (q, ids) => where(q.eq('workspace_id', wsId), ids));
  const found = merge(
    await read(links.conversationIds, (q, ids) => q.in('conversation_id', ids)),
    await read(links.sessionIds, (q, ids) => q.in('visitor_session_id', ids)),
    await read(subject.contact_ids, (q, ids) => q.in('contact_id', ids)),
    await read(links.visitorIds, (q, ids) => q.filter('metadata->>visitor_id', 'in', filterValueList(ids))),
    await read(subject.emails, (q, ids) => q.filter('contact_email', 'in', filterValueList(ids))),
  );
  return found.filter((c) => isOwn(subject, c.contact_id) && isOwn(subject, metadataOf(c).contact_id));
}

/** What the subject answered in the widget's forms: with their contact, under their visitor id, or in one of their conversations. `columns` includes id and contact_id. */
export async function readSubjectFormSubmissions(sb: ServiceClient, wsId: string, subject: ResolvedSubject, links: SubjectLinks, columns: string): Promise<Row[]> {
  const read = (values: string[], where: (q: Query, ids: string[]) => Query) =>
    readAllBy(sb, 'widget_form_submissions', columns, values, (q, ids) => where(q.eq('workspace_id', wsId), ids));
  return merge(
    await read(subject.contact_ids, (q, ids) => q.in('contact_id', ids)),
    await read(links.visitorIds, (q, ids) => q.filter('visitor_id', 'in', filterValueList(ids))),
    await read(links.conversationIds, (q, ids) => q.in('conversation_id', ids)),
  ).filter((s) => isOwn(subject, s.contact_id));
}

/**
 * The subject's ways through the widget's guided flows: under their visitor id,
 * or in one of their conversations. A run names no contact, so one that led to
 * somebody else's conversation is that person's. `columns` includes id and
 * conversation_id.
 */
export async function readSubjectFlowRuns(sb: ServiceClient, wsId: string, links: SubjectLinks, columns: string): Promise<Row[]> {
  const read = (values: string[], where: (q: Query, ids: string[]) => Query) =>
    readAllBy(sb, 'widget_flow_runs', columns, values, (q, ids) => where(q.eq('workspace_id', wsId), ids));
  const theirs = new Set(links.conversationIds);
  return merge(
    (await read(links.visitorIds, (q, ids) => q.filter('visitor_id', 'in', filterValueList(ids))))
      .filter((run) => !run.conversation_id || theirs.has(String(run.conversation_id))),
    await read(links.conversationIds, (q, ids) => q.in('conversation_id', ids)),
  );
}

/** The tickets of the subject's conversations: whose a ticket is follows from whose the conversation is. `columns` includes id. */
export const readSubjectTickets = (sb: ServiceClient, wsId: string, links: Pick<SubjectLinks, 'conversationIds'>, columns: string): Promise<Row[]> =>
  readAllBy(sb, 'visitor_tickets', columns, links.conversationIds, (q, ids) => q.eq('workspace_id', wsId).in('conversation_id', ids));
