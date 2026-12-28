/** GET /api/widget/tickets (docs/visitor-widget/P5.md §5.2): the visitor's tickets, and the form while a new one can be opened. */
import type { TicketFormSetting, VisitorTicketsAnswer } from '../../../../shared/visitorTickets.js';
import { resolveAvailability } from '../availability.js';
import { resolveVisitorConversationScope } from '../visitorConversations.js';
import { askTicket, takesNothing, ticketVoice, type TicketVisitor } from './ask.js';
import { findLiveTicket } from './rows.js';
import { listVisitorTickets } from './view.js';

export async function visitorTickets(visitor: TicketVisitor, setting: TicketFormSetting, locale: unknown): Promise<VisitorTicketsAnswer> {
  const { config, sb, workspaceId, visitorId } = visitor;
  const [scope, voice] = await Promise.all([resolveVisitorConversationScope(sb, workspaceId, visitorId), ticketVoice(visitor, setting, locale)]);
  const [tickets, open, availability] = await Promise.all([
    listVisitorTickets(sb, workspaceId, visitorId, scope),
    findLiveTicket(sb, workspaceId, scope),
    resolveAvailability(config, { workspaceId, locale: voice.language.id }),
  ]);
  const closed = open ? 'busy' : takesNothing(availability) ? 'hidden' : null;
  return { tickets, form: closed ? null : (await askTicket(visitor, voice, setting)).form, closed };
}
