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
import { getOrCreateSettings, type AgentSettings } from './settings.js';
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
import { ownerFallbackLine } from './engine/helpers.js';
import { pickTemplate } from './runtime/templates.js';
import { plainAnswer } from './plainAnswer.js';
import { firstMessageReplyLocale } from './replyLanguage.js';
import { checkedAnswer, type AnswerCheckReport } from './answerCheck.js';
import { messageLanguage, openTestRun, type TestRun } from './messageLanguage.js';
import { aiFixedLine } from './fixedLines.js';
import { buildAiControlContract, parseAiControl } from './aiControl.js';
import type { MultilingualTurn } from './answerLanguages.js';
import { NOT_UNDERSTOOD, type TurnUnderstanding } from '../../../shared/answerLanguage.js';

export interface PlaygroundInput {
  workspaceId: string;
  question: string;
  /**
   * Not given: the language a visitor who asks this would be answered in.
   * While the AI answers in every visitor language it is only where the
   * visitor reads the widget: what they write in comes first.
   */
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
  /** Only while the AI answers in every visitor language: how the message was read. */
  understanding?: Pick<TurnUnderstanding, 'language' | 'source'>;
  answer_check?: AnswerCheckReport;
  debug: Record<string, unknown>;
}

export async function runPlayground(
  config: ServerConfig,
  input: PlaygroundInput,
): Promise<PlaygroundResult> {
  const settings = await getOrCreateSettings(config, input.workspaceId);
  const effectiveSettings = input.guidanceOverride
    ? { ...settings, answer_guidance: input.guidanceOverride }
    : settings;

  const aiConfig = input.modelConfig ?? (await resolveAIConfig(config, input.workspaceId));
  const language = await messageLanguage(config, {
    workspaceId: input.workspaceId, settings, texts: [input.question], uiLanguage: input.locale,
  });
  // The reading of the message and the answer are one run, as a visitor's turn is.
  const run = language && aiConfig
    ? await openTestRun(config, { workspaceId: input.workspaceId, entryPoint: 'agent_playground', text: input.question, aiConfig })
    : null;
  let failed = true;
  try {
    const understood = !language ? null
      : language.needed ? await language.understand({ ctx: run?.ctx ?? null, aiConfig }) : NOT_UNDERSTOOD;
    const locale = (language && language.decide(understood)?.language)
      || input.locale || await firstMessageReplyLocale(config, input.workspaceId, settings, input.question);
    const result = await playedTurn(config, input, {
      settings, effectiveSettings, aiConfig, locale, run,
      multilingual: language && understood ? language.turn(locale, understood) : null,
    });
    failed = result.action === 'blocked';
    return understood ? { ...result, understanding: { language: understood.language, source: understood.source } } : result;
  } finally {
    await run?.close(failed ? 'llm_failed' : null);
  }
}

async function playedTurn(config: ServerConfig, input: PlaygroundInput, turn: {
  settings: AgentSettings;
  effectiveSettings: AgentSettings;
  aiConfig: AIConfig | null;
  locale: string;
  multilingual: MultilingualTurn | null;
  run: TestRun | null;
}): Promise<PlaygroundResult> {
  const { settings, effectiveSettings, aiConfig, locale, multilingual } = turn;
  const { promptOptions, topicMatched } = await loadPromptInputs(config, {
    workspaceId: input.workspaceId, settings: effectiveSettings, message: input.question, locale, multilingual,
  });
  const { sources, hybridUsed } = await loadPreviewSources(config, {
    workspaceId: input.workspaceId,
    question: input.question,
    locale,
    multilingual,
  });

  const { strategy, ...decision } = decidePreview({
    settings: effectiveSettings,
    question: input.question,
    sources,
    hybridUsed,
    topicMatched,
    multilingual,
  });

  // The hand-over line as a visitor of this language gets it (answerStage.ts):
  // the owner's own where they read its language, else the built-in one.
  const fallbackMessage = await ownerFallbackLine(config, settings, locale, multilingual?.beyondRules === true)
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

  const systemPrompt = buildSystemPrompt(effectiveSettings, locale, multilingual
    ? { ...promptOptions, aiControlContract: buildAiControlContract({ allowGuidanceRequest: false, multilingual: true }) }
    : promptOptions);
  const userPrompt = buildUserPrompt(input.question, sources, strategy, {
    conflictDetected: strategy.conflictDetected,
    clarifyingQuestionAllowed: resolveClarificationPolicy(effectiveSettings, 0).canAskNow,
  });

  try {
    const ask = (correction = '') => executeAICompletionWithConfig(config, aiConfig, {
      workspaceId: input.workspaceId,
      prompt: correction ? `${userPrompt}\n\n${correction}` : userPrompt,
      systemPrompt,
      maxTokens: 600,
      temperature: correction ? 0.2 : effectiveSettings.answer_guidance === 'creative' ? 0.6 : effectiveSettings.answer_guidance === 'balanced' ? 0.4 : 0.2,
      billing: { entryPoint: 'agent_playground' },
    }, turn.run?.ctx ?? undefined);
    let result = await ask();
    let answer: string;
    let noConfirmedAnswer = false;
    let answerCheck: AnswerCheckReport | undefined;
    let refused = false;
    if (multilingual) {
      // As the visitor's turn does (engine/generationStage.ts).
      let said = parseAiControl(result.text || '');
      const first = { result, said };
      const checked = await checkedAnswer({
        text: plainAnswer(said.text), replyLanguage: said.control.replyLanguage, locale,
        question: input.question, sources: [systemPrompt, userPrompt], mayRegenerate: true,
        regenerate: async (correction) => {
          result = await ask(correction);
          said = parseAiControl(result.text || '');
          return { text: plainAnswer(said.text), replyLanguage: said.control.replyLanguage };
        },
      });
      if (!checked.second) ({ result, said } = first);
      refused = checked.text === null;
      answer = checked.text ?? aiFixedLine('noConfirmed', locale);
      noConfirmedAnswer = multilingual.beyondRules && !refused && said.control.noConfirmedAnswer === true;
      answerCheck = checked.check;
    } else answer = plainAnswer(result.text || '');
    const valid = refused
      ? (settings.handoff_on_low_confidence === true ? { ok: false as const, reason: 'answer_not_confirmed' } : { ok: true as const })
      : postValidateAnswer(answer, {
        groundingMode: strategy.groundingMode,
        escalateOnUncertainty: settings.handoff_when_no_kb_match !== false,
        noConfirmedAnswer,
      });
    const check = answerCheck ? { answer_check: answerCheck } : {};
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
        metadata: { retrieval, ...check },
      });
      return {
        ...check,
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
      metadata: { latencyMs: result.latencyMs, retrieval, ...check },
    });

    return {
      ...check,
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
