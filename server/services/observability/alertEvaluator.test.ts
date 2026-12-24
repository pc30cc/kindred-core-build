/**
 * Correctness surface for the TypeScript replacement of the SQL
 * evaluate_alert_rules() function — the highest-risk part of the Live
 * Monitoring migration. Uses the REAL in-memory collector (fed synthetic
 * data) rather than mocking it, so these tests exercise the actual
 * integration between the evaluator and the collector's query methods.
 * Only the Supabase client (alert_rules / alert_events / widget_platform_settings)
 * is faked.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getMonitoringCollector, __resetMonitoringCollectorForTests } from './collector/index.js';
import type { ServerConfig } from '../../config.js';
import type { AlertRuleRow } from './alertEvaluator.js';

/** The columns of an alert_events insert that the fake and the tests read. */
interface AlertInsert {
  rule_id: string;
  rule_slug: string;
  severity: string;
  state: string;
  metric_value: number;
}

/** What an update of alert_events writes: a transition sends the columns it changes. */
interface AlertPatch {
  state?: string;
  severity?: string;
  [column: string]: unknown;
}

interface FakeError {
  message: string;
}

interface FakeResult {
  data: unknown;
  error: FakeError | null;
}

/** The supabase-js calls the evaluator makes, as far as it chains them. */
interface FakeChain extends PromiseLike<FakeResult> {
  select: () => FakeChain;
  eq: (column: string, value: unknown) => FakeChain;
  in: (column: string, values: unknown[]) => FakeChain;
  order: () => FakeChain;
  limit: () => FakeChain;
  maybeSingle: () => Promise<FakeResult>;
  insert: (payload: AlertInsert) => { select: () => { single: () => Promise<FakeResult> } };
  update: (payload: AlertPatch) => { eq: (column: string, value: string) => Promise<{ error: FakeError | null }> };
}

type ForceError = 'rulesRead' | 'openRead' | 'insert' | 'update' | 'settingsRead' | undefined;

interface FakeState {
  rules: AlertRuleRow[];
  openEventsByRule: Record<string, Array<{ id: string; severity: string }>>;
  inserted: AlertInsert[];
  updated: Array<{ id: string; patch: AlertPatch }>;
  combinedOpenSlugs: string[];
  budgetMb?: number;
  /** Fix 3 regression support: makes the next matching call return an error once, then clears itself. */
  forceError?: ForceError;
  nextEventId?: number;
  /** Counts reads of alert_events, so the N+1 regression is assertable. */
  alertEventReads?: number;
}

function makeFakeSb(state: FakeState) {
  const from = (name: string) => {
    const f: Record<string, unknown> = {};
    const resolve = (): FakeResult => {
      if (name === 'alert_rules') {
        if (state.forceError === 'rulesRead') {
          state.forceError = undefined;
          return { data: null, error: { message: 'boom-rulesRead' } };
        }
        return { data: state.rules, error: null };
      }
      if (name === 'alert_events' && f.state === 'open') {
        // loadOpenAlertIndex's ONE batched read of every open incident. It
        // replaced both the per-rule lookup inside applyRuleResult and the
        // per-combined-rule subrule lookup, so this single branch now serves
        // everything the evaluator reads from alert_events in a pass.
        state.alertEventReads = (state.alertEventReads || 0) + 1;
        if (state.forceError === 'openRead') {
          state.forceError = undefined;
          return { data: null, error: { message: 'boom-openRead' } };
        }
        const rows: Array<{ id: string; severity: string; rule_id: string; rule_slug: string | null }> = [];
        const slugsAlreadyCarried = new Set<string>();
        for (const [ruleId, evts] of Object.entries(state.openEventsByRule)) {
          const owning = state.rules.find((r) => r.id === ruleId);
          if (owning?.slug) slugsAlreadyCarried.add(owning.slug);
          for (const e of evts) rows.push({ ...e, rule_id: ruleId, rule_slug: owning?.slug ?? null });
        }
        // Open subrule incidents a test declares by slug ALONE, with no
        // corresponding openEventsByRule row. A synthetic rule_id keeps those
        // distinct in the index.
        //
        // A slug already carried by a real row above is skipped, because the
        // two fake fields are two ways of describing ONE open incident: a
        // test that sets openEventsByRule['r-child'] AND lists r-child's slug
        // in combinedOpenSlugs means a single alert, and the two split
        // queries this batched read replaced could never have seen it twice.
        // Emitting both would put a duplicate in the index that a resolve
        // cannot clear — the evaluator deletes by rule id, so the synthetic
        // twin would survive and a combined rule would go on counting a child
        // that had just resolved. Postgres has no such twin: one open
        // incident is one row.
        for (const slug of state.combinedOpenSlugs) {
          if (slugsAlreadyCarried.has(slug)) continue;
          rows.push({ id: `synthetic-${slug}`, severity: 'critical', rule_id: `__slug__:${slug}`, rule_slug: slug });
        }
        return { data: rows, error: null };
      }
      return { data: [], error: null };
    };
    const chain: FakeChain = {
      select: () => chain,
      eq: (c: string, v: unknown) => {
        f[c] = v;
        return chain;
      },
      in: (c: string, v: unknown[]) => {
        f[c] = v;
        return chain;
      },
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => {
        if (name === 'widget_platform_settings') {
          if (state.forceError === 'settingsRead') {
            state.forceError = undefined;
            return { data: null, error: { message: 'boom-settingsRead' } };
          }
          return { data: { perf_memory_budget_mb: state.budgetMb ?? 512 }, error: null };
        }
        return { data: null, error: null };
      },
      // `.insert(row).select('id').single()` — the evaluator needs the new id
      // back so it can mirror the freshly opened incident into the pass-wide
      // index without paying for a re-read.
      insert: (payload: AlertInsert) => ({
        select: () => ({
          single: async () => {
            if (state.forceError === 'insert') {
              state.forceError = undefined;
              return { data: null, error: { message: 'boom-insert' } };
            }
            state.inserted.push(payload);
            // Live-mutate so a rule evaluated later in the SAME tick (e.g. a
            // combined rule reading its subrules' open state) observes this
            // write — needed for the Fix 4 determinism regression test. The
            // evaluator keeps its own in-pass index in step; mirroring here
            // too keeps the NEXT pass's batched read truthful.
            state.nextEventId = (state.nextEventId || 0) + 1;
            const id = `evt-auto-${state.nextEventId}`;
            if (!state.openEventsByRule[payload.rule_id]) state.openEventsByRule[payload.rule_id] = [];
            state.openEventsByRule[payload.rule_id].unshift({ id, severity: payload.severity });
            if (payload.state === 'open' && !state.combinedOpenSlugs.includes(payload.rule_slug)) {
              state.combinedOpenSlugs.push(payload.rule_slug);
            }
            return { data: { id }, error: null };
          },
        }),
      }),
      update: (payload: AlertPatch) => ({
        eq: async (_c: string, v: string) => {
          if (state.forceError === 'update') {
            state.forceError = undefined;
            return { error: { message: 'boom-update' } };
          }
          state.updated.push({ id: v, patch: payload });
          // Mirror the write into the live-read state (see insert() above).
          for (const [ruleId, rows] of Object.entries(state.openEventsByRule)) {
            const row = rows.find((r) => r.id === v);
            if (!row) continue;
            if (payload.state === 'resolved') {
              state.openEventsByRule[ruleId] = rows.filter((r) => r.id !== v);
              const rule = state.rules.find((r) => r.id === ruleId);
              if (rule) state.combinedOpenSlugs = state.combinedOpenSlugs.filter((s) => s !== rule.slug);
            } else if (payload.severity) {
              row.severity = payload.severity;
            }
          }
          return { error: null };
        },
      }),
      then: (res, rej) => Promise.resolve(resolve()).then(res, rej),
    };
    return chain;
  };
  return { from };
}

let fakeState: FakeState;
vi.mock('../../supabase.js', () => ({ getServiceClient: () => makeFakeSb(fakeState) }));

function rule(overrides: Partial<AlertRuleRow>): AlertRuleRow {
  return {
    id: 'rule-1',
    slug: 'test-rule',
    kind: 'count',
    metric: null,
    numerator: null,
    denominator: null,
    route_group: null,
    window_seconds: 300,
    warn_threshold: 5,
    critical_threshold: 10,
    min_sample: 0,
    subrules: [],
    aggregation: null,
    enabled: true,
    ...overrides,
  };
}

beforeEach(async () => {
  __resetMonitoringCollectorForTests();
  // Golden semantics below are per-tick; flap damping is covered by its own
  // suite at the bottom of this file.
  const ev = await import('./alertEvaluator.js');
  ev.__resetAlertFlapStateForTests();
  ev.__setAlertFlapTuningForTests({ open: 1, clear: 1, touchDelta: 0 });
  fakeState = { rules: [], openEventsByRule: {}, inserted: [], updated: [], combinedOpenSlugs: [] };
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
});

const importEvaluator = () => import('./alertEvaluator.js');

describe('alertEvaluator — count kind', () => {
  it('golden comparison: matches the SQL semantics (COUNT(*) >= threshold) and opens a new alert', async () => {
    const collector = getMonitoringCollector();
    for (let i = 0; i < 12; i++) collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });
    fakeState.rules = [rule({ id: 'r-count', slug: 'subscribe-failed-spike', kind: 'count', metric: 'realtime.subscribe_failed', warn_threshold: 5, critical_threshold: 10 })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    const result = await evaluateAlertRulesInMemory({} as ServerConfig);

    expect(result.evaluated).toBe(1);
    expect(result.state_changes).toBe(1);
    expect(fakeState.inserted).toHaveLength(1);
    expect(fakeState.inserted[0]).toMatchObject({ rule_id: 'r-count', severity: 'critical', metric_value: 12, threshold_value: 10 });
  });

  it('does not fire below warn_threshold', async () => {
    const collector = getMonitoringCollector();
    for (let i = 0; i < 3; i++) collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });
    fakeState.rules = [rule({ id: 'r-count', kind: 'count', metric: 'realtime.subscribe_failed' })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    const result = await evaluateAlertRulesInMemory({} as ServerConfig);

    expect(result.state_changes).toBe(0);
    expect(fakeState.inserted).toHaveLength(0);
  });

  it('resolves an existing open alert once the count drops back below warn_threshold', async () => {
    fakeState.openEventsByRule['r-count'] = [{ id: 'evt-1', severity: 'critical' }];
    fakeState.rules = [rule({ id: 'r-count', kind: 'count', metric: 'realtime.subscribe_failed' })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    const result = await evaluateAlertRulesInMemory({} as ServerConfig);

    expect(result.state_changes).toBe(1);
    expect(fakeState.updated).toHaveLength(1);
    expect(fakeState.updated[0]).toMatchObject({ id: 'evt-1', patch: { state: 'resolved' } });
    // How severe it was stays on the row: the hourly figures and the
    // alert-rate rule count resolved alerts by it.
    expect(fakeState.updated[0].patch).not.toHaveProperty('severity');
    // Its webhook is a new message: the attempts of the one before are not its.
    expect(fakeState.updated[0].patch).toMatchObject({ webhook_status: 'pending', webhook_attempts: 0, webhook_last_attempt_at: null });
  });
});

describe('alertEvaluator — ratio kind', () => {
  it('golden comparison: matches SQL semantics (num/den, gated by min_sample)', async () => {
    const collector = getMonitoringCollector();
    for (let i = 0; i < 5; i++) collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });
    for (let i = 0; i < 20; i++) collector.recordRealtimeMetric({ metric: 'realtime.token_minted' });
    fakeState.rules = [
      rule({ id: 'r-ratio', kind: 'ratio', numerator: 'realtime.subscribe_failed', denominator: 'realtime.token_minted', warn_threshold: 0.1, critical_threshold: 0.2, min_sample: 10 }),
    ];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    await evaluateAlertRulesInMemory({} as ServerConfig);

    // 5/20 = 0.25 >= critical_threshold 0.2
    expect(fakeState.inserted[0]).toMatchObject({ severity: 'critical', metric_value: 0.25, sample_size: 20 });
  });

  it('treats a below-min_sample denominator as zero (no false alarm on tiny samples)', async () => {
    const collector = getMonitoringCollector();
    collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });
    collector.recordRealtimeMetric({ metric: 'realtime.token_minted' });
    fakeState.rules = [
      rule({ id: 'r-ratio', kind: 'ratio', numerator: 'realtime.subscribe_failed', denominator: 'realtime.token_minted', warn_threshold: 0.1, critical_threshold: 0.2, min_sample: 10 }),
    ];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    const result = await evaluateAlertRulesInMemory({} as ServerConfig);

    // 1/1 = 100% would fire if not gated by min_sample — must not fire.
    expect(result.state_changes).toBe(0);
    expect(fakeState.inserted).toHaveLength(0);
  });
});

describe('alertEvaluator — perf_p95 / perf_error_rate kinds', () => {
  it('fires perf_p95 when the collector reports a high percentile with enough samples', async () => {
    const collector = getMonitoringCollector();
    for (let i = 0; i < 25; i++) {
      collector.recordRequestSample({ routeGroup: 'realtime.operator_connect', method: 'POST', statusCode: 200, durationMs: 2000 });
    }
    fakeState.rules = [rule({ id: 'r-p95', kind: 'perf_p95', route_group: 'realtime.operator_connect', warn_threshold: 800, critical_threshold: 1500, min_sample: 20 })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    await evaluateAlertRulesInMemory({} as ServerConfig);

    expect(fakeState.inserted[0]).toMatchObject({ severity: 'critical' });
  });

  it('fires perf_error_rate proportional to observed 5xx ratio', async () => {
    const collector = getMonitoringCollector();
    for (let i = 0; i < 20; i++) {
      collector.recordRequestSample({ routeGroup: 'widget.bootstrap', method: 'POST', statusCode: i < 10 ? 500 : 200, durationMs: 50 });
    }
    fakeState.rules = [rule({ id: 'r-err', kind: 'perf_error_rate', route_group: 'widget.bootstrap', warn_threshold: 0.1, critical_threshold: 0.3, min_sample: 10 })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    await evaluateAlertRulesInMemory({} as ServerConfig);

    expect(fakeState.inserted[0]).toMatchObject({ severity: 'critical', metric_value: 0.5 });
  });
});

describe('alertEvaluator — process_avg / process_ratio kinds', () => {
  it('process_avg (rss_pct_of_budget) never fires on an empty trend window (no sampler tick yet)', async () => {
    // The trend ring is only populated by the collector's own 60s sampler
    // (not exercised here); this proves the min_sample gate correctly
    // suppresses a false alert on zero samples rather than misreporting.
    // The actual AVG(a)/AVG(b) arithmetic is covered in processCollector.test.ts.
    fakeState.budgetMb = 256;
    fakeState.rules = [rule({ id: 'r-proc', kind: 'process_avg', metric: 'rss_pct_of_budget', warn_threshold: 0.5, critical_threshold: 0.8, min_sample: 1 })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    const result = await evaluateAlertRulesInMemory({} as ServerConfig);

    // No trend samples recorded yet in this fresh collector — never fires
    // on an empty window rather than misreporting.
    expect(fakeState.inserted).toHaveLength(0);
    expect(result.evaluated).toBe(1);
  });

  it('unknown process_avg metric name is inert (matches SQL ELSE v_value:=0 branch)', async () => {
    fakeState.rules = [rule({ id: 'r-proc-bad', kind: 'process_avg', metric: 'not_a_real_metric', warn_threshold: 0, critical_threshold: 0 })];
    const { evaluateAlertRulesInMemory } = await importEvaluator();
    const result = await evaluateAlertRulesInMemory({} as ServerConfig);
    expect(result.state_changes).toBe(0);
  });
});

describe('alertEvaluator — combined kind', () => {
  it('counts distinct open subrule slugs and fires without a min_sample gate', async () => {
    fakeState.combinedOpenSlugs = ['sub-a', 'sub-b', 'sub-b']; // duplicate rule_slug should count once (COUNT(DISTINCT))
    fakeState.rules = [rule({ id: 'r-combined', kind: 'combined', subrules: ['sub-a', 'sub-b', 'sub-c'], warn_threshold: 1, critical_threshold: 2 })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    await evaluateAlertRulesInMemory({} as ServerConfig);

    expect(fakeState.inserted[0]).toMatchObject({ severity: 'critical', metric_value: 2, sample_size: 3 });
  });

  it('no open subrules → resolves an existing combined alert', async () => {
    fakeState.openEventsByRule['r-combined'] = [{ id: 'evt-combined', severity: 'critical' }];
    fakeState.combinedOpenSlugs = [];
    fakeState.rules = [rule({ id: 'r-combined', kind: 'combined', subrules: ['sub-a', 'sub-b'], warn_threshold: 1, critical_threshold: 2 })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    await evaluateAlertRulesInMemory({} as ServerConfig);

    expect(fakeState.updated[0]).toMatchObject({ id: 'evt-combined', patch: { state: 'resolved' } });
  });
});

describe('alertEvaluator — lifecycle edge cases', () => {
  it('re-severity change updates the existing open row instead of inserting a duplicate', async () => {
    fakeState.openEventsByRule['r-count'] = [{ id: 'evt-1', severity: 'warn' }];
    const collector = getMonitoringCollector();
    for (let i = 0; i < 12; i++) collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });
    fakeState.rules = [rule({ id: 'r-count', kind: 'count', metric: 'realtime.subscribe_failed', warn_threshold: 5, critical_threshold: 10 })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    const result = await evaluateAlertRulesInMemory({} as ServerConfig);

    expect(result.state_changes).toBe(1);
    expect(fakeState.inserted).toHaveLength(0);
    expect(fakeState.updated[0]).toMatchObject({ id: 'evt-1', patch: { severity: 'critical' } });
    expect(fakeState.updated[0].patch).toMatchObject({ webhook_status: 'pending', webhook_attempts: 0, webhook_last_attempt_at: null });
  });

  it('same severity persisting writes NOTHING (alert_events is lifecycle-only, not a live metric store)', async () => {
    fakeState.openEventsByRule['r-count'] = [{ id: 'evt-1', severity: 'critical' }];
    const collector = getMonitoringCollector();
    for (let i = 0; i < 12; i++) collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });
    fakeState.rules = [rule({ id: 'r-count', kind: 'count', metric: 'realtime.subscribe_failed', warn_threshold: 5, critical_threshold: 10 })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    const result = await evaluateAlertRulesInMemory({} as ServerConfig);
    // A second cycle with a wildly different metric value must still not write.
    for (let i = 0; i < 40; i++) collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });
    await evaluateAlertRulesInMemory({} as ServerConfig);

    expect(result.state_changes).toBe(0);
    expect(fakeState.updated).toHaveLength(0);
    expect(fakeState.inserted).toHaveLength(0);
  });


  it('a disabled rule is not evaluated, and its open alert ends', async () => {
    fakeState.openEventsByRule['r-off'] = [{ id: 'evt-off', severity: 'critical' }];
    fakeState.openEventsByRule['r-both'] = [{ id: 'evt-both', severity: 'warn' }];
    const collector = getMonitoringCollector();
    for (let i = 0; i < 12; i++) collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });
    fakeState.rules = [
      rule({ id: 'r-off', slug: 'off', kind: 'count', metric: 'realtime.subscribe_failed', enabled: false }),
      rule({ id: 'r-both', slug: 'both', kind: 'combined', subrules: ['off'], warn_threshold: 1, critical_threshold: 2 }),
    ];
    const { evaluateAlertRulesInMemory } = await importEvaluator();
    const result = await evaluateAlertRulesInMemory({} as ServerConfig);

    expect(result).toMatchObject({ evaluated: 1, state_changes: 2 });
    // The combined rule no longer counts it.
    expect(fakeState.updated.map((u) => [u.id, u.patch.state])).toEqual([['evt-off', 'resolved'], ['evt-both', 'resolved']]);
    expect(fakeState.updated[0].patch).toMatchObject({ details: { resolved: { reason: 'rule_disabled' } }, webhook_status: 'pending' });
  });
});

describe('alertEvaluator — Supabase error handling (Fix 3)', () => {
  it('a failed read of the current open alert_events row throws rather than proceeding as "no open alert"', async () => {
    fakeState.openEventsByRule['r-count'] = [{ id: 'evt-1', severity: 'critical' }];
    fakeState.forceError = 'openRead';
    fakeState.rules = [rule({ id: 'r-count', kind: 'count', metric: 'realtime.subscribe_failed' })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    await expect(evaluateAlertRulesInMemory({} as ServerConfig)).rejects.toThrow(/boom-openRead/);

    // Must not have interpreted the failed read as "no open row" and
    // inserted a duplicate alert on top of the one that's actually open.
    expect(fakeState.inserted).toHaveLength(0);
    expect(fakeState.updated).toHaveLength(0);
  });

  it('a failed insert (opening a new alert) throws and is never counted as a state change', async () => {
    const collector = getMonitoringCollector();
    for (let i = 0; i < 12; i++) collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });
    fakeState.forceError = 'insert';
    fakeState.rules = [rule({ id: 'r-count', kind: 'count', metric: 'realtime.subscribe_failed', warn_threshold: 5, critical_threshold: 10 })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    await expect(evaluateAlertRulesInMemory({} as ServerConfig)).rejects.toThrow(/boom-insert/);
    expect(fakeState.inserted).toHaveLength(0);
  });

  it('a failed update (severity change on an open alert) throws rather than silently keeping stale severity', async () => {
    fakeState.openEventsByRule['r-count'] = [{ id: 'evt-1', severity: 'warn' }];
    const collector = getMonitoringCollector();
    for (let i = 0; i < 12; i++) collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });
    fakeState.forceError = 'update';
    fakeState.rules = [rule({ id: 'r-count', kind: 'count', metric: 'realtime.subscribe_failed', warn_threshold: 5, critical_threshold: 10 })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    await expect(evaluateAlertRulesInMemory({} as ServerConfig)).rejects.toThrow(/boom-update/);
    expect(fakeState.updated).toHaveLength(0);
  });

  it('a failed resolve update throws rather than leaving the alert silently stuck open', async () => {
    fakeState.openEventsByRule['r-count'] = [{ id: 'evt-1', severity: 'critical' }];
    fakeState.forceError = 'update';
    fakeState.rules = [rule({ id: 'r-count', kind: 'count', metric: 'realtime.subscribe_failed' })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    await expect(evaluateAlertRulesInMemory({} as ServerConfig)).rejects.toThrow(/boom-update/);
    expect(fakeState.updated).toHaveLength(0);
  });

  it('a failed open-incident read throws rather than evaluating a combined rule on an empty set', async () => {
    // Combined rules no longer issue their own subrule query — they read the
    // pass-wide index built by the single batched read. The guarantee the old
    // per-combined-rule read carried has to survive that move: if the read
    // fails, the pass aborts. It must never degrade to "no open subrules",
    // which would resolve live incidents and then re-open them next cycle.
    fakeState.combinedOpenSlugs = ['sub-a'];
    fakeState.forceError = 'openRead';
    fakeState.rules = [rule({ id: 'r-combined', kind: 'combined', subrules: ['sub-a', 'sub-b'], warn_threshold: 1, critical_threshold: 2 })];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    await expect(evaluateAlertRulesInMemory({} as ServerConfig)).rejects.toThrow(/boom-openRead/);
    expect(fakeState.inserted).toHaveLength(0);
    expect(fakeState.updated).toHaveLength(0);
  });
});

describe('alertEvaluator — alert_events read count is independent of rule count', () => {
  it('reads alert_events exactly once per pass, whatever the rule count', async () => {
    // The Disk IO regression this guards: applyRuleResult used to issue one
    // SELECT per rule and evaluateCombinedRule one more per combined rule. At
    // the 27 enabled rules production runs, that was ~29 reads per pass on a
    // 60s ticker — about one PostgREST request per second, around the clock,
    // purely to ask "is this rule already open?".
    const collector = getMonitoringCollector();
    for (let i = 0; i < 12; i++) collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });

    fakeState.rules = [];
    for (let i = 0; i < 27; i++) {
      fakeState.rules.push(
        rule({
          id: `r-${i}`,
          slug: `rule-${i}`,
          kind: 'count',
          metric: 'realtime.subscribe_failed',
          warn_threshold: 5,
          critical_threshold: 10,
        }),
      );
    }
    fakeState.rules.push(
      rule({ id: 'r-comb-1', slug: 'comb-1', kind: 'combined', subrules: ['rule-0', 'rule-1'], warn_threshold: 1, critical_threshold: 2 }),
      rule({ id: 'r-comb-2', slug: 'comb-2', kind: 'combined', subrules: ['rule-2'], warn_threshold: 1, critical_threshold: 2 }),
    );

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    const result = await evaluateAlertRulesInMemory({} as ServerConfig);

    expect(result.evaluated).toBe(29);
    expect(fakeState.alertEventReads).toBe(1);
  });

  it('a combined rule still sees an incident opened by a base rule in the SAME pass', async () => {
    // The batched read happens before any rule runs, so the only thing that
    // can carry an in-pass write to a later combined rule is the index being
    // mutated as applyRuleResult writes. Without that mirroring this counts 0.
    const collector = getMonitoringCollector();
    for (let i = 0; i < 12; i++) collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });

    fakeState.rules = [
      rule({ id: 'r-base', slug: 'base-slug', kind: 'count', metric: 'realtime.subscribe_failed', warn_threshold: 5, critical_threshold: 10 }),
      rule({ id: 'r-comb', slug: 'comb', kind: 'combined', subrules: ['base-slug'], warn_threshold: 1, critical_threshold: 2 }),
    ];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    await evaluateAlertRulesInMemory({} as ServerConfig);

    const combinedInsert = fakeState.inserted.find((r) => r.rule_id === 'r-comb');
    expect(combinedInsert).toBeTruthy();
    expect(combinedInsert).toMatchObject({ metric_value: 1 });
  });

  it('a combined rule stops counting an incident resolved by a base rule in the SAME pass', async () => {
    // Mirror image of the test above: the resolve branch has to DELETE from
    // the index, or the combined rule keeps counting an incident Postgres has
    // already closed.
    fakeState.openEventsByRule['r-base'] = [{ id: 'evt-base', severity: 'critical' }];
    fakeState.rules = [
      rule({ id: 'r-base', slug: 'base-slug', kind: 'count', metric: 'realtime.subscribe_failed', warn_threshold: 5, critical_threshold: 10 }),
      rule({ id: 'r-comb', slug: 'comb', kind: 'combined', subrules: ['base-slug'], warn_threshold: 1, critical_threshold: 2 }),
    ];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    await evaluateAlertRulesInMemory({} as ServerConfig);

    // No metrics recorded -> the base rule clears and resolves, so the
    // combined rule must evaluate against zero open subrules and not open.
    const resolved = fakeState.updated.find((u) => u.id === 'evt-base');
    expect(resolved?.patch).toMatchObject({ state: 'resolved' });
    expect(fakeState.inserted.find((r) => r.rule_id === 'r-comb')).toBeUndefined();
  });
});

describe('alertEvaluator — deterministic combined-rule evaluation (Fix 4)', () => {
  it('a combined rule fires in the SAME tick its child rule opens, even when the DB returns the combined rule before its children', async () => {
    const collector = getMonitoringCollector();
    for (let i = 0; i < 12; i++) collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });

    const childRule = rule({
      id: 'r-child',
      slug: 'child-slug',
      kind: 'count',
      metric: 'realtime.subscribe_failed',
      warn_threshold: 5,
      critical_threshold: 10,
    });
    const comboRule = rule({
      id: 'r-combo',
      slug: 'combo-slug',
      kind: 'combined',
      subrules: ['child-slug'],
      warn_threshold: 1,
      critical_threshold: 1,
    });
    // Adversarial DB row order: the combined rule comes back BEFORE its
    // child. Naive DB-order iteration would evaluate the combined rule
    // first, see zero open subrules (the child hasn't opened yet this
    // tick), and miss the correlated alert until the next cycle.
    fakeState.rules = [comboRule, childRule];
    fakeState.openEventsByRule = {};
    fakeState.combinedOpenSlugs = [];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    const result = await evaluateAlertRulesInMemory({} as ServerConfig);

    expect(result.evaluated).toBe(2);
    const childAlert = fakeState.inserted.find((i) => i.rule_id === 'r-child');
    const comboAlert = fakeState.inserted.find((i) => i.rule_id === 'r-combo');
    expect(childAlert).toMatchObject({ severity: 'critical' });
    // The combined rule must see the child's alert as already open in this
    // same tick, not one cycle later.
    expect(comboAlert).toMatchObject({ severity: 'critical', metric_value: 1 });
  });

  it('a combined rule correctly resolves in the same tick its last open child resolves, regardless of row order', async () => {
    fakeState.openEventsByRule = {
      'r-child': [{ id: 'evt-child', severity: 'critical' }],
      'r-combo': [{ id: 'evt-combo', severity: 'critical' }],
    };
    fakeState.combinedOpenSlugs = ['child-slug'];

    const childRule = rule({ id: 'r-child', slug: 'child-slug', kind: 'count', metric: 'realtime.subscribe_failed', warn_threshold: 5, critical_threshold: 10 });
    const comboRule = rule({ id: 'r-combo', slug: 'combo-slug', kind: 'combined', subrules: ['child-slug'], warn_threshold: 1, critical_threshold: 1 });
    // Combined rule listed first again — no traffic recorded, so the child
    // rule's count is 0 and it resolves this tick.
    fakeState.rules = [comboRule, childRule];

    const { evaluateAlertRulesInMemory } = await importEvaluator();
    await evaluateAlertRulesInMemory({} as ServerConfig);

    const childResolve = fakeState.updated.find((u) => u.id === 'evt-child');
    const comboResolve = fakeState.updated.find((u) => u.id === 'evt-combo');
    expect(childResolve).toMatchObject({ patch: { state: 'resolved' } });
    expect(comboResolve).toMatchObject({ patch: { state: 'resolved' } });
  });
});


describe('alertEvaluator — flap damping', () => {
  it('needs a sustained breach before opening an incident, then only one insert', async () => {
    const collector = getMonitoringCollector();
    for (let i = 0; i < 12; i++) collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });
    fakeState.rules = [rule({ id: 'r-flap', kind: 'count', metric: 'realtime.subscribe_failed', warn_threshold: 5, critical_threshold: 10 })];

    const ev = await importEvaluator();
    ev.__resetAlertFlapStateForTests(); // back to production tuning

    await ev.evaluateAlertRulesInMemory({} as ServerConfig);
    expect(fakeState.inserted).toHaveLength(0);
    await ev.evaluateAlertRulesInMemory({} as ServerConfig);
    expect(fakeState.inserted).toHaveLength(0);
    await ev.evaluateAlertRulesInMemory({} as ServerConfig);
    expect(fakeState.inserted).toHaveLength(1);
  });

  it('does not resolve an open incident on a single clear sample', async () => {
    fakeState.openEventsByRule['r-flap'] = [{ id: 'evt-flap', severity: 'critical' }];
    fakeState.rules = [rule({ id: 'r-flap', kind: 'count', metric: 'realtime.subscribe_failed' })];

    const ev = await importEvaluator();
    ev.__resetAlertFlapStateForTests();

    const first = await ev.evaluateAlertRulesInMemory({} as ServerConfig);
    expect(first.state_changes).toBe(0);
    expect(fakeState.updated).toHaveLength(0);
    await ev.evaluateAlertRulesInMemory({} as ServerConfig);
    const third = await ev.evaluateAlertRulesInMemory({} as ServerConfig);
    expect(third.state_changes).toBe(1);
    expect(fakeState.updated).toHaveLength(1);
  });

  it('skips the "still breaching" write when the metric has barely moved', async () => {
    const collector = getMonitoringCollector();
    for (let i = 0; i < 12; i++) collector.recordRealtimeMetric({ metric: 'realtime.subscribe_failed' });
    fakeState.openEventsByRule['r-flap'] = [{ id: 'evt-flap', severity: 'critical' }];
    fakeState.rules = [rule({ id: 'r-flap', kind: 'count', metric: 'realtime.subscribe_failed', warn_threshold: 5, critical_threshold: 10 })];

    const ev = await importEvaluator();
    ev.__resetAlertFlapStateForTests();

    await ev.evaluateAlertRulesInMemory({} as ServerConfig);
    const afterFirst = fakeState.updated.length;
    await ev.evaluateAlertRulesInMemory({} as ServerConfig);
    expect(fakeState.updated.length).toBe(afterFirst); // identical value → no write
  });
});
