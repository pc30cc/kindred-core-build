/**
 * AI Agent engine — generation stage (provider resolution, suggestion
 * dedupe, prompt construction, LLM execution, limit-error handling,
 * post-validation).
 *
 * Mechanically extracted from runInternal() in server/services/ai-agent/engine.ts
 * (Phase 5 engine extraction, Commit G). The body below is byte-identical to
 * the original code for this contiguous region -- only the function
 * boundary (signature, args destructure, local baseRuntimeMeta()
 * redefinition, and terminal-result wrapping of existing early `return`
 * statements) is new. No behavior change. Provider orchestration
 * (resolveAIConfig/executeAICompletion), prompt text, temperatures, and
 * retry semantics are all untouched.
 */
import type { ServerConfig } from '../../../config.js';
import { executeAICompletion, executeAICompletionWithConfig, resolveAIConfig } from '../../ai/index.js';
import { AiFailoverError } from '../../ai/failover.js';
// `executeAICompletion` is still referenced by the GenerationStageResult type.
import { buildSystemPrompt, buildUserPrompt } from '../prompt.js';
import { toModelMessages, type ContextTurn } from '../conversationContext.js';
import { postValidateAnswer, type PostValidateContext } from '../policy.js';
import type { InternalToolRecord } from '../runtimeConfig.js';
import { resolveClarificationPolicy, classifyClarifyingReply } from '../clarification.js';
import { logRun } from '../logs.js';
import { articleIdsOf } from '../runSources.js';
import { insertAiMessage, deriveAgentDisplay } from '../responder.js';
import { commitNeedsHuman, routeAfterHandoff, type HandoffCommit } from '../handoffState.js';
import { markHandoffRequested } from '../conversationState.js';
import { runLimitHandoff, detectLimitErrorReason } from '../limitHandoff.js';
import { loadWorkspaceContext } from '../workspaceContext.js';
import { workspacePromptOptions } from '../promptInputs.js';
import { redactSecrets } from '../../../lib/redactSecrets.js';
import {
  ACTION_CATALOG, getActionDefinition, parseActionPlan, runActionPipeline, stripUnverifiedClaims,
  createRealActionRunner, createConversationIdempotencyStore, readExecutedActionKeys,
  wantsBusinessHours, renderToolResults, businessHoursToolResult, BUSINESS_HOURS_DIRECTIVE, type GateContext,
} from '../actions/index.js';
import { resolveHandoffAckMessage, pickActionNotDone, pickHandoffAck, ownerFallbackLine, undeliveredReplyOutcome } from './helpers.js';
import { runCommerceToolStage } from '../commerce-tools/runner.js';
import { runWhmcsToolStage, hasWhmcsData, intentForAccountData, type WhmcsStageResult } from '../commerce-tools/whmcsRunner.js';
import { listWorkspaceConnections, selectConnection } from '../../commerce/connectionSelection.js';
import { checkGenerationFreshness, freshnessMeta, type FreshnessCheckpoint } from '../freshness.js';
import { chatHolder, heldReason, holderOfState } from '../conversationHold.js';
import { parseAiControl, buildAiControlContract, type AiControl } from '../aiControl.js';
import { createGuidanceRequest, hasPendingGuidanceRequest } from '../guidance.js';
import { assistFirstMessage } from '../handoffPolicy.js';
import type { MemoryPatch } from '../workingMemory.js';
import type { MaybeRunInput, MaybeRunResult } from './types.js';
import type { PreflightResult } from './preflightStage.js';
import type { ContextStageResult } from './contextStage.js';
import type { AutomationStageResult } from './automationStage.js';
import type { RuntimeDecisionStageResult } from './runtimeDecisionStage.js';
import type { RetrievalStageResult } from './retrievalStage.js';
import type { AnswerStageResult } from './answerStage.js';
import { repairCommerceLinks, urlsFromToolResults, urlsInText, verifyStoreLinks } from '../commerce-tools/answerLinks.js';
import type { OrderStatusCard } from '../commerce-tools/orderCard.js';
import { asksForDiscount, inventsACode } from '../commerce-tools/couponIntent.js';
import { asksOfPageProduct, cardsInText, couponOffer, foundNothing, onlyPageProduct, pageProductStage, shopTurnOf, withPageProduct } from '../commerce-tools/shopCards.js';
import { shopMeta, type ShopMeta } from '../../../../shared/widgetShop.js';
import { plainAnswer } from '../plainAnswer.js';
import { checkedAnswer } from '../answerCheck.js';
import { withoutPersonPromise } from '../actions/personPromiseLanguages.js';
import { aiFixedLine } from '../fixedLines.js';
import { textForRules } from '../messageLanguage.js';

export interface GenerationStageResult {
  aiResult: Awaited<ReturnType<typeof executeAICompletion>>;
  /** Phase 3 — action pipeline observability metadata (3.13). */
  actionsMeta?: Record<string, unknown> | null;
  /** Phase 3 — true when handoff executed through the action pipeline. */
  actionHandoffExecuted?: boolean;
  /** vNext — parsed private status block (never visitor-visible). */
  aiControl?: AiControl | null;
  /** vNext — memory patch to persist at delivery time. */
  memoryPatch?: MemoryPatch | null;
  /** vNext — freshness/guidance observability for the run log. */
  vnextMeta?: Record<string, unknown> | null;
  /**
   * The order card the reply carries (commerce-tools/orderCard.ts): built by
   * the commerce stage beside its tool results, never part of the prompt.
   */
  orderCard?: OrderStatusCard | null;
  /** The products and the coupon the reply names (commerce-tools/shopCards.ts): decided from its final text. */
  shop?: ShopMeta | null;
}

export async function runGenerationStage(
  config: ServerConfig,
  input: MaybeRunInput,
  pre: PreflightResult,
  ctxStage: ContextStageResult,
  auto: AutomationStageResult,
  decisionStage: RuntimeDecisionStageResult,
  retrieval: RetrievalStageResult,
  answer: AnswerStageResult,
): Promise<{ terminal: MaybeRunResult } | GenerationStageResult> {
  const { workspaceId, conversationId, visitorMessageId } = input;
  const question = (input.question || '').trim();
  const { settings, runtimeCfg, decisionTimeline, pageContext, nudgeContext } = pre;
  const {
    sb, locale, inputLanguage, languageMeta, detectedTopicsMeta, topTopicSlug,
    guidanceMeta, availability, state,
    operatorGuidance, memoryBlock, memoryTurnPatch, multilingual,
  } = ctxStage;
  /** What the word lists below read: the question, or its English while the AI answers in every visitor language. */
  const readable = textForRules(question, multilingual);
  const { decision } = decisionStage;
  const { sources, queryMeta, built } = retrieval;
  const {
    strategy, strategyMeta, pageExact, pagePath, triggerMeta, workflowMeta, toolMeta, pageContextMetaRef,
    // Merged pre+post routing metadata (Follow-up 9E.2) — supersedes
    // auto.routingMeta, which only ever reflected the pre-strategy phase.
    routingMeta,
  } = answer;

  const baseRuntimeMeta = () => ({
    topics: detectedTopicsMeta,
    guidance: guidanceMeta,
    routing: routingMeta,
    message_triggers: triggerMeta,
    workflows: workflowMeta,
    tools: toolMeta,
    decision_timeline: decisionTimeline,
    runtime_warnings: runtimeCfg?.warnings || [],
    page_context: pageContextMetaRef,
  } as Record<string, unknown>);

  // ─── vNext §20-24 — freshness checkpoint #1 (pre-generation) ──────────
  // Never spend a provider call on a turn the visitor has already
  // superseded or a human has already taken over.
  // A suggestion is for the operator, who may well have the chat.
  const checkFresh = (checkpoint: FreshnessCheckpoint) => checkGenerationFreshness(config, {
    workspaceId, conversationId, visitorMessageId, checkpoint,
    audience: decision.canAutoReply ? 'visitor' : 'operator',
    settings, assignedTo: state?.assignedTo,
  });
  const freshPre = await checkFresh('pre_generation');
  if (!freshPre.fresh) {
    decisionTimeline.push(`stale_${freshPre.reason}`);
    return { terminal: { ran: false, action: 'skipped', reason: `stale_${freshPre.reason || 'superseded'}` } };
  }

  // ─── LLM call ─────────────────────────────────────────────────────────
  const aiConfig = await resolveAIConfig(config, workspaceId);
  if (!aiConfig) {
    const runId = await logRun(config, {
      workspaceId,
      conversationId,
      visitorMessageId,
      runType: decision.canAutoReply ? 'auto_reply' : 'suggestion',
      mode: settings.mode,
      status: 'failed',
      inputText: question,
      errorMessage: 'no_ai_provider_configured',
      kbArticleIds: articleIdsOf(sources),
      confidence: strategy.confidence,
      metadata: { ...baseRuntimeMeta(), answer_strategy: strategyMeta, locale, language: languageMeta, retrieval: queryMeta },
    });

    // P0-AI — the provider disappeared after /widget/config said the AI was
    // ready (key deleted, provider disabled, plan change). The engine has
    // DEFINITIVELY established that no provider can answer this turn, so the
    // conversation must not stay silently in ai_state=ai_managed: hand it to
    // humans through the same durable machinery every other terminal
    // "AI cannot continue" reason uses (commit needs_human FIRST, only then
    // acknowledge, then route). Idempotent per conversation+reason, so a
    // second visitor message does not re-send the template.
    // A suggestion turn is operator-facing: nobody waits for the AI there, so
    // it keeps the failed run alone (as when every model failed, below).
    const fallback = !decision.canAutoReply ? null : await runLimitHandoff(config, {
      workspaceId,
      conversationId,
      visitorMessageId,
      question,
      locale,
      reason: 'no_ai_provider',
      settings,
      extraMetadata: {
        language: languageMeta,
        retrieval: queryMeta,
        provider_unavailable: true,
      },
    }).catch(() => null);

    // Only claim a handoff when the durable transition actually happened.
    if (fallback && fallback.committed === true) {
      return {
        terminal: {
          ran: true,
          action: 'handoff',
          reason: 'no_ai_provider_handoff',
          runId: fallback.runId || runId,
          messageId: fallback.messageId,
        },
      };
    }
    return { terminal: { ran: true, action: 'failed', reason: 'no_ai_provider_configured', runId } };
  }


  // Suggestion dedupe (Phase 2 contract).
  if (decision.canSuggest) {
    const { data: existing } = await sb
      .from('ai_agent_suggestions')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('conversation_id', conversationId)
      .eq('visitor_message_id', visitorMessageId)
      .limit(1)
      .maybeSingle();
    if (existing?.id) {
      return { terminal: { ran: false, action: 'skipped', reason: 'duplicate_suggestion', suggestionId: existing.id } };
    }
  }

  // Workspace navigation context — best-effort.
  const wsContext = await loadWorkspaceContext(config, workspaceId).catch(() => null);
  // ─── Phase 3 — enabled internal actions (canonical catalog ∩ workspace) ──
  const enabledActionNames = (runtimeCfg?.internalTools || [])
    .filter((t: InternalToolRecord | null) => t && t.enabled !== false && t.tool_type === 'internal')
    .map((t: InternalToolRecord) => String(t.name))
    .filter((n: string) => {
      const def = getActionDefinition(n);
      return !!def && def.executable;
    });
  // ─── Phase 3.7 — read-only tool result fed back into generation ─────────
  let toolResultsBlock: string | null = null;
  const readOnlyToolResults: Record<string, unknown>[] = [];
  // Business hours set in the workspace panel answer an hours question with
  // no knowledge-base entry and no tool setup. Described from the settings
  // row the availability resolver already read — no query of its own.
  const hoursFromSettings = wantsBusinessHours(readable) ? businessHoursToolResult(availability) : null;
  if (hoursFromSettings) {
    toolResultsBlock = renderToolResults([hoursFromSettings]);
    readOnlyToolResults.push({ name: 'get_business_hours', ok: true, source: 'workspace_settings' });
  } else if (enabledActionNames.includes('get_business_hours') && wantsBusinessHours(readable)) {
    toolResultsBlock = renderToolResults([{
      name: 'get_business_hours',
      data: { operators_online: availability.state === 'online', availability_reason: availability.reason },
    }]);
    readOnlyToolResults.push({ name: 'get_business_hours', ok: true });
  }
  // Commerce Integration Platform (docs/commerce/ARCHITECTURE.md) — a
  // bounded, deterministic pre-generation stage, never a model-driven tool
  // loop. Never throws; a workspace with no commerce connection pays only
  // the cost of a regex intent check. Merged into the SAME sanitized
  // "factual data only" tool-results block get_business_hours already uses.
  //
  // The workspace's live connections are read ONCE here and shared by the
  // store stage, the WHMCS stage and the link verifier (each used to do its
  // own "newest connection" lookup). The page the visitor is on decides which
  // connection a turn is about — see commerce/connectionSelection.ts.
  const commerceConnections = await listWorkspaceConnections(config, workspaceId).catch(() => null);
  const commerceSite = {
    pageOrigin: pageContext?.currentPageOrigin ?? null,
    pagePath: pageContext?.currentPagePath ?? null,
  };
  const storeTools = (asked: string) => runCommerceToolStage(config, {
    workspaceId, conversationId: conversationId || null, question: asked,
    locale, connections: commerceConnections ?? undefined, ...commerceSite,
  }).catch(() => ({ toolResults: [], toolsUsed: [] } as Awaited<ReturnType<typeof runCommerceToolStage>>));
  // Product cards and coupons (commerce-tools/shopCards.ts), for a visitor of
  // the widget whose workspace turned them on. The product of the page is read
  // by its id when the question is about it and names no other.
  const shopTurn = await shopTurnOf(config, workspaceId, conversationId || null);
  const pageProduct = answer.pageProduct ?? (shopTurn.products && pageContext?.productId && asksOfPageProduct(readable, pre.isPageIntent)
    ? await pageProductStage(config, pageContext.productId, commerceConnections, { workspaceId, conversationId: conversationId || null, question: readable, locale, ...commerceSite })
    : null);
  const pageProductAlone = !!pageProduct && onlyPageProduct(readable);
  let commerceStage = pageProductAlone ? pageProduct! : await storeTools(readable);
  // A product is found by its name as the store writes it, which may be the
  // visitor's own language and not English.
  if (!pageProductAlone && readable !== question && commerceStage.toolResults.every((r) => (r.data as { error_code?: unknown } | undefined)?.error_code === 'product_not_found')) {
    const inOwnWords = await storeTools(question);
    if (inOwnWords.toolResults.length) commerceStage = inOwnWords;
  }
  if (pageProduct && !pageProductAlone) commerceStage = withPageProduct(pageProduct, commerceStage);
  // The coupon of a visitor who asks for a discount: its words are a fact of
  // this turn, its code is not (the card reads it from the workspace).
  const coupon = shopTurn.coupons && decision.canAutoReply && (asksForDiscount(question) || (readable !== question && asksForDiscount(readable)))
    ? await couponOffer(config, workspaceId, pageContext?.currentPageOrigin ?? null, locale)
    : null;
  if (coupon) commerceStage = { ...commerceStage, toolResults: [...(foundNothing(commerceStage) ? [] : commerceStage.toolResults), coupon.fact] };
  const commerceUrls = [...urlsFromToolResults(commerceStage.toolResults), ...(commerceStage.allowedUrls ?? [])];
  const orderCard = commerceStage.orderCard ?? null;
  // The signed-in store customer changed (or signed out) in this browser:
  // turns from before that must not carry the previous customer's private
  // answers into this prompt (combined with the WHMCS cutoff below).
  const storeCutoffMs = commerceStage.historyCutoffAt ? Date.parse(commerceStage.historyCutoffAt) : NaN;
  if (commerceStage.toolResults.length) {
    const commerceBlock = renderToolResults(commerceStage.toolResults);
    toolResultsBlock = [toolResultsBlock, commerceBlock].filter(Boolean).join('\n');
    for (const t of commerceStage.toolsUsed) readOnlyToolResults.push({ name: t, ok: true });
  }
  // WHMCS (billing/hosting accounts). Runs only when the message is about
  // plans or the visitor's own account; otherwise it returns before any I/O.
  const previousVisitorTurns = (built?.contextTurns || [])
    .filter((t) => t.role === 'visitor' && typeof t.text === 'string' && t.text.trim() && t.text.trim() !== question)
    .map((t) => t.text)
    .slice(-4);
  const whmcsStage: WhmcsStageResult | null = commerceConnections && commerceConnections.some((c) => c.provider_type === 'whmcs')
    ? await runWhmcsToolStage(config, {
        workspaceId, conversationId: conversationId || null, question: readable, locale,
        connections: commerceConnections, ...commerceSite, previousVisitorTurns,
      }).catch(() => null)
    : null;
  if (whmcsStage?.toolResults.length) {
    const whmcsBlock = renderToolResults(whmcsStage.toolResults);
    toolResultsBlock = [toolResultsBlock, whmcsBlock].filter(Boolean).join('\n');
    for (const t of whmcsStage.toolsUsed) readOnlyToolResults.push({ name: t, ok: true });
  }
  const whmcsAccountTurn = whmcsStage?.intent === 'account' && whmcsStage.toolResults.length > 0;
  // A different WHMCS subject (other client account, other user, or after a
  // logout) must not see the previous subject's answers in the prompt.
  const whmcsCutoffMs = whmcsAccountTurn && whmcsStage?.historyCutoff ? Date.parse(whmcsStage.historyCutoff) : NaN;
  // The later of the two cutoffs applies (a store customer switch, a WHMCS
  // subject change); NaN when neither does.
  const cutoffs = [storeCutoffMs, whmcsCutoffMs].filter(Number.isFinite);
  const historyCutoffMs = cutoffs.length ? Math.max(...cutoffs) : NaN;
  const historyCut = Number.isFinite(historyCutoffMs);
  // Fast-path misses: when a billing connection is in context for this turn
  // and the deterministic router fetched nothing, the SAME generation may
  // name the account section it needed in its private control block. One
  // bounded follow-up (below) then fetches it and regenerates once — no
  // separate router model, no loop, and still no authority from the model.
  const whmcsConnectionInContext = commerceConnections
    ? selectConnection(commerceConnections, { family: 'billing', ...commerceSite }).connection
    : null;
  const offerAccountData = !!whmcsConnectionInContext && !!conversationId && !hasWhmcsData(whmcsStage);
  // A guidance request only makes sense when a human could actually answer
  // it soon: operators reachable, AI still owns the conversation, and no
  // request is already pending for this conversation.
  const guidanceRequestPending = conversationId
    ? await hasPendingGuidanceRequest(config, workspaceId, conversationId).catch(() => false)
    : false;
  const allowGuidanceRequest =
    !!conversationId
    && !guidanceRequestPending
    && availability.state !== 'offline'
    && !(state?.humanTakeoverAt || state?.hasHumanAgentReplied);

  // Clarifying questions: the owner's switch and limit against what this
  // conversation already has (clarification.ts); the prompts say whether one
  // may be asked now.
  const clarificationPolicy = resolveClarificationPolicy(settings, answer.clarificationAttemptCount);
  const systemPrompt = buildSystemPrompt(settings, locale, {
    ...workspacePromptOptions({
      settings, locale, inputLanguage: multilingual?.understanding.language ?? inputLanguage, name: ctxStage.workspaceName, pages: wsContext, runtime: runtimeCfg, topicSlug: topTopicSlug,
    }),
    clarificationsAsked: clarificationPolicy.asked,
    enabledActions: enabledActionNames,
    // vNext — private, non-visitor-visible context.
    operatorGuidanceBlock: operatorGuidance?.promptBlock || null,
    aiControlContract: buildAiControlContract({
      allowGuidanceRequest: allowGuidanceRequest, allowAccountDataRequest: offerAccountData, ...(multilingual ? { multilingual: true } : {}),
    }),
    ...(multilingual ? { multilingual: true } : {}),
  });
  // Phase 11 — real role-tagged history. Providers that accept a message
  // array get system + user/assistant turns + the current message; the
  // rendered text block is only used as a fallback for that same context.
  // The current visitor message is delivered separately as `prompt`, so it
  // must never be duplicated as the last history turn.
  const turnsSince = (cutoffMs: number): ContextTurn[] => (Number.isFinite(cutoffMs)
    ? (built?.contextTurns || []).filter((t) => !!t.createdAt && Date.parse(t.createdAt) >= cutoffMs)
    : (built?.contextTurns || []));
  const messagesFor = (turns: ContextTurn[]) => toModelMessages(turns)
    .filter((m, i, arr) => !(i === arr.length - 1 && m.role === 'user' && m.content.trim() === question));
  const composeUserPrompt = (toolBlock: string | null, directive: string | null, cut: boolean, messages: ReturnType<typeof messagesFor>) =>
    buildUserPrompt(question, sources, strategy, {
      pageContext: pageContext ? { currentPageUrl: pageContext.currentPageUrl, currentPageTitle: pageContext.currentPageTitle } : null,
      pageMatched: pageExact || pagePath,
      // Phase 2.1 — bounded multi-turn context, already tenant-scoped.
      // The rendered text fallback carries the SAME history; after a WHMCS
      // subject change it would reintroduce exactly what was cut above.
      conversationContext: messages.length || cut ? null : (built?.conversationContext || null),
      // After a WHMCS subject change the stored memory describes the previous
      // subject's conversation; it is left out of that account turn's prompt.
      conversationMemory: cut ? null : memoryBlock,
      // Phase 2.7 — warn the model when sources materially disagree.
      conflictDetected: strategy.conflictDetected,
      toolResults: toolBlock,
      nudgeContext: nudgeContext || null,
      clarifyingQuestionAllowed: clarificationPolicy.canAskNow,
      ...(multilingual ? { glossQueries: Object.values(multilingual.understanding.search) } : {}),
      retrievalQuery: built?.retrievalQuery ?? null,
    }) + (hoursFromSettings ? `\n\n${BUSINESS_HOURS_DIRECTIVE}` : '')
      + (directive ? `\n\n${directive}` : '') + (decisionStage.assistFirstActive
      ? `\n\nTURN DIRECTIVE — the visitor asked for a human. A transfer has NOT happened. Acknowledge the request in one short sentence, then make exactly ONE genuinely useful attempt at their actual problem, and close by offering the transfer. Never imply the transfer is already in progress. Suggested tone: "${assistFirstMessage(locale)}"`
      : '');
  const historyMessages = messagesFor(turnsSince(historyCutoffMs));
  const userPrompt = composeUserPrompt(toolResultsBlock, whmcsStage?.directive ?? null, historyCut, historyMessages);

  /** What the answer was written from: the last prompt sent. */
  let sent = { prompt: userPrompt, messages: historyMessages };

  let aiResult;
  /** Observability for the empty-output retry (P0-18). */
  const generationMeta: Record<string, unknown> = {};
  try {
    // P2: aiConfig was already resolved above — reuse it instead of paying for
    // a second provider-config lookup inside executeAICompletion().
    aiResult = await executeAICompletionWithConfig(config, aiConfig, {
      workspaceId,
      prompt: userPrompt,
      systemPrompt,
      messages: historyMessages,
      maxTokens: 600,
      temperature:
        settings.answer_guidance === 'creative' ? 0.6 :
        settings.answer_guidance === 'balanced' ? 0.4 : 0.2,
    }, input.runCtx ?? undefined);
    // ROOT CAUSE GUARD — reasoning models (gpt-5*, o-series) can burn the
    // whole completion budget on hidden reasoning and return EMPTY text with
    // finish_reason === 'length'. That is a transient generation failure, NOT
    // the AI declining to answer, and it must never escalate to a human.
    // One bounded retry with a larger visible-output budget.
    const emptyOutput = !String(aiResult?.text || '').trim();
    const lengthCapped = String((aiResult as { finishReason?: unknown } | null)?.finishReason || '') === 'length';
    if (emptyOutput) {
      generationMeta.empty_first_attempt = true;
      generationMeta.first_attempt_finish_reason = (aiResult as { finishReason?: unknown } | null)?.finishReason || null;
      generationMeta.first_attempt_completion_tokens = aiResult?.completionTokens ?? null;
      const retry = await executeAICompletionWithConfig(config, aiConfig, {
        workspaceId,
        prompt: userPrompt,
        systemPrompt,
        messages: historyMessages,
        maxTokens: lengthCapped ? 1600 : 900,
        temperature:
          settings.answer_guidance === 'creative' ? 0.6 :
          settings.answer_guidance === 'balanced' ? 0.4 : 0.2,
      }, input.runCtx ?? undefined).catch(() => null);
      if (retry && String(retry.text || '').trim()) {
        aiResult = retry;
        generationMeta.empty_output_retry = 'recovered';
        decisionTimeline.push('generation_empty_retry_recovered');
      } else {
        generationMeta.empty_output_retry = 'failed';
        decisionTimeline.push('generation_empty_retry_failed');
      }
    }
  } catch (caught: unknown) {
    const err = caught as { message?: string } | null;
    // Every model the route allowed was tried (failover) and failed: log the
    // models actually attempted, not just the head.
    const failover = caught instanceof AiFailoverError ? caught : null;
    const attemptedModels = failover ? failover.attemptedModels() : [`${aiConfig.provider}/${aiConfig.model}`];
    const failoverMeta = failover
      ? { attempted_models: attemptedModels, attempts: failover.attempts }
      : {};
    // Workspace credit / plan-limit errors (Core's own AiBillingError, never
    // a provider's "insufficient credits") → human-friendly limit handoff
    // (no LLM, 0 credits, route to Needs human).
    // Both handoffs speak to the VISITOR, so they apply only to turns that
    // would have answered them. A suggestion turn (operator-facing, e.g.
    // operators online) keeps the plain failed run: no commit, no message, AI
    // drafts continue.
    const limitReason = decision.canAutoReply ? detectLimitErrorReason(caught) : null;
    const failoverHandoff = !!failover && decision.canAutoReply;
    if (limitReason || failoverHandoff) {
      // The attempts may have taken up to the whole deadline: an operator may
      // have taken over or replied, or the visitor written again. Same
      // checkpoint as a generated answer — a stale turn never hands off.
      const freshAfter = await checkFresh('post_generation').catch(() => null);
      if (freshAfter && !freshAfter.fresh) {
        decisionTimeline.push(`stale_${freshAfter.reason}`);
        const runId = await logRun(config, {
          workspaceId,
          conversationId,
          visitorMessageId,
          runType: decision.canAutoReply ? 'auto_reply' : 'suggestion',
          mode: settings.mode,
          status: 'skipped',
          inputText: question,
          errorMessage: err?.message || 'ai_call_failed',
          skipReason: `stale_${freshAfter.reason || 'superseded'}`,
          provider: aiConfig.provider,
          model: failover ? attemptedModels.join(', ') : aiConfig.model,
          metadata: { ...baseRuntimeMeta(), ...failoverMeta, ...freshnessMeta(freshAfter) },
        });
        return {
          terminal: { ran: false, action: 'skipped', reason: `stale_${freshAfter.reason || 'superseded'}`, runId },
        };
      }
    }
    if (limitReason) {
      const result = await runLimitHandoff(config, {
        workspaceId,
        conversationId,
        visitorMessageId,
        question,
        locale,
        reason: limitReason,
        settings,
        extraMetadata: {
          language: languageMeta,
          retrieval: queryMeta,
          provider: aiConfig.provider,
          model: aiConfig.model,
          // Provider/network errors can embed credentials — never persist raw.
          original_error: redactSecrets(err?.message) || 'unknown_error',
        },
      });
      if (result.held === 'person') {
        return { terminal: { ran: false, action: 'skipped', reason: heldReason(result.held), runId: result.runId } };
      }
      return {
        terminal: {
          ran: true,
          action: 'handoff',
          reason: limitReason,
          runId: result.runId,
          messageId: result.messageId,
        },
      };
    }
    const runId = await logRun(config, {
      workspaceId,
      conversationId,
      visitorMessageId,
      runType: decision.canAutoReply ? 'auto_reply' : 'suggestion',
      mode: settings.mode,
      status: 'failed',
      inputText: question,
      errorMessage: err?.message || 'ai_call_failed',
      provider: aiConfig.provider,
      model: failover ? attemptedModels.join(', ') : aiConfig.model,
      kbArticleIds: articleIdsOf(sources),
      confidence: strategy.confidence,
      metadata: {
        ...baseRuntimeMeta(),
        ...failoverMeta,
        answer_strategy: strategyMeta,
        locale,
        language: languageMeta,
        retrieval: queryMeta,
      },
    });

    // Owner decision (2026-12-16): when every model of the route failed, the
    // visitor is handed to the team exactly like a missing provider — never
    // left silently unanswered. Same durable machinery (commit needs_human
    // first, then acknowledge, then route); idempotent per conversation.
    if (failoverHandoff) {
      const fallback = await runLimitHandoff(config, {
        workspaceId,
        conversationId,
        visitorMessageId,
        question,
        locale,
        reason: 'no_ai_provider',
        settings,
        extraMetadata: {
          language: languageMeta,
          retrieval: queryMeta,
          provider_unavailable: true,
          all_models_failed: true,
          attempted_models: attemptedModels,
          original_error: redactSecrets(err?.message) || 'unknown_error',
        },
      }).catch(() => null);
      if (fallback && fallback.committed === true) {
        return {
          terminal: {
            ran: true,
            action: 'handoff',
            reason: 'all_ai_models_failed_handoff',
            runId: fallback.runId || runId,
            messageId: fallback.messageId,
          },
        };
      }
    }
    return { terminal: { ran: true, action: 'failed', reason: err?.message || 'ai_call_failed', runId } };
  }

  // ─── vNext §25-31 — private status block ──────────────────────────────
  // Parsed and STRIPPED before anything else touches the text, so the
  // control JSON can never reach the visitor even if a later stage fails.
  const parsedControl = parseAiControl(aiResult.text || '');
  aiResult = { ...aiResult, text: parsedControl.text };
  let aiControl = parsedControl.control;

  // ─── WHMCS fast-path miss → one bounded fetch + one regeneration ───────
  let whmcsFallback: WhmcsStageResult | null = null;
  if (offerAccountData && aiControl.accountData) {
    decisionTimeline.push(`whmcs_model_requested_${aiControl.accountData}`);
    generationMeta.whmcs_fallback = 'requested';
    whmcsFallback = await runWhmcsToolStage(config, {
      workspaceId, conversationId: conversationId || null, question: readable, locale,
      connections: commerceConnections, ...commerceSite, previousVisitorTurns,
      forcedIntent: intentForAccountData(aiControl.accountData, readable),
    }).catch(() => null);
    // Regenerate only when real rows came back. A refusal (not signed in,
    // no permission, unavailable) adds nothing the first answer lacked.
    if (hasWhmcsData(whmcsFallback)) {
      const fallbackCutMs = whmcsFallback.historyCutoff ? Date.parse(whmcsFallback.historyCutoff) : NaN;
      const fallbackMessages = messagesFor(turnsSince(fallbackCutMs));
      const fallbackPrompt = composeUserPrompt(
        [toolResultsBlock, renderToolResults(whmcsFallback.toolResults)].filter(Boolean).join('\n'),
        whmcsFallback.directive,
        Number.isFinite(fallbackCutMs),
        fallbackMessages,
      );
      const regenerated = await executeAICompletionWithConfig(config, aiConfig, {
        workspaceId,
        prompt: fallbackPrompt,
        systemPrompt,
        messages: fallbackMessages,
        maxTokens: 600,
        temperature:
          settings.answer_guidance === 'creative' ? 0.6 :
          settings.answer_guidance === 'balanced' ? 0.4 : 0.2,
      }, input.runCtx ?? undefined).catch(() => null);
      if (regenerated && String(regenerated.text || '').trim()) {
        const reparsed = parseAiControl(regenerated.text || '');
        aiResult = { ...regenerated, text: reparsed.text };
        sent = { prompt: fallbackPrompt, messages: fallbackMessages };
        // Bounded to ONE extra round: a second request is ignored.
        aiControl = { ...reparsed.control, accountData: null };
        generationMeta.whmcs_fallback = 'regenerated';
        for (const t of whmcsFallback.toolsUsed) readOnlyToolResults.push({ name: t, ok: true });
      } else {
        generationMeta.whmcs_fallback = 'regeneration_failed';
      }
    } else {
      generationMeta.whmcs_fallback = 'no_data';
    }
  }
  const whmcsUrls = [...(whmcsStage?.urls ?? []), ...(hasWhmcsData(whmcsFallback) ? whmcsFallback!.urls : [])];

  // A store link the model RETYPED instead of copying is a 404 presented as
  // fact. Done here, before the action pipeline and before anything is
  // logged, so every downstream consumer sees the same repaired text.
  //
  // Two passes, because the turn's own tool results are not enough: asked
  // «لینکشو بده» — which carries no commerce intent, so no tool runs — the
  // model invented a link to a product it had described a turn earlier. The
  // second pass answers to the catalogue rather than to the turn, and costs
  // nothing when the answer has no link in it.
  // Pages of the shop's own site the model was given that are no products: the
  // sources (their address and the links in them), the workspace's links, the
  // page the visitor is on, and what the team wrote for this answer.
  const knownPages = [
    ...sources.flatMap((s) => [(s as { source_url?: string | null }).source_url, ...urlsInText(s.content || s.excerpt)]),
    wsContext?.pricingUrl, wsContext?.contactUrl, wsContext?.helpUrl, pageContext?.currentPageUrl,
    ...urlsInText(operatorGuidance?.promptBlock),
  ];
  const withStoreLinks = async (written: string): Promise<string> => {
    let text = written;
    if (commerceUrls.length) text = repairCommerceLinks(text, commerceUrls, knownPages);
    // WHMCS links: only the ones this turn's results carried survive on the
    // billing host; a retyped one is repaired or dropped the same way.
    if (whmcsUrls.length) text = repairCommerceLinks(text, whmcsUrls, knownPages);
    return verifyStoreLinks(config, workspaceId, text, {
      connections: commerceConnections ?? undefined, ...commerceSite,
      conversationId: conversationId || null,
      allowedUrls: commerceUrls,
      knownPages,
    }).catch(() => text);
  };
  aiResult = { ...aiResult, text: await withStoreLinks(aiResult.text || '') };

  // Fold model-reported state into the deterministic memory patch. Model
  // input is advisory: bounded fields only, never counters or authorization.
  // On a WHMCS account turn the model's free-text memory fields could hold
  // invoice amounts or service details; persisting them would be a second,
  // unmanaged copy of account data. Only the deterministic patch is kept.
  const accountDataShown = whmcsAccountTurn || (whmcsFallback?.intent === 'account' && hasWhmcsData(whmcsFallback));
  const modelMemory = accountDataShown ? { ...aiControl, currentIssue: null, awaitingUserAction: null, entities: [], proposedSolution: null } : aiControl;
  const memoryPatch: MemoryPatch = {
    ...memoryTurnPatch,
    ...(modelMemory.currentIssue ? { currentIssue: modelMemory.currentIssue } : {}),
    ...(modelMemory.awaitingUserAction ? { awaitingUserAction: modelMemory.awaitingUserAction } : {}),
    ...(modelMemory.entities.length ? { addEntities: modelMemory.entities } : {}),
    ...(aiControl.resolutionStatus !== 'unknown'
      ? { issueStatus: aiControl.resolutionStatus === 'resolved' ? 'resolved' as const
          : aiControl.resolutionStatus === 'awaiting_user' ? 'awaiting_user' as const
          : 'open' as const }
      : {}),
    ...(modelMemory.proposedSolution
      ? { addAttempt: { summary: modelMemory.proposedSolution, status: 'proposed' as const } }
      : {}),
  };

  // Model-requested human guidance → private operator request. This NEVER
  // messages the visitor and never routes the conversation by itself.
  let guidanceRequestId: string | null = null;
  if (aiControl.requestHumanGuidance && allowGuidanceRequest && aiControl.guidanceQuestion) {
    const created = await createGuidanceRequest(config, {
      workspaceId,
      conversationId,
      question: aiControl.guidanceQuestion,
      visitorQuestion: question,
      visitorMessageId,
      missingInformation: aiControl.missingInformation,
      knownSummary: aiControl.knownSummary,
    }).catch(() => null);
    guidanceRequestId = created?.request?.id || null;
    if (guidanceRequestId) decisionTimeline.push('guidance_requested');
  }

  const vnextMeta: Record<string, unknown> = {
    ...freshnessMeta(freshPre),
    ...(operatorGuidance?.meta || {}),
    ...ctxStage.memoryMetaBundle,
    ai_control: {
      present: parsedControl.blockPresent,
      parse_error: parsedControl.parseError,
      resolution_status: aiControl.resolutionStatus,
      guidance_requested: !!guidanceRequestId,
    },
    ...(decisionStage.handoffPolicyDecision
      ? { handoff_policy: decisionStage.handoffPolicyDecision.policy,
          handoff_policy_kind: decisionStage.handoffPolicyDecision.kind }
      : {}),
  };

  // ─── Phase 3 — plan → gate → execute → record, BEFORE delivery (3.8) ────
  let actionsMeta: Record<string, unknown> | null = null;
  let actionHandoffExecuted = false;
  /** The model asked for an action and none was taken. */
  let actionNotDone = false;
  // The reply without its action block is the only one anything below may
  // deliver or log, whatever becomes of the block itself.
  const modelText = aiResult.text || '';
  const actionPlan = parseActionPlan(modelText);
  if (actionPlan.blockPresent) aiResult = { ...aiResult, text: actionPlan.text };
  const holderAtStart = state ? holderOfState(state, settings) : null;
  if (conversationId && (actionPlan.blockPresent || enabledActionNames.length)) {
    try {
      const { data: convData } = await sb
        .from('conversations')
        .select('workspace_id,priority,tags,metadata,assigned_to')
        .eq('id', conversationId)
        .maybeSingle();
      const convRow = convData as { workspace_id?: string | null; priority?: string | null; tags?: unknown; metadata?: unknown; assigned_to?: string | null } | null;
      // The row as it is now: an operator may have taken the chat while the
      // model answered.
      const holder = convRow
        ? chatHolder({
            assignedTo: convRow.assigned_to ?? null,
            metadata: (convRow.metadata || {}) as Record<string, unknown>,
            personHasWritten: !!state?.hasHumanAgentReplied,
          }, settings)
        : holderAtStart;
      const gate: GateContext = {
        workspaceId,
        conversationId,
        conversationWorkspaceId: convRow?.workspace_id ?? null,
        visitorMessageId,
        visitorText: readable === question ? question : `${question}\n${readable}`,
        enabledActionNames,
        mode: settings.mode,
        aiEnabled: settings.mode !== 'off',
        canAutoReply: !!decision.canAutoReply,
        canSuggest: !!decision.canSuggest,
        humanTakeover: holder === 'person' || !!state?.humanTakeoverAt || !!state?.hasHumanAgentReplied,
        // Nobody's chat is the AI's: its own mark (`managed_by_ai`) comes only
        // with its first reply. One that waits for the team is not.
        aiManaged: holder === null,
        strictKb: !!settings.answer_only_from_kb,
        handoffKeywords: (settings as { handoff_keywords?: string[] }).handoff_keywords || [],
        // The model may propose a handoff; deterministic authorization is
        // an explicit human request (checked inside the gate), a strategy
        // handoff, or a genuine verified-information gap on this turn.
        strategyHandoffRequired:
          strategy.decisionType === 'handoff'
          // The same request, read in a language the gate's own words do not know.
          || (!!multilingual && ctxStage.humanRequest.explicit)
          || (strategy.groundingMode === 'unverified' && settings.handoff_when_no_kb_match !== false),
        currentPriority: convRow?.priority ?? null,
        currentTags: Array.isArray(convRow?.tags) ? (convRow.tags as string[]) : [],
        executedKeys: readExecutedActionKeys(convRow?.metadata as Parameters<typeof readExecutedActionKeys>[0]),
        // Model output is never authorization: deterministic side effects such
        // as add_tag require an explicit runtime/workspace-configured basis.
        // Workspace-configured workflows/routing keep tagging via their own
        // deterministic executor path, untouched by this list.
        deterministicAuthorizedActions: [],
      };
      const pipeline = await runActionPipeline({
        rawText: modelText,
        gate,
        runner: createRealActionRunner({
          config,
          workspaceId,
          conversationId,
          responseLanguage: locale,
          settings,
          locale,
        }),
        idempotency: createConversationIdempotencyStore(config, conversationId, gate.executedKeys || [], { workspaceId }),
        fallbackText: pickActionNotDone(locale),
        handoffWaits: holder === 'waiting',
      });
      aiResult = { ...aiResult, text: pipeline.text };
      actionHandoffExecuted = pipeline.handoffExecuted;
      actionNotDone = actionPlan.blockPresent && !pipeline.anySideEffectExecuted;
      actionsMeta = {
        catalog_size: Object.keys(ACTION_CATALOG).length,
        enabled: enabledActionNames,
        read_only_results: readOnlyToolResults,
        ...pipeline.metadata,
      };
    } catch (caught: unknown) {
      const err = caught as { message?: string } | null;
      actionsMeta = { error: redactSecrets(err?.message) || 'action_pipeline_failed' };
    }
  } else {
    // No action is turned on, so this reply handed nothing over either.
    aiResult = {
      ...aiResult,
      text: stripUnverifiedClaims(aiResult.text || '', pickActionNotDone(locale), {
        actionNotDone: false,
        handedOver: holderAtStart === 'waiting',
      }),
    };
    if (readOnlyToolResults.length) actionsMeta = { enabled: enabledActionNames, read_only_results: readOnlyToolResults };
  }

  // The chat shows an answer's characters as they are: what is logged, stored
  // and delivered from here on carries no Markdown marks.
  aiResult = { ...aiResult, text: plainAnswer(aiResult.text || '') };

  // ─── Answers in every visitor language: the facts and the language ─────
  // answerCheck.ts, after everything that rewrites the text: a price, link
  // or code that is in nothing the model was given is written again once,
  // then left out. Nothing here for a turn in today's languages.
  /** Too little of the answer was true to send, and it goes the way of an answer that is none. */
  let nothingConfirmed = false;
  let safeLine = false;
  if (multilingual) {
    const handedOver = actionHandoffExecuted || holderAtStart === 'waiting';
    // "I am connecting you" in a language claims.ts does not read; what the
    // model says it promised and no sentence shows is written again instead.
    const honest = (text: string, control: AiControl) => {
      if (handedOver || !multilingual.beyondRules) return { text, untruePromise: false };
      const kept = withoutPersonPromise(text, locale, pickActionNotDone(locale));
      return { text: kept, untruePromise: kept === text && control.promisesPerson === true && text !== pickActionNotDone(locale) };
    };
    const own = honest(aiResult.text || '', aiControl);
    if (own.text !== aiResult.text) decisionTimeline.push('person_promise_removed');
    aiResult = { ...aiResult, text: own.text };
    let again: { result: typeof aiResult; control: AiControl } | null = null;
    const checked = await checkedAnswer({
      text: aiResult.text || '',
      replyLanguage: aiControl.replyLanguage,
      untruePromise: own.untruePromise,
      locale,
      question,
      sources: [systemPrompt, sent.prompt, ...sent.messages.map((m) => m.content), ...knownPages.filter((u): u is string => !!u)],
      mayRegenerate: generationMeta.whmcs_fallback !== 'regenerated',
      regenerate: async (correction) => {
        const result = await executeAICompletionWithConfig(config, aiConfig, {
          workspaceId,
          prompt: `${sent.prompt}\n\n${correction}`,
          systemPrompt,
          messages: sent.messages,
          maxTokens: 600,
          temperature: 0.2,
          requestId: `${input.runCtx?.runId ?? visitorMessageId}:facts`,
        }, input.runCtx ?? undefined);
        const said = parseAiControl(result.text || '');
        const { text, untruePromise } = honest(plainAnswer(stripUnverifiedClaims(
          parseActionPlan(await withStoreLinks(said.text)).text,
          pickActionNotDone(locale),
          { actionNotDone, handedOver },
        )), said.control);
        again = { result: { ...result, text }, control: said.control };
        return { text, replyLanguage: said.control.replyLanguage, untruePromise };
      },
    });
    const { check } = checked;
    const used = again as { result: typeof aiResult; control: AiControl } | null;
    if (checked.second && used) {
      const { replyLanguage, noConfirmedAnswer, clarifyingQuestion } = used.control;
      aiResult = used.result;
      aiControl = { ...aiControl, replyLanguage, noConfirmedAnswer, clarifyingQuestion };
    }
    if (checked.text === null) {
      // A chat handed over in this turn is told so; it need not ask again.
      safeLine = true;
      nothingConfirmed = !actionHandoffExecuted && (!decision.canAutoReply || settings.handoff_on_low_confidence === true);
      aiControl = { ...aiControl, clarifyingQuestion: false };
    }
    if (check.missing.length) {
      // What the refused answer stated is not remembered either.
      delete memoryPatch.addAttempt;
      delete memoryPatch.addEntities;
    }
    aiResult = { ...aiResult, text: checked.text ?? aiFixedLine(actionHandoffExecuted ? 'handoff' : 'noConfirmed', locale) };
    vnextMeta.answer_check = check;
    if (check.regenerated) decisionTimeline.push('answer_check_regenerated');
    if (check.dropped) decisionTimeline.push(safeLine ? 'answer_check_safe_line' : 'answer_check_sentence_dropped');
  }

  // ─── What the reply shows beside its words (commerce-tools/shopCards.ts) ─
  // A code in an answer of a workspace with coupons is a code nobody gave: the
  // offer's own words go instead, or the line for what has no confirmed answer.
  let codeWithheld = false;
  if (shopTurn.coupons && inventsACode(aiResult.text || '', {
    given: [coupon?.words, toolResultsBlock].join('\n'),
    sources: [systemPrompt, sent.prompt, ...sent.messages.map((m) => m.content)].join('\n'),
    asked: !!coupon,
  })) {
    codeWithheld = true;
    aiResult = { ...aiResult, text: coupon?.words || aiFixedLine('noConfirmed', locale) };
    delete memoryPatch.addAttempt;
    delete memoryPatch.addEntities;
    delete memoryPatch.awaitingUserAction;
    decisionTimeline.push('coupon_code_withheld');
  }
  // Nothing is drawn beside a line that stands for an answer, nor beside a handover.
  const answered = !safeLine && !actionHandoffExecuted && aiResult.text !== pickActionNotDone(locale);
  const found = shopTurn.products && !codeWithheld ? commerceStage.shop : undefined;
  const shop = answered
    ? shopMeta({
        connectionId: found?.connectionId,
        products: found ? [...(pageProduct?.shop?.products ?? []), ...cardsInText(aiResult.text || '', found.products)] : [],
        couponId: coupon?.id,
      })
    : null;

  // ─── Was the reply a clarifying question? (clarification.ts) ──────────
  // The model's own word in its status block decides; without it, the
  // reply's shape. Recorded as the turn's decision type, which the run log
  // and the message metadata carry (delivery stage), so the next turn counts
  // it against max_clarification_attempts (countClarificationAttempts) and
  // the query builder treats the visitor's answer as its follow-up. The
  // assist-first attempt ends by offering the transfer as a question by its
  // own directive, so its shape alone does not count; a turn that handed the
  // conversation over is no clarification at all.
  const clarifyingVerdict = classifyClarifyingReply(aiResult.text || '', aiControl.clarifyingQuestion, {
    shapeFallback: !decisionStage.assistFirstActive,
  });
  if (clarifyingVerdict.clarifying && !actionHandoffExecuted) {
    strategyMeta.strategy_decision_type = strategy.decisionType;
    strategyMeta.clarifying_question_source = clarifyingVerdict.source;
    strategy.decisionType = 'ask_clarifying_question';
    strategyMeta.decision_type = 'ask_clarifying_question';
    decisionTimeline.push(`clarifying_question_${clarifyingVerdict.source}`);
  }

  // ─── vNext — freshness checkpoint #2 (post-generation) ────────────────
  // Before the text is judged: an answer that turns out unusable hands the
  // chat off, and that is as wrong as a stale answer once an operator took it.
  const freshPost = await checkFresh('post_generation');
  if (!freshPost.fresh) {
    decisionTimeline.push(`stale_${freshPost.reason}`);
    const outcome = undeliveredReplyOutcome(freshPost.reason, {
      modelHandedOff: actionHandoffExecuted, canAutoReply: decision.canAutoReply,
    });
    const runId = await logRun(config, {
      workspaceId, conversationId, visitorMessageId,
      ...outcome.row, mode: settings.mode,
      inputText: question, outputText: aiResult.text,
      provider: aiResult.provider, model: aiResult.model,
      kbArticleIds: articleIdsOf(sources),
      confidence: strategy.confidence,
      metadata: { ...baseRuntimeMeta(), ...vnextMeta, ...freshnessMeta(freshPost), ...outcome.metadata, locale, language: languageMeta, retrieval: queryMeta },
    });
    return { terminal: { ...outcome.result, runId } };
  }

  // Clarifying questions can legitimately be short / "I'm not sure".
  // Only post-validate when we expected a confident answer.
  const valid = nothingConfirmed
    ? { ok: false as const, reason: 'answer_not_confirmed' }
    : safeLine || strategy.decisionType === 'ask_clarifying_question'
      ? { ok: true as const }
      : postValidateAnswer(aiResult.text || '', {
          groundingMode: strategy.groundingMode as PostValidateContext['groundingMode'],
          escalateOnUncertainty: settings.handoff_when_no_kb_match !== false,
          noConfirmedAnswer: multilingual?.beyondRules === true && aiControl.noConfirmedAnswer === true,
        });
  if (!valid.ok) {
    // The AI itself bailed out. This becomes a handoff ONLY if the durable
    // needs_human transition actually persists — same invariant as
    // runtimeDecisionStage: commit → derive durability → truthful log →
    // ack only if committed → routing only if committed.
    let commit: HandoffCommit | null = null;
    if (decision.canAutoReply) {
      commit = await commitNeedsHuman(config, {
        workspaceId,
        conversationId,
        reason: 'low_confidence',
        settings,
      }).catch(() => ({ ok: false, routingDeferred: false } as HandoffCommit));
      decisionTimeline.push(commit.ok ? 'handoff_state_committed' : 'handoff_state_commit_failed');
    }
    const handoffDurable = !!commit?.ok;
    // The team got the chat since the check above: nothing to hand off.
    const held = commit?.held ? heldReason(commit.held) : null;
    const runId = await logRun(config, {
      workspaceId,
      conversationId,
      visitorMessageId,
      runType: handoffDurable ? 'handoff' : 'auto_reply',
      mode: settings.mode,
      status: handoffDurable ? 'handoff' : held ? 'skipped' : 'failed',
      inputText: question,
      outputText: aiResult.text,
      skipReason: handoffDurable ? valid.reason : held || 'handoff_state_commit_failed',
      provider: aiResult.provider,
      model: aiResult.model,
      promptTokens: aiResult.promptTokens,
      completionTokens: aiResult.completionTokens,
      kbArticleIds: articleIdsOf(sources),
      confidence: strategy.confidence,
      metadata: {
        ...baseRuntimeMeta(), answer_strategy: strategyMeta, locale, language: languageMeta,
        retrieval: queryMeta, generation: generationMeta,
        ...(vnextMeta.answer_check ? { answer_check: vnextMeta.answer_check } : {}),
        handoff_attempt_source: 'post_validation_failed',
        handoff_committed: handoffDurable,
        // Only a committed transition may claim to be the final handoff source.
        ...(handoffDurable
          ? { final_handoff_source: 'post_validation_failed' }
          : { handoff_failure: held || 'handoff_state_commit_failed' }),
      },
    });
    if (held) return { terminal: { ran: false, action: 'skipped', reason: held, runId } };
    if (!handoffDurable) {
      if (commit && !commit.ok) decisionTimeline.push('handoff_ack_suppressed_commit_failed');
      return {
        terminal: {
          ran: false,
          action: commit ? 'failed' : 'no_answer',
          reason: commit ? 'handoff_state_commit_failed' : valid.reason,
          runId,
        },
      };
    }
    const display = deriveAgentDisplay(settings);
    // The owner's line only in the visitor's language (helpers.ts).
    const handoffAckBody = await ownerFallbackLine(config, settings, locale, multilingual?.beyondRules === true)
      || await resolveHandoffAckMessage(
        config, workspaceId, locale,
        availability.state === 'offline',
        pickHandoffAck(locale, display.agentName),
        conversationId,
      );
    const inserted = await insertAiMessage(config, {
      workspaceId,
      conversationId,
      body: handoffAckBody,
      source: 'ai_agent_fallback',
      runId,
      mode: settings.mode,
      handoff: true,
      agentName: display.agentName,
      agentLogoUrl: display.agentLogoUrl,
    });
    if (commit) await routeAfterHandoff(config, { workspaceId, conversationId, commit });
    return { terminal: { ran: true, action: 'handoff', reason: valid.reason, runId, messageId: inserted.id } };
  }

  return { aiResult, actionsMeta, actionHandoffExecuted, aiControl, memoryPatch, vnextMeta, ...(orderCard ? { orderCard } : {}), ...(shop ? { shop } : {}) };
}
