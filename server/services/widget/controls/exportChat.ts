/**
 * A visitor's own conversation for their printout
 * (docs/visitor-widget/P6.md §5.2).
 *
 * The rows are the ones GET /api/widget/history shows, by its order and its
 * filters. What leaves of each is written out here, field by field: who, the
 * name the thread shows, the text, the name of the file; of a system row only
 * the kinds the thread says as a sentence (EXPORT_SYSTEM_KINDS), with what
 * that sentence needs. Nothing is a copy with things taken out of it, so an
 * id, a visitor code, a page or e-mail address, a link of ours or a note's
 * mark that a row holds, or one day will, is not in it by being forgotten.
 *
 * A failed read of the conversation, its messages or their files throws: part
 * of it is never given as all of it. A name that could not be read is left out,
 * as in the thread.
 */
import type { ServerConfig } from '../../../config.js';
import { CONTROL_LIMITS, EXPORT_SYSTEM_KINDS, type ChatExport, type ChatExportRow, type ExportSystemKind } from '../../../../shared/widgetControls.js';
import { isDefaultAiAgentName, visitorDisplayName } from '../../../../shared/systemMessages.js';
import { cutText } from '../../../../shared/cutText.js';
import { enrichMessagesWithAttachments, filterVisitorVisibleMessages, type PublicAttachmentMeta } from '../../../routes/widgetAttachments.js';
import { getServiceClient } from '../../../supabase.js';
import { cleanFileName } from '../../attachmentFileName.js';
import type { OwnedConversation } from '../security.js';
import { enrichMessagesWithSender } from '../senderIdentity.js';

/** As many rows as GET /history describes at a time: a longer list of ids is asked for in parts. */
const FILES_AT_A_TIME = 200;

interface StoredRow {
  id: string;
  body: string | null;
  sender_type: string;
  sender_id: string | null;
  created_at: string;
  metadata: unknown;
}
/** A row with what senderIdentity.ts and widgetAttachments.ts add to it. */
interface ThreadRow extends Omit<StoredRow, 'sender_id'> {
  sender_name?: string | null;
  attachment?: PublicAttachmentMeta;
}

const isoOf = (value: unknown): string | null => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
};

/** At most `max` of it, a cut one ending in "…". */
const atMost = (text: string, max: number): string => (text.length > max ? `${cutText(text, max - 1)}…` : text);

const nameOf = (value: unknown): string | null => {
  const name = visitorDisplayName(value);
  return name && atMost(name, CONTROL_LIMITS.exportName);
};

/** The file's own name: no folders before it, nothing invisible that turns it round. */
const fileNameOf = (file: PublicAttachmentMeta): string =>
  atMost(cleanFileName(String(file.file_name ?? '').split(/[\\/]/).pop()) || 'file', CONTROL_LIMITS.exportFileName);

const metaOf = (value: unknown): Record<string, unknown> =>
  (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});

const kindOf = (meta: Record<string, unknown>): ExportSystemKind | null => EXPORT_SYSTEM_KINDS.find((kind) => kind === meta.kind) ?? null;

type SystemRowMeta = Extract<ChatExportRow, { who: 'system' }>['meta'];

/** What Core's systemRowText reads of that kind. */
function systemMeta(kind: ExportSystemKind, meta: Record<string, unknown>): SystemRowMeta {
  if (kind === 'call_ended') {
    const seconds = Math.floor(Number(meta.duration_seconds));
    return {
      ...(seconds > 0 && Number.isFinite(seconds) ? { duration_seconds: seconds } : {}),
      ...(meta.end_reason === 'failed' ? { end_reason: 'failed' as const } : {}),
      ...(meta.ended_by === 'operator' || meta.ended_by === 'visitor' ? { ended_by: meta.ended_by } : {}),
    };
  }
  // A transfer names whoever has the chat now; a closed line only its closer.
  const name = nameOf(meta.agent_name) ?? (kind === 'conversation_closed' ? null : nameOf(meta.to_name));
  return name ? { agent_name: name } : {};
}

/** One row as it is printed, or null for one the thread says nothing with. */
function exportRow(row: ThreadRow): ChatExportRow | null {
  const at = isoOf(row.created_at);
  if (!at) return null;
  if (row.sender_type === 'system') {
    const meta = metaOf(row.metadata);
    const kind = kindOf(meta);
    return kind && { at, who: 'system', kind, meta: systemMeta(kind, meta) };
  }
  const text = atMost(String(row.body ?? ''), CONTROL_LIMITS.exportText);
  const file = row.attachment ? fileNameOf(row.attachment) : null;
  if (!text.trim() && !file) return null;
  if (row.sender_type === 'contact') return { at, who: 'visitor', name: null, text, file };
  if (row.sender_type === 'ai') {
    // The built-in name is no name (Core's aiOwnName).
    return { at, who: 'ai', name: isDefaultAiAgentName(row.sender_name) ? null : nameOf(row.sender_name), text, file };
  }
  // A person of the team, or a line the workspace had written for it.
  return { at, who: 'team', name: nameOf(row.sender_name), text, file };
}

/** The conversation, which the caller has proven to be this visitor's, as its printout: the newest messages, oldest first. */
export async function exportVisitorChat(config: ServerConfig, workspaceId: string, conversation: OwnedConversation): Promise<ChatExport> {
  const sb = getServiceClient(config);
  const [opened, stored] = await Promise.all([
    sb.from('conversations').select('created_at').eq('id', conversation.id).maybeSingle(),
    sb.from('conversation_messages')
      .select('id, body, sender_type, sender_id, created_at, metadata')
      .eq('conversation_id', conversation.id)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(CONTROL_LIMITS.exportMessages + 1),
  ]);
  if (opened.error || !opened.data) throw new Error(`reading the conversation: ${opened.error?.message ?? 'no row'}`);
  if (stored.error) throw new Error(`reading the messages: ${stored.error.message}`);
  const newest = (stored.data ?? []) as StoredRow[];

  const shown = filterVisitorVisibleMessages(newest.slice(0, CONTROL_LIMITS.exportMessages).reverse())
    .map(({ sender_id, ...row }) => ({ ...row, _sender_id: sender_id, role: row.sender_type === 'contact' ? 'visitor' : row.sender_type === 'system' ? 'system' : 'agent' }));
  const described: unknown[] = [];
  for (let at = 0; at < shown.length; at += FILES_AT_A_TIME) {
    described.push(...await enrichMessagesWithAttachments(config, workspaceId, shown.slice(at, at + FILES_AT_A_TIME), { conversationId: conversation.id, strict: true }));
  }
  const thread = await enrichMessagesWithSender(config, sb, described, workspaceId) as ThreadRow[];

  const startedAt = isoOf((opened.data as { created_at?: unknown }).created_at);
  if (!startedAt) throw new Error('reading the conversation: no time');
  const meta = metaOf(conversation.metadata);
  return {
    started_at: startedAt,
    // When it ended for the visitor, as their list says it (GET /conversations `endedAt`).
    ended_at: conversation.status === 'closed'
      ? isoOf(meta.routing_thread_ended_at) ?? isoOf(meta.ai_thread_reset_at) ?? isoOf(conversation.updated_at)
      : null,
    truncated: newest.length > CONTROL_LIMITS.exportMessages,
    rows: thread.map(exportRow).filter((row): row is ChatExportRow => row !== null),
  };
}
