// @vitest-environment node
/**
 * Super Admin → Providers → AI, server side (server/routes/adminAiModels.ts,
 * server/services/ai/providerStore.ts, server/services/ai/catalog.ts):
 *
 *   - platform admins only;
 *   - a provider key is encrypted under PLUGIN_SECRETS_MASTER_KEY, never
 *     comes back in any GET (a fingerprint does), and a blank key keeps the
 *     stored one; without the master key a new key is refused;
 *   - every write leaves an audit row (no key in it) and publishes its cache
 *     scope ('all' for what decides AI readiness, 'ai' for prices);
 *   - no price, no route: enabling or chaining an unpriced model is 422
 *     price_required;
 *   - the routing save mirrors the head into the legacy default_ai_provider
 *     (model only, the shape and the plaintext key untouched);
 *   - before migration 307 every route answers 409 migration_required;
 *   - the overview's customer prices follow the edition (IRR for Toman in
 *     Iran, USD elsewhere) and the catalog is sorted by cost per conversation;
 *   - the generic runtime-config route refuses the routing keys.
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
  missing307: false,
  admin: true as boolean,
  edition: 'iran' as 'iran' | 'international',
  region: 'iran' as string,
  walletRate: null as number | null,
  published: [] as string[][],
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  tests: [] as Array<Record<string, unknown>>,
  seq: 0,
  /** Reads of the legacy row that still answer; the ones after them fail. */
  legacyReads: Infinity,
  /** The table whose reads fail. */
  unreadable: '',
  /** What the provider says when it does not list its models. */
  listRefused: '',
}));
const ADMIN = '00000000-0000-4000-8000-0000000000aa';
const MASTER = 'b'.repeat(64);
const KEY = 'sk-live-THE-SECRET-KEY-1234567890';
const LEGACY_KEY = 'sk-legacy-PLAINTEXT-0987654321';

const NEW_TABLES = new Set(['ai_platform_providers', 'ai_model_health']);
const NEW_MODEL_COLUMNS = ['lifecycle', 'selectable', 'workspace_selectable', 'capabilities', 'source', 'provider_seen_at'];

function missingError(table: string, cols: string | undefined) {
  if (!state.missing307) return null;
  if (NEW_TABLES.has(table)) return { code: '42P01', message: `relation "public.${table}" does not exist` };
  if (table === 'ai_models' && cols && NEW_MODEL_COLUMNS.some((c) => cols.includes(c))) {
    return { code: '42703', message: 'column ai_models.lifecycle does not exist' };
  }
  return null;
}

function fakeClient() {
  return {
    from(table: string) {
      const rows = () => (state.tables[table] ??= []);
      const filters: Array<(r: Row) => boolean> = [];
      let mode: 'select' | 'update' | 'delete' = 'select';
      let patch: Row = {};
      let cols: string | undefined;
      let err: unknown = null;
      let window: [number, number] = [0, Infinity];
      const matched = () => rows().filter((r) => filters.every((f) => f(r)));
      const run = () => {
        if (err) return { data: null, error: err };
        if (mode === 'update') {
          const hit = matched();
          for (const r of hit) Object.assign(r, structuredClone(patch));
          return { data: structuredClone(hit), error: null };
        }
        if (mode === 'delete') {
          const hit = matched();
          state.tables[table] = rows().filter((r) => !hit.includes(r));
          return { data: structuredClone(hit), error: null };
        }
        return { data: structuredClone(matched().slice(window[0], window[1] + 1)), error: null };
      };
      const b: Record<string, unknown> = {
        select: (c?: string) => { cols = c ?? cols; err = err ?? missingError(table, c) ?? (table === state.unreadable ? { message: 'statement timeout' } : null); return b; },
        eq: (col: string, val: unknown) => {
          if (table === 'app_runtime_config' && val === 'default_ai_provider' && mode === 'select' && state.legacyReads-- <= 0) {
            err = { message: 'connection terminated' };
          }
          filters.push((r) => r[col] === val);
          return b;
        },
        is: (col: string, val: unknown) => { filters.push((r) => (r[col] ?? null) === val); return b; },
        in: (col: string, vals: unknown[]) => { filters.push((r) => vals.includes(r[col])); return b; },
        order: () => b,
        limit: () => b,
        range: (from: number, to: number) => { window = [from, to]; return b; },
        maybeSingle: async () => {
          const out = run();
          return { data: Array.isArray(out.data) ? out.data[0] ?? null : out.data, error: out.error };
        },
        single: async () => {
          const out = run();
          return { data: Array.isArray(out.data) ? out.data[0] ?? null : out.data, error: out.error };
        },
        update: (p: Row) => { mode = 'update'; patch = p; err = missingError(table, Object.keys(p).join(',')); return b; },
        delete: () => { mode = 'delete'; return b; },
        insert: (payload: Row | Row[]) => {
          const e = missingError(table, Object.keys(Array.isArray(payload) ? payload[0] ?? {} : payload).join(','));
          if (!e) for (const r of Array.isArray(payload) ? payload : [payload]) rows().push({ id: `id-${++state.seq}`, created_at: new Date(Date.UTC(2026, 11, 16) + state.seq * 1000).toISOString(), ...structuredClone(r) });
          return { then: (resolve: (v: unknown) => unknown) => resolve({ data: null, error: e }) };
        },
        upsert: (payload: Row, opts?: { onConflict?: string }) => {
          const e = missingError(table, Object.keys(payload).join(','));
          if (!e) {
            const keys = (opts?.onConflict ?? 'key').split(',');
            const existing = rows().find((r) => keys.every((k) => r[k] === payload[k]));
            if (existing) Object.assign(existing, structuredClone(payload));
            else rows().push(structuredClone(payload));
          }
          return { then: (resolve: (v: unknown) => unknown) => resolve({ data: null, error: e }) };
        },
        then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
      };
      return b;
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args });
      if (fn === 'billing_ai_wallet_rate') return { data: state.walletRate, error: null };
      if (fn === 'ai_publish_rate_card') {
        const cards = (state.tables.ai_rate_cards ??= []);
        for (const c of cards) if (c.provider === args.p_provider && c.model_key === args.p_model_key && c.effective_to == null) c.effective_to = 'now';
        const id = `card-${++state.seq}`;
        cards.push({
          id, provider: args.p_provider, model_key: args.p_model_key, currency: 'USD', version: state.seq, effective_from: 'now', effective_to: null,
          ai_rate_card_components: (args.p_components as Row[]).map((c) => ({ component_type: c.component_type, unit_amount: c.unit_amount, per_units: c.per_units })),
        });
        const models = (state.tables.ai_models ??= []);
        if (!models.some((m) => m.provider === args.p_provider && m.model_key === args.p_model_key)) {
          models.push({ provider: args.p_provider, model_key: args.p_model_key, is_active: true, lifecycle: 'active', selectable: false, workspace_selectable: false, capabilities: {}, source: 'rate_card' });
        }
        return { data: id, error: null };
      }
      return { data: null, error: null };
    },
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
vi.mock('../../../server/services/platformRegion.js', () => {
  class EditionUnavailableError extends Error {
    readonly status = 503;
    readonly code = 'EDITION_UNAVAILABLE';
  }
  return {
    EditionUnavailableError,
    getPlatformEdition: async () => state.edition,
    getPlatformRegionMode: async () => state.region,
    getPlatformEditionOrNull: async () => state.edition,
  };
});
vi.mock('../../../server/services/ai-billing/mode.js', () => ({
  getBillingMode: async () => 'ENFORCED',
  resetBillingModeCache: () => undefined,
}));
vi.mock('../../../server/services/ai/runtimeClient.js', () => {
  class AiRuntimeError extends Error {
    code: string;
    runtimeOutdated = false;
    constructor(code: string, message: string) { super(message); this.code = code; }
  }
  return {
    AiRuntimeError,
    isAiRuntimeConfigured: () => true,
    runtimeTestConnection: async (_c: unknown, aiConfig: Record<string, unknown>) => {
      state.tests.push(aiConfig);
      return { success: true, latencyMs: 120, model: aiConfig.model };
    },
    runtimeListModels: async () => {
      // A provider's list takes a while: the sync's own clock moves on meanwhile.
      await new Promise((r) => setTimeout(r, 25));
      if (state.listRefused) throw new AiRuntimeError('provider_error', state.listRefused);
      return [{ id: 'gpt-6-luna' }, { id: 'gpt-5.4-nano' }, { id: 'gpt-brand-new' }];
    },
  };
});

const { adminAiModelsRouter } = await import('../../../server/routes/adminAiModels.js');
const { adminManagementRouter } = await import('../../../server/routes/adminManagement.js');
const { resetCatalogSnapshot } = await import('../../../server/services/ai/catalog.js');

const serverConfig = {
  supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', pluginSecretsMasterKey: MASTER as string | undefined,
  complianceAuditLoggingEnabled: true, corsOrigins: ['*'], aiRuntimeBaseUrl: 'http://rt', aiRuntimeInternalSecret: 's',
};

const app = express();
app.use(express.json());
app.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = serverConfig; next(); });
app.use('/api/admin/ai', adminAiModelsRouter);
app.use('/api/admin/management', adminManagementRouter);
const server = http.createServer(app);
await new Promise<void>((resolve) => server.listen(0, resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: Json; raw: string }> {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  let parsed: Json = null;
  try { parsed = JSON.parse(raw); } catch { parsed = raw; }
  return { status: res.status, body: parsed, raw };
}

const audits = (action?: string) => (state.tables.audit_logs ?? []).filter((r) => !action || r.action === action);

function seed() {
  state.tables = {
    app_runtime_config: [
      { key: 'default_ai_provider', value: { provider_name: 'openai', config: { api_key: LEGACY_KEY, model: 'gpt-5.4-nano', temperature: '0.3' } } },
    ],
    ai_models: [
      { provider: 'openai', model_key: 'gpt-5.4-nano', is_active: true, lifecycle: 'active', selectable: false, workspace_selectable: false, capabilities: {}, source: 'rate_card', provider_seen_at: null },
      { provider: 'openai', model_key: 'gpt-6-luna', is_active: true, lifecycle: 'active', selectable: false, workspace_selectable: false, capabilities: {}, source: 'catalog', provider_seen_at: null },
      { provider: 'openai', model_key: 'gpt-5.5', is_active: true, lifecycle: 'active', selectable: false, workspace_selectable: false, capabilities: {}, source: 'catalog', provider_seen_at: null },
    ],
    ai_rate_cards: [
      { id: 'card-nano', provider: 'openai', model_key: 'gpt-5.4-nano', currency: 'USD', version: 1, effective_from: '2026-12-16', effective_to: null,
        ai_rate_card_components: [{ component_type: 'INPUT_TOKENS', unit_amount: '0.20', per_units: '1000000' }, { component_type: 'OUTPUT_TOKENS', unit_amount: '1.25', per_units: '1000000' }] },
      { id: 'card-55', provider: 'openai', model_key: 'gpt-5.5', currency: 'USD', version: 1, effective_from: '2026-12-16', effective_to: null,
        ai_rate_card_components: [{ component_type: 'INPUT_TOKENS', unit_amount: '5.00', per_units: '1000000' }, { component_type: 'OUTPUT_TOKENS', unit_amount: '30.00', per_units: '1000000' }] },
    ],
    ai_exchange_rates: [{ id: 'fx', from_currency: 'USD', to_currency: 'IRR', rate: '1734042.872597', effective_to: null }],
    ai_sell_policies: [{ id: 'sp', scope: 'GLOBAL', multiplier: '4', effective_to: null }],
    billing_plans: [
      { id: 'p1', slug: 'business-ai', name: 'Business + AI', localized: { fa: { name: 'تجاری + هوش مصنوعی' } }, pricing_group: 'human_ai', is_active: true, ai_allowance: { IRR: 50_000_000 }, limits: {} },
      { id: 'p2', slug: 'free', name: 'Free', localized: {}, pricing_group: 'human', is_active: true, limits: {} },
    ],
    ai_platform_providers: [],
    ai_model_health: [],
    audit_logs: [],
  };
}

beforeEach(() => {
  seed();
  state.missing307 = false;
  state.admin = true;
  state.edition = 'iran';
  state.region = 'iran';
  state.walletRate = null;
  state.published = [];
  state.rpcCalls = [];
  state.tests = [];
  state.legacyReads = Infinity;
  state.unreadable = '';
  state.listRefused = '';
  serverConfig.pluginSecretsMasterKey = MASTER;
  resetCatalogSnapshot();
});

const enableOpenAi = () => call('PUT', '/api/admin/ai/providers/openai', { enabled: true, apiKey: KEY });

describe('platform admins only', () => {
  it('refuses anyone else on every route', async () => {
    state.admin = false;
    for (const [m, p] of [['GET', '/overview'], ['PUT', '/providers/openai'], ['PUT', '/routing'], ['POST', '/import-legacy']] as const) {
      expect((await call(m, `/api/admin/ai${p}`, m === 'GET' ? undefined : {})).status, `${m} ${p}`).toBe(403);
    }
    expect(state.tables.ai_platform_providers).toEqual([]);
  });
});

describe('provider keys', () => {
  it('are encrypted, never returned, and a blank key keeps the stored one', async () => {
    const saved = await enableOpenAi();
    expect(saved.status).toBe(200);
    expect(saved.raw).not.toContain(KEY);
    const row = state.tables.ai_platform_providers[0];
    expect(JSON.stringify(row)).not.toContain(KEY);
    expect(row.api_key_enc).toMatchObject({ algorithm: 'aes-256-gcm' });
    expect(row.api_key_fingerprint).toMatch(/^[0-9a-f]{16}$/);
    const envelope = structuredClone(row.api_key_enc);

    const overview = await call('GET', '/api/admin/ai/overview');
    expect(overview.status).toBe(200);
    expect(overview.raw).not.toContain(KEY);
    expect(overview.raw).not.toContain(LEGACY_KEY);
    const openai = overview.body.providers.find((p: Json) => p.id === 'openai');
    expect(openai).toMatchObject({ enabled: true, secretSet: true, fingerprint: row.api_key_fingerprint, usable: true });
    expect(openai).not.toHaveProperty('api_key_enc');

    const again = await call('PUT', '/api/admin/ai/providers/openai', { apiKey: '', enabled: true });
    expect(again.status).toBe(200);
    expect(state.tables.ai_platform_providers[0].api_key_enc).toEqual(envelope);
  });

  it('audits every change by field name, never the key, and flushes every cache', async () => {
    await enableOpenAi();
    const rows = audits('admin.ai_provider.changed');
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe(ADMIN);
    expect((rows[0].new_value as Json).changed_fields).toEqual(['api_key', 'enabled']);
    expect(JSON.stringify(rows)).not.toContain(KEY);
    expect(state.published).toContainEqual(['all']);
  });

  it('refuses a new key without the master key, and a vendor turned on without a key', async () => {
    serverConfig.pluginSecretsMasterKey = undefined;
    expect((await call('PUT', '/api/admin/ai/providers/openai', { apiKey: KEY })).body).toMatchObject({ error: 'encryption_unavailable' });
    serverConfig.pluginSecretsMasterKey = MASTER;
    expect((await call('PUT', '/api/admin/ai/providers/anthropic', { enabled: true })).body).toMatchObject({ error: 'missing_field', field: 'apiKey' });
    expect((await call('PUT', '/api/admin/ai/providers/nope', { enabled: true })).status).toBe(400);
    expect(state.tables.ai_platform_providers.filter((r) => r.enabled)).toEqual([]);
  });

  it('removing a key turns the vendor off, audited', async () => {
    await enableOpenAi();
    const res = await call('DELETE', '/api/admin/ai/providers/openai/key');
    expect(res.status).toBe(200);
    expect(state.tables.ai_platform_providers[0]).toMatchObject({ api_key_enc: null, api_key_fingerprint: null, enabled: false });
    expect(audits('admin.ai_provider.key_removed')).toHaveLength(1);
  });

  it('tests through the AI Runtime with the stored key, and records the outcome', async () => {
    await enableOpenAi();
    const res = await call('POST', '/api/admin/ai/providers/openai/test', { model: 'gpt-6-luna' });
    expect(res.body).toMatchObject({ ok: true, model: 'gpt-6-luna', latencyMs: 120 });
    expect(state.tests[0]).toMatchObject({ provider: 'openai', apiKey: KEY, model: 'gpt-6-luna', endpointScope: 'platform' });
    expect(res.raw).not.toContain(KEY);
    expect(state.tables.ai_platform_providers[0]).toMatchObject({ last_test_ok: true, last_test_latency_ms: 120 });
    // It spoke of that key: another one was not tested yet; a switch changes nothing.
    await call('PUT', '/api/admin/ai/providers/openai', { enabled: false });
    expect(state.tables.ai_platform_providers[0]).toMatchObject({ last_test_ok: true });
    await call('PUT', '/api/admin/ai/providers/openai', { apiKey: `${KEY}-2` });
    expect(state.tables.ai_platform_providers[0]).toMatchObject({ last_test_at: null, last_test_ok: null, last_test_latency_ms: null });
    // Nor does it stay behind when the key is removed.
    Object.assign(state.tables.ai_platform_providers[0], { last_test_at: new Date().toISOString(), last_test_ok: false });
    await call('DELETE', '/api/admin/ai/providers/openai/key');
    expect(state.tables.ai_platform_providers[0]).toMatchObject({ last_test_at: null, last_test_ok: null });
  });
});

it('a model list the provider refused comes back with its words, as a 424 (a proxy may replace a 502)', async () => {
  await enableOpenAi();
  state.listRefused = 'Incorrect API key provided';
  const res = await call('POST', '/api/admin/ai/providers/openai/sync');
  expect([res.status, res.body]).toEqual([424, { error: 'provider_error', message: 'Incorrect API key provided' }]);
});

describe('no price, no route', () => {
  it('an unpriced model cannot be enabled or offered; a published price lets it', async () => {
    await enableOpenAi();
    expect((await call('PUT', '/api/admin/ai/models/openai/gpt-6-luna', { selectable: true })).body).toEqual({ error: 'price_required' });
    expect((await call('PUT', '/api/admin/ai/models/openai/gpt-6-luna', { workspaceSelectable: true })).status).toBe(422);

    state.published = [];
    const price = await call('POST', '/api/admin/ai/models/openai/gpt-6-luna/price', { input: '0.10', output: '0.50', cachedInput: '0.01' });
    expect(price.status).toBe(200);
    const publish = state.rpcCalls.find((c) => c.fn === 'ai_publish_rate_card');
    expect(publish?.args).toMatchObject({ p_provider: 'openai', p_model_key: 'gpt-6-luna', p_currency: 'USD', p_actor: ADMIN });
    expect((publish?.args.p_components as Json[]).map((c) => c.component_type)).toEqual(['INPUT_TOKENS', 'OUTPUT_TOKENS', 'CACHED_INPUT_TOKENS']);
    expect(state.published).toContainEqual(['ai']);
    expect(audits('admin.ai_model.price_published')).toHaveLength(1);

    state.published = [];
    const enabled = await call('PUT', '/api/admin/ai/models/openai/gpt-6-luna', { selectable: true, workspaceSelectable: true });
    expect(enabled.status).toBe(200);
    expect(state.published).toContainEqual(['all']);
    expect(audits('admin.ai_model.changed').length).toBeGreaterThan(0);
  });

  it('refuses a malformed price', async () => {
    expect((await call('POST', '/api/admin/ai/models/openai/gpt-6-luna/price', { input: '-1', output: '1' })).status).toBe(400);
    expect((await call('POST', '/api/admin/ai/models/openai/gpt-6-luna/price', { input: '1' })).body).toMatchObject({ error: 'missing_field', field: 'output' });
    expect(state.rpcCalls.filter((c) => c.fn === 'ai_publish_rate_card')).toEqual([]);
  });

  it('a routing chain naming an unpriced or disabled model is refused', async () => {
    await enableOpenAi();
    state.tables.ai_models.find((m) => m.model_key === 'gpt-6-luna')!.selectable = true; // enabled by hand, no price
    expect((await call('PUT', '/api/admin/ai/routing', { chain: [{ provider: 'openai', model: 'gpt-6-luna' }] })).body)
      .toEqual({ error: 'price_required', field: 'chain.0' });
    expect((await call('PUT', '/api/admin/ai/routing', { chain: [{ provider: 'openai', model: 'gpt-5.5' }] })).body)
      .toEqual({ error: 'model_not_enabled', field: 'chain.0' });
    expect(state.tables.app_runtime_config.some((r) => r.key === 'ai_model_routing')).toBe(false);
  });
});

describe('routing', () => {
  async function priced(model: string) {
    await call('PUT', `/api/admin/ai/models/openai/${model}`, { selectable: true });
  }

  it('saves, audits, flushes every cache and mirrors the head model into the legacy row only', async () => {
    await enableOpenAi();
    await call('POST', '/api/admin/ai/models/openai/gpt-6-luna/price', { input: '0.10', output: '0.50' });
    await priced('gpt-6-luna');
    await priced('gpt-5.4-nano');
    // The embedding provider needs its price too (no price, no route).
    expect((await call('PUT', '/api/admin/ai/routing', {
      chain: [{ provider: 'openai', model: 'gpt-6-luna' }], embedding: { provider: 'openai' },
    })).body).toEqual({ error: 'price_required', field: 'embedding' });
    await call('POST', '/api/admin/ai/models/openai/text-embedding-3-small/price', { embedding: '0.02' });
    state.published = [];
    const res = await call('PUT', '/api/admin/ai/routing', {
      chain: [{ provider: 'openai', model: 'gpt-6-luna' }, { provider: 'openai', model: 'gpt-5.4-nano' }],
      embedding: { provider: 'openai' },
      failover: { max_attempts: 2, interactive_deadline_ms: 30000 },
    });
    expect(res.status).toBe(200);
    expect(res.body.legacyMirror).toBe('updated');
    const stored = state.tables.app_runtime_config.find((r) => r.key === 'ai_model_routing')!.value as Json;
    expect(stored).toMatchObject({
      version: 1,
      chain: [{ provider: 'openai', model: 'gpt-6-luna' }, { provider: 'openai', model: 'gpt-5.4-nano' }],
      embedding: { provider: 'openai', model: 'text-embedding-3-small' },
      failover: { max_attempts: 2, interactive_deadline_ms: 30000, background_deadline_ms: 90000 },
      updated_by: ADMIN,
    });
    // Decision 7: the legacy row keeps its shape and its plaintext key; only the model moves.
    const legacy = state.tables.app_runtime_config.find((r) => r.key === 'default_ai_provider')!.value as Json;
    expect(legacy).toEqual({ provider_name: 'openai', config: { api_key: LEGACY_KEY, model: 'gpt-6-luna', temperature: '0.3' } });
    expect(state.published).toContainEqual(['all']);
    const audit = audits('admin.ai_routing.changed');
    expect(audit).toHaveLength(1);
    expect(audit[0].new_value).toMatchObject({ version: 1, legacy_mirror: 'updated', legacy_model: 'gpt-6-luna' });
    expect(JSON.stringify(audit)).not.toContain(LEGACY_KEY);
  });

  it.each([0, 1])('a legacy row that cannot be read is never written over (the reads fail after %i)', async (reads) => {
    await enableOpenAi();
    await call('POST', '/api/admin/ai/models/openai/gpt-6-luna/price', { input: '0.10', output: '0.50' });
    await priced('gpt-6-luna');
    state.legacyReads = reads;
    const res = await call('PUT', '/api/admin/ai/routing', { chain: [{ provider: 'openai', model: 'gpt-6-luna' }] });
    expect(res.status).toBe(200);
    expect(res.body.legacyMirror).toBe(reads === 0 ? 'failed' : 'updated');
    const legacy = state.tables.app_runtime_config.find((r) => r.key === 'default_ai_provider')!.value as Json;
    expect(legacy).toEqual({
      provider_name: 'openai', config: { api_key: LEGACY_KEY, model: reads === 0 ? 'gpt-5.4-nano' : 'gpt-6-luna', temperature: '0.3' },
    });
    expect(audits('admin.ai_routing.changed')[0].new_value).toMatchObject({ legacy_mirror: res.body.legacyMirror });
  });

  it('a model in the chain cannot be disabled', async () => {
    await enableOpenAi();
    await priced('gpt-5.4-nano');
    await call('PUT', '/api/admin/ai/routing', { chain: [{ provider: 'openai', model: 'gpt-5.4-nano' }] });
    expect((await call('PUT', '/api/admin/ai/models/openai/gpt-5.4-nano', { selectable: false })).body).toEqual({ error: 'in_routing' });
  });

  it('refuses a malformed chain', async () => {
    expect((await call('PUT', '/api/admin/ai/routing', { chain: [] })).body).toEqual({ error: 'chain_empty' });
    expect((await call('PUT', '/api/admin/ai/routing', { chain: [{ provider: 'nope', model: 'x' }] })).body.error).toBe('unknown_provider');
    expect((await call('PUT', '/api/admin/ai/routing', {
      chain: [{ provider: 'openai', model: 'a' }, { provider: 'openai', model: 'a' }],
    })).body.error).toBe('duplicate_entry');
    expect((await call('PUT', '/api/admin/ai/routing', {
      chain: [{ provider: 'openai', model: 'a' }], embedding: { provider: 'anthropic' },
    })).body.error).toBe('embedding_unsupported');
  });

  it('"Move the current key here" encrypts the legacy key and puts its priced model first', async () => {
    const res = await call('POST', '/api/admin/ai/import-legacy');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ provider: 'openai', model: 'gpt-5.4-nano', chained: true });
    expect(JSON.stringify(state.tables.ai_platform_providers)).not.toContain(LEGACY_KEY);
    expect(state.tables.ai_platform_providers[0]).toMatchObject({ provider: 'openai', enabled: true });
    const routing = state.tables.app_runtime_config.find((r) => r.key === 'ai_model_routing')!.value as Json;
    expect(routing.chain[0]).toEqual({ provider: 'openai', model: 'gpt-5.4-nano' });
    // The plaintext copy stays for the workers that cannot decrypt yet.
    expect((state.tables.app_runtime_config.find((r) => r.key === 'default_ai_provider')!.value as Json).config.api_key).toBe(LEGACY_KEY);
    expect(audits('admin.ai_provider.imported')).toHaveLength(1);
  });

  it('Clear publishes the health fan-out', async () => {
    state.tables.ai_model_health.push({ provider: 'openai', model_key: 'gpt-5.4-nano', state: 'dead', cooldown_until: '2999-01-01T00:00:00Z' });
    const res = await call('POST', '/api/admin/ai/health/clear', { provider: 'openai', model: 'gpt-5.4-nano' });
    expect(res.body).toMatchObject({ success: true, cleared: 1 });
    expect(state.tables.ai_model_health[0].state).toBe('ok');
    expect(state.published).toContainEqual(['ai', 'ai_health_clear:openai|gpt-5.4-nano']);
    expect(audits('admin.ai_health.cleared')).toHaveLength(1);
  });
});

describe('before migration 307', () => {
  it('answers 409 migration_required and writes nothing', async () => {
    state.missing307 = true;
    expect(await call('GET', '/api/admin/ai/overview')).toMatchObject({ status: 409, body: { error: 'migration_required' } });
    expect((await call('PUT', '/api/admin/ai/providers/openai', { enabled: true, apiKey: KEY })).status).toBe(409);
    expect((await call('PUT', '/api/admin/ai/routing', { chain: [{ provider: 'openai', model: 'gpt-5.4-nano' }] })).status).toBe(409);
    expect((await call('PUT', '/api/admin/ai/models/openai/gpt-5.4-nano', { selectable: true })).status).toBe(409);
    expect((await call('POST', '/api/admin/ai/import-legacy')).status).toBe(409);
    expect(state.tables.app_runtime_config.some((r) => r.key === 'ai_model_routing')).toBe(false);
    expect(audits()).toEqual([]);
  });
});

describe('overview prices per edition', () => {
  it.each(['ai_exchange_rates', 'ai_sell_policies', 'billing_plans'])('%s that cannot be read is an error, not a missing price', async (table) => {
    // The rate is kept for a minute; without it, it is read.
    (await import('../../../server/services/ai-billing/rates.js')).resetRateCache();
    state.unreadable = table;
    expect((await call('GET', '/api/admin/ai/overview')).status).toBe(500);
    state.unreadable = '';
    expect((await call('GET', '/api/admin/ai/overview')).status).toBe(200);
  });

  it('Iran: customer prices in the wallet unit (shown as Toman), sorted by cost per conversation', async () => {
    const res = await call('GET', '/api/admin/ai/overview');
    expect(res.body).toMatchObject({ edition: 'iran', currency: 'IRR', multiplier: '4', priceComplete: true, aiBillingMode: 'ENFORCED' });
    const models = res.body.models.map((m: Json) => m.model);
    expect(models.indexOf('gpt-5.4-nano')).toBeLessThan(models.indexOf('gpt-5.5'));
    expect(models.at(-1)).toBe('gpt-6-luna'); // unpriced last
    const nano = res.body.models.find((m: Json) => m.model === 'gpt-5.4-nano');
    // The assumed profile (2026-12-17): 5500 × 0.20/1M + 900 × 1.25/1M =
    // 0.002225 USD × 1734042.87 × 4 ≈ 15433 IRR
    expect(nano.perConversation.usd).toBe('0.002225');
    expect(nano.perConversation.irr).toBe(15433);
    expect(nano.perConversation.customer).toBe(15433);
    expect(res.body.humanAiPlans).toEqual([expect.objectContaining({ slug: 'business-ai', aiCreditIrr: 50_000_000 })]);
    expect(res.body.legacy).toEqual({ provider: 'openai', model: 'gpt-5.4-nano', imported: false });
  });

  it('International: customer prices in USD through the wallet rate, never the IRR figure', async () => {
    state.edition = 'international';
    state.region = 'multi';
    state.walletRate = 1734042.872597;
    const res = await call('GET', '/api/admin/ai/overview');
    expect(res.body).toMatchObject({ edition: 'international', currency: 'USD', priceComplete: true });
    const nano = res.body.models.find((m: Json) => m.model === 'gpt-5.4-nano');
    expect(nano.perConversation.customer).toBeCloseTo(0.0089, 4); // 0.002225 × 4
  });
});

describe('review fixes', () => {
  it('after a sync, listed models are not flagged and an omitted one is (one timestamp for both writes)', async () => {
    await enableOpenAi();
    const sync = await call('POST', '/api/admin/ai/providers/openai/sync');
    expect(sync.status).toBe(200);
    const overview = await call('GET', '/api/admin/ai/overview');
    const flag = (id: string) => overview.body.models.find((m: Json) => m.model === id)?.notListedByProvider;
    expect(flag('gpt-6-luna')).toBe(false);
    expect(flag('gpt-5.4-nano')).toBe(false);
    expect(flag('gpt-brand-new')).toBe(false);
    expect(flag('gpt-5.5')).toBe(true);
  });

  it('moving the endpoint needs the key again (the stored key never follows a new host)', async () => {
    await enableOpenAi();
    const envelope = structuredClone(state.tables.ai_platform_providers[0].api_key_enc);
    expect((await call('PUT', '/api/admin/ai/providers/openai', { baseUrl: 'https://evil.example.test/v1' })).body)
      .toEqual({ error: 'missing_field', field: 'apiKey' });
    expect(state.tables.ai_platform_providers[0].base_url ?? null).toBeNull();
    // With the key typed again, the new endpoint is taken.
    expect((await call('PUT', '/api/admin/ai/providers/openai', { baseUrl: 'https://gateway.example.test/v1', apiKey: 'sk-gateway-1234567890' })).status).toBe(200);
    expect(state.tables.ai_platform_providers[0].api_key_enc).not.toEqual(envelope);
    // Back to the vendor's default endpoint: the same rule.
    expect((await call('PUT', '/api/admin/ai/providers/openai', { baseUrl: '' })).body).toEqual({ error: 'missing_field', field: 'apiKey' });
    // The same endpoint again keeps the key.
    expect((await call('PUT', '/api/admin/ai/providers/openai', { baseUrl: 'https://gateway.example.test/v1', enabled: true })).status).toBe(200);
  });

  it('a legacy endpoint the store would refuse is refused, never dropped for the vendor default', async () => {
    state.tables.app_runtime_config[0].value = { provider_name: 'openai', config: { api_key: LEGACY_KEY, model: 'gpt-5.4-nano', base_url: 'http://gateway.internal/v1' } };
    const res = await call('POST', '/api/admin/ai/import-legacy');
    expect(res).toMatchObject({ status: 422, body: { error: 'legacy_base_url_invalid' } });
    expect(state.tables.ai_platform_providers).toEqual([]);
    expect(state.tables.app_runtime_config.some((r) => r.key === 'ai_model_routing')).toBe(false);
  });

  it('"Move the current key here" also brings the priced same-provider fallbacks, and names the unpriced ones', async () => {
    (state.tables.app_runtime_config[0].value as Json).config.fallback_models = 'gpt-5.5, gpt-6-luna';
    const res = await call('POST', '/api/admin/ai/import-legacy');
    expect(res.body).toMatchObject({ chained: true, fallbacks: ['gpt-5.5'], skipped: [{ model: 'gpt-6-luna', reason: 'price_required' }] });
    const routing = state.tables.app_runtime_config.find((r) => r.key === 'ai_model_routing')!.value as Json;
    expect(routing.chain).toEqual([{ provider: 'openai', model: 'gpt-5.4-nano' }, { provider: 'openai', model: 'gpt-5.5' }]);
  });

  /** A priced, not yet enabled OpenAI model in the catalog. */
  const pricedModel = (id: string, extra: Record<string, unknown> = {}) => {
    state.tables.ai_models.push({ provider: 'openai', model_key: id, is_active: true, lifecycle: 'active', selectable: false, workspace_selectable: false, capabilities: {}, source: 'catalog', provider_seen_at: null, ...extra });
    state.tables.ai_rate_cards.push({ id: `card-${id}`, provider: 'openai', model_key: id, currency: 'USD', version: 1, effective_from: '2026-12-16', effective_to: null,
      ai_rate_card_components: [{ component_type: 'INPUT_TOKENS', unit_amount: '1', per_units: '1000000' }, { component_type: 'OUTPUT_TOKENS', unit_amount: '2', per_units: '1000000' }] });
  };

  it('(E) fallbacks that would overflow the chain are skipped as chain_too_long and never turned on; the head chains', async () => {
    await enableOpenAi();
    for (const id of ['r1', 'r2', 'r3', 'f1', 'f2', 'f3', 'f4', 'f5']) pricedModel(id, id.startsWith('r') ? { selectable: true } : {});
    state.tables.app_runtime_config.push({ key: 'ai_model_routing', value: { version: 1, chain: ['r1', 'r2', 'r3'].map((m) => ({ provider: 'openai', model: m })) } });
    (state.tables.app_runtime_config[0].value as Json).config.fallback_models = ['f1', 'f2', 'f3', 'f4', 'f5'];
    const res = await call('POST', '/api/admin/ai/import-legacy');
    expect(res.body).toMatchObject({ chained: true, fallbacks: ['f1', 'f2', 'f3', 'f4'], skipped: [{ model: 'f5', reason: 'chain_too_long' }] });
    const routing = state.tables.app_runtime_config.find((r) => r.key === 'ai_model_routing')!.value as Json;
    expect(routing.chain.map((r: Json) => r.model)).toEqual(['gpt-5.4-nano', 'f1', 'f2', 'f3', 'f4', 'r1', 'r2', 'r3']);
    expect(state.tables.ai_models.find((m) => m.model_key === 'f5')!.selectable).toBe(false);
  });

  it('(F) an already enabled fallback that is retired (its shutdown day passed) is skipped, and the head still chains', async () => {
    await enableOpenAi();
    // gpt-5-nano's suggestion says retired on 2026-12-16; its row still reads active and enabled.
    pricedModel('gpt-5-nano', { selectable: true });
    (state.tables.app_runtime_config[0].value as Json).config.fallback_models = 'gpt-5-nano, gpt-5.5';
    const res = await call('POST', '/api/admin/ai/import-legacy');
    expect(res.body).toMatchObject({ chained: true, fallbacks: ['gpt-5.5'], skipped: [{ model: 'gpt-5-nano', reason: 'model_retired' }] });
    const routing = state.tables.app_runtime_config.find((r) => r.key === 'ai_model_routing')!.value as Json;
    expect(routing.chain).toEqual([{ provider: 'openai', model: 'gpt-5.4-nano' }, { provider: 'openai', model: 'gpt-5.5' }]);
  });

  const legacyModel = (m: string, fallbacks?: string) => {
    const cfg = (state.tables.app_runtime_config[0].value as Json).config;
    cfg.model = m;
    if (fallbacks !== undefined) cfg.fallback_models = fallbacks;
  };
  const selectable = (id: string, provider = 'openai') => state.tables.ai_models.find((m) => m.provider === provider && m.model_key === id)?.selectable;
  const routingRow = () => state.tables.app_runtime_config.find((r) => r.key === 'ai_model_routing');

  it('(P3) an already enabled head retired by its shutdown day: not chained, model_retired, nothing turned on', async () => {
    await enableOpenAi();
    pricedModel('gpt-5-nano', { selectable: true });
    legacyModel('gpt-5-nano', 'gpt-5.5');
    const res = await call('POST', '/api/admin/ai/import-legacy');
    expect(res.body).toMatchObject({ chained: false, reason: 'model_retired', fallbacks: [], skipped: [] });
    expect(selectable('gpt-5.5')).toBe(false);
    expect(routingRow()).toBeUndefined();
  });

  it('(P4) an already enabled head without a price: the head is blamed, not its fallback', async () => {
    await enableOpenAi();
    state.tables.ai_models.find((m) => m.model_key === 'gpt-6-luna')!.selectable = true;
    legacyModel('gpt-6-luna', 'gpt-5.5');
    const res = await call('POST', '/api/admin/ai/import-legacy');
    expect(res.body).toMatchObject({ chained: false, reason: 'price_required', fallbacks: [], skipped: [] });
    expect(selectable('gpt-5.5')).toBe(false);
    expect(routingRow()).toBeUndefined();
  });

  it('(P6) a chain already holding eight models: chain_too_long before anything is turned on', async () => {
    await enableOpenAi();
    const ids = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8'];
    for (const id of ids) pricedModel(id, { selectable: true });
    state.tables.app_runtime_config.push({ key: 'ai_model_routing', value: { version: 1, chain: ids.map((m) => ({ provider: 'openai', model: m })) } });
    legacyModel('gpt-5.4-nano', 'gpt-5.5');
    const res = await call('POST', '/api/admin/ai/import-legacy');
    expect(res.body).toMatchObject({ chained: false, reason: 'chain_too_long', fallbacks: [], skipped: [] });
    expect(selectable('gpt-5.4-nano')).toBe(false);
    expect(selectable('gpt-5.5')).toBe(false);
    expect((routingRow()!.value as Json).chain.map((r: Json) => r.model)).toEqual(ids);
  });

  it('(P7) a refusal caused by the stored chain (a retired model in it) blames no fallback and turns back off what it turned on', async () => {
    await enableOpenAi();
    pricedModel('gpt-5-nano', { selectable: true });
    state.tables.app_runtime_config.push({ key: 'ai_model_routing', value: { version: 1, chain: [{ provider: 'openai', model: 'gpt-5-nano' }] } });
    legacyModel('gpt-5.4-nano', 'gpt-5.5');
    const res = await call('POST', '/api/admin/ai/import-legacy');
    expect(res.body).toMatchObject({ chained: false, reason: 'model_retired', field: 'chain.2', fallbacks: [], skipped: [] });
    expect(selectable('gpt-5.4-nano')).toBe(false);
    expect(selectable('gpt-5.5')).toBe(false);
    // A model that was on before the move keeps its state.
    expect(selectable('gpt-5-nano')).toBe(true);
    expect((routingRow()!.value as Json).chain).toEqual([{ provider: 'openai', model: 'gpt-5-nano' }]);
  });

  it('a refusal caused by another provider in the chain (its key removed) is reported as it is, with its field', async () => {
    await enableOpenAi();
    state.tables.ai_models.push({ provider: 'anthropic', model_key: 'claude-x', is_active: true, lifecycle: 'active', selectable: true, workspace_selectable: false, capabilities: {}, source: 'catalog', provider_seen_at: null });
    state.tables.ai_rate_cards.push({ id: 'card-cx', provider: 'anthropic', model_key: 'claude-x', currency: 'USD', version: 1, effective_from: '2026-12-16', effective_to: null,
      ai_rate_card_components: [{ component_type: 'INPUT_TOKENS', unit_amount: '1', per_units: '1000000' }, { component_type: 'OUTPUT_TOKENS', unit_amount: '2', per_units: '1000000' }] });
    state.tables.app_runtime_config.push({ key: 'ai_model_routing', value: { version: 1, chain: [{ provider: 'anthropic', model: 'claude-x' }] } });
    legacyModel('gpt-5.4-nano', 'gpt-5.5');
    const res = await call('POST', '/api/admin/ai/import-legacy');
    expect(res.body).toMatchObject({ chained: false, reason: 'provider_not_enabled', field: 'chain.2', fallbacks: [], skipped: [] });
    expect(selectable('gpt-5.4-nano')).toBe(false);
    expect(selectable('gpt-5.5')).toBe(false);
  });

  it('an incomplete customer price (no FX or no multiplier) blocks enabling and routing: 422 price_incomplete', async () => {
    await enableOpenAi();
    state.tables.ai_sell_policies = [];
    expect((await call('PUT', '/api/admin/ai/models/openai/gpt-5.4-nano', { selectable: true })).body).toEqual({ error: 'price_incomplete' });
    expect((await call('PUT', '/api/admin/ai/routing', { chain: [{ provider: 'openai', model: 'gpt-5.4-nano' }] })).body).toEqual({ error: 'price_incomplete' });
    const overview = await call('GET', '/api/admin/ai/overview');
    expect(overview.body.priceComplete).toBe(false);
  });

  it('the embedding model is an embedding model on any vendor that serves it', async () => {
    state.tables.ai_models.push({ provider: 'openrouter', model_key: 'text-embedding-3-small', is_active: true, lifecycle: 'active', selectable: false, workspace_selectable: false, capabilities: {}, source: 'sync', provider_seen_at: null });
    const overview = await call('GET', '/api/admin/ai/overview');
    expect(overview.body.models.find((m: Json) => m.provider === 'openrouter' && m.model === 'text-embedding-3-small').kind).toBe('embedding');
  });

  it('the legacy plaintext key can be removed, alone, audited', async () => {
    const res = await call('POST', '/api/admin/ai/legacy/remove-key');
    expect(res.body).toEqual({ success: true, provider: 'openai' });
    expect(state.tables.app_runtime_config.find((r) => r.key === 'default_ai_provider')!.value)
      .toEqual({ provider_name: 'openai', config: { model: 'gpt-5.4-nano', temperature: '0.3' } });
    expect(audits('admin.ai_legacy_key.removed')).toHaveLength(1);
    expect(JSON.stringify(audits())).not.toContain(LEGACY_KEY);
    expect(state.published).toContainEqual(['all']);
    expect((await call('POST', '/api/admin/ai/legacy/remove-key')).status).toBe(404);
  });
});

describe('the generic runtime-config route', () => {
  it('refuses the routing keys', async () => {
    for (const key of ['ai_model_routing', 'ai_conversation_profile']) {
      expect((await call('PUT', `/api/admin/management/runtime-config/${key}`, { value: { chain: [] } })).status).toBe(400);
      expect((await call('DELETE', `/api/admin/management/runtime-config/${key}`)).status).toBe(400);
    }
    expect(state.tables.app_runtime_config.some((r) => r.key === 'ai_model_routing')).toBe(false);
  });
});
