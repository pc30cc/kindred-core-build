/**
 * `ticket` of the Inbox's rows (docs/visitor-widget/P5.md §5.3): one read for a
 * whole page, whatever the plan is now, because a ticket that is there stays
 * one. A list never fails for it.
 */
import type { ServiceClient } from '../../../supabase.js';
import type { ConversationTicket } from '../../../../shared/visitorTickets.js';
import type { OperatorLocale } from '../../operatorLocale.js';
import { operatorErasedText } from '../../operatorSystemText.js';
import { ticketsMissing } from './rows.js';

type Row = Omit<ConversationTicket, 'follow_up_of'> & { conversation_id: string; previous: ConversationTicket['follow_up_of'] };

/** The tickets of these conversations, by the conversation. A subject that was erased (privacy/anonymizer.ts) says so in the reader's language. */
export async function conversationTickets(
  sb: ServiceClient, conversationIds: string[], reader: OperatorLocale | Promise<OperatorLocale>,
): Promise<Map<string, ConversationTicket>> {
  if (!conversationIds.length) return new Map();
  const [locale, { data, error }] = await Promise.all([reader, sb.from('visitor_tickets')
    .select('conversation_id, reference, subject, source, created_at, previous:follow_up_of(reference, conversation_id)')
    .in('conversation_id', conversationIds)]);
  if (error) {
    if (!ticketsMissing(error)) console.warn('[conversations] tickets not read:', error.message);
    return new Map();
  }
  return new Map(((data ?? []) as unknown as Row[]).map(({ conversation_id, previous, ...ticket }) => [conversation_id, {
    ...ticket, subject: operatorErasedText({ sender_type: 'contact', body: ticket.subject }, locale) ?? ticket.subject, follow_up_of: previous ?? null,
  }]));
}
