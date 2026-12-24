/**
 * A change of the Free plan reaches the workspaces that are on it. Such a
 * workspace has no subscription row, or one of a plan that ended: Free is what
 * billing_effective_plan_id() answers when no subscription is in force.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const FREE = id(901);
const PRO = id(902);

const state = {
  tables: {} as Record<string, Row[]>,
  job: null as Row | null,
  /** billing_effective_plan_id(workspace); an Error is a failed read. */
  planOf: {} as Record<string, string | null | Error>,
  failRead: '' as string,
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
};

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let order = 'id';
  let limit = Infinity;
  const run = () => {
    if (state.failRead === table) return { data: null, error: { message: 'unavailable' } };
    const rows = (state.tables[table] || []).filter((r) => filters.every((f) => f(r)))
      .sort((a, b) => String(a[order]).localeCompare(String(b[order]))).slice(0, limit);
    return { data: rows, error: null };
  };
  const q = {
    select: () => q,
    eq: (col: string, v: unknown) => { filters.push((r) => r[col] === v); return q; },
    gt: (col: string, v: string) => { filters.push((r) => String(r[col]) > v); return q; },
    order: (col: string) => { order = col; return q; },
    limit: (n: number) => { limit = n; return q; },
    maybeSingle: async () => { const { data, error } = run(); return { data: data?.[0] ?? null, error }; },
    then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, no),
  };
  return q;
}

vi.mock('../../../server/supabase', () => ({
  getServiceClient: () => ({
    from: query,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.calls.push({ fn, args });
      if (fn === 'claim_entitlement_fanout_jobs') return { data: state.job ? [state.job] : [], error: null };
      if (fn === 'complete_entitlement_fanout') return { data: 'completed', error: null };
      if (fn === 'billing_effective_plan_id') {
        const plan = state.planOf[String(args.p_workspace_id)] ?? null;
        return plan instanceof Error ? { data: null, error: { message: plan.message } } : { data: plan, error: null };
      }
      return { data: true, error: null };
    },
  }),
}));
vi.mock('../../../server/middleware/featureGating', () => ({
  clearEntitlementCache: () => {},
  checkModuleAccess: async () => ({ allowed: true }),
}));
vi.mock('../../../server/services/ai-agent/knowledgeIndex/kbEvents', () => ({ enqueueKnowledgeBaseCatchup: async () => ({ ok: true }) }));

import { drainEntitlementFanoutJobs } from '../../../server/services/billing/entitlementFanout';
import type { ServerConfig } from '../../../server/config';

const config = { supabaseUrl: 'https://x.test', supabaseServiceRoleKey: 'k' } as ServerConfig;
const job = (planId: string) => ({
  id: 'job-1', scope: 'plan', source: 'plan_definition', plan_id: planId, cursor_workspace_id: null, attempts: 1,
  requested_generation: 1, processing_generation: 1, claim_token: 't', claim_expires_at: new Date(Date.now() + 60_000).toISOString(),
});

async function drain(pageSize = 2) {
  const seen: string[] = [];
  const summary = await drainEntitlementFanoutJobs(config, {
    workerId: 'w1', pageSize, enqueueCatchup: async (w) => { seen.push(w); return { ok: true }; },
  });
  return { seen, summary };
}
const last = (fn: string) => state.calls.filter((c) => c.fn === fn).at(-1)?.args;

beforeEach(() => {
  state.calls = [];
  state.failRead = '';
  state.job = job(FREE);
  state.tables = {
    billing_plans: [{ id: FREE, slug: 'free' }, { id: PRO, slug: 'pro' }],
    workspaces: [1, 2, 3, 4, 5].map((n) => ({ id: id(n) })),
    // 1, 4: never subscribed. 2, 5: on Pro. 3: its Pro ended.
    workspace_subscriptions: [
      { workspace_id: id(2), plan_id: PRO, status: 'active' },
      { workspace_id: id(3), plan_id: PRO, status: 'expired' },
      { workspace_id: id(5), plan_id: PRO, status: 'active' },
    ],
  };
  state.planOf = { [id(1)]: FREE, [id(2)]: PRO, [id(3)]: FREE, [id(4)]: FREE, [id(5)]: PRO };
});

describe('a change of the Free plan', () => {
  it('reaches every workspace that is on Free, and no other', async () => {
    const { seen, summary } = await drain();
    expect(seen).toEqual([id(1), id(3), id(4)]);
    expect(summary).toMatchObject({ processed: 3, skippedIneligible: 2, completed: 1, retryableFailures: 0 });
    expect(last('complete_entitlement_fanout')?._cursor_workspace_id).toBe(id(5));
  });

  it('stops before a workspace whose plan cannot be read, to be taken up again there', async () => {
    state.planOf[id(3)] = new Error('unavailable');
    const { seen, summary } = await drain(10);
    expect(seen).toEqual([id(1)]);
    expect(summary).toMatchObject({ processed: 1, retryableFailures: 1, completed: 0 });
    expect(last('advance_entitlement_fanout')?._cursor_workspace_id).toBe(id(2));
  });

  it('is retried, not completed, while the plan cannot be read', async () => {
    state.failRead = 'billing_plans';
    const { seen, summary } = await drain();
    expect(seen).toEqual([]);
    expect(summary).toMatchObject({ completed: 0, lookupFailures: 1 });
    expect(last('fail_entitlement_fanout')?._error_code).toBe('fanout_lookup_failed');
  });
});

describe('a change of another plan', () => {
  it('reaches the workspaces with a subscription to it, asking nothing more about them', async () => {
    state.job = job(PRO);
    const { seen, summary } = await drain();
    expect(seen).toEqual([id(2), id(3), id(5)]);
    expect(summary.completed).toBe(1);
    expect(state.calls.some((c) => c.fn === 'billing_effective_plan_id')).toBe(false);
  });
});
