/**
 * "END CHAT": the visitor ends their own widget conversation
 * (docs/visitor-widget/P6.md §5.1; migration 465).
 *
 * The end itself is one SQL function under the conversation's row lock
 * (conversation_close_by_visitor): the status, the close markers with their
 * own reason `visitor`, the timeline event and the visitor's nameless closed
 * line («گفتگو به پایان رسید», then the template's rating card) are written
 * together or not at all, and once: the second of two tabs, a visitor beside
 * an operator or beside the inactivity close reads `already` and writes
 * nothing. A live call refuses it.
 *
 * It ends as a close by the team ends, with no grace: nothing brings the
 * conversation back but an operator who writes in it or reopens it, and the
 * visitor's next message starts a new one. Nobody is mailed a transcript for
 * it (as after the inactivity close).
 */
import type { ServerConfig } from '../../../config.js';
import type { EndChatAnswer } from '../../../../shared/widgetControls.js';
import { getServiceClient } from '../../../supabase.js';
import { withdrawInvitationsOfConversations } from '../../calls/invitations.js';
import { prepareClosedLine, readLatestClosedRow, type PreparedClosedLine } from '../../conversationClosedNotice.js';
import { threadEndPatch } from '../../conversationLifecycle.js';
import { buildMessageEnvelope, publishConversationEvent, publishOperatorEvent } from '../../realtime/publish.js';
import { noteRatingReminder } from '../../visitorRatingReminder.js';

/** What conversation_close_by_visitor answers. */
interface EndRow {
  outcome: 'closed' | 'already' | 'call_active' | 'not_found' | 'not_widget';
  from_status: string | null;
  closed_at: string | null;
  line_id: string | null;
  line_created_at: string | null;
  event_id: string | null;
  event_type: string | null;
  event_created_at: string | null;
  closed_outcome: string | null;
}

export type EndedChat = { outcome: 'ended'; answer: EndChatAnswer } | { outcome: 'not_owned' | 'call_active' };

interface Chat { workspaceId: string; conversationId: string }

/**
 * Ends the conversation, which the caller has proven to be this visitor's.
 * Throws when it cannot be done just now (the line could not be prepared, the
 * function failed or is not there): the visitor asks again, and an end that
 * did go through is then the `already` of the next answer.
 */
export async function endVisitorChat(config: ServerConfig, chat: Chat): Promise<EndedChat> {
  // A failed read throws, so nothing is closed without the line it is due.
  const line = await prepareClosedLine(config, { ...chat, by: 'visitor' });
  const { data, error } = await getServiceClient(config).rpc('conversation_close_by_visitor', {
    p_workspace_id: chat.workspaceId,
    p_conversation_id: chat.conversationId,
    p_thread_end: threadEndPatch(new Date().toISOString()),
    p_line_body: line?.body ?? null,
    p_line_metadata: line?.metadata ?? null,
  });
  if (error) throw new Error(`ending the conversation: ${error.message}`);
  const end = ((Array.isArray(data) ? data[0] : data) ?? null) as EndRow | null;
  switch (end?.outcome) {
    case 'closed':
      void afterEnd(config, chat, end, line);
      break;
    case 'already':
      break;
    case 'call_active':
      return { outcome: 'call_active' };
    case 'not_found':
    case 'not_widget':
      return { outcome: 'not_owned' };
    default:
      throw new Error('ending the conversation: no answer');
  }
  const already = end.outcome === 'already';
  return { outcome: 'ended', answer: { ok: true, status: 'closed', closed_id: end.line_id ?? await lineOfThread(config, chat), already } };
}

/** The closed line the thread ends with (one said twice in a row is written once); null while it is on its way or cannot be read. */
async function lineOfThread(config: ServerConfig, chat: Chat): Promise<string | null> {
  try {
    return (await readLatestClosedRow(getServiceClient(config), chat.conversationId))?.id ?? null;
  } catch {
    return null;
  }
}

/** The echoes of an end the database holds. Each on its own; none of them can undo it or fail the visitor's answer. */
async function afterEnd(config: ServerConfig, chat: Chat, end: EndRow, line: PreparedClosedLine | null): Promise<void> {
  const ids = { conversation_id: chat.conversationId, workspace_id: chat.workspaceId, actor_id: null };
  // The Inbox lists move as for the team's close (routes/conversations.ts,
  // PATCH), with nobody as the actor: from open or pending it is a resolve
  // for them, from resolved an update.
  void publishOperatorEvent(config, {
    kind: end.from_status === 'resolved' ? 'conversation_updated' : 'conversation_resolved',
    ...ids,
    changes: { status: { from: end.from_status, to: 'closed' } },
    reason: 'visitor',
    updated_at: end.closed_at,
  }).catch(() => undefined);
  // recordConversationEvent's echo, for the event the SQL wrote.
  if (end.event_id) {
    void publishOperatorEvent(config, {
      kind: 'timeline_event',
      ...ids,
      event_id: end.event_id,
      event_type: end.event_type,
      actor_type: 'visitor',
      created_at: end.event_created_at,
    }).catch(() => undefined);
  }
  // The line, live: this visitor's other tabs and the open Inbox. At once,
  // because no message brings this conversation back (the inactivity close
  // waits out its grace first).
  if (end.line_id && line) {
    void publishConversationEvent(config, chat.workspaceId, chat.conversationId, buildMessageEnvelope({
      id: end.line_id,
      conversation_id: chat.conversationId,
      sender_type: 'system',
      body: line.body,
      created_at: end.line_created_at,
      metadata: line.metadata,
      seen_at: null,
    })).catch(() => undefined);
  }
  // A call invitation nobody answered yet ends with it (never throws).
  void withdrawInvitationsOfConversations(config, chat.workspaceId, [chat.conversationId]);
  // Routing's skip list was this thread's: a later one may go to anyone.
  void forgetSkippedOperators(config, chat);
  if (end.line_id && end.closed_outcome === 'ai_resolved') void noteRatingReminder(config, { ...chat, closedLineId: end.line_id });
}

async function forgetSkippedOperators(config: ServerConfig, chat: Chat): Promise<void> {
  try {
    const { error } = await getServiceClient(config).rpc('chat_routing_skip', {
      p_workspace_id: chat.workspaceId,
      p_conversation_id: chat.conversationId,
      p_user_id: null,
    });
    if (error && error.code !== '42883') console.warn('[end-chat] skip list reset failed:', error.message);
  } catch { /* the next thread is judged as before */ }
}
