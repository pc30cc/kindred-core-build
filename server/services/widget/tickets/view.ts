/**
 * A visitor's tickets as they read them (docs/visitor-widget/P5.md §2, §5.2):
 * the conversations that are theirs and have a ticket, each with its state and
 * the answers they have not seen. Whose a ticket is follows from whose the
 * conversation is: never from the ticket, and never from its reference.
 */
import type { ServerConfig } from '../../../config.js';
import type { ServiceClient } from '../../../supabase.js';
import { isVisitorVisibleMessageMeta } from '../../../routes/widgetAttachments.js';
import { TICKET_LIMITS, ticketState, type VisitorTicket } from '../../../../shared/visitorTickets.js';
import { isActionableCustomerTurn, isQualifiedCustomerFacingAnswer, type NeedsReplyMessage } from '../../needsReply.js';
import { isReplyToVisitor } from '../visitorReplies.js';
import { scopeOrFilter, WIDGET_CHANNEL_FILTER, type VisitorConversationScope } from '../visitorConversations.js';
import { ticketsAreOn } from './gate.js';
import { madeWith } from './rows.js';

interface Thread {
  id: string;
  status: string;
  created_at: string;
  updated_at: string;
  ticket: { reference: string; subject: string; created_at: string };
}
type Message = NeedsReplyMessage & { conversation_id: string; created_at: string };

const THREAD_COLUMNS = 'id, status, created_at, updated_at, ticket:visitor_tickets!inner(reference, subject, created_at)';
const MESSAGE_COLUMNS = 'conversation_id, sender_type, body, created_at, metadata';
/** The newest messages read for the whole list, as many as GET /conversations reads. */
const MESSAGE_WINDOW = 500;
/** Of one conversation whose last turn that did not reach. */
const TURN_WINDOW = 50;

/** The newest messages the visitor reads; `more`: there may be older ones. */
async function newestMessages(sb: ServiceClient, conversationIds: string[], limit: number): Promise<{ messages: Message[]; more: boolean }> {
  const { data, error } = await sb.from('conversation_messages').select(MESSAGE_COLUMNS).in('conversation_id', conversationIds)
    .in('sender_type', ['contact', 'agent', 'ai'])
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit);
  if (error) throw new Error(`reading the messages of tickets: ${error.message}`);
  const read = (data ?? []) as Message[];
  return { messages: read.filter((m) => isVisitorVisibleMessageMeta(m.metadata)), more: read.length >= limit };
}

/** Who wrote last, newest first; null when nobody did. The AI is the team. */
function lastTurn(messages: readonly Message[]): 'visitor' | 'team' | null {
  for (const m of messages) {
    if (isActionableCustomerTurn(m)) return 'visitor';
    if (isQualifiedCustomerFacingAnswer(m)) return 'team';
  }
  return null;
}

async function asVisitorTickets(sb: ServiceClient, workspaceId: string, visitorId: string, threads: Thread[]): Promise<VisitorTicket[]> {
  if (!threads.length) return [];
  const ids = threads.map((t) => t.id);
  const [reads, { messages, more }] = await Promise.all([
    sb.from('widget_conversation_reads').select('conversation_id, last_read_at')
      .eq('workspace_id', workspaceId).eq('visitor_id', visitorId).in('conversation_id', ids),
    newestMessages(sb, ids, MESSAGE_WINDOW),
  ]);
  if (reads.error) throw new Error(`reading what was seen of tickets: ${reads.error.message}`);
  const readAt = new Map(((reads.data ?? []) as Array<{ conversation_id: string; last_read_at: string }>)
    .map((r) => [r.conversation_id, Date.parse(r.last_read_at)]));
  const of = new Map<string, Message[]>(ids.map((id) => [id, []]));
  for (const m of messages) of.get(m.conversation_id)?.push(m);

  return Promise.all(threads.map(async (thread) => {
    const own = of.get(thread.id)!;
    let turn = lastTurn(own);
    // Only an open one asks who wrote last; its messages may lie behind the others'.
    if (!turn && thread.status === 'open' && more) turn = lastTurn((await newestMessages(sb, [thread.id], TURN_WINDOW)).messages);
    const seen = readAt.get(thread.id) ?? 0;
    return {
      reference: thread.ticket.reference, subject: thread.ticket.subject, state: ticketState(thread.status, turn),
      conversation_id: thread.id, created_at: thread.ticket.created_at, updated_at: thread.updated_at,
      unread: own.filter((m) => Date.parse(m.created_at) > seen && isReplyToVisitor(m)).length,
    };
  }));
}

/** The visitor's tickets, the one touched last first. `scope`: what is theirs (resolveVisitorConversationScope). */
export async function listVisitorTickets(
  sb: ServiceClient, workspaceId: string, visitorId: string, scope: VisitorConversationScope,
): Promise<VisitorTicket[]> {
  const theirs = scopeOrFilter(scope);
  if (!theirs) return [];
  const { data, error } = await sb.from('conversations').select(THREAD_COLUMNS)
    .eq('workspace_id', workspaceId).or(theirs).or(WIDGET_CHANNEL_FILTER)
    .order('updated_at', { ascending: false }).limit(TICKET_LIMITS.listed);
  if (error) throw new Error(`reading a visitor's tickets: ${error.message}`);
  return asVisitorTickets(sb, workspaceId, visitorId, (data ?? []) as unknown as Thread[]);
}

export interface TicketView {
  ticket: VisitorTicket;
  /** The conversation was made with the ticket; it was not there before. */
  ownConversation: boolean;
}

/** The ticket of a conversation that is known to be this visitor's, or null. */
export async function readVisitorTicket(sb: ServiceClient, workspaceId: string, visitorId: string, conversationId: string): Promise<TicketView | null> {
  const { data, error } = await sb.from('conversations').select(THREAD_COLUMNS)
    .eq('workspace_id', workspaceId).eq('id', conversationId).maybeSingle();
  if (error) throw new Error(`reading a ticket: ${error.message}`);
  if (!data) return null;
  const thread = data as unknown as Thread;
  const [ticket] = await asVisitorTickets(sb, workspaceId, visitorId, [thread]);
  return { ticket, ownConversation: madeWith(thread.created_at, thread.ticket.created_at) };
}

/**
 * `ticket` of GET /history: absent while there are no tickets, for a
 * conversation that is none, and when it cannot be read, which costs nobody
 * the thread. Never throws.
 */
export async function ticketOfThread(
  config: ServerConfig, sb: ServiceClient, workspaceId: string, visitorId: string | undefined, conversationId: string,
): Promise<{ ticket?: VisitorTicket }> {
  try {
    const view = visitorId && await ticketsAreOn(config, workspaceId) ? await readVisitorTicket(sb, workspaceId, visitorId, conversationId) : null;
    return view ? { ticket: view.ticket } : {};
  } catch (err) {
    console.warn('[widget-tickets]', err instanceof Error ? err.message : err);
    return {};
  }
}
