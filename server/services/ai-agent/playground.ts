/**
 * AI Agent — Playground engine.
 *
 * The knowledge, the strategy (previewTurn.ts) and the prompt
 * (promptInputs.ts) of an answer to a visitor, but with run_type='playground' and NO message insertion into any
 * conversation. Safe to call from the operator UI.
 */
import type { ServerConfig } from '../../config.js';
import { executeAICompletionWithConfig, resolveAIConfig } from '../ai/index.js';
import type { AIConfig } from '../../../shared/ai/types.js';
import { getOrCreateSettings } from './settings.js';
import { buildSystemPrompt, buildUserPrompt } from './prompt.js';
import { postValidateAnswer } from './policy.js';
import {
  decidePreview, loadPreviewSources, previewSourceRows,
  type PreviewAction, type PreviewSourceRow,
} from './previewTurn.js';
import { loadPromptInputs } from './promptInputs.js';
import { resolveClarificationPolicy } from './clarification.js';
import { detectLimitErrorReason } from './limitHandoff.js';
import { logRun } from './logs.js';
import { articleIdsOf, namedSources } from './runSources.js';
import { ownerFallbackMessage } from './engine/helpers.js';
import { pickTemplate } from './runtime/templates.js';
import { plainAnswer } from './plainAnswer.js';
import { firstMessageReplyLocale } from './replyLanguage.js';

export interface PlaygroundInput {
  workspaceId: string;
  question: string;
  /** Not given: the language a visitor who asks this would be answered in. */
  locale?: string;
  guidanceOverride?: 'conservative' | 'balanced' | 'creative';
  /**
   * A model to test with, already checked against what the workspace may
   * use (services/ai/playgroundModel.ts): pinned, one attempt, on its own
   * provider's key.
   */
  modelConfig?: AIConfig;
}

/** Why no answer was written: the workspace's AI credit is used up, no model is available, or none answered. */
export type PlaygroundBlockedReason = 'no_credits' | 'no_ai_provider' | 'model_failed';

export interface PlaygroundResult {
  action: PreviewAction;
  /** Only with action 'blocked'. */
  blockedReason?: PlaygroundBlockedReason;
  answer: string | null;
  retrievedArticles: PreviewSourceRow[];
  confidence: number;
  provider: string | null;
  model: string | null;
  creditsUsed: number;
  runId: string | null;
  fallbackMessage: string;
  debug: Record<string, unknown>;
}

export async function runPlayground(
  config: ServerConfig,
  input: PlaygroundInput,
): Promise<PlaygroundResult> {
  const settings = await getOrCreateSettings(config, input.workspaceId);
  const locale = input.locale || await firstMessageReplyLocale(config, input.workspaceId, settings, input.question);
  const effectiveSettings = input.guidanceOverride
    ? { ...settings, answer_guidance: input.guidanceOverride }
    : settings;

  const aiConfig = input.modelConfig ?? (await resolveAIConfig(config, input.workspaceId));
  const { promptOptions, topicMatched } = await loadPromptInputs(config, {
    workspaceId: input.workspaceId, settings: effectiveSettings, message: input.question, locale,
  });
  const { sources, hybridUsed } = await loadPreviewSources(config, {
    workspaceId: input.workspaceId,
    question: input.question,
    locale,
  });

  const { strategy, ...decision } = decidePreview({
    settings: effectiveSettings,
    question: input.question,
    sources,
    hybridUsed,
    topicMatched,
  });

  // The hand-over line as a visitor of this language gets it (answerStage.ts):
  // the owner's own where they read its language, else the built-in one.
  const fallbackMessage = ownerFallbackMessage(settings.fallback_message, locale)
    || pickTemplate('no_answer_handoff', locale);

  const retrievedSummary = previewSourceRows(sources);
  const kbArticleIds = articleIdsOf(sources);
  const retrieval = { selected_sources: namedSources(sources) };

  // Branches that don't need an LLM call
  if (decision.action !== 'answer') {
    const runId = await logRun(config, {
      workspaceId: input.workspaceId,
      runType: 'playground',
      mode: settings.mode,
      status: decision.action === 'handoff' ? 'handoff' : 'no_answer',
      inputText: input.question,
      outputText: null,
      skipReason: decision.reason,
      provider: aiConfig?.provider ?? null,
      model: aiConfig?.model || null,
      kbArticleIds,
      confidence: decision.confidence,
      metadata: { decision, retrieval },
    });
    return {
      action: decision.action,
      answer: null,
      retrievedArticles: retrievedSummary,
      confidence: decision.confidence,
      provider: aiConfig?.provider ?? null,
      model: aiConfig?.model || null,
      creditsUsed: 0,
      runId,
      fallbackMessage,
      debug: { decision, locale },
    };
  }

  if (!aiConfig) {
    const runId = await logRun(config, {
      workspaceId: input.workspaceId,
      runType: 'playground',
      mode: settings.mode,
      status: 'failed',
      inputText: input.question,
      errorMessage: 'no_ai_provider_configured',
      kbArticleIds,
      confidence: decision.confidence,
      metadata: { retrieval },
    });
    return {
      action: 'blocked',
      blockedReason: 'no_ai_provider',
      answer: null,
      retrievedArticles: retrievedSummary,
      confidence: decision.confidence,
      provider: null,
      model: null,
      creditsUsed: 0,
      runId,
      fallbackMessage,
      debug: { reason: 'no_ai_provider_configured' },
    };
  }

  const systemPrompt = buildSystemPrompt(effectiveSettings, locale, promptOptions);
  const userPrompt = buildUserPrompt(input.question, sources, strategy, {
    conflictDetected: strategy.conflictDetected,
    clarifyingQuestionAllowed: resolveClarificationPolicy(effectiveSettings, 0).canAskNow,
  });

  try {
    const result = await executeAICompletionWithConfig(config, aiConfig, {
      workspaceId: input.workspaceId,
      prompt: userPrompt,
      systemPrompt,
      maxTokens: 600,
      temperature: effectiveSettings.answer_guidance === 'creative' ? 0.6 : effectiveSettings.answer_guidance === 'balanced' ? 0.4 : 0.2,
      billing: { entryPoint: 'agent_playground' },
    });

    const answer = plainAnswer(result.text || '');
    const valid = postValidateAnswer(answer, {
      groundingMode: strategy.groundingMode,
      escalateOnUncertainty: settings.handoff_when_no_kb_match !== false,
    });
    if (!valid.ok) {
      const runId = await logRun(config, {
        workspaceId: input.workspaceId,
        runType: 'playground',
        mode: settings.mode,
        status: 'handoff',
        inputText: input.question,
        outputText: answer,
        skipReason: valid.reason,
        provider: result.provider,
        model: result.model,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        kbArticleIds,
        confidence: decision.confidence,
        metadata: { retrieval },
      });
      return {
        action: 'handoff',
        answer: null,
        retrievedArticles: retrievedSummary,
        confidence: decision.confidence,
        provider: result.provider,
        model: result.model,
        creditsUsed: 0,
        runId,
        fallbackMessage,
        debug: { decision, postValidate: valid },
      };
    }

    const runId = await logRun(config, {
      workspaceId: input.workspaceId,
      runType: 'playground',
      mode: settings.mode,
      status: 'replied',
      inputText: input.question,
      outputText: answer,
      provider: result.provider,
      model: result.model,
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
      kbArticleIds,
      confidence: decision.confidence,
      metadata: { latencyMs: result.latencyMs, retrieval },
    });

    return {
      action: 'answer',
      answer,
      retrievedArticles: retrievedSummary,
      confidence: decision.confidence,
      provider: result.provider,
      model: result.model,
      creditsUsed: 0,
      runId,
      fallbackMessage,
      debug: { decision, latencyMs: result.latencyMs },
    };
  } catch (err: unknown) {
    const message = err instanceof Error && err.message ? err.message : 'ai_call_failed';
    const runId = await logRun(config, {
      workspaceId: input.workspaceId,
      runType: 'playground',
      mode: settings.mode,
      status: 'failed',
      inputText: input.question,
      errorMessage: message,
      provider: aiConfig.provider,
      model: aiConfig.model,
      kbArticleIds,
      confidence: decision.confidence,
      metadata: { retrieval },
    });
    return {
      action: 'blocked',
      blockedReason: detectLimitErrorReason(err) === 'no_credits' ? 'no_credits' : 'model_failed',
      answer: null,
      retrievedArticles: retrievedSummary,
      confidence: decision.confidence,
      provider: aiConfig.provider,
      model: aiConfig.model,
      creditsUsed: 0,
      runId,
      fallbackMessage,
      debug: { error: message },
    };
  }
}
