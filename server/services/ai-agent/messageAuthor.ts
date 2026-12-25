/**
 * AI Agent — who wrote a message.
 *
 * Pure predicates over a conversation_messages row, in a module of their
 * own so that the state writers (handoffState.ts) and the one rule about who
 * holds a chat (conversationHold.ts) can both read them.
 */

/**
 * Helper: detect whether a conversation_messages row was sent by a human
 * operator (as opposed to the visitor, the system, or the AI).
 *
 * We check both sender_type and metadata defensively because:
 *   - the legacy enum had `'agent'` for operators
 *   - some integrations may write `'operator'`/`'admin'`/`'user'` later
 *   - AI replies use sender_type='ai' OR metadata.source starting with 'ai_agent'
 */
export function isHumanOperatorMessage(message: {
  sender_type?: string | null;
  metadata?: Record<string, unknown> | null;
  sender_id?: string | null;
}): boolean {
  if (!message) return false;
  const st = (message.sender_type || '').toLowerCase();
  const meta = (message.metadata || {}) as Record<string, unknown>;
  const source = String(meta.source || '').toLowerCase();
  const actorType = String(meta.actor_type || '').toLowerCase();

  // Hard excludes — AI / visitor / system are never human operators.
  if (st === 'ai' || st === 'bot') return false;
  if (st === 'contact' || st === 'visitor') return false;
  if (st === 'system') return false;
  if (source.startsWith('ai_agent')) return false;
  if (actorType === 'ai' || actorType === 'bot') return false;

  // Positive signals.
  const HUMAN_SENDER_TYPES = new Set(['agent', 'operator', 'admin', 'user']);
  if (HUMAN_SENDER_TYPES.has(st)) return true;
  if (['agent', 'operator', 'admin', 'user'].includes(actorType)) return true;
  if (source === 'inbox' || source === 'operator' || source.startsWith('inbox_')) return true;

  // Fallback: if there's a sender_id and not excluded above, treat as human.
  // (The widget visitor flow sets sender_type='contact' which is excluded.)
  if (message.sender_id) return true;
  return false;
}

/**
 * A tap on a channel bot's menu (channels/inboundProcessing.ts): the visitor's
 * row, but a button's label or a slash command, not something they asked.
 */
export function isMenuTap(message: { metadata?: Record<string, unknown> | null }): boolean {
  return String(message.metadata?.channel_menu_event) === 'true';
}

/** Same predicate but for AI-authored messages. */
export function isAiAgentMessage(message: {
  sender_type?: string | null;
  metadata?: Record<string, unknown> | null;
}): boolean {
  if (!message) return false;
  const st = (message.sender_type || '').toLowerCase();
  const meta = (message.metadata || {}) as Record<string, unknown>;
  const source = String(meta.source || '').toLowerCase();
  if (st === 'ai') return true;
  if (source.startsWith('ai_agent')) return true;
  return false;
}
