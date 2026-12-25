/**
 * What the Inbox's AI tools say when the AI did not do what was asked: one
 * sentence per code of the server, the same in the reply suggestion, "Say it
 * now" and "AI reply now". The words of the machine never reach the screen.
 */
import type { TranslationKey } from '@/i18n';
import { runReasonKey } from '@/lib/ai-agent/runReason';
import { readableError } from '@/lib/errorText';

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

/** Why "AI reply now" cannot run (server/services/ai-agent/replyNow.ts), and "Say it now" (sayNow.ts). */
const BLOCKED: Record<string, TranslationKey> = {
  no_visitor_message: 'inbox.guidance.blockedNoVisitorMessage',
  human_active: 'inbox.guidance.blockedHumanActive',
  conversation_closed: 'inbox.guidance.blockedClosed',
  handoff_in_progress: 'inbox.guidance.blockedHandoff',
  not_ai_managed: 'inbox.guidance.blockedNotAiManaged',
  reply_now_in_progress: 'inbox.guidance.blockedInProgress',
};

const WORDS: Record<string, TranslationKey> = {
  feature_not_available: 'inbox.aiAssist.errFeature',
  operator_assist_off: 'inbox.aiAssist.errOff',
  operator_permission_required: 'inbox.aiAssist.errPermission',
  ai_provider_not_configured: 'inbox.aiAssist.errProvider',
  no_ai_provider: 'inbox.aiAssist.errProvider',
  ai_allowance_exhausted: 'inbox.aiAssist.errNoCredit',
  no_credits: 'inbox.aiAssist.errNoCredit',
  rate_limited: 'inbox.aiAssist.errRateLimited',
  billing_rate_not_configured: 'inbox.aiAssist.errNoPrice',
  idempotency_conflict: 'inbox.aiAssist.errInProgress',
};

const own = (map: Record<string, TranslationKey>, code: string): TranslationKey | undefined =>
  (Object.prototype.hasOwnProperty.call(map, code) ? map[code] : undefined);

/** The words of a reason "AI reply now" is off for. */
export function blockedWords(t: Translate, code: string | null | undefined): string {
  return t(own(BLOCKED, code || '') ?? 'inbox.guidance.blockedGeneric');
}

/** Whether a code has a sentence of its own. */
export function aiErrorIsKnown(code: string): boolean {
  return !!(own(WORDS, code) ?? own(BLOCKED, code));
}

/** A failed request of the AI in words. `words`: a surface's own sentences for some codes. */
export function aiErrorWords(t: Translate, error: unknown, words: Record<string, TranslationKey> = {}): string {
  const code = typeof error === 'string' ? error : (error as { message?: string } | null | undefined)?.message || '';
  const key = own(words, code) ?? own(WORDS, code) ?? own(BLOCKED, code);
  return key ? t(key) : readableError(error);
}

/** Why a run gave no answer, in words; undefined for a reason without any. */
export function aiRunReasonWords(t: Translate, reason: string | null | undefined): string | undefined {
  if (!reason) return undefined;
  const key = own(WORDS, reason) ?? own(BLOCKED, reason) ?? runReasonKey(reason);
  return key && t(key);
}
