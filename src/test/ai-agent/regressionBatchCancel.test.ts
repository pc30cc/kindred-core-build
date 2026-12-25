/**
 * A regression batch the owner cancels stays cancelled (server/services/
 * ai-agent/regressionRunner.ts): the runner finishes the case it is on, keeps
 * its result, starts no other one, and never writes `completed` or the
 * progress over the cancel and its record (`cancelled_at`, `cancelled_by`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb.js';

const h = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  runs: 0,
  onRun: null as ((n: number) => Promise<void> | void) | null,
  alerts: [] as unknown[],
}));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(h.db) }));
vi.mock('../../../server/services/ai-agent/debugEvents.js', () => ({
  recordAiAgentDebugEvent: async (_config: unknown, _sb: unknown, event: unknown) => { h.alerts.push(event); },
}));
vi.mock('../../../server/services/ai-agent/testHarness.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/testHarness.js')>()),
  runDryRunTest: async () => {
    h.runs += 1;
    await h.onRun?.(h.runs);
    // Expected to answer, and it does not: a failed case.
    return { status: 'handoff', output_text: null, confidence: 0.4, selected_sources: [], answer_strategy: { action: 'handoff' }, safety_notes: [] };
  },
}));

const { cancelRegressionBatch, failAbandonedBatches, runRegressionBatch } = await import('../../../server/services/ai-agent/regressionRunner.js');

const WS = '11111111-1111-4111-8111-111111111111';
const CONFIG = {} as never;
const batch = () => h.db.tables.ai_agent_regression_batches[0] as { status: string; metadata: Record<string, unknown>; failed: number; total_cases: number };

function given(cases: number, status = 'running') {
  h.db.tables.ai_agent_regression_batches = [{
    id: 'batch-1', workspace_id: WS, schedule_id: null, status, trigger_type: 'scheduled', created_by: 'u-owner', metadata: { retry_of_batch_id: 'batch-0' },
  }];
  h.db.tables.ai_agent_test_cases = Array.from({ length: cases }, (_, i) => ({
    id: `case-${i}`, workspace_id: WS, name: `Case ${i}`, input_message: 'Hi', expected_behavior: 'answer', enabled: true, created_at: `2026-12-01T00:00:${String(i).padStart(2, '0')}Z`,
  }));
}
const cancel = () => cancelRegressionBatch(CONFIG, 'batch-1', 'u-owner');

beforeEach(() => {
  h.db = createFakeServiceDb();
  Object.assign(h, { runs: 0, onRun: null, alerts: [] });
});

describe('a cancelled batch', () => {
  it.each([
    ['during its only case', 1, 1],
    ['during its last case', 3, 3],
    ['between two progress writes', 30, 7],
    ['during its first case', 3, 1],
  ])('%s stays cancelled, with who and when', async (_when, cases, at) => {
    given(cases);
    h.onRun = async (n) => { if (n === at) expect(await cancel()).toMatchObject({ ok: true, status: 'cancelled' }); };
    expect(await runRegressionBatch(CONFIG, 'batch-1')).toMatchObject({ ok: true, total: at, failed: at, error: 'cancelled' });
    expect(h.runs).toBe(at);
    expect(batch()).toMatchObject({
      status: 'cancelled', failed: at, total_cases: cases,
      metadata: { cancelled_by: 'u-owner', cancelled_at: expect.any(String), current_case_index: at, retry_of_batch_id: 'batch-0' },
    });
    // The alert is for a run that finished.
    expect(h.alerts).toEqual([]);
  });

  it.each([
    ['before its first case runs none', 3, { total: 0, error: 'cancelled' }],
    ['with nothing left to retry stays cancelled too', 0, { ok: false, error: 'no_retry_cases_found' }],
  ])('%s', async (_what, cases, answer) => {
    given(cases);
    if (!cases) Object.assign(batch().metadata, { retry_case_ids: ['deleted-case'] });
    // The cancel lands while the runner reads what it is to run.
    let read = false;
    const tables = h.db.tables;
    h.db.tables = new Proxy(tables, {
      get(target, table: string) {
        if (table === 'ai_agent_test_cases' && !read) {
          read = true;
          Object.assign(batch(), { status: 'cancelled', metadata: { ...batch().metadata, cancelled_at: 'then', cancelled_by: 'u-owner' } });
        }
        return target[table];
      },
    });
    expect(await runRegressionBatch(CONFIG, 'batch-1')).toMatchObject(answer);
    expect(h.runs).toBe(0);
    expect(batch()).toMatchObject({ status: 'cancelled', metadata: { cancelled_at: 'then', cancelled_by: 'u-owner' } });
  });
});

it('a batch nobody cancels completes, and a scheduled one with failures raises the alert', async () => {
  given(6);
  expect(await runRegressionBatch(CONFIG, 'batch-1')).toEqual({ ok: true, total: 6, passed: 0, failed: 6, errored: 0 });
  expect(batch()).toMatchObject({ status: 'completed', failed: 6, metadata: { current_case_index: 6, retry_of_batch_id: 'batch-0' } });
  expect(h.alerts).toHaveLength(1);
});

it('a cancel that comes too late says how the batch ended', async () => {
  given(1);
  // It ends between the cancel's read and its write.
  h.db.beforeUpdate = undefined;
  const done = { status: 'completed' };
  let reads = 0;
  const row = batch();
  const real = row.status;
  Object.defineProperty(row, 'status', {
    enumerable: true, configurable: true,
    get: () => { reads += 1; return reads === 1 ? real : done.status; },
  });
  expect(await cancel()).toEqual({ ok: true, status: 'completed', idempotent: true });
});

describe('a batch whose worker is gone', () => {
  const HOUR = 3_600_000;
  const quietFor = (ms: number, status = 'running') => {
    given(1, status);
    Object.assign(batch(), { updated_at: new Date(Date.now() - ms).toISOString(), last_error: null });
  };

  it('is failed, with the reason, once it has not moved for an hour', async () => {
    quietFor(HOUR + 60_000);
    expect(await failAbandonedBatches(fakeServiceClient(h.db) as never)).toEqual(['batch-1']);
    expect(batch()).toMatchObject({ status: 'failed', last_error: expect.stringMatching(/^worker_lost/), finished_at: expect.any(String) });
  });

  it.each([
    ['one that still moves', HOUR - 60_000, 'running'],
    ['a queued one, however old', 48 * HOUR, 'queued'],
    ['one that has ended', 48 * HOUR, 'completed'],
  ])('%s is left alone', async (_what, quiet, status) => {
    quietFor(quiet, status);
    expect(await failAbandonedBatches(fakeServiceClient(h.db) as never)).toEqual([]);
    expect(batch()).toMatchObject({ status, last_error: null });
  });

  it('that was only slow stops at its next case and leaves the end that was written', async () => {
    given(3);
    h.onRun = () => { Object.assign(batch(), { status: 'failed', last_error: 'worker_lost: gone' }); };
    expect(await runRegressionBatch(CONFIG, 'batch-1')).toMatchObject({ total: 1 });
    expect(h.runs).toBe(1);
    expect(batch()).toMatchObject({ status: 'failed', last_error: 'worker_lost: gone' });
    expect(h.alerts).toEqual([]);
  });

  it('a failed sweep says so', async () => {
    h.db.failing.add('ai_agent_regression_batches');
    await expect(failAbandonedBatches(fakeServiceClient(h.db) as never)).rejects.toThrow('unavailable');
  });
});
