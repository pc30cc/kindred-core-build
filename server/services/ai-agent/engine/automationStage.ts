/**
 * AI Agent engine — automation stage (routing, message triggers, workflow
 * match/execute, pre-retrieval trigger action execution).
 *
 * Mechanically extracted from runInternal() in server/services/ai-agent/engine.ts
 * (Phase 5 engine extraction, Commit C). The body below is byte-identical to
 * the original code for this contiguous region -- only the function
 * boundary (signature, args destructure, and final return statement) is
 * new. No behavior change; this stage has no early/terminal returns in the
 * original code. Only orchestration code moved -- evaluateRoutingRules,
 * evaluateMessageTriggers, evaluateWorkflows, executeMatchedWorkflows, and
 * executeRuntimeActions themselves are untouched.
 *
 * `buildEvalCtx` calls Date.now() fresh on every invocation (both here and
 * later in the answer stage's no-answer hooks) -- preserved exactly by
 * keeping it as a function, never precomputed.
 */
import type { ServerConfig } from '../../../config.js';
import {
  evaluateRoutingRules, evaluateRoutingRulesForTriggerTypes, buildRoutingMetadata,
  PRE_STRATEGY_ROUTING_TRIGGER_TYPES,
} from '../runtime/routingRuntime.js';
import { evaluateMessageTriggers, type TriggerEvaluationResult } from '../runtime/triggerRuntime.js';
import { evaluateWorkflows, buildWorkflowMetadata, triggerMatchesEvent } from '../runtime/workflowRuntime.js';
import { executeRuntimeActions } from '../runtime/actionExecutor.js';
import { automationTexts } from '../runtime/automationTexts.js';
import { executeMatchedWorkflows, buildExecutedWorkflowMetadata } from '../runtime/workflowExecutor.js';
import type { RuntimeAction, RuntimeEvaluationContext } from '../runtime/types.js';
import { isFirstVisitorTurn, readVisitorContactEmail } from '../conversationState.js';
import { stoodDownMessages } from '../coalescing.js';
import { applySafeRoutingSideEffects } from './helpers.js';
import { textForRules } from '../messageLanguage.js';
import type { MaybeRunInput } from './types.js';
import type { PreflightResult } from './preflightStage.js';
import type { ContextStageResult } from './contextStage.js';

export interface AutomationStageResult {
  routingResult: ReturnType<typeof evaluateRoutingRules> | null;
  routingMeta: ContextStageResult['routingMeta'];
  triggerMeta: ContextStageResult['triggerMeta'];
  workflowMeta: ContextStageResult['workflowMeta'];
  buildEvalCtx: (extra?: Pick<RuntimeEvaluationContext, 'answerStrategy'>) => RuntimeEvaluationContext;
  workflowStopAi: boolean;
  workflowHandoffExecuted: boolean;
  workflowMessageId: string | null;
  stoppedByTrigger: boolean;
  triggerMessageId: string | null;
  triggerForcesHandoff: boolean;
}

export async function runAutomationStage(
  config: ServerConfig,
  input: MaybeRunInput,
  pre: PreflightResult,
  ctxStage: ContextStageResult,
): Promise<AutomationStageResult> {
  const { workspaceId, conversationId, visitorMessageId } = input;
  const question = (input.question || '').trim();
  const { settings, runtimeCfg, decisionTimeline } = pre;
  const { locale, inputLanguage, detectedTopicsMeta, humanRequest, state, availability, multilingual } = ctxStage;
  // What the rules read (routingRuntime.ts), and whether the context stage
  // found a request for a person that these words alone may not show.
  const said = {
    visitorText: textForRules(question, multilingual),
    ...(multilingual ? { askedForPerson: humanRequest.explicit, languageRead: true } : {}),
  };
  let { routingMeta, triggerMeta, workflowMeta } = ctxStage;

  // ─── C2A — evaluate routing rules ────────────────────────────────────
  // Pure evaluation. Side-effects (handoff, mark_priority) executed below.
  let routingResult: ReturnType<typeof evaluateRoutingRules> | null = null;
  if (runtimeCfg?.routingRules?.length) {
    try {
      const topTopic = detectedTopicsMeta?.topTopic
        ? { slug: detectedTopicsMeta.topTopic.slug, name: detectedTopicsMeta.topTopic.name }
        : null;
      routingResult = evaluateRoutingRulesForTriggerTypes({
        workspaceId,
        conversationId,
        visitorMessageId,
        ...said,
        inputLanguage,
        responseLanguage: locale,
        topTopic,
        detectedTopics: detectedTopicsMeta?.detectedTopics || [],
        settings,
        runtimeConfig: runtimeCfg,
        conversationState: state,
        // Already computed in contextStage — zero new DB IO (Follow-up 9C).
        availabilityReason: availability?.reason ?? null,
        now: Date.now(),
      }, PRE_STRATEGY_ROUTING_TRIGGER_TYPES);
      routingMeta = buildRoutingMetadata(routingResult, 'pre_strategy');
      decisionTimeline.push('routing_evaluated');
      // Follow-up 9E.2 — mark_priority must execute whenever PRE routing
      // evaluation matches it, independent of whether the message later
      // answers, retrieves, or hands off. Previously this only ran inside
      // runtimeDecisionStage's HANDOFF branch, so a matched-but-classified-
      // executed mark_priority action silently never wrote to the DB on the
      // normal (non-handoff) path — see runtimeDecisionStage.ts for the
      // corresponding removal.
      await applySafeRoutingSideEffects(config, workspaceId, conversationId, routingResult).catch(() => {});
    } catch (err: unknown) {
      console.warn('[ai-agent.runtime.routing] evaluation failed:', (err as Error)?.message || err);
    }
  }

  // ─── C2B — message triggers + workflow planned (pre-retrieval) ──────
  // The contact is read only when a condition of the owner asks for its e-mail.
  const conditions = JSON.stringify([
    (runtimeCfg?.messageTriggers || []).filter((t) => t.enabled).map((t) => t.conditions_json),
    (runtimeCfg?.workflows || []).filter((w) => w.enabled && w.status === 'active').map((w) => [w.trigger_json, w.steps_json]),
  ]);
  const prechat = /"(?:visitor_email_exists|has_email)"/.test(conditions)
    ? await readVisitorContactEmail(config, { workspaceId, conversationId }).catch(() => null)
    : null;
  const texts = await automationTexts(config, workspaceId, runtimeCfg, locale);
  // Build a shared evaluation context once.
  const buildEvalCtx = (extra?: Pick<RuntimeEvaluationContext, 'answerStrategy'>): RuntimeEvaluationContext => ({
    workspaceId,
    conversationId,
    visitorMessageId,
    ...said,
    inputLanguage,
    responseLanguage: locale,
    topTopic: detectedTopicsMeta?.topTopic
      ? { slug: detectedTopicsMeta.topTopic.slug, name: detectedTopicsMeta.topTopic.name }
      : null,
    detectedTopics: detectedTopicsMeta?.detectedTopics || [],
    settings,
    runtimeConfig: runtimeCfg,
    conversationState: state,
    currentPageUrl: pre.pageContext?.currentPageUrl ?? null,
    prechat,
    texts,
    answerStrategy: extra?.answerStrategy ?? null,
    now: Date.now(),
  });

  let triggerResult: TriggerEvaluationResult | null = null;
  // Pass D — aggregated execution state across all workflow events fired pre-retrieval.
  let workflowStopAi = false;
  let workflowHandoffExecuted = false;
  let workflowMessageId: string | null = null;
  if (runtimeCfg) {
    try {
      // P0-8 — "first visitor message" must be measured on VISITOR turns.
      // `aiRepliesCountInConversation === 0` stayed true for every turn of a
      // conversation the AI never answered, so first-message triggers and
      // workflows (including handoff ones) could re-fire on message #2, #3…
      // The current visitor message is already persisted, so 1 means first;
      // with more, the earlier ones may have had no turn (isFirstVisitorTurn),
      // which is read only for an automation that waits for it.
      const visitorTurns = state.visitorMessagesCountInConversation;
      const firstMessageAwaited = runtimeCfg.messageTriggers?.some((t) => t.enabled && t.event_type === 'visitor_first_message')
        || runtimeCfg.workflows?.some((w) => w.enabled && w.status === 'active' && triggerMatchesEvent(w, 'visitor_first_message'));
      const isFirstVisitorMessage = visitorTurns > 1
        ? !!firstMessageAwaited && await isFirstVisitorTurn(config, {
            conversationId, visitorMessageId, stoodDown: stoodDownMessages(conversationId),
          })
        : visitorTurns === 1 || state.aiRepliesCountInConversation === 0;
      const triggerEvents: Array<'visitor_first_message' | 'topic_detected' | 'human_requested'> = [];
      if (isFirstVisitorMessage) triggerEvents.push('visitor_first_message');
      if (detectedTopicsMeta?.topTopic) triggerEvents.push('topic_detected');
      // P0-9 — only a proven explicit request fires `human_requested`
      // automations; topic evidence alone must not trigger a handoff rule.
      if (humanRequest.explicit) triggerEvents.push('human_requested');

      const aggExec: RuntimeAction[] = [];
      const aggPlan: RuntimeAction[] = [];
      const aggSkip: RuntimeAction[] = [];
      const matchedAll: Array<{ id: string; name: string }> = [];
      for (const ev of triggerEvents) {
        const r = evaluateMessageTriggers(buildEvalCtx(), ev);
        if (!r.matchedTriggerIds.length) continue;
        matchedAll.push(...r.matchedTriggerIds.map((id, i) => ({ id, name: r.matchedTriggerNames[i] || id })));
        aggExec.push(...r.executed);
        aggPlan.push(...r.planned);
        aggSkip.push(...r.skipped);
      }

      // Pass D — workflow MATCH + EXECUTE for the firing events.
      // Always considered (not gated by trigger matches).
      const wfEvents: Array<'visitor_first_message' | 'topic_detected' | 'human_requested'> = [];
      if (isFirstVisitorMessage) wfEvents.push('visitor_first_message');
      if (detectedTopicsMeta?.topTopic) wfEvents.push('topic_detected');
      if (humanRequest.explicit) wfEvents.push('human_requested');
      for (const ev of wfEvents) {
        const w = evaluateWorkflows(buildEvalCtx(), ev);
        if (!w.matchedWorkflowIds.length) continue;
        decisionTimeline.push('workflow_matched');
        const planMeta = buildWorkflowMetadata(w);
        // Execute safe steps.
        const exec = await executeMatchedWorkflows(
          {
            config, workspaceId, conversationId,
            responseLanguage: locale, inputLanguage,
            settings, runId: null,
          },
          w,
          buildEvalCtx(),
        );
        const execMeta = buildExecutedWorkflowMetadata(exec);
        workflowMeta = {
          matchedWorkflowIds: [...workflowMeta.matchedWorkflowIds, ...planMeta.matchedWorkflowIds],
          matchedWorkflowNames: [...workflowMeta.matchedWorkflowNames, ...planMeta.matchedWorkflowNames],
          executedActions: [...(workflowMeta.executedActions || []), ...execMeta.executedActions],
          blockedActions: [...(workflowMeta.blockedActions || []), ...execMeta.blockedActions],
          plannedActions: [
            ...workflowMeta.plannedActions,
            ...execMeta.plannedActions,
            // Surface the classifier's planned/blocked steps from match step too,
            // de-duplicated naturally because the executor already returned them.
          ],
          skippedActions: [...workflowMeta.skippedActions, ...execMeta.skippedActions, ...planMeta.skippedActions],
          runtimeExecutionEnabled: true,
          safeExecutionOnly: true,
        };
        if (execMeta.executedActions.length) decisionTimeline.push('workflow_step_executed');
        if (execMeta.plannedActions.length) decisionTimeline.push('workflow_step_planned');
        if (execMeta.blockedActions.length) decisionTimeline.push('workflow_step_blocked');
        if (exec.handoffExecuted) {
          workflowHandoffExecuted = true;
          decisionTimeline.push('workflow_handoff_executed');
        }
        if (exec.stopAi) {
          workflowStopAi = true;
          decisionTimeline.push('workflow_stopped_ai');
        }
        if (exec.insertedMessageIds.length && !workflowMessageId) {
          workflowMessageId = exec.insertedMessageIds[0];
        }
      }
      if (matchedAll.length) {
        triggerMeta = {
          matched: matchedAll,
          executed: aggExec.map((a) => ({ id: a.sourceId, name: a.sourceName, action_type: a.type === 'reply_template' ? 'send_message' : a.type, messageId: a.payload?.messageId || null })),
          planned: aggPlan.map((a) => ({ id: a.sourceId, name: a.sourceName, action_type: a.type, reason: a.skippedReason || a.reason || null })),
          skipped: aggSkip.map((a) => ({ id: a.sourceId, name: a.sourceName, reason: a.skippedReason || a.reason || null })),
        };
        decisionTimeline.push('trigger_evaluated');
        // Build a synthetic combined result for downstream execution.
        triggerResult = {
          actions: [...aggExec, ...aggPlan, ...aggSkip],
          matchedTriggerIds: matchedAll.map((m) => m.id),
          matchedTriggerNames: matchedAll.map((m) => m.name),
          executed: aggExec, planned: aggPlan, skipped: aggSkip,
        };
      }
    } catch (err: unknown) {
      console.warn('[ai-agent.runtime.trigger] evaluation failed:', (err as Error)?.message || err);
    }
  }

  // Execute safe trigger actions BEFORE retrieval. send_message with
  // continue_ai=false short-circuits the entire AI flow for this message.
  let stoppedByTrigger = false;
  let triggerMessageId: string | null = null;
  let triggerForcesHandoff = false;
  if (triggerResult && triggerResult.executed.length) {
    const exec = await executeRuntimeActions({
      config, workspaceId, conversationId,
      responseLanguage: locale, settings, runId: null,
    }, triggerResult.executed);
    // Not run after all: a person holds the chat (actionExecutor.ts).
    const stoodBack = triggerResult.executed.filter((a) => !a.executed);
    if (stoodBack.length) {
      const ids = new Set(stoodBack.map((a) => a.sourceId));
      triggerMeta = {
        ...triggerMeta,
        executed: triggerMeta.executed.filter((e) => !ids.has(e.id)),
        skipped: [...triggerMeta.skipped, ...stoodBack.map((a) => ({ id: a.sourceId, name: a.sourceName, reason: a.skippedReason || null }))],
      };
      decisionTimeline.push('trigger_skipped_chat_held');
    }
    if (exec.insertedMessageIds.length) {
      triggerMessageId = exec.insertedMessageIds[0];
      decisionTimeline.push('trigger_message_sent');
      // Refresh trigger executed messageIds in metadata.
      triggerMeta = {
        ...triggerMeta,
        executed: triggerMeta.executed.map((e, i) => ({ ...e, messageId: exec.insertedMessageIds[i] || e.messageId })),
      };
    }
    if (exec.handoffExecuted) {
      triggerForcesHandoff = true;
      decisionTimeline.push('trigger_handoff_executed');
    }
    // continue_ai=false on any send_message stops further AI work.
    const blockingSend = triggerResult.executed.find(
      (a) => a.executed && a.type === 'reply_template' && a.payload?.continue_ai !== true,
    );
    if (blockingSend) {
      stoppedByTrigger = true;
      decisionTimeline.push('stopped_after_trigger_message');
    }
  }

  return {
    routingResult, routingMeta, triggerMeta, workflowMeta, buildEvalCtx,
    workflowStopAi, workflowHandoffExecuted, workflowMessageId,
    stoppedByTrigger, triggerMessageId, triggerForcesHandoff,
  };
}
