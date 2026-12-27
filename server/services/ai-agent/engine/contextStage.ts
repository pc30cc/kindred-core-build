/**
 * AI Agent engine — context stage (locale/language, topics, guidance,
 * runtime-metadata bundle init, conversation state + operator availability).
 *
 * Mechanically extracted from runInternal() in server/services/ai-agent/engine.ts
 * (Phase 5 engine extraction, Commit B). The body below is byte-identical to
 * the original code for this contiguous region -- only the function
 * boundary (signature, args destructure, and final return statement) is
 * new. No behavior change. This stage has no early/terminal returns in the
 * original code.
 *
 * Preserves the Promise.all parallel fetch of conversation state and
 * operator availability, and the Phase 2 Persian-language detection fix
 * (delegated to decideResponseLanguage).
 */
import type { MultilingualTurn } from '../answerLanguages.js';
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { getConversationState } from '../conversationState.js';
import { getOperatorAvailability } from '../availability.js';
import { decideResponseLanguage, saysLanguage } from '../language.js';
import { detectTopics, topicEvidence } from '../topics/detector.js';
import type { DetectedTopic, TopicAction } from '../topics/types.js';
import { buildRoutingMetadata } from '../runtime/routingRuntime.js';
import { buildTriggerMetadata } from '../runtime/triggerRuntime.js';
import { buildToolMetadata } from '../runtime/toolRuntime.js';
import { getPlatformAllowedLocales } from '../../platformRegion.js';
import { workspaceLocaleBeyondRegion } from '../workspaceLanguage.js';
import { visitorAllowList, resolveReplyLanguage, pinnedReplyLocale, earlierVisitorLocale, conversationShownLocale } from '../replyLanguage.js';
import { promptGuidanceRules } from '../prompt.js';
import { loadActiveGuidance, type ActiveGuidanceBundle } from '../guidance.js';
import {
  loadWorkingMemory, deriveTurnPatch, applyMemoryPatch, renderMemoryBlock,
  memoryMeta, type WorkingMemory, type MemoryPatch,
} from '../workingMemory.js';
import type { MaybeRunInput } from './types.js';
import type { PreflightResult } from './preflightStage.js';
import type { UnderstoodTurn } from './understandingStep.js';
import { detectPageIntent } from './helpers.js';
import { textForRules } from '../messageLanguage.js';
import { RULED_LANGUAGES } from '../../../../shared/answerLanguage.js';
import { resolveHumanRequestInAnyLanguage, resolveHumanRequestSignal, NO_HUMAN_REQUEST, type HumanRequestSignal } from '../humanRequest.js';

/** The turn's workflow observability; the automation stage appends to it. */
export interface WorkflowMeta {
  matchedWorkflowIds: string[];
  matchedWorkflowNames: string[];
  executedActions: unknown[];
  blockedActions: unknown[];
  plannedActions: unknown[];
  skippedActions: unknown[];
  runtimeExecutionEnabled: boolean;
  safeExecutionOnly: boolean;
}

/** The visitor's page for the run log; the answer stage sets intent_override. */
export interface PageContextMeta {
  source?: string;
  current_page_url?: string | null;
  current_page_origin?: string | null;
  current_page_path?: string | null;
  current_page_title?: string | null;
  page_intent_detected: boolean;
  intent_override: string | null;
}

/** The turn's topics for the run log and the automations; `topTopic` is absent when none were looked for. */
export interface DetectedTopicsMeta {
  detectedTopics: Array<Pick<DetectedTopic, 'slug' | 'name' | 'confidence' | 'matchedKeywords' | 'matchedExamples' | 'action' | 'oneSign'>>;
  topTopic?: Pick<DetectedTopic, 'slug' | 'name' | 'confidence'> | null;
  language?: string;
}

export interface ContextStageResult {
  sb: ReturnType<typeof getServiceClient>;
  locale: string;
  /** workspaces.name — business display name for the system prompt. */
  workspaceName: string | null;
  inputLanguage: string;
  languageMeta: Record<string, unknown>;
  /** Null: the AI answers in today's languages (docs/visitor-widget/P2E.md). */
  multilingual: MultilingualTurn | null;
  detectedTopicsMeta: DetectedTopicsMeta;
  topTopicSlug: string | null;
  /**
   * Action of the top-detected topic. The ONLY value the engine treats as a
   * deterministic, server-enforced instruction is 'decline' (see
   * engine/answerStage.ts) — everything else is advisory metadata.
   */
  topTopicAction: TopicAction | null;
  /** Supporting-only topic evidence. NOT authority to hand off. */
  humanRequestFromTopics: boolean;
  /** Canonical, authoritative explicit-human-request signal (P0-5). */
  humanRequest: HumanRequestSignal;
  guidanceMeta: Record<string, unknown>;
  routingMeta: ReturnType<typeof buildRoutingMetadata>;
  triggerMeta: ReturnType<typeof buildTriggerMetadata>;
  workflowMeta: WorkflowMeta;
  toolMeta: ReturnType<typeof buildToolMetadata>;
  pageContextMetaRef: PageContextMeta | null;
  state: Awaited<ReturnType<typeof getConversationState>>;
  availability: Awaited<ReturnType<typeof getOperatorAvailability>>;
  /** vNext — private operator guidance active for this generation. */
  operatorGuidance: ActiveGuidanceBundle;
  /** vNext — bounded working memory AFTER folding in this turn's signals. */
  memory: WorkingMemory;
  /** Deterministic patch derived from this turn (persisted by delivery). */
  memoryTurnPatch: MemoryPatch;
  memoryBlock: string | null;
  memoryMetaBundle: Record<string, unknown>;
  /** Text of the most recent assistant message, for reference resolution. */
  previousAssistantText: string | null;
}

export async function runContextStage(
  config: ServerConfig,
  input: MaybeRunInput,
  pre: PreflightResult,
): Promise<ContextStageResult> {
  const { workspaceId, conversationId } = input;
  const question = (input.question || '').trim();
  const { settings, runtimeCfg, decisionTimeline, pageContext } = pre;

  // Resolve locale (explicit > workspace > 'en')
  const sb = getServiceClient(config);
  // Read workspace locale info once — needed by language service.
  // Column names must match the real schema — `locale` / `widget_language`
  // do not exist and made this query error out, silently dropping the
  // workspace's language configuration from the decision.
  const { data: wsRow } = await sb
    .from('workspaces')
    .select('name, default_locale, widget_locale')
    .eq('id', workspaceId)
    .maybeSingle();
  const ws = wsRow as { name?: string | null; default_locale?: string | null; widget_locale?: string | null } | null;
  const widgetLocale = ws?.widget_locale || '';
  // Business display name — feeds the dynamic assistant identity prompt.
  const workspaceName = (ws?.name || '').toString().trim() || null;
  const workspaceLocale = ws?.default_locale || '';

  // Phase A — language policy. Decide what language to RESPOND in regardless
  // of what language the visitor wrote in.
  // Platform region lock — on a single-language deployment the visitor's
  // detected/browser language must never override the active language.
  // allowed_locales ∩ the platform's languages, else the platform's.
  const platformAllowed = await getPlatformAllowedLocales(config);
  const allowList = visitorAllowList(settings.allowed_locales, platformAllowed);

  const decideLanguage = (shownLocale: string | null) => decideResponseLanguage({
    visitorText: question,
    shownLocale,
    widgetLocale,
    workspaceLocale,
    allowedLocales: allowList,
  });
  let langDecision = decideLanguage(input.shownLocale || null);
  // A workspace whose AI answers in more than these (off by default, and then
  // the turn is as it ever was): what the message says and the language it is
  // answered in are found together (understandingStep.ts).
  let understood: UnderstoodTurn | null = null;
  if (settings.multilingual_answers === true) {
    const { resolveAnswerLanguages } = await import('../answerLanguages.js');
    const answers = await resolveAnswerLanguages(config, workspaceId, settings, allowList);
    if (answers.effective) {
      const { understandTurn } = await import('./understandingStep.js');
      understood = await understandTurn(config, input, pre, { question, languages: answers.languages, today: allowList, workspaceLocale });
    }
  }
  const answered = understood?.answer ?? null;
  // instructions.reply_language 'workspace_default': the workspace's default
  // language when it is an allowed one, whatever the visitor wrote in or the
  // channel reported; otherwise (and in 'visitor', the default) the chain
  // below, unchanged (replyLanguage.ts).
  const replyLanguage = resolveReplyLanguage(settings);
  const pinnedLocale = pinnedReplyLocale(replyLanguage, workspaceLocale, allowList);
  // A message that does not say its language goes on in the visitor's earlier
  // one, else in the one their widget shows.
  let earlierLocale: string | null = null;
  if (!answered && !saysLanguage(langDecision) && !pinnedLocale && !input.locale && allowList.length > 1) {
    earlierLocale = await earlierVisitorLocale(config, conversationId, allowList);
    if (!earlierLocale && !input.shownLocale) {
      langDecision = decideLanguage(await conversationShownLocale(config, workspaceId, conversationId, allowList));
    }
  }
  // `locale` from here on means the response locale.
  let locale = pinnedLocale || (input.locale || '').toLowerCase() || earlierLocale || langDecision.responseLanguage || 'en';
  locale = locale.split('-')[0];
  if (allowList.length && !allowList.includes(locale)) {
    const widgetNorm = (widgetLocale || '').toLowerCase().split('-')[0];
    const wsNorm = (workspaceLocale || '').toLowerCase().split('-')[0];
    locale = allowList.includes(widgetNorm)
      ? widgetNorm
      : allowList.includes(wsNorm)
        ? wsNorm
        : allowList[0];
  }
  // WebYar answers in Persian; a workspace whose own language is another one
  // answers in that (workspaceLanguage.ts). With answers in every visitor
  // language on, what the visitor wrote comes first, and this is what a message
  // that says no language falls back to.
  const ownLocale = answered ? null : await workspaceLocaleBeyondRegion(config, workspaceId, ws?.default_locale ?? null);
  if (ownLocale) locale = ownLocale;
  if (answered) locale = answered.language;
  const multilingual: MultilingualTurn | null = understood
    ? { ...understood.turn, beyondRules: !RULED_LANGUAGES.includes(locale) }
    : null;
  // Its English, for the rules that know a few languages; null: they read it as it is.
  const rulesRead = textForRules(question, multilingual);
  const readable = rulesRead === question ? null : rulesRead;

  const inputLanguage: string = understood?.written ?? langDecision.inputLanguage;
  const languageMeta = {
    input_language: inputLanguage,
    response_language: locale,
    widget_locale: widgetLocale || null,
    reply_language: replyLanguage,
    language_decision_source: answered ? answered.source : pinnedLocale || ownLocale ? 'workspace_default' : earlierLocale ? 'earlier_message' : langDecision.source,
    detection_confidence: langDecision.detectionConfidence,
    mixed_language_detected: langDecision.mixedLanguageDetected,
    // How the message was read; what it was read as is not kept.
    ...(understood ? {
      understood_by: understood.turn.understanding.source,
      detected: understood.written,
      search_languages: Object.keys(understood.turn.understanding.search),
    } : {}),
  };

  // Pass C1 — deterministic topic detection from configured ai_agent_topics.
  let detectedTopicsMeta: DetectedTopicsMeta = { detectedTopics: [] };
  let topTopicSlug: string | null = null;
  let topTopicAction: TopicAction | null = null;
  let humanRequestFromTopics = false;
  if (runtimeCfg && runtimeCfg.topics.length) {
    try {
      const det = detectTopics(question, runtimeCfg.topics, allowList, readable);
      const top = det.detectedTopics[0] || null;
      topTopicSlug = topicEvidence(det.detectedTopics)[0]?.slug || null;
      topTopicAction = top?.action || null;
      humanRequestFromTopics = top?.slug === 'human-request';
      detectedTopicsMeta = {
        detectedTopics: det.detectedTopics.map((t) => ({
          slug: t.slug,
          name: t.name,
          confidence: t.confidence,
          matchedKeywords: t.matchedKeywords,
          matchedExamples: t.matchedExamples,
          action: t.action,
          ...(t.oneSign ? { oneSign: true } : {}),
        })),
        topTopic: top ? { slug: top.slug, name: top.name, confidence: top.confidence } : null,
        language: det.language,
      };
      decisionTimeline.push('topics_detected');
      if (det.detectedTopics.length) {
        console.log('[ai-agent.runtime] topics detected', {
          conversationId,
          top: top?.slug,
          confidence: top?.confidence,
          count: det.detectedTopics.length,
        });
      }
    } catch (err) {
      console.warn('[ai-agent.runtime] topic detection failed:', (err as Error | null)?.message || err);
    }
  }

  // The rules the prompt really carries (prompt.ts).
  const appliedRules = promptGuidanceRules(runtimeCfg?.guidanceRules);
  const guidanceMeta = {
    appliedRuleIds: appliedRules.map((g) => g.id),
    appliedRuleTitles: appliedRules.map((g) => g.title),
    appliedRuleTypes: Array.from(new Set(appliedRules.map((g) => g.type))),
  };
  if (runtimeCfg?.guidanceRules.length) decisionTimeline.push('guidance_loaded');

  // Helper to enrich every logRun call below with the new metadata bundles.
  // `routing` is filled in once routing rules are evaluated (after we have
  // conversation state). Until then, defaults to an empty bundle.
  const routingMeta: ReturnType<typeof buildRoutingMetadata> = {
    matchedRuleIds: [],
    matchedRuleNames: [],
    executedActions: [],
    plannedActions: [],
    skippedActions: [],
  };
  // C2B aggregators — populated as runtime evaluators run.
  const triggerMeta: ReturnType<typeof buildTriggerMetadata> = {
    matched: [], executed: [], planned: [], skipped: [],
  };
  const workflowMeta: WorkflowMeta = {
    matchedWorkflowIds: [], matchedWorkflowNames: [],
    executedActions: [], blockedActions: [],
    plannedActions: [], skippedActions: [], runtimeExecutionEnabled: true, safeExecutionOnly: true,
  };
  const toolMeta: ReturnType<typeof buildToolMetadata> = {
    allowedTools: [], usedTools: [], plannedTools: [], skippedTools: [],
  };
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
  // E2C — populated after retrieval. Captured by closure above.
  // The page question is asked in preflight, before the message was read.
  if (readable && detectPageIntent(readable)) pre.isPageIntent = true;
  const { isPageIntent } = pre;
  const pageContextMetaRef: PageContextMeta | null = pageContext ? {
    source: 'widget',
    current_page_url: pageContext.currentPageUrl || null,
    current_page_origin: pageContext.currentPageOrigin || null,
    current_page_path: pageContext.currentPagePath || null,
    current_page_title: pageContext.currentPageTitle || null,
    page_intent_detected: isPageIntent,
    intent_override: null,
  } : (isPageIntent ? { page_intent_detected: true, intent_override: null } : null);

  // Gather state in parallel — runtime policy needs all of it.
  // vNext additions (operator guidance, working memory, last assistant turn)
  // are best-effort reads: each degrades to an empty value on failure and can
  // never break the existing auto-reply flow.
  const [state, availability, operatorGuidance, storedMemory, previousAssistantText] = await Promise.all([
    understood?.state ?? getConversationState(config, workspaceId, conversationId, settings),
    understood?.availability ?? getOperatorAvailability(config, workspaceId, locale),
    loadActiveGuidance(config, workspaceId, conversationId),
    loadWorkingMemory(config, workspaceId, conversationId),
    loadPreviousAssistantText(sb, conversationId),
  ]);

  // Deterministic resolution awareness: fold "that link is broken" /
  // "I tried that, it didn't work" into memory with ZERO provider calls.
  const memoryTurnPatch = deriveTurnPatch({
    visitorText: question,
    readable,
    previousAssistantText,
    memory: storedMemory,
  });
  const memory = Object.keys(memoryTurnPatch).length
    ? applyMemoryPatch(storedMemory, memoryTurnPatch)
    : storedMemory;
  const memoryBlock = renderMemoryBlock(memory);
  const memoryMetaBundle = memoryMeta(memory);
  if (operatorGuidance.items.length) decisionTimeline.push('operator_guidance_loaded');
  if (memoryBlock) decisionTimeline.push('conversation_memory_loaded');

  // Canonical explicit human-request resolution. Topic evidence is passed in
  // as SUPPORTING context only — it can never flip `explicit` on its own.
  const asked = {
    text: question,
    configuredKeywords: settings.handoff_keywords || [],
    topicHumanRequest: humanRequestFromTopics,
  };
  const humanRequest: HumanRequestSignal = settings.handoff_on_human_request === false
    ? { ...NO_HUMAN_REQUEST, supporting: { topicHumanRequest: humanRequestFromTopics, genericKeywordMention: null } }
    : multilingual
      ? resolveHumanRequestInAnyLanguage({ ...asked, understood: multilingual.understanding })
      : resolveHumanRequestSignal(asked);
  if (humanRequest.explicit) decisionTimeline.push(`human_request_explicit:${humanRequest.reason}`);
  else if (humanRequest.supporting.topicHumanRequest) decisionTimeline.push('human_request_topic_support_only');

  return {
    sb, locale, workspaceName, inputLanguage, languageMeta, detectedTopicsMeta, topTopicSlug, topTopicAction,
    humanRequestFromTopics, humanRequest, guidanceMeta, routingMeta, triggerMeta, workflowMeta,
    toolMeta, pageContextMetaRef, state, availability, multilingual,
    operatorGuidance, memory, memoryTurnPatch, memoryBlock, memoryMetaBundle,
    previousAssistantText,
  };
}

/**
 * Last assistant-authored message body. Used to resolve "this link doesn't
 * open" to the exact URL the assistant offered.
 */
async function loadPreviousAssistantText(
  sb: ReturnType<typeof getServiceClient>,
  conversationId: string,
): Promise<string | null> {
  if (!conversationId) return null;
  try {
    const { data } = await sb
      .from('conversation_messages')
      .select('body,sender_type,metadata,created_at')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(12);
    type MessageRow = { body?: unknown; sender_type?: unknown; metadata?: { source?: unknown } | null };
    for (const m of (data || []) as MessageRow[]) {
      const st = String(m.sender_type || '').toLowerCase();
      const src = String((m.metadata || {}).source || '');
      if (st === 'ai' || st === 'bot' || src.startsWith('ai_agent')) {
        return String(m.body || '') || null;
      }
    }
    return null;
  } catch {
    return null;
  }
}
