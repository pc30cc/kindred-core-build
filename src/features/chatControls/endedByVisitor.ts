/** "Ended by the visitor", wherever the panel shows a chat's status: the reports' own reading of an end (shared/inactivityClose.ts), whatever the chat was before. */
import { conversationEndOf } from '../../../shared/inactivityClose';

export function endedByVisitor(chat: { status?: string | null; metadata?: unknown }): boolean {
  const end = conversationEndOf(chat.status ?? '', chat.metadata);
  return end === 'closed_visitor' || end === 'closed_visitor_after_resolve';
}
