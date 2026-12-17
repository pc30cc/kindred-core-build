// @vitest-environment node
/**
 * The token profile of a conversation (PR 4, amended by the owner on
 * 2026-12-17; server/routes/adminAiModels.ts,
 * server/services/ai/conversationPricing.ts, shared/ai/conversationCost.ts):
 *
 *   - POST /api/admin/ai/profile/measure is for platform admins only;
 *   - it averages input (with its cached part) and output tokens per
 *     conversation over 30 days of agent_turn runs, and reports the sample
 *     size, the turns read, the workspaces the conversations belong to, the
 *     largest workspace's conversations and `problem` (why it could not be
 *     saved, or null); other entry points, other components and runs without
 *     a conversation do not count;
 *   - without { confirm: true } nothing is written; with it the save must
 *     name the preview's window end `to` (in the last 24 h, at most 5 minutes
 *     ahead) and the figures shown (`expect`), else 400 measurement_required;
 *     the server measures exactly [to - 30 days, to) again: changed figures
 *     are 409 measurement_changed, a sample below PROFILE_MIN_SAMPLE (300
 *     conversations, 10 workspaces, none over a quarter) is 422 with its
 *     problem, nothing written either way; a save is audited, publishes the
 *     cache scope 'ai' and keeps the switch's state;
 *   - PUT /profile/public-prices turns on only with a saved profile (422
 *     profile_required) that meets the minimum (422 with its problem), turns
 *     off always, is audited, and flips only the switch;
 *   - the generic runtime-config route refuses the key.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

type Row = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- parsed JSON, asserted on its shape
type Json = any;

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  admin: true as boolean,
  published: [] as string[][],
  reads: [] as Array<{ table: string; gte?: unknown; lt?: unknown }>,
  /** app_runtime_config reads fail (a lost connection, a timeout). */
  configReadError: false,
  /** Runs once, right after the next profile read: a concurrent writer. */
  afterProfileRead: null as null | (() => void),
}));
const ADMIN = '00000000-0000-4000-8000-0000000000aa';
const NOW = Date.now();
const DAY = 86_400_000;

function fakeClient() {
  return {
    from(table: string) {
      const rows = () => (state.tables[table] ??= []);
      const filters: Array<(r: Row) => boolean> = [];
      const read: { table: string; gte?: unknown; lt?: unknown } = { table };
      let range: [number, number] | null = null;
      let mode: 'select' | 'update' = 'select';
      let patch: Row = {};
      const run = () => {
        state.reads.push(read);
        if (mode === 'update') {
          const hit = rows().filter((r) => filters.every((f) => f(r)));
          for (const r of hit) Object.assign(r, structuredClone(patch));
          return { data: structuredClone(hit), error: null };
        }
        const hit = rows().filter((r) => filters.every((f) => f(r)));
        return { data: structuredClone(range ? hit.slice(range[0], range[1] + 1) : hit), error: null };
      };
      const b: Record<string, unknown> = {
        eq: (col: string, val: unknown) => { filters.push((r) => r[col] === val); return b; },
        is: (col: string, val: unknown) => { filters.push((r) => (r[col] ?? null) === val); return b; },
        in: (col: string, vals: unknown[]) => { filters.push((r) => vals.includes(r[col])); return b; },
        gte: (col: string, val: string) => { read.gte = val; filters.push((r) => String(r[col]) >= val); return b; },
        lt: (col: string, val: string) => { read.lt = val; filters.push((r) => String(r[col]) < val); return b; },
        order: () => b,
        limit: () => b,
        range: (a: number, z: number) => { range = [a, z]; return b; },
        maybeSingle: async () => {
          if (table === 'app_runtime_config' && state.configReadError) return { data: null, error: { message: 'connection reset' } };
          const out = run();
          const row = out.data[0] ?? null;
          if (table === 'app_runtime_config' && state.afterProfileRead) {
            const hook = state.afterProfileRead;
            state.afterProfileRead = null;
            hook();
          }
          return { data: row, error: null };
        },
        update: (p: Row) => { mode = 'update'; patch = p; return b; },
        select: () => b,
        insert: (payload: Row | Row[]) => {
          for (const r of Array.isArray(payload) ? payload : [payload]) {
            if (table === 'app_runtime_config' && rows().some((x) => x.key === r.key)) {
              return { then: (resolve: (v: unknown) => unknown) => resolve({ data: null, error: { code: '23505', message: 'duplicate key' } }) };
            }
            rows().push(structuredClone(r));
          }
          return { then: (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null }) };
        },
        upsert: (payload: Row) => {
          const existing = rows().find((r) => r.key === payload.key);
          if (existing) Object.assign(existing, structuredClone(payload));
          else rows().push(structuredClone(payload));
          return { then: (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null }) };
        },
        then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
      };
      return b;
    },
    rpc: async () => ({ data: null, error: null }),
  };
}

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient() }));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  requirePlatformAdmin: async (_req: unknown, res: { status: (n: number) => { json: (b: unknown) => void } }) => {
    if (state.admin) return ADMIN;
    res.status(403).json({ error: 'forbidden' });
    return null;
  },
}));
vi.mock('../../../server/lib/cacheBus.js', () => ({
  publishCacheInvalidation: (scopes: string[]) => { state.published.push([...scopes]); },
  onInvalidate: () => () => undefined,
  invalidateLocal: () => undefined,
}));
vi.mock('../../../server/services/ai-billing/mode.js', () => ({
  getBillingMode: async () => 'ENFORCED',
  resetBillingModeCache: () => undefined,
}));

const { adminAiModelsRouter } = await import('../../../server/routes/adminAiModels.js');
const { adminManagementRouter } = await import('../../../server/routes/adminManagement.js');

const serverConfig = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', complianceAuditLoggingEnabled: true, corsOrigins: ['*'] };
const app = express();
app.use(express.json());
app.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = serverConfig; next(); });
app.use('/api/admin/ai', adminAiModelsRouter);
app.use('/api/admin/management', adminManagementRouter);
const server = http.createServer(app).listen(0);
afterAll(() => server.close());

function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const port = (server.address() as AddressInfo).port;
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, path, method,
      headers: { connection: 'close', ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) },
    }, (res) => {
      let out = '';
      res.on('data', (c) => (out += c));
      res.on('end', () => resolve({ status: res.statusCode || 0, json: out ? JSON.parse(out) : {} }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}


const MEASURE = '/api/admin/ai/profile/measure';
const SWITCH = '/api/admin/ai/profile/public-prices';
const HOUR = 3_600_000;
const MINUTE = 60_000;

const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
/** Days ago, or an exact ISO time. */
type When = number | string;
const timeOf = (when: When) => (typeof when === 'number' ? at(when) : when);
let seq = 0;
const run = (conversation: string | null, when: When, opts: { entry?: string; workspace?: string } = {}) => {
  const id = `run-${++seq}`;
  (state.tables.ai_runs ??= []).push({
    id,
    conversation_id: conversation,
    workspace_id: opts.workspace ?? 'ws-other',
    entry_point: opts.entry ?? 'agent_turn',
    created_at: timeOf(when),
  });
  return id;
};
const usage = (runId: string, component: string, quantity: number) => {
  (state.tables.ai_usage_events ??= []).push({ id: `ev-${++seq}`, run_id: runId, component_type: component, quantity: String(quantity) });
};
const turn = (
  conversation: string | null, when: When, input: number, cached: number, output: number,
  opts: { entry?: string; workspace?: string } = {},
) => {
  const id = run(conversation, when, opts);
  usage(id, 'INPUT_TOKENS', input);
  if (cached) usage(id, 'CACHED_INPUT_TOKENS', cached);
  usage(id, 'OUTPUT_TOKENS', output);
  return id;
};

/**
 * The small fixture. Conversation A (workspace ws-a): two turns. B (ws-b):
 * one turn. Averages over 2 conversations: input (3000 + 1000 cached + 5000
 * + 4000) / 2 = 6500, of which 500 cached; output (300 + 400 + 500) / 2 =
 * 600. 2 workspaces, the largest with 1 conversation: far below the minimum.
 */
function smallFixture() {
  turn('conv-a', 1, 3000, 1000, 300, { workspace: 'ws-a' });
  turn('conv-a', 1, 5000, 0, 400, { workspace: 'ws-a' });
  turn('conv-b', 10, 4000, 0, 500, { workspace: 'ws-b' });
  // Not counted (all in ws-other, which is never counted either): older than
  // 30 days, another entry point, no conversation, an embedding component.
  turn('conv-old', 31, 90_000, 0, 9000);
  turn('conv-c', 2, 70_000, 0, 7000, { entry: 'playground' });
  turn(null, 2, 80_000, 0, 8000);
  usage(run('conv-d', 3), 'EMBEDDING_TOKENS', 50_000);
}

const workspaceIds = (n: number) => Array.from({ length: n }, (_, i) => `ws-${i + 1}`);

/**
 * `count` more conversations of one turn each, 1 to 28 days ago, spread in
 * turn over `workspaces`. Each is 6000 input + 500 cached and 600 output, the
 * small fixture's averages, so every mix still averages 6500 (500 cached) and
 * 600: only the sample, the turns and the workspaces move.
 */
function conversations(count: number, workspaces: string[], prefix = 'big') {
  for (let i = 0; i < count; i += 1) {
    const ws = workspaces[i % workspaces.length];
    turn(`${prefix}-${ws}-${i}`, 1 + (i % 28), 6000, 500, 600, { workspace: ws });
  }
}

/**
 * A sample that meets the minimum: 300 conversations, 25 in each of 12
 * workspaces, with the small fixture's 2: 302 conversations, 303 turns, 14
 * workspaces, the largest 25 (8%).
 */
const qualifyingSample = () => conversations(300, workspaceIds(12));
const QUALIFYING = {
  input_tokens: 6500, cached_input_tokens: 500, output_tokens: 600,
  sample_size: 302, turns: 303, workspaces: 14, largest_workspace_conversations: 25,
};

const audits = (action: string) => (state.tables.audit_logs ?? []).filter((r) => r.action === action);
const stored = () => (state.tables.app_runtime_config ?? []).find((r) => r.key === 'ai_conversation_profile')?.value as Row | undefined;
const aiRunsReads = () => state.reads.filter((r) => r.table === 'ai_runs');

/** The Measure button: a preview. */
async function preview(): Promise<Json> {
  const res = await call('POST', MEASURE, {});
  expect(res.status).toBe(200);
  return res.json;
}
/** "Save this profile" as the card sends it: the window end and the figures of a measurement. */
const saveBodyOf = (m: Json) => ({
  confirm: true,
  to: m.to,
  expect: { input_tokens: m.input_tokens, output_tokens: m.output_tokens, sample_size: m.sample_size },
});
/** Measure, then save what was shown. */
async function measureAndSave(): Promise<{ status: number; json: Json }> {
  const shown = await preview();
  return call('POST', MEASURE, saveBodyOf(shown.measurement));
}

/** A stored profile row (measured, 302 conversations from 14 workspaces: it meets the minimum), switch off. */
const profileRow = (value: Row = {}) => ({
  key: 'ai_conversation_profile',
  updated_at: '2026-12-16T10:00:00.000Z',
  value: {
    input_tokens: 6500, output_tokens: 600, window_days: 30, measured_at: at(1), measured_by: ADMIN,
    sample_size: 302, workspaces: 14, largest_workspace_conversations: 25, use_for_public_prices: false,
    ...value,
  },
});

beforeEach(() => {
  state.tables = { app_runtime_config: [], audit_logs: [], ai_runs: [], ai_usage_events: [] };
  state.configReadError = false;
  state.afterProfileRead = null;
  state.admin = true;
  state.published.length = 0;
  state.reads.length = 0;
  seq = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  smallFixture();
});

describe('POST /api/admin/ai/profile/measure', () => {
  it('is for platform admins only', async () => {
    qualifyingSample();
    state.admin = false;
    const res = await call('POST', MEASURE, {
      confirm: true, to: new Date().toISOString(), expect: { input_tokens: 6500, output_tokens: 600, sample_size: 302 },
    });
    expect(res.status).toBe(403);
    expect(aiRunsReads()).toEqual([]);
    expect(stored()).toBeUndefined();
    expect(state.tables.audit_logs).toHaveLength(0);
  });

  it('measures 30 days of agent_turn usage per conversation, with the sample and its workspaces, and saves nothing', async () => {
    const res = await call('POST', MEASURE, {});
    expect(res.status).toBe(200);
    expect(res.json.saved).toBe(false);
    expect(res.json.measurement).toMatchObject({
      input_tokens: 6500, cached_input_tokens: 500, output_tokens: 600, sample_size: 2, turns: 3,
      // ws-a and ws-b; ws-other (no counted conversation) is not a workspace of the sample.
      workspaces: 2, largest_workspace_conversations: 1,
      window_days: 30, truncated: false,
    });
    // 2 conversations: below the minimum, so the card offers no save.
    expect(res.json.problem).toBe('sample_too_small');
    const window = Date.parse(res.json.measurement.to) - Date.parse(res.json.measurement.from);
    expect(window).toBe(30 * DAY);
    expect(aiRunsReads().length).toBeGreaterThan(0);
    for (const read of aiRunsReads()) {
      expect(read.gte).toBe(res.json.measurement.from);
      expect(read.lt).toBe(res.json.measurement.to);
    }
    expect(stored()).toBeUndefined();
    expect(state.tables.audit_logs).toHaveLength(0);
    expect(state.published).toEqual([]);
  });

  it('the preview says whether the sample can be saved: 300 conversations, 10 workspaces, none over a quarter', async () => {
    const cases: Array<{ name: string; add: () => void; expected: Row; problem: string | null }> = [
      {
        name: '299 conversations',
        add: () => conversations(297, workspaceIds(12)),
        expected: { sample_size: 299, workspaces: 14, largest_workspace_conversations: 25 },
        problem: 'sample_too_small',
      },
      {
        name: '300 conversations',
        add: () => conversations(298, workspaceIds(12)),
        expected: { sample_size: 300, workspaces: 14, largest_workspace_conversations: 25 },
        problem: null,
      },
      {
        name: '9 workspaces',
        add: () => conversations(300, workspaceIds(7)),
        expected: { sample_size: 302, workspaces: 9, largest_workspace_conversations: 43 },
        problem: 'too_few_workspaces',
      },
      {
        name: '10 workspaces',
        add: () => conversations(300, workspaceIds(8)),
        expected: { sample_size: 302, workspaces: 10, largest_workspace_conversations: 38 },
        problem: null,
      },
      {
        name: 'one workspace with 105 of 382',
        add: () => { conversations(300, workspaceIds(12)); conversations(80, ['ws-1'], 'more'); },
        expected: { sample_size: 382, workspaces: 14, largest_workspace_conversations: 105 },
        problem: 'workspace_dominates',
      },
      {
        name: 'the qualifying sample',
        add: qualifyingSample,
        expected: QUALIFYING,
        problem: null,
      },
    ];
    for (const c of cases) {
      state.tables.ai_runs = [];
      state.tables.ai_usage_events = [];
      smallFixture();
      c.add();
      const res = await call('POST', MEASURE, {});
      expect(res.status, c.name).toBe(200);
      expect(res.json.measurement, c.name).toMatchObject({ input_tokens: 6500, output_tokens: 600, ...c.expected });
      expect(res.json.problem, c.name).toBe(c.problem);
      expect(res.json.saved, c.name).toBe(false);
    }
    expect(stored()).toBeUndefined();
    expect(state.tables.audit_logs).toHaveLength(0);
  });

  it('confirmed with a sample that meets the minimum: saves it with its workspaces (switch off), audits it and publishes the cache scope ai', async () => {
    qualifyingSample();
    const shown = await preview();
    expect(shown.problem).toBeNull();
    expect(shown.measurement).toMatchObject(QUALIFYING);
    const res = await call('POST', MEASURE, saveBodyOf(shown.measurement));
    expect(res.status).toBe(200);
    expect(res.json.saved).toBe(true);
    expect(res.json.problem).toBeNull();
    expect(res.json.measurement).toMatchObject({ ...QUALIFYING, to: shown.measurement.to });
    expect(stored()).toEqual({
      input_tokens: 6500, output_tokens: 600, window_days: 30, sample_size: 302,
      workspaces: 14, largest_workspace_conversations: 25,
      measured_at: shown.measurement.to, measured_by: ADMIN, use_for_public_prices: false,
    });
    expect(res.json.profile).toEqual(stored());
    const rows = audits('admin.ai_profile.measured');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ user_id: ADMIN, entity_type: 'app_runtime_config', old_value: null });
    expect(rows[0].new_value).toMatchObject({
      input_tokens: 6500, output_tokens: 600, sample_size: 302, turns: 303, cached_input_tokens: 500,
      workspaces: 14, largest_workspace_conversations: 25,
    });
    expect(state.published).toEqual([['ai']]);
  });

  it('a new measurement keeps the public-prices switch as it was', async () => {
    qualifyingSample();
    state.tables.app_runtime_config.push({
      key: 'ai_conversation_profile',
      value: { input_tokens: 4000, output_tokens: 500, window_days: 30, measured_at: at(40), measured_by: ADMIN, sample_size: 9, use_for_public_prices: true },
    });
    const res = await measureAndSave();
    expect(res.status).toBe(200);
    expect(stored()).toMatchObject({ input_tokens: 6500, output_tokens: 600, sample_size: 302, workspaces: 14, use_for_public_prices: true });
    expect(audits('admin.ai_profile.measured')[0].old_value).toMatchObject({ input_tokens: 4000, sample_size: 9 });
  });

  it('a sample below the minimum is refused (422 sample_too_small): nothing written, audited or published', async () => {
    const before = profileRow({ input_tokens: 4000, output_tokens: 500, use_for_public_prices: true });
    state.tables.app_runtime_config.push(structuredClone(before));
    const shown = await preview();
    expect(shown.problem).toBe('sample_too_small');
    const res = await call('POST', MEASURE, saveBodyOf(shown.measurement));
    expect(res.status).toBe(422);
    expect(res.json.error).toBe('sample_too_small');
    expect(res.json.problem).toBe('sample_too_small');
    expect(res.json.saved).toBeUndefined();
    expect(res.json.measurement).toMatchObject({ input_tokens: 6500, output_tokens: 600, sample_size: 2, workspaces: 2 });
    expect(state.tables.app_runtime_config).toEqual([before]);
    expect(state.tables.audit_logs).toHaveLength(0);
    expect(state.published).toEqual([]);
  });

  it('too few workspaces (422 too_few_workspaces) or one workspace over a quarter (422 workspace_dominates): nothing written', async () => {
    const cases: Array<{ add: () => void; problem: string; expected: Row }> = [
      { add: () => conversations(300, workspaceIds(7)), problem: 'too_few_workspaces', expected: { sample_size: 302, workspaces: 9 } },
      {
        add: () => { conversations(300, workspaceIds(12)); conversations(80, ['ws-1'], 'more'); },
        problem: 'workspace_dominates',
        expected: { sample_size: 382, workspaces: 14, largest_workspace_conversations: 105 },
      },
    ];
    for (const c of cases) {
      state.tables.ai_runs = [];
      state.tables.ai_usage_events = [];
      smallFixture();
      c.add();
      const shown = await preview();
      expect(shown.problem, c.problem).toBe(c.problem);
      const res = await call('POST', MEASURE, saveBodyOf(shown.measurement));
      expect(res.status, c.problem).toBe(422);
      expect(res.json.error, c.problem).toBe(c.problem);
      expect(res.json.problem, c.problem).toBe(c.problem);
      expect(res.json.measurement, c.problem).toMatchObject(c.expected);
    }
    expect(stored()).toBeUndefined();
    expect(state.tables.audit_logs).toHaveLength(0);
    expect(state.published).toEqual([]);
  });

  it('nothing measured: reports a zero sample (problem no_sample), and a confirm is refused (422 no_sample)', async () => {
    state.tables.ai_runs = [];
    state.tables.ai_usage_events = [];
    const shown = await preview();
    expect(shown.measurement).toMatchObject({
      sample_size: 0, input_tokens: 0, output_tokens: 0, turns: 0, workspaces: 0, largest_workspace_conversations: 0,
    });
    expect(shown.problem).toBe('no_sample');
    const res = await call('POST', MEASURE, saveBodyOf(shown.measurement));
    expect(res.status).toBe(422);
    expect(res.json.error).toBe('no_sample');
    expect(stored()).toBeUndefined();
    expect(state.tables.audit_logs).toHaveLength(0);
  });

  it('only an explicit true confirms', async () => {
    qualifyingSample();
    const shown = await preview();
    for (const confirm of ['true', 1, 'yes']) {
      const res = await call('POST', MEASURE, { ...saveBodyOf(shown.measurement), confirm });
      expect(res.status, String(confirm)).toBe(200);
      expect(res.json.saved, String(confirm)).toBe(false);
    }
    expect(stored()).toBeUndefined();
    expect(state.tables.audit_logs).toHaveLength(0);
  });

  it('a save names the window end and the figures shown: without them, or with a malformed, stale or future end, 400 measurement_required, nothing measured or written', async () => {
    qualifyingSample();
    const good = { input_tokens: 6500, output_tokens: 600, sample_size: 302 };
    const now = () => Date.now();
    const bodies: Array<[string, () => Row]> = [
      ['no to, no expect', () => ({ confirm: true })],
      ['no expect', () => ({ confirm: true, to: new Date(now()).toISOString() })],
      ['no to', () => ({ confirm: true, expect: good })],
      ['to not a time', () => ({ confirm: true, to: 'yesterday', expect: good })],
      ['to empty', () => ({ confirm: true, to: '', expect: good })],
      ['to a number', () => ({ confirm: true, to: now(), expect: good })],
      ['to a date in another format (not the preview\'s ISO end)', () => ({ confirm: true, to: new Date(now()).toUTCString(), expect: good })],
      ['to an ISO time with an offset', () => ({ confirm: true, to: new Date(now()).toISOString().replace('Z', '+00:00'), expect: good })],
      ['to two days old', () => ({ confirm: true, to: new Date(now() - 2 * DAY).toISOString(), expect: good })],
      ['to a day and a minute old', () => ({ confirm: true, to: new Date(now() - DAY - MINUTE).toISOString(), expect: good })],
      ['to ten minutes ahead', () => ({ confirm: true, to: new Date(now() + 10 * MINUTE).toISOString(), expect: good })],
      ['expect not an object', () => ({ confirm: true, to: new Date(now()).toISOString(), expect: 6500 })],
      ['expect without sample_size', () => ({ confirm: true, to: new Date(now()).toISOString(), expect: { input_tokens: 6500, output_tokens: 600 } })],
      ['expect with a string', () => ({ confirm: true, to: new Date(now()).toISOString(), expect: { ...good, input_tokens: '6500' } })],
      ['expect with a fraction', () => ({ confirm: true, to: new Date(now()).toISOString(), expect: { ...good, output_tokens: 600.5 } })],
      ['expect with a negative', () => ({ confirm: true, to: new Date(now()).toISOString(), expect: { ...good, sample_size: -1 } })],
    ];
    for (const [name, body] of bodies) {
      const res = await call('POST', MEASURE, body());
      expect(res.status, name).toBe(400);
      expect(res.json, name).toEqual({ error: 'measurement_required' });
    }
    expect(aiRunsReads()).toEqual([]);
    expect(stored()).toBeUndefined();
    expect(state.tables.audit_logs).toHaveLength(0);
    expect(state.published).toEqual([]);
  });

  it('a window end up to 24 hours old or up to 5 minutes ahead is accepted', async () => {
    qualifyingSample();
    const expectShown = { input_tokens: 6500, output_tokens: 600, sample_size: 302 };
    // 23 hours ago: every turn of the fixture (1 to 28 days old) is still in [to - 30 days, to).
    const old = new Date(Date.now() - 23 * HOUR).toISOString();
    let res = await call('POST', MEASURE, { confirm: true, to: old, expect: expectShown });
    expect(res.status).toBe(200);
    expect(res.json.saved).toBe(true);
    expect(stored()?.measured_at).toBe(old);
    const ahead = new Date(Date.now() + 4 * MINUTE).toISOString();
    res = await call('POST', MEASURE, { confirm: true, to: ahead, expect: expectShown });
    expect(res.status).toBe(200);
    expect(stored()?.measured_at).toBe(ahead);
    expect(audits('admin.ai_profile.measured')).toHaveLength(2);
  });

  it('a save measures exactly [to - 30 days, to) again: the end excluded, the start included', async () => {
    qualifyingSample();
    const to = new Date(NOW - HOUR).toISOString();
    const from = new Date(Date.parse(to) - 30 * DAY).toISOString();
    // At the very start of the window: counted (a 303rd conversation, in ws-1).
    turn('conv-window-start', from, 6000, 500, 600, { workspace: 'ws-1' });
    // At the very end, and after it: not counted.
    turn('conv-window-end', to, 90_000, 0, 9000, { workspace: 'ws-late' });
    turn('conv-after', new Date(Date.parse(to) + MINUTE).toISOString(), 90_000, 0, 9000, { workspace: 'ws-late' });
    // Just before the start: not counted.
    turn('conv-before', new Date(Date.parse(from) - 1).toISOString(), 90_000, 0, 9000, { workspace: 'ws-late' });
    state.reads.length = 0;
    const res = await call('POST', MEASURE, { confirm: true, to, expect: { input_tokens: 6500, output_tokens: 600, sample_size: 303 } });
    expect(res.status).toBe(200);
    expect(res.json.saved).toBe(true);
    expect(res.json.measurement).toMatchObject({
      from, to, sample_size: 303, turns: 304, workspaces: 14, largest_workspace_conversations: 26,
    });
    expect(aiRunsReads().length).toBeGreaterThan(0);
    for (const read of aiRunsReads()) {
      expect(read.gte).toBe(from);
      expect(read.lt).toBe(to);
    }
    expect(stored()).toMatchObject({
      input_tokens: 6500, output_tokens: 600, sample_size: 303, workspaces: 14, largest_workspace_conversations: 26, measured_at: to,
    });
  });

  it('a turn added after the preview inside its window: 409 measurement_changed with the new figures, nothing written; saving those then works', async () => {
    qualifyingSample();
    const shown = await preview();
    expect(shown.measurement).toMatchObject(QUALIFYING);
    // A turn of conv-a recorded meanwhile, inside the preview's window: input
    // (302 × 6500 + 3020) / 302 = 6510, output (302 × 600 + 302) / 302 = 601.
    turn('conv-a', 1, 3020, 0, 302, { workspace: 'ws-a' });
    const res = await call('POST', MEASURE, saveBodyOf(shown.measurement));
    expect(res.status).toBe(409);
    expect(res.json.error).toBe('measurement_changed');
    expect(res.json.problem).toBeNull();
    expect(res.json.measurement).toMatchObject({
      input_tokens: 6510, output_tokens: 601, sample_size: 302, turns: 304, to: shown.measurement.to,
    });
    expect(stored()).toBeUndefined();
    expect(state.tables.audit_logs).toHaveLength(0);
    expect(state.published).toEqual([]);
    // The card now shows the new measurement; saving it is accepted.
    const again = await call('POST', MEASURE, saveBodyOf(res.json.measurement));
    expect(again.status).toBe(200);
    expect(stored()).toMatchObject({ input_tokens: 6510, output_tokens: 601, sample_size: 302, measured_at: shown.measurement.to });
  });

  it('a new conversation with the same averages still changes the sample: 409 measurement_changed', async () => {
    qualifyingSample();
    const shown = await preview();
    conversations(1, ['ws-2'], 'late');
    const res = await call('POST', MEASURE, saveBodyOf(shown.measurement));
    expect(res.status).toBe(409);
    expect(res.json.error).toBe('measurement_changed');
    expect(res.json.measurement).toMatchObject({ input_tokens: 6500, output_tokens: 600, sample_size: 303 });
    expect(stored()).toBeUndefined();
    expect(state.tables.audit_logs).toHaveLength(0);
  });

  it('a turn after the preview\'s end is not in its window: the save goes through with the figures shown', async () => {
    qualifyingSample();
    const shown = await preview();
    turn('conv-later', new Date(Date.parse(shown.measurement.to) + 1).toISOString(), 90_000, 0, 9000, { workspace: 'ws-1' });
    const res = await call('POST', MEASURE, saveBodyOf(shown.measurement));
    expect(res.status).toBe(200);
    expect(stored()).toMatchObject({ input_tokens: 6500, output_tokens: 600, sample_size: 302, measured_at: shown.measurement.to });
  });
});

describe('PUT /api/admin/ai/profile/public-prices', () => {
  it('is for platform admins only', async () => {
    state.admin = false;
    expect((await call('PUT', SWITCH, { enabled: true })).status).toBe(403);
  });

  it('needs a saved profile to turn on', async () => {
    const res = await call('PUT', SWITCH, { enabled: true });
    expect(res.status).toBe(422);
    expect(res.json.error).toBe('profile_required');
    expect(stored()).toBeUndefined();
  });

  it('turns off with no profile as a no-op: nothing written, nothing audited', async () => {
    const res = await call('PUT', SWITCH, { enabled: false });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ success: true, profile: null });
    expect(stored()).toBeUndefined();
    expect(state.tables.audit_logs).toHaveLength(0);
    expect(state.published).toHaveLength(0);
  });

  it('refuses anything but a boolean', async () => {
    state.tables.app_runtime_config.push(profileRow());
    const res = await call('PUT', SWITCH, { enabled: 'on' });
    expect(res.status).toBe(400);
    expect(stored()?.use_for_public_prices).toBe(false);
    expect(state.tables.audit_logs).toHaveLength(0);
  });

  it('turns on and off with a saved profile that meets the minimum, audited, the measured numbers untouched', async () => {
    qualifyingSample();
    expect((await measureAndSave()).status).toBe(200);
    state.published.length = 0;
    let res = await call('PUT', SWITCH, { enabled: true });
    expect(res.status).toBe(200);
    expect(stored()).toMatchObject({
      input_tokens: 6500, output_tokens: 600, sample_size: 302, workspaces: 14, largest_workspace_conversations: 25, use_for_public_prices: true,
    });
    expect(state.published).toContainEqual(['ai']);
    res = await call('PUT', SWITCH, { enabled: false });
    expect(res.status).toBe(200);
    expect(stored()?.use_for_public_prices).toBe(false);
    const rows = audits('admin.ai_profile.public_prices');
    expect(rows.map((r) => r.new_value)).toEqual([{ use_for_public_prices: true }, { use_for_public_prices: false }]);
    // The same value again writes nothing.
    await call('PUT', SWITCH, { enabled: false });
    expect(audits('admin.ai_profile.public_prices')).toHaveLength(2);
  });

  it('turns on with a saved profile exactly at the minimum (300 conversations, 10 workspaces, the largest a quarter)', async () => {
    state.tables.app_runtime_config.push(profileRow({ sample_size: 300, workspaces: 10, largest_workspace_conversations: 75 }));
    const res = await call('PUT', SWITCH, { enabled: true });
    expect(res.status).toBe(200);
    expect(res.json.profile).toMatchObject({ sample_size: 300, use_for_public_prices: true });
    expect(stored()?.use_for_public_prices).toBe(true);
    expect(audits('admin.ai_profile.public_prices').map((r) => [r.old_value, r.new_value])).toEqual([
      [{ use_for_public_prices: false }, { use_for_public_prices: true }],
    ]);
    expect(state.published).toEqual([['ai']]);
  });

  it('cannot turn on with a saved profile below the minimum: 422 with its problem, nothing written', async () => {
    const cases: Array<[string, Row, string]> = [
      ['299 conversations', { sample_size: 299, workspaces: 12, largest_workspace_conversations: 25 }, 'sample_too_small'],
      ['the old 29-conversation measurement', { sample_size: 29, workspaces: 1, largest_workspace_conversations: 29 }, 'sample_too_small'],
      ['9 workspaces', { sample_size: 400, workspaces: 9, largest_workspace_conversations: 50 }, 'too_few_workspaces'],
      ['one workspace with 101 of 400', { sample_size: 400, workspaces: 12, largest_workspace_conversations: 101 }, 'workspace_dominates'],
      // Saved before the minimum existed: no workspaces (read as 0) …
      ['a row without workspaces', { sample_size: 400, workspaces: undefined, largest_workspace_conversations: undefined }, 'too_few_workspaces'],
      // … or no largest workspace (read as all of them).
      ['a row without its largest workspace', { sample_size: 400, workspaces: 12, largest_workspace_conversations: undefined }, 'workspace_dominates'],
      ['never measured', { measured_at: null }, 'profile_required'],
      ['no sample', { sample_size: 0 }, 'profile_required'],
    ];
    for (const [name, value, problem] of cases) {
      const row = profileRow(value);
      state.tables.app_runtime_config = [structuredClone(row)];
      const res = await call('PUT', SWITCH, { enabled: true });
      expect(res.status, name).toBe(422);
      expect(res.json.error, name).toBe(problem);
      expect(state.tables.app_runtime_config, name).toEqual([row]);
    }
    expect(state.tables.audit_logs).toHaveLength(0);
    expect(state.published).toEqual([]);
  });

  it('a row whose largest workspace is null (unknown) counts it as all of them: 422 workspace_dominates', async () => {
    state.tables.app_runtime_config.push(profileRow({ sample_size: 400, workspaces: 12, largest_workspace_conversations: null }));
    const res = await call('PUT', SWITCH, { enabled: true });
    expect(res.status).toBe(422);
    expect(res.json.error).toBe('workspace_dominates');
    expect(stored()?.use_for_public_prices).toBe(false);
  });

  it('turns off whatever the saved sample: a row below the minimum, or never measured, that is on', async () => {
    const cases: Array<[string, Row]> = [
      ['below the minimum', { sample_size: 9, workspaces: 1, largest_workspace_conversations: 9, use_for_public_prices: true }],
      ['saved before the minimum existed', { sample_size: 29, workspaces: undefined, largest_workspace_conversations: undefined, use_for_public_prices: true }],
      ['never measured', { measured_at: null, sample_size: 0, use_for_public_prices: true }],
    ];
    for (const [name, value] of cases) {
      state.tables.app_runtime_config = [profileRow(value)];
      state.tables.audit_logs = [];
      state.published.length = 0;
      const res = await call('PUT', SWITCH, { enabled: false });
      expect(res.status, name).toBe(200);
      expect(stored(), name).toMatchObject({ input_tokens: 6500, output_tokens: 600, sample_size: value.sample_size ?? 302, use_for_public_prices: false });
      expect(audits('admin.ai_profile.public_prices').map((r) => [r.old_value, r.new_value]), name).toEqual([
        [{ use_for_public_prices: true }, { use_for_public_prices: false }],
      ]);
      expect(state.published, name).toEqual([['ai']]);
    }
  });

  it('turning off a row that is already off writes nothing, measured or not', async () => {
    for (const value of [{ sample_size: 9 }, { measured_at: null, sample_size: 0 }]) {
      const row = profileRow(value);
      state.tables.app_runtime_config = [structuredClone(row)];
      const res = await call('PUT', SWITCH, { enabled: false });
      expect(res.status).toBe(200);
      expect(state.tables.app_runtime_config).toEqual([row]);
    }
    expect(state.tables.audit_logs).toHaveLength(0);
    expect(state.published).toEqual([]);
  });
});

describe('the generic runtime-config route', () => {
  it('refuses ai_conversation_profile', async () => {
    const res = await call('PUT', '/api/admin/management/runtime-config/ai_conversation_profile', {
      value: { input_tokens: 1, output_tokens: 1, use_for_public_prices: true },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(stored()).toBeUndefined();
  });
});

describe('profile writes never lose the switch (review round 2)', () => {
  const stored0 = () => ({
    key: 'ai_conversation_profile', updated_at: '2026-12-16T10:00:00.000Z',
    value: { input_tokens: 4000, output_tokens: 500, window_days: 30, measured_at: at(40), measured_by: ADMIN, sample_size: 9, use_for_public_prices: true },
  });

  it('a failed read during "Save this profile" is 500 storage_error: nothing written, the switch stays on', async () => {
    qualifyingSample();
    state.tables.app_runtime_config.push(stored0());
    const shown = await preview();
    state.configReadError = true;
    const res = await call('POST', MEASURE, saveBodyOf(shown.measurement));
    expect(res.status).toBe(500);
    expect(res.json.error).toBe('storage_error');
    state.configReadError = false;
    expect(stored()).toMatchObject({ input_tokens: 4000, use_for_public_prices: true });
    expect(audits('admin.ai_profile.measured')).toHaveLength(0);
    expect(state.published).toEqual([]);
  });

  it('a failed read during the switch is 500 storage_error', async () => {
    state.tables.app_runtime_config.push(stored0());
    state.configReadError = true;
    const res = await call('PUT', SWITCH, { enabled: false });
    expect(res.status).toBe(500);
    state.configReadError = false;
    expect(stored()?.use_for_public_prices).toBe(true);
  });

  it('a switch change between the save\'s read and write is kept (compare-and-set, read again)', async () => {
    qualifyingSample();
    state.tables.app_runtime_config.push(stored0());
    const shown = await preview();
    // Right after the save reads the row, someone turns the switch off.
    state.afterProfileRead = () => {
      const row = state.tables.app_runtime_config[0];
      row.value = { ...(row.value as Row), use_for_public_prices: false };
      row.updated_at = '2026-12-16T10:00:05.000Z';
    };
    const res = await call('POST', MEASURE, saveBodyOf(shown.measurement));
    expect(res.status).toBe(200);
    expect(stored()).toMatchObject({ input_tokens: 6500, output_tokens: 600, sample_size: 302, workspaces: 14, use_for_public_prices: false });
  });

  it('a save between the switch\'s read and write is kept: the switch writes only the switch', async () => {
    state.tables.app_runtime_config.push(stored0());
    state.afterProfileRead = () => {
      const row = state.tables.app_runtime_config[0];
      row.value = { ...(row.value as Row), input_tokens: 7777, sample_size: 50 };
      row.updated_at = '2026-12-16T10:00:07.000Z';
    };
    const res = await call('PUT', SWITCH, { enabled: false });
    expect(res.status).toBe(200);
    expect(stored()).toMatchObject({ input_tokens: 7777, sample_size: 50, use_for_public_prices: false });
  });
});
