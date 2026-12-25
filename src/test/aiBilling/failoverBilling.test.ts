/* eslint-disable @typescript-eslint/no-explicit-any -- the Supabase double is intentionally loose. */
/**
 * AI billing of failover attempts (server/services/ai-billing/runContext.ts).
 *
 * Invariants (docs/AI_BILLING_ARCHITECTURE.md, "Failover attempts"):
 *  - a failed attempt is a FAILED step with NO usage event (it costs nothing)
 *    and never marks the run as having billable usage (ctx.stepSeq);
 *  - the answer is priced with the provider/model of the attempt that
 *    answered, under the same logical step seq with its attempt number;
 *  - the charge is the usage events × the frozen multiplier: no
 *    "never more than the chosen model" cap any more;
 *  - ENFORCED tops the reservation up before a pricier attempt and refuses
 *    (ai_allowance_exhausted) when it cannot be funded;
 *  - the reservation is sized from the first PRICED model of the route;
 *  - a sell policy that halts starts only work that is funded in full;
 *  - usage that could not be written is written on a second try, or else the
 *    run says so and nothing is charged by guess.
 *
 * The real SQL semantics are pinned by src/test/integration/aiBillingFinancial.pg.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const rpcCalls: Array<{ fn: string; args: any }> = [];
const updates: Array<{ table: string; patch: any; id: any }> = [];
let reservationAmount = '0';
let reservationState = 'ACTIVE';
let overagePolicy = 'CAP_AND_ABSORB';
let usageEvents: Array<{ provider_cost_usd: string; internal_cost_irr: string }> = [];
/** Usage events by their key, as the table's unique index keeps them. */
const storedKeys = new Set<string>();
/** The numbers of the ingestion calls that fail. */
let failingWrites: number[] = [];
let writes = 0;

const fakeSb = {
  rpc: async (fn: string, args: any) => {
    rpcCalls.push({ fn, args });
    if (fn === 'ai_open_step') return { data: `step-${args.p_step_seq}-${args.p_attempt_no}`, error: null };
    if (fn === 'ai_ingest_usage_event') {
      writes += 1;
      if (failingWrites.includes(writes)) return { data: null, error: { message: 'connection lost' } };
      const key = `${args.p_step_id}|${args.p_component_type}|${args.p_usage_event_key}`;
      if (storedKeys.has(key)) return { data: 'NOOP', error: null };
      storedKeys.add(key);
      usageEvents.push({ provider_cost_usd: args.p_payload.provider_cost_usd, internal_cost_irr: args.p_payload.internal_cost_irr });
      return { data: 'INSERTED', error: null };
    }
    if (fn === 'ai_begin_run') return { data: [{ id: 'run-1', status: 'RUNNING', sell_multiplier: '4', billing_fx_rate: '1000000', overage_policy: overagePolicy }], error: null };
    return { data: null, error: null };
  },
  from: (table: string) => {
    const b: any = {
      _patch: null,
      select: () => b,
      update: (patch: any) => {
        b._patch = patch;
        return b;
      },
      eq: (_col: string, val: any) => {
        if (b._patch) updates.push({ table, patch: b._patch, id: val });
        if (table === 'ai_usage_events') return Promise.resolve({ data: usageEvents, error: null });
        return b;
      },
      neq: () => b,
      maybeSingle: async () =>
        table === 'workspace_ai_reservations'
          ? { data: { amount: reservationAmount, state: reservationState }, error: null }
          : { data: null, error: null },
      insert: () => ({ then: (r: any) => r({ error: null }) }),
      then: (resolve: any) => resolve({ data: null, error: null }),
    };
    return b;
  },
};
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));

const cards: Record<string, any> = {
  'openai/cheap': { id: 'card-cheap', provider: 'openai', model_key: 'cheap', currency: 'USD', version: 1, components: [
    { component_type: 'INPUT_TOKENS', unit: 'TOKEN', unit_amount: '0.10', per_units: '1000000' },
    { component_type: 'OUTPUT_TOKENS', unit: 'TOKEN', unit_amount: '0.50', per_units: '1000000' },
  ] },
  'anthropic/pricey': { id: 'card-pricey', provider: 'anthropic', model_key: 'pricey', currency: 'USD', version: 1, components: [
    { component_type: 'INPUT_TOKENS', unit: 'TOKEN', unit_amount: '5', per_units: '1000000' },
    { component_type: 'OUTPUT_TOKENS', unit: 'TOKEN', unit_amount: '30', per_units: '1000000' },
  ] },
};
const rateLookups: string[] = [];
vi.mock('../../../server/services/ai-billing/rates.js', async (orig) => {
  const actual: any = await orig();
  return {
    ...actual,
    resolveRateCard: async (_c: any, provider: string, model: string) => {
      rateLookups.push(`${provider}/${model}`);
      return cards[`${provider}/${model}`] ?? null;
    },
    resolveFx: async () => ({ id: 'fx-1', from_currency: 'USD', to_currency: 'IRR', rate: '1000000' }),
    resolveSellPolicy: async () => ({ id: 'pol-1', multiplier: '4', overage_policy: 'CAP_AND_ABSORB' }),
  };
});

let mode: 'ENFORCED' | 'METER_ONLY' = 'ENFORCED';
vi.mock('../../../server/services/ai-billing/mode.js', () => ({ getBillingMode: async () => mode }));

const ledger = {
  topup: vi.fn(async (_c: any, _run: string, delta: string) => Number(delta)),
  settle: vi.fn(async (_c: any, args: any) => ({ settlement_id: 'set-1', charged: Number(args.customerChargeIrr), replayed: false })),
  reserve: vi.fn(async () => ({ reservation_id: 'res-1', reserved: 100 })),
};
vi.mock('../../../server/services/ai-billing/ledger.js', () => ({
  topupReservation: (...a: any[]) => (ledger.topup as any)(...a),
  settleRun: (...a: any[]) => (ledger.settle as any)(...a),
  reserve: (...a: any[]) => (ledger.reserve as any)(...a),
  releaseReservation: async () => undefined,
}));

const rc = await import('../../../server/services/ai-billing/runContext.js');
const { normalizeUsage } = await import('../../../server/services/ai-billing/normalize.js');
const { getBillingDegradation, resetBillingDegradation } = await import('../../../server/services/ai-billing/degrade.js');
const D = await import('../../../server/services/ai-billing/decimal.js');

function ctx(overrides: Partial<any> = {}): any {
  return {
    runId: 'run-1',
    workspaceId: 'ws-1',
    conversationId: null,
    channel: null,
    entryPoint: 'agent_turn',
    mode: 'ENFORCED',
    reservationId: 'res-1',
    sellMultiplier: '4',
    billingFxRate: '1000000',
    billingFxId: 'fx-1',
    overagePolicy: 'CAP_AND_ABSORB',
    billingCycleId: '2026-12',
    totals: { providerCostUsd: 0n, internalCostIrr: 0n },
    stepSeq: 0,
    unresolved: false,
    reused: false,
    ...overrides,
  };
}

beforeEach(() => {
  rpcCalls.length = 0;
  updates.length = 0;
  rateLookups.length = 0;
  usageEvents = [];
  storedKeys.clear();
  failingWrites = [];
  writes = 0;
  resetBillingDegradation();
  reservationAmount = '0';
  reservationState = 'ACTIVE';
  overagePolicy = 'CAP_AND_ABSORB';
  mode = 'ENFORCED';
  ledger.topup.mockClear();
  ledger.settle.mockClear();
  ledger.reserve.mockClear();
});

describe('failed attempts', () => {
  it('a FAILED step with no usage events, and the run is not marked billable', async () => {
    const c = ctx();
    const seq = rc.allocateStepSeq(c);
    await rc.recordFailedAttempt({} as any, c, { stepKind: 'COMPLETION', stepSeq: seq, attemptNo: 1, provider: 'openai', requestedModel: 'gone' });
    expect(rpcCalls).toEqual([
      {
        fn: 'ai_open_step',
        args: { p_run_id: 'run-1', p_step_kind: 'COMPLETION', p_step_seq: 1, p_attempt_no: 1, p_provider: 'openai', p_requested_model: 'gone' },
      },
    ]);
    expect(updates).toEqual([{ table: 'ai_run_steps', patch: { state: 'FAILED' }, id: 'step-1-1' }]);
    expect(rpcCalls.some((r) => r.fn === 'ai_ingest_usage_event')).toBe(false);
    // Callers settle a run only when stepSeq > 0 (billable usage happened).
    expect(c.stepSeq).toBe(0);
    expect(rc.allocateStepSeq(c)).toBe(2);
  });
});

describe('the attempt that answered', () => {
  it('is priced with ITS provider and model, on the same step seq with its attempt number', async () => {
    const c = ctx();
    const seq = rc.allocateStepSeq(c);
    await rc.recordFailedAttempt({} as any, c, { stepKind: 'COMPLETION', stepSeq: seq, attemptNo: 1, provider: 'openai', requestedModel: 'cheap' });
    const usage = normalizeUsage({ provider: 'anthropic', requestedModel: 'pricey', actualModel: 'pricey', promptTokens: 1000, completionTokens: 100, kind: 'completion' });
    await rc.recordStepUsage({} as any, c, { stepKind: 'COMPLETION', stepSeq: seq, attemptNo: 2, usage, failover: true });

    const open = rpcCalls.filter((r) => r.fn === 'ai_open_step').map((r) => [r.args.p_step_seq, r.args.p_attempt_no, r.args.p_provider]);
    expect(open).toEqual([[1, 1, 'openai'], [1, 2, 'anthropic']]);
    expect(rateLookups).toEqual(['anthropic/pricey']);
    const ingest = rpcCalls.filter((r) => r.fn === 'ai_ingest_usage_event');
    expect(ingest.map((r) => r.args.p_payload.provider)).toEqual(['anthropic', 'anthropic']);
    expect(ingest.map((r) => r.args.p_payload.rate_card_version_id)).toEqual(['card-pricey', 'card-pricey']);
    expect(ingest.map((r) => r.args.p_usage_event_key)).toEqual(['COMPLETION:2:INPUT_TOKENS:1000', 'COMPLETION:2:OUTPUT_TOKENS:100']);
    // 1000 × 5/1M + 100 × 30/1M = 0.008 USD.
    expect(Number(ingest[0].args.p_payload.provider_cost_usd) + Number(ingest[1].args.p_payload.provider_cost_usd)).toBeCloseTo(0.008, 9);
    const run = updates.find((u) => u.table === 'ai_runs');
    expect(run?.patch).toMatchObject({ primary_provider: 'anthropic', primary_model: 'pricey', fallback_kind: 'MODEL_FAILOVER' });
    expect(c.stepSeq).toBe(1);
  });

  it('without failover the run keeps no fallback kind', async () => {
    const c = ctx();
    const usage = normalizeUsage({ provider: 'openai', requestedModel: 'cheap', actualModel: 'cheap', promptTokens: 10, completionTokens: 5, kind: 'completion' });
    await rc.recordStepUsage({} as any, c, { stepKind: 'COMPLETION', usage });
    expect(updates.find((u) => u.table === 'ai_runs')?.patch.fallback_kind).toBeUndefined();
    expect(c.stepSeq).toBe(1);
  });
});

describe('usage that could not be written', () => {
  const usage = normalizeUsage({ provider: 'anthropic', requestedModel: 'pricey', actualModel: 'pricey', promptTokens: 1000, completionTokens: 100, kind: 'completion' });
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  beforeEach(() => errors.mockClear());

  it('is written on the second try, on the same step, and counted once', async () => {
    failingWrites = [2]; // the input tokens are in, the output tokens are not
    const c = ctx();
    await rc.recordStepUsage({} as any, c, { stepKind: 'COMPLETION', usage });
    expect(rpcCalls.filter((r) => r.fn === 'ai_open_step').map((r) => [r.args.p_step_seq, r.args.p_attempt_no])).toEqual([[1, 1], [1, 1]]);
    expect(usageEvents).toHaveLength(2);
    // 0.008 USD at 1,000,000 Rial: what the settlement will read.
    expect(D.toString(c.totals.providerCostUsd)).toBe(D.toString(D.fromString('0.008')));
    expect(D.toString(c.totals.internalCostIrr)).toBe(D.toString(D.fromString('8000')));
    expect(updates.some((u) => u.patch.billing_quality === 'UNRESOLVED')).toBe(false);
    expect(errors).not.toHaveBeenCalled();
    expect(getBillingDegradation().total).toBe(0);
  });

  it('is reported with its run, and nothing is charged by guess', async () => {
    failingWrites = [1, 2];
    const c = ctx();
    await expect(rc.recordStepUsage({} as any, c, { stepKind: 'COMPLETION', usage })).rejects.toMatchObject({ code: 'billing_internal_error' });
    expect(writes).toBe(2);
    expect(usageEvents).toEqual([]);
    expect(c.totals).toEqual({ providerCostUsd: 0n, internalCostIrr: 0n });
    expect(errors).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls[0].join(' ')).toMatch(/run-1.*connection lost/);
    // Super Admin -> AI billing lists the unresolved runs, and counts the failure.
    expect(updates.find((u) => u.table === 'ai_runs')).toMatchObject({ id: 'run-1', patch: { billing_quality: 'UNRESOLVED', unresolved_reason: 'usage_not_recorded' } });
    expect(getBillingDegradation().recent[0]).toMatchObject({ stage: 'record_usage', workspaceId: 'ws-1', operationKey: 'run:run-1' });
  });

  it('leaves its mark on the run: a later estimated step does not take it off', async () => {
    failingWrites = [1, 2];
    const c = ctx();
    await rc.recordStepUsage({} as any, c, { stepKind: 'COMPLETION', usage }).catch(() => undefined);
    const estimated = normalizeUsage({ provider: 'openai', requestedModel: 'cheap', actualModel: 'cheap', promptTokens: 10, kind: 'embedding', estimatedUsage: true });
    await rc.recordStepUsage({} as any, c, { stepKind: 'EMBEDDING', usage: estimated });
    const last = updates.filter((u) => u.table === 'ai_runs').at(-1);
    expect(last?.patch).toMatchObject({ status: 'USAGE_RECORDED', cost_source: 'ESTIMATED_TOKENS' });
    expect(last?.patch.billing_quality).toBeUndefined();
  });
});

describe('settlement', () => {
  it('charges the usage events × the frozen multiplier — no cap to a cheaper model', async () => {
    usageEvents = [
      { provider_cost_usd: '0.005', internal_cost_irr: '5000' },
      { provider_cost_usd: '0.003', internal_cost_irr: '3000' },
    ];
    await rc.settleAiRun({} as any, ctx());
    expect(ledger.settle).toHaveBeenCalledTimes(1);
    expect(Number(ledger.settle.mock.calls[0][1].customerChargeIrr)).toBe(32000);
    expect(rateLookups).toEqual([]);
  });

  it('the old PLATFORM_FALLBACK cap and userSelectedModel are gone from the code', () => {
    const src = readFileSync(join(__dirname, '../../../server/services/ai-billing/runContext.ts'), 'utf8');
    expect(src).not.toMatch(/PLATFORM_FALLBACK|userSelectedModel|__fallbackCap/);
  });
});

describe('ENFORCED budget before a pricier attempt', () => {
  it('tops the reservation up by the difference', async () => {
    reservationAmount = '100';
    await rc.ensureBudgetForAttempt({} as any, ctx(), { provider: 'anthropic', model: 'pricey', promptChars: 4000, maxTokens: 600 });
    expect(ledger.topup).toHaveBeenCalledTimes(1);
    const delta = Number(ledger.topup.mock.calls[0][2]);
    expect(delta).toBeGreaterThan(0);
  });

  it('refuses with ai_allowance_exhausted when the wallet cannot fund it', async () => {
    reservationAmount = '100';
    ledger.topup.mockResolvedValueOnce(0);
    await expect(
      rc.ensureBudgetForAttempt({} as any, ctx(), { provider: 'anthropic', model: 'pricey', promptChars: 4000, maxTokens: 600 }),
    ).rejects.toMatchObject({ code: 'ai_allowance_exhausted' });
  });

  it('never tops up a reservation that is no longer ACTIVE (closed during the run)', async () => {
    for (const state of ['SETTLED', 'RELEASED', 'EXPIRED']) {
      reservationState = state;
      reservationAmount = '0';
      await rc.ensureBudgetForAttempt({} as any, ctx(), { provider: 'anthropic', model: 'pricey', promptChars: 4000, maxTokens: 600 });
    }
    expect(ledger.topup).not.toHaveBeenCalled();
  });

  it('does nothing when the reservation already covers it', async () => {
    reservationAmount = '999999999';
    await rc.ensureBudgetForAttempt({} as any, ctx(), { provider: 'openai', model: 'cheap', promptChars: 100, maxTokens: 100 });
    expect(ledger.topup).not.toHaveBeenCalled();
  });

  it('METER_ONLY never blocks or tops up', async () => {
    await rc.ensureBudgetForAttempt({} as any, ctx({ mode: 'METER_ONLY' }), { provider: 'nope', model: 'nope', promptChars: 1 });
    expect(ledger.topup).not.toHaveBeenCalled();
    expect(await rc.isModelPricedForRun({} as any, ctx({ mode: 'METER_ONLY' }), 'nope', 'nope')).toBe(true);
    expect(await rc.isModelPricedForRun({} as any, null, 'nope', 'nope')).toBe(true);
  });

  it('ENFORCED: an unpriced model is not routable', async () => {
    expect(await rc.isModelPricedForRun({} as any, ctx(), 'openai', 'nope')).toBe(false);
    expect(await rc.isModelPricedForRun({} as any, ctx(), 'openai', 'cheap')).toBe(true);
  });
});

describe('a reservation the balance covers in part', () => {
  const begin = () => rc.beginAiRun({} as any, {
    workspaceId: 'ws-1', operationKey: 'op-1', payload: { x: 1 }, entryPoint: 'agent_turn',
    estimate: { promptChars: 4000, maxTokens: 600, provider: 'openai', model: 'cheap' },
  });
  /** What the balance grants of the amount asked for. */
  const grant = (share: number) => ledger.reserve.mockImplementationOnce((async (_c: any, args: any) => (
    { reservation_id: 'res-1', reserved: Number(args.amount) * share })) as any);

  it('starts under CAP_AND_ABSORB: the platform takes the rest', async () => {
    grant(0.5);
    expect(await begin()).toMatchObject({ runId: 'run-1', reservationId: 'res-1' });
  });

  it('does not start under HALT_BILLABLE_EXECUTION, and its run is closed', async () => {
    overagePolicy = 'HALT_BILLABLE_EXECUTION';
    grant(0.5);
    await expect(begin()).rejects.toMatchObject({ code: 'ai_allowance_exhausted' });
    expect(updates.find((u) => u.table === 'ai_runs')?.patch).toMatchObject({ status: 'FAILED', unresolved_reason: 'ai_allowance_exhausted' });
    grant(1);
    expect(await begin()).toMatchObject({ runId: 'run-1', overagePolicy: 'HALT_BILLABLE_EXECUTION' });
  });
});

describe('reservation sizing', () => {
  it('an unpriced head is sized from the first priced fallback', async () => {
    const c = await rc.beginAiRun({} as any, {
      workspaceId: 'ws-1',
      operationKey: 'op-1',
      payload: { x: 1 },
      entryPoint: 'agent_turn',
      estimate: { promptChars: 100, provider: 'openai', model: 'unpriced-head', candidates: [{ provider: 'openai', model: 'cheap' }] },
    });
    expect(c.reservationId).toBe('res-1');
    expect(rateLookups).toEqual(['openai/unpriced-head', 'openai/cheap']);
    // The loop tops up for any model other than this one.
    expect(c.reservationBasis).toEqual({ provider: 'openai', model: 'cheap' });
  });

  it('no priced model at all still fails closed', async () => {
    await expect(
      rc.beginAiRun({} as any, {
        workspaceId: 'ws-1',
        operationKey: 'op-2',
        payload: { x: 1 },
        entryPoint: 'agent_turn',
        estimate: { promptChars: 100, provider: 'openai', model: 'u1', candidates: [{ provider: 'openai', model: 'u2' }] },
      }),
    ).rejects.toMatchObject({ code: 'billing_rate_not_configured' });
  });
});
