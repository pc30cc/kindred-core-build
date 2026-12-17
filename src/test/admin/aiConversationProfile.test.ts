// @vitest-environment node
/**
 * The token profile of a conversation (PR 4; server/routes/adminAiModels.ts,
 * server/services/ai/conversationPricing.ts):
 *
 *   - POST /api/admin/ai/profile/measure is for platform admins only;
 *   - it averages input (with its cached part) and output tokens per
 *     conversation over 30 days of agent_turn runs, and reports the sample
 *     size and the turns read; other entry points, other components and
 *     runs without a conversation do not count;
 *   - without { confirm: true } nothing is written; with it the profile is
 *     saved, audited, and the cache scope 'ai' published; the public-prices
 *     switch keeps its state; nothing measured, nothing saved (422 no_sample);
 *   - PUT /profile/public-prices needs a saved profile (422
 *     profile_required), is audited, and flips only the switch;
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

const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
let seq = 0;
const run = (conversation: string | null, daysAgo: number, entry = 'agent_turn') => {
  const id = `run-${++seq}`;
  (state.tables.ai_runs ??= []).push({ id, conversation_id: conversation, entry_point: entry, created_at: at(daysAgo) });
  return id;
};
const usage = (runId: string, component: string, quantity: number) => {
  (state.tables.ai_usage_events ??= []).push({ id: `ev-${++seq}`, run_id: runId, component_type: component, quantity: String(quantity) });
};
const turn = (conversation: string | null, daysAgo: number, input: number, cached: number, output: number, entry = 'agent_turn') => {
  const id = run(conversation, daysAgo, entry);
  usage(id, 'INPUT_TOKENS', input);
  if (cached) usage(id, 'CACHED_INPUT_TOKENS', cached);
  usage(id, 'OUTPUT_TOKENS', output);
  return id;
};

const audits = (action: string) => (state.tables.audit_logs ?? []).filter((r) => r.action === action);
const stored = () => (state.tables.app_runtime_config ?? []).find((r) => r.key === 'ai_conversation_profile')?.value as Row | undefined;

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
  // Conversation A: two turns. B: one turn. Averages over 2 conversations:
  // input (3000 + 1000 cached + 5000 + 4000) / 2 = 6500, of which 500 cached; output (300 + 400 + 500) / 2 = 600.
  turn('conv-a', 1, 3000, 1000, 300);
  turn('conv-a', 1, 5000, 0, 400);
  turn('conv-b', 10, 4000, 0, 500);
  // Not counted: older than 30 days, another entry point, no conversation, an embedding component.
  turn('conv-old', 31, 90_000, 0, 9000);
  turn('conv-c', 2, 70_000, 0, 7000, 'playground');
  turn(null, 2, 80_000, 0, 8000);
  usage(run('conv-d', 3), 'EMBEDDING_TOKENS', 50_000);
});

describe('POST /api/admin/ai/profile/measure', () => {
  it('is for platform admins only', async () => {
    state.admin = false;
    const res = await call('POST', '/api/admin/ai/profile/measure', { confirm: true });
    expect(res.status).toBe(403);
    expect(stored()).toBeUndefined();
    expect(state.tables.audit_logs).toHaveLength(0);
  });

  it('measures 30 days of agent_turn usage per conversation, with the sample size, and saves nothing', async () => {
    const res = await call('POST', '/api/admin/ai/profile/measure', {});
    expect(res.status).toBe(200);
    expect(res.json.saved).toBe(false);
    expect(res.json.measurement).toMatchObject({
      input_tokens: 6500, cached_input_tokens: 500, output_tokens: 600, sample_size: 2, turns: 3, window_days: 30, truncated: false,
    });
    const window = Date.parse(res.json.measurement.to) - Date.parse(res.json.measurement.from);
    expect(window).toBe(30 * DAY);
    expect(state.reads.find((r) => r.table === 'ai_runs')?.gte).toBe(res.json.measurement.from);
    expect(stored()).toBeUndefined();
    expect(state.tables.audit_logs).toHaveLength(0);
    expect(state.published).toEqual([]);
  });

  it('confirmed: saves the measurement (switch off), audits it and publishes the cache scope ai', async () => {
    const res = await call('POST', '/api/admin/ai/profile/measure', { confirm: true });
    expect(res.status).toBe(200);
    expect(res.json.saved).toBe(true);
    expect(stored()).toMatchObject({
      input_tokens: 6500, output_tokens: 600, window_days: 30, sample_size: 2, measured_by: ADMIN, use_for_public_prices: false,
    });
    expect(typeof stored()?.measured_at).toBe('string');
    const rows = audits('admin.ai_profile.measured');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ user_id: ADMIN, entity_type: 'app_runtime_config', old_value: null });
    expect(rows[0].new_value).toMatchObject({ input_tokens: 6500, output_tokens: 600, sample_size: 2, turns: 3, cached_input_tokens: 500 });
    expect(state.published).toContainEqual(['ai']);
  });

  it('a new measurement keeps the public-prices switch as it was', async () => {
    state.tables.app_runtime_config.push({
      key: 'ai_conversation_profile',
      value: { input_tokens: 4000, output_tokens: 500, window_days: 30, measured_at: at(40), measured_by: ADMIN, sample_size: 9, use_for_public_prices: true },
    });
    const res = await call('POST', '/api/admin/ai/profile/measure', { confirm: true });
    expect(res.status).toBe(200);
    expect(stored()).toMatchObject({ input_tokens: 6500, output_tokens: 600, use_for_public_prices: true });
    expect(audits('admin.ai_profile.measured')[0].old_value).toMatchObject({ input_tokens: 4000, sample_size: 9 });
  });

  it('nothing measured: reports a zero sample, and a confirm is refused (422 no_sample)', async () => {
    state.tables.ai_runs = [];
    state.tables.ai_usage_events = [];
    const preview = await call('POST', '/api/admin/ai/profile/measure', {});
    expect(preview.json.measurement).toMatchObject({ sample_size: 0, input_tokens: 0, output_tokens: 0, turns: 0 });
    const res = await call('POST', '/api/admin/ai/profile/measure', { confirm: true });
    expect(res.status).toBe(422);
    expect(res.json.error).toBe('no_sample');
    expect(stored()).toBeUndefined();
    expect(state.tables.audit_logs).toHaveLength(0);
  });

  it('only an explicit true confirms', async () => {
    for (const confirm of ['true', 1, 'yes']) {
      const res = await call('POST', '/api/admin/ai/profile/measure', { confirm });
      expect(res.json.saved, String(confirm)).toBe(false);
    }
    expect(stored()).toBeUndefined();
  });
});

describe('PUT /api/admin/ai/profile/public-prices', () => {
  it('is for platform admins only', async () => {
    state.admin = false;
    expect((await call('PUT', '/api/admin/ai/profile/public-prices', { enabled: true })).status).toBe(403);
  });

  it('needs a saved profile to turn on', async () => {
    const res = await call('PUT', '/api/admin/ai/profile/public-prices', { enabled: true });
    expect(res.status).toBe(422);
    expect(res.json.error).toBe('profile_required');
    expect(stored()).toBeUndefined();
  });

  it('refuses anything but a boolean', async () => {
    await call('POST', '/api/admin/ai/profile/measure', { confirm: true });
    const res = await call('PUT', '/api/admin/ai/profile/public-prices', { enabled: 'on' });
    expect(res.status).toBe(400);
    expect(stored()?.use_for_public_prices).toBe(false);
  });

  it('turns on and off, audited, the measured numbers untouched', async () => {
    await call('POST', '/api/admin/ai/profile/measure', { confirm: true });
    state.published.length = 0;
    let res = await call('PUT', '/api/admin/ai/profile/public-prices', { enabled: true });
    expect(res.status).toBe(200);
    expect(stored()).toMatchObject({ input_tokens: 6500, output_tokens: 600, use_for_public_prices: true });
    expect(state.published).toContainEqual(['ai']);
    res = await call('PUT', '/api/admin/ai/profile/public-prices', { enabled: false });
    expect(stored()?.use_for_public_prices).toBe(false);
    const rows = audits('admin.ai_profile.public_prices');
    expect(rows.map((r) => r.new_value)).toEqual([{ use_for_public_prices: true }, { use_for_public_prices: false }]);
    // The same value again writes nothing.
    await call('PUT', '/api/admin/ai/profile/public-prices', { enabled: false });
    expect(audits('admin.ai_profile.public_prices')).toHaveLength(2);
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
    state.tables.app_runtime_config.push(stored0());
    state.configReadError = true;
    const res = await call('POST', '/api/admin/ai/profile/measure', { confirm: true });
    expect(res.status).toBe(500);
    expect(res.json.error).toBe('storage_error');
    state.configReadError = false;
    expect(stored()).toMatchObject({ input_tokens: 4000, use_for_public_prices: true });
    expect(audits('admin.ai_profile.measured')).toHaveLength(0);
  });

  it('a failed read during the switch is 500 storage_error', async () => {
    state.tables.app_runtime_config.push(stored0());
    state.configReadError = true;
    const res = await call('PUT', '/api/admin/ai/profile/public-prices', { enabled: false });
    expect(res.status).toBe(500);
    state.configReadError = false;
    expect(stored()?.use_for_public_prices).toBe(true);
  });

  it('a switch change between the save\'s read and write is kept (compare-and-set, read again)', async () => {
    state.tables.app_runtime_config.push(stored0());
    // Right after the save reads the row, someone turns the switch off.
    state.afterProfileRead = () => {
      const row = state.tables.app_runtime_config[0];
      row.value = { ...(row.value as Row), use_for_public_prices: false };
      row.updated_at = '2026-12-16T10:00:05.000Z';
    };
    const res = await call('POST', '/api/admin/ai/profile/measure', { confirm: true });
    expect(res.status).toBe(200);
    expect(stored()).toMatchObject({ input_tokens: 6500, output_tokens: 600, use_for_public_prices: false });
  });

  it('a save between the switch\'s read and write is kept: the switch writes only the switch', async () => {
    state.tables.app_runtime_config.push(stored0());
    state.afterProfileRead = () => {
      const row = state.tables.app_runtime_config[0];
      row.value = { ...(row.value as Row), input_tokens: 7777, sample_size: 50 };
      row.updated_at = '2026-12-16T10:00:07.000Z';
    };
    const res = await call('PUT', '/api/admin/ai/profile/public-prices', { enabled: false });
    expect(res.status).toBe(200);
    expect(stored()).toMatchObject({ input_tokens: 7777, sample_size: 50, use_for_public_prices: false });
  });
});
