/**
 * A message left in place of a ticket whose answer never came (POST
 * /api/widget/offline-messages with `client_ticket_id`, docs/visitor-widget/P5.md
 * §5.3): the request may have made the ticket all the same. Then the same
 * words are that ticket, and other ones go on in its conversation: never a
 * second conversation beside it.
 */
import { verifyConversationOwnership } from '../security.js';
import { isLiveConversationStatus } from '../visitorConversations.js';
import type { TicketVisitor } from './ask.js';
import { deliverTicket, firstMessage, type TicketDelivery } from './deliver.js';
import { readSentTicket } from './rows.js';

export interface SentTicket {
  conversationId: string;
  messageId: string | null;
  /** It can be written in: not closed. */
  open: boolean;
  /** Whether the ticket says this already, however it is spaced. */
  says(message: string): boolean;
}

const flat = (text: unknown): string => String(text ?? '').replace(/\s+/g, ' ').trim();

/** The ticket that request made, told to the team if it was not yet; null when it made none, or one that is theirs no longer. */
export async function sentTicket(visitor: TicketVisitor, clientTicketId: string, how: TicketDelivery): Promise<SentTicket | null> {
  const { config, sb, req, workspaceId, visitorId } = visitor;
  const ticket = await readSentTicket(sb, workspaceId, visitorId, clientTicketId);
  if (!ticket) return null;
  const owned = await verifyConversationOwnership(config, ticket.conversation_id, workspaceId, null, null, req);
  if (owned.failed) throw new Error('conversation_read_failed');
  if (!owned.valid) return null;
  if (!ticket.delivered_at) await deliverTicket(visitor, ticket, how);
  const message = await firstMessage(sb, ticket);
  return {
    conversationId: ticket.conversation_id, messageId: message?.id ?? null, open: isLiveConversationStatus(owned.conversation?.status),
    says: (text) => !!message && flat(message.body) === flat(text),
  };
}
