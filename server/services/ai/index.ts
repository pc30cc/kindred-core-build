/**
 * AI orchestration — Core side.
 *
 * PROVIDER NETWORK ISOLATION (non-negotiable):
 *   Core NEVER makes a network request to an AI provider. This file resolves
 *   provider configuration from the database, enforces credits/usage logging,
 *   and delegates every provider call to the AI Runtime service
 *   (`ai-runtime/server.ts`) through server/services/ai/runtimeClient.ts.
 *
 *   The provider implementations themselves live in runtime/ai/providers/**,
 *   deliberately outside `server/**` so this boundary cannot be crossed by an
 *   accidental import. src/test/security/aiProviderIsolation.test.ts fails the
 *   build if Core ever imports them again.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient, type ServiceClient } from '../../supabase.js';
import { redactSecrets } from '../../lib/redactSecrets.js';
import { runtimeComplete, AiRuntimeError } from './runtimeClient.js';
import { withAiIdempotency, newAiRequestId } from './idempotency.js';
import {
  beginAiRunGuarded,
  recordStepUsage,
  settleAiRun,
  failAiRun,
  allocateStepSeq,
  recordFailedAttempt,
  isModelPricedForRun,
  ensureBudgetForAttempt,
  type AiRunContext,
} from '../ai-billing/runContext.js';
import { normalizeUsage } from '../ai-billing/normalize.js';
import { AiBillingError } from '../ai-billing/errors.js';
import { entriesForNeeds, routeEntriesOf, routeFailoverOf, routeSourceOf } from './routing.js';
import { isPluginCryptoConfigured } from '../../lib/pluginCrypto.js';
import {
  failoverPolicyFor,
  classifyAttemptError,
  AiFailoverError,
  MIN_ATTEMPT_MS,
  type AiAttemptRecord,
  type FailoverPolicy,
} from './failover.js';
import { orderByHealth, recordAiFailure, recordAiSuccess, claimAiProbe, aiHealthOf } from './health.js';
import type { AiFailureVerdict } from '../../../shared/ai/failover.js';

export { withAiIdempotency, newAiRequestId, resetAiIdempotency } from './idempotency.js';
export { resolveAIConfig, resolveAIRoute, routeEntriesOf, parseFallbackModels } from './routing.js';
export type { AIRoute, AIRouteNeeds, AIRouteSource, RoutedAIConfig } from './routing.js';
export { AiFailoverError, isAiFailoverError, failoverPolicyFor } from './failover.js';
export type { AiAttemptRecord, FailoverPolicy } from './failover.js';
export { resetAiHealth } from './health.js';


// Pure, network-free helpers re-exported for existing Core callers and tests.
export { readBoundedEnvInt, isRetryableStatus, parseRetryAfterMs } from '../../../shared/ai/policy.js';
export {
  parseOpenAIChatCompletion,
  parseAnthropicMessage,
  parseGeminiGenerateContent,
  readProviderErrorMessage,
} from '../../../shared/ai/parse.js';
export type {
  OpenAIChatCompletion,
  AnthropicMessage,
  GeminiGenerateContent,
} from '../../../shared/ai/parse.js';
export type {
  AIConfig,
  AIRequest,
  AIResponse,
  AIConnectionTestResult,
  HttpFetch,
  JsonResponse,
} from '../../../shared/ai/types.js';

import type { AIConfig, AIRequest, AIResponse } from '../../../shared/ai/types.js';
import { resolveAIConfig } from './routing.js';

function errorMessageOf(err: unknown): string | undefined {
  return (err as { message?: string } | null | undefined)?.message;
}

/**
 * Execute an AI completion through the resolved provider (via the AI Runtime).
 *
 * Billing: when the caller already opened a Run at its business-operation
 * boundary it passes the context in; otherwise a standalone Run is opened here
 * (playground, KB worker) so no billable provider
 * execution ever happens outside a Run.
 */
export async function executeAICompletion(
  serverConfig: ServerConfig,
  request: AIRequest,
  runCtx?: AiRunContext,
): Promise<AIResponse> {
  const aiConfig = await resolveAIConfig(serverConfig, request.workspaceId);
  if (!aiConfig) {
    throw new Error('No AI provider configured. Set up an AI provider in admin settings.');
  }
  return executeAICompletionWithConfig(serverConfig, aiConfig, request, runCtx);
}

/**
 * The single choke point for `ai_usage_logs` — the LEGACY analytics
 * projection (see ../ai-billing/normalize.ts). Both writers below (the
 * runtime-failure row and the success row) go through here so
 * PRODUCT_ANALYTICS_LOGGING has one place to stop.
 *
 * This is NOT the billing record. The authoritative, immutable financial
 * events (`ai_usage_events`) are written inside Postgres from the same
 * normalized usage object and are untouched by any env flag, so AI billing
 * keeps working exactly as today with this logging off — only the admin
 * provider/model breakdown chart and the per-workspace usage panel lose
 * their data source.
 */
async function recordAiUsageLog(
  serverConfig: ServerConfig,
  sb: ServiceClient,
  row: Record<string, unknown>,
): Promise<boolean> {
  if (serverConfig.productAnalyticsLoggingEnabled === false) return false;
  const { error } = await sb.from('ai_usage_logs').insert(row);
  return !error;
}

/**
 * Same as executeAICompletion but for callers that already resolved the
 * provider config (engine generation stage) — avoids a duplicate DB lookup
 * on every visitor turn.
 */
export async function executeAICompletionWithConfig(
  serverConfig: ServerConfig,
  aiConfig: AIConfig,
  request: AIRequest,
  runCtx?: AiRunContext,
): Promise<AIResponse> {
  // ONE logical request → ONE runtime execution → ONE usage row. A replay of
  // the same requestId returns the first execution's outcome (success OR
  // failure) instead of calling the runtime and logging usage twice.
  return withAiIdempotency(request.requestId, () =>
    runOneCompletion(serverConfig, aiConfig, request, runCtx),
  );
}

/**
 * The entries this call will try, head first. ANY explicit `request.model`
 * (the playground's model override) pins the call to that one model, even
 * when it equals the head: an operator testing a model must see that model's
 * own answer or error, and a pinned call is price-checked on that exact model.
 */
function attemptEntries(aiConfig: AIConfig, request: AIRequest): AIConfig[] {
  const entries = routeEntriesOf(aiConfig);
  if (request.model) return [{ ...entries[0], model: request.model }];
  // A JSON-mode or tools call skips the platform chain's models that cannot
  // serve it (routing.ts entriesForNeeds; never empties the route).
  return entriesForNeeds(aiConfig, entries, { json: !!request.jsonMode, tools: !!request.tools?.length });
}

/**
 * The Super Admin's failover budget (Super Admin → Providers → AI →
 * Routing), when the route carries one: its deadlines replace the defaults,
 * its attempt cap applies to interactive calls, and background calls keep at
 * least their own default cap.
 */
function applyRouteBudget(policy: FailoverPolicy, aiConfig: AIConfig): FailoverPolicy {
  const budget = routeFailoverOf(aiConfig);
  if (!budget) return policy;
  return policy.kind === 'background'
    ? { ...policy, deadlineMs: budget.background_deadline_ms, maxAttempts: Math.max(policy.maxAttempts, budget.max_attempts) }
    : { ...policy, deadlineMs: budget.interactive_deadline_ms, maxAttempts: budget.max_attempts };
}

/** The caller's own, tighter budget (AIRequest.budget): it lowers the route's and never raises it. */
function applyCallBudget(policy: FailoverPolicy, budget: AIRequest['budget']): FailoverPolicy {
  if (!budget) return policy;
  return {
    ...policy,
    deadlineMs: Math.min(policy.deadlineMs, budget.deadlineMs),
    maxAttempts: Math.min(policy.maxAttempts, budget.maxAttempts),
  };
}

/**
 * Whether this call's health marks may be persisted and shared (and alerted):
 * only marks earned with the platform's own credential as the shared health
 * describes it. The platform chain always; the legacy plaintext row only in a
 * process that can decrypt the platform's keys (a worker without
 * PLUGIN_SECRETS_MASTER_KEY may hold an old plaintext key the Super Admin
 * has since rotated in Providers → AI); never a workspace's own key.
 */
export function healthIsShared(serverConfig: ServerConfig, aiConfig: AIConfig, entry?: AIConfig): boolean {
  // An entry may carry its own source (the legacy default behind a workspace
  // choice): its rule, not the route's.
  const source = routeSourceOf(aiConfig, entry);
  if (source === 'workspace_byok' || aiConfig.endpointScope === 'workspace' || entry?.endpointScope === 'workspace') return false;
  if (source === 'platform_chain' || source === 'workspace_choice') return true;
  return isPluginCryptoConfigured(serverConfig.pluginSecretsMasterKey);
}

function sameModel(a: { provider: string; model: string }, b: { provider: string; model: string } | undefined): boolean {
  return !!b && a.provider === b.provider && a.model === b.model;
}

function runtimeErrorDetail(err: unknown): string | undefined {
  return redactSecrets(err instanceof AiRuntimeError ? `[${err.code}] ${err.message}` : errorMessageOf(err));
}

/**
 * ONE logical completion: tries the route's entries in order (failover),
 * inside the caller's Run (or a standalone one opened here), and writes
 * exactly one `ai_usage_logs` row for the whole call.
 *
 * Per attempt: health-ordered entry, ENFORCED price check (an unpriced model
 * is skipped before any provider call), budget top-up before a fallback,
 * a Core-side timeout of min(45 s, deadline − elapsed), which a background
 * call's one provider request may use whole, then the verdict of the shared
 * classifier decides whether the next entry may answer.
 * Failed attempts are FAILED billing steps without usage events (free); the
 * attempt that answers is priced with its own provider and model.
 */
async function runOneCompletion(
  serverConfig: ServerConfig,
  aiConfig: AIConfig,
  request: AIRequest,
  providedCtx?: AiRunContext,
): Promise<AIResponse> {
  const sb = getServiceClient(serverConfig);
  const entries = attemptEntries(aiConfig, request);
  const head = entries[0];
  const promptChars = (request.prompt || '').length + (request.systemPrompt || '').length;

  // Attach to the caller's Run, or open a standalone one for this operation.
  let ctx: AiRunContext | null = providedCtx ?? null;
  let ownsRun = false;
  if (!ctx) {
    // beginAiRunGuarded already decided by mode: in METER_ONLY a billing
    // outage returns null (AI keeps serving, loss is audited); anything that
    // throws here is a real denial and must fail closed BEFORE the provider
    // call, so its error propagates unchanged.
    ctx = await beginAiRunGuarded(serverConfig, {
      workspaceId: request.workspaceId,
      operationKey:
        request.billing?.operationKey ||
        `standalone:${request.billing?.entryPoint || 'ai_complete'}:${request.requestId || newAiRequestId()}`,
      payload: {
        workspaceId: request.workspaceId,
        prompt: request.prompt,
        systemPrompt: request.systemPrompt,
        // The HEAD model: the Run is opened once for every attempt (its hash
        // must not change per attempt, or the resume would conflict).
        model: request.model || aiConfig.model,
      },
      entryPoint: request.billing?.entryPoint || 'ai_complete',
      channel: request.billing?.channel ?? null,
      conversationId: request.billing?.conversationId ?? null,
      estimate: {
        promptChars,
        maxTokens: request.maxTokens ?? aiConfig.maxTokens ?? null,
        provider: head.provider,
        model: head.model,
        candidates: entries.slice(1).map((e) => ({ provider: e.provider, model: e.model })),
      },
    });
    ownsRun = !!ctx;
  }

  const healthOptsFor = (entry: AIConfig) => ({ persist: healthIsShared(serverConfig, aiConfig, entry) });
  const { budget, ...wireRequest } = request;
  const policy = applyCallBudget(applyRouteBudget(failoverPolicyFor(request, ctx?.entryPoint), aiConfig), budget);
  const startedAt = Date.now();
  const deadline = startedAt + policy.deadlineMs;
  const stepSeq = ctx ? allocateStepSeq(ctx) : 0;
  let skipped: ReturnType<typeof orderByHealth<AIConfig>>['skipped'] = [];

  const attempts: AiAttemptRecord[] = [];
  const skippedProviders = new Set<string>();
  let attemptNo = 0;
  let lastError: unknown = null;
  let lastVerdict: AiFailureVerdict | null = null;
  let lastEntry: AIConfig = head;
  let response: AIResponse | null = null;
  let answered: AIConfig | null = null;

  try {
    // No price, no route: under ENFORCED a model without an open rate card is
    // never called. Filtered BEFORE health ordering, so "keep the entry whose
    // mark ends first" applies to entries that can actually be attempted. An
    // unpriced entry does not burn the provider (no health mark).
    const priced: AIConfig[] = [];
    for (const entry of entries) {
      if (await isModelPricedForRun(serverConfig, ctx, entry.provider, entry.model)) priced.push(entry);
      else attempts.push({ provider: entry.provider, model: entry.model, class: 'unpriced', ms: 0 });
    }
    if (priced.length === 0) {
      throw new AiBillingError(
        'billing_rate_not_configured',
        `No rate card for any model of the route (${entries.map((e) => `${e.provider}/${e.model}`).join(', ')})`,
        503,
      );
    }
    const ordered = orderByHealth(priced, startedAt);
    skipped = ordered.skipped;

    for (const entry of ordered.usable) {
      if (attemptNo >= policy.maxAttempts) break;
      if (skippedProviders.has(entry.provider)) continue;
      const remaining = deadline - Date.now();
      if (attemptNo > 0 && remaining < MIN_ATTEMPT_MS) break;

      // The reservation was sized from one model; any OTHER model (a
      // fallback, or an entry health moved to the front) may be pricier: top
      // it up first. Unknown basis (a resumed run): before fallbacks only.
      // A policy that halts (HALT_BILLABLE_EXECUTION) pays for no overage: a
      // later step of the run is funded before it runs, whatever its model.
      // A denial (ai_allowance_exhausted) propagates, never a failover.
      const basis = ctx?.reservationBasis;
      if (ctx?.overagePolicy === 'HALT_BILLABLE_EXECUTION' || (basis ? !sameModel(entry, basis) : attemptNo > 0)) {
        await ensureBudgetForAttempt(serverConfig, ctx, {
          provider: entry.provider,
          model: entry.model,
          promptChars,
          maxTokens: request.maxTokens ?? entry.maxTokens ?? null,
        });
      }

      attemptNo += 1;
      lastEntry = entry;
      // The platform's half-open probe is taken only by a call that will
      // report its outcome (the same rule as recording): a workspace's own
      // key (BYOK) never takes it, or it would hold the platform's probe for
      // probeHoldMs without ever resolving it.
      if (entry.endpointScope !== 'workspace' && aiHealthOf(entry.provider, entry.model).state === 'half_open') {
        claimAiProbe(entry.provider, entry.model);
      }
      const t0 = Date.now();
      try {
        // The ONLY outbound AI path in Core: an authenticated, private call to
        // the AI Runtime. Never a provider socket. Only this entry's wire
        // fields travel (runtimeClient.toWireConfig).
        // The entry's OWN model travels in the request too: the runtime
        // prefers `request.model` over `config.model`.
        response = await runtimeComplete(serverConfig, entry, { ...wireRequest, model: entry.model }, {
          timeoutMs: Math.max(MIN_ATTEMPT_MS, deadline - Date.now()),
          longRequest: policy.kind === 'background',
        });
        answered = entry;
        if (entry.endpointScope !== 'workspace') recordAiSuccess(entry.provider, entry.model, Date.now(), healthOptsFor(entry));
        if (attemptNo > 1 || attempts.length > 0) {
          attempts.push({ provider: entry.provider, model: entry.model, class: 'ok', ms: Date.now() - t0 });
        }
        break;
      } catch (err: unknown) {
        const verdict = classifyAttemptError(err);
        lastError = err;
        lastVerdict = verdict;
        attempts.push({
          provider: entry.provider,
          model: entry.model,
          class: verdict.cls,
          ...(err instanceof AiRuntimeError && err.providerStatus ? { status: err.providerStatus } : {}),
          ms: Date.now() - t0,
        });
        // A workspace's own key (BYOK) says nothing about the platform's
        // health: never recorded (it would trim every other workspace's chain).
        // Nor does a call that its caller gave less time than the route has:
        // the model may well have answered within the route's own.
        const cutShort = !!budget && verdict.cls === 'timeout';
        if (entry.endpointScope !== 'workspace' && !cutShort) recordAiFailure(entry.provider, entry.model, verdict.cls, runtimeErrorDetail(err), Date.now(), healthOptsFor(entry));
        if (ctx) {
          await recordFailedAttempt(serverConfig, ctx, {
            stepKind: 'COMPLETION',
            stepSeq,
            attemptNo,
            provider: entry.provider,
            requestedModel: entry.model,
          }).catch((e: unknown) => console.error('[ai-billing] failed attempt not recorded', errorMessageOf(e)));
        }
        if (!verdict.failover) break;
        if (verdict.scope === 'provider') skippedProviders.add(entry.provider);
        if (entries.length > 1) {
          console.warn('[ai] attempt failed, trying the next model', {
            provider: entry.provider,
            model: entry.model,
            class: verdict.cls,
            attempt: attemptNo,
          });
        }
      }
    }

    if (!response) {
      // Priced entries existed but none could be attempted (health, provider
      // skips): the models failed, not the billing — end as a failover so the
      // engine hands the visitor to the team.
      if (!lastError) throw new AiFailoverError(attempts, new AiRuntimeError('provider_error', 'No AI model could be attempted'));
      throw lastVerdict && lastVerdict.failover ? new AiFailoverError(attempts, lastError) : lastError;
    }
  } catch (err: unknown) {
    // Exactly one failure row for the whole logical call. Runtime-boundary
    // failures are recorded as such so an operator can tell "AI runtime down"
    // from "provider rejected the key".
    const failure = err instanceof AiFailoverError ? err.lastError : err;
    const message = runtimeErrorDetail(failure);
    await recordAiUsageLog(serverConfig, sb, {
      workspace_id: request.workspaceId,
      provider_name: lastEntry.provider,
      model: lastEntry.model,
      success: false,
      error_message: message,
      endpoint: 'complete',
      ...(attempts.length > 0 || skipped.length > 0 ? { metadata: attemptsMetadata(attempts, skipped) } : {}),
    });
    if (ctx && ownsRun) await failAiRun(serverConfig, ctx, message || 'runtime_error').catch(() => undefined);
    throw err;
  }

  const entry = answered ?? head;
  // ONE normalized usage object feeds BOTH the immutable financial events and
  // the legacy analytics projection. There is no second parser. It is priced
  // with the provider and model of the attempt that ANSWERED.
  const usage = normalizeUsage({
    provider: entry.provider,
    requestedModel: entry.model,
    actualModel: response.model,
    promptTokens: response.promptTokens,
    completionTokens: response.completionTokens,
    totalTokens: response.totalTokens,
    cachedInputTokens: response.cachedInputTokens,
    latencyMs: response.latencyMs,
    kind: 'completion',
    raw: { finishReason: response.finishReason },
  });

  await recordAiUsageLog(serverConfig, sb, {
    workspace_id: request.workspaceId,
    provider_name: usage.provider,
    model: usage.actualModel,
    prompt_tokens: usage.promptTokens,
    completion_tokens: usage.completionTokens,
    total_tokens: usage.totalTokens,
    latency_ms: usage.latencyMs,
    success: true,
    endpoint: 'complete',
    ...(attempts.length > 0 || skipped.length > 0 ? { metadata: attemptsMetadata(attempts, skipped) } : {}),
  });

  if (ctx) {
    try {
      await recordStepUsage(serverConfig, ctx, {
        stepKind: 'COMPLETION',
        stepSeq,
        attemptNo: Math.max(1, attemptNo),
        usage,
        failover: attemptNo > 1,
      });
      if (ownsRun) await settleAiRun(serverConfig, ctx);
    } catch (err) {
      if (err instanceof AiBillingError && err.code === 'ai_allowance_exhausted') throw err;
      // The answer is there: it goes out. recordStepUsage has marked its run;
      // a run whose settlement failed is settled by recovery.
      console.error(`[ai-billing] run ${ctx.runId} not recorded or not settled:`, errorMessageOf(err));
    }
  }

  return { ...response, provider: entry.provider };
}

function attemptsMetadata(
  attempts: AiAttemptRecord[],
  skipped: Array<{ entry: AIConfig; verdict: { state: string; until: number } }>,
): Record<string, unknown> {
  return {
    attempts,
    ...(skipped.length > 0
      ? {
          skipped_by_health: skipped.map((s) => ({
            provider: s.entry.provider,
            model: s.entry.model,
            state: s.verdict.state,
            until: s.verdict.until ? new Date(s.verdict.until).toISOString() : null,
          })),
        }
      : {}),
  };
}
