/**
 * What a ticket sets off once it is stored (docs/visitor-widget/P5.md §5.1):
 * its file, what the visitor did before it (a guided flow, the pre-chat form)
 * and everything a message of theirs does: routing, the live Inbox, the team's
 * phones. The team is told once: `delivered_at` is taken by the one request
 * that finds it empty, and given back when telling them failed, so that the
 * same request, which the widget sends again after an error, finishes it.
 */
import type { ServiceClient } from '../../../supabase.js';
import { attachUploadedFileToMessage } from '../../../routes/widgetAttachments.js';
import { recordConversationEvent } from '../../conversationEvents.js';
import { patchConversationMetadata } from '../../conversationMetadata.js';
import { flowOfMessage } from '../flows/settle.js';
import { linkPrechatAnswers } from '../forms/submissions.js';
import { linkVisitorContact } from '../openConversation.js';
import { deliverVisitorMessage, type StoredVisitorMessage } from '../visitorMessage.js';
import type { TicketVisitor } from './ask.js';
import { claimDelivery, madeWith, readTicket, releaseDelivery, type TicketRow } from './rows.js';

export interface TicketDelivery {
  /** Nobody is there now: routing says nothing to the visitor, who read so already. */
  away(): Promise<boolean>;
  /** The language they are answered in, and the one kept on their messages. */
  language: string;
  uiLanguage?: string;
  /** The guided flow the ticket was opened in. */
  flowRun?: string;
}

/** The ticket's first message, or null once it was removed. */
export async function firstMessage(sb: ServiceClient, ticket: TicketRow): Promise<StoredVisitorMessage | null> {
  const { data, error } = await sb.from('conversation_messages').select('id, conversation_id, sender_type, body, created_at, metadata, seen_at')
    .eq('conversation_id', ticket.conversation_id).filter('metadata->>client_message_id', 'eq', `ticket:${ticket.id}`).maybeSingle();
  if (error) throw new Error(`reading a ticket's message: ${error.message}`);
  return (data as StoredVisitorMessage | null) ?? null;
}

/** The conversation made ready for the team, with what the visitor did before it; `made`: it was made with the ticket. */
async function placeInConversation({ config, sb, workspaceId, visitorId }: TicketVisitor, ticket: TicketRow): Promise<{ made: boolean }> {
  const id = ticket.conversation_id;
  const { data, error } = await sb.from('conversations').select('created_at, contact_id, assigned_to').eq('id', id).maybeSingle();
  if (error || !data) throw new Error(`reading a ticket's conversation: ${error?.message ?? 'no row'}`);
  const made = madeWith(String(data.created_at), ticket.created_at);
  // What they answered before they had a conversation belongs to this one.
  const answered = made ? await linkPrechatAnswers(config, sb, { workspaceId, visitorId, conversationId: id }) : null;
  if (!made && !data.contact_id) await linkVisitorContact(sb, workspaceId, visitorId, id);
  const department = ticket.department_id ?? answered;
  await patchConversationMetadata(config, id, {
    // Its own form asked who they are: routing never waits for the pre-chat
    // form here, which it does once per conversation (chatRoutingPrechat.ts).
    routing_pending: false, routing_pending_at: ticket.created_at,
    // Whoever has the conversation keeps it.
    ...(department && !data.assigned_to ? { department_id: department } : {}),
  }, workspaceId);
  return { made };
}

export async function deliverTicket(visitor: TicketVisitor, ticket: TicketRow, how: TicketDelivery): Promise<void> {
  const { config, sb, workspaceId, visitorId } = visitor;
  const conversationId = ticket.conversation_id;
  const message = await firstMessage(sb, ticket);
  if (!message) return;
  // Each of these can be done again.
  const fileId = (message.metadata as { attachment_id?: string } | null)?.attachment_id;
  if (fileId && !(await attachUploadedFileToMessage(config, fileId, workspaceId, conversationId, message.id, { visitorId }))) {
    console.warn('[widget-tickets] file not attached:', fileId, 'message', message.id);
  }
  const { made } = await placeInConversation(visitor, ticket);
  await (await flowOfMessage(visitor, how.flowRun, conversationId))?.over('ticket');
  const [away, earlier] = await Promise.all([how.away(), ticket.follow_up_of ? readTicket(sb, 'id', ticket.follow_up_of) : null]);

  if (!(await claimDelivery(sb, ticket.id))) return;
  try {
    await deliverVisitorMessage(config, sb, {
      workspaceId, conversationId, row: message, text: String(message.body ?? ''), senderName: null, attachmentCount: fileId ? 1 : 0,
      shownLocale: how.language, uiLanguage: how.uiLanguage, quiet: away, toTeam: true, logTag: 'widget-tickets',
    });
  } catch (err) {
    await releaseDelivery(sb, ticket.id).catch((e) => console.error('[widget-tickets]', e instanceof Error ? e.message : e));
    throw err;
  }
  const event = { workspaceId, conversationId, actorType: 'visitor' } as const;
  if (made) await recordConversationEvent(config, { ...event, eventType: 'created', payload: { source: 'widget' } });
  await recordConversationEvent(config, {
    ...event, eventType: 'ticket_created', payload: { reference: ticket.reference, source: ticket.source, follow_up_of: earlier?.reference ?? null },
  });
}
