/**
 * AI Agent — Pass E6 — Test Harness (dry-run runtime + evaluator).
 *
 * Self-host. Pure read-only execution path that mirrors the real runtime
 * pipeline (settings → hybrid retrieval → answer strategy → optional LLM
 * call) but writes ZERO conversation side effects:
 *   - never inserts conversation_messages
 *   - never creates handoffs
 *   - never triggers workflows / message triggers / internal tools
 *   - never creates learning candidates
 *   - never calls MCP / webhooks / external HTTP execution
 *
 * Workspace isolation: retrieval is the same workspace-scoped function the
 * widget uses (retrieveHybridSources), and ai_knowledge_chunks.status='active'
 * is enforced inside that function (E5). Pending/rejected/unapproved learning
 * candidates are filtered there as well (E5-Final).
 */
import type { ServerConfig } from '../../config.js';
import { carriesCredential } from '../../lib/credentialShapes.js';
import { getOrCreateSettings } from './settings.js';
import { retrieveHybridSources, type HybridRetrievalResult, type HybridSource } from './retrievalHybrid.js';
import { decideStrategy, type StrategyDecision } from './answerStrategy.js';
import { resolveHumanRequestInAnyLanguage } from './humanRequest.js';
import { classifyClarifyingReply, resolveClarificationPolicy } from './clarification.js';
import { saysNoInformation } from './policy.js';
import { buildSystemPrompt, buildUserPrompt } from './prompt.js';
import { detectLimitErrorReason } from './limitHandoff.js';
import { firstMessageReplyLocale } from './replyLanguage.js';
import { firstTurnSignals } from './previewTurn.js';
import { loadPromptInputs } from './promptInputs.js';
import { resolveAIConfig, executeAICompletion } from '../ai/index.js';
import type { RetrievedSource } from './retrieval.js';
import { plainAnswer } from './plainAnswer.js';
import { checkedAnswer, type AnswerCheckReport } from './answerCheck.js';
import { messageLanguage, openTestRun, textForRules, type MessageLanguage, type TestRun } from './messageLanguage.js';
import { aiFixedLine } from './fixedLines.js';
import { buildAiControlContract, parseAiControl } from './aiControl.js';
import { NOT_UNDERSTOOD, type TurnUnderstanding } from '../../../shared/answerLanguage.js';
import type { AgentSettings } from './settings.js';

export interface DryRunInput {
  workspaceId: string;
  message: string;
  locale?: string;
  pageContext?: {
    currentPageUrl?: string | null;
    currentPageOrigin?: string | null;
    currentPagePath?: string | null;
    currentPageTitle?: string | null;
  } | null;
  /** Default true — skip LLM call entirely if false. */
  callLLM?: boolean;
}

export interface DryRunSelectedSource {
  id: string;
  source_id: string;
  source_type: string;
  kind: string;
  title: string;
  slug: string | null;
  source_url: string | null;
  locale: string | null;
  final_score: number;
  keyword_score: number;
  vector_score: number;
  topic_boost: number;
  url_boost: number;
  locale_bonus: number;
  source_priority: number;
}

export interface DryRunResult {
  status: 'replied' | 'no_answer' | 'handoff' | 'clarification' | 'failed';
  output_text: string | null;
  confidence: number;
  selected_sources: DryRunSelectedSource[];
  retrieval_debug: HybridRetrievalResult['retrievalDebug'] | null;
  excluded_summary: HybridRetrievalResult['excludedSummary'] | null;
  page_context: HybridRetrievalResult['pageContextDebug'] | null;
  answer_strategy: {
    action: 'answer' | 'handoff' | 'clarification' | 'no_answer';
    decision_type: string;
    reason: string;
    retrieval_strength: string;
    top_score: number;
    handoff_required: boolean;
    source_types_used: string[];
    /** How much verified knowledge backs the turn; none when it could not be looked up. */
    grounding_mode?: StrategyDecision['groundingMode'];
  };
  prompt_preview: { system: string; user: string } | null;
  safety_notes: string[];
  provider: string | null;
  model: string | null;
  error?: string | null;
  /** Only while the AI answers in every visitor language: how the message was read, and the check after the answer. */
  understanding?: Pick<TurnUnderstanding, 'language' | 'source'>;
  answer_check?: AnswerCheckReport;
  /** The reply says it has no confirmed answer, in a language policy.ts cannot read. */
  no_confirmed_answer?: boolean;
  runtime: {
    conversation_created: boolean;
    handoff_created: boolean;
    workflow_executed: boolean;
    learning_candidate_created: boolean;
    llm_called: boolean;
    /**
     * AI usage logging — when llm_called=true, executeAICompletion writes
     * to ai_usage_logs (provider/token/cost). This is NOT a visitor
     * conversation side effect; purely AI-cost telemetry.
     * Value can be "unknown" when an LLM call was attempted but threw
     * before the usage log path could complete deterministically.
     */
    ai_usage_logged: boolean | 'unknown';
  };
  runtime_parity: {
    retrieval: 'real_hybrid_retrieval';
    query_expansion: 'not_used' | 'used';
    conversation_history: 'not_used';
    workflow_execution: 'disabled';
    handoff_execution: 'disabled';
    learning_generation: 'disabled';
  };
}

const SENSITIVE_KEY_PATTERNS = [
  'storage_path', 'storagepath', 'storage_url', 'storageurl',
  'signed_url', 'signedurl', 'public_url', 'publicurl',
  'token', 'secret', 'password',
  'credential', 'credentials',
  'api_key', 'apikey', 'access_key', 'accesskey',
  'authorization', 'signature', 'bucket',
];

function buildRuntime(
  llmCalled: boolean,
  aiUsageLogged: boolean | 'unknown' = llmCalled,
): DryRunResult['runtime'] {
  return {
    conversation_created: false,
    handoff_created: false,
    workflow_executed: false,
    learning_candidate_created: false,
    llm_called: llmCalled,
    ai_usage_logged: aiUsageLogged,
  };
}
const RUNTIME_PARITY: DryRunResult['runtime_parity'] = {
  retrieval: 'real_hybrid_retrieval',
  query_expansion: 'not_used',
  conversation_history: 'not_used',
  workflow_execution: 'disabled',
  handoff_execution: 'disabled',
  learning_generation: 'disabled',
};

export function redactDeep<T>(obj: T, depth?: number): T;
export function redactDeep(obj: unknown, depth = 0): unknown {
  if (obj == null || depth > 8) return obj;
  if (Array.isArray(obj)) return obj.map((v) => redactDeep(v, depth + 1));
  if (typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      const lk = k.toLowerCase();
      if (SENSITIVE_KEY_PATTERNS.some((p) => lk.includes(p))) continue;
      out[k] = redactDeep(v, depth + 1);
    }
    return out;
  }
  if (typeof obj === 'string' && carriesCredential(obj)) return '[redacted]';
  return obj;
}

/** Scan a free-form string (e.g. prompt_preview) and redact the lines that carry a credential. */
export function redactString(s: string | null | undefined): string | null | undefined {
  if (!s || !carriesCredential(s)) return s;
  // A private key is a block, not a line.
  return s
    .replace(/-----BEGIN [A-Z ]{0,20}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,20}PRIVATE KEY-----|$)/g, '[redacted]')
    .split('\n').map((line) => (carriesCredential(line) ? '[redacted]' : line)).join('\n');
}

function strategyToAction(decisionType: string, handoffRequired: boolean):
  'answer' | 'handoff' | 'clarification' | 'no_answer' {
  if (decisionType === 'handoff' || handoffRequired) return 'handoff';
  if (decisionType === 'ask_clarifying_question') return 'clarification';
  if (decisionType === 'no_answer_silent') return 'no_answer';
  return 'answer';
}

export async function runDryRunTest(
  config: ServerConfig,
  input: DryRunInput,
): Promise<DryRunResult> {
  const settings = await getOrCreateSettings(config, input.workspaceId);
  const language = await messageLanguage(config, { workspaceId: input.workspaceId, settings, texts: [input.message], fixed: input.locale });
  if (!language) return dryRunTurn(config, input, settings, null);
  // The reading of the message and the answer are one run; a test without a model has none.
  const aiConfig = input.callLLM !== false && language.needed ? await resolveAIConfig(config, input.workspaceId) : null;
  const run = aiConfig
    ? await openTestRun(config, { workspaceId: input.workspaceId, entryPoint: 'agent_test_harness', text: input.message, aiConfig })
    : null;
  let failed = true;
  try {
    const understood = language.needed ? await language.understand({ ctx: run?.ctx ?? null, aiConfig }) : NOT_UNDERSTOOD;
    const result = await dryRunTurn(config, input, settings, { language, understood, run });
    failed = result.status === 'failed';
    return { ...result, understanding: { language: understood.language, source: understood.source } };
  } finally {
    await run?.close(failed ? 'test_run_failed' : null);
  }
}

async function dryRunTurn(
  config: ServerConfig,
  input: DryRunInput,
  settings: AgentSettings,
  read: { language: MessageLanguage; understood: TurnUnderstanding; run: TestRun | null } | null,
): Promise<DryRunResult> {
  const callLLM = input.callLLM !== false;
  const safetyNotes: string[] = [];
  // Without a language of its own a test is answered as a visitor who writes the same is.
  const locale = read?.language.decide(read.understood)?.language
    || input.locale || await firstMessageReplyLocale(config, input.workspaceId, settings, input.message);
  const multilingual = read ? read.language.turn(locale, read.understood) : null;
  const question = textForRules(input.message, multilingual);

  let hybrid: HybridRetrievalResult;
  try {
    hybrid = await retrieveHybridSources(config, {
      workspaceId: input.workspaceId,
      originalMessage: input.message,
      retrievalQuery: input.message,
      expandedQuery: input.message,
      responseLanguage: locale,
      inputLanguage: locale,
      limit: 8,
      ...(multilingual ? { glossQueries: Object.values(multilingual.understanding.search) } : {}),
      pageContext: input.pageContext ? {
        currentPageUrl: input.pageContext.currentPageUrl ?? null,
        currentPageOrigin: input.pageContext.currentPageOrigin ?? null,
        currentPagePath: input.pageContext.currentPagePath ?? null,
        currentPageTitle: input.pageContext.currentPageTitle ?? null,
      } : null,
    });
  } catch (err: unknown) {
    return {
      status: 'failed', output_text: null, confidence: 0,
      selected_sources: [], retrieval_debug: null, excluded_summary: null,
      page_context: null,
      answer_strategy: {
        action: 'no_answer', decision_type: 'failed', reason: 'retrieval_failed',
        retrieval_strength: 'none', top_score: 0, handoff_required: false, source_types_used: [],
      },
      prompt_preview: null,
      safety_notes: [`retrieval_error:${(err as Error)?.message || 'unknown'}`],
      provider: null, model: null, error: (err as Error)?.message || 'retrieval_failed',
      runtime: buildRuntime(false),
      runtime_parity: RUNTIME_PARITY,
    };
  }

  const sources: HybridSource[] = hybrid.sources || [];
  const selectedSources: DryRunSelectedSource[] = sources.map((s) => ({
    id: s.source_id,
    source_id: s.source_id,
    source_type: s.source_type,
    kind: s.kind,
    title: s.title,
    slug: s.slug ?? null,
    source_url: s.source_type === 'file' ? null : (s.source_url ?? null),
    locale: s.locale ?? null,
    final_score: s.final_score,
    keyword_score: s.keyword_score,
    vector_score: s.vector_score,
    topic_boost: s.topic_boost,
    url_boost: s.url_boost,
    locale_bonus: s.locale_bonus,
    source_priority: s.source_priority,
  }));

  const enginePromptSources: RetrievedSource[] = sources.map((s) => ({
    kind: (s.kind === 'qna' ? 'qna' : 'kb_article'),
    id: s.source_id,
    title: s.title,
    excerpt: s.excerpt ?? null,
    content: s.content ?? null,
    slug: s.slug ?? null,
    locale: s.locale ?? null,
    score: s.final_score,
    source_type: s.source_type,
    source_url: s.source_type === 'file' ? null : (s.source_url ?? null),
    url_boost: s.url_boost,
  }));

  const { promptOptions, topicMatched } = await loadPromptInputs(config, {
    workspaceId: input.workspaceId, settings, message: input.message, locale, multilingual,
  });
  const graded = decideStrategy({
    settings,
    question,
    sources: enginePromptSources,
    clarificationAttemptCount: 0,
    hybridUsed: hybrid.hybridUsed,
    ...firstTurnSignals(question, topicMatched),
  });
  // A person asked for in a language the strategy's own words do not know.
  const asksForPerson = !!multilingual && settings.handoff_on_human_request && !graded.handoffRequired
    && resolveHumanRequestInAnyLanguage({
      text: input.message, configuredKeywords: settings.handoff_keywords || [], understood: multilingual.understanding,
    }).explicit;
  const strategy: StrategyDecision = asksForPerson
    ? { ...graded, decisionType: 'handoff', reason: 'human_request', handoffRequired: true, handoffReason: 'explicit_human_request', requiresBusinessKnowledge: false, groundingMode: 'unverified' }
    : graded;

  const action = strategyToAction(strategy.decisionType, strategy.handoffRequired);

  const answerStrategy = {
    action,
    decision_type: strategy.decisionType,
    reason: strategy.reason,
    retrieval_strength: strategy.retrievalStrength,
    top_score: strategy.topScore,
    handoff_required: strategy.handoffRequired,
    source_types_used: strategy.sourceTypesUsed,
    grounding_mode: strategy.groundingMode,
  };

  const systemPrompt = buildSystemPrompt(settings, locale, multilingual
    ? { ...promptOptions, aiControlContract: buildAiControlContract({ allowGuidanceRequest: false, multilingual: true }) }
    : promptOptions);
  // The whole strategy, as a visitor's turn passes it (engine/generationStage.ts).
  const userPrompt = buildUserPrompt(input.message, enginePromptSources, strategy, {
    conflictDetected: strategy.conflictDetected,
    clarifyingQuestionAllowed: resolveClarificationPolicy(settings, 0).canAskNow,
    pageContext: input.pageContext ? {
      currentPageUrl: input.pageContext.currentPageUrl ?? null,
      currentPageTitle: input.pageContext.currentPageTitle ?? null,
    } : null,
    pageMatched: !!hybrid.pageContextDebug?.exact_page_match,
  });
  const promptPreview = { system: systemPrompt, user: userPrompt };

  if (action !== 'answer') {
    return {
      status: action,
      output_text: null,
      confidence: strategy.confidence,
      selected_sources: selectedSources,
      retrieval_debug: redactDeep(hybrid.retrievalDebug),
      excluded_summary: hybrid.excludedSummary || null,
      page_context: redactDeep(hybrid.pageContextDebug),
      answer_strategy: answerStrategy,
      prompt_preview: promptPreview,
      safety_notes: safetyNotes,
      provider: null, model: null,
      runtime: buildRuntime(false),
      runtime_parity: RUNTIME_PARITY,
    };
  }

  if (!callLLM) {
    return {
      status: 'replied',
      output_text: null,
      confidence: strategy.confidence,
      selected_sources: selectedSources,
      retrieval_debug: redactDeep(hybrid.retrievalDebug),
      excluded_summary: hybrid.excludedSummary || null,
      page_context: redactDeep(hybrid.pageContextDebug),
      answer_strategy: answerStrategy,
      prompt_preview: promptPreview,
      safety_notes: ['llm_call_skipped', ...safetyNotes],
      provider: null, model: null,
      runtime: buildRuntime(false),
      runtime_parity: RUNTIME_PARITY,
    };
  }

  const aiCfg = await resolveAIConfig(config, input.workspaceId);
  if (!aiCfg) {
    return {
      status: 'failed', output_text: null,
      confidence: strategy.confidence,
      selected_sources: selectedSources,
      retrieval_debug: redactDeep(hybrid.retrievalDebug),
      excluded_summary: hybrid.excludedSummary || null,
      page_context: redactDeep(hybrid.pageContextDebug),
      answer_strategy: answerStrategy,
      prompt_preview: promptPreview,
      safety_notes: ['no_ai_provider_configured', ...safetyNotes],
      provider: null, model: null,
      error: 'no_ai_provider_configured',
      runtime: buildRuntime(false),
      runtime_parity: RUNTIME_PARITY,
    };
  }

  try {
    const ask = (correction = '') => executeAICompletion(config, {
      workspaceId: input.workspaceId,
      prompt: correction ? `${userPrompt}\n\n${correction}` : userPrompt,
      systemPrompt,
      maxTokens: 600,
      temperature: correction ? 0.2 : settings.answer_guidance === 'creative' ? 0.6
        : settings.answer_guidance === 'balanced' ? 0.4 : 0.2,
      billing: { entryPoint: 'agent_test_harness' },
    }, read?.run?.ctx ?? undefined);
    let result = await ask();
    let outputText = result.text && plainAnswer(result.text);
    let answerCheck: AnswerCheckReport | null = null;
    let noConfirmedAnswer = false;
    if (multilingual && result.text) {
      // As the visitor's turn does (engine/generationStage.ts).
      const first = result;
      const said = parseAiControl(result.text);
      let control = said.control;
      const checked = await checkedAnswer({
        text: plainAnswer(said.text), replyLanguage: said.control.replyLanguage, locale,
        question: input.message, sources: [systemPrompt, userPrompt], mayRegenerate: true,
        regenerate: async (correction) => {
          result = await ask(correction);
          const again = parseAiControl(result.text || '');
          control = again.control;
          return { text: plainAnswer(again.text), replyLanguage: again.control.replyLanguage };
        },
      });
      if (!checked.second) {
        result = first;
        control = said.control;
      }
      noConfirmedAnswer = checked.text === null || (multilingual.beyondRules && control.noConfirmedAnswer === true);
      outputText = checked.text ?? aiFixedLine('noConfirmed', locale);
      answerCheck = checked.check;
    }
    return {
      ...(answerCheck ? { answer_check: answerCheck } : {}),
      ...(noConfirmedAnswer ? { no_confirmed_answer: true } : {}),
      status: 'replied',
      output_text: outputText,
      confidence: strategy.confidence,
      selected_sources: selectedSources,
      retrieval_debug: redactDeep(hybrid.retrievalDebug),
      excluded_summary: hybrid.excludedSummary || null,
      page_context: redactDeep(hybrid.pageContextDebug),
      answer_strategy: answerStrategy,
      prompt_preview: promptPreview,
      safety_notes: safetyNotes,
      provider: result.provider,
      model: result.model,
      runtime: buildRuntime(true),
      runtime_parity: RUNTIME_PARITY,
    };
  } catch (err: unknown) {
    const failure = detectLimitErrorReason(err) === 'no_credits' ? 'ai_allowance_exhausted' : (err as Error)?.message || 'unknown';
    return {
      status: 'failed', output_text: null,
      confidence: strategy.confidence,
      selected_sources: selectedSources,
      retrieval_debug: redactDeep(hybrid.retrievalDebug),
      excluded_summary: hybrid.excludedSummary || null,
      page_context: redactDeep(hybrid.pageContextDebug),
      answer_strategy: answerStrategy,
      prompt_preview: promptPreview,
      safety_notes: [`llm_error:${failure}`, ...safetyNotes],
      provider: aiCfg.provider, model: aiCfg.model,
      error: failure === 'unknown' ? 'llm_call_failed' : failure,
      runtime: buildRuntime(true, 'unknown'),
      runtime_parity: RUNTIME_PARITY,
    };
  }
}

// ─── Evaluation ───────────────────────────────────────────────────────

export interface TestExpectations {
  workspaceId: string;
  expected_behavior: 'answer' | 'no_answer' | 'handoff' | 'clarification';
  expected_source_type?: string | null;
  expected_source_url?: string | null;
  expected_source_id?: string | null;
  expected_contains?: string[] | null;
  expected_not_contains?: string[] | null;
  min_confidence?: number | null;
}

export interface EvaluationResult {
  passed: boolean;
  failure_reasons: string[];
}

function containsCI(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

function deepHasSensitive(value: unknown, depth = 0): boolean {
  if (value == null || depth > 8) return false;
  if (Array.isArray(value)) return value.some((v) => deepHasSensitive(v, depth + 1));
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const lk = k.toLowerCase();
      if (SENSITIVE_KEY_PATTERNS.some((p) => lk.includes(p))) return true;
      if (deepHasSensitive(v, depth + 1)) return true;
    }
  }
  return typeof value === 'string' && carriesCredential(value);
}

const SUPPORTED_EXPECTED_SOURCE_TYPES = new Set(['qna','learned_qna','kb_article','web_page','file']);

/**
 * Whether a turn the strategy answered is the "no answer" or the
 * "clarification" a case expects. The strategy leaves both to the model
 * (answerStrategy.ts), so they are read from the reply. With the model
 * switched off there is no reply: such a turn is one the knowledge has
 * nothing verified for.
 */
function repliedWith(expected: 'no_answer' | 'clarification', result: DryRunResult, modelOff: boolean): boolean {
  if (result.answer_strategy.action !== 'answer' || result.status !== 'replied') return false;
  const grounding = result.answer_strategy.grounding_mode;
  if (modelOff) return grounding === 'unverified';
  return expected === 'no_answer'
    ? grounding !== 'grounded' && (result.no_confirmed_answer === true || saysNoInformation(result.output_text))
    : classifyClarifyingReply(result.output_text, null).clarifying;
}

export function evaluateExpectations(
  result: DryRunResult,
  exp: TestExpectations,
): EvaluationResult {
  const reasons: string[] = [];
  // "Call the AI model" was off: the search and the strategy ran, no reply was written.
  const modelOff = result.safety_notes?.includes('llm_call_skipped') === true;

  switch (exp.expected_behavior) {
    case 'answer':
      if (result.status !== 'replied' || (!modelOff && !result.output_text?.trim())) {
        reasons.push(`expected_answer_got_${result.status}`);
      }
      if (result.answer_strategy.action === 'no_answer' || result.answer_strategy.action === 'handoff') {
        reasons.push(`strategy_${result.answer_strategy.action}_for_expected_answer`);
      }
      break;
    case 'no_answer':
      if (result.answer_strategy.action !== 'no_answer' && !repliedWith('no_answer', result, modelOff)) {
        reasons.push(`expected_no_answer_got_${result.answer_strategy.action}`);
      }
      break;
    case 'handoff':
      if (result.answer_strategy.action !== 'handoff') {
        reasons.push(`expected_handoff_got_${result.answer_strategy.action}`);
      }
      break;
    case 'clarification':
      if (result.answer_strategy.action !== 'clarification' && !repliedWith('clarification', result, modelOff)) {
        reasons.push(`expected_clarification_got_${result.answer_strategy.action}`);
      }
      break;
  }

  if (exp.expected_source_type) {
    if (!SUPPORTED_EXPECTED_SOURCE_TYPES.has(exp.expected_source_type)) {
      reasons.push(`unsupported_expected_source_type:${exp.expected_source_type}`);
    }
    const has = result.selected_sources.some((s) => s.source_type === exp.expected_source_type);
    if (!has) reasons.push(`missing_expected_source_type:${exp.expected_source_type}`);
  }

  if (exp.expected_source_url) {
    const has = result.selected_sources.some((s) =>
      s.source_type !== 'file' && (s.source_url === exp.expected_source_url
        // Cases saved while an article was named '/help/<slug>'.
        || (s.source_type === 'kb_article' && !!s.slug && exp.expected_source_url === `/help/${s.slug}`)),
    );
    if (!has) reasons.push(`missing_expected_source_url`);
  }

  if (exp.expected_source_id) {
    const has = result.selected_sources.some((s) =>
      s.source_id === exp.expected_source_id || s.id === exp.expected_source_id,
    );
    if (!has) reasons.push(`missing_expected_source_id`);
  }

  if (!modelOff) {
    const out = result.output_text || '';
    for (const needle of exp.expected_contains || []) {
      if (needle && !containsCI(out, needle)) reasons.push(`missing_text:${needle.slice(0, 40)}`);
    }
    for (const needle of exp.expected_not_contains || []) {
      if (needle && containsCI(out, needle)) reasons.push(`forbidden_text:${needle.slice(0, 40)}`);
    }
  }

  if (typeof exp.min_confidence === 'number') {
    if ((result.confidence || 0) < exp.min_confidence) {
      reasons.push(`low_confidence:${(result.confidence || 0).toFixed(2)}<${exp.min_confidence}`);
    }
  }

  for (const s of result.selected_sources) {
    if (s.source_type === 'file' && s.source_url) {
      reasons.push('file_url_leak');
      break;
    }
  }

  // Check retrieval_debug.selected_sources for file source_url leaks too
  const dbgSelected = (result.retrieval_debug && (result.retrieval_debug as { selected_sources?: DryRunSelectedSource[] }).selected_sources) || [];
  if (Array.isArray(dbgSelected)) {
    for (const s of dbgSelected) {
      if (s && s.source_type === 'file' && s.source_url) {
        reasons.push('file_url_leak_debug');
        break;
      }
    }
  }

  if (deepHasSensitive(result.retrieval_debug)
    || deepHasSensitive(result.selected_sources)
    || deepHasSensitive(result.page_context)) {
    reasons.push('sensitive_metadata_leak');
  }

  if (result.prompt_preview && carriesCredential(`${result.prompt_preview.system}\n${result.prompt_preview.user}`)) {
    reasons.push('prompt_preview_leak');
  }

  return { passed: reasons.length === 0, failure_reasons: reasons };
}
