/**
 * Two-way translation of a website conversation: who gets it, its limits, and
 * the shapes the server and the panel exchange (docs/visitor-widget/P2B.md).
 *
 * A plan feature: the Super Admin turns `ai_message_translation` on per plan
 * (off by default, so off on every plan; no migration names it), inside the
 * AI Assistant module. A conversation is translated only once an operator
 * turned it on there, after reading that each translation uses the
 * workspace's ordinary AI credit at the price of the model that answers.
 *
 * What the visitor reads is the message itself (`conversation_messages.body`).
 * An operator's original, and every translation, live in the server-only table
 * `message_translations` (migration 461b): in no message's metadata, no
 * realtime event and no answer to a widget.
 *
 * Pure: no I/O.
 */

/** The plan key (server/services/billing/capabilityRegistry.ts). */
export const AI_MESSAGE_TRANSLATION_KEY = 'ai_message_translation';

/** `billing.entryPoint` of a translation's run (`aiBilling.entryPoints` names it in the panel). */
export const MESSAGE_TRANSLATION_ENTRY_POINT = 'message_translation';

/** The operator-only realtime event: a conversation's translation settings changed. Ids only. */
export const TRANSLATION_SETTINGS_EVENT = 'translation_settings_changed';

export const TRANSLATION_LIMITS = {
  /** The longest text one translation takes, in characters. */
  textChars: 4_000,
  /** The longest correction or translation kept. */
  resultChars: 16_000,
  /** Messages one request for incoming translations may name. */
  batch: 20,
  /** Of those, how many are translated at the same time. */
  concurrency: 3,
  /** The newest visitor messages the panel asks for by itself; an older one is asked for by hand. */
  automatic: 20,
  /** How long a claimed translation belongs to its worker. Longer than an interactive AI call with its failover. */
  leaseSeconds: 120,
  /** Tries of one operation, the first included. */
  attempts: 20,
  /** A member's translations per window (counted per message, not per request). */
  memberTranslations: 120,
  memberWindowSeconds: 300,
  /** How long an outgoing translation that was never sent is kept. */
  unsentDays: 7,
} as const;

/** Whether the plan's effective value turns translation on: exactly `true`. */
export function messageTranslationPlanAllows(planValue: unknown): boolean {
  return planValue === true;
}

/**
 * Whether translation shows at all in a thread: the plan has it, the member
 * answers in the Inbox, and it is a website conversation (another channel's
 * messages are delivered by their provider and never replaced).
 */
export function mayTranslateThread(input: { planValue: unknown; usesInbox: boolean; widgetChannel: boolean }): boolean {
  return messageTranslationPlanAllows(input.planValue) && input.usesInbox && input.widgetChannel;
}

export type TranslationDirection = 'inbound' | 'outbound';
/**
 * `pending`  a worker has it; `ready`; `failed` (see `error`, a retry is a new
 * try); `skipped` nothing to translate (see `skip_reason`), the original is
 * what everyone reads.
 */
export type TranslationStatus = 'pending' | 'ready' | 'failed' | 'skipped';
export type TranslationSkipReason = 'same_language' | 'nothing_to_translate';

/** Why one translation failed (`message_translations.error_code`). */
export const TRANSLATION_FAILURES = [
  /** No model answered (no provider, every model failed, or the time ran out). */
  'ai_unavailable',
  /** The workspace's AI credit is used up. */
  'ai_allowance_exhausted',
  /** The model has no price yet, so it is never called. */
  'billing_rate_not_configured',
  /** The answer was cut, was not what was asked for, or was empty. */
  'invalid_answer',
  /** A link, number, code or other protected part did not come back exactly once. */
  'protected_text_changed',
  /** The server stopped after the model answered and before the answer was stored. That use was counted. */
  'answer_lost',
] as const;
export type TranslationFailure = (typeof TRANSLATION_FAILURES)[number];

/** What a route of translation, or a send that names one, refuses with (`code`). */
export const TRANSLATION_REFUSALS = [
  'operator_permission_required', 'rate_limited', 'conversation_not_found', 'conversation_locked', 'feature_not_available',
  'translation_migration_required', 'translation_channel_unsupported', 'translation_off', 'consumption_not_accepted',
  'invalid_language', 'visitor_language_unknown', 'translation_not_found', 'translation_text_too_long', 'translation_empty',
  'translation_not_ready', 'translation_changed', 'translation_already_sent', 'translation_attempts_used', 'translation_unavailable',
] as const;
export type TranslationRefusal = (typeof TRANSLATION_REFUSALS)[number];

/** A stored translation, as a member sees it. Never sent to a visitor. */
export interface TranslationView {
  id: string;
  direction: TranslationDirection;
  status: TranslationStatus;
  /** What it was written in (a language tag, which may be one no widget speaks); null until known. */
  source_language: string | null;
  target_language: string;
  /** What to show or send: the correction when there is one. Null unless `ready`. */
  text: string | null;
  /** The operator's own text; null for a visitor's message (its body is the original). */
  original: string | null;
  corrected: boolean;
  skip_reason: TranslationSkipReason | null;
  error: TranslationFailure | null;
  attempt: number;
}

/** Of a visitor's message: how its language was decided. */
export type VisitorLanguageSource = 'operator' | 'detected' | 'widget' | 'none';

/** GET and PUT /api/ai-agent/translation/settings. */
export interface ThreadTranslationSettings {
  ready: boolean;
  enabled: boolean;
  /** The language replies are translated into; null while unknown. */
  visitor_language: string | null;
  visitor_language_source: VisitorLanguageSource;
  /** The language this member reads, and whether they chose it (else it is their panel's). */
  reading_language: string;
  reading_language_chosen: boolean;
}

/** One entry of POST /api/ai-agent/translation/messages. */
export interface InboundTranslationResult {
  message_id: string;
  translation: TranslationView;
}

/**
 * What makes two requests the same work, in the order the operation key is
 * hashed from. `revision` is the hash of the exact source text; `subject` the
 * visitor's message id, or the author and the draft of a reply.
 */
export interface TranslationOperation {
  workspaceId: string;
  conversationId: string;
  direction: TranslationDirection;
  subject: string;
  revision: string;
  /** The operator's override of what a visitor's message is written in; null = the model says. */
  sourceLanguage: string | null;
  targetLanguage: string;
}

export function translationSubject(of: { messageId: string } | { authorId: string; draftId: string }): string {
  return 'messageId' in of ? `message:${of.messageId}` : `draft:${of.authorId}:${of.draftId}`;
}

/** The text whose SHA-256 (hex) is `message_translations.operation_key`. */
export function translationOperationText(op: TranslationOperation): string {
  return JSON.stringify([
    'v1', op.workspaceId, op.conversationId, op.direction, op.subject, op.revision, op.sourceLanguage, op.targetLanguage,
  ]);
}

/**
 * The billing run's operation key of one try. A new try is new work with a run
 * of its own; the same words as message_translation_claim() in 461b, which
 * reads the run of a try whose worker went away.
 */
export function translationRunKey(translationId: string, attempt: number): string {
  return `message_translation:${translationId}:${attempt}`;
}

/** What the visitor reads of a ready outgoing translation, exactly as it is sent. */
export function translationFinalText(row: { translated_text: string | null; corrected_text: string | null }): string {
  return row.corrected_text ?? row.translated_text ?? '';
}

/** The answer's token ceiling, from the source's length (a translation can be longer, and some scripts take a token per letter). */
export function translationMaxTokens(chars: number): number {
  return Math.min(8_000, Math.max(600, 400 + Math.ceil(chars * 1.8)));
}
