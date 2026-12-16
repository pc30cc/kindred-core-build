/**
 * AI FAILOVER — Core-side policy and error type (docs/operations/AI_MODELS.md).
 *
 * The loop itself lives in runOneCompletion (./index.ts), inside the
 * idempotency memo and the one billing Run of the operation. This module
 * holds what the loop decides with:
 *
 *  - failoverPolicyFor(request): deadline and attempt cap. Interactive
 *    callers (visitor turn, Say-now, operator assist, playground) get 40 s /
 *    3 attempts; background callers (KB worker, test harness and regression,
 *    Brand Radar, nudge) 90 s / 4.
 *  - classifyAttemptError(err): the shared classifier (shared/ai/failover.ts)
 *    fed from an AiRuntimeError's typed fields, or an AiBillingError.
 *  - AiFailoverError: every attempt of the route failed. It IS an
 *    AiRuntimeError with code `provider_error`, so existing catch blocks keep
 *    working, and it carries every attempt.
 */
import {
  classifyFailure,
  verdictFor,
  type AiFailureClass,
  type AiFailureVerdict,
} from '../../../shared/ai/failover.js';
import { readBoundedEnvInt } from '../../../shared/ai/policy.js';
import type { AIRequest } from '../../../shared/ai/types.js';
import { AiRuntimeError } from './runtimeClient.js';
import { AiBillingError } from '../ai-billing/errors.js';

export interface FailoverPolicy {
  /** Provider calls at most (skipped, unpriced entries do not count). */
  maxAttempts: number;
  /** Wall clock for the whole logical call, every attempt included. */
  deadlineMs: number;
  kind: 'interactive' | 'background';
}

export const INTERACTIVE_FAILOVER: FailoverPolicy = {
  kind: 'interactive',
  maxAttempts: readBoundedEnvInt('AI_FAILOVER_INTERACTIVE_MAX_ATTEMPTS', 3, 1, 6),
  deadlineMs: readBoundedEnvInt('AI_FAILOVER_INTERACTIVE_DEADLINE_MS', 40_000, 5_000, 120_000),
};

export const BACKGROUND_FAILOVER: FailoverPolicy = {
  kind: 'background',
  maxAttempts: readBoundedEnvInt('AI_FAILOVER_BACKGROUND_MAX_ATTEMPTS', 4, 1, 8),
  deadlineMs: readBoundedEnvInt('AI_FAILOVER_BACKGROUND_DEADLINE_MS', 90_000, 5_000, 300_000),
};

/** Billing entry points nobody waits on in real time. */
const BACKGROUND_ENTRY_POINTS = new Set([
  'kb_index',
  'kb_article_generate',
  'agent_test_harness',
  'ai_regression',
  'brand_radar_ai_visibility',
  'proactive_nudge',
]);

/** Below this much time left, no new attempt is started. */
export const MIN_ATTEMPT_MS = 3_000;

export function failoverPolicyFor(
  request: Pick<AIRequest, 'billing'> & { latencyClass?: 'interactive' | 'background' },
  runEntryPoint?: string | null,
): FailoverPolicy {
  if (request.latencyClass === 'background') return BACKGROUND_FAILOVER;
  if (request.latencyClass === 'interactive') return INTERACTIVE_FAILOVER;
  const entryPoint = request.billing?.entryPoint || runEntryPoint || '';
  return BACKGROUND_ENTRY_POINTS.has(entryPoint) ? BACKGROUND_FAILOVER : INTERACTIVE_FAILOVER;
}

/** The shared verdict for one failed attempt. */
export function classifyAttemptError(err: unknown): AiFailureVerdict {
  if (err instanceof AiBillingError) return verdictFor('billing');
  if (err instanceof AiRuntimeError) {
    return classifyFailure({
      code: err.code,
      message: err.message,
      errorClass: err.errorClass,
      providerStatus: err.providerStatus,
      providerCode: err.providerCode,
    });
  }
  // Anything else (a bug, a mocked plain Error) is not the model's fault.
  return verdictFor('infrastructure');
}

/** One attempt (or skip) of a logical call, as logged in ai_usage_logs.metadata.attempts. */
export interface AiAttemptRecord {
  provider: string;
  model: string;
  /** 'ok' for the attempt that answered. */
  class: AiFailureClass | 'ok';
  /** Provider HTTP status when the runtime reported one. */
  status?: number;
  ms: number;
}

/** Every attempt of the route failed (or the deadline / attempt cap ran out). */
export class AiFailoverError extends AiRuntimeError {
  readonly attempts: AiAttemptRecord[];
  readonly lastError: unknown;
  constructor(attempts: AiAttemptRecord[], lastError: unknown) {
    const last = lastError as { message?: unknown } | null;
    const lastMessage = typeof last?.message === 'string' && last.message ? last.message : 'provider call failed';
    const tried = attempts.filter((a) => a.class !== 'unpriced').length;
    super(
      'provider_error',
      tried > 1 ? `All ${tried} AI attempts failed; last: ${lastMessage}` : lastMessage,
      lastError instanceof AiRuntimeError
        ? {
            httpStatus: lastError.httpStatus,
            providerStatus: lastError.providerStatus,
            providerCode: lastError.providerCode,
            errorClass: lastError.errorClass,
          }
        : {},
    );
    this.name = 'AiFailoverError';
    this.attempts = attempts;
    this.lastError = lastError;
  }

  /** "provider/model" of every model actually called, in order. */
  attemptedModels(): string[] {
    return this.attempts.filter((a) => a.class !== 'unpriced').map((a) => `${a.provider}/${a.model}`);
  }
}

export function isAiFailoverError(err: unknown): err is AiFailoverError {
  return err instanceof AiFailoverError;
}
