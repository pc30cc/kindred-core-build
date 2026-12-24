/**
 * AI Agent — answer strategy. Pure functions, no IO.
 *
 * LLM-FIRST ARCHITECTURE (rewrite):
 *   The LLM is the default response engine. This module no longer decides
 *   *whether* the model may speak based on knowledge-base hits; it decides
 *   how much VERIFIED BUSINESS EVIDENCE the turn has, and whether a
 *   deterministic handoff condition is present.
 *
 *   1. explicit human request                        -> handoff
 *   2. owner-configured silence with zero grounding  -> no_answer_silent
 *   3. otherwise                                     -> answer via the LLM,
 *      tagged with groundingMode: grounded | partial | unverified
 *
 *   A missing knowledge-base result is NOT a handoff and NOT a canned
 *   response. Hallucination protection lives in the prompt layer, which
 *   forbids stating unverified business facts.
 */
import type { AgentSettings, EscalationStyle } from './settings.js';
import type { RetrievedSource } from './retrieval.js';
import type { ServiceClient } from '../../supabase.js';
import { isHumanRequest } from './runtimePolicy.js';
import { detectSourceConflicts, type DetectedConflict } from './conflictDetection.js';

/** How much verified business evidence backs this turn. */
export type GroundingMode = 'grounded' | 'partial' | 'unverified';

/**
 * Explicit, enumerated reasons a conversation may be escalated to a human.
 * "The knowledge base returned nothing" is deliberately NOT one of them:
 * missing evidence only means the assistant may not assert a business fact.
 */
export type HandoffReason =
  | 'explicit_human_request'
  | 'routing_rule'
  | 'human_only_action'
  | 'owner_policy'
  | 'insufficient_verified_info_requires_human';

export type StrategyDecisionType =
  | 'answer'
  | 'answer_with_caveat'
  | 'ask_clarifying_question'
  | 'safe_guidance'
  | 'greeting'
  | 'handoff'
  | 'no_answer_silent';

// NOTE: 'ask_clarifying_question' | 'safe_guidance' | 'greeting' are legacy
// values kept in the union so historical ai_agent_runs metadata and the
// learning/harness consumers still typecheck. decideStrategy() never
// produces them any more — the model asks its own clarifying questions and
// greets in its own words. 'ask_clarifying_question' is still RECORDED: the
// generation stage marks a reply that is a clarifying question with it
// (clarification.ts), which is what countClarificationAttempts() and the
// query builder's clarification follow-up read back.

export interface StrategyInput {
  settings: AgentSettings;
  question: string;
  sources: RetrievedSource[];
  /** How many clarifying questions AI has already asked in this conversation. */
  clarificationAttemptCount: number;
  /** Topic groups detected by query expansion (pricing, support, …). */
  topics?: string[];
  /** Workspace navigation context — pricing/contact/help URLs if known. */
  workspaceLinks?: { pricing?: string | null; contact?: string | null; help?: string | null };
  /** When set, hybrid retrieval was used and final_score replaces raw score for ladder. */
  hybridUsed?: boolean;
  /**
   * Phase 2.2 — the visitor's message IS the answer to a clarification the
   * AI just asked. Asking another clarification immediately would loop.
   */
  justAnsweredClarification?: boolean;
  /**
   * SEMANTIC evidence (never "retrieval ran") that this turn is about the
   * business: an owner-configured topic matched, domain vocabulary matched,
   * the visitor referred to the page they are on, or the turn is a
   * follow-up to a business-grounded turn.
   * See ./retrievalDecision.ts -> isBusinessEvidenceReason().
   */
  businessSignalDetected?: boolean;
  /**
   * The knowledge was searched though nothing says the message is about the
   * business (retrievalDecision.ts, 'open_question'). A search by meaning
   * always has a nearest passage: a weak one is then no evidence, neither
   * that the turn is about the business nor that its answer is uncertain. The
   * page the visitor is on is none either: it ranks first whatever they ask.
   */
  openSearch?: boolean;
  /**
   * The workspace's own settings answer this turn (the business hours set in
   * its panel, for an hours question). That is verified business data even
   * with no knowledge-base entry; knowledge-base evidence still comes first.
   */
  answeredBySettings?: boolean;
}

export interface StrategyDecision {
  decisionType: StrategyDecisionType;
  reason: string;
  /** The page-context override in engine/answerStage.ts sets the page_* values. */
  retrievalStrength: 'none' | 'weak' | 'medium' | 'strong' | 'exact_qna' | 'page_exact_match' | 'page_path_match';
  topScore: number;
  confidence: number;
  sourceTypesUsed: string[];
  handoffRequired: boolean;
  /** How much verified business evidence backs this turn. */
  groundingMode: GroundingMode;
  /** Legacy hint fields, retained for existing consumers. */
  clarificationHint?: string;
  safeGuidanceTopic?: string;
  /** Phase 2.6 — coarse confidence band derived from real evidence. */
  confidenceBand: ConfidenceBand;
  /** Phase 2.6 — the inputs the band/confidence were computed from. */
  confidenceInputs: ConfidenceInputs;
  /** Phase 2.7 — materially conflicting sources on a business fact. */
  conflictDetected: boolean;
  conflicts: DetectedConflict[];
  /** Explicit escalation reason. Null whenever handoffRequired is false. */
  handoffReason: HandoffReason | null;
  /**
   * The single architectural question this module answers: does the turn
   * need trusted, business-specific knowledge to be answered safely?
   * Derived from evidence + question shape, never from phrase lists.
   */
  requiresBusinessKnowledge: boolean;
}

export type ConfidenceBand = 'none' | 'weak' | 'medium' | 'strong';

export interface ConfidenceInputs {
  top_score: number;
  retrieval_strength: StrategyDecision['retrievalStrength'];
  source_count: number;
  independent_source_count: number;
  exact_qna_match: boolean;
  source_types: string[];
  conflict_detected: boolean;
  just_answered_clarification: boolean;
}

/**
 * Phase 2.6 — evidence-based confidence. Starts from the ranked top score
 * and then applies bounded, common-sense adjustments so a single weak
 * keyword hit can never read as a confident answer:
 *   + exact Q&A match and corroboration from independent sources raise it
 *   - a single weak source, or conflicting sources, lower it
 * The numeric value is preserved for existing UI/API consumers.
 */
export function computeConfidence(inputs: ConfidenceInputs): { confidence: number; band: ConfidenceBand } {
  if (inputs.retrieval_strength === 'none' || inputs.source_count === 0) {
    return { confidence: 0, band: 'none' };
  }
  let c = Math.max(0, Math.min(1, inputs.top_score));
  if (inputs.exact_qna_match) c = Math.max(c, 0.85);
  if (inputs.independent_source_count >= 2) c += 0.05;
  if (inputs.independent_source_count <= 1 && !inputs.exact_qna_match) c -= 0.05;
  if (inputs.retrieval_strength === 'weak') c = Math.min(c, 0.35);
  if (inputs.conflict_detected) c = Math.min(c * 0.6, 0.45);
  c = Math.max(0, Math.min(1, Number(c.toFixed(4))));
  const band: ConfidenceBand = c >= 0.7 ? 'strong' : c >= 0.45 ? 'medium' : c > 0 ? 'weak' : 'none';
  return { confidence: c, band };
}

function classifyRetrieval(
  sources: RetrievedSource[],
  hybridUsed?: boolean,
): { strength: StrategyDecision['retrievalStrength']; topScore: number } {
  if (!sources.length) return { strength: 'none', topScore: 0 };
  const top = sources[0];
  const topScore = top.score || 0;
  // Hybrid retrieval thresholds (Pass 2): final_score is normalised differently.
  if (hybridUsed) {
    if (top.kind === 'qna' && topScore >= 0.6) return { strength: 'exact_qna', topScore };
    if (topScore >= 0.72) return { strength: 'strong', topScore };
    if (topScore >= 0.45) return { strength: 'medium', topScore };
    if (topScore > 0) return { strength: 'weak', topScore };
    return { strength: 'none', topScore };
  }
  if (top.kind === 'qna' && topScore >= 0.7) return { strength: 'exact_qna', topScore };
  if (topScore >= 0.7) return { strength: 'strong', topScore };
  if (topScore >= 0.45) return { strength: 'medium', topScore };
  if (topScore > 0) return { strength: 'weak', topScore };
  return { strength: 'none', topScore };
}

/** The sources as the message alone finds them, best first. */
function withoutPageShare(sources: RetrievedSource[]): RetrievedSource[] {
  return sources.map((s) => ({ ...s, score: s.score - (s.page_share || 0) })).sort((a, b) => b.score - a.score);
}

/**
 * LLM-first architecture. This function answers exactly ONE question —
 * "how much trusted business evidence does this turn have?" — and then
 * checks the small set of DETERMINISTIC handoff conditions. It never
 * classifies the message into conversational/identity/greeting/business
 * intents, and it owns no phrase, keyword or language list.
 *
 *   1. explicit human request (owner keyword policy)   -> handoff
 *   2. evidence ladder                                 -> grounded / partial
 *   3. no qualifying evidence                          -> the LLM still
 *      answers, with groundingMode 'unverified'. The prompt layer forbids
 *      asserting unverified business facts, so the model either answers
 *      conversationally, asks one clarifying question, or says plainly that
 *      it has no verified information.
 *   4. escalation happens on top of (3) only when an EXPLICIT owner policy
 *      (handoff_when_no_kb_match / handoff_on_low_confidence) or a routing
 *      rule elsewhere in the engine says a human is actually appropriate.
 */
export function decideStrategy(input: StrategyInput): StrategyDecision {
  const { settings, question, sources } = input;
  const sourceTypesUsed = Array.from(new Set(sources.map((s) => s.kind)));
  const { strength, topScore } = classifyRetrieval(input.openSearch ? withoutPageShare(sources) : sources, input.hybridUsed);
  const conflictResult = detectSourceConflicts(
    sources.map((s) => ({ id: s.id, title: s.title, content: s.content, excerpt: s.excerpt })),
    question,
  );
  const independentSourceCount = new Set(sources.map((s) => (s as { source_id?: string }).source_id || s.id)).size;
  const confidenceInputs: ConfidenceInputs = {
    top_score: topScore,
    retrieval_strength: strength,
    source_count: sources.length,
    independent_source_count: independentSourceCount,
    exact_qna_match: strength === 'exact_qna',
    source_types: sourceTypesUsed,
    conflict_detected: conflictResult.conflictDetected,
    just_answered_clarification: !!input.justAnsweredClarification,
  };
  const { confidence, band: confidenceBand } = computeConfidence(confidenceInputs);
  const common = {
    retrievalStrength: strength,
    topScore,
    confidence,
    sourceTypesUsed,
    confidenceBand,
    confidenceInputs,
    conflictDetected: conflictResult.conflictDetected,
    conflicts: conflictResult.conflicts,
  };

  // 1. Explicit human request always wins.
  if (
    settings.handoff_on_human_request &&
    isHumanRequest(question, settings.handoff_keywords || [])
  ) {
    return {
      decisionType: 'handoff',
      reason: 'human_request',
      handoffRequired: true,
      handoffReason: 'explicit_human_request',
      requiresBusinessKnowledge: false,
      groundingMode: 'unverified',
      ...common,
    };
  }

  // ── Evidence discipline. The model may always speak; what it is allowed
  //    to ASSERT depends on the grounding available for this turn.
  const { answerMin, caveatMin } = thresholdsForStyle(settings.escalation_style);
  const allowCaveat = settings.allow_answer_with_caveat !== false;
  // A distant neighbour of an open search is no evidence, in any style.
  const nearestOnly = input.openSearch === true && strength === 'weak';

  // 2. Conflicting sources must never yield a confidently stated value.
  if (conflictResult.conflictDetected && allowCaveat
      && (strength === 'exact_qna' || strength === 'strong' || strength === 'medium')) {
    return {
      decisionType: 'answer_with_caveat',
      reason: 'conflicting_sources',
      handoffRequired: false,
      handoffReason: null,
      requiresBusinessKnowledge: true,
      groundingMode: 'partial',
      ...common,
    };
  }

  // 3. Exact Q&A or strong grounding → confident, grounded answer.
  if (strength === 'exact_qna' || (strength === 'strong' && topScore >= answerMin)) {
    return {
      decisionType: 'answer',
      reason: strength === 'exact_qna' ? 'exact_qna_match' : 'strong_kb_match',
      handoffRequired: false,
      handoffReason: null,
      requiresBusinessKnowledge: true,
      groundingMode: 'grounded',
      ...common,
    };
  }

  // 4. Medium grounding → caveated answer when allowed. The style's caveat
  //    floor applies to the score whatever its band: "helpful first"
  //    (caveatMin 0.35) also hedges on weak evidence of 0.35 and more
  //    rather than calling it unverified or escalating it under
  //    handoff_on_low_confidence. Conservative (0.6) and balanced (0.45)
  //    never reach the weak band (below 0.45), so they are unchanged. The
  //    weak case keeps its reason, so an owner's low_confidence routing rule
  //    (runtime/routingRuntime.ts) still sees it.
  if ((strength === 'medium' || strength === 'weak') && !nearestOnly && topScore >= caveatMin && allowCaveat) {
    return {
      decisionType: 'answer_with_caveat',
      reason: strength === 'medium' ? 'medium_kb_match' : 'weak_evidence_only',
      handoffRequired: false,
      handoffReason: null,
      requiresBusinessKnowledge: true,
      groundingMode: 'partial',
      ...common,
    };
  }

  // 4b. No qualifying knowledge-base evidence, but the workspace's settings
  //     hold the answer (e.g. its configured business hours): grounded, and
  //     never an owner "no KB match" escalation.
  if (input.answeredBySettings) {
    return {
      decisionType: 'answer',
      reason: 'workspace_settings_match',
      handoffRequired: false,
      handoffReason: null,
      requiresBusinessKnowledge: true,
      groundingMode: 'grounded',
      ...common,
    };
  }

  // ── 5. No qualifying evidence. This is NOT an escalation trigger.
  //
  // "Does this turn need trusted business knowledge?" is answered from
  // REAL EVIDENCE the system already produced — never from phrase lists:
  //   * retrieval surfaced at least one trusted source (after an open search,
  //     one that is more than the nearest passage: StrategyInput.openSearch), or
  //   * a genuinely semantic business signal exists (owner-configured topic
  //     matched, the visitor explicitly referred to the page, or this is a
  //     follow-up to a previously business-grounded turn).
  // A greeting, a thank-you or an identity question produces neither, so
  // owner "escalate when unknown" policies simply do not apply to it.
  // Message SHAPE (question mark, digits, word count) is never used, and
  // neither is STATIC DOMAIN VOCABULARY: `input.topics` comes from the
  // static synonym map in ./queryExpansion.ts and is a retrieval
  // optimization only (see BUSINESS_EVIDENCE_REASONS in ./retrievalDecision.ts).
  // A retrieval ATTEMPT is an execution signal and is deliberately not used
  // here: retrieval may be speculative. Only real evidence counts.
  const requiresBusinessKnowledge =
    (sources.length > 0 && !nearestOnly)
    || input.businessSignalDetected === true;

  // Escalation on missing evidence happens ONLY when the owner explicitly
  // asked for it (or a routing rule elsewhere in the engine fires).
  const ownerEscalates = requiresBusinessKnowledge && (
    (strength === 'none' && settings.handoff_when_no_kb_match === true)
    || (strength === 'weak' && settings.handoff_on_low_confidence === true)
  );

  if (ownerEscalates) {
    // Owner opted for silence instead of a visible escalation.
    if (settings.fallback_behavior === 'silent' && strength === 'none') {
      return {
        decisionType: 'no_answer_silent',
        reason: 'no_verified_info_silent',
        handoffRequired: false,
        handoffReason: null,
        requiresBusinessKnowledge,
        groundingMode: 'unverified',
        ...common,
      };
    }
    return {
      decisionType: 'handoff',
      reason: strength === 'none'
        ? 'insufficient_verified_info_requires_human'
        : 'owner_policy_low_confidence',
      handoffRequired: true,
      handoffReason: strength === 'none'
        ? 'insufficient_verified_info_requires_human'
        : 'owner_policy',
      requiresBusinessKnowledge,
      groundingMode: 'unverified',
      ...common,
    };
  }

  // Default: the LLM answers. With groundingMode 'unverified' the prompt
  // forbids inventing business facts, so the model either converses
  // normally, asks one clarifying question, or states plainly that it has
  // no verified information — without dragging in a human.
  return {
    decisionType: 'answer',
    reason: strength === 'none' || nearestOnly ? 'no_verified_evidence' : 'weak_evidence_only',
    handoffRequired: false,
    handoffReason: null,
    requiresBusinessKnowledge,
    groundingMode: 'unverified',
    ...common,
  };
}

/**
 * Score floors per escalation style (settings.ts EscalationStyle, the
 * column's values). 'helpful_first' — the value the pages save — gets the
 * proactive floors; before, only the never-stored 'proactive' did, so
 * "helpful first" silently answered as balanced. A legacy 'proactive' reads
 * the same; anything else (unset included) is balanced.
 *
 * answerMin applies to strong evidence and caveatMin to medium or weak
 * evidence (decideStrategy steps 3 and 4). Strong evidence starts at 0.7
 * (0.72 hybrid), so answerMin only changes anything for 'conservative'.
 */
export function thresholdsForStyle(
  style: EscalationStyle | 'proactive' | string | null | undefined,
): { answerMin: number; caveatMin: number } {
  if (style === 'conservative') return { answerMin: 0.75, caveatMin: 0.6 };
  if (style === 'helpful_first' || style === 'proactive') return { answerMin: 0.6, caveatMin: 0.35 };
  return { answerMin: 0.68, caveatMin: 0.45 };
}

const VAGUE_PATTERNS: RegExp[] = [
  /^\s*\??\s*$/,
  /^\s*(help|info|information|question|problem|issue)\s*[?!.]*\s*$/i,
  /^\s*(کمک|سوال|مشکل|راهنمایی)\s*[؟?!.]*\s*$/,
  /^\s*(yardım|soru|sorun|bilgi)\s*[?!.]*\s*$/i,
];

export function isVague(text: string): boolean {
  const q = (text || '').trim();
  if (!q) return true;
  if (q.split(/\s+/).filter(Boolean).length <= 2 && q.length <= 14) return true;
  return VAGUE_PATTERNS.some((p) => p.test(q));
}

/**
 * Strict knowledge-only mode with no qualifying grounding. Applies ONLY to
 * business questions — conversational turns are resolved before this is
 * ever consulted.
 */
export function isStrictKbNoGrounding(
  settings: AgentSettings,
  strength: StrategyDecision['retrievalStrength'],
): boolean {
  if (!settings.answer_only_from_kb) return false;
  return strength === 'weak' || strength === 'none';
}

/**
 * Counts the clarifying questions the AI already asked the visitor in this
 * conversation: its delivered replies (run status 'replied') whose
 * `metadata.answer_strategy.decision_type` is 'ask_clarifying_question',
 * which the generation stage records when the reply it wrote is one
 * (clarification.ts classifyClarifyingReply). A suggestion the operator may
 * never have sent, or a reply that never reached the visitor, does not
 * count. Cheap to call inline before the next decision.
 */
export async function countClarificationAttempts(
  sb: ServiceClient,
  conversationId: string,
): Promise<number> {
  try {
    const { data } = await sb
      .from('ai_agent_runs')
      .select('status, metadata')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(20);
    return (data || []).filter(
      (r: { status?: string | null; metadata?: { answer_strategy?: { decision_type?: string } } | null }) =>
        r?.status === 'replied'
        && r?.metadata?.answer_strategy?.decision_type === 'ask_clarifying_question',
    ).length;
  } catch {
    return 0;
  }
}