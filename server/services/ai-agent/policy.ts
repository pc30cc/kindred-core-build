/**
 * AI Agent — the check of a finished reply. Pure functions, no IO. (Whether
 * a turn is answered at all: answerStrategy.ts and runtimePolicy.ts.)
 */

/**
 * Multilingual "the model gave up" detector. The English-only version let
 * Persian and Turkish non-answers ("نمی‌دانم", "bilmiyorum") through as valid
 * replies, so those conversations were never escalated.
 */
const UNSURE_PATTERNS: RegExp[] = [
  // English
  /^\s*i\s+(do not|don'?t|don´t)\s+know/i,
  /\bi'?m\s+not\s+sure\b/i,
  /\bi\s+am\s+not\s+sure\b/i,
  /\bi\s+(do not|don'?t)\s+have\s+(that|this|enough)\s+information\b/i,
  // Persian / Farsi
  /نمی[\s\u200c]?دانم/,
  /نمی[\s\u200c]?دونم/,
  /مطمئن\s*نیستم/,
  /اطلاعات\s*(کافی|کاملی)?\s*ندارم/,
  /پاسخ\s*(این|آن)?\s*(سوال|پرسش)?\s*را\s*نمی[\s\u200c]?دانم/,
  // Turkish
  /\bbilmiyorum\b/i,
  /\bemin\s+değilim\b/i,
  /\bbu\s+konuda\s+bilgim\s+yok\b/i,
  /\byeterli\s+bilgi(m|ye)?\s+(yok|sahip\s+değilim)\b/i,
  // Arabic (shares script with Persian; common phrasing)
  /لا\s*أعرف/,
  /لست\s*متأكد/,
];

/**
 * Strategy-aware post-validation (vNext §32).
 *
 * Honest uncertainty is the CORRECT answer when nothing verified was
 * retrieved: "اطلاعات تأییدشده‌ای درباره این مورد ندارم." must not be
 * silently rewritten into `model_unsure → handoff`.
 *
 * It stays a failure signal for a GROUNDED turn: if strong evidence was in
 * the prompt and the model still gave up, that is genuinely poor output.
 *
 * Legacy callers that pass only a string keep the old strict behaviour.
 */
export interface PostValidateContext {
  /** Retrieval grounding for this turn. */
  groundingMode?: 'grounded' | 'partial' | 'unverified';
  /** Owner asked for escalation whenever verified knowledge is missing. */
  escalateOnUncertainty?: boolean;
}

export function postValidateAnswer(
  answer: string,
  ctx: PostValidateContext = {},
): { ok: boolean; reason?: string } {
  if (!answer || answer.trim().length < 2) return { ok: false, reason: 'empty' };
  const text = answer.trim();

  // The patterns allow blanks in several places: each run of them is one here.
  const wording = text.replace(/\s+/g, ' ');
  const unsure = UNSURE_PATTERNS.some((re) => re.test(wording));
  if (!unsure) return { ok: true };

  // Ungrounded turn: saying so is honest and allowed, unless the workspace
  // explicitly opted into escalating on missing verified information.
  if (ctx.groundingMode === 'unverified' && ctx.escalateOnUncertainty !== true) {
    return { ok: true };
  }
  // Partial grounding: allowed to hedge as long as the reply is substantive.
  if (ctx.groundingMode === 'partial' && text.length >= 80 && ctx.escalateOnUncertainty !== true) {
    return { ok: true };
  }
  return { ok: false, reason: 'model_unsure' };
}
