/**
 * The language a message is answered in, and what it says to the rules and the
 * search, for the paths outside a visitor's turn: "Say now", the operator's
 * draft, the Playground and the test cases. The same rule and the same reading
 * as the turn's own (engine/contextStage.ts, docs/visitor-widget/P2E.md §3).
 *
 * null everywhere means the AI answers in today's languages: the caller's own
 * rule decides, as before, and nothing more is read or paid for.
 */
import { randomUUID } from 'node:crypto';
import type { ServerConfig } from '../../config.js';
import type { AIConfig } from '../../../shared/ai/types.js';
import type { AiRunContext } from '../ai-billing/runContext.js';
import type { AgentSettings } from './settings.js';
import {
  NOT_UNDERSTOOD, RULED_LANGUAGES, answerLanguageOf, understandingNeeded,
  type AnswerLanguageSource, type TurnUnderstanding,
} from '../../../shared/answerLanguage.js';
import { requestedAnswerLanguage } from '../../../shared/answerLanguageRequest.js';
import { resolveVisitorLanguage } from '../../../shared/visitorLanguages.js';
import { getServiceClient } from '../../supabase.js';
import { getPlatformAllowedLocales } from '../platformRegion.js';
import { resolveAnswerLanguages, type MultilingualTurn } from './answerLanguages.js';
import { detectInputLanguageDetailed } from './language.js';
import { beyondRules } from './ownerText.js';
import { pinnedAnswerLocale, visitorAllowList } from './replyLanguage.js';

/**
 * What the hand-written rules (English, Persian and Turkish word lists) read
 * of a message: the message itself, or what it says in English when it is in
 * another language and the AI understood it.
 */
export function textForRules(question: string, multilingual: MultilingualTurn | null | undefined): string {
  const { english, language } = multilingual?.understanding ?? {};
  return english && !RULED_LANGUAGES.includes(language ?? '') ? english : question;
}

/** `conversations.metadata`: the language the visitor asked to be answered in (engine/understandingStep.ts). */
export const REPLY_LANGUAGE_KEY = 'ai_reply_language';

async function askedBefore(config: ServerConfig, workspaceId: string, conversationId: string | null | undefined): Promise<string | null> {
  if (!conversationId) return null;
  try {
    const { data } = await getServiceClient(config).from('conversations').select('metadata').eq('id', conversationId).eq('workspace_id', workspaceId).maybeSingle();
    const asked = (data as { metadata?: Record<string, unknown> | null } | null)?.metadata?.[REPLY_LANGUAGE_KEY];
    return typeof asked === 'string' ? asked : null;
  } catch {
    return null;
  }
}

export interface MessageLanguage {
  /** The workspace answers in this one whatever is written (`reply_language`), or null. */
  pinned: string | null;
  /** The answer's language, or null: today's rule decides. `sure`: the message says it itself, or it is a fixed one. */
  decide(understood?: TurnUnderstanding | null): { language: string; sure: boolean } | null;
  /** A model has to read the message before the rules and the search can. */
  needed: boolean;
  /** One small call inside `run`; never throws, and never made without a run. */
  understand(run: { ctx: AiRunContext | null; aiConfig: AIConfig | null; requestId?: string }): Promise<TurnUnderstanding>;
  /** What the prompt, the search and the check ask for (ContextStageResult.multilingual). */
  turn(locale: string, understood: TurnUnderstanding): MultilingualTurn;
}

const SURE: readonly AnswerLanguageSource[] = ['pinned', 'requested', 'certain', 'understood', 'detected'];

export async function messageLanguage(config: ServerConfig, input: {
  workspaceId: string;
  settings: AgentSettings;
  /** The conversation they are of, when there is one. */
  conversationId?: string | null;
  /** The visitor's messages, oldest first; the last one is answered. */
  texts: readonly string[];
  /** The answer's language when the caller fixes it (a test case). */
  fixed?: string | null;
  /** What the visitor reads the widget in, or the nearest thing the caller knows. */
  uiLanguage?: string | null;
}): Promise<MessageLanguage | null> {
  const { workspaceId, settings } = input;
  if (settings.multilingual_answers !== true) return null;
  const today = visitorAllowList(settings.allowed_locales, await getPlatformAllowedLocales(config).catch(() => [] as string[]));
  const { languages, effective } = await resolveAnswerLanguages(config, workspaceId, settings, today);
  if (!effective) return null;

  const fixed = resolveVisitorLanguage(input.fixed);
  const workspacePin = await pinnedAnswerLocale(config, workspaceId, settings, languages);
  const pinned = fixed && languages.includes(fixed) ? fixed : workspacePin;
  const written = input.texts.filter((t) => t.trim());
  const text = written[written.length - 1] ?? '';
  const detectedIn = (body: string) => detectInputLanguageDetailed(body, { allowedLocales: [...today] });
  const detected = detectedIn(text);
  // What an earlier message of theirs says by itself.
  const earlier = [...written.slice(0, -1)].reverse()
    .map((body) => answerLanguageOf({ answerLanguages: languages, text: body, detected: detectedIn(body) })?.language)
    .find(Boolean) ?? null;
  const { knowledgeLanguages: languagesOf, writtenKnowledgeLanguages } = await import('./knowledgeLanguages.js');
  const knowledge = await languagesOf(config, workspaceId);
  const writtenIn = await writtenKnowledgeLanguages(config, workspaceId);
  // The latest message that asks for a language, else what the conversation remembers.
  const asked = [...written].reverse().map(requestedAnswerLanguage).find(Boolean)
    ?? await askedBefore(config, workspaceId, input.conversationId);

  return {
    pinned: workspacePin,
    decide(understood) {
      const decided = answerLanguageOf({ answerLanguages: languages, pinned, requested: understood?.replyIn ?? asked, text, detected, understood, earlier, uiLanguage: input.uiLanguage });
      return decided && { language: decided.language, sure: SURE.includes(decided.source) };
    },
    needed: understandingNeeded({ text, detected, knowledgeLanguages: writtenIn }),
    async understand({ ctx, aiConfig, requestId }) {
      if (!ctx || !aiConfig) return { ...NOT_UNDERSTOOD, source: 'local' };
      const { understandVisitorMessage } = await import('./understand.js');
      return understandVisitorMessage(config, {
        workspaceId, question: text, previousVisitorText: written[written.length - 2] ?? null,
        knowledgeLanguages: knowledge, aiConfig, runCtx: ctx, requestId: requestId ?? `${ctx.runId}:understand`,
      });
    },
    turn: (locale, understanding) => ({ languages, beyondRules: beyondRules(locale), understanding, knowledgeLanguages: knowledge }),
  };
}

export interface TestRun {
  ctx: AiRunContext | null;
  close(failure?: string | null): Promise<void>;
}

/**
 * One billing Run for a test that calls the model more than once (its reading
 * of the message, the answer, a second attempt). No run (the credit is out, or
 * the ledger is down) is null: the answer's own call then opens one and says why.
 */
export async function openTestRun(config: ServerConfig, input: {
  workspaceId: string; entryPoint: string; text: string; aiConfig: AIConfig;
}): Promise<TestRun> {
  const [{ beginAiRunGuarded, settleAiRun, failAiRun }, { routeEntriesOf }] = await Promise.all([
    import('../ai-billing/runContext.js'), import('../ai/routing.js'),
  ]);
  const { workspaceId, entryPoint, text, aiConfig } = input;
  const nonce = randomUUID();
  const ctx = await beginAiRunGuarded(config, {
    workspaceId,
    operationKey: `standalone:${entryPoint}:${nonce}`,
    payload: { workspaceId, text, model: aiConfig.model, nonce },
    entryPoint,
    estimate: {
      promptChars: text.length + 12_000,
      maxTokens: 600,
      provider: aiConfig.provider,
      model: aiConfig.model,
      candidates: routeEntriesOf(aiConfig).slice(1).map((e) => ({ provider: e.provider, model: e.model })),
    },
  }).catch(() => null);
  let closed = false;
  return {
    ctx,
    async close(failure) {
      if (!ctx || closed) return;
      closed = true;
      try {
        // What was used is paid for, whatever became of the answer; nothing used costs nothing.
        if (ctx.stepSeq > 0 && !failure) await settleAiRun(config, ctx);
        else await failAiRun(config, ctx, failure || 'no_billable_usage');
      } catch (err) {
        console.error('[ai-billing] test run not closed:', ctx.runId, err instanceof Error ? err.message : String(err));
      }
    },
  };
}
