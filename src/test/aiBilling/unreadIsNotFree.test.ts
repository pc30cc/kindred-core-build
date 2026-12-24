/* eslint-disable @typescript-eslint/no-explicit-any -- the Supabase double is intentionally loose. */
/**
 * AI billing: a read that failed is "unknown", never "nothing" and never "free".
 *
 * The data layer answers a failed query with { data: null, error }, it does not
 * throw. Each place that turns such a read into money has to look at `error`:
 *  - a settlement is final, so the totals of a run are never settled unread
 *    (at the end of the operation and in the recovery pass);
 *  - the billing mode falls back to the last one known, else ENFORCED;
 *  - a workspace's own multiplier is never replaced by the GLOBAL one;
 *  - the reservation of a resumed run has to be read before it pays, and
 *    before a step it has to be topped up for.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Row = Record<string, any>;
let tables: Record<string, Row[]> = {};
/** Tables whose reads fail, and tables whose writes fail. */
let unreadable = new Set<string>();
let unwritable = new Set<string>();
const updates: Array<{ table: string; patch: Row; filters: Array<[string, string, unknown]> }> = [];

function query(table: string) {
  const filters: Array<[string, string, unknown]> = [];
  let patch: Row | null = null;
  let single = false;
  const rows = () => (tables[table] ?? []).filter((r) => filters.every(([op, col, v]) => {
    if (op === 'eq') return r[col] === v;
    if (op === 'neq') return r[col] !== v;
    if (op === 'is') return (r[col] ?? null) === v;
    if (op === 'in') return (v as unknown[]).includes(r[col]);
    if (op === 'lt') return String(r[col]) < String(v);
    return true;
  }));
  const run = () => {
    if (patch) {
      if (unwritable.has(table)) return { data: null, error: { message: `${table} write failed` } };
      updates.push({ table, patch, filters });
      for (const r of rows()) Object.assign(r, patch);
      return { data: null, error: null };
    }
    if (unreadable.has(table)) return { data: null, error: { message: `${table} read failed` } };
    const found = rows();
    return { data: single ? found[0] ?? null : found, error: null };
  };
  const q: any = {
    select: () => q,
    order: () => q,
    limit: () => q,
    not: () => q,
    update: (p: Row) => { patch = p; return q; },
    upsert: async (row: Row) => (unwritable.has(table)
      ? { data: null, error: { message: `${table} write failed` } }
      : ((tables[table] ??= []).push(row), { data: null, error: null })),
    insert: async () => ({ data: null, error: null }),
    maybeSingle: () => { single = true; return Promise.resolve(run()); },
    then: (ok: any, bad: any) => Promise.resolve(run()).then(ok, bad),
  };
  for (const op of ['eq', 'neq', 'is', 'in', 'lt']) q[op] = (col: string, v: unknown) => { filters.push([op, col, v]); return q; };
  return q;
}

let begun: Row = {};
const rpc = vi.fn(async (fn: string, _args: Row): Promise<{ data: unknown; error: null }> => {
  if (fn === 'ai_begin_run') return { data: [begun], error: null };
  if (fn === 'ai_settle_run') return { data: { settlement_id: 'set-1', charged: 1, replayed: false }, error: null };
  return { data: null, error: null };
});
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => ({ from: query, rpc }) }));

const { settleAiRun, beginAiRun, ensureBudgetForNextStep } = await import('../../../server/services/ai-billing/runContext.js');
const { runAiBillingRecovery } = await import('../../../server/services/ai-billing/recovery.js');
const { getBillingMode, setBillingMode, resetBillingModeCache } = await import('../../../server/services/ai-billing/mode.js');
const { resolveSellPolicy, resetRateCache } = await import('../../../server/services/ai-billing/rates.js');

const config = {} as any;
const settles = () => rpc.mock.calls.filter(([fn]) => fn === 'ai_settle_run');
const storedMode = (mode: string) => { tables.app_runtime_config = [{ key: 'ai_billing_mode', value: { mode } }]; };

beforeEach(() => {
  tables = {};
  unreadable = new Set();
  unwritable = new Set();
  updates.length = 0;
  begun = {};
  rpc.mockClear();
  resetBillingModeCache();
  resetRateCache();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the totals of a run', () => {
  const ctx = {
    runId: 'run-1', workspaceId: 'ws-1', mode: 'ENFORCED', sellMultiplier: '4', billingFxRate: '1000000', billingCycleId: '2026-12',
  } as any;

  it('are never settled unread: the run stays for recovery', async () => {
    tables.ai_runs = [{ id: 'run-1', status: 'USAGE_RECORDED' }];
    unreadable.add('ai_usage_events');
    await expect(settleAiRun(config, ctx)).rejects.toMatchObject({ code: 'billing_internal_error' });
    expect(settles()).toHaveLength(0);
    expect(tables.ai_runs[0].status).toBe('USAGE_RECORDED');
  });

  it('recovery leaves the run unsettled too, and puts it behind the others', async () => {
    const before = '2026-01-01T00:00:00.000Z';
    tables.ai_runs = [{ id: 'run-1', status: 'USAGE_RECORDED', updated_at: before, sell_multiplier: '4' }];
    unreadable.add('ai_usage_events');
    const report = await runAiBillingRecovery(config);
    expect(report.settledRuns).toBe(0);
    expect(settles()).toHaveLength(0);
    expect(tables.ai_runs[0].status).toBe('USAGE_RECORDED');
    expect(tables.ai_runs[0].updated_at > before).toBe(true);
  });

  it('are settled once they can be read', async () => {
    tables.ai_runs = [{ id: 'run-1', status: 'USAGE_RECORDED' }];
    tables.ai_usage_events = [{ run_id: 'run-1', provider_cost_usd: '0.001', internal_cost_irr: '1000' }];
    await settleAiRun(config, ctx);
    expect(Number(settles()[0][1].p_customer_charge_irr)).toBe(4000);
  });
});

describe('the billing mode', () => {
  it('without a stored row is METER_ONLY', async () => {
    expect(await getBillingMode(config)).toBe('METER_ONLY');
  });

  it('that was never read is ENFORCED, and is asked again at once', async () => {
    storedMode('METER_ONLY');
    unreadable.add('app_runtime_config');
    expect(await getBillingMode(config)).toBe('ENFORCED');
    unreadable.clear();
    expect(await getBillingMode(config)).toBe('METER_ONLY');
  });

  it('keeps the last known value while it cannot be read', async () => {
    vi.useFakeTimers();
    for (const mode of ['ENFORCED', 'METER_ONLY']) {
      resetBillingModeCache();
      unreadable.clear();
      storedMode(mode);
      expect(await getBillingMode(config)).toBe(mode);
      vi.advanceTimersByTime(31_000);
      unreadable.add('app_runtime_config');
      expect(await getBillingMode(config)).toBe(mode);
    }
  });

  it('a switch that was not saved is reported, not remembered', async () => {
    storedMode('ENFORCED');
    unwritable.add('app_runtime_config');
    await expect(setBillingMode(config, 'METER_ONLY')).rejects.toMatchObject({ code: 'billing_internal_error' });
    expect(await getBillingMode(config)).toBe('ENFORCED');
  });
});

describe('the sell multiplier', () => {
  it('is never the GLOBAL one because the workspace policy could not be read', async () => {
    tables.ai_sell_policies = [
      { id: 'own', scope: 'WORKSPACE', workspace_id: 'ws-1', multiplier: '9', overage_policy: 'CAP_AND_ABSORB' },
      { id: 'all', scope: 'GLOBAL', multiplier: '4', overage_policy: 'CAP_AND_ABSORB' },
    ];
    unreadable.add('ai_sell_policies');
    await expect(resolveSellPolicy(config, 'ws-1')).rejects.toMatchObject({ code: 'billing_internal_error' });
    // The failure is not kept: the next read answers.
    unreadable.clear();
    expect(await resolveSellPolicy(config, 'ws-1')).toMatchObject({ id: 'own', multiplier: '9' });
    expect(await resolveSellPolicy(config, 'ws-2')).toMatchObject({ id: 'all', multiplier: '4' });
  });
});

describe('ENFORCED: the reservation of a resumed run', () => {
  beforeEach(() => {
    storedMode('ENFORCED');
    tables.ai_sell_policies = [{ id: 'all', scope: 'GLOBAL', multiplier: '4', overage_policy: 'CAP_AND_ABSORB' }];
    tables.ai_exchange_rates = [{ id: 'fx', from_currency: 'USD', to_currency: 'IRR', rate: '1000000' }];
    begun = { id: 'run-1', status: 'RUNNING', mode: 'ENFORCED', reservation_id: 'res-1' };
  });
  const args = { workspaceId: 'ws-1', operationKey: 'op-1', payload: {}, entryPoint: 'agent_turn' };

  it('pays only when it was read as ACTIVE', async () => {
    tables.workspace_ai_reservations = [{ id: 'res-1', state: 'ACTIVE', amount: '100' }];
    expect(await beginAiRun(config, args)).toMatchObject({ runId: 'run-1', reservationId: 'res-1' });
    unreadable.add('workspace_ai_reservations');
    await expect(beginAiRun(config, args)).rejects.toMatchObject({ code: 'billing_internal_error' });
  });

  it('is never taken as enough for the next step because it could not be read', async () => {
    tables.workspace_ai_reservations = [{ id: 'res-1', state: 'ACTIVE', amount: '100' }];
    const ctx = await beginAiRun(config, args);
    await expect(ensureBudgetForNextStep(config, ctx, '50')).resolves.toBeUndefined();
    unreadable.add('workspace_ai_reservations');
    await expect(ensureBudgetForNextStep(config, ctx, '50')).rejects.toMatchObject({ code: 'billing_internal_error' });
  });
});
