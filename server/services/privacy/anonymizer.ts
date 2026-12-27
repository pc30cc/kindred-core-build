/**
 * Privacy delete / anonymize executor.
 *
 * Idempotency strategy:
 *   - Every UPDATE uses a "guard" predicate so re-running on already-
 *     anonymized rows is a no-op (e.g. body NOT LIKE '[deleted by%' OR
 *     metadata->>'anonymized' IS NULL).
 *   - Hard DELETEs use IN (ids) and tolerate empty result sets.
 *   - The job runs without a database transaction across phases on
 *     purpose: a partial run can be safely retried, each phase converges.
 *   - Each phase logs counts so the job's final summary is deterministic
 *     across re-runs (steady-state == 0 changes).
 *   - Every step's error fails the job (`check`): a summary never counts
 *     what was not done. A visitor session is updated with real columns
 *     only (it once named two that do not exist, so the whole update
 *     failed unnoticed and the job still said "anonymized").
 *   - What the job erases is found through the links it later cuts (the
 *     conversation's contact, the session's visitor id, a call's e-mail), so
 *     every step that needs a link comes before the step that cuts it, and
 *     files come first of all: a file storage did not delete keeps its row
 *     and fails the job, and the next job finds both again.
 *   - Only what is the subject's (subject.ts): a browser two people used is
 *     not one person.
 *   - The visitor's tracking data goes too (anonymizeVisitorTracking): page
 *     history, analytics events, AI nudges, presence, read markers, store
 *     links; Smart Engagement events stay for the counts, without them.
 *   - What they answered in the widget's forms goes whole.
 *   - A ticket they opened keeps its reference, its source and its time, as
 *     its conversation keeps its lines: neither the subject nor who sent it.
 */

import * as crypto from 'crypto';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { deleteFile, deleteWithConfig, type StorageResult } from '../storage/index.js';
import { resolveRecordingStorageConfig } from '../calls/recordingStorageResolver.js';
import { filterValueList } from '../../lib/filterValues.js';
import { keyPage, readRowsByKey } from '../../lib/pagedRows.js';
import { scrubPii } from './scrub.js';
import type { PrivacyJobRow, ResolvedSubject } from './types.js';
import { deleteOwnAccount } from '../userDeletion/ownAccount.js';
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
import { ERASED_MESSAGE_BODY } from '../../../shared/systemMessages.js';
import { deleteNotificationJobsAboutConversations } from '../notificationEmail/erasure.js';

// public.sender_type enum = { agent, contact, system, bot, ai }. 'visitor' is
// NOT a member; including it made both message queries below fail with 22P02,
// and because their errors were dropped, anonymize redacted nothing while the
// worker still marked the job 'completed'.
const CONTACT_SENDER_TYPES = ['contact'];
const CONTACT_SENDER_TYPES_SQL = `(${CONTACT_SENDER_TYPES.join(',')})`;

const ANON_VISITOR_PREFIX = 'anon_';

function anonVisitorId(original: string): string {
  const h = crypto.createHash('sha256').update(`v:${original}`).digest('hex');
  return `${ANON_VISITOR_PREFIX}${h.slice(0, 24)}`;
}

export interface AnonymizeSummary {
  contacts_anonymized: number;
  visitor_sessions_anonymized: number;
  conversations_anonymized: number;
  contact_messages_redacted: number;
  operator_messages_scrubbed: number;
  notes_scrubbed: number;
  attachments_deleted: number;
  /** Profile photos of the contact, deleted from storage. */
  avatars_deleted: number;
  /** Calls whose name, address, phone, form and pages were cleared. */
  calls_anonymized: number;
  /** Callback requests, likewise; one still open is cancelled (nobody can be called back). */
  callbacks_anonymized: number;
  recordings_deleted: number;
  /** Recordings on legal hold: kept, file and row, and due for deletion once the hold is lifted. */
  recordings_on_legal_hold: number;
  /** AI runs whose question, answer and details were cleared (the run and its cost stay). */
  ai_runs_anonymized: number;
  /** AI drafts, guidance, learning suggestions and assist runs of the conversations. */
  ai_texts_deleted: number;
  /** Visitor comments cleared: chat ratings (276), their timeline copies, call ratings. */
  rating_comments_cleared: number;
  verifications_deleted: number;
  email_logs_anonymized: number;
  audit_logs_anonymized: number;
  identity_merges_deleted: number;
  /** The visitor's page history (visitor_page_views) of their sessions. */
  page_views_deleted: number;
  /** Web analytics custom events of their sessions. */
  analytics_events_deleted: number;
  /** Smart Engagement events kept for the rules' counts, with no visitor or page left. */
  smart_events_anonymized: number;
  /** AI proactive nudges written for the visitor (their page and message). */
  ai_nudges_deleted: number;
  /** Visitor ids another contact has now: what carries only such an id is left, it may be that contact's. */
  shared_visitor_ids_kept: number;
  /** The rest keyed by the visitor or contact: live presence, read markers, store links, AI intro log, the tokens that recognize them. */
  visitor_links_deleted: number;
  /** What they answered in the widget's forms (widget_form_submissions). */
  form_submissions_deleted: number;
  /** Their ways through the widget's guided flows (widget_flow_runs). */
  flow_runs_deleted: number;
  /** The tickets they opened in the widget (visitor_tickets): no subject and no visitor any more. */
  tickets_anonymized: number;
  /** Operator notification emails (queued or sent) about their conversations. */
  notification_emails_deleted: number;
  /** 1 for a person's own account (subject_type `user`). */
  accounts_deleted: number;
}

/**
 * A step's error fails the job (worker.ts then marks it failed, and a re-run
 * converges), never a summary that says it was done; a table this database
 * does not have is nothing to anonymize.
 */
function check(step: string, error: { code?: string; message?: string } | null | undefined): void {
  if (error && !relationMissing(error)) throw new Error(`anonymize: ${step} failed: ${error.message}`);
}

/** Whether nothing is stored any more: deleted, the storage has no such file, or the key can name none. */
function isGone(result: StorageResult): boolean {
  return result.success || result.httpStatus === 404 || result.invalidKey === true;
}

/** A key of ours in storage (never an empty value or an outside address). */
const isStorageKey = (key: unknown): key is string =>
  typeof key === 'string' && key.length > 0 && !/^[a-z]+:\/\//i.test(key) && !key.startsWith('/');

/**
 * What in a stored JSON object can name the person or quote them: the
 * payload of a conversation's or call's event, the metadata of a call, a
 * callback or a conversation, at any depth of objects.
 */
const PERSON_KEYS = new Set([
  'name', 'visitor_name', 'contact_name', 'email', 'visitor_email', 'contact_email', 'phone', 'visitor_phone', 'contact_phone',
  'comment', 'preview', 'message', 'text', 'body', 'notes', 'file_name', 'form_data',
  'page_url', 'page_title', 'page_context', 'page_path', 'url', 'referrer', 'ip', 'ip_hash',
  'visitor_id', 'contact_id', 'visitor_session_id',
  'channel_chat_id', 'channel_thread_key', 'channel_user_id', 'channel_username',
  'ai_memory', 'commerce_refs',
]);

/** `value` without what PERSON_KEYS names (set to null) and without any address; null when nothing changed. */
function withoutPerson(value: unknown, more: string[] = []): Row | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: Row = {};
  let changed = false;
  for (const [key, v] of Object.entries(value as Row)) {
    const clear = v !== null && v !== undefined
      && (PERSON_KEYS.has(key) || more.includes(key) || (typeof v === 'string' && v.includes('@')));
    const inner = clear ? null : withoutPerson(v, more);
    out[key] = clear ? null : inner ?? v;
    if (clear || inner) changed = true;
  }
  return changed ? out : null;
}

/**
 * Every row of the conversations, a page at a time: `handle` may change what
 * the read filters on, since each page starts after the last id read.
 */
async function eachPage<T extends { id: string }>(
  what: string,
  conversationIds: string[],
  read: (ids: string[]) => Parameters<typeof keyPage>[0],
  handle: (rows: T[]) => Promise<void>,
): Promise<void> {
  for (const ids of slices(conversationIds)) {
    const { error } = await readRowsByKey<T>('id', async (after, size) => {
      const page = await (keyPage(read(ids), 'id', after, size) as unknown as PromiseLike<{ data: T[] | null; error: { code?: string; message?: string } | null }>);
      if (!page.error && page.data?.length) await handle(page.data);
      return page;
    });
    check(`reading ${what}`, error);
  }
}

/**
 * What a visitor session keeps once anonymized: a new visitor id (the old
 * one is what the visitor's cookie still carries), no contact, and none of
 * what could single them out or say where they went: the address (raw and
 * hashed), the place finer than the country (city, region, coordinates,
 * time zone and how it was found), the pages and the referrer, the
 * campaign's term and content (newsletters put addresses there), and the
 * metadata. What is left (browser, device, OS, country, language, campaign
 * source, medium and name, the times) counts visits without naming anyone.
 * Only columns every chain has (003, 145, 239).
 */
function anonymizedSessionPatch(visitorId: string): Record<string, unknown> {
  return {
    visitor_id: visitorId,
    contact_id: null,
    identity_state: 'anonymous',
    current_page: null,
    referrer: null,
    ip_hash: null,
    ip_raw: null,
    city: null,
    geo_city: null,
    geo_region: null,
    geo_latitude: null,
    geo_longitude: null,
    geo_timezone: null,
    geo_accuracy_level: null,
    geo_source_provider: null,
    geo_resolved_at: null,
    utm_term: null,
    utm_content: null,
    metadata: {},
  };
}

/**
 * Step 5b: the visitor's tracking data. Page history and analytics events of
 * their sessions are deleted (a page address can name them: ?email=…); the
 * AI nudges written for them (their page, a message about their visit) are
 * deleted; Smart Engagement events stay for the rules' counts, without
 * their visitor, session or page; presence rows, read markers, store links
 * and the AI intro log keyed by them are deleted. Idempotent.
 */
async function anonymizeVisitorTracking(
  sb: ReturnType<typeof getServiceClient>,
  wsId: string,
  sessionIds: string[],
  visitorIds: string[],
  summary: AnonymizeSummary,
): Promise<void> {
  for (const ids of slices(sessionIds)) {
    const pv = await sb.from('visitor_page_views').delete().eq('workspace_id', wsId).in('visitor_session_id', ids).select('id');
    check('deleting page views', pv.error);
    summary.page_views_deleted += pv.data?.length || 0;

    const ev = await sb.from('web_analytics_events').delete().eq('workspace_id', wsId).in('visitor_session_id', ids).select('id');
    check('deleting analytics events', ev.error);
    summary.analytics_events_deleted += ev.data?.length || 0;

    const pr = await sb.from('visitor_presence').delete().eq('workspace_id', wsId).in('visitor_session_id', ids).select('id');
    check('deleting presence', pr.error);
    summary.visitor_links_deleted += pr.data?.length || 0;

    const intro = await sb.from('ai_agent_intro_log').delete().eq('workspace_id', wsId).in('visitor_session_id', ids).select('id');
    check('deleting the AI intro log', intro.error);
    summary.visitor_links_deleted += intro.data?.length || 0;
  }

  for (const ids of slices(visitorIds)) {
    // Their nudges' own events go with them (ON DELETE CASCADE).
    const nudges = await sb.from('widget_ai_nudges').delete().eq('workspace_id', wsId).filter('visitor_id', 'in', filterValueList(ids)).select('id');
    check('deleting AI nudges', nudges.error);
    summary.ai_nudges_deleted += nudges.data?.length || 0;

    const smart = await sb
      .from('widget_smart_events')
      .update({ visitor_id: null, session_id: null, page_path: null })
      .eq('workspace_id', wsId)
      .filter('visitor_id', 'in', filterValueList(ids))
      .select('id');
    check('anonymizing Smart Engagement events', smart.error);
    summary.smart_events_anonymized += smart.data?.length || 0;

    const reads = await sb.from('widget_conversation_reads').delete().eq('workspace_id', wsId).filter('visitor_id', 'in', filterValueList(ids)).select('id');
    check('deleting read markers', reads.error);
    summary.visitor_links_deleted += reads.data?.length || 0;

    const introByVisitor = await sb.from('ai_agent_intro_log').delete().eq('workspace_id', wsId).filter('visitor_id', 'in', filterValueList(ids)).select('id');
    check('deleting the AI intro log', introByVisitor.error);
    summary.visitor_links_deleted += introByVisitor.data?.length || 0;

    // A store customer link is keyed by the visitor's uuid.
    const uuids = ids.filter((id) => UUID_RE.test(id));
    if (uuids.length) {
      const links = await sb.from('commerce_customer_links').delete().eq('workspace_id', wsId).in('visitor_id', uuids).select('id');
      check('deleting store customer links', links.error);
      summary.visitor_links_deleted += links.data?.length || 0;
    }
  }
}

async function clearRatingComments(
  sb: ReturnType<typeof getServiceClient>,
  wsId: string,
  conversationIds: string[],
  callIds: string[],
): Promise<number> {
  let cleared = 0;
  for (const ids of slices(conversationIds)) {
    const rated = await sb
      .from('conversation_ratings')
      .update({ comment: null })
      .eq('workspace_id', wsId)
      .in('conversation_id', ids)
      .not('comment', 'is', null)
      .select('id');
    check('clearing rating comments', rated.error);
    cleared += rated.data?.length || 0;

    // The copy a platform support thread keeps for its requester.
    const support = await sb
      .from('platform_support_threads')
      .update({ rating_comment: null })
      .eq('support_workspace_id', wsId)
      .in('conversation_id', ids)
      .not('rating_comment', 'is', null)
      .select('conversation_id');
    check('clearing support rating comments', support.error);
  }
  for (const ids of slices(callIds)) {
    const calls = await sb
      .from('call_ratings')
      .update({ comment: null })
      .eq('workspace_id', wsId)
      .in('call_session_id', ids)
      .not('comment', 'is', null)
      .select('id');
    check('clearing call rating comments', calls.error);
    cleared += calls.data?.length || 0;
  }
  return cleared;
}

/** A recording whose file is yet to come: started within a day and not reported finished. */
function isBeingRecorded(r: Row): boolean {
  const status = String((r.metadata as Row | null)?.status ?? '');
  const running = ['recording', 'EGRESS_STARTING', 'EGRESS_ACTIVE', 'EGRESS_ENDING'].includes(status);
  return running && Date.now() - Date.parse(String(r.created_at)) < 86_400_000;
}

/**
 * Step 4: the subject's files. Uploads in their conversations, the profile
 * photo of their contact (not one another contact shows) and the recordings
 * of their calls (not one on legal hold). A row, or the photo's key on the
 * contact, goes only once its file is gone: it is the only record of it. A
 * file that storage keeps fails the job at the end, after the others.
 */
async function deleteSubjectFiles(
  config: ServerConfig,
  sb: ReturnType<typeof getServiceClient>,
  wsId: string,
  subject: ResolvedSubject,
  conversationIds: string[],
  callIds: string[],
  summary: AnonymizeSummary,
): Promise<void> {
  let kept = 0;
  let reason = '';
  const gone = async (run: () => Promise<StorageResult>): Promise<boolean> => {
    let result: StorageResult;
    try {
      result = await run();
    } catch (err) {
      result = { success: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (isGone(result)) return true;
    kept++;
    reason = result.error || 'storage refused';
    return false;
  };

  await eachPage<{ id: string; storage_path: string }>('attachments', conversationIds, (ids) => sb
    .from('conversation_attachments')
    .select('id,storage_path')
    .eq('workspace_id', wsId)
    .in('conversation_id', ids)
    .in('uploaded_by_type', SUBJECT_UPLOADER_TYPES), async (rows) => {
    for (const a of rows) {
      if (isStorageKey(a.storage_path) && !(await gone(() => deleteFile(config, wsId, a.storage_path)))) continue;
      const { error } = await sb.from('conversation_attachments').delete().eq('id', a.id);
      check('deleting an attachment row', error);
      summary.attachments_deleted++;
    }
  });

  const contacts = await readAllBy(sb, 'contacts', 'id,avatar_storage_key', subject.contact_ids, (q, ids) => q.eq('workspace_id', wsId).in('id', ids));
  for (const key of new Set(contacts.map((c) => c.avatar_storage_key).filter(isStorageKey))) {
    const { data: sharing, error } = await sb
      .from('contacts')
      .select('id')
      .eq('workspace_id', wsId)
      .eq('avatar_storage_key', key)
      .not('id', 'in', filterValueList(subject.contact_ids))
      .limit(1);
    check('reading who shares a photo', error);
    if (sharing?.length) continue;
    if (!(await gone(() => deleteFile(config, wsId, key, { allowLegacyKey: true })))) continue;
    const cleared = await sb.from('contacts').update({ avatar_url: null, avatar_storage_key: null }).eq('workspace_id', wsId).eq('avatar_storage_key', key);
    check('clearing a photo', cleared.error);
    summary.avatars_deleted++;
  }

  const recordings = await readAllBy(sb, 'call_recordings', 'id,storage_path,legal_hold,metadata,created_at', callIds, (q, ids) => q.in('call_session_id', ids));
  for (const { id } of recordings) {
    // Read again: a recording can be put on hold while the files before it go.
    const { data: now, error: readError } = await sb.from('call_recordings').select('id,storage_path,legal_hold,metadata,created_at').eq('id', String(id)).maybeSingle();
    check('reading a recording', readError);
    const r = now as Row | null;
    if (!r) continue;
    if (r.legal_hold) {
      // Nothing leads back to it once this job is done: the retention sweep,
      // which leaves held ones alone, deletes it when the hold is lifted.
      const due = await sb.from('call_recordings').update({ retention_expires_at: new Date().toISOString() }).eq('id', String(r.id));
      check('marking a recording on hold', due.error);
      summary.recordings_on_legal_hold++;
      continue;
    }
    // Recordings live in the media server's own storage account. One without a
    // path is still being made (its file comes when the call ends) or its file
    // never came.
    const path = r.storage_path ? String(r.storage_path) : '';
    if (!path && isBeingRecorded(r)) {
      kept++;
      reason = 'a call is still being recorded';
      continue;
    }
    if (path && !(await gone(async () => deleteWithConfig(await resolveRecordingStorageConfig(config), path)))) continue;
    const { data: removed, error } = await sb.from('call_recordings').delete().eq('id', String(r.id)).select('id');
    check('deleting a recording', error);
    summary.recordings_deleted += removed?.length || 0;
  }

  if (kept > 0) throw new Error(`anonymize: ${kept} file(s) could not be deleted from storage (${reason}); run the deletion again`);
}

/** A call's own metadata without the person: the form, their ids, and any address or number in the operators' notes. */
function anonymizedCallMetadata(metadata: unknown): Row {
  const meta = withoutPerson(metadata) ?? { ...((metadata && typeof metadata === 'object' ? metadata : {}) as Row) };
  if (Array.isArray(meta.operator_notes)) {
    meta.operator_notes = meta.operator_notes.map((n: unknown) =>
      (n && typeof n === 'object' && typeof (n as Row).note === 'string' ? { ...(n as Row), note: scrubPii((n as Row).note as string).text } : n));
  }
  return { ...meta, anonymized: true };
}

const isAnonymized = (row: Row): boolean => (row.metadata as Row | null)?.anonymized === true;
const OPEN_CALLBACK_STATUSES = ['requested', 'scheduled', 'in_progress'];

/** Step 4c: who called and what they wrote, on their calls and callback requests. The call itself stays (minutes, times, the operator). */
async function anonymizeCalls(
  sb: ReturnType<typeof getServiceClient>,
  wsId: string,
  calls: Row[],
  callbacks: Row[],
  summary: AnonymizeSummary,
): Promise<void> {
  // The call last: its address may be the only way to find it and its events again.
  const events = await readAllBy(sb, 'call_events', 'id,payload', calls.map((c) => String(c.id)), (q, ids) => q.in('call_session_id', ids));
  for (const e of events) {
    const payload = withoutPerson(e.payload, ['subject']);
    if (!payload) continue;
    const { error } = await sb.from('call_events').update({ payload }).eq('id', String(e.id));
    check('anonymizing a call event', error);
  }
  for (const call of calls) {
    if (isAnonymized(call)) continue;
    const { error } = await sb
      .from('call_sessions')
      .update({
        visitor_name: null, visitor_email: null, visitor_phone: null, subject: null, page_url: null, page_title: null,
        metadata: anonymizedCallMetadata(call.metadata),
      })
      .eq('id', String(call.id))
      .eq('workspace_id', wsId);
    check('anonymizing a call', error);
    summary.calls_anonymized++;
  }

  for (const callback of callbacks) {
    if (isAnonymized(callback)) continue;
    const open = OPEN_CALLBACK_STATUSES.includes(String(callback.status));
    const { error } = await sb
      .from('callback_requests')
      .update({
        contact_phone: null, contact_email: null, notes: null,
        metadata: { ...(withoutPerson(callback.metadata, ['subject']) ?? (callback.metadata as Row | null) ?? {}), anonymized: true },
        ...(open ? { status: 'cancelled', cancelled_at: new Date().toISOString() } : {}),
      })
      .eq('id', String(callback.id))
      .eq('workspace_id', wsId);
    check('anonymizing a callback request', error);
    summary.callbacks_anonymized++;
  }
}

/**
 * Step 3b: what the AI kept of the conversations. A run stays for the counts
 * and its cost, without the question, the answer and its details; drafts,
 * guidance, learning suggestions and the operators' assist runs (their
 * feedback with them) quote the conversation and go, and so do its messages'
 * translations, with the operators' own words behind the sent ones.
 */
async function anonymizeAiTexts(
  sb: ReturnType<typeof getServiceClient>,
  wsId: string,
  conversationIds: string[],
  summary: AnonymizeSummary,
): Promise<void> {
  await eachPage<{ id: string }>('AI runs', conversationIds, (ids) => sb
    .from('ai_agent_runs')
    .select('id')
    .eq('workspace_id', wsId)
    .in('conversation_id', ids)
    .is('metadata->>anonymized', null), async (rows) => {
    for (const ids of slices(rows.map((r) => r.id))) {
      const events = await sb.from('ai_agent_debug_events').update({ metadata: { anonymized: true } }).eq('workspace_id', wsId).in('run_id', ids);
      check('anonymizing AI run events', events.error);
      const { error } = await sb
        .from('ai_agent_runs')
        .update({ input_text: null, output_text: null, metadata: { anonymized: true } })
        .eq('workspace_id', wsId)
        .in('id', ids);
      check('anonymizing AI runs', error);
      summary.ai_runs_anonymized += ids.length;
    }
  });
  for (const table of ['ai_agent_suggestions', 'ai_agent_guidance_requests', 'ai_agent_guidance', 'ai_agent_learning_candidates', 'ai_operator_assist_runs', 'message_translations']) {
    for (const ids of slices(conversationIds)) {
      const { data, error } = await sb.from(table).delete().eq('workspace_id', wsId).in('conversation_id', ids).select('id');
      check(`deleting ${table}`, error);
      summary.ai_texts_deleted += data?.length || 0;
    }
  }
  // The answers kept for a repeated "reply now" (this table has no id).
  for (const ids of slices(conversationIds)) {
    const { data, error } = await sb.from('ai_agent_reply_now_claims').delete().eq('workspace_id', wsId).in('conversation_id', ids).select('claim_key');
    check('deleting ai_agent_reply_now_claims', error);
    summary.ai_texts_deleted += data?.length || 0;
  }
  // Which language the visitor writes in (keyed by its conversation).
  for (const ids of slices(conversationIds)) {
    const { error } = await sb.from('conversation_translation_settings').delete().eq('workspace_id', wsId).in('conversation_id', ids);
    check('deleting conversation_translation_settings', error);
  }
}

export async function runAnonymize(
  config: ServerConfig,
  job: PrivacyJobRow,
): Promise<AnonymizeSummary> {
  const sb = getServiceClient(config);
  const subject: ResolvedSubject = job.resolved_identity || { contact_ids: [], visitor_ids: [], emails: [] };

  const summary: AnonymizeSummary = {
    contacts_anonymized: 0,
    visitor_sessions_anonymized: 0,
    conversations_anonymized: 0,
    contact_messages_redacted: 0,
    operator_messages_scrubbed: 0,
    notes_scrubbed: 0,
    attachments_deleted: 0,
    avatars_deleted: 0,
    calls_anonymized: 0,
    callbacks_anonymized: 0,
    recordings_deleted: 0,
    recordings_on_legal_hold: 0,
    ai_runs_anonymized: 0,
    ai_texts_deleted: 0,
    rating_comments_cleared: 0,
    verifications_deleted: 0,
    email_logs_anonymized: 0,
    audit_logs_anonymized: 0,
    identity_merges_deleted: 0,
    page_views_deleted: 0,
    analytics_events_deleted: 0,
    smart_events_anonymized: 0,
    ai_nudges_deleted: 0,
    shared_visitor_ids_kept: 0,
    visitor_links_deleted: 0,
    form_submissions_deleted: 0,
    flow_runs_deleted: 0,
    tickets_anonymized: 0,
    notification_emails_deleted: 0,
    accounts_deleted: 0,
  };

  // ─── User-subject branch ───────────────────────────────────────
  if (job.subject_type === 'user') {
    // "Delete my account": the same deletion as DELETE /api/account, so the
    // sign-in, the memberships, the phone and the devices go with the
    // profile. It asks for ownership to be handed over first, as the route
    // did when it took the job.
    const deleted = await deleteOwnAccount(config, job.subject_id);
    if (deleted.ok !== true) throw new Error(`anonymize: the account was not deleted: ${deleted.error}`);
    summary.accounts_deleted = 1;
    return summary;
  }

  if (!job.workspace_id) throw new Error('contact/visitor jobs require workspace_id');
  const wsId = job.workspace_id;

  // ─── Resolve session + conversation IDs once ────────────────────
  const ownSessions = await readSubjectSessions(sb, wsId, subject, 'id,visitor_id,contact_id,ip_raw,current_page');
  const sessionIds = ownSessions.map((s) => String(s.id));
  // Every visitor id the subject had, resolved and each session's own, but
  // not one another contact has now.
  const { own, shared } = await subjectVisitorIds(sb, wsId, subject, ownSessions);
  const visitorIds = own.filter((id) => !id.startsWith(ANON_VISITOR_PREFIX));
  summary.shared_visitor_ids_kept = shared.length;
  const ownConversations = await readSubjectConversations(sb, wsId, subject, { visitorIds, sessionIds }, 'id,contact_id,subject,metadata');
  const conversationIds = ownConversations.map((c) => String(c.id));
  const links = { visitorIds, sessionIds, conversationIds };
  const calls = await readSubjectCalls(sb, wsId, subject, links, 'id,metadata');
  const callIds = calls.map((c) => String(c.id));
  const callbacks = await readSubjectCallbacks(sb, wsId, subject, links, 'id,contact_id,status,metadata');

  // ─── 1. Redact contact-authored messages (idempotent) ──────────
  // A failed read throws (eachPage), never continues: a swallowed error here
  // produced a zeroed summary and let worker.ts mark the deletion job
  // 'completed' having redacted nothing.
  await eachPage<{ id: string }>('contact messages', conversationIds, (ids) => sb
    .from('conversation_messages')
    .select('id')
    .in('conversation_id', ids)
    .in('sender_type', CONTACT_SENDER_TYPES)
    .neq('body', ERASED_MESSAGE_BODY), async (rows) => {
    for (const ids of slices(rows.map((r) => r.id))) {
      const { error } = await sb
        .from('conversation_messages')
        .update({ body: ERASED_MESSAGE_BODY, sender_id: null, metadata: { anonymized: true } })
        .in('id', ids);
      check('redacting contact messages', error);
      summary.contact_messages_redacted += ids.length;
    }
  });

  // ─── 2. Scrub operator-written message bodies (regex PII) ────
  // Only operator messages that contain the subject's email/phone get
  // touched; placeholders make this idempotent.
  type TextRow = { id: string; body: string | null; metadata: Row | null };
  await eachPage<TextRow>('operator messages', conversationIds, (ids) => sb
    .from('conversation_messages')
    .select('id,body,metadata')
    .in('conversation_id', ids)
    .not('sender_type', 'in', CONTACT_SENDER_TYPES_SQL), async (rows) => {
    for (const m of rows) {
      const r = scrubPii(m.body || '');
      if (!r.changed) continue;
      const { error } = await sb
        .from('conversation_messages')
        .update({ body: r.text, metadata: { ...(m.metadata || {}), partially_redacted: true } })
        .eq('id', m.id);
      check('scrubbing an operator message', error);
      summary.operator_messages_scrubbed++;
    }
  });

  // ─── 3. Scrub notes (operator-internal) ────────────────────────
  await eachPage<TextRow>('notes', conversationIds, (ids) => sb
    .from('conversation_notes')
    .select('id,body,metadata')
    .eq('workspace_id', wsId)
    .in('conversation_id', ids), async (rows) => {
    for (const n of rows) {
      const r = scrubPii(n.body || '');
      if (!r.changed) continue;
      const { error } = await sb
        .from('conversation_notes')
        .update({ body: r.text, metadata: { ...(n.metadata || {}), partially_redacted: true } })
        .eq('id', n.id);
      check('scrubbing a note', error);
      summary.notes_scrubbed++;
    }
  });

  // ─── 3a. The timeline's own copies ─────────────────────────────
  // An offline capture's address and number, the first words of a note, a
  // rating's comment.
  await eachPage<{ id: string; event_type: string; payload: Row | null }>('conversation events', conversationIds, (ids) => sb
    .from('conversation_events')
    .select('id,event_type,payload')
    .eq('workspace_id', wsId)
    .in('conversation_id', ids), async (rows) => {
    for (const e of rows) {
      const payload = withoutPerson(e.payload);
      if (!payload) continue;
      const { error } = await sb.from('conversation_events').update({ payload }).eq('id', e.id);
      check('anonymizing a conversation event', error);
      if (e.event_type === 'rated' && e.payload?.comment != null) summary.rating_comments_cleared++;
    }
  });

  // ─── 3b. What the AI kept of them ──────────────────────────────
  await anonymizeAiTexts(sb, wsId, conversationIds, summary);

  // ─── 4. Delete the subject's files (storage + row) ─────────────
  await deleteSubjectFiles(config, sb, wsId, subject, conversationIds, callIds, summary);

  // ─── 4b. Clear the subject's rating comments ────────────────────
  // What the visitor wrote under a rating is their text like a message: the
  // chat rating (conversation_ratings, migration 276) and the copy of it in
  // the timeline's `rated` event, and a call's rating (call_ratings) of a
  // call in one of their conversations or sessions. The scores stay (they
  // name nobody). Idempotent: only rows that still hold a comment.
  summary.rating_comments_cleared += await clearRatingComments(sb, wsId, conversationIds, callIds);

  // ─── 4c. Their calls and callback requests ─────────────────────
  await anonymizeCalls(sb, wsId, calls, callbacks, summary);

  // ─── 4c-2. Their answers to forms, their ways through guided flows ─
  // While the conversation, the contact and the visitor id still lead to them.
  for (const ids of slices((await readSubjectFormSubmissions(sb, wsId, subject, links, 'id,contact_id')).map((row) => String(row.id)))) {
    const { data: removed, error } = await sb.from('widget_form_submissions').delete().eq('workspace_id', wsId).in('id', ids).select('id');
    check('deleting widget_form_submissions', error);
    summary.form_submissions_deleted += removed?.length || 0;
  }
  for (const ids of slices((await readSubjectFlowRuns(sb, wsId, links, 'id,conversation_id')).map((row) => String(row.id)))) {
    const { data: removed, error } = await sb.from('widget_flow_runs').delete().eq('workspace_id', wsId).in('id', ids).select('id');
    check('deleting widget_flow_runs', error);
    summary.flow_runs_deleted += removed?.length || 0;
  }

  // ─── 4c-3. The tickets of their conversations ───────────────────
  // The reference names nobody. A request sent again finds none of them.
  for (const ticket of await readSubjectTickets(sb, wsId, links, 'id,visitor_id')) {
    if (String(ticket.visitor_id).startsWith(ANON_VISITOR_PREFIX)) continue;
    const { error } = await sb
      .from('visitor_tickets')
      .update({
        subject: ERASED_MESSAGE_BODY, visitor_id: `${ANON_VISITOR_PREFIX}${crypto.randomBytes(12).toString('hex')}`,
        client_ticket_id: crypto.randomUUID(), request_hash: crypto.randomBytes(32).toString('hex'),
      })
      .eq('id', String(ticket.id))
      .eq('workspace_id', wsId);
    check('anonymizing a ticket', error);
    summary.tickets_anonymized++;
  }

  // ─── 4d. The operator notification emails about them ───────────
  // A transcript, a digest's list of subjects, the contact's name: queued or
  // sent (notificationEmail/erasure.ts).
  if (conversationIds.length > 0) {
    const jobs = await deleteNotificationJobsAboutConversations(config, wsId, conversationIds);
    check('deleting notification emails', jobs.error);
    summary.notification_emails_deleted += jobs.count;
  }

  // ─── 5. Anonymize conversations + visitor_sessions ─────────────
  // The conversation's own copies first: its subject, what the AI remembers
  // of the person, and their address on a channel (a new message of theirs
  // starts a new conversation).
  for (const c of ownConversations) {
    const metadata = withoutPerson(c.metadata);
    if (!metadata && c.subject == null) continue;
    const { error } = await sb
      .from('conversations')
      .update({ subject: null, ...(metadata ? { metadata } : {}) })
      .eq('id', String(c.id))
      .eq('workspace_id', wsId);
    check('anonymizing a conversation', error);
  }
  for (const ids of slices(conversationIds)) {
    const { data: changed, error } = await sb
      .from('conversations')
      .update({ contact_id: null })
      .in('id', ids)
      .not('contact_id', 'is', null)
      .select('id');
    check('unlinking conversations', error);
    summary.conversations_anonymized += changed?.length || 0;
  }

  // ─── 5b. The visitor's tracking data (before their ids change) ──
  await anonymizeVisitorTracking(sb, wsId, sessionIds, visitorIds, summary);

  // A new visitor id and nothing that singles the visitor out
  // (anonymizedSessionPatch), on each session row.
  for (const s of ownSessions) {
    const visitorId = String(s.visitor_id || '');
    const rotated = visitorId.startsWith(ANON_VISITOR_PREFIX);
    // Done before (a re-run): nothing left to clear.
    if (rotated && s.ip_raw == null && s.current_page == null) continue;
    const { error } = await sb
      .from('visitor_sessions')
      .update(anonymizedSessionPatch(rotated ? visitorId : anonVisitorId(visitorId || String(s.id))))
      .eq('id', String(s.id));
    check('anonymizing a visitor session', error);
    summary.visitor_sessions_anonymized++;
  }

  // ─── 6. Delete contact verifications, identity merges, tokens ──
  // A link of one of their visitor ids to another contact is that contact's.
  // The token in a browser would lead its next visit back to the contact.
  const removals: Array<{ table: 'contact_verifications' | 'identity_merges' | 'user_continuity_tokens'; column: string; values: string[] }> = [
    { table: 'user_continuity_tokens', column: 'contact_id', values: subject.contact_ids },
    { table: 'contact_verifications', column: 'visitor_id', values: visitorIds },
    { table: 'contact_verifications', column: 'identifier', values: subject.emails },
    { table: 'identity_merges', column: 'contact_id', values: subject.contact_ids },
  ];
  for (const { table, column, values } of removals) {
    for (const slice of slices(values)) {
      const { data: removed, error } = await sb
        .from(table)
        .delete()
        .eq('workspace_id', wsId)
        .filter(column, 'in', filterValueList(slice))
        .select('id');
      check(`deleting ${table}`, error);
      if (table === 'identity_merges') summary.identity_merges_deleted += removed?.length || 0;
      else if (table === 'user_continuity_tokens') summary.visitor_links_deleted += removed?.length || 0;
      else summary.verifications_deleted += removed?.length || 0;
    }
  }

  // ─── 7. Anonymize email_logs ────────────────────────────────────
  if (subject.emails.length > 0) {
    for (const email of subject.emails) {
      const hash = `anon_${crypto.createHash('sha256').update(`e:${email}`).digest('hex').slice(0, 16)}@anonymized.local`;
      const { data: changed, error } = await sb
        .from('email_logs')
        .update({ recipient_email: hash, metadata: {} })
        .eq('workspace_id', wsId)
        .eq('recipient_email', email)
        .select('id');
      check('anonymizing email logs', error);
      summary.email_logs_anonymized += changed?.length || 0;
    }
  }

  // ─── 8. Anonymize / delete the contacts row(s) ─────────────────
  if (subject.contact_ids.length > 0) {
    // If there are surviving conversations, anonymize the contact row;
    // else hard-delete.
    if (conversationIds.length > 0) {
      const { data: changed, error } = await sb
        .from('contacts')
        .update({
          email: null,
          phone: null,
          name: null,
          notes: null,
          avatar_url: null,
          // The key is the record of a WebYar-owned avatar; clearing only the
          // URL column would leave the object still addressable from the row.
          avatar_storage_key: null,
          tags: [],
          metadata: { anonymized: true, anonymized_at: new Date().toISOString() },
        })
        .in('id', subject.contact_ids)
        .eq('workspace_id', wsId)
        .select('id');
      check('anonymizing contacts', error);
      summary.contacts_anonymized = changed?.length || 0;
    } else {
      const { data: removed, error } = await sb.from('contacts').delete().in('id', subject.contact_ids).eq('workspace_id', wsId).select('id');
      check('deleting contacts', error);
      summary.contacts_anonymized = removed?.length || 0;
    }
  }

  return summary;
}