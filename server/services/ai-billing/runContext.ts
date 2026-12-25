/**
 * AI RUN CONTEXT — the business-operation boundary of AI billing.
 *
 * A Run is opened by the CALLER (inbound message handling, operator assist,
 * KB job, /api/ai/complete) before any billable provider work, and is carried
 * explicitly through retrieval, embeddings, tool calls, completions and
 * retries. Every provider attempt is a Step; every billable component of that
 * attempt is an immutable usage event.
 *
 * Locked invariants implemented here:
 *  - durable idempotent run creation (operation key + canonical request hash);
 *  - ENFORCED: only an open run with an ACTIVE reservation above 0 pays for
 *    more work; a repeat of a finished or unfunded one is a run of its own;
 *  - immutable usage ingestion (insert-only, conflicts flagged, never merged);
 *  - pricing snapshot: sell multiplier + billing FX frozen at run start, rate
 *    card + provider-currency FX resolved per usage event;
 *  - METER_ONLY never blocks; ENFORCED resolves pricing before billable work
 *    and never lets a run spend past the reservable balance.
 */

import { createHash, randomUUID } from 'node:crypto';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import * as D from './decimal.js';
import { AiBillingError } from './errors.js';
import { getBillingMode, type BillingMode } from './mode.js';
import { resolveFx, resolveRateCard, resolveSellPolicy, priceComponent } from './rates.js';
import { estimateProviderCost, estimateTokens } from './estimate.js';
import * as ledger from './ledger.js';
import { recordBillingFailure } from './degrade.js';
import type { NormalizedUsage } from './normalize.js';

/** Fields that must never influence the operation hash. */
const VOLATILE_KEYS = new Set([
  'requestId',
  'request_id',
  'timestamp',
  'createdAt',
  'created_at',
  'now',
  'latencyMs',
  'traceId',
  'attempt',
  'retry',
]);

/** Deterministic canonical JSON of a business payload, volatile fields removed. */
export function canonicalPayload(payload: unknown): string {
  const walk = (v: unknown): unknown => {
    if (v === null || v === undefined) return null;
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === 'object') {
      const obj = v as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(obj).sort()) {
        if (VOLATILE_KEYS.has(key)) continue;
        out[key] = walk(obj[key]);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(walk(payload));
}

export function operationRequestHash(payload: unknown): string {
  return createHash('sha256').update(canonicalPayload(payload)).digest('hex');
}

export interface AiRunContext {
  runId: string;
  workspaceId: string;
  conversationId: string | null;
  channel: string | null;
  entryPoint: string;
  mode: BillingMode;
  reservationId: string | null;
  sellMultiplier: string;
  /** USD → IRR, frozen for the whole run. */
  billingFxRate: string;
  billingFxId: string | null;
  /**
   * Work the balance covers only in part: the platform takes the rest
   * (CAP_AND_ABSORB), or it does not start (HALT_BILLABLE_EXECUTION).
   */
  overagePolicy: 'CAP_AND_ABSORB' | 'HALT_BILLABLE_EXECUTION';
  billingCycleId: string;
  /** running totals, kept as decimal strings */
  totals: { providerCostUsd: D.Dec; internalCostIrr: D.Dec };
  /**
   * Highest step seq that recorded usage. Callers read `stepSeq > 0` as
   * "billable usage happened" (settle rather than fail the run), so failed
   * failover attempts never raise it.
   */
  stepSeq: number;
  /** Highest step seq allocated, failed-only steps included (allocateStepSeq). */
  lastStepSeq?: number;
  /**
   * The (provider, model) the ENFORCED reservation was sized from (the first
   * priced model of the route). Unknown for a resumed run.
   */
  reservationBasis?: { provider: string; model: string };
  unresolved: boolean;
  reused: boolean;
}

export function billingCycleId(date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export interface BeginRunArgs {
  workspaceId: string;
  /** Stable business identity: inbound message id, job id, request id. */
  operationKey: string;
  /** Business payload used for the deterministic request hash. */
  payload: unknown;
  entryPoint: string;
  channel?: string | null;
  conversationId?: string | null;
  /**
   * Estimation hints for the initial reservation (ENFORCED only). The
   * reservation is sized from the route's head model; when the head has no
   * open rate card, the first priced `candidates` entry (the route's
   * fallbacks) is used instead, so an unpriced head does not refuse a turn a
   * priced fallback can answer.
   */
  estimate?: {
    promptChars: number;
    maxTokens?: number | null;
    provider?: string;
    model?: string;
    candidates?: Array<{ provider: string; model: string }>;
  };
}

/** The row `ai_begin_run` returns (fields read here only). */
interface BeginRunRow {
  id: string;
  reservation_id?: string | null;
  sell_multiplier?: string | number | null;
  billing_fx_rate?: string | number | null;
  billing_fx_id?: string | null;
  overage_policy?: AiRunContext['overagePolicy'] | null;
  billing_quality?: string | null;
  status?: string | null;
  mode?: string | null;
}

/** A run in any other status is closed, or being closed: it takes no more work. */
const OPEN_RUN_STATUSES = new Set(['RUNNING', 'USAGE_RECORDED']);

/**
 * ENFORCED: what the run `ai_begin_run` returned is worth.
 *  - `unreserved`: open, nothing reserved yet (a new run): reserve now;
 *  - `funded`: open, with an ACTIVE reservation above 0 (a retry of an
 *    operation still in progress): it resumes;
 *  - `spent`: finished, never funded, or opened while billing was not
 *    enforced. It never counts as paid for.
 */
async function runFunding(config: ServerConfig, run: BeginRunRow): Promise<'unreserved' | 'funded' | 'spent'> {
  if (run.status && !OPEN_RUN_STATUSES.has(run.status)) return 'spent';
  if (run.mode && run.mode !== 'ENFORCED') return 'spent';
  if (!run.reservation_id) return 'unreserved';
  const { data, error } = await getServiceClient(config)
    .from('workspace_ai_reservations')
    .select('amount, state')
    .eq('id', run.reservation_id)
    .maybeSingle();
  if (error) throw new AiBillingError('billing_internal_error', String(error.message), 500);
  const row = data as { amount?: unknown; state?: unknown } | null;
  return row?.state === 'ACTIVE' && D.fromString(String(row.amount ?? '0')) > 0n ? 'funded' : 'spent';
}

/**
 * Opens (or resumes) the run for one business operation.
 * Same key + same hash → the SAME run resumes. Same key + different hash →
 * `idempotency_conflict`, never a silent reuse.
 *
 * ENFORCED: a run that can no longer pay (see runFunding) is not resumed. The
 * work about to happen is new work, so it gets a run of its own, with its own
 * balance check, reservation and settlement.
 */
export async function beginAiRun(config: ServerConfig, args: BeginRunArgs): Promise<AiRunContext> {
  const sb = getServiceClient(config);
  const mode = await getBillingMode(config);
  const hash = operationRequestHash(args.payload);

  const policy = await resolveSellPolicy(config, args.workspaceId);
  const fx = await resolveFx(config, 'USD', 'IRR');

  if (mode === 'ENFORCED') {
    if (!policy) throw new AiBillingError('billing_policy_not_configured', 'No AI sell policy configured', 503);
    if (!fx) throw new AiBillingError('billing_fx_not_configured', 'No USD→IRR exchange rate configured', 503);
  }

  const openRun = async (operationKey: string): Promise<BeginRunRow> => {
    const { data, error } = await sb.rpc('ai_begin_run', {
      p_workspace_id: args.workspaceId,
      p_operation_key: operationKey,
      p_request_hash: hash,
      p_entry_point: args.entryPoint,
      p_channel: args.channel ?? null,
      p_conversation_id: args.conversationId ?? null,
      p_mode: mode,
      p_sell_policy_id: policy?.id ?? null,
      p_sell_multiplier: policy?.multiplier ?? null,
      p_fx_id: fx?.id || null,
      p_fx_rate: fx?.rate ?? null,
      p_overage_policy: policy?.overage_policy ?? 'CAP_AND_ABSORB',
    });

    if (error) {
      if (String(error.message || '').includes('idempotency_conflict')) {
        // The SQL audit insert is rolled back with the RAISE that reports the
        // conflict, so the durable audit record is written here, outside that
        // aborted transaction. Best-effort: never mask the conflict itself.
        await sb
          .from('ai_billing_audit_log')
          .insert({
            action: 'idempotency_conflict',
            workspace_id: args.workspaceId,
            details: {
              key: operationKey,
              incoming_hash: hash,
              entry_point: args.entryPoint,
            },
          })
          .then(undefined, () => undefined);
        throw new AiBillingError(
          'idempotency_conflict',
          'The same operation key was reused with a different business payload',
          409,
        );
      }
      throw new AiBillingError('billing_internal_error', String(error.message), 500);
    }

    return (Array.isArray(data) ? data[0] : data) as BeginRunRow;
  };

  let run = await openRun(args.operationKey);
  if (mode === 'ENFORCED' && (await runFunding(config, run)) === 'spent') {
    run = await openRun(`${args.operationKey}#${randomUUID()}`);
  }

  const ctx: AiRunContext = {
    runId: run.id,
    workspaceId: args.workspaceId,
    conversationId: args.conversationId ?? null,
    channel: args.channel ?? null,
    entryPoint: args.entryPoint,
    mode,
    reservationId: run.reservation_id ?? null,
    sellMultiplier: String(run.sell_multiplier ?? policy?.multiplier ?? '1'),
    billingFxRate: String(run.billing_fx_rate ?? fx?.rate ?? '0'),
    billingFxId: run.billing_fx_id ?? fx?.id ?? null,
    overagePolicy: run.overage_policy ?? 'CAP_AND_ABSORB',
    billingCycleId: billingCycleId(),
    totals: { providerCostUsd: 0n, internalCostIrr: 0n },
    stepSeq: 0,
    unresolved: run.billing_quality === 'UNRESOLVED',
    reused: run.status !== 'RUNNING' || !!run.reservation_id,
  };

  if (mode === 'ENFORCED' && !ctx.reservationId) {
    await reserveForRun(config, ctx, args.estimate);
  }
  return ctx;
}

async function reserveForRun(
  config: ServerConfig,
  ctx: AiRunContext,
  est?: BeginRunArgs['estimate'],
): Promise<void> {
  // ENFORCED must never open a reservation it cannot price: a caller that
  // omits provider/model used to fall through to a flat 1-unit placeholder,
  // which both under-reserved real cost and let the run proceed even when no
  // rate card existed at all. Fail closed instead — this is a caller bug,
  // not a billable-but-unpriced operation.
  if (!est?.provider || !est?.model) {
    throw new AiBillingError('billing_estimate_missing', 'ENFORCED billing requires a provider/model estimate to open a reservation', 503);
  }
  // Head first, then the route's fallbacks: the first priced model sizes the
  // reservation (no price, no route — an unpriced model is never attempted).
  let basis = { provider: est.provider, model: est.model };
  let card = await resolveRateCard(config, est.provider, est.model);
  for (const candidate of est.candidates || []) {
    if (card) break;
    if (!candidate?.provider || !candidate?.model) continue;
    if (candidate.provider === est.provider && candidate.model === est.model) continue;
    card = await resolveRateCard(config, candidate.provider, candidate.model);
    if (card) basis = { provider: candidate.provider, model: candidate.model };
  }
  if (!card) throw new AiBillingError('billing_rate_not_configured', `No rate card for ${est.provider}/${est.model}`, 503);
  ctx.reservationBasis = basis;
  const providerCost = estimateProviderCost(card, estimateTokens({ promptChars: est.promptChars, maxTokens: est.maxTokens }));
  let amount = customerCharge(providerCost, ctx);
  if (amount === 0n) amount = D.fromString('1');
  const asked = D.toStoredIrr(amount);

  const res = await ledger.reserve(config, {
    workspaceId: ctx.workspaceId,
    runId: ctx.runId,
    amount: asked,
    commandKey: `reserve:${ctx.runId}`,
  });
  ctx.reservationId = res.reservation_id;
  const reserved = D.fromString(res.reserved);
  if (reserved <= 0n || (ctx.overagePolicy === 'HALT_BILLABLE_EXECUTION' && reserved < D.fromString(asked))) {
    // The operation is over: its run and the empty reservation are closed now,
    // not left open until recovery finds them.
    await failAiRun(config, ctx, 'ai_allowance_exhausted').catch(() => undefined);
    throw new AiBillingError('ai_allowance_exhausted', 'AI balance exhausted for this workspace', 403);
  }
}

/** internal cost (IRR) → customer charge (IRR) using the frozen multiplier. */
function applyMultiplier(internalIrr: D.Dec, ctx: AiRunContext): D.Dec {
  return D.mul(internalIrr, D.fromString(ctx.sellMultiplier || '1'));
}

function customerCharge(providerCostUsd: D.Dec, ctx: AiRunContext): D.Dec {
  const irr = D.mul(providerCostUsd, D.fromString(ctx.billingFxRate || '0'));
  return applyMultiplier(irr, ctx);
}

export type AiStepKind = 'COMPLETION' | 'EMBEDDING' | 'RETRIEVAL' | 'TOOL';

export interface RecordUsageArgs {
  stepKind: AiStepKind;
  /**
   * The logical step this usage belongs to. The failover loop allocates one
   * seq per logical completion (allocateStepSeq) and numbers its attempts;
   * without it the next seq is taken.
   */
  stepSeq?: number;
  attemptNo?: number;
  /**
   * The usage of the attempt that ANSWERED: its provider and model price it
   * (the customer pays the model that was used; no cap, owner 2026-12-16).
   */
  usage: NormalizedUsage;
  providerRequestId?: string | null;
  /** True when earlier attempts of this step failed (ai_runs.fallback_kind = 'MODEL_FAILOVER'). */
  failover?: boolean;
  succeeded?: boolean;
}

/**
 * Takes the next logical step number of the run without marking it billed:
 * `ctx.stepSeq` moves only when usage is recorded on it.
 */
export function allocateStepSeq(ctx: AiRunContext): number {
  const next = Math.max(ctx.stepSeq, ctx.lastStepSeq ?? 0) + 1;
  ctx.lastStepSeq = next;
  return next;
}

/**
 * Records ONE provider attempt: opens the step, prices each normalized
 * component against the rate card in force right now, and ingests each
 * component as an immutable usage event.
 *
 * The provider has answered by now, so a write that failed is tried once more
 * (the step and its events are idempotent). When that fails too, the run is
 * marked `usage_not_recorded` for Super Admin and the error goes on to the
 * caller: nothing is ever charged by guess.
 */
export async function recordStepUsage(
  config: ServerConfig,
  ctx: AiRunContext,
  args: RecordUsageArgs,
): Promise<{ providerCostUsd: string; internalCostIrr: string; ingested: string[] }> {
  let stepSeq: number;
  if (args.stepSeq && args.stepSeq > 0) {
    stepSeq = args.stepSeq;
    if (stepSeq > ctx.stepSeq) ctx.stepSeq = stepSeq;
  } else {
    stepSeq = allocateStepSeq(ctx);
    ctx.stepSeq = stepSeq;
  }

  const written = await writeStepUsage(config, ctx, args, stepSeq, false)
    .catch(() => writeStepUsage(config, ctx, args, stepSeq, true))
    .catch(async (err: unknown) => {
      await reportUnrecordedUsage(config, ctx, args, stepSeq, err);
      throw err;
    });

  ctx.totals.providerCostUsd = D.add(ctx.totals.providerCostUsd, written.providerUsd);
  ctx.totals.internalCostIrr = D.add(ctx.totals.internalCostIrr, written.internalIrr);
  return {
    providerCostUsd: D.toString(written.providerUsd),
    internalCostIrr: D.toStoredIrr(written.internalIrr),
    ingested: written.ingested,
  };
}

/** A step the provider answered and the billing tables do not have: said where an operator looks. Never throws. */
async function reportUnrecordedUsage(
  config: ServerConfig,
  ctx: AiRunContext,
  args: RecordUsageArgs,
  stepSeq: number,
  err: unknown,
): Promise<void> {
  const message = String((err as { message?: unknown } | null)?.message || err);
  const step = `${args.stepKind} step ${stepSeq}, ${args.usage.provider}/${args.usage.actualModel || args.usage.requestedModel}`;
  console.error(`[ai-billing] usage not recorded: run ${ctx.runId}, ${step}:`, message);
  await markUnresolved(config, ctx, 'usage_not_recorded').catch(() => undefined);
  await recordBillingFailure(config, {
    stage: 'record_usage',
    workspaceId: ctx.workspaceId,
    entryPoint: ctx.entryPoint,
    operationKey: `run:${ctx.runId}`,
    message: `${step}: ${message}`,
  });
}

/** One try of recordStepUsage. `again`: an event the first try stored (NOOP) belongs to this step's total. */
async function writeStepUsage(
  config: ServerConfig,
  ctx: AiRunContext,
  args: RecordUsageArgs,
  stepSeq: number,
  again: boolean,
): Promise<{ providerUsd: D.Dec; internalIrr: D.Dec; ingested: string[] }> {
  const sb = getServiceClient(config);
  const model = args.usage.actualModel || args.usage.requestedModel || 'unknown';

  const { data: stepId, error: stepErr } = await sb.rpc('ai_open_step', {
    p_run_id: ctx.runId,
    p_step_kind: args.stepKind,
    p_step_seq: stepSeq,
    p_attempt_no: args.attemptNo ?? 1,
    p_provider: args.usage.provider,
    p_requested_model: args.usage.requestedModel,
  });
  if (stepErr) throw new AiBillingError('billing_internal_error', String(stepErr.message), 500);

  const card = await resolveRateCard(config, args.usage.provider, model);
  if (!card) {
    if (ctx.mode === 'ENFORCED') {
      throw new AiBillingError('billing_rate_not_configured', `No rate card for ${args.usage.provider}/${model}`, 503);
    }
    await markUnresolved(config, ctx, 'billing_config_missing');
  }

  const usageFx = card && card.currency !== 'USD' ? await resolveFx(config, card.currency, 'USD') : null;
  if (card && card.currency !== 'USD' && !usageFx) {
    if (ctx.mode === 'ENFORCED') {
      throw new AiBillingError('billing_fx_not_configured', `No ${card.currency}→USD rate`, 503);
    }
    await markUnresolved(config, ctx, 'billing_config_missing');
  }

  let stepProviderUsd = 0n;
  let stepInternalIrr = 0n;
  const ingested: string[] = [];

  for (const comp of args.usage.components) {
    const priced = card ? priceComponent(card, comp.componentType, comp.quantity) : { amount: 0n, matched: false };
    const nativeAmount = priced.amount;
    const usd = usageFx ? D.mul(nativeAmount, D.fromString(usageFx.rate)) : nativeAmount;
    const internalIrr = D.mul(usd, D.fromString(ctx.billingFxRate || '0'));

    const payload = {
      provider: args.usage.provider,
      requested_model: args.usage.requestedModel,
      actual_model: model,
      quantity: comp.quantity,
      unit: comp.unit,
      rate_card_version_id: card?.id ?? '',
      provider_cost_amount: D.toString(nativeAmount),
      provider_cost_currency: card?.currency ?? 'USD',
      usage_fx_id: usageFx?.id ?? '',
      provider_cost_usd: D.toString(usd),
      internal_cost_irr: D.toStoredIrr(internalIrr),
      raw_usage_json: args.usage.raw ?? null,
    };
    const usageEventKey = `${args.stepKind}:${args.attemptNo ?? 1}:${comp.componentType}:${comp.quantity}`;

    const { data: result, error } = await sb.rpc('ai_ingest_usage_event', {
      p_step_id: stepId,
      p_component_type: comp.componentType,
      p_usage_event_key: usageEventKey,
      p_payload: payload,
    });
    if (error) throw new AiBillingError('billing_internal_error', String(error.message), 500);
    ingested.push(String(result));

    if (result === 'INSERTED' || (again && result === 'NOOP')) {
      stepProviderUsd = D.add(stepProviderUsd, usd);
      stepInternalIrr = D.add(stepInternalIrr, internalIrr);
    }
    if (result === 'CONFLICT') ctx.unresolved = true;
  }

  await sb
    .from('ai_run_steps')
    .update({
      actual_model: model,
      provider_request_id: args.providerRequestId ?? null,
      state: args.succeeded === false ? 'FAILED' : 'SUCCEEDED',
    })
    .eq('id', stepId);

  // A settled run is closed: later usage never marks it unsettled again.
  await sb
    .from('ai_runs')
    .update({
      primary_provider: args.usage.provider,
      primary_model: model,
      status: 'USAGE_RECORDED',
      fallback_kind: args.failover ? 'MODEL_FAILOVER' : undefined,
      // An unresolved run stays one, whatever a later step says.
      billing_quality: args.usage.estimated && !ctx.unresolved ? 'ESTIMATED' : undefined,
      // Like the quality: one estimate among the steps stays part of the run
      // (the column's default is PROVIDER_USAGE).
      cost_source: args.usage.estimated ? 'ESTIMATED_TOKENS' : undefined,
      updated_at: new Date().toISOString(),
    })
    .eq('id', ctx.runId)
    .neq('status', 'SETTLED');

  return { providerUsd: stepProviderUsd, internalIrr: stepInternalIrr, ingested };
}

async function markUnresolved(config: ServerConfig, ctx: AiRunContext, reason: string): Promise<void> {
  ctx.unresolved = true;
  const sb = getServiceClient(config);
  await sb
    .from('ai_runs')
    .update({ billing_quality: 'UNRESOLVED', unresolved_reason: reason, updated_at: new Date().toISOString() })
    .eq('id', ctx.runId);
}

/**
 * One failed provider attempt of a logical step: the step is opened with the
 * attempt's provider and requested model and closed FAILED, with NO usage
 * event — a failed attempt costs the customer nothing. Idempotent per
 * (run, kind, seq, attempt) through ai_open_step.
 */
export async function recordFailedAttempt(
  config: ServerConfig,
  ctx: AiRunContext,
  args: {
    stepKind: AiStepKind;
    stepSeq: number;
    attemptNo: number;
    provider: string;
    requestedModel: string;
  },
): Promise<void> {
  const sb = getServiceClient(config);
  if (args.stepSeq > (ctx.lastStepSeq ?? 0)) ctx.lastStepSeq = args.stepSeq;
  const { data: stepId, error } = await sb.rpc('ai_open_step', {
    p_run_id: ctx.runId,
    p_step_kind: args.stepKind,
    p_step_seq: args.stepSeq,
    p_attempt_no: args.attemptNo,
    p_provider: args.provider,
    p_requested_model: args.requestedModel,
  });
  if (error) throw new AiBillingError('billing_internal_error', String(error.message), 500);
  await sb.from('ai_run_steps').update({ state: 'FAILED' }).eq('id', stepId);
}

/**
 * ENFORCED: does the model have an open rate card? A model without one is
 * never attempted (no price, no route). METER_ONLY and runs without billing
 * always answer true: they never block.
 */
export async function isModelPricedForRun(
  config: ServerConfig,
  ctx: AiRunContext | null,
  provider: string,
  model: string,
): Promise<boolean> {
  if (!ctx || ctx.mode !== 'ENFORCED') return true;
  return Boolean(await resolveRateCard(config, provider, model));
}

/**
 * ENFORCED, before an attempt on a model other than the one the reservation
 * was sized from (a fallback, or a health-reordered entry tried first), and
 * before every attempt under a policy that halts: makes sure the reservation
 * covers what this run has used so far plus the worst case of the next attempt on
 * its own model (which may be pricier than the head the reservation was
 * sized from). Throws `ai_allowance_exhausted` when it cannot be funded —
 * that ends the loop and leads to the limit handoff, never to a failover.
 */
export async function ensureBudgetForAttempt(
  config: ServerConfig,
  ctx: AiRunContext | null,
  args: { provider: string; model: string; promptChars: number; maxTokens?: number | null },
): Promise<void> {
  if (!ctx || ctx.mode !== 'ENFORCED') return;
  const card = await resolveRateCard(config, args.provider, args.model);
  if (!card) throw new AiBillingError('billing_rate_not_configured', `No rate card for ${args.provider}/${args.model}`, 503);
  const expected = customerCharge(
    estimateProviderCost(card, estimateTokens({ promptChars: args.promptChars, maxTokens: args.maxTokens })),
    ctx,
  );
  await ensureBudgetForNextStep(config, ctx, D.toStoredIrr(expected));
}

/**
 * ENFORCED multi-step guard: the next billable step must be funded before it
 * runs. Never absorb-to-keep-spending — an unfunded step simply does not run.
 *
 * `expectedIrr` is the next step's worst-case CUSTOMER charge in IRR (the
 * reservation's unit); what the run already used is converted the same way.
 */
export async function ensureBudgetForNextStep(
  config: ServerConfig,
  ctx: AiRunContext,
  expectedIrr: string,
): Promise<void> {
  if (ctx.mode !== 'ENFORCED') return;
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspace_ai_reservations')
    .select('amount, state')
    .eq('id', ctx.reservationId ?? '')
    .maybeSingle();
  if (error) throw new AiBillingError('billing_internal_error', String(error.message), 500);
  const row = data as { amount?: unknown; state?: unknown } | null;
  // Only an ACTIVE reservation is topped up. beginAiRun never hands out a run
  // whose reservation is closed, so this is one that was closed during the run
  // (it expired): more balance locked on it would never be released, and the
  // settlement still charges what the run used.
  if (!row || row.state !== 'ACTIVE') return;
  const reserved = D.fromString(String(row.amount ?? '0'));
  const needed = D.add(applyMultiplier(ctx.totals.internalCostIrr, ctx), D.fromString(expectedIrr));
  if (needed <= reserved) return;
  // Asked for and compared in the wallet's precision (six decimals): what was
  // granted in full is enough.
  const asked = D.toStoredIrr(D.sub(needed, reserved));
  const added = await ledger.topupReservation(config, ctx.runId, asked);
  if (D.fromString(String(added ?? 0)) < D.fromString(asked)) {
    throw new AiBillingError('ai_allowance_exhausted', 'AI balance exhausted before the next billable step', 403);
  }
}

/** Final, exactly-once settlement of the run. Safe to call more than once. */
export async function settleAiRun(
  config: ServerConfig,
  ctx: AiRunContext,
): Promise<{ settlementId: string; charged: number; replayed: boolean }> {
  const sb = getServiceClient(config);

  // Recompute totals from the immutable events — never from in-memory state.
  // A settlement is final, so an unread total is never taken as zero: the run
  // stays unsettled and recovery settles it once the events can be read.
  const { data: events, error: eventsError } = await sb
    .from('ai_usage_events')
    .select('provider_cost_usd, internal_cost_irr')
    .eq('run_id', ctx.runId);
  if (eventsError) throw new AiBillingError('billing_internal_error', String(eventsError.message), 500);

  let providerUsd = 0n;
  let internalIrr = 0n;
  for (const e of (events || []) as Array<{ provider_cost_usd: unknown; internal_cost_irr: unknown }>) {
    providerUsd = D.add(providerUsd, D.fromString(String(e.provider_cost_usd)));
    internalIrr = D.add(internalIrr, D.fromString(String(e.internal_cost_irr)));
  }

  // The customer pays the usage events of the model(s) that answered, at the
  // frozen multiplier. There is no "never more than the chosen model" cap any
  // more (removed with the failover engine, owner 2026-12-16): failed
  // attempts carry no events, so they cost nothing.
  const charge = applyMultiplier(internalIrr, ctx);

  await sb
    .from('ai_runs')
    .update({ status: 'SETTLEMENT_PENDING', updated_at: new Date().toISOString() })
    .eq('id', ctx.runId)
    .neq('status', 'SETTLED');

  const result = await ledger.settleRun(config, {
    runId: ctx.runId,
    commandKey: `settle:${ctx.runId}`,
    providerCostUsd: D.toString(providerUsd),
    internalCostIrr: D.toStoredIrr(internalIrr),
    customerChargeIrr: D.toStoredIrr(charge),
    billingCycleId: ctx.billingCycleId,
  });
  if (result.replayed) await markRunSettled(config, ctx.runId);

  return {
    settlementId: result.settlement_id,
    charged: Number(result.charged ?? 0),
    replayed: !!result.replayed,
  };
}

/**
 * A replayed settlement answers before it touches the run: a run that has its
 * settlement but still reads as pending is put back to SETTLED here.
 */
export async function markRunSettled(config: ServerConfig, runId: string): Promise<void> {
  await getServiceClient(config)
    .from('ai_runs')
    .update({ status: 'SETTLED', updated_at: new Date().toISOString() })
    .eq('id', runId)
    .neq('status', 'SETTLED');
}

/** Terminal failure path: release any reservation, keep the run auditable. A settled run stays settled. */
export async function failAiRun(config: ServerConfig, ctx: AiRunContext, reason: string): Promise<void> {
  const sb = getServiceClient(config);
  if (ctx.reservationId) {
    try {
      await ledger.releaseReservation(config, ctx.reservationId);
    } catch {
      /* recovery worker will expire it */
    }
  }
  await sb
    .from('ai_runs')
    .update({
      status: 'FAILED',
      unresolved_reason: reason.slice(0, 500),
      finished_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', ctx.runId)
    .neq('status', 'SETTLED');
}

/**
 * Mode-aware entry point every caller should use.
 *
 *  METER_ONLY — a billing-persistence failure NEVER breaks AI availability:
 *               the operation continues without a Run, and the loss is counted
 *               and audited so it can be reconciled (see degrade.ts).
 *  ENFORCED   — fail closed: if the financial authority (pricing, FX, wallet,
 *               reservation) cannot be reached BEFORE provider execution, the
 *               error propagates and no billable provider call is made.
 *
 * A business error that is meaningful in BOTH modes (idempotency_conflict,
 * ai_allowance_exhausted) always propagates.
 */
export async function beginAiRunGuarded(
  config: ServerConfig,
  args: BeginRunArgs,
): Promise<AiRunContext | null> {
  try {
    return await beginAiRun(config, args);
  } catch (caught: unknown) {
    const err = caught as { message?: unknown } | null;
    const code = caught instanceof AiBillingError ? caught.code : 'billing_internal_error';
    if (code === 'idempotency_conflict' || code === 'ai_allowance_exhausted') throw caught;

    // A mode that cannot be read counts as the last one known, else ENFORCED
    // (mode.ts): an unreachable financial authority never means free work.
    if ((await getBillingMode(config)) === 'ENFORCED') throw caught;

    await recordBillingFailure(config, {
      stage: 'begin_run',
      workspaceId: args.workspaceId,
      entryPoint: args.entryPoint,
      operationKey: args.operationKey,
      message: String(err?.message || caught),
    });
    return null;
  }
}
