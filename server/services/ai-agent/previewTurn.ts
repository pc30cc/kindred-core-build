/**
 * AI Agent — the turn the test pages show (the Playground's full reply and
 * its analysis).
 *
 * A test reads what an answer to a visitor reads (runtimeRetrieval.ts:
 * website pages, files, learned answers, Q&A, articles, with the runtime's
 * own fallback) and decides with the same strategy (answerStrategy.ts), so
 * the page never shows a handoff where the widget would have answered.
 * Nothing is written and no conversation exists: a preview is a
 * conversation's first turn. As in the runtime, plain small talk is not
 * looked up (smallTalk.ts), and what a search nobody's topic asked for finds
 * counts the same (retrievalDecision.ts).
 */
import type { ServerConfig } from '../../config.js';
import type { AgentSettings } from './settings.js';
import type { RetrievedSource } from './retrieval.js';
import { decideStrategy, type StrategyDecision } from './answerStrategy.js';
import { decideHandoff, resolveHandoffPolicy, resolveMaxAssistAttempts } from './handoffPolicy.js';
import { isHumanRequest } from './runtimePolicy.js';
import { resolveHumanRequestInAnyLanguage } from './humanRequest.js';
import { detectInputLanguage } from './language.js';
import { getPlatformAllowedLocales } from '../platformRegion.js';
import { detectTopics, expandQuery } from './queryExpansion.js';
import { decideKnowledgeRetrieval, isBusinessEvidenceReason } from './retrievalDecision.js';
import { isPlainSmallTalk } from './smallTalk.js';
import { retrieveKnowledgeForRuntime } from './runtimeRetrieval.js';
import type { MultilingualTurn } from './answerLanguages.js';
import { textForRules } from './messageLanguage.js';

export type PreviewAction = 'answer' | 'handoff' | 'no_answer' | 'blocked';

export interface PreviewSources {
  sources: RetrievedSource[];
  hybridUsed: boolean;
}

export async function loadPreviewSources(
  config: ServerConfig,
  input: { workspaceId: string; question: string; locale: string; pageUrl?: string | null; multilingual?: MultilingualTurn | null },
): Promise<PreviewSources> {
  if (isPlainSmallTalk(textForRules(input.question, input.multilingual))) return { sources: [], hybridUsed: false };
  const { expanded } = expandQuery(input.question);
  const found = await retrieveKnowledgeForRuntime(config, {
    workspaceId: input.workspaceId,
    originalMessage: input.question,
    retrievalQuery: expanded,
    expandedQuery: expanded,
    responseLanguage: input.locale,
    inputLanguage: detectInputLanguage(input.question, { allowedLocales: await getPlatformAllowedLocales(config) }),
    limit: 5,
    ...(input.multilingual ? { glossQueries: Object.values(input.multilingual.understanding.search) } : {}),
    pageContext: input.pageUrl ? { currentPageUrl: input.pageUrl } : null,
  });
  return { sources: found.sources, hybridUsed: found.hybridUsed };
}

/**
 * What the runtime's retrieval stage tells the strategy about a conversation's
 * first message. The test cases search for small talk too: what that finds
 * counts as an open search's.
 */
export function firstTurnSignals(question: string, topicMatched: boolean): { businessSignalDetected: boolean; openSearch: boolean } {
  const { reason } = decideKnowledgeRetrieval({
    smallTalk: isPlainSmallTalk(question),
    domainTopics: detectTopics(question),
    addedTerms: [],
    workspaceTopicSlugs: topicMatched ? ['matched'] : [],
    pageContextAvailable: false,
    pageContextReferenced: false,
    followUp: false,
    priorIntentDomainTopics: [],
    priorTurnUsedBusinessKnowledge: false,
  });
  return { businessSignalDetected: isBusinessEvidenceReason(reason), openSearch: reason === 'open_question' || reason === 'no_business_signal' };
}

export interface PreviewDecision {
  action: PreviewAction;
  reason: string;
  confidence: number;
  strategy: StrategyDecision;
}

export function decidePreview(input: {
  settings: AgentSettings;
  question: string;
  sources: RetrievedSource[];
  hybridUsed: boolean;
  /** The question matched one of the workspace's topics (retrievalDecision.ts: evidence that it is about the business). */
  topicMatched?: boolean;
  /** The AI answers in every visitor language: the rules read what the message says in English. */
  multilingual?: MultilingualTurn | null;
}): PreviewDecision {
  const { settings } = input;
  const question = textForRules(input.question, input.multilingual);
  // A request for a person, as the runtime decides a conversation's first
  // one (handoffPolicy.ts): 'immediate' hands over; 'assist_first' and
  // 'adaptive' make one attempt instead, unless the visitor rejects the AI
  // or no attempt is allowed. The strategy then only grades the evidence.
  const asksForPerson = input.multilingual
    ? resolveHumanRequestInAnyLanguage({
      text: input.question, configuredKeywords: settings.handoff_keywords || [], understood: input.multilingual.understanding,
    }).explicit
    : isHumanRequest(question, settings.handoff_keywords || []);
  const assistFirst = settings.handoff_on_human_request
    && asksForPerson
    && decideHandoff({
      policy: resolveHandoffPolicy(settings),
      explicitHumanRequest: true,
      visitorText: question,
      memory: { handoffRequestCount: 0, assistAttemptCount: 0, resolutionAttempts: [], failedResources: [] },
      maxAssistAttempts: resolveMaxAssistAttempts(settings),
    }).kind !== 'handoff';
  const strategy = decideStrategy({
    settings: assistFirst ? { ...settings, handoff_on_human_request: false } : settings,
    question,
    sources: input.sources,
    clarificationAttemptCount: 0,
    hybridUsed: input.hybridUsed,
    ...firstTurnSignals(question, input.topicMatched === true),
  });
  // Asked for in a language the strategy's own words do not know.
  if (input.multilingual && asksForPerson && settings.handoff_on_human_request && !assistFirst && !strategy.handoffRequired) {
    return { action: 'handoff', reason: 'human_request', confidence: strategy.confidence, strategy };
  }
  return {
    action: strategy.handoffRequired ? 'handoff' : strategy.decisionType === 'no_answer_silent' ? 'no_answer' : 'answer',
    reason: strategy.reason,
    confidence: strategy.confidence,
    strategy,
  };
}

export interface PreviewSourceRow {
  id: string;
  kind: 'qna' | 'kb_article';
  /** What the source really is: a page, a file, a learned answer… (`kind` keeps its two values). */
  sourceType: string;
  title: string;
  slug: string | null;
  locale: string | null;
  score: number;
}

export function previewSourceRows(sources: RetrievedSource[]): PreviewSourceRow[] {
  return sources.map((s) => ({
    id: s.id,
    kind: s.kind,
    sourceType: (s as { source_type?: string | null }).source_type || s.kind,
    title: s.title,
    slug: s.slug ?? null,
    locale: s.locale ?? null,
    score: Number(s.score.toFixed(3)),
  }));
}
