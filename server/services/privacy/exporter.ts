/**
 * Privacy export executor.
 *
 * Builds a single ZIP per job containing:
 *   manifest.json          — job metadata, schema version, scope, sha256 placeholder
 *   contacts.json          — subject contact row (if any)
 *   visitor_sessions.json  — session rows linked to subject
 *   page_views.json        — the pages of those sessions (visitor_page_views)
 *   analytics_events.json  — web analytics events of those sessions
 *   smart_events.json      — Smart Engagement events of the subject's visitor ids
 *   ai_nudges.json         — AI proactive nudges written for them
 *   store_links.json       — store customer links of their visitor ids
 *   conversations.json     — conversation rows
 *   messages.json          — messages with sender_type + visibility
 *   events.json            — conversation_events for the conversations
 *   calls.json             — their calls: times, what they typed, their rating
 *   call_recordings.json   — which of those calls were recorded (no media)
 *   callback_requests.json — the callbacks they asked for
 *   form_submissions.json  — what they answered in the widget's forms, the
 *                            sentences they agreed to included
 *   flow_runs.json         — what they chose in the widget's guided flows
 *   tickets.json           — the subject and the reference of the tickets they
 *                            opened in the widget (what they wrote in one is
 *                            in messages.json)
 *   contact_verifications.json
 *   identity_merges.json
 *   email_logs.json
 *   notes.json             — only if scope.include_notes === true
 *   profile.json           — for user-subject only
 *   memberships.json       — for user-subject only
 *   audit_logs.json        — for user-subject only (self-scoped)
 *   sessions.json          — for user-subject only: their sessions, when, from
 *                            where and in which browser or app
 *   sign_ins.json          — for user-subject only: the sign-ins to their
 *                            address, the refused ones too, when and from where
 *   attachments_index.json — every file the subject sent; `exported_as` is null
 *                            for one that is not in the archive
 *   attachments/<id>__<safe-name>  — those files, up to EXPORT_ATTACHMENT_BUDGET
 *   README.txt             — explanation
 *
 * Workspace scoping is enforced on every query: WHERE workspace_id = $job.workspace_id
 * AND <subject filter from resolved identity>.
 *
 * The archive is handed to the person: the team's side of it is left out or
 * pseudonymized. Contacts, conversations, calls and timeline events go
 * through a list of what is written, never the whole row; the team's notes
 * (on the contact, in a chat, their preview in the timeline) are there only
 * with scope.include_notes, and a line only the team sees never is.
 *
 * What is the subject's is decided in subject.ts, as for the erasure. Every
 * list is read to its end (a read is capped at DATABASE_MAX_ROWS).
 *
 * Every read's error fails the job (`rows`): an archive that leaves out what
 * could not be read would say less than the subject has. A table this
 * database does not have reads as empty.
 */

import * as crypto from 'crypto';
import type { ServerConfig } from '../../config.js';
import { getServiceClient, type ServiceClient } from '../../supabase.js';
import { findIdentityById } from '../auth/identity.js';
import { downloadFile } from '../storage/index.js';
import { ZipBuilder, eachSlice } from './zip.js';
import { readAllPages, type PagedRead } from './pagedRead.js';
import { isVisitorVisibleMessageMeta } from '../../routes/widgetAttachments.js';
import { filterValueList } from '../../lib/filterValues.js';
import { FLOW_RUN_COLUMNS, flowRunOf, readRevisionDocuments, saidPath } from '../widget/flows/runs.js';
import { flowAnswerLines } from '../../../shared/widgetFlows.js';
import {
  SUBJECT_UPLOADER_TYPES,
  UUID_RE,
  readAllBy,
  readSubjectCallbacks,
  readSubjectCalls,
  readSubjectConversations,
  readSubjectFlowRuns,
  readSubjectFormSubmissions,
  readSubjectSessions,
  readSubjectTickets,
  relationMissing,
  slices,
  subjectVisitorIds,
  type Row,
} from './subject.js';
import type {
  PrivacyJobRow,
  PrivacyJobScope,
  ResolvedSubject,
} from './types.js';

const SCHEMA_VERSION = '1.0.0';

/**
 * Attachment bytes in one archive: it is built in the memory of the process
 * that serves everybody, which holds about three copies of it at the end
 * (the files, the archive, its upload). What does not fit is listed in
 * attachments_index.json and counted in the manifest.
 */
export const EXPORT_ATTACHMENT_BUDGET = 100 * 1024 * 1024;

/** A read's rows; its error fails the export. */
function rows<T = Row>(what: string, result: { data: T[] | null; error: { code?: string; message?: string } | null }): T[] {
  if (result.error && !relationMissing(result.error)) throw new Error(`export: reading ${what} failed: ${result.error.message}`);
  return result.data || [];
}

/** Every row of a read, page by page (pagedRead.ts); its error fails the export. */
async function readAllRows(what: string, read: PagedRead<Row>): Promise<Row[]> {
  return rows(what, await readAllPages(read));
}

function safeFileName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'file';
}

function pseudonymizeOperatorId(id: string | null | undefined): string | null {
  if (!id) return null;
  const h = crypto.createHash('sha256').update(`operator:${id}`).digest('hex');
  return `operator_${h.slice(0, 12)}`;
}

function stripOperatorMetadata(value: unknown): Row {
  if (!value || typeof value !== 'object') return {};
  const meta = value as Row;
  // Operator messages must not leak internal-only metadata to a subject export.
  // Whitelist the only fields a contact would reasonably see in chat.
  const out: Row = {};
  if (meta.kind) out.kind = meta.kind; // e.g. 'reply', 'system'
  if (meta.attachments && Array.isArray(meta.attachments)) {
    out.attachments = meta.attachments.map((item: unknown) => {
      if (!item || typeof item !== 'object') return item;
      const a = item as Row;
      return { id: a.id, file_name: a.file_name, mime_type: a.mime_type, size_bytes: a.size_bytes };
    });
  }
  return out;
}

const pick = (row: Row, keys: string[]): Row => Object.fromEntries(keys.filter((k) => k in row).map((k) => [k, row[k]]));
const byTime = (a: Row, b: Row): number =>
  Date.parse(String(a.created_at)) - Date.parse(String(b.created_at)) || (String(a.id) < String(b.id) ? -1 : 1);
const metadataOf = (row: Row): Row => (row.metadata && typeof row.metadata === 'object' ? row.metadata as Row : {});

const CONTACT_COLUMNS = ['id', 'workspace_id', 'email', 'name', 'phone', 'avatar_url', 'tags', 'metadata', 'visitor_code', 'created_at', 'updated_at'];
const CONVERSATION_COLUMNS = ['id', 'workspace_id', 'contact_id', 'visitor_session_id', 'subject', 'status', 'created_at', 'updated_at'];
const CALL_COLUMNS = [
  'id', 'call_type', 'direction', 'state', 'created_at', 'started_at', 'connected_at', 'ended_at', 'duration_seconds',
  'visitor_name', 'visitor_email', 'visitor_phone', 'subject', 'page_url', 'page_title', 'visitor_session_id',
];
const CALLBACK_COLUMNS = [
  'id', 'channel', 'status', 'contact_id', 'conversation_id', 'visitor_session_id', 'contact_phone', 'contact_email', 'notes',
  'requested_at', 'scheduled_for', 'completed_at', 'cancelled_at', 'created_at',
];
const SUBMISSION_COLUMNS = [
  'id', 'placement', 'form_name', 'answers', 'language', 'revision', 'visitor_id', 'contact_id', 'conversation_id', 'message_id', 'created_at', 'updated_at',
];
const TICKET_COLUMNS = ['reference', 'subject', 'source', 'created_at', 'conversation_id'];
const ATTACHMENT_COLUMNS = ['id', 'conversation_id', 'message_id', 'file_name', 'mime_type', 'size_bytes', 'status', 'created_at'];
/** What an event says about the person or what they did; everything else in a payload is the team's. */
const EVENT_PAYLOAD_KEYS = [
  'source', 'channel', 'method', 'contact_id', 'visitor_id', 'visitor_session_id', 'message_id', 'attachment_id', 'file_name',
  'score', 'comment', 'contact_email', 'contact_phone', 'availability_state', 'duration_seconds',
];
/** The events that only concern the team's work. */
const NOTE_EVENTS = ['note_added', 'note_deleted'];

function exportedEvent(e: Row, includeNotes: boolean): Row {
  const type = String(e.event_type);
  const payload = (e.payload && typeof e.payload === 'object' ? e.payload : {}) as Row;
  const out = pick(payload, includeNotes && NOTE_EVENTS.includes(type) ? [...EVENT_PAYLOAD_KEYS, 'note_id', 'preview'] : EVENT_PAYLOAD_KEYS);
  if (['assigned', 'unassigned'].includes(type)) {
    out.from = pseudonymizeOperatorId(payload.from as string | null);
    out.to = pseudonymizeOperatorId(payload.to as string | null);
  } else if (['status_changed', 'resolved', 'reopened', 'closed'].includes(type)) {
    Object.assign(out, pick(payload, ['from', 'to']));
  }
  return {
    ...pick(e, ['id', 'conversation_id', 'event_type', 'actor_type', 'created_at']),
    actor_id: e.actor_type === 'visitor' ? e.actor_id : pseudonymizeOperatorId(e.actor_id as string | null),
    payload: out,
  };
}

/** The rows two columns select, each once. */
async function mergedReads(
  a: [string, string[]],
  b: [string, string[]],
  read: (column: string, values: string[]) => Promise<Row[]>,
): Promise<Row[]> {
  return [...new Map([...await read(...a), ...await read(...b)].map((row) => [String(row.id), row])).values()];
}

/** Their ways through the guided flows, with the questions and what they picked as the workspace wrote them. */
async function flowRunsOf(sb: ServiceClient, wsId: string, rows: Row[]): Promise<Row[]> {
  const runs = rows.map((row) => ({ row, run: flowRunOf(row) }));
  const documents = await readRevisionDocuments(sb, wsId, runs.map(({ run }) => run));
  const names = await readAllBy(sb, 'widget_flows', 'id, name', [...new Set(runs.map(({ run }) => run.flowId))],
    (q, ids) => q.eq('workspace_id', wsId).in('id', ids));
  return runs.map(({ row, run }) => {
    const doc = documents.get(`${run.flowId}:${run.revision}`);
    return {
      id: run.id, flow_name: names.find((f) => f.id === run.flowId)?.name ?? null, revision: run.revision, language: run.language,
      lines: doc ? flowAnswerLines(run.flowId, doc, saidPath(run)) : [], status: run.status, outcome: run.outcome,
      visitor_id: run.visitorId, conversation_id: run.conversationId, created_at: row.created_at, updated_at: row.updated_at,
    };
  });
}

/**
 * Run an export job. Returns { buffer, sha256 } — caller writes to storage.
 * Idempotent: relies on service-role reads only; does not mutate domain data.
 */
export async function buildExportZip(
  config: ServerConfig,
  job: PrivacyJobRow,
): Promise<{ buffer: Buffer; sha256: string; manifestSummary: Record<string, unknown> }> {
  const sb = getServiceClient(config);
  const subject: ResolvedSubject = job.resolved_identity || { contact_ids: [], visitor_ids: [], emails: [] };
  const scope: PrivacyJobScope = (job.scope as PrivacyJobScope) || {};
  const zip = new ZipBuilder();

  const summary: Record<string, number> = {};

  // ─── Helpers ────────────────────────────────────────────────────
  const writeJson = (name: string, value: unknown) => {
    zip.add(name, JSON.stringify(value, null, 2));
  };

  // ─── User-subject branch ────────────────────────────────────────
  if (job.subject_type === 'user') {
    const userId = job.subject_id;
    const { data: profile, error: profileErr } = await sb.from('profiles').select('*').eq('id', userId).maybeSingle();
    if (profileErr) throw new Error(`export: reading the profile failed: ${profileErr.message}`);
    writeJson('profile.json', profile || null);
    summary.profile = profile ? 1 : 0;

    const members = await readAllBy(sb, 'workspace_members', '*', [userId], (q, ids) => q.in('user_id', ids));
    writeJson('memberships.json', members);
    summary.memberships = members.length;

    const accountMembers = await readAllBy(sb, 'account_members', '*', [userId], (q, ids) => q.in('user_id', ids));
    writeJson('account_members.json', accountMembers);
    summary.account_members = accountMembers.length;

    const audit = await readAllRows('audit logs', (from, to) => sb
      .from('audit_logs')
      .select('id,workspace_id,entity_type,entity_id,action,old_value,new_value,created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(from, to));
    writeJson('audit_logs.json', audit);
    summary.audit_logs = audit.length;

    // Named columns: a session's row also holds what proves it. One a Super
    // Admin opened as this person ("Login as user") has that admin's address.
    const sessions = await readAllRows('sessions', (from, to) => sb
      .from('auth_sessions')
      .select('client_type,ip_address,user_agent,created_at,last_renewed_at,expires_at,revoked_at')
      .eq('user_id', userId)
      .is('impersonator_session_id', null)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(from, to));
    writeJson('sessions.json', sessions);
    summary.sessions = sessions.length;

    // The sign-ins are kept by address: from the day this account had it.
    const identity = await findIdentityById(config, userId);
    const address = identity?.email?.trim().toLowerCase();
    const signIns = identity && address
      ? await readAllRows('sign-ins', (from, to) => sb
        .from('login_attempts')
        .select('success,ip_address,created_at')
        .eq('email', address)
        .gte('created_at', identity.createdAt)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to))
      : [];
    writeJson('sign_ins.json', signIns);
    summary.sign_ins = signIns.length;
  } else {
    // ─── Contact / visitor branch (workspace-scoped) ──────────────
    if (!job.workspace_id) {
      throw new Error('contact/visitor jobs require workspace_id');
    }
    const wsId = job.workspace_id;

    // contact rows
    const contacts = (await readAllBy(sb, 'contacts', '*', subject.contact_ids, (q, ids) => q.eq('workspace_id', wsId).in('id', ids)))
      .map((c) => pick(c, scope.include_notes ? [...CONTACT_COLUMNS, 'notes'] : CONTACT_COLUMNS));
    writeJson('contacts.json', contacts);
    summary.contacts = contacts.length;

    // visitor sessions
    const visitorSessions = await readSubjectSessions(sb, wsId, subject, '*');
    writeJson('visitor_sessions.json', visitorSessions);
    summary.visitor_sessions = visitorSessions.length;

    // What the subject did on the site (P-02): the pages of their sessions
    // and the events, nudges and store links of their visitor ids.
    const sessionIds = visitorSessions.map((s) => String(s.id));
    const { own: visitorIds, shared } = await subjectVisitorIds(sb, wsId, subject, visitorSessions);
    summary.shared_visitor_ids_left_out = shared.length;
    const pageViews: Row[] = [];
    const analyticsEvents: Row[] = [];
    for (const ids of slices(sessionIds)) {
      pageViews.push(...await readAllRows('page views', (from, to) => sb
        .from('visitor_page_views')
        .select('id,visitor_session_id,url,title,viewed_at')
        .eq('workspace_id', wsId)
        .in('visitor_session_id', ids)
        .order('viewed_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to)));
      analyticsEvents.push(...await readAllRows('analytics events', (from, to) => sb
        .from('web_analytics_events')
        .select('id,visitor_session_id,event_name,properties,page_url,created_at')
        .eq('workspace_id', wsId)
        .in('visitor_session_id', ids)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to)));
    }
    const smartEvents: Row[] = [];
    const aiNudges: Row[] = [];
    const storeLinks: Row[] = [];
    for (const ids of slices(visitorIds)) {
      smartEvents.push(...await readAllRows('Smart Engagement events', (from, to) => sb
        .from('widget_smart_events')
        .select('id,rule_id,event_type,page_path,source,created_at')
        .eq('workspace_id', wsId)
        .filter('visitor_id', 'in', filterValueList(ids))
        .order('id', { ascending: true })
        .range(from, to)));
      aiNudges.push(...await readAllRows('AI nudges', (from, to) => sb
        .from('widget_ai_nudges')
        .select('id,topic,message,cta_label,cta_url,page_path,status,shown_at,created_at')
        .eq('workspace_id', wsId)
        .filter('visitor_id', 'in', filterValueList(ids))
        .order('id', { ascending: true })
        .range(from, to)));
      const uuids = ids.filter((id) => UUID_RE.test(id));
      if (uuids.length) {
        storeLinks.push(...await readAllBy(sb, 'commerce_customer_links', 'id,external_customer_id,verified_at,expires_at,revoked_at,created_at', uuids,
          (q, slice) => q.eq('workspace_id', wsId).in('visitor_id', slice)));
      }
    }
    writeJson('page_views.json', pageViews);
    summary.page_views = pageViews.length;
    writeJson('analytics_events.json', analyticsEvents);
    summary.analytics_events = analyticsEvents.length;
    writeJson('smart_events.json', smartEvents);
    summary.smart_events = smartEvents.length;
    writeJson('ai_nudges.json', aiNudges);
    summary.ai_nudges = aiNudges.length;
    writeJson('store_links.json', storeLinks);
    summary.store_links = storeLinks.length;

    // conversations — who answered is pseudonymized
    const ownConversations = await readSubjectConversations(sb, wsId, subject, { visitorIds, sessionIds }, '*');
    const conversationIds = ownConversations.map((c) => String(c.id));
    const conversations = ownConversations.sort(byTime).map((c) => ({
      ...pick(c, CONVERSATION_COLUMNS),
      channel: metadataOf(c).channel ?? null,
      assigned_to: pseudonymizeOperatorId(c.assigned_to as string | null),
    }));
    writeJson('conversations.json', conversations);
    summary.conversations = conversations.length;

    // messages — annotated with sender_type + visibility, operator IDs
    // pseudonymized; a line only the team sees is not part of the chat
    const messages = (await readAllBy(sb, 'conversation_messages', '*', conversationIds, (q, ids) => q.in('conversation_id', ids)))
      .filter((m) => isVisitorVisibleMessageMeta(m.metadata))
      .sort(byTime)
      .map((m) => {
        const isSubject = m.sender_type === 'contact' || m.sender_type === 'visitor';
        return {
          id: m.id,
          conversation_id: m.conversation_id,
          created_at: m.created_at,
          sender_type: m.sender_type,
          visibility: isSubject ? 'subject' : 'operator',
          sender_id: isSubject ? m.sender_id : pseudonymizeOperatorId(m.sender_id as string | null),
          body: m.body,
          metadata: isSubject ? (m.metadata || {}) : stripOperatorMetadata(m.metadata),
          seen_at: m.seen_at,
        };
      });
    writeJson('messages.json', messages);
    summary.messages = messages.length;

    // conversation events (timeline)
    const events = (await readAllBy(sb, 'conversation_events', '*', conversationIds, (q, ids) => q.eq('workspace_id', wsId).in('conversation_id', ids)))
      .filter((e) => scope.include_notes || !NOTE_EVENTS.includes(String(e.event_type)))
      .sort(byTime)
      .map((e) => exportedEvent(e, scope.include_notes === true));
    writeJson('events.json', events);
    summary.events = events.length;

    // notes — excluded by default
    const notes = !scope.include_notes ? [] : (await readAllBy(sb, 'conversation_notes', '*', conversationIds, (q, ids) => q.eq('workspace_id', wsId).in('conversation_id', ids)))
      .sort(byTime)
      .map((n) => ({ ...pick(n, ['id', 'conversation_id', 'body', 'created_at', 'updated_at']), author_id: pseudonymizeOperatorId(n.author_id as string | null) }));
    writeJson('notes.json', notes);
    summary.notes = notes.length;

    // calls, which of them were recorded, callbacks
    const links = { visitorIds, sessionIds, conversationIds };
    const ownCalls = (await readSubjectCalls(sb, wsId, subject, links, '*')).sort(byTime);
    const callIds = ownCalls.map((c) => String(c.id));
    const ratings = new Map((await readAllBy(sb, 'call_ratings', 'id,call_session_id,rating,comment', callIds, (q, ids) => q.eq('workspace_id', wsId).in('call_session_id', ids)))
      .map((r) => [String(r.call_session_id), pick(r, ['rating', 'comment'])]));
    writeJson('calls.json', ownCalls.map((c) => ({
      ...pick(c, CALL_COLUMNS),
      form_data: metadataOf(c).form_data ?? null,
      rating: ratings.get(String(c.id)) ?? null,
      operator_id: pseudonymizeOperatorId(c.assigned_agent_id as string | null),
    })));
    summary.calls = ownCalls.length;
    const recordings = await readAllBy(sb, 'call_recordings', 'id,call_session_id,recording_type,duration_seconds,size_bytes,created_at', callIds, (q, ids) => q.in('call_session_id', ids));
    writeJson('call_recordings.json', recordings);
    summary.call_recordings = recordings.length;
    const callbacks = (await readSubjectCallbacks(sb, wsId, subject, links, '*')).sort(byTime)
      .map((c) => ({ ...pick(c, CALLBACK_COLUMNS), ...pick(metadataOf(c), ['name', 'subject', 'message', 'page_url']) }));
    writeJson('callback_requests.json', callbacks);
    summary.callback_requests = callbacks.length;

    // What they answered in the widget's forms.
    const submissions = (await readSubjectFormSubmissions(sb, wsId, subject, links, SUBMISSION_COLUMNS.join(','))).sort(byTime);
    writeJson('form_submissions.json', submissions);
    summary.form_submissions = submissions.length;

    // What they chose in the widget's guided flows.
    const flowRuns = await flowRunsOf(sb, wsId, (await readSubjectFlowRuns(sb, wsId, links, `${FLOW_RUN_COLUMNS}, created_at`)).sort(byTime));
    writeJson('flow_runs.json', flowRuns);
    summary.flow_runs = flowRuns.length;

    // The tickets they opened in the widget.
    const tickets = (await readSubjectTickets(sb, wsId, links, ['id', ...TICKET_COLUMNS].join(','))).sort(byTime)
      .map((ticket) => pick(ticket, TICKET_COLUMNS));
    writeJson('tickets.json', tickets);
    summary.tickets = tickets.length;

    // contact verifications
    const verificationColumns = 'id,workspace_id,identifier,channel,visitor_id,created_at,used_at,attempts';
    const verified = await mergedReads(['visitor_id', visitorIds], ['identifier', subject.emails], (column, values) =>
      readAllBy(sb, 'contact_verifications', verificationColumns, values, (q, ids) => q.eq('workspace_id', wsId).filter(column, 'in', filterValueList(ids))));
    // One made in the same browser for an address another contact has is theirs.
    const identifiers = [...new Set(verified.map((v) => v.identifier).filter(Boolean).map(String))];
    const held = await mergedReads(['email', identifiers], ['phone', identifiers], (column, values) =>
      readAllBy(sb, 'contacts', 'id,email,phone', values, (q, ids) => q.eq('workspace_id', wsId).filter(column, 'in', filterValueList(ids))));
    const others = new Set(held.filter((c) => !subject.contact_ids.includes(String(c.id))).flatMap((c) => [c.email, c.phone]));
    const verifications = verified.filter((v) => !others.has(v.identifier));
    writeJson('contact_verifications.json', verifications);
    summary.verifications = verifications.length;

    // identity merges
    const merges = await readAllBy(sb, 'identity_merges', '*', subject.contact_ids, (q, ids) => q.eq('workspace_id', wsId).in('contact_id', ids));
    writeJson('identity_merges.json', merges);
    summary.identity_merges = merges.length;

    // email logs
    const emailLogs = await readAllBy(sb, 'email_logs', 'id,workspace_id,recipient_email,template_slug,subject,status,sent_at,created_at', subject.emails,
      (q, ids) => q.eq('workspace_id', wsId).filter('recipient_email', 'in', filterValueList(ids)));
    writeJson('email_logs.json', emailLogs);
    summary.email_logs = emailLogs.length;

    // attachments uploaded BY the subject, in the widget or a channel
    const attachments = (await readAllBy(sb, 'conversation_attachments', '*', conversationIds, (q, ids) => q
      .eq('workspace_id', wsId)
      .in('conversation_id', ids)
      .in('uploaded_by_type', SUBJECT_UPLOADER_TYPES))).sort(byTime);
    const index: Row[] = [];
    let budget = EXPORT_ATTACHMENT_BUDGET;
    let downloaded = 0;
    for (const a of attachments) {
      const entry = `attachments/${String(a.id)}__${safeFileName(String(a.file_name ?? ''))}`;
      let left: string | null = null;
      if ((Number(a.size_bytes) || 0) > budget) {
        left = 'size_budget';
      } else {
        const dl = await downloadFile(config, wsId, String(a.storage_path)).catch(() => null);
        if (!dl?.success || !dl.data) left = 'unreadable';
        else if (dl.data.length > budget) left = 'size_budget';
        else {
          budget -= dl.data.length;
          await zip.addLarge(entry, dl.data);
          downloaded++;
        }
      }
      index.push({ ...pick(a, ATTACHMENT_COLUMNS), exported_as: left ? null : entry, ...(left ? { left_out: left } : {}) });
    }
    writeJson('attachments_index.json', index);
    summary.attachments_metadata = attachments.length;
    summary.attachments_downloaded = downloaded;
    summary.attachments_skipped = attachments.length - downloaded;
  }

  // ─── README + manifest ──────────────────────────────────────────
  const readme =
    `Privacy export — job ${job.id}\n` +
    `Generated: ${new Date().toISOString()}\n` +
    `Subject: ${job.subject_type} (${job.subject_id})\n` +
    `Workspace: ${job.workspace_id || '(cross-workspace user export)'}\n\n` +
    `Files in this archive contain machine-readable JSON. Messages include\n` +
    `a 'visibility' field: 'subject' for messages from the data subject and\n` +
    `'operator' for replies from staff. Operator IDs are pseudonymized.\n` +
    `Internal-only notes are not included unless explicitly requested.\n` +
    `A file that is not in this archive (too large for it, or not readable) is\n` +
    `listed in attachments_index.json with "exported_as": null.\n`;
  zip.add('README.txt', readme);

  const manifest = {
    schema_version: SCHEMA_VERSION,
    job_id: job.id,
    workspace_id: job.workspace_id,
    actor_user_id: job.subject_type === 'user' ? job.actor_user_id : pseudonymizeOperatorId(job.actor_user_id),
    subject: { type: job.subject_type, id: job.subject_id },
    resolved_identity: subject,
    scope,
    generated_at: new Date().toISOString(),
    counts: summary,
  };
  zip.add('manifest.json', JSON.stringify(manifest, null, 2));

  const buffer = zip.build();
  const hash = crypto.createHash('sha256');
  await eachSlice(buffer, (slice) => { hash.update(slice); });
  const sha256 = hash.digest('hex');
  return { buffer, sha256, manifestSummary: summary };
}