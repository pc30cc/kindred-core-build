/**
 * An answer of the team to a widget visitor: an operator's or the AI's, as
 * needsReply.ts tells one, never the AI's greeting. What the visitor's lists
 * count as unseen (`unreadReplies` of GET /conversations, `unread` of a
 * ticket).
 */
import { isQualifiedCustomerFacingAnswer, type NeedsReplyMessage } from '../needsReply.js';

export const isReplyToVisitor = (m: NeedsReplyMessage): boolean =>
  isQualifiedCustomerFacingAnswer(m) && !String(m.metadata?.source ?? '').startsWith('ai_agent_intro');
