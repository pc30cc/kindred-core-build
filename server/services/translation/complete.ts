/**
 * One text, one completion, one billing run: the way every translation asks
 * the model (docs/visitor-widget/P2B.md §7, docs/visitor-widget/P2D.md §7).
 * The messages of a conversation (translate.ts) and the workspace's own texts
 * (services/contentTranslation) both come here; what is asked, how the answer
 * is judged and where it is stored stays with them.
 *
 * The route, the failover, the prices and the allowance are the platform's
 * (services/ai, services/ai-billing); nothing here names a provider or a
 * model, and there is no tariff of its own. `runKey` is one try of one text:
 * whoever calls has claimed it first, and stores the outcome BEFORE `close()`,
 * so that a server that stops in between leaves a stored translation and a run
 * that recovery settles, never a counted use without its text. Logs hold ids
 * and codes, never a text.
 */
import type { ServerConfig } from '../../config.js';
import { ROUTING_LIMITS } from '../../../shared/ai/modelRouting.js';
import { TRANSLATION_LIMITS, type TranslationFailure } from '../../../shared/messageTranslation.js';
import { AiBillingError } from '../ai-billing/errors.js';
import { beginAiRunGuarded, failAiRun, settleAiRun, type AiRunContext } from '../ai-billing/runContext.js';
import { executeAICompletionWithConfig, failoverPolicyFor, routeEntriesOf } from '../ai/index.js';
import { routeFailoverOf, type RoutedAIConfig } from '../ai/routing.js';
import { AiRuntimeError } from '../ai/runtimeClient.js';
import { readTranslationAnswer } from './prompt.js';

export interface CompleteTranslationInput {
  workspaceId: string;
  /** The run's operation key: one try of one text. */
  runKey: string;
  /** `billing.entryPoint` (`aiBilling.entryPoints` names it in the panel). */
  entryPoint: string;
  /** What the run is for, hashed with it. No text. */
  payload: Record<string, unknown>;
  systemPrompt: string;
  prompt: string;
  maxTokens: number;
  /** resolveAIConfig()'s answer, read before the claim (its deadline decides the lease); null = no model. */
  route: RoutedAIConfig | null;
  conversationId?: string | null;
  channel?: string | null;
}

export type TranslationCompletion =
  | { ok: true; text: string; sourceLanguage: string | null }
  | { ok: false; code: TranslationFailure };

/** Asks once (the platform's failover inside). Never throws. Call `close()` after the outcome is stored. */
export async function completeTranslation(
  config: ServerConfig,
  input: CompleteTranslationInput,
): Promise<{ result: TranslationCompletion; close: () => Promise<void> }> {
  const { route, runKey, entryPoint, maxTokens, prompt, systemPrompt } = input;
  const failed = (code: TranslationFailure): TranslationCompletion => ({ ok: false, code });
  if (!route) return { result: failed('ai_unavailable'), close: async () => undefined };

  const where = { conversationId: input.conversationId ?? undefined, channel: input.channel ?? undefined };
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
      workspaceId: input.workspaceId,
      ...where,
      entryPoint,
      operationKey: runKey,
      payload: input.payload,
      estimate: {
        promptChars: prompt.length + systemPrompt.length,
        maxTokens,
        ...entries[0],
        candidates: entries.slice(1),
      },
    });
    const answer = await executeAICompletionWithConfig(config, route, {
      workspaceId: input.workspaceId,
      systemPrompt,
      prompt,
      jsonMode: true,
      temperature: 0,
      maxTokens,
      requestId: runKey,
      latencyClass: 'interactive',
      billing: { entryPoint, operationKey: runKey, ...where },
    }, run ?? undefined);

    const read = answer.finishReason === 'length' ? null : readTranslationAnswer(answer.text || '');
    return { result: read ? { ok: true, ...read } : failed('invalid_answer'), close };
  } catch (err) {
    const error = failureOf(err);
    failure = err instanceof AiBillingError || err instanceof AiRuntimeError ? err.code : error;
    // A provider's message may quote the text: its code only.
    console.warn('[translation] no answer:', runKey, failure);
    return { result: failed(error), close };
  }
}

function failureOf(err: unknown): TranslationFailure {
  if (err instanceof AiBillingError && (err.code === 'ai_allowance_exhausted' || err.code === 'billing_rate_not_configured')) return err.code;
  return 'ai_unavailable';
}

/**
 * How long a claim is its worker's: past the longest the route lets a call
 * take, so that a slow answer is never taken for a lost one and asked for (and
 * paid) again.
 */
export function translationLeaseSeconds(route: RoutedAIConfig | null): number {
  const deadlineMs = (route && routeFailoverOf(route)?.interactive_deadline_ms) || failoverPolicyFor({ latencyClass: 'interactive' }).deadlineMs;
  return Math.max(TRANSLATION_LIMITS.leaseSeconds, Math.ceil(Math.min(deadlineMs, ROUTING_LIMITS.interactive[1]) / 1000) + 60);
}

/** A text by its letters and digits alone: other spaces, signs or capitals are no translation. */
const letters = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/⟦\s*(\p{Nd}+)[^⟦⟧]*⟧/gu, '$1').replace(/[^\p{L}\p{N}]+/gu, '');

/** Whether the answer is the text that was asked about, untranslated. */
export function cameBackUnchanged(answer: string, asked: string): boolean {
  return letters(answer) === letters(asked);
}
