/**
 * POST /api/widget/tickets (docs/visitor-widget/P5.md §5.1): one submission
 * gives one ticket. What was sent before under the same id is answered first,
 * whatever has changed since; then the form and its file are checked; the
 * ticket is made in one transaction (visitor_ticket_create, migration 452) and
 * told to the team after it (deliver.ts). Nothing here logs what was written.
 */
import type { ServerConfig } from '../../../config.js';
import { visitorFileSendable } from '../../../routes/widgetAttachments.js';
import { prechatPrivacyOf } from '../../../../shared/prechatPolicy.js';
import {
  readTicketAnswers, TICKET_FIELD_IDS, ticketBody, type TicketAnswers, type TicketFormSetting, type TicketSource, type VisitorTicket,
} from '../../../../shared/visitorTickets.js';
import { checkMaxConversationsAllowance, enforceMaxConversationsLimit } from '../../billing/conversationLimit.js';
import { locksEnabled } from '../../billing/locks/state.js';
import { resolveAvailability, type AvailabilitySnapshot } from '../availability.js';
import { readFlowRun } from '../flows/runs.js';
import { contentHash, departmentGone, type Refusal } from '../forms/submissions.js';
import { readPrechatRow, recordPrivacyConsent } from '../prechatEffective.js';
import { verifyConversationOwnership } from '../security.js';
import { contactOfTypedDetails, newestVisitorSession } from '../visitorContactDetails.js';
import { resolveVisitorConversationScope } from '../visitorConversations.js';
import { askTicket, takesNothing, ticketVoice, type TicketAsk, type TicketVisitor, type TicketVoice } from './ask.js';
import { deliverTicket } from './deliver.js';
import { createTicket, findLiveTicket, readSentTicket, readTicket, type NewTicket, type TicketMade, type TicketRow } from './rows.js';
import { readVisitorTicket, type TicketView } from './view.js';

export interface TicketRequest {
  client_ticket_id: string;
  revision: number;
  answers: Record<string, unknown>;
  source: TicketSource;
  locale?: string;
  ui_language?: string;
  privacy_consent?: boolean;
  flow_run?: string;
  /** The conversation of a closed ticket of theirs. */
  follow_up_of?: string;
}

export interface TicketAnswer {
  ticket: VisitorTicket;
  /** The owner's own words once it was sent, or ''. */
  text: string;
  /** The visitor's live conversation became the ticket. */
  continued: boolean;
  /** This request had been answered before. */
  replayed?: true;
}
/** `answered`: the quota rule has written its own refusal. */
export type TicketOutcome = TicketAnswer | { refused: Refusal } | { answered: true };

const refuse = (status: number, body: Record<string, unknown>): { refused: Refusal } => ({ refused: { status, body } });
/** With a `code`, as every 403 of these routes (gate.ts). */
const forbidden = (error: string) => refuse(403, { error, code: error });

/** One request, with everything it is decided by. */
interface Submission {
  visitor: TicketVisitor;
  setting: TicketFormSetting;
  voice: TicketVoice;
  request: TicketRequest;
  hash: string;
  /** Whether anybody is there, asked once. */
  availability(): Promise<AvailabilitySnapshot>;
}

export async function submitTicket(visitor: TicketVisitor, setting: TicketFormSetting, request: TicketRequest): Promise<TicketOutcome> {
  const { config, sb, workspaceId, visitorId } = visitor;
  const voice = await ticketVoice(visitor, setting, request.ui_language ?? request.locale);
  let now: Promise<AvailabilitySnapshot> | null = null;
  const sub: Submission = {
    visitor, setting, voice, request,
    hash: contentHash([request.answers, request.source, request.follow_up_of ?? null]),
    availability: () => (now ??= resolveAvailability(config, { workspaceId, locale: voice.language.id })),
  };
  const sent = async (): Promise<TicketOutcome | null> => {
    const ticket = await readSentTicket(sb, workspaceId, visitorId, request.client_ticket_id);
    return ticket && answerSent(sub, ticket);
  };
  const before = await sent();
  if (before) return before;
  const out = await openTicket(sub);
  // Of one request sent twice at once, the second is refused what the first
  // has done already: its file is on a message, their conversation a ticket.
  return 'refused' in out ? await sent() ?? out : out;
}

/** The answer of a request that made its ticket before, finishing what it left. */
async function answerSent(sub: Submission, ticket: TicketRow): Promise<TicketOutcome> {
  if (ticket.request_hash !== sub.hash) return refuse(409, { error: 'ticket_key_reused' });
  const { config, req, workspaceId } = sub.visitor;
  // Who sent it is not who may read it.
  const owned = await verifyConversationOwnership(config, ticket.conversation_id, workspaceId, null, null, req);
  if (owned.failed) throw new Error('conversation_read_failed');
  return owned.valid ? { ...await answerMade(sub, ticket), replayed: true } : forbidden('CONVERSATION_ACCESS_DENIED');
}

async function answerMade(sub: Submission, made: TicketRow): Promise<TicketAnswer> {
  const { setting, voice, request } = sub;
  const { ticket, ownConversation } = await told(sub, made, request.flow_run);
  return { ticket, text: setting.done && voice.own('done', setting.done), continued: !ownConversation };
}

/** A ticket of theirs is not closed yet: they go on in it. */
async function ticketOpen(sub: Submission, open: TicketRow): Promise<{ refused: Refusal }> {
  return refuse(409, { error: 'ticket_open', ticket: (await told(sub, open)).ticket });
}

/** The ticket as its visitor reads it, once the team was told of it: the request that made it may have ended before it did so. */
async function told({ visitor, voice, request, availability }: Submission, ticket: TicketRow, flowRun?: string): Promise<TicketView> {
  if (!ticket.delivered_at) {
    await deliverTicket(visitor, ticket, {
      away: async () => (await availability()).state === 'offline',
      language: voice.language.id, uiLanguage: request.ui_language ?? voice.language.uiLanguage, flowRun,
    });
  }
  const view = await readVisitorTicket(visitor.sb, visitor.workspaceId, visitor.visitorId, ticket.conversation_id);
  if (!view) throw new Error('a ticket without its conversation');
  return view;
}

/** Everything a new ticket is checked for, then the ticket. Nothing is written before the last check but the month's number, which is the write's own. */
async function openTicket(sub: Submission): Promise<TicketOutcome> {
  const { visitor, setting, voice, request } = sub;
  const { config, sb, workspaceId, visitorId } = visitor;
  const [availability, prechat, scope] = await Promise.all([
    sub.availability(), readPrechatRow(sb, workspaceId), resolveVisitorConversationScope(sb, workspaceId, visitorId),
  ]);
  if (takesNothing(availability)) return forbidden('offline_capture_disabled');
  const open = await findLiveTicket(sb, workspaceId, scope);
  if (open) return ticketOpen(sub, open);

  // The consent box of the leave-a-message form (P-01).
  const privacy = prechatPrivacyOf(prechat);
  if (privacy?.consent && request.privacy_consent !== true) return refuse(400, { error: 'privacy_consent_required', field: 'privacy' });
  const earlier = request.follow_up_of ? await closedTicket(visitor, request.follow_up_of) : null;
  if (request.follow_up_of && !earlier) return forbidden('CONVERSATION_ACCESS_DENIED');
  const ask = await askTicket(visitor, voice, setting);
  const checked = await checkTicket(visitor, ask, request);
  if ('refused' in checked) return checked;
  const { answers } = checked;

  const [session, departmentId] = await Promise.all([
    newestVisitorSession(sb, workspaceId, visitorId), answers.departmentId ?? flowDepartment(visitor, ask, request.flow_run),
  ]);
  const contactId = await contactOfTypedDetails(sb, {
    workspaceId, visitorId, ownContactId: ask.contactId,
    typed: { name: answers.name, email: answers.email, phone: answers.phone }, source: 'widget',
  });
  if (privacy?.consent) void recordPrivacyConsent(sb, workspaceId, contactId, 'offline_form', privacy.url);
  const uiLanguage = request.ui_language ?? voice.language.uiLanguage;
  const made = await makeTicket(visitor, {
    workspaceId, visitorId, clientTicketId: request.client_ticket_id, requestHash: sub.hash,
    subject: answers.subject, body: ticketBody(answers), departmentId, source: request.source, followUpOf: earlier?.id ?? null,
    contactId, sessionId: session.id, tags: availability.state === 'offline' ? ['offline'] : [],
    messageMetadata: {
      source: 'widget',
      ...(answers.attachmentId ? { attachment_id: answers.attachmentId } : {}),
      ...(departmentId ? { department_id: departmentId } : {}),
      ...(uiLanguage ? { ui_language: uiLanguage } : {}),
    },
  });
  if ('answered' in made) return made;
  switch (made.result) {
    case 'created': return answerMade(sub, made.ticket);
    case 'replayed': return answerSent(sub, made.ticket);
    case 'ticket_open': return ticketOpen(sub, made.ticket);
    default: return refuse(409, { error: 'ticket_key_reused' });
  }
}

/** What is asked for the ticket itself: given, it is never left out unseen. */
const KEPT = [TICKET_FIELD_IDS.subject, TICKET_FIELD_IDS.department, TICKET_FIELD_IDS.attachment];

/** The answers to the form as it is asked now, the file included, or why they are not taken. */
async function checkTicket(
  { config, workspaceId, visitorId }: TicketVisitor, { form, known }: TicketAsk, { answers: given, revision }: TicketRequest,
): Promise<{ answers: TicketAnswers } | { refused: Refusal }> {
  const read = readTicketAnswers(form, given, { today: new Date().toISOString().slice(0, 10), hasEmail: known.email, hasPhone: known.phone });
  // What they were shown is not what is asked now: no slip of theirs.
  const changed = read.ok === false ? revision !== form.revision || departmentGone(form, given, read)
    : KEPT.some((id) => given[id] && !form.fields.some((f) => f.id === id));
  if (changed) return refuse(409, { error: 'form_changed', form });
  if (read.ok === false) return refuse(400, { error: read.error, field: read.field, form: true });
  const { attachmentId } = read.value;
  // Another visitor's file, one that is on a message already and one that is
  // gone answer alike.
  if (attachmentId && !(await visitorFileSendable(config, { attachmentId, workspaceId, visitorId, clientMessageId: null }))) {
    return refuse(400, { error: 'file_missing', field: TICKET_FIELD_IDS.attachment, form: true });
  }
  return { answers: read.value };
}

/** The ticket of that conversation, if it is theirs and closed. */
async function closedTicket({ config, sb, req, workspaceId }: TicketVisitor, conversationId: string): Promise<TicketRow | null> {
  const owned = await verifyConversationOwnership(config, conversationId, workspaceId, null, null, req);
  if (owned.failed) throw new Error('conversation_read_failed');
  return owned.valid && owned.conversation?.status === 'closed' ? readTicket(sb, 'conversation_id', conversationId) : null;
}

/** The department the guided flow they are in led to, while visitors may choose it. */
async function flowDepartment({ sb, workspaceId, visitorId }: TicketVisitor, ask: TicketAsk, runId: string | undefined): Promise<string | null> {
  const run = runId ? await readFlowRun(sb, workspaceId, visitorId, { id: runId }) : null;
  return run?.status === 'active' && run.departmentId && ask.departmentIds.includes(run.departmentId) ? run.departmentId : null;
}

/**
 * The ticket, and a conversation for it when none of theirs is live: one more
 * of the month's, by the rule of POST /offline-messages. A full month takes it
 * all the same while billing locks are on (D10), tagged `over_quota`.
 */
async function makeTicket({ config, sb, req, res, workspaceId }: TicketVisitor, ticket: NewTicket): Promise<TicketMade | { answered: true }> {
  const made = await createTicket(sb, ticket, false);
  if (made.result !== 'needs_quota') return made;
  const allowance = await checkMaxConversationsAllowance(config, workspaceId);
  if (allowance.allowed) return createTicket(sb, ticket, true);
  if (allowance.reason === 'limit_reached' && await locksOn(config)) {
    return createTicket(sb, { ...ticket, tags: [...ticket.tags, 'over_quota'] }, true);
  }
  // The month's last one may be this very ticket's, sent twice at once.
  const again = await createTicket(sb, ticket, false);
  if (again.result !== 'needs_quota') return again;
  return await enforceMaxConversationsLimit(req, res, workspaceId, { visitor: true }) ? createTicket(sb, ticket, true) : { answered: true };
}

async function locksOn(config: ServerConfig): Promise<boolean> {
  try { return config.selfHostBillingUnlimited !== true && await locksEnabled(config); } catch { return false; }
}
