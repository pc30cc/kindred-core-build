/** The rows of `visitor_tickets` (migration 464; docs/visitor-widget/P5.md §3). */
import { randomBytes } from 'node:crypto';
import type { ServiceClient } from '../../../supabase.js';
import { ticketReference, type TicketSource } from '../../../../shared/visitorTickets.js';
import { LIVE_CONVERSATION_STATUSES, scopeOrFilter, WIDGET_CHANNEL_FILTER, type VisitorConversationScope } from '../visitorConversations.js';

/** Before migration 464 there are no tickets. */
export const ticketsMissing = (error: { code?: string | null } | null | undefined): boolean => ['42P01', 'PGRST205'].includes(String(error?.code));

/** Whether a conversation is a ticket already. Throws when that cannot be read. */
export async function isTicket(sb: ServiceClient, conversationId: string): Promise<boolean> {
  return !!(await readTicket(sb, 'conversation_id', conversationId));
}

export interface TicketRow {
  id: string;
  conversation_id: string;
  reference: string;
  source: TicketSource;
  department_id: string | null;
  client_ticket_id: string;
  request_hash: string;
  follow_up_of: string | null;
  /** When the team was told of it; null: a request sent again tells them. */
  delivered_at: string | null;
  created_at: string;
}
const TICKET_COLUMNS = 'id, conversation_id, reference, source, department_id, client_ticket_id, request_hash, follow_up_of, delivered_at, created_at';

/** One ticket by its id or its conversation, whoever's it is: whose it is follows from the conversation. Null before 464. */
export async function readTicket(sb: ServiceClient, by: 'id' | 'conversation_id', id: string): Promise<TicketRow | null> {
  const { data, error } = await sb.from('visitor_tickets').select(TICKET_COLUMNS).eq(by, id).maybeSingle();
  if (error && !ticketsMissing(error)) throw new Error(`reading a ticket: ${error.message}`);
  return error ? null : (data as TicketRow | null) ?? null;
}

/**
 * The visitor's ticket that is not closed yet, or null: they have one at a
 * time, whatever other conversation of theirs is live beside it (as
 * visitor_ticket_create decides it, under its lock).
 */
export async function findLiveTicket(sb: ServiceClient, workspaceId: string, scope: VisitorConversationScope): Promise<TicketRow | null> {
  const theirs = scopeOrFilter(scope);
  if (!theirs) return null;
  const { data, error } = await sb.from('conversations').select(`ticket:visitor_tickets!inner(${TICKET_COLUMNS})`)
    .eq('workspace_id', workspaceId).or(theirs).or(WIDGET_CHANNEL_FILTER).in('status', [...LIVE_CONVERSATION_STATUSES])
    .order('updated_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(`reading a visitor's open ticket: ${error.message}`);
  return (data as unknown as { ticket: TicketRow } | null)?.ticket ?? null;
}

/** Whether a conversation was made with its ticket: both are written in one transaction, at its one time. */
export const madeWith = (conversationCreatedAt: string, ticketCreatedAt: string): boolean =>
  Date.parse(conversationCreatedAt) === Date.parse(ticketCreatedAt);

/** What this visitor sent under this id before, or null. */
export async function readSentTicket(sb: ServiceClient, workspaceId: string, visitorId: string, clientTicketId: string): Promise<TicketRow | null> {
  const { data, error } = await sb.from('visitor_tickets').select(TICKET_COLUMNS)
    .eq('workspace_id', workspaceId).eq('visitor_id', visitorId).eq('client_ticket_id', clientTicketId).maybeSingle();
  if (error && !ticketsMissing(error)) throw new Error(`reading a ticket that was sent: ${error.message}`);
  return error ? null : (data as TicketRow | null) ?? null;
}

/** What visitor_ticket_create() is asked for, but the reference and whether it may make a conversation. */
export interface NewTicket {
  workspaceId: string;
  visitorId: string;
  clientTicketId: string;
  requestHash: string;
  subject: string;
  body: string;
  departmentId: string | null;
  source: TicketSource;
  /** The closed ticket it goes on from. */
  followUpOf: string | null;
  contactId: string | null;
  sessionId: string | null;
  messageMetadata: Record<string, unknown>;
  tags: string[];
}

export type TicketMade =
  | { result: 'created' | 'replayed'; ticket: TicketRow; message_id: string | null }
  | { result: 'ticket_open'; ticket: TicketRow }
  | { result: 'key_reused' | 'needs_quota' };

const REFERENCE_TRIES = 3;

/** Makes the ticket, once, under the visitor's lock. `mayCreate`: also a conversation, when none of theirs is live. */
export async function createTicket(sb: ServiceClient, ticket: NewTicket, mayCreate: boolean): Promise<TicketMade> {
  for (let attempt = 1; ; attempt += 1) {
    const { data, error } = await sb.rpc('visitor_ticket_create', {
      p_workspace_id: ticket.workspaceId, p_visitor_id: ticket.visitorId, p_client_ticket_id: ticket.clientTicketId,
      p_request_hash: ticket.requestHash, p_reference: ticketReference(randomBytes(12)), p_subject: ticket.subject,
      p_department_id: ticket.departmentId, p_source: ticket.source, p_follow_up_of: ticket.followUpOf,
      p_contact_id: ticket.contactId, p_visitor_session_id: ticket.sessionId, p_body: ticket.body,
      p_message_metadata: ticket.messageMetadata, p_conversation_metadata: {}, p_tags: ticket.tags, p_may_create: mayCreate,
    });
    if (!error && data) return data as TicketMade;
    // Somebody's ticket has that reference: another one is drawn.
    if (attempt < REFERENCE_TRIES && error?.code === '23505' && error.message.includes('visitor_tickets_reference')) continue;
    throw new Error(`making a ticket: ${error?.message ?? 'no answer'}`);
  }
}

/** Takes on telling the team, for the one request that finds it not done. */
export async function claimDelivery(sb: ServiceClient, ticketId: string): Promise<boolean> {
  const { data, error } = await sb.from('visitor_tickets').update({ delivered_at: new Date().toISOString() })
    .eq('id', ticketId).is('delivered_at', null).select('id').maybeSingle();
  if (error) throw new Error(`claiming a ticket's delivery: ${error.message}`);
  return !!data;
}

/** Gives that back: the next request that is sent again tells them. */
export async function releaseDelivery(sb: ServiceClient, ticketId: string): Promise<void> {
  const { error } = await sb.from('visitor_tickets').update({ delivered_at: null }).eq('id', ticketId);
  if (error) throw new Error(`releasing a ticket's delivery: ${error.message}`);
}
