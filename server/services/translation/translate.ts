/**
 * One text into one language (docs/visitor-widget/P2B.md §5.2 and §7): the
 * claim, the model's call inside a billing run of its own, and the stored
 * outcome.
 *
 * The route, the failover, the prices and the allowance are the platform's
 * (services/ai, services/ai-billing); nothing here names a provider or a
 * model, and there is no tariff of its own. One try of one translation is one
 * run (translationRunKey): a repeated request finds the stored row and never
 * comes here, and a worker that went away is judged by that run in the claim.
 *
 * The outcome is stored before the run is settled: a server that stops in
 * between leaves a stored translation and a run that recovery settles, never
 * a counted use without its text. Logs hold ids, tries and codes, never a text.
 */
import type { ServerConfig } from '../../config.js';
import { ROUTING_LIMITS } from '../../../shared/ai/modelRouting.js';
import {
  MESSAGE_TRANSLATION_ENTRY_POINT,
  TRANSLATION_LIMITS,
  translationMaxTokens,
  translationRunKey,
  type TranslationFailure,
} from '../../../shared/messageTranslation.js';
import { certainLanguage, certainThroughout, sameLanguage } from '../../../shared/translationLanguage.js';
import { hasWordsToTranslate, protectText, readableParts, restoreText, splitQuote, withoutQuotes, type ProtectedText } from '../../../shared/translationProtect.js';
import { AiBillingError } from '../ai-billing/errors.js';
import { beginAiRunGuarded, failAiRun, settleAiRun, type AiRunContext } from '../ai-billing/runContext.js';
import { executeAICompletionWithConfig, failoverPolicyFor, resolveAIConfig, routeEntriesOf } from '../ai/index.js';
import { routeFailoverOf, type RoutedAIConfig } from '../ai/routing.js';
import { AiRuntimeError } from '../ai/runtimeClient.js';
import { memberLimitKey } from '../../lib/workspaceId.js';
import { TRANSLATION_SYSTEM_PROMPT, readTranslationAnswer, translationPrompt } from './prompt.js';
import {
  answersRequest,
  claimTranslation,
  directionOf,
  finishTranslation,
  type FinishedTranslation,
  type TranslationRow,
  type TranslationWork,
} from './store.js';

// ─── A member's limit ─────────────────────────────────────────────────────

const windows = new Map<string, { count: number; startedAt: number }>();

/** One translation of a member's window; null at the limit. The returned function gives it back. */
function takeSlot(key: string): (() => void) | null {
  const now = Date.now();
  let window = windows.get(key);
  if (!window || now - window.startedAt > TRANSLATION_LIMITS.memberWindowSeconds * 1000) {
    if (windows.size > 5_000) windows.clear();
    window = { count: 0, startedAt: now };
    windows.set(key, window);
  }
  if (window.count >= TRANSLATION_LIMITS.memberTranslations) return null;
  const taken = window;
  taken.count += 1;
  return () => { taken.count -= 1; };
}

/** Test-only: every member starts a new window. */
export function __resetTranslationLimits(): void {
  windows.clear();
}

// ─── One translation ──────────────────────────────────────────────────────

export type TranslationOutcome =
  /** `worked`: this call claimed it (otherwise it was there, or another worker has it). */
  | { kind: 'row'; row: TranslationRow; worked: boolean }
  | { kind: 'attempts_used'; row: TranslationRow }
  /** The text changed or went away meanwhile: nothing is stored, nobody is told it is ready. */
  | { kind: 'gone' }
  /** The member's limit: nothing was claimed. */
  | { kind: 'limited' };

/**
 * Translates `work` unless `prior`, its stored row, already answers. Texts
 * over TRANSLATION_LIMITS.textChars are the callers' to refuse. Throws only
 * when the database cannot be read or written.
 */
export async function translateOne(
  config: ServerConfig,
  work: TranslationWork,
  opts: { prior: TranslationRow | null | undefined; retry: boolean },
): Promise<TranslationOutcome> {
  const { prior, retry } = opts;
  const stored = prior?.status;
  if (answersRequest(prior, retry)) return { kind: 'row', row: prior, worked: false };

  // A reply's quote of what it answers is not the operator's to translate: it
  // decides nothing, no model sees it (it names the visitor), and it is back
  // above the translation as it was.
  const reply = directionOf(work) === 'outbound';
  const { quote, own } = reply ? splitQuote(work.text) : { quote: '', own: work.text };
  const words = reply ? withoutQuotes(own) : own;
  const parts = protectText(own, { quotes: reply });
  // What needs no model: no words, or words that prove they are in the target
  // language already (a person's "translate anyway" asks the model all the same).
  let skip: FinishedTranslation | null = null;
  if (!hasWordsToTranslate(parts)) {
    skip = { status: 'skipped', skip_reason: 'nothing_to_translate', source_language: null };
  } else if (!retry) {
    const language = work.sourceLanguage ?? certainThroughout(words);
    if (sameLanguage(language, work.targetLanguage)) skip = { status: 'skipped', skip_reason: 'same_language', source_language: language };
  }

  // What asks no model is free, also of the limit. Replies have a window of
  // their own: reading many chats never keeps a member from answering one.
  const giveBack = skip ? () => undefined : takeSlot(`${memberLimitKey(work.workspaceId, work.actorId)}:${reply ? 'replies' : 'messages'}`);
  if (!giveBack) return { kind: 'limited' };

  // Read before the claim: its deadline decides how long the claim is held.
  const route = skip ? null : await resolveAIConfig(config, work.workspaceId).catch(() => null);
  let claim: Awaited<ReturnType<typeof claimTranslation>>;
  try {
    claim = await claimTranslation(config, work, { retry, leaseSeconds: leaseSeconds(route) });
  } catch (err) {
    giveBack();
    throw err;
  }
  if (claim.outcome !== 'claimed') giveBack();
  if (claim.outcome === 'gone') return { kind: 'gone' };
  if (claim.outcome === 'attempts_used') return { kind: 'attempts_used', row: claim.row };
  if (claim.outcome === 'existing') return { kind: 'row', row: claim.row, worked: false };

  const startedAt = Date.now();
  const asked = skip
    ? { result: skip, close: async () => undefined }
    : await askModel(config, claim.row, work, { quote, words, parts }, route, retry && stored === 'skipped');
  let row: TranslationRow | null;
  try {
    row = await storeOutcome(config, claim.row, asked.result);
  } finally {
    await asked.close();
  }
  console.info('[translation]', JSON.stringify({
    id: claim.row.id, attempt: claim.row.attempt, direction: claim.row.direction, status: row?.status ?? 'dropped',
    ...(row?.error_code ? { error: row.error_code } : {}), ms: Date.now() - startedAt,
  }));
  return row ? { kind: 'row', row, worked: true } : { kind: 'gone' };
}

/**
 * How long the claim is this worker's: past the longest the route lets a call
 * take, so that a slow answer is never taken for a lost one and asked for (and
 * paid) again.
 */
function leaseSeconds(route: RoutedAIConfig | null): number {
  const deadlineMs = (route && routeFailoverOf(route)?.interactive_deadline_ms) || failoverPolicyFor({ latencyClass: 'interactive' }).deadlineMs;
  return Math.max(TRANSLATION_LIMITS.leaseSeconds, Math.ceil(Math.min(deadlineMs, ROUTING_LIMITS.interactive[1]) / 1000) + 60);
}

/** Stores the outcome; a text the database does not take is an answer that was lost, said so. */
async function storeOutcome(config: ServerConfig, claimed: TranslationRow, result: FinishedTranslation): Promise<TranslationRow | null> {
  try {
    return await finishTranslation(config, claimed, result);
  } catch (err) {
    if (result.status !== 'ready') throw err;
    return finishTranslation(config, claimed, { status: 'failed', error_code: 'answer_lost' });
  }
}

// ─── The model ────────────────────────────────────────────────────────────

function failureOf(err: unknown): TranslationFailure {
  if (err instanceof AiBillingError && (err.code === 'ai_allowance_exhausted' || err.code === 'billing_rate_not_configured')) return err.code;
  return 'ai_unavailable';
}

/** A text by its letters and digits alone: other spaces, signs or capitals are no translation. */
const letters = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/⟦\s*(\p{Nd}+)[^⟦⟧]*⟧/gu, '$1').replace(/[^\p{L}\p{N}]+/gu, '');

/** One try: its run, one completion (the platform's failover inside), and what the answer comes to. Never throws. */
async function askModel(
  config: ServerConfig,
  claimed: TranslationRow,
  work: TranslationWork,
  /** The reply's quote, its words without any, and what of them the model sees. */
  { quote, words, parts }: { quote: string; words: string; parts: ProtectedText },
  route: RoutedAIConfig | null,
  /** The person asked for a translation of a text that was found to need none. */
  anyway: boolean,
): Promise<{ result: FinishedTranslation; close: () => Promise<void> }> {
  const failed = (error_code: TranslationFailure): FinishedTranslation => ({ status: 'failed', error_code });
  if (!route) return { result: failed('ai_unavailable'), close: async () => undefined };

  const runKey = translationRunKey(claimed.id, claimed.attempt);
  const prompt = translationPrompt({ target: work.targetLanguage, source: work.sourceLanguage, text: parts.text });
  const maxTokens = translationMaxTokens(work.text.length);
  let run: AiRunContext | null = null;
  let failure: string | null = null;
  // Settled whenever the model was used, also for an answer that was no use.
  const close = async (): Promise<void> => {
    if (!run) return;
    try {
      if (run.stepSeq > 0) await settleAiRun(config, run);
      else await failAiRun(config, run, failure ?? 'no_billable_usage');
    } catch (err) {
      console.error('[translation] run not closed:', run.runId, err instanceof Error ? err.message : err);
    }
  };

  try {
    const entries = routeEntriesOf(route).map((e) => ({ provider: e.provider, model: e.model }));
    run = await beginAiRunGuarded(config, {
      workspaceId: work.workspaceId,
      conversationId: work.conversationId,
      channel: 'widget',
      entryPoint: MESSAGE_TRANSLATION_ENTRY_POINT,
      operationKey: runKey,
      payload: { operation: claimed.operation_key, attempt: claimed.attempt },
      estimate: {
        promptChars: prompt.length + TRANSLATION_SYSTEM_PROMPT.length,
        maxTokens,
        ...entries[0],
        candidates: entries.slice(1),
      },
    });
    const answer = await executeAICompletionWithConfig(config, route, {
      workspaceId: work.workspaceId,
      systemPrompt: TRANSLATION_SYSTEM_PROMPT,
      prompt,
      jsonMode: true,
      temperature: 0,
      maxTokens,
      requestId: runKey,
      latencyClass: 'interactive',
      billing: {
        entryPoint: MESSAGE_TRANSLATION_ENTRY_POINT,
        operationKey: runKey,
        conversationId: work.conversationId,
        channel: 'widget',
      },
    }, run ?? undefined);

    const read = answer.finishReason === 'length' ? null : readTranslationAnswer(answer.text || '');
    if (!read) return { result: failed('invalid_answer'), close };
    // The text came back as it was. In the target language already, that is the
    // answer; where its own words say another language, nothing was translated.
    const proved = certainLanguage(words);
    const namesTarget = sameLanguage(read.sourceLanguage, work.targetLanguage);
    if (letters(read.text) === letters(parts.text)) {
      if (proved && !sameLanguage(proved, work.targetLanguage)) return { result: failed('invalid_answer'), close };
      if (namesTarget && !work.sourceLanguage && !anyway) {
        return { result: { status: 'skipped', skip_reason: 'same_language', source_language: read.sourceLanguage }, close };
      }
    }
    const text = restoreText(read.text, readableParts(parts, work.targetLanguage));
    if (text === null) return { result: failed('protected_text_changed'), close };
    if (quote.length + text.length > TRANSLATION_LIMITS.resultChars) return { result: failed('invalid_answer'), close };
    // (A small model may name the target where the source was asked for: a text
    // that came back changed was in another language, whatever its name.)
    const source = work.sourceLanguage ?? (namesTarget ? proved : read.sourceLanguage);
    return { result: { status: 'ready', translated_text: quote + text, source_language: source }, close };
  } catch (err) {
    const error = failureOf(err);
    failure = err instanceof AiBillingError || err instanceof AiRuntimeError ? err.code : error;
    // A provider's message may quote the text: its code only.
    console.warn('[translation] no answer:', claimed.id, claimed.attempt, failure);
    return { result: failed(error), close };
  }
}
