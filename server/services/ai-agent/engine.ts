/**
 * AI Agent — conversation engine entry point.
 *
 * Phase 3 — Runtime Pro:
 *   - off / disabled    → no-op
 *   - suggest_only      → operator-facing suggestion (Phase 2 behaviour)
 *   - auto_reply_when_offline       → AI replies only when operators offline
 *   - auto_reply_until_human_joins  → AI replies until a human agent posts
 *   - auto_reply_always             → AI replies subject to safety caps
 *
 * Hard rules (do not relax):
 *   - never throws; widget /message must never break
 *   - answer_only_from_kb → no LLM call without a Q&A/KB match
 *   - human_request keyword → handoff, no LLM call
 *   - per-conversation cap, per-hour cap, pending handoff all enforced
 *   - a turn that may not open its Run (no AI credit, no priced provider)
 *     hands the visitor to the team: never silence
 *   - a chat a person holds is theirs (conversationHold.ts)
 *
 * Phase 5 — staged extraction. runInternal() used to be a single ~1270-line
 * function; its exact original logic now lives, byte-for-byte unchanged,
 * across the 8 stage modules under ./engine/ (preflight → context →
 * automation → runtimeDecision → retrieval → answer → generation →
 * delivery). This function is just the orchestrator: it calls each stage in
 * the same order the original code ran in, and returns early the moment a
 * stage produces a terminal MaybeRunResult (mirroring the original's early
 * `return` statements exactly). No behavior change.
 */
import { randomUUID } from 'node:crypto';
import type { ServerConfig } from '../../config.js';
import type { RetrievedSource } from './retrieval.js';
import type { MaybeRunInput, MaybeRunResult } from './engine/types.js';
import { runPreflightStage, type PreflightResult } from './engine/preflightStage.js';
import { runContextStage } from './engine/contextStage.js';
import { runAutomationStage } from './engine/automationStage.js';
import { runRuntimeDecisionStage } from './engine/runtimeDecisionStage.js';
import { runRetrievalStage } from './engine/retrievalStage.js';
import { runAnswerStage, sendOffTopicDecline } from './engine/answerStage.js';
import { runGenerationStage } from './engine/generationStage.js';
import { runDeliveryStage } from './engine/deliveryStage.js';
import { logRun, type LogRunInput } from './logs.js';
import { heldReason } from './conversationHold.js';
import { checkGenerationFreshness } from './freshness.js';
import { detectLimitErrorReason, runLimitHandoff, type LimitReason } from './limitHandoff.js';
import { redactSecrets } from '../../lib/redactSecrets.js';
import { resolveAIConfig } from '../ai/index.js';
import { routeEntriesOf } from '../ai/routing.js';
import {
  beginAiRunGuarded,
  settleAiRun,
  failAiRun,
  type AiRunContext,
} from '../ai-billing/runContext.js';
import { AiBillingError } from '../ai-billing/errors.js';
import { coalesceVisitorBurst, noteVisitorMessage } from './coalescing.js';

export type { MaybeRunInput, MaybeRunResult } from './engine/types.js';

/**
 * vNext §22 — one in-flight generation per conversation, per process.
 * Two visitor messages arriving back-to-back used to start two independent
 * engine runs on the same conversation, which produced duplicated or
 * contradictory replies. The second caller now waits for the first to
 * settle, then re-evaluates freshness (and usually skips).
 */
const inFlightByConversation = new Map<string, Promise<unknown>>();

/** A file sent without a word asks nothing, so it never stands in for the question before it. */
const asksSomething = (input: MaybeRunInput): boolean => !!input.visitorMessageId && !!(input.question || '').trim();

export async function maybeRunAiAssistantAfterVisitorMessage(
  config: ServerConfig,
  input: MaybeRunInput,
): Promise<MaybeRunResult> {
  const convId = input.conversationId || '';
  if (convId) {
    // Register the message BEFORE any awaiting, so a burst partner that is
    // already sleeping in its debounce window sees it and stands down.
    if (asksSomething(input)) noteVisitorMessage(convId, input.visitorMessageId!, input.menuTap);
    const prior = inFlightByConversation.get(convId);
    if (prior) await prior.catch(() => {});
  }
  const run = runGuarded(config, input);
  if (convId) {
    inFlightByConversation.set(convId, run);
    void run.finally(() => {
      if (inFlightByConversation.get(convId) === run) inFlightByConversation.delete(convId);
    });
  }
  return run;
}

/** Whether this process is composing an AI answer in the conversation right now. */
export function isAiTurnRunning(conversationId: string): boolean {
  return inFlightByConversation.has(conversationId);
}

async function runGuarded(
  config: ServerConfig,
  input: MaybeRunInput,
): Promise<MaybeRunResult> {
  try {
    // vNext §20-24 — burst coalescing. Visitors often send one thought as
    // three short messages; answering the first fragment reads as a bot.
    // An operator-forced turn is not a burst fragment: the operator already
    // decided this is the moment to answer, so no debounce is applied.
    if (input.conversationId && asksSomething(input) && !input.operatorReplyNow) {
      const burst = await coalesceVisitorBurst({
        conversationId: input.conversationId,
        visitorMessageId: input.visitorMessageId!,
        menuTap: input.menuTap,
      });
      if (!burst.proceed) {
        return { ran: false, action: 'skipped', reason: 'superseded_by_newer_message' };
      }
    }

    return await runInternal(config, input);
  } catch (caught: unknown) {
    const err = caught as { message?: string } | null;
    console.warn('[ai-agent] engine failed:', err?.message || caught);
    // Persist the failure so a silent AI (no reply, no run row) is always
    // diagnosable from ai_agent_runs instead of only from server stdout.
    try {
      await logRun(config, {
        workspaceId: input.workspaceId,
        conversationId: input.conversationId || null,
        runType: 'auto_reply',
        mode: 'unknown',
        status: 'failed',
        inputText: input.question || null,
        outputText: null,
        metadata: { error: String(err?.message || caught), stack: String((caught as { stack?: string } | null)?.stack || '').slice(0, 2000) },
      });
    } catch { /* logging must never mask the original failure */ }
    // A code, as every other reason (runReason.ts): the message is in the run.
    return { ran: false, action: 'failed', reason: detectLimitErrorReason(caught) ?? (caught instanceof AiBillingError ? 'no_ai_provider' : 'engine_error') };
  }
}

async function runInternal(
  config: ServerConfig,
  input: MaybeRunInput,
): Promise<MaybeRunResult> {
  const pre = await runPreflightStage(config, input);
  if ('terminal' in pre) return pre.terminal;

  // AI BILLING — business-operation boundary.
  // One visitor turn (or one operator-forced turn) = ONE Run. It is opened
  // here, BEFORE the first billable AI operation (retrieval embeddings), and
  // carried through retrieval, generation, retries and fallbacks so no
  // component of the turn is billed outside this Run.
  let runCtx: AiRunContext | null;
  try {
    runCtx = await openTurnRun(config, input);
  } catch (err: unknown) {
    // "AI reply now" tells the operator who pressed it.
    if (input.operatorReplyNow) throw err;
    return runTurnWithoutAi(config, input, pre, err);
  }
  if (runCtx) input.runCtx = runCtx;

  try {
    const result = await runStages(config, input, pre);
    if (runCtx) await closeTurnRun(config, runCtx, null);
    return result;
  } catch (err: unknown) {
    if (runCtx) await closeTurnRun(config, runCtx, String((err as { message?: string } | null)?.message || 'engine_error'));
    throw err;
  }
}

async function openTurnRun(
  config: ServerConfig,
  input: MaybeRunInput,
): Promise<AiRunContext | null> {
  // ENFORCED billing prices the reservation from the provider/model this turn
  // will actually use, so the estimate must carry them. Resolving the config
  // here is a cheap DB read (the generation stage resolves the same config).
  let estimateProvider: string | undefined;
  let estimateModel: string | undefined;
  // The route's fallbacks: under ENFORCED the first PRICED model sizes the
  // reservation, so an unpriced head does not refuse a turn a fallback can take.
  let estimateCandidates: Array<{ provider: string; model: string }> = [];
  try {
    const aiConfig = await resolveAIConfig(config, input.workspaceId);
    if (aiConfig) {
      estimateProvider = aiConfig.provider;
      estimateModel = aiConfig.model;
      estimateCandidates = routeEntriesOf(aiConfig)
        .slice(1)
        .map((e) => ({ provider: e.provider, model: e.model }));
    }
  } catch {
    /* fall through: billing decides how to treat a missing estimate */
  }

  // Each press of "AI reply now" is a new answer, so a new billable operation;
  // only a retry of the same press carries the same id.
  const forcedRequest = input.operatorReplyNow ? input.operatorRequestId || randomUUID() : null;

  try {
    return await beginAiRunGuarded(config, {
      workspaceId: input.workspaceId,
      // Stable business identity: the visitor message (or the operator's
      // request on that message). A retry of the same turn resumes the same Run.
      operationKey: input.operatorReplyNow
        ? `agent_turn_forced:${input.conversationId}:${input.visitorMessageId}:${forcedRequest}`
        : `agent_turn:${input.conversationId}:${input.visitorMessageId}`,
      payload: {
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
        visitorMessageId: input.visitorMessageId,
        question: input.question,
        locale: input.locale ?? null,
        operatorReplyNow: !!input.operatorReplyNow,
        ...(forcedRequest ? { operatorRequest: forcedRequest } : {}),
      },
      entryPoint: input.operatorReplyNow ? 'agent_reply_now' : 'agent_turn',
      channel: 'widget',
      conversationId: input.conversationId || null,
      estimate: {
        promptChars: (input.question || '').length,
        provider: estimateProvider,
        model: estimateModel,
        ...(estimateCandidates.length > 0 ? { candidates: estimateCandidates } : {}),
      },
    });

  } catch (err) {
    // beginAiRunGuarded already applied the mode policy: whatever reaches here
    // (ENFORCED failure, allowance exhausted, idempotency conflict) must stop
    // the turn instead of running unbilled provider work.
    if (err instanceof AiBillingError && err.code === 'idempotency_conflict') {
      console.warn('[ai-billing] duplicate agent turn rejected:', err.message);
      return null;
    }
    throw err;
  }
}

async function closeTurnRun(
  config: ServerConfig,
  ctx: AiRunContext,
  failure: string | null,
): Promise<void> {
  try {
    if (failure) await failAiRun(config, ctx, failure);
    else if (ctx.stepSeq > 0) await settleAiRun(config, ctx);
    else await failAiRun(config, ctx, 'no_billable_usage');
  } catch (err) {
    // The recovery worker settles/releases anything left behind.
    console.warn('[ai-billing] run not closed:', (err as { message?: string } | null)?.message);
  }
}

/** The stages that cost nothing: the state of the chat, the owner's automations, and what this turn should do. */
async function decideTurn(config: ServerConfig, input: MaybeRunInput, pre: PreflightResult) {
  const ctxStage = await runContextStage(config, input, pre);
  const auto = await runAutomationStage(config, input, pre, ctxStage);
  const decisionStage = await runRuntimeDecisionStage(config, input, pre, ctxStage, auto);
  return { ctxStage, auto, decisionStage };
}

/**
 * A turn whose Run was refused: the workspace's AI credit is used up, or no
 * model of its route has a provider and a price. The visitor is never left in
 * silence for it. Everything that needs no AI still runs (the owner's
 * automations, a request for a person, the fixed reply to a declined topic),
 * and a turn that would have answered goes to the team, once
 * (limitHandoff.ts). A suggestion turn has only the operator waiting, so it
 * just records why there is none.
 */
async function runTurnWithoutAi(
  config: ServerConfig,
  input: MaybeRunInput,
  pre: PreflightResult,
  cause: unknown,
): Promise<MaybeRunResult> {
  const reason: LimitReason = detectLimitErrorReason(cause) ?? 'no_ai_provider';
  const message = (cause as { message?: string } | null)?.message || reason;
  console.warn('[ai-agent] turn refused before any AI work:', message);

  const { ctxStage, auto, decisionStage } = await decideTurn(config, input, pre);
  if ('terminal' in decisionStage) return decisionStage.terminal;

  const { workspaceId, conversationId, visitorMessageId } = input;
  const { settings } = pre;
  const { state, locale, languageMeta } = ctxStage;
  const question = (input.question || '').trim();
  const automations = { message_triggers: auto.triggerMeta, workflows: auto.workflowMeta };
  const log = (row: Pick<LogRunInput, 'runType' | 'status' | 'skipReason'>) => logRun(config, {
    workspaceId, conversationId, visitorMessageId,
    mode: settings.mode,
    inputText: question,
    errorMessage: message,
    metadata: { language: languageMeta, locale, ...automations, decision_timeline: pre.decisionTimeline },
    ...row,
  });

  if (!decisionStage.decision.canAutoReply) {
    const runId = await log({ runType: 'suggestion', status: 'failed', skipReason: reason });
    return { ran: false, action: 'failed', reason, runId };
  }

  if (ctxStage.topTopicAction === 'decline') {
    const declined = await sendOffTopicDecline(config, input, pre, ctxStage, {
      reason: 'topic_decline',
      metadata: {
        topics: ctxStage.detectedTopicsMeta,
        ...automations,
        decision_timeline: pre.decisionTimeline,
      },
    });
    return declined.terminal;
  }

  const fresh = await checkGenerationFreshness(config, {
    workspaceId, conversationId, visitorMessageId,
    checkpoint: 'pre_generation', settings, assignedTo: state?.assignedTo,
  });
  if (!fresh.fresh) {
    const stale = `stale_${fresh.reason || 'superseded'}`;
    const runId = await log({ runType: 'auto_reply', status: 'skipped', skipReason: stale });
    return { ran: false, action: 'skipped', reason: stale, runId };
  }

  const handoff = await runLimitHandoff(config, {
    workspaceId, conversationId, visitorMessageId, question, locale, reason, settings,
    extraMetadata: { language: languageMeta, ...automations, run_refused: true, original_error: redactSecrets(message) },
  });
  if (handoff.held === 'person') {
    return { ran: false, action: 'skipped', reason: heldReason(handoff.held), runId: handoff.runId };
  }
  return handoff.committed
    ? { ran: true, action: 'handoff', reason, runId: handoff.runId, messageId: handoff.messageId }
    : { ran: true, action: 'failed', reason: 'handoff_state_commit_failed', runId: handoff.runId };
}

async function runStages(
  config: ServerConfig,
  input: MaybeRunInput,
  pre: PreflightResult,
): Promise<MaybeRunResult> {
  const { ctxStage, auto, decisionStage } = await decideTurn(config, input, pre);
  if ('terminal' in decisionStage) return decisionStage.terminal;

  const retrieval = await runRetrievalStage(config, input, pre, ctxStage);

  const answer = await runAnswerStage(config, input, pre, ctxStage, auto, decisionStage, retrieval);
  if ('terminal' in answer) return answer.terminal;

  const generation = await runGenerationStage(config, input, pre, ctxStage, auto, decisionStage, retrieval, answer);
  if ('terminal' in generation) return generation.terminal;

  return runDeliveryStage(config, input, pre, ctxStage, auto, decisionStage, retrieval, answer, generation);
}

// Suppress unused-var warning for _RetrievedSource if added later
export type { RetrievedSource };
