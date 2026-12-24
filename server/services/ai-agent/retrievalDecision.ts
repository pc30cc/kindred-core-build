/**
 * AI Agent — knowledge-retrieval decision (architecture cleanup).
 *
 * Replaces the old shape-based heuristic
 *   `hasQuestionMark || containsDigit || containsUrl || wordCount > 3`
 * which treated "اسمت چیه؟" and "چه کارهایی می‌تونی انجام بدی؟" as business
 * questions purely because of punctuation / length.
 *
 * This module answers TWO questions, and keeps them apart:
 *
 *   1. "Is the workspace's knowledge searched?" — for every message but plain
 *      small talk (smallTalk.ts). No list of words knows what a business
 *      writes about ("آدرس مغازه کجاست؟", "Do you ship to Canada?"), and an
 *      answer that is there must be found.
 *   2. "Is this turn about the business?" — only the signals the pipeline
 *      already produced say so (BUSINESS_EVIDENCE_REASONS), never the search
 *      itself:
 *
 *   - workspaceTopicSlugs — OWNER-configured ai_agent_topics detections
 *   - pageContextReferenced — the visitor asks about the page they are on
 *   - follow-up signals   — queryBuilder's deterministic referential /
 *                           clarification detection, combined with whether
 *                           the PREVIOUS turn was itself business-grounded
 *
 * A message with none of them ("اسمت چیه؟", but also a real question no topic
 * covers) is an 'open_question': what the search finds counts when it answers
 * the question, and a distant neighbour, which a search by meaning always
 * has, is no evidence (answerStrategy.ts, `openSearch`).
 *
 * Neither changes WHETHER the model answers.
 */

export interface RetrievalDecisionSignals {
  /** The message is a greeting, thanks, a goodbye, a yes or a no, and nothing else (smallTalk.ts). */
  smallTalk: boolean;
  /** Query-expansion topic groups matched on the current message. */
  domainTopics: string[];
  /** Synonym terms the expansion added (non-empty ⇒ domain vocabulary hit). */
  addedTerms: string[];
  /** Owner-configured topics detected for this message. */
  workspaceTopicSlugs: string[];
  /**
   * We merely KNOW which page the visitor is viewing. This is ambient
   * context, never evidence that the message needs business knowledge:
   * standing on /pricing and saying "سلام" is still a greeting.
   */
  pageContextAvailable: boolean;
  /**
   * The visitor's message explicitly REFERS to the page they are on
   * ("این صفحه چیه؟"), detected upstream by detectPageIntent(). Only this
   * — not mere availability — makes page context a business signal.
   */
  pageContextReferenced: boolean;
  /** queryBuilder detected a referential / clarification follow-up. */
  followUp: boolean;
  /** Topic groups of the visitor turn this follow-up refers back to. */
  priorIntentDomainTopics: string[];
  /** The previous assistant turn actually used business knowledge. */
  priorTurnUsedBusinessKnowledge: boolean;
}

export type RetrievalDecisionReason =
  | 'page_context_referenced'
  | 'workspace_topic_match'
  | 'domain_vocabulary_match'
  | 'business_follow_up'
  | 'open_question'
  | 'no_business_signal';

/**
 * Reasons that constitute SEMANTIC evidence the turn is about the business.
 * `no_business_signal` and `open_question` are obviously excluded; note that
 * "retrieval ran" is NOT a member of this set by construction — only the
 * reason is.
 *
 * `domain_vocabulary_match` is deliberately NOT a member either. That reason
 * comes from a STATIC multilingual synonym map (./queryExpansion.ts) and is a
 * RETRIEVAL OPTIMIZATION ONLY: the word "فاکتور" in "یه فاکتور مهم برای انتخاب
 * هاست چیه؟" must not turn a general question into a billing/business-fact
 * question, and must never activate strict workspace grounding on its own.
 * If that speculative retrieval surfaces real trusted sources, the answer
 * strategy becomes grounded through the SOURCES — not through the keyword.
 */
export const BUSINESS_EVIDENCE_REASONS: RetrievalDecisionReason[] = [
  'page_context_referenced',
  'workspace_topic_match',
  'business_follow_up',
];

export function isBusinessEvidenceReason(reason: RetrievalDecisionReason): boolean {
  return BUSINESS_EVIDENCE_REASONS.includes(reason);
}

export interface RetrievalDecision {
  retrieve: boolean;
  reason: RetrievalDecisionReason;
  signals: RetrievalDecisionSignals;
}

export function decideKnowledgeRetrieval(
  signals: RetrievalDecisionSignals,
): RetrievalDecision {
  const done = (retrieve: boolean, reason: RetrievalDecisionReason): RetrievalDecision =>
    ({ retrieve, reason, signals });

  // 1. Page context is only a business signal when the visitor ACTUALLY
  //    referred to the page. Availability alone (widget embedded on
  //    /pricing) never turns a greeting into a business question.
  if (signals.pageContextReferenced) return done(true, 'page_context_referenced');

  // 2. Follow-ups are classified from CONVERSATION CONTEXT, not from the
  //    text of the last message: "اون آخری رو بیشتر توضیح بده" retrieves only
  //    when the turn it refers back to was itself business knowledge.
  //    Checked BEFORE static vocabulary so that a genuinely semantic signal
  //    always wins the reason (vocabulary is retrieval-only evidence).
  if (signals.followUp
      && (signals.priorTurnUsedBusinessKnowledge
        || (signals.priorIntentDomainTopics || []).filter(Boolean).length > 0)) {
    return done(true, 'business_follow_up');
  }

  // 3. Small talk that continues nothing: no search. Before the topics, one of
  //    which is the greeting itself (topics/defaults.ts).
  if (signals.smallTalk) return done(false, 'no_business_signal');

  // 4. Owner-configured topic matched → owner data says this is their domain.
  if ((signals.workspaceTopicSlugs || []).filter(Boolean).length > 0) {
    return done(true, 'workspace_topic_match');
  }

  // 5. Domain vocabulary of the current message (pricing/billing/features/…).
  //    RETRIEVAL OPTIMIZATION ONLY — never semantic business evidence.
  if ((signals.domainTopics || []).filter(Boolean).length > 0
      || (signals.addedTerms || []).length > 0) {
    return done(true, 'domain_vocabulary_match');
  }

  // 6. Anything else may well be in what the business wrote.
  return done(true, 'open_question');
}
