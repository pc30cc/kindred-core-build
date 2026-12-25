/* eslint-disable @typescript-eslint/no-explicit-any -- the Supabase double is intentionally loose. */
/**
 * The AI billing recovery pass, step by step (server/services/ai-billing/recovery.ts):
 *
 *   - a reservation or a run is closed only once the credit it held was
 *     given back: when that fails, its row stays as it is and the next pass
 *     tries again, after the others;
 *   - a run that recorded usage is settled, never cancelled as unused, and
 *     only a run that is still RUNNING is touched;
 *   - RECONCILED is for a run whose usage the provider counted and that was
 *     priced: an estimate or a missing price keeps its label.
 *
 * And the top-up of a reservation: what was asked for and granted is enough.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, any>;
let tables: Record<string, Row[]> = {};
let unreadable = new Set<string>();

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  let order: string | null = null;
  let max = Infinity;
  let single = false;
  let countOnly = false;
  const run = () => {
    if (unreadable.has(table) && !patch) return { data: null, count: null, error: { message: `${table} read failed` } };
    let found = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
    if (patch) {
      for (const r of found) Object.assign(r, patch);
      return { data: null, error: null };
    }
    if (countOnly) return { data: null, count: found.length, error: null };
    if (order) found = [...found].sort((a, b) => String(a[order!]).localeCompare(String(b[order!])));
    found = found.slice(0, max);
    return { data: single ? found[0] ?? null : found.map((r) => ({ ...r })), error: null };
  };
  const q: any = {
    select: (_cols: string, opts?: { head?: boolean }) => { countOnly = !!opts?.head; return q; },
    order: (col: string) => { order = col; return q; },
    limit: (n: number) => { max = n; return q; },
    update: (p: Row) => { patch = p; return q; },
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
    neq: (c: string, v: unknown) => { filters.push((r) => r[c] != null && r[c] !== v); return q; },
    in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
    lt: (c: string, v: unknown) => { filters.push((r) => r[c] != null && String(r[c]) < String(v)); return q; },
    lte: (c: string, v: unknown) => { filters.push((r) => r[c] != null && String(r[c]) <= String(v)); return q; },
    gt: (c: string, v: unknown) => { filters.push((r) => r[c] != null && r[c] > (v as number)); return q; },
    not: (c: string) => { filters.push((r) => r[c] != null); return q; },
    maybeSingle: () => { single = true; return Promise.resolve(run()); },
    then: (ok: any, bad: any) => Promise.resolve(run()).then(ok, bad),
  };
  return q;
}

/** Reservations whose release fails, and what the database does otherwise. */
let stuck = new Set<string>();
const released: string[] = [];
const rpc = vi.fn(async (fn: string, args: Row): Promise<{ data: any; error: any }> => {
  if (fn === 'ai_release_reservation') {
    if (stuck.has(args.p_reservation_id)) return { data: null, error: { message: 'canceling statement due to lock timeout' } };
    released.push(args.p_reservation_id);
    const row = (tables.workspace_ai_reservations ?? []).find((r) => r.id === args.p_reservation_id);
    if (row?.state === 'ACTIVE') row.state = 'RELEASED';
    return { data: null, error: null };
  }
  if (fn === 'ai_settle_run') {
    const run = tables.ai_runs.find((r) => r.id === args.p_run_id)!;
    run.status = 'SETTLED';
    return { data: { settlement_id: `set-${run.id}`, charged: Number(args.p_customer_charge_irr), replayed: false }, error: null };
  }
  // The column is NUMERIC(24,6): exactly what was asked for is added.
  if (fn === 'ai_topup_reservation') return { data: Number(args.p_delta), error: null };
  return { data: fn === 'ai_expire_lots' ? 0 : null, error: null };
});
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => ({ from: query, rpc }) }));

const { runAiBillingRecovery, hasRecoveryWork } = await import('../../../server/services/ai-billing/recovery.js');
const { ensureBudgetForNextStep } = await import('../../../server/services/ai-billing/runContext.js');

const config = {} as any;
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const reservation = (id: string, over: Row = {}): Row =>
  ({ id, state: 'ACTIVE', expires_at: minutesAgo(10), updated_at: minutesAgo(40), ...over });
const running = (id: string, over: Row = {}): Row =>
  ({ id, status: 'RUNNING', started_at: minutesAgo(10), updated_at: minutesAgo(10), reservation_id: null, sell_multiplier: '4', billing_quality: 'ACTUAL', cost_source: 'PROVIDER_USAGE', ...over });
const byId = (table: string, id: string) => tables[table].find((r) => r.id === id)!;

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  tables = {};
  unreadable = new Set();
  stuck = new Set();
  released.length = 0;
  rpc.mockClear();
  errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('a reservation past its time', () => {
  it('is EXPIRED once its credit was given back', async () => {
    tables.workspace_ai_reservations = [reservation('r1')];
    expect((await runAiBillingRecovery(config)).releasedReservations).toBe(1);
    expect(byId('workspace_ai_reservations', 'r1').state).toBe('EXPIRED');
  });

  it('stays ACTIVE while the release fails, says so, and is given back by a later pass', async () => {
    tables.workspace_ai_reservations = [reservation('r1')];
    stuck.add('r1');
    expect((await runAiBillingRecovery(config)).releasedReservations).toBe(0);
    expect(byId('workspace_ai_reservations', 'r1').state).toBe('ACTIVE');
    expect(errors).toHaveBeenCalled();
    stuck.clear();
    expect((await runAiBillingRecovery(config)).releasedReservations).toBe(1);
    expect(released).toEqual(['r1']);
    expect(byId('workspace_ai_reservations', 'r1').state).toBe('EXPIRED');
  });

  it('that fails goes behind the others: a full batch of them hides nobody', async () => {
    tables.workspace_ai_reservations = [
      ...Array.from({ length: 50 }, (_, i) => reservation(`bad-${i}`, { updated_at: minutesAgo(100) })),
      reservation('good', { updated_at: minutesAgo(40) }),
    ];
    for (let i = 0; i < 50; i += 1) stuck.add(`bad-${i}`);
    await runAiBillingRecovery(config);
    await runAiBillingRecovery(config);
    expect(released).toEqual(['good']);
  });

  it('that was settled meanwhile keeps its state', async () => {
    tables.workspace_ai_reservations = [reservation('r1')];
    rpc.mockImplementationOnce(async () => {
      byId('workspace_ai_reservations', 'r1').state = 'SETTLED';
      return { data: null, error: null };
    });
    await runAiBillingRecovery(config);
    expect(byId('workspace_ai_reservations', 'r1').state).toBe('SETTLED');
  });
});

describe('a run left RUNNING', () => {
  it('without usage gives its credit back and is cancelled', async () => {
    tables.ai_runs = [running('run-1', { reservation_id: 'r1' })];
    expect((await runAiBillingRecovery(config)).closedRuns).toBe(1);
    expect(released).toEqual(['r1']);
    expect(byId('ai_runs', 'run-1')).toMatchObject({ status: 'CANCELLED', unresolved_reason: 'orphaned_run' });
  });

  it('whose usage could not be written is cancelled the same way, and keeps saying so', async () => {
    tables.ai_runs = [running('run-1', { billing_quality: 'UNRESOLVED', unresolved_reason: 'usage_not_recorded' })];
    expect((await runAiBillingRecovery(config)).closedRuns).toBe(1);
    expect(byId('ai_runs', 'run-1')).toMatchObject({ status: 'CANCELLED', billing_quality: 'UNRESOLVED', unresolved_reason: 'usage_not_recorded' });
  });

  it('stays RUNNING while its reservation cannot be released', async () => {
    tables.ai_runs = [running('run-1', { reservation_id: 'r1' })];
    stuck.add('r1');
    expect((await runAiBillingRecovery(config)).closedRuns).toBe(0);
    expect(byId('ai_runs', 'run-1').status).toBe('RUNNING');
    stuck.clear();
    expect((await runAiBillingRecovery(config)).closedRuns).toBe(1);
  });

  it('with recorded usage is settled for it, not cancelled', async () => {
    tables.ai_runs = [running('run-1', { reservation_id: 'r1' })];
    tables.ai_usage_events = [{ id: 'e1', run_id: 'run-1', provider_cost_usd: '0.0002', internal_cost_irr: '200' }];
    expect((await runAiBillingRecovery(config)).closedRuns).toBe(0);
    expect(byId('ai_runs', 'run-1').status).toBe('USAGE_RECORDED');
    expect(released).toEqual([]);
    // The usual wait for a run whose process may still be at work, then the settlement.
    byId('ai_runs', 'run-1').updated_at = minutesAgo(6);
    expect((await runAiBillingRecovery(config)).settledRuns).toBe(1);
    const settle = rpc.mock.calls.find(([fn]) => fn === 'ai_settle_run')!;
    expect(Number(settle[1].p_customer_charge_irr)).toBe(800);
  });

  it('is left alone while its usage cannot be read', async () => {
    tables.ai_runs = [running('run-1', { reservation_id: 'r1' })];
    unreadable.add('ai_usage_events');
    expect((await runAiBillingRecovery(config)).closedRuns).toBe(0);
    expect(byId('ai_runs', 'run-1').status).toBe('RUNNING');
    expect(released).toEqual([]);
  });

  it('that finished while the pass was at it keeps its status', async () => {
    tables.ai_runs = [running('run-1', { reservation_id: 'r1' })];
    rpc.mockImplementationOnce(async () => {
      byId('ai_runs', 'run-1').status = 'USAGE_RECORDED';
      return { data: null, error: null };
    });
    await runAiBillingRecovery(config);
    expect(byId('ai_runs', 'run-1').status).toBe('USAGE_RECORDED');
  });
});

describe('RECONCILED', () => {
  const settled = (id: string, over: Row): Row => running(id, { status: 'SETTLED', billing_quality: 'UNRESOLVED', ...over });
  const event = (runId: string, over: Row = {}): Row => ({
    id: `${runId}-e`, run_id: runId, component_type: 'INPUT_TOKENS', raw_usage_json: { finishReason: 'stop' },
    rate_card_version_id: 'card-1', provider_cost_currency: 'USD', usage_fx_id: null, ...over,
  });

  it.each([
    ['usage counted from the text', { billing_quality: 'ESTIMATED', cost_source: 'ESTIMATED_TOKENS' },
      { component_type: 'EMBEDDING_TOKENS', raw_usage_json: { batchSize: 1, chars: 400 } }],
    ['an estimate among counted usage', { billing_quality: 'ESTIMATED', cost_source: 'PROVIDER_USAGE' }, {}],
    ['a missing price', { unresolved_reason: 'billing_config_missing' }, { rate_card_version_id: null }],
    ['a conflict on an estimate', { unresolved_reason: 'INGESTION_CONFLICT', cost_source: 'ESTIMATED_TOKENS' }, {}],
    ['a conflict and a missing price', { unresolved_reason: 'INGESTION_CONFLICT' }, { rate_card_version_id: null }],
    ['a conflict and a missing exchange rate', { unresolved_reason: 'INGESTION_CONFLICT' }, { provider_cost_currency: 'EUR' }],
  ])('is never the label of a run with %s', async (_what, run, usage) => {
    tables.ai_runs = [settled('run-1', run)];
    tables.ai_usage_events = [event('run-1'), event('run-1', { id: 'e2', ...usage })];
    const before = byId('ai_runs', 'run-1').billing_quality;
    expect((await runAiBillingRecovery(config)).reconciled).toBe(0);
    expect(byId('ai_runs', 'run-1').billing_quality).toBe(before);
  });

  it('is the label once the conflict of a counted and priced run is resolved', async () => {
    tables.ai_runs = [settled('run-1', { unresolved_reason: 'INGESTION_CONFLICT' })];
    tables.ai_usage_events = [event('run-1')];
    tables.ai_usage_event_conflicts = [{ id: 'c1', run_id: 'run-1', resolved: false }];
    expect((await runAiBillingRecovery(config)).reconciled).toBe(0);
    tables.ai_usage_event_conflicts[0].resolved = true;
    unreadable.add('ai_usage_event_conflicts');
    expect((await runAiBillingRecovery(config)).reconciled).toBe(0);
    unreadable.clear();
    expect((await runAiBillingRecovery(config)).reconciled).toBe(1);
    expect(byId('ai_runs', 'run-1').billing_quality).toBe('RECONCILED');
  });

  it('a run that keeps its label is no reason for a pass', async () => {
    tables.ai_runs = [
      settled('run-1', { billing_quality: 'ESTIMATED' }),
      settled('run-2', { unresolved_reason: 'billing_config_missing' }),
    ];
    expect(await hasRecoveryWork(config)).toBe(false);
    tables.ai_runs.push(settled('run-3', { unresolved_reason: 'INGESTION_CONFLICT' }));
    expect(await hasRecoveryWork(config)).toBe(true);
  });
});

describe('the top-up before the next step', () => {
  const ctx = (used: bigint) => ({
    runId: 'run-1', workspaceId: 'ws-1', mode: 'ENFORCED', reservationId: 'r1', sellMultiplier: '1.37',
    totals: { providerCostUsd: 0n, internalCostIrr: used },
  }) as any;

  it('granted in full is enough, whatever the need has beyond the six stored decimals', async () => {
    tables.workspace_ai_reservations = [reservation('r1', { amount: '100' })];
    for (let i = 1; i <= 40; i += 1) {
      await ensureBudgetForNextStep(config, ctx(BigInt(i) * 123_456_789_123n), '1000.000001');
    }
    expect(rpc.mock.calls.filter(([fn]) => fn === 'ai_topup_reservation')).toHaveLength(40);
  });

  it('that comes short still refuses the step', async () => {
    tables.workspace_ai_reservations = [reservation('r1', { amount: '100' })];
    rpc.mockImplementationOnce(async (_fn, args) => ({ data: Number(args.p_delta) - 0.000001, error: null }));
    await expect(ensureBudgetForNextStep(config, ctx(0n), '1000')).rejects.toMatchObject({ code: 'ai_allowance_exhausted' });
  });
});
