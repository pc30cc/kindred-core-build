/**
 * The Inbox list's per-row summary: each listed conversation's last message,
 * last visitor message, unread count, the members who wrote in it
 * (handled_by), needs_reply and waiting_since (GET /api/conversations and
 * GET /:id, routes/conversations.ts listConversationRows).
 *
 * ONE window of the newest LIST_MESSAGE_WINDOW messages of all the listed
 * conversations together is read first; while it holds every message of them
 * its summaries are exact. Past it, a busy conversation would push the others
 * out (their summary would read empty), so conversation_list_summaries()
 * (migration 303) reads every row from its own conversation. Without 303 the
 * window's partial summaries, as before. All give the same shapes.
 *
 * The preview is the last message, but a line about routing never hides the
 * visitor's words: see QUEUE_LINES and ASSIGNMENT_LINES (303's function does
 * the same since migration 438b).
 *
 * needs_reply / waiting_since follow services/needsReply.ts
 * (computeNeedsReply, computeWaitingSince); 303 does it with
 * conversation_message_turn(), its SQL twin (migration 286).
 */

import type { ServiceClient } from '../supabase.js';
import { readRows } from '../lib/pagedRows.js';
import type { AttachmentPreviewKind } from './attachmentPreviewKind.js';
import { isChannelMenuEvent } from './inboxUnread.js';
import { isActionableCustomerTurn, isQualifiedCustomerFacingAnswer, type NeedsReplyMessage } from './needsReply.js';
import { missingFileFields, operatorErasedText, operatorSystemText, withoutPlaceholderNames } from './operatorSystemText.js';
import { channelFileEntries, channelFileKind, type MissingFile } from '../../shared/channels/missingFile.js';
import { deliveryFailureReason, type DeliveryFailureReason } from '../../shared/channels/deliveryFailure.js';

/** Newest messages the fallback window reads for its previews, unread and needs-reply. */
export const LIST_MESSAGE_WINDOW = 2000;

export interface ListPreview {
  body: string;
  created_at: string;
  sender_type: string;
  sender_id?: string | null;
  sender_name?: string | null;
  attachment_id?: string | null;
  attachment_kind?: AttachmentPreviewKind | null;
  system_kind?: string | null;
  system_meta?: Record<string, unknown> | null;
  /** The visitor's message was erased at their request: `body` says so in the reader's language. */
  erased?: true;
  /** The customer's files that did not come; `body` is the sentence for them when `body_is_notice`. */
  missing_files?: MissingFile[];
  body_is_notice?: true;
  /** Why this reply did not reach the customer (shared/channels/deliveryFailure.ts). */
  delivery_failure?: DeliveryFailureReason;
}

export interface ListVisitorMessage {
  body: string;
  created_at: string;
  seen_at: string | null;
}

export interface ListSummaries {
  /**
   * How they were read: 'window' (every message of the listed
   * conversations was in the window: exact), 'rpc' (303, each conversation on
   * its own: exact), 'window-partial' (past the window without 303: a busy
   * conversation pushes the others out).
   */
  source: 'window' | 'rpc' | 'window-partial';
  lastByConv: Record<string, ListPreview>;
  byConv: Record<string, ListVisitorMessage>;
  unreadByConv: Record<string, number>;
  handledBy: Record<string, string[]>;
  needsReplyByConv: Record<string, boolean>;
  waitingSinceByConv: Record<string, string | null>;
}

/**
 * What the visitor was told while waiting ("you are in the queue", "nobody is
 * available"). Never the preview, unless the conversation has nothing else.
 */
const QUEUE_LINES: readonly string[] = ['routing_in_queue', 'routing_no_agent_available'];
/**
 * Who has the conversation. The preview as any line, but while the last
 * thing anybody wrote is the visitor's, that is what the team has to see.
 * Closed, call and rating lines are always the preview.
 */
const ASSIGNMENT_LINES: readonly string[] = ['routing_agent_joined', 'conversation_transferred', 'conversation_unassigned'];

type Locale = Parameters<typeof operatorSystemText>[1];

/**
 * The message's file: `metadata.attachment_id` (the widget and the panel) or
 * the first of a channel message's `metadata.attachments`, which names its
 * kind also while the file is on its way. One that did not come is no file of
 * the message (`missing_files`).
 */
function fileOf(meta: Record<string, unknown>): { id: string | null; kind: AttachmentPreviewKind | null } {
  if (meta.attachment_id) return { id: String(meta.attachment_id), kind: null };
  const first = channelFileEntries(meta).find((entry) => entry.status !== 'failed') as Record<string, unknown> | undefined;
  if (!first) return { id: null, kind: null };
  return {
    id: first.attachmentId ? String(first.attachmentId) : null,
    kind: channelFileKind(first.kind, first.mimeType),
  };
}

/**
 * The list preview of a message. A system notice's body is written in the
 * requesting operator's language (services/operatorSystemText.ts): an
 * installed native app that does not know the kind prints the body.
 */
function previewOf(
  m: { body?: string | null; created_at: string; sender_type: string; sender_id?: string | null },
  meta: Record<string, unknown>,
  readerLocale: Locale,
): ListPreview {
  const isSystem = m.sender_type === 'system';
  const file = fileOf(meta);
  const erased = operatorErasedText({ ...m, metadata: meta }, readerLocale);
  const undelivered = isSystem ? null : deliveryFailureReason(meta);
  return {
    ...(erased !== null ? { erased: true as const } : {}),
    body: erased ?? (isSystem ? operatorSystemText(meta, readerLocale) : null) ?? m.body ?? '',
    created_at: m.created_at,
    sender_type: m.sender_type,
    sender_id: m.sender_id ?? null,
    sender_name: null,
    // A file-only message has an empty body: the list preview must
    // describe the media instead of claiming "no messages yet".
    attachment_id: file.id,
    // The stored file's own type decides (routes/conversations.ts); this is
    // what the message says of it.
    attachment_kind: file.kind,
    // Every system notice is stored in English and frozen at insert
    // time, so the preview has to rebuild the sentence from metadata
    // (see shared/systemMessageText.ts). Shipping the whole object
    // rather than a field per kind is why the list no longer falls
    // behind the thread every time a new kind is added. The English
    // stand-ins once stored as a name ('a colleague') go out as null.
    system_kind: meta?.kind ? String(meta.kind) : null,
    system_meta: meta?.kind ? (isSystem ? withoutPlaceholderNames(meta) : meta) : null,
    ...missingFileFields({ sender_type: m.sender_type, body: m.body, metadata: meta }, readerLocale),
    ...(undelivered ? { delivery_failure: undelivered } : {}),
  };
}

interface SummaryRow {
  conversation_id: string;
  last_id: string | null;
  last_body: string | null;
  last_created_at: string | null;
  last_sender_type: string | null;
  last_sender_id: string | null;
  last_metadata: Record<string, unknown> | null;
  contact_body: string | null;
  contact_created_at: string | null;
  contact_seen_at: string | null;
  unread_count: number | string | null;
  handled_by: string[] | null;
  needs_reply: boolean | null;
  waiting_since: string | null;
}

/** "Function does not exist" (before 303): Postgres 42883, the data layer's PGRST202. */
function isFunctionMissing(error: { code?: string | null } | null | undefined): boolean {
  const code = error?.code ?? '';
  return code === '42883' || code === 'PGRST202';
}

/** The summaries of these conversations from 303, or null when it cannot be read (then the window). */
export async function readListSummariesFromFunction(
  sb: ServiceClient,
  workspaceId: string,
  ids: string[],
  localeP: Locale | Promise<Locale>,
): Promise<ListSummaries | null> {
  // One row per conversation; a read is cut at DATABASE_MAX_ROWS like any
  // other, so it is paged, and stops once every listed id has its row.
  let read: Awaited<ReturnType<typeof readRows<SummaryRow>>>;
  try {
    read = await readRows<SummaryRow>((from, to) => sb
      .rpc('conversation_list_summaries', { p_workspace_id: workspaceId, p_conversation_ids: ids })
      .order('conversation_id', { ascending: true })
      .range(from, to), ids.length);
  } catch (err) {
    console.warn('[conversations] list summaries failed, using the message window:', (err as Error | null)?.message || err);
    return null;
  }
  const { data, error } = read;
  if (error) {
    if (!isFunctionMissing(error)) {
      console.warn('[conversations] list summaries failed, using the message window:', error.message);
    }
    return null;
  }
  // The function answers a row for every listed conversation of the
  // workspace; none at all for listed ids is no answer (a stand-in that
  // knows no such function), never "they are all empty".
  if (data.length === 0) return null;
  const readerLocale = await localeP;
  const out: ListSummaries = {
    source: 'rpc', lastByConv: {}, byConv: {}, unreadByConv: {}, handledBy: {}, needsReplyByConv: {}, waitingSinceByConv: {},
  };
  for (const r of data) {
    const cid = r.conversation_id;
    if (!cid) continue;
    if (r.last_id && r.last_created_at && r.last_sender_type) {
      out.lastByConv[cid] = previewOf({
        body: r.last_body, created_at: r.last_created_at, sender_type: r.last_sender_type, sender_id: r.last_sender_id,
      }, (r.last_metadata || {}) as Record<string, unknown>, readerLocale);
    }
    if (r.contact_created_at) {
      out.byConv[cid] = { body: r.contact_body ?? '', created_at: r.contact_created_at, seen_at: r.contact_seen_at ?? null };
    }
    const unread = Number(r.unread_count ?? 0) || 0;
    if (unread > 0) out.unreadByConv[cid] = unread;
    out.handledBy[cid] = Array.isArray(r.handled_by) ? r.handled_by.map(String) : [];
    out.needsReplyByConv[cid] = r.needs_reply === true;
    out.waitingSinceByConv[cid] = r.needs_reply === true ? (r.waiting_since ?? null) : null;
  }
  return out;
}

interface WindowRow extends NeedsReplyMessage {
  id: string;
  conversation_id: string;
  body: string | null;
  created_at: string;
  sender_type: string;
  sender_id: string | null;
  seen_at: string | null;
  metadata: Record<string, unknown> | null;
}

/**
 * One window of the newest LIST_MESSAGE_WINDOW messages of all these
 * conversations together, paged (one read stops at DATABASE_MAX_ROWS).
 * `complete`: the window holds every message of them (fewer rows than it
 * takes, read without an error).
 */
async function readWindowRows(sb: ServiceClient, ids: string[]): Promise<{ rows: WindowRow[]; complete: boolean }> {
  const { data, error } = await readRows<WindowRow>((from, to) => sb
    .from('conversation_messages')
    .select('id, conversation_id, body, created_at, sender_type, sender_id, seen_at, metadata')
    .in('conversation_id', ids)
    // Bot menu/button taps are navigation, not chat content — keep them
    // out of the fetch window entirely so a visitor browsing the bot menu
    // can never push the real last message out of the preview.
    .or('metadata->>channel_menu_event.is.null,metadata->>channel_menu_event.neq.true')
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(from, to), LIST_MESSAGE_WINDOW);
  if (error) console.warn('[conversations] list window read failed:', error.message);
  return { rows: data, complete: !error && data.length < LIST_MESSAGE_WINDOW };
}

/** The summaries the window's rows give: exact when it holds every message, else partial. */
function summariesFromWindow(msgs: WindowRow[], readerLocale: Locale, source: ListSummaries['source']): ListSummaries {
  const out: ListSummaries = {
    source, lastByConv: {}, byConv: {}, unreadByConv: {}, handledBy: {}, needsReplyByConv: {}, waitingSinceByConv: {},
  };
  const agents: Record<string, Set<string>> = {};
  // Each conversation's newest message of all, without the queue lines, and
  // without the assignment lines too; and who wrote last (no system line).
  const newest: Record<string, { any: WindowRow; line?: WindowRow; plain?: WindowRow; wrote?: string }> = {};
  // Rows arrive newest-first: the first conversational turn decides the
  // obligation (computeNeedsReply); while it is owed, the customer turns
  // before it, back to the team's last answer, are the wait
  // (computeWaitingSince: an answer resets the wait).
  const decided = new Set<string>();
  const streakEnded = new Set<string>();
  for (const m of (msgs || [])) {
    const cid = m.conversation_id;
    if (!cid) continue;
    // Channel menu/button taps are navigation, not conversation content:
    // they must never drive the list preview or the unread badge (the
    // Inbox's unread number skips them by the same rule).
    const meta = (m.metadata || {}) as Record<string, unknown>;
    if (isChannelMenuEvent(meta)) continue;

    const of = (newest[cid] ||= { any: m });
    const kind = m.sender_type === 'system' ? String(meta.kind ?? '') : '';
    if (!QUEUE_LINES.includes(kind)) {
      of.line ||= m;
      if (!ASSIGNMENT_LINES.includes(kind)) of.plain ||= m;
    }
    if (m.sender_type !== 'system') of.wrote ||= m.sender_type;
    if (m.sender_type === 'agent' && m.sender_id) (agents[cid] ||= new Set<string>()).add(String(m.sender_id));

    if (isQualifiedCustomerFacingAnswer(m)) {
      if (!decided.has(cid)) out.needsReplyByConv[cid] = false;
      decided.add(cid);
      streakEnded.add(cid);
    } else if (isActionableCustomerTurn(m)) {
      if (!decided.has(cid)) {
        out.needsReplyByConv[cid] = true;
        out.waitingSinceByConv[cid] = m.created_at ?? null;
        decided.add(cid);
      } else if (out.needsReplyByConv[cid] && !streakEnded.has(cid)) {
        // Still inside the unanswered streak → the wait began earlier.
        out.waitingSinceByConv[cid] = m.created_at ?? null;
      }
    }

    if (m.sender_type !== 'contact') continue;
    if (!out.byConv[cid]) out.byConv[cid] = { body: m.body ?? '', created_at: m.created_at, seen_at: m.seen_at ?? null };
    if (!m.seen_at) out.unreadByConv[cid] = (out.unreadByConv[cid] ?? 0) + 1;
  }
  for (const [cid, of] of Object.entries(newest)) {
    const last = (of.wrote === 'contact' ? of.plain : of.line) ?? of.any;
    out.lastByConv[cid] = previewOf(last, (last.metadata || {}) as Record<string, unknown>, readerLocale);
  }
  // Sorted, as 303 sorts them: the same answer whichever way it was read.
  for (const [cid, set] of Object.entries(agents)) out.handledBy[cid] = Array.from(set).sort();
  return out;
}

/**
 * The summaries of the listed conversations (all of one workspace), every
 * one complete. `readerLocale` is the operator's language (a system
 * preview's body is written in it), read alongside.
 *
 * The window is read first: when it holds every message of the listed
 * conversations (fewer than LIST_MESSAGE_WINDOW together, which is every
 * workspace's list today), its summaries are exact and cost one read. Only a
 * list past it reads conversation_list_summaries (303), each conversation on
 * its own; without 303, the window's partial summaries as before.
 */
export async function readListSummaries(
  sb: ServiceClient,
  workspaceId: string,
  ids: string[],
  readerLocale: Locale | Promise<Locale>,
): Promise<ListSummaries> {
  const localeP = Promise.resolve(readerLocale);
  if (ids.length === 0) {
    return { source: 'window', lastByConv: {}, byConv: {}, unreadByConv: {}, handledBy: {}, needsReplyByConv: {}, waitingSinceByConv: {} };
  }
  const window = await readWindowRows(sb, ids);
  if (window.complete) return summariesFromWindow(window.rows, await localeP, 'window');
  return (await readListSummariesFromFunction(sb, workspaceId, ids, localeP))
    ?? summariesFromWindow(window.rows, await localeP, 'window-partial');
}
