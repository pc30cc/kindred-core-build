/**
 * AI Agent engine — the part of the context stage that runs only while the AI
 * answers in more than the region's languages (docs/visitor-widget/P2E.md §3):
 * what the visitor's message says, and the language it is answered in.
 *
 * The conversation's state is read first, and the turn's own decision
 * (runtimePolicy.ts) asked once, so that no model is called for a turn that
 * will say nothing: a person holds the chat, the AI is paused, a limit is
 * reached, the visitor has written on. One whose own words plainly ask for a
 * person, and which hands over at once, is not read either. Without a billing Run (no credit, no priced model) there is no call
 * either. Loaded by contextStage.ts only when the workspace has it on.
 */
import type { ServerConfig } from '../../../config.js';
import {
  NOT_UNDERSTOOD, answerLanguageOf, suggestedLanguage, understandingNeeded,
  type AnswerLanguageSource, type TurnUnderstanding,
} from '../../../../shared/answerLanguage.js';
import { personRequest } from '../../../../shared/aiHumanRequestPhrases.js';
import { requestedAnswerLanguage } from '../../../../shared/answerLanguageRequest.js';
import { certainLanguage } from '../../../../shared/translationLanguage.js';
import { resolveVisitorLanguage } from '../../../../shared/visitorLanguages.js';
import { resolveAIConfig } from '../../ai/index.js';
import type { MultilingualTurn } from '../answerLanguages.js';
import { getOperatorAvailability } from '../availability.js';
import { holderOfState } from '../conversationHold.js';
import { patchConversationMetadata } from '../../conversationMetadata.js';
import { getConversationState } from '../conversationState.js';
import { checkGenerationFreshness } from '../freshness.js';
import { decideHandoff, resolveHandoffPolicy, resolveMaxAssistAttempts } from '../handoffPolicy.js';
import { resolveHumanRequestSignal } from '../humanRequest.js';
import { knowledgeLanguages, writtenKnowledgeLanguages } from '../knowledgeLanguages.js';
import { detectInputLanguageDetailed } from '../language.js';
import { earlierWrittenLanguage, pinnedAnswerLocale, readVisitorTrail } from '../replyLanguage.js';
import { REPLY_LANGUAGE_KEY } from '../messageLanguage.js';
import { workspaceLocaleBeyondRegion } from '../workspaceLanguage.js';
import { decideRuntime } from '../runtimePolicy.js';
import { understandVisitorMessage } from '../understand.js';
import { readWorkingMemory } from '../workingMemory.js';
import type { MaybeRunInput } from './types.js';
import type { PreflightResult } from './preflightStage.js';

/** Whether the turn ends with the message itself: it asks for a person beyond doubt, and the owner's policy hands over now. */
function handsOverAtOnce(turn: {
  settings: PreflightResult['settings'];
  state: Awaited<ReturnType<typeof getConversationState>>;
  question: string;
  /** One of the phrases of every visitor language, with nothing in it that could mean the product. */
  sure: boolean;
  forced: boolean;
}): boolean {
  const { settings, state, question } = turn;
  if (turn.forced || settings.handoff_on_human_request !== true || holderOfState(state, settings) !== null) return false;
  if (!turn.sure && !resolveHumanRequestSignal({ text: question, configuredKeywords: settings.handoff_keywords || [] }).explicit) return false;
  return decideHandoff({
    policy: resolveHandoffPolicy(settings), explicitHumanRequest: true, visitorText: question,
    memory: readWorkingMemory(state._metadata), maxAssistAttempts: resolveMaxAssistAttempts(settings),
  }).kind === 'handoff';
}

export interface UnderstoodTurn {
  turn: Omit<MultilingualTurn, 'beyondRules'>;
  /** The answer's language, or null: today's rule decides. */
  answer: { language: string; source: AnswerLanguageSource } | null;
  /** The language the message itself is in, as far as it says one. */
  written: string | null;
  state: Awaited<ReturnType<typeof getConversationState>>;
  availability: Awaited<ReturnType<typeof getOperatorAvailability>>;
}

export async function understandTurn(config: ServerConfig, input: MaybeRunInput, pre: PreflightResult, args: {
  question: string;
  /** What the AI answers in (answerLanguages.ts). */
  languages: readonly string[];
  /** What it answered in before: the region's languages. */
  today: readonly string[];
  workspaceLocale: string;
}): Promise<UnderstoodTurn> {
  const { workspaceId, conversationId, visitorMessageId } = input;
  const { question, languages, today } = args;
  const { settings, decisionTimeline } = pre;
  const [state, availability, trail, known, writtenIn, fixed, own] = await Promise.all([
    getConversationState(config, workspaceId, conversationId, settings),
    getOperatorAvailability(config, workspaceId, input.shownLocale || 'en'),
    readVisitorTrail(config, conversationId, visitorMessageId),
    knowledgeLanguages(config, workspaceId),
    writtenKnowledgeLanguages(config, workspaceId),
    pinnedAnswerLocale(config, workspaceId, settings, languages),
    // Null but in a WebYar workspace that is not Persian.
    workspaceLocaleBeyondRegion(config, workspaceId, args.workspaceLocale || null),
  ]);

  // A channel in the region's own language shows it for want of another: it
  // gives way to a workspace that has its own.
  const channel = own && today.includes(resolveVisitorLanguage(input.locale)) ? null : input.locale;
  const offered = (tag: string | null | undefined) => {
    const id = resolveVisitorLanguage(tag);
    return id && languages.includes(id) ? id : null;
  };
  const pinned = // The bot's /start stands for a line of our own, in the language the channel shows.
    fixed ?? (input.menuTap ? offered(channel) ?? own : null);

  const detected = detectInputLanguageDetailed(question, { allowedLocales: today });
  let understanding: TurnUnderstanding = NOT_UNDERSTOOD;
  if (!input.menuTap && understandingNeeded({ text: question, detected, knowledgeLanguages: writtenIn })) {
    const asks = personRequest(question);
    // What the phrase itself says of its language: the widget's when it is one of them.
    const reads = resolveVisitorLanguage(input.uiLanguage || trail.uiLanguage);
    const spoken = !asks ? null : asks.languages.includes(reads) ? reads : asks.languages.length === 1 ? asks.languages[0] : null;
    understanding = { ...NOT_UNDERSTOOD, language: spoken, source: 'local' };
    const decision = decideRuntime({ settings, state, availability, visitorText: question, operatorForcedReply: input.operatorReplyNow === true });
    const speaks = decision.action !== 'skip' && decision.reason !== 'human_already_joined' && holderOfState(state, settings) !== 'person'
      && !handsOverAtOnce({ settings, state, question, sure: asks?.sure === true, forced: input.operatorReplyNow === true })
      // The visitor may have written on, or a colleague answered, since this message.
      && (await checkGenerationFreshness(config, {
        workspaceId, conversationId, visitorMessageId, checkpoint: 'pre_generation',
        audience: decision.canAutoReply ? 'visitor' : 'operator', settings, assignedTo: state.assignedTo,
      })).fresh;
    const aiConfig = speaks && input.runCtx ? await resolveAIConfig(config, workspaceId).catch(() => null) : null;
    if (aiConfig && input.runCtx) {
      understanding = await understandVisitorMessage(config, {
        workspaceId, question, previousVisitorText: trail.earlier[0] ?? null, knowledgeLanguages: known, aiConfig,
        runCtx: input.runCtx,
        // The Run is the same for a retry of this turn, so the call is too.
        requestId: `${input.runCtx.runId}:understand`,
      });
      if (understanding.source === 'failed') understanding = { ...understanding, language: spoken };
      decisionTimeline.push(understanding.source === 'model' ? 'message_understood' : 'message_not_understood');
    }
  }

  const uiLanguage = input.uiLanguage || trail.uiLanguage;
  // Asked for in this message, else in an earlier one: it holds until another is asked for.
  const now = offered(understanding.source === 'model' ? understanding.replyIn : requestedAnswerLanguage(question));
  const before = state._metadata?.[REPLY_LANGUAGE_KEY];
  if (now && now !== before) await patchConversationMetadata(config, conversationId, { [REPLY_LANGUAGE_KEY]: now }, workspaceId);
  const answer = answerLanguageOf({
    answerLanguages: languages, pinned, requested: now ?? (typeof before === 'string' ? before : null), text: question, detected, understood: understanding,
    earlier: earlierWrittenLanguage(trail.earlier, today, uiLanguage), channel, uiLanguage,
  });
  const written = certainLanguage(question) || understanding.language || suggestedLanguage(question, detected, uiLanguage);
  return {
    turn: { languages, understanding, knowledgeLanguages: known },
    answer, written, state, availability,
  };
}
