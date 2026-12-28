/**
 * AI Agent engine — answer-strategy stage (decideStrategy, page-aware
 * overrides, page-intent terminal reply, and the no-LLM branches:
 * no_answer_silent, handoff(strategy)).
 *
 * Mechanically extracted from runInternal() in server/services/ai-agent/engine.ts
 * (Phase 5 engine extraction, Commit F). The body below is byte-identical to
 * the original code for this contiguous region -- only the function
 * boundary (signature, args destructure, local baseRuntimeMeta()/
 * buildEvalCtx redefinition, and terminal-result wrapping of existing early
 * `return` statements) is new. No behavior change. decideStrategy() itself
 * is untouched -- the Phase 2 strict-KB fix stays intact.
 *
 * C13 page-aware override constants (0.95 exact / 0.8 path score floors,
 * source reordering, no_url/no_indexed_page branches) preserved exactly,
 * unretuned. `evaluateNoAnswerHooks` mutates triggerMeta/workflowMeta/
 * toolMeta via the same get/set ref pattern as the original.
 */
import type { ServerConfig } from '../../../config.js';
import { decideStrategy, countClarificationAttempts, isStrictKbNoGrounding } from '../answerStrategy.js';
import { answersBusinessHoursFromSettings } from '../actions/readOnly.js';
import { logRun } from '../logs.js';
import { articleIdsOf } from '../runSources.js';
import { insertAiMessage, deriveAgentDisplay } from '../responder.js';
import { markAiManaged, commitNeedsHuman, routeAfterHandoff, type HandoffCommit, type HandoffReason } from '../handoffState.js';
import { heldReason, holderOfState } from '../conversationHold.js';
import { checkGenerationFreshness, freshnessMeta } from '../freshness.js';
import { updateRuntimeFlags } from '../runtime/conversationState.js';
import { pickTemplate } from '../runtime/templates.js';
import { runSemanticOffTopicGuard } from '../topics/semanticGuard.js';
import { needsOffTopicCheck } from '../topics/detector.js';
import {
  evaluateRoutingRulesForTriggerTypes, applyStrictKbApplicability, rewriteKeepAiToSkip,
  buildRoutingMetadata, mergeRoutingMetadata, POST_STRATEGY_ROUTING_TRIGGER_TYPES,
  type RoutingEvaluationResult,
} from '../runtime/routingRuntime.js';
import {
  evaluateNoAnswerHooks,
  resolveHandoffAckMessage,
  applySafeRoutingSideEffects,
  pickPageNoUrl,
  pickPageNotIndexed,
  ownerFallbackLine,
} from './helpers.js';
import { textForRules } from '../messageLanguage.js';
import { listWorkspaceConnections } from '../../commerce/connectionSelection.js';
import type { CommerceStageResult } from '../commerce-tools/runner.js';
import { pageProductStage, shopTurnOf } from '../commerce-tools/shopCards.js';
import type { MaybeRunInput, MaybeRunResult } from './types.js';
import type { PreflightResult } from './preflightStage.js';
import type { ContextStageResult } from './contextStage.js';
import type { AutomationStageResult } from './automationStage.js';
import type { RuntimeDecisionStageResult } from './runtimeDecisionStage.js';
import type { RetrievalStageResult } from './retrievalStage.js';

export interface AnswerStageResult {
  strategy: ReturnType<typeof decideStrategy>;
  strategyMeta: Record<string, unknown>;
  pageExact: boolean;
  pagePath: boolean;
  triggerMeta: ContextStageResult['triggerMeta'];
  workflowMeta: ContextStageResult['workflowMeta'];
  toolMeta: ContextStageResult['toolMeta'];
  pageContextMetaRef: ContextStageResult['pageContextMetaRef'];
  sources: RetrievalStageResult['sources'];
  /** Merged pre-strategy + post-strategy routing metadata (Follow-up 9E.2). */
  routingMeta: ReturnType<typeof buildRoutingMetadata>;
  /** Clarifying questions the conversation already has (the prompt's limit, clarification.ts). */
  clarificationAttemptCount: number;
  /** The product of a page nothing was indexed of, read for a question about that page (commerce-tools/shopCards.ts). */
  pageProduct?: CommerceStageResult | null;
}

/**
 * Is this turn still the one to speak to the visitor? Retrieval and the
 * semantic guard take seconds, and an operator may have taken the chat, or
 * the visitor written on, meanwhile (freshness.ts). Null: go ahead. Else the
 * turn's end, logged. Asked before every reply and handoff made without the
 * answer model; the generation and delivery stages ask for their own.
 */
async function standDownIfStale(
  config: ServerConfig,
  input: MaybeRunInput,
  pre: PreflightResult,
  ctxStage: ContextStageResult,
): Promise<{ terminal: MaybeRunResult } | null> {
  const { workspaceId, conversationId, visitorMessageId } = input;
  const verdict = await checkGenerationFreshness(config, {
    workspaceId, conversationId, visitorMessageId, checkpoint: 'pre_delivery',
    settings: pre.settings, assignedTo: ctxStage.state?.assignedTo,
  });
  if (verdict.fresh) return null;
  const reason = `stale_${verdict.reason || 'superseded'}`;
  pre.decisionTimeline.push(reason);
  const runId = await logRun(config, {
    workspaceId, conversationId, visitorMessageId,
    runType: 'skip', mode: pre.settings.mode, status: 'skipped',
    inputText: (input.question || '').trim(),
    skipReason: reason,
    metadata: { decision_timeline: pre.decisionTimeline, ...freshnessMeta(verdict), language: ctxStage.languageMeta },
  });
  return { terminal: { ran: false, action: 'skipped', reason, runId } };
}

/** The fixed reply to a topic the owner declines. No model writes it, so a turn without AI credit still sends it. */
export async function sendOffTopicDecline(
  config: ServerConfig,
  input: MaybeRunInput,
  pre: PreflightResult,
  ctxStage: ContextStageResult,
  decline: { reason: 'topic_decline' | 'topic_decline_semantic'; extra?: Record<string, unknown>; metadata: Record<string, unknown> },
): Promise<{ terminal: MaybeRunResult }> {
  const stale = await standDownIfStale(config, input, pre, ctxStage);
  if (stale) return stale;
  const { workspaceId, conversationId, visitorMessageId } = input;
  const { settings } = pre;
  const { locale, languageMeta } = ctxStage;
  const body = pickTemplate('off_topic_decline', locale);
  const runId = await logRun(config, {
    workspaceId, conversationId, visitorMessageId,
    runType: 'auto_reply', mode: settings.mode, status: 'replied',
    inputText: (input.question || '').trim(), outputText: body,
    kbArticleIds: [], confidence: 1,
    metadata: {
      ...decline.metadata,
      answer_strategy: { decision_type: 'declined', reason: decline.reason, ...(decline.extra || {}) },
      locale, language: languageMeta,
    },
  });
  const display = deriveAgentDisplay(settings);
  const inserted = await insertAiMessage(config, {
    workspaceId, conversationId, body, source: 'ai_agent', runId,
    mode: settings.mode, kbArticleIds: [], qnaIds: [],
    confidence: 1, provider: null, model: null, handoff: false,
    agentName: display.agentName, agentLogoUrl: display.agentLogoUrl,
  });
  await markAiManaged(config, { workspaceId, conversationId }).catch(() => {});
  return { terminal: { ran: true, action: 'replied' as const, runId, messageId: inserted.id } };
}

const EMPTY_ROUTING_RESULT: RoutingEvaluationResult = {
  actions: [], matchedRuleIds: [], matchedRuleNames: [], hardHandoff: false, keepAi: false,
};

export async function runAnswerStage(
  config: ServerConfig,
  input: MaybeRunInput,
  pre: PreflightResult,
  ctxStage: ContextStageResult,
  auto: AutomationStageResult,
  decisionStage: RuntimeDecisionStageResult,
  retrieval: RetrievalStageResult,
): Promise<{ terminal: MaybeRunResult } | AnswerStageResult> {
  const { workspaceId, conversationId, visitorMessageId } = input;
  const question = (input.question || '').trim();
  const { settings, runtimeCfg, decisionTimeline, isPageIntent, pageContext } = pre;
  const {
    sb, locale, inputLanguage, languageMeta, detectedTopicsMeta, guidanceMeta,
    state, availability,
  } = ctxStage;
  // triggerMeta/workflowMeta reflect the automation stage's final values.
  // toolMeta/pageContextMetaRef are untouched by the automation stage, so
  // they still come from the context stage (toolMeta is only ever mutated
  // inside evaluateNoAnswerHooks, called for the first time in this stage).
  let { triggerMeta, workflowMeta } = auto;
  let { toolMeta, pageContextMetaRef } = ctxStage;
  const { buildEvalCtx } = auto;
  // routingKeepAi (raw, pre-strict-KB-normalization) is superseded below by
  // effectiveRoutingKeepAi, computed once retrievalStrength is known.
  const { decision } = decisionStage;
  const { built, sources, hybridUsed, pageContextDebug, queryMeta } = retrieval;

  // Reassigned once POST routing evaluation runs (after E2C finalization) so
  // that metadata built BEFORE that point (the E2C page-intent terminal
  // reply) truthfully reflects pre-strategy-only routing, and metadata built
  // AFTER it reflects the full merged pre+post picture (Follow-up 9E.2).
  let currentRoutingMeta = auto.routingMeta;
  const baseRuntimeMeta = () => ({
    topics: detectedTopicsMeta,
    guidance: guidanceMeta,
    routing: currentRoutingMeta,
    message_triggers: triggerMeta,
    workflows: workflowMeta,
    tools: toolMeta,
    decision_timeline: decisionTimeline,
    runtime_warnings: runtimeCfg?.warnings || [],
    page_context: pageContextMetaRef,
  } as Record<string, unknown>);

  // ─── Deterministic + semantic off-topic decline — NEVER calls the main
  // answer model ───────────────────────────────────────────────────────
  // A topic configured with action: 'decline' (see topics/defaults.ts —
  // the built-in "Off-topic" topic for politics/war/religion) is the one
  // server-enforced gate in the topic system: every other TopicAction is
  // advisory metadata that still lets the LLM see and answer the turn.
  // Both layers below converge on the exact same fixed reply and both run
  // BEFORE decideStrategy/retrieval-driven answer logic, so a matching
  // turn never reaches the generation stage's answer-model provider call.
  const declineMetadata = () => ({ ...baseRuntimeMeta(), retrieval: queryMeta });

  // Layer 1 — deterministic keyword/example match (./topics/detector.ts).
  // Zero cost, zero latency, no network dependency: catches the obvious
  // cases and is the ONLY layer that still works if the AI provider is
  // down or the workspace is out of credits.
  if (ctxStage.topTopicAction === 'decline' && decision.canAutoReply) {
    return sendOffTopicDecline(config, input, pre, ctxStage, { reason: 'topic_decline', metadata: declineMetadata() });
  }

  // Layer 2 — semantic guard (./topics/semanticGuard.ts), one small
  // temperature-0 classifier call. Only runs when layer 1 found NO topic
  // for this turn by more than one plain sign (a message that clearly is
  // about some other configured topic, e.g. pricing/support, is on-topic —
  // spending a second provider call on it would be pure waste; one word,
  // "card" or "plan", is no such proof) AND the workspace
  // has at least one 'decline' topic configured (nothing to enforce
  // otherwise). Paraphrases and multi-turn drift that the keyword layer
  // cannot see are exactly what this layer exists to catch.
  if (decision.canAutoReply && needsOffTopicCheck(detectedTopicsMeta.detectedTopics)) {
    const declineTopics = (runtimeCfg?.topics || [])
      .filter((t) => t.enabled && t.action === 'decline')
      .map((t) => ({ name: t.name, description: t.description }));
    if (declineTopics.length) {
      const verdict = await runSemanticOffTopicGuard(config, {
        workspaceId,
        question,
        businessName: ctxStage.workspaceName,
        declineTopics,
        recentTurns: built.contextTurns || [],
      });
      if (verdict?.offTopic) {
        decisionTimeline.push('topic_decline_semantic');
        return sendOffTopicDecline(config, input, pre, ctxStage, {
          reason: 'topic_decline_semantic',
          extra: {
            semantic_matched_category: verdict.matchedCategory,
            semantic_confidence: verdict.confidence,
          },
          metadata: declineMetadata(),
        });
      }
    }
  }

  const clarificationAttemptCount = await countClarificationAttempts(sb, conversationId);
  // The runtime decision stage already decided this visitor's request for a
  // person: under assist_first / adaptive it made the first one ONE assist
  // attempt (assistFirstActive). decideStrategy() repeats the explicit-request
  // check, and with the switch on it handed off the very request the policy
  // had just chosen to assist, so assist_first never assisted. For this turn
  // the rule has been applied; the strategy only grades the evidence.
  const strategySettings = decisionStage.assistFirstActive
    ? { ...settings, handoff_on_human_request: false }
    : settings;
  // The rules' word lists are English, Persian and Turkish.
  const readable = textForRules(question, ctxStage.multilingual);
  const strategy = decideStrategy({
    settings: strategySettings,
    question: readable,
    sources,
    clarificationAttemptCount,
    topics: built.topics,
    hybridUsed,
    // Phase 2.2 — the visitor is answering the clarification we just asked.
    justAnsweredClarification: built.previousAiAskedClarification,
    // Semantic evidence only — a retrieval ATTEMPT never makes a turn
    // business-specific (page context alone must not force strict-KB).
    businessSignalDetected: retrieval.businessSignalDetected,
    openSearch: retrieval.retrievalDecisionReason === 'open_question',
    answeredBySettings: answersBusinessHoursFromSettings(availability, readable),
  });
  console.log('[ai-agent] strategy decision', {
    conversationId,
    decisionType: strategy.decisionType,
    reason: strategy.reason,
    retrievalStrength: strategy.retrievalStrength,
    topScore: strategy.topScore,
    clarificationAttempts: clarificationAttemptCount,
    inputLanguage,
    responseLanguage: locale,
    topics: built.topics,
  });
  const strategyMeta = {
    decision_type: strategy.decisionType,
    reason: strategy.reason,
    retrieval_strength: strategy.retrievalStrength,
    top_score: strategy.topScore,
    clarification_attempt_count: clarificationAttemptCount,
    source_types_used: strategy.sourceTypesUsed,
    handoff_required: strategy.handoffRequired,
    escalation_style: settings.escalation_style || 'balanced',
    safe_guidance_topic: strategy.safeGuidanceTopic || null,
    grounding_mode: strategy.groundingMode,
    requires_business_knowledge: strategy.requiresBusinessKnowledge,
    // ── Phase 2 observability ──────────────────────────────────────────
    confidence: strategy.confidence,
    confidence_band: strategy.confidenceBand,
    confidence_inputs: strategy.confidenceInputs,
    conflict_detected: strategy.conflictDetected,
    conflicts: strategy.conflicts,
    just_answered_clarification: !!built.previousAiAskedClarification,
  };

  // ─── E2C — page-aware overrides ────────────────────────────────────────
  // When the visitor asks "what is this page" AND we have an indexed match,
  // force ANSWER (no handoff, no clarifying question). When intent is set
  // but no page is matched, force a short honest no-answer message.
  const pageExact = !!pageContextDebug?.exact_page_match;
  const pagePath = !!pageContextDebug?.same_path_match;
  let pageProduct: CommerceStageResult | null = null;
  let pageIntentOverride: 'answer' | 'no_indexed_page' | 'no_url' | null = null;
  if (isPageIntent) {
    if (pageExact || pagePath) {
      // Reorder sources so the matched page chunk is FIRST, and force answer.
      const matchedIds: string[] = pageContextDebug?.page_matched_source_ids || [];
      const idx = sources.findIndex((s) => matchedIds.includes(s.id));
      if (idx > 0) {
        const [hit] = sources.splice(idx, 1);
        sources.unshift(hit);
      }
      strategy.decisionType = 'answer';
      strategy.reason = 'page_context_match';
      strategy.retrievalStrength = pageExact ? 'page_exact_match' : 'page_path_match';
      strategy.handoffRequired = false;
      strategy.topScore = Math.max(strategy.topScore, pageExact ? 0.95 : 0.8);
      strategy.confidence = Math.max(strategy.confidence, pageExact ? 0.95 : 0.8);
      if (!strategy.sourceTypesUsed.includes('web_page')) {
        strategy.sourceTypesUsed = ['web_page', ...strategy.sourceTypesUsed];
      }
      strategyMeta.decision_type = strategy.decisionType;
      strategyMeta.reason = strategy.reason;
      strategyMeta.retrieval_strength = strategy.retrievalStrength;
      strategyMeta.top_score = strategy.topScore;
      strategyMeta.handoff_required = false;
      strategyMeta.source_types_used = strategy.sourceTypesUsed;
      pageIntentOverride = 'answer';
      decisionTimeline.push('page_context_answer_override');
    } else if (!pageContext?.currentPageUrl) {
      pageIntentOverride = 'no_url';
    } else {
      // Nothing of it is indexed, but it may be a product's page and its store answers for it.
      if (pageContext.productId && decision.canAutoReply && (await shopTurnOf(config, workspaceId, conversationId)).products) {
        pageProduct = await pageProductStage(config, pageContext.productId, await listWorkspaceConnections(config, workspaceId).catch(() => null), {
          workspaceId, conversationId, question, locale, pageOrigin: pageContext.currentPageOrigin, pagePath: pageContext.currentPagePath,
        });
      }
      if (pageProduct) {
        strategy.decisionType = 'answer';
        strategy.reason = 'page_product';
        strategy.handoffRequired = false;
        strategyMeta.decision_type = strategy.decisionType;
        strategyMeta.reason = strategy.reason;
        strategyMeta.handoff_required = false;
        decisionTimeline.push('page_product_answer_override');
      }
      pageIntentOverride = pageProduct ? 'answer' : 'no_indexed_page';
    }
  }
  // Reflect page-intent override into the closure-captured metadata bundle.
  if (pageContextMetaRef) {
    pageContextMetaRef.intent_override = pageIntentOverride;
  } else if (pageIntentOverride) {
    pageContextMetaRef = { page_intent_detected: isPageIntent, intent_override: pageIntentOverride };
  }

  // ─── E2C — page intent without a usable match → short honest reply ───
  // Avoid hallucinating from unrelated KB. We do this BEFORE the LLM call.
  if (isPageIntent && pageIntentOverride && pageIntentOverride !== 'answer' && decision.canAutoReply) {
    const stale = await standDownIfStale(config, input, pre, ctxStage);
    if (stale) return stale;
    const body = pageIntentOverride === 'no_url'
      ? pickPageNoUrl(locale)
      : pickPageNotIndexed(locale);
    const runId = await logRun(config, {
      workspaceId, conversationId, visitorMessageId,
      runType: 'auto_reply', mode: settings.mode, status: 'replied',
      inputText: question, outputText: body,
      kbArticleIds: [], confidence: 0.6,
      metadata: { ...baseRuntimeMeta(), answer_strategy: { ...strategyMeta, decision_type: 'no_answer', reason: pageIntentOverride }, locale, language: languageMeta, retrieval: queryMeta },
    });
    const display = deriveAgentDisplay(settings);
    const inserted = await insertAiMessage(config, {
      workspaceId, conversationId, body, source: 'ai_agent', runId,
      mode: settings.mode, kbArticleIds: [], qnaIds: [],
      confidence: 0.6, provider: null, model: null, handoff: false,
      agentName: display.agentName, agentLogoUrl: display.agentLogoUrl,
    });
    await markAiManaged(config, { workspaceId, conversationId }).catch(() => {});
    return { terminal: { ran: true, action: 'replied', runId, messageId: inserted.id } };
  }

  // ─── Follow-up 9E.2 — POST-strategy Routing (low_confidence / no_answer) ──
  // Proven safe insertion point: strictly AFTER decideStrategy() AND the
  // entire E2C page-context finalization/terminal-reply block above — a raw
  // low_confidence/no_kb_match decision can still be superseded by an
  // exact/path page-context match (forced to 'answer'/'page_context_match')
  // or short-circuited by the no_url/no_indexed_page terminal reply just
  // above. Evaluating any earlier would risk matching a stale reason that
  // no longer reflects the final outcome (Follow-up 9E.2 Blocker 1).
  // Strict knowledge-only mode still blocks keep_ai routing overrides, but
  // only on BUSINESS turns: a conversational turn (greeting, identity,
  // thanks) is answered from the assistant persona and was never gated by
  // the knowledge base.
  // vNext blocker 4 — operator guidance IS grounding. Strict knowledge-only
  // mode may not silence an answer the business itself just supplied
  // privately for this conversation; otherwise the prompt tells the model
  // guidance outranks the KB while the gate blocks it from ever being used.
  const hasOperatorGuidance = !!ctxStage.operatorGuidance?.items?.length;
  const strictBlocked =
    strategy.requiresBusinessKnowledge
    && !hasOperatorGuidance
    && isStrictKbNoGrounding(settings, strategy.retrievalStrength);


  // Normalize the PRE-strategy result now that retrievalStrength is finally
  // known, so a PRE keep_ai action that strict-KB blocks is never reported
  // as "executed" in metadata (Follow-up 9E.1/9E.2 Blocker 5). Reassigned
  // below once postHardHandoff is known (Follow-up 9E.3.1 cross-phase
  // observability normalization).
  let normalizedPreRouting = applyStrictKbApplicability(auto.routingResult || EMPTY_ROUTING_RESULT, strictBlocked);

  let postRoutingResult: RoutingEvaluationResult = EMPTY_ROUTING_RESULT;
  if (runtimeCfg?.routingRules?.length) {
    try {
      const postCtx = buildEvalCtx({ answerStrategy: { reason: strategy.reason, confidence: strategy.confidence } });
      postRoutingResult = applyStrictKbApplicability(
        evaluateRoutingRulesForTriggerTypes(postCtx, POST_STRATEGY_ROUTING_TRIGGER_TYPES),
        strictBlocked,
      );
      decisionTimeline.push('post_routing_evaluated');
      // POST mark_priority is an orthogonal side effect — it executes here,
      // unconditionally, independent of whether the final outcome becomes
      // answer, keep_ai-overridden-answer, or handoff.
      await applySafeRoutingSideEffects(config, workspaceId, conversationId, postRoutingResult).catch(() => {});
    } catch (err) {
      console.warn('[ai-agent.runtime.routing] post-strategy evaluation failed:', err?.message || err);
    }
  }
  const postKeepAi = postRoutingResult.keepAi;
  // A chat a person holds, or one that already waited for the team when this
  // message came, is not handed off (again) by a rule (conversationHold.ts).
  const mayHandOff = !state || holderOfState(state, settings) === null;
  const postHardHandoff = postRoutingResult.hardHandoff && mayHandOff;
  if (postRoutingResult.hardHandoff && !mayHandOff) decisionTimeline.push('post_routing_handoff_skipped_chat_held');

  // Cross-phase precedence (Follow-up 9E.2, product-decision-closed):
  // 1. PRE hard handoff (already terminal upstream, before this stage runs)
  // 2. POST hard handoff  — wins over ANY PRE/POST keep_ai preference
  // 3. applicable keep_ai — PRE and POST combine via OR
  // 4. normal strategy outcome
  // A POST no_answer/low_confidence -> handoff rule is an explicit,
  // outcome-specific escalation evaluated after the strategy is finalized;
  // it must not become unreachable merely because an earlier, coarser PRE
  // keep_ai preference happened to also be true.
  if (postHardHandoff) {
    strategy.decisionType = 'handoff';
    decisionTimeline.push('post_routing_handoff_forced');
    // Follow-up 9E.3.1 — cross-phase observability: a POST hard handoff
    // also outranks an already-applicable PRE keep_ai. The PRE rule's
    // condition still matched (stays in matchedRuleIds), but its keep_ai
    // effect never actually applies — metadata must not report it as
    // executed/effective. (POST's own same-phase keep_ai-vs-hard-handoff
    // conflict, if any, is already normalized inside evaluateRoutingRules
    // itself, so postRoutingResult.keepAi is already false here.)
    if (normalizedPreRouting.keepAi) {
      normalizedPreRouting = rewriteKeepAiToSkip(normalizedPreRouting, 'overridden_by_post_hard_handoff');
    }
  }
  const effectiveRoutingKeepAi = normalizedPreRouting.keepAi;

  // Merge PRE + POST routing metadata, phase-tagged, for every log/metadata
  // call from this point on (never overwrite either phase's observability).
  currentRoutingMeta = mergeRoutingMetadata(
    buildRoutingMetadata(normalizedPreRouting, 'pre_strategy'),
    buildRoutingMetadata(postRoutingResult, 'post_strategy'),
  );

  // A workflow for "the AI has no answer" that writes to the visitor and stops
  // the AI (a question) is this turn's reply, as in runtimeDecisionStage.ts:
  // what the visitor answers opens the next turn.
  const endWithWorkflowReply = async (messageId: string | null): Promise<{ terminal: MaybeRunResult }> => {
    const runId = await logRun(config, {
      workspaceId, conversationId, visitorMessageId,
      runType: 'auto_reply', mode: settings.mode, status: 'replied',
      inputText: question, outputText: '[workflow]',
      kbArticleIds: [], confidence: strategy.confidence,
      metadata: { ...baseRuntimeMeta(), answer_strategy: strategyMeta, locale, language: languageMeta, retrieval: queryMeta, workflow_only: true },
    });
    return { terminal: { ran: true, action: 'replied', runId, messageId } };
  };

  // ─── Decisions that don't require an LLM call ─────────────────────────
  if (strategy.decisionType === 'no_answer_silent') {
    const stale = decision.canAutoReply ? await standDownIfStale(config, input, pre, ctxStage) : null;
    if (stale) return stale;
    // C2B — evaluate ai_no_answer triggers/workflows/tools.
    const hooks = await evaluateNoAnswerHooks({
      config, workspaceId, conversationId, locale, settings,
      buildEvalCtx, runtimeCfg, decisionTimeline,
      strategyMeta: { action: 'no_answer', confidence: strategy.confidence, reason: strategy.reason },
      triggerMetaRef: { get: () => triggerMeta, set: (v) => { triggerMeta = v; } },
      workflowMetaRef: { get: () => workflowMeta, set: (v) => { workflowMeta = v; } },
      toolMetaRef: { get: () => toolMeta, set: (v) => { toolMeta = v; } },
    });
    if (hooks.workflowStoppedAi) return endWithWorkflowReply(hooks.lastMessageId);
    const runId = await logRun(config, {
      workspaceId,
      conversationId,
      visitorMessageId,
      runType: 'skip',
      mode: settings.mode,
      status: 'no_answer',
      inputText: question,
      skipReason: strategy.reason,
      kbArticleIds: articleIdsOf(sources),
      confidence: strategy.confidence,
      metadata: { ...baseRuntimeMeta(), answer_strategy: strategyMeta, locale, language: languageMeta, retrieval: queryMeta },
    });
    return { terminal: { ran: true, action: 'no_answer', reason: strategy.reason, runId } };
  }

  if (strategy.decisionType === 'handoff') {
    // C2A — keep_ai routing rule prevents weak-confidence handoff escalation.
    // Follow-up 9D.1/9D.2 — never let it override a strict-KB/no-grounding
    // handoff (already guaranteed here since effectiveRoutingKeepAi/postKeepAi
    // are normalized to false when strictBlocked). Follow-up 9E.2 — a POST
    // hard handoff outranks ANY keep_ai preference, PRE or POST.
    if (!postHardHandoff && (effectiveRoutingKeepAi || postKeepAi)) {
      decisionTimeline.push('routing_keep_ai_overrides_handoff');
      console.log('[ai-agent.runtime.routing] keep_ai overrides handoff', { conversationId });
      // Fall through to LLM by treating strategy as substantive answer.
      strategy.decisionType = 'answer';
      strategy.reason = `${strategy.reason || 'low_confidence'}_keep_ai`;
    } else {
    // Before the hooks and the handoff below, both of which speak to the
    // visitor and move the chat.
    const stale = decision.canAutoReply ? await standDownIfStale(config, input, pre, ctxStage) : null;
    if (stale) return stale;
    const noAnsResult = await evaluateNoAnswerHooks({
      config, workspaceId, conversationId, locale, settings,
      buildEvalCtx, runtimeCfg, decisionTimeline,
      strategyMeta: { action: 'handoff', confidence: strategy.confidence, reason: strategy.reason },
      triggerMetaRef: { get: () => triggerMeta, set: (v) => { triggerMeta = v; } },
      workflowMetaRef: { get: () => workflowMeta, set: (v) => { workflowMeta = v; } },
      toolMetaRef: { get: () => toolMeta, set: (v) => { toolMeta = v; } },
    });
    // The owner's own rule for "no answer: hand off" stays above the question.
    if (noAnsResult.workflowStoppedAi && !postHardHandoff) return endWithWorkflowReply(noAnsResult.lastMessageId);
    const runId = await logRun(config, {
      workspaceId,
      conversationId,
      visitorMessageId,
      runType: 'handoff',
      mode: settings.mode,
      status: 'handoff',
      inputText: question,
      skipReason: strategy.reason,
      kbArticleIds: articleIdsOf(sources),
      confidence: strategy.confidence,
      metadata: { ...baseRuntimeMeta(), answer_strategy: strategyMeta, locale, language: languageMeta, retrieval: queryMeta },
    });

    const fallbackBehavior = settings.fallback_behavior || 'handoff';
    // Follow-up 9E.2 — an explicit POST no_answer/low_confidence -> handoff
    // Routing rule is allowed to override the coarse fallback_behavior=
    // 'silent' default, matching the already-live explicit ai_no_answer
    // Message Trigger handoff automation semantics (which already sends a
    // full visible ack regardless of fallback_behavior — see
    // evaluateNoAnswerHooks/actionExecutor.ts, unaffected by this setting).
    //
    // Follow-up 9E.3.1 — an explicit POST hard handoff is a Routing DECISION
    // (transition the conversation to needs_human), independent from
    // decision.canAutoReply (which only governs whether an AI-generated
    // reply/ack may be sent). Gating the entire handoff execution behind
    // canAutoReply meant a postHardHandoff could be classified executed in
    // metadata while the conversation never actually transitioned to
    // needs_human whenever canAutoReply was false (suggest_only,
    // auto_reply_when_offline with operators online, etc). The ordinary
    // strategy-driven fallback handoff (postHardHandoff=false) keeps its
    // pre-existing canAutoReply gate untouched.
    const shouldExecuteHandoff = postHardHandoff || (decision.canAutoReply && fallbackBehavior === 'handoff');
    if (shouldExecuteHandoff) {
      // C2 — if no_answer hooks already executed a handoff (trigger/tool),
      // skip a second markNeedsHuman + duplicate fallback message. Checked
      // regardless of canAutoReply so a suggest_only conversation whose
      // Trigger/Workflow already handed off is reported truthfully too.
      if (noAnsResult?.handoffExecuted) {
        decisionTimeline.push('handoff_message_already_sent');
        return { terminal: { ran: true, action: 'handoff', reason: strategy.reason, runId, messageId: noAnsResult.lastMessageId || null } };
      }
      // vNext blocker 1 — commit the durable needs_human state BEFORE the
      // visitor-facing acknowledgement, and run routing AFTER it.
      const commit = await commitNeedsHuman(config, {
        workspaceId,
        conversationId,
        reason: strategy.reason as HandoffReason,
        settings,
      }).catch(() => ({ ok: false, routingDeferred: false } as HandoffCommit));
      if (commit.held) {
        // The team got the chat since: nothing to hand off, nothing to say.
        decisionTimeline.push(`handoff_not_needed_${heldReason(commit.held)}`);
        return { terminal: { ran: false, action: 'skipped', reason: heldReason(commit.held), runId } };
      }
      decisionTimeline.push(commit.ok ? 'handoff_state_committed' : 'handoff_state_commit_failed');
      // Visitor-facing ack mirrors the EXISTING PRE hard-handoff mode
      // semantics (runtimeDecisionStage.ts's HANDOFF branch): suppressed in
      // suggest_only mode unless canAutoReply is true; sent in every other
      // mode regardless of canAutoReply (e.g. auto_reply_when_offline with
      // operators currently online). It is ALSO suppressed when the state
      // commit failed — never promise an escalation that did not persist.
      let messageId: string | null = null;
      if (commit.ok && (decision.canAutoReply || settings.mode !== 'suggest_only')) {
        const display = deriveAgentDisplay(settings);
        // Handoff wording stays deterministic and owner-controlled: an
        // escalation must never depend on a second model call that can fail
        // or spend credits on a turn the model was not allowed to answer.
        // The owner's line only in the visitor's language (helpers.ts).
        const body = await ownerFallbackLine(config, settings, locale, ctxStage.multilingual?.beyondRules === true)
          || await resolveHandoffAckMessage(
            config, workspaceId, locale,
            availability.state === 'offline',
            pickTemplate('no_answer_handoff', locale),
            conversationId,
          );
        const inserted = await insertAiMessage(config, {
          workspaceId,
          conversationId,
          body,
          source: 'ai_agent_fallback',
          runId,
          mode: settings.mode,
          handoff: true,
          agentName: display.agentName,
          agentLogoUrl: display.agentLogoUrl,
        });
        messageId = inserted.id;
      } else if (!commit.ok) {
        decisionTimeline.push('handoff_ack_suppressed_commit_failed');
      }
      await routeAfterHandoff(config, { workspaceId, conversationId, commit });
      // vNext final blocker 3 — only a durable handoff may be recorded as sent.
      if (commit.ok) {
        await updateRuntimeFlags(config, conversationId, { handoffSent: true }).catch(() => {});
      }
      return { terminal: { ran: true, action: 'handoff', reason: strategy.reason, runId, messageId } };

    }
    return { terminal: { ran: true, action: 'no_answer', reason: strategy.reason, runId } };
    }
  }

  return {
    strategy, strategyMeta, pageExact, pagePath, triggerMeta, workflowMeta, toolMeta,
    pageContextMetaRef, sources, routingMeta: currentRoutingMeta, clarificationAttemptCount,
    ...(pageProduct ? { pageProduct } : {}),
  };
}
