/**
 * An open SLO breach counts the hours that missed the target: a bucket is
 * read every minute, by every replica, until the next one exists, and counts
 * once. A breach nothing measures any more ends.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ServerConfig } from '../../config.js';

type Row = Record<string, unknown>;

interface BreachRow {
  id: string;
  state: string;
  consecutive_breaches: number;
  last_breach_at: string;
  [column: string]: unknown;
}

let breach: BreachRow;
let buckets: Row[];
let enabled: boolean;
const updates: Array<{ patch: Row; filters: Array<[string, unknown]> }> = [];

function query(table: string) {
  const filters: Array<[string, unknown]> = [];
  let patch: Row | null = null;
  const q = {
    select: () => q,
    eq: (col: string, val: unknown) => {
      filters.push([col, val]);
      return q;
    },
    in: (col: string, vals: unknown[]) => {
      filters.push([col, vals[0]]);
      return q;
    },
    gte: () => q,
    order: () => q,
    limit: () => q,
    update: (p: Row) => {
      patch = p;
      return q;
    },
    insert: async () => ({ error: null }),
    maybeSingle: async () => {
      if (table === 'slo_breach_events' && filters.some(([c, v]) => c === 'state' && v === 'open')) {
        return { data: { ...breach }, error: null };
      }
      return { data: null, error: null };
    },
    then: (resolve: (v: unknown) => unknown) => {
      if (patch) {
        updates.push({ patch, filters: [...filters] });
        const matches = filters.every(([c, v]) => breach[c] === v);
        if (matches) Object.assign(breach, patch);
        return resolve({ data: matches ? [{ id: breach.id }] : [], error: null });
      }
      if (table === 'slo_definitions') {
        return resolve({
          data: !enabled ? [] : [{
            id: 'slo-1', slug: 'platform_uptime_24h', scope_type: 'platform', metric_key: 'uptime_pct',
            target_type: 'min', target_value: 99, window_seconds: 86400, enabled: true,
          }],
          error: null,
        });
      }
      if (table === 'sla_reliability_hourly') {
        return resolve({ data: buckets, error: null });
      }
      if (table === 'slo_breach_events') {
        return resolve({ data: [{ ...breach, slo_id: 'slo-1', scope_type: 'platform', scope_key: 'platform' }], error: null });
      }
      return resolve({ data: [], error: null });
    },
  };
  return q;
}

vi.mock('../../supabase.js', () => ({ getServiceClient: () => ({ from: (t: string) => query(t) }) }));
vi.mock('./metrics.js', () => ({ emitLog: () => undefined }));

const cfg = {} as ServerConfig;
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const bucket = (hours: number) => ({ scope_type: 'platform', scope_key: 'platform', uptime_pct: 90, bucket_hour: hoursAgo(hours) });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-26T10:05:00Z'));
  updates.length = 0;
  buckets = [bucket(1)];
  enabled = true;
  breach = { id: 'b-1', state: 'open', consecutive_breaches: 2, last_breach_at: hoursAgo(1), details: { bucket_hour: hoursAgo(2) } };
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SLO breach count', () => {
  it('counts a later hour that missed the target, once however often it is read', async () => {
    const { runSloEvaluation } = await import('./sloEvaluator.js');
    expect((await runSloEvaluation(cfg)).bumped).toBe(1);
    expect(breach).toMatchObject({ consecutive_breaches: 3, details: { bucket_hour: hoursAgo(1) } });

    vi.advanceTimersByTime(60_000);
    expect((await runSloEvaluation(cfg)).bumped).toBe(0);
    expect(updates).toHaveLength(1);
    expect(breach.consecutive_breaches).toBe(3);
  });

  it('two replicas reading the breach together count the hour once', async () => {
    const { runSloEvaluation } = await import('./sloEvaluator.js');
    await Promise.all([runSloEvaluation(cfg), runSloEvaluation(cfg)]);
    expect(breach.consecutive_breaches).toBe(3);
    // Both conditioned their write on the count they read.
    expect(updates.every((u) => u.filters.some(([c, v]) => c === 'consecutive_breaches' && v === 2))).toBe(true);
  });
});

describe('an SLO breach nothing measures', () => {
  it('stays open while its last reading is a current one, and ends after', async () => {
    buckets = [];
    const { runSloEvaluation } = await import('./sloEvaluator.js');
    breach.last_breach_at = hoursAgo(2.9);
    expect((await runSloEvaluation(cfg)).resolved).toBe(0);
    expect(updates).toHaveLength(0);

    breach.last_breach_at = hoursAgo(3.1);
    expect((await runSloEvaluation(cfg)).resolved).toBe(1);
    expect(breach).toMatchObject({ state: 'resolved', consecutive_breaches: 2 });
  });

  it('ends with its SLO\'s switch', async () => {
    enabled = false;
    const { runSloEvaluation } = await import('./sloEvaluator.js');
    expect((await runSloEvaluation(cfg)).resolved).toBe(1);
    expect(breach.state).toBe('resolved');
  });
});
