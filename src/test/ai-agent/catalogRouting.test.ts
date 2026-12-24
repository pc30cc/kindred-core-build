// @vitest-environment node
/**
 * The AI route resolver with the catalog (server/services/ai/routing.ts over
 * server/services/ai/catalog.ts, migration 307):
 *
 *   BYOK alone → platform chain (filtered) → legacy default_ai_provider.
 *
 * Proven: a workspace's own key is never followed by the platform's; the
 * chain keeps its order and skips a provider that is off or whose key cannot
 * be decrypted, a disabled, retired or unpriced model, and a dead or cooling
 * one (but health never empties the route); a JSON call skips a model that
 * cannot answer in JSON; the Super Admin's budget rides along; before 307,
 * without a routing, or with nothing usable, the legacy row answers; the
 * snapshot is dropped by cache scope 'ai'; and a read that failed once neither
 * replaces it nor is remembered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptPluginSecret, secretFingerprint } from '../../../server/lib/pluginCrypto';

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  missing307: false,
  failing: '',
  mode: 'ENFORCED' as 'ENFORCED' | 'METER_ONLY',
}));

function fakeClient() {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let page: [number, number] = [0, Infinity];
      const missing = state.missing307 && (table === 'ai_platform_providers' || table === 'ai_model_health');
      const run = () => missing
        ? { data: null, error: { code: '42P01', message: `relation "public.${table}" does not exist` } }
        : state.failing === table
        ? { data: null, error: { message: 'connection timeout' } }
        : { data: structuredClone((state.tables[table] ?? []).filter((r) => filters.every((f) => f(r))).slice(...page)), error: null };
      const b: Record<string, unknown> = {
        select: () => b,
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
        is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; },
        order: () => b,
        limit: () => b,
        range: (from: number, to: number) => { page = [from, to + 1]; return b; },
        maybeSingle: async () => { const o = run(); return { data: o.data?.[0] ?? null, error: o.error }; },
        single: async () => { const o = run(); return { data: o.data?.[0] ?? null, error: o.error }; },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
      };
      return b;
    },
  };
}

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient() }));
vi.mock('../../../server/services/ai-billing/mode.js', () => ({
  getBillingMode: async () => state.mode,
  resetBillingModeCache: () => undefined,
}));

const MASTER = 'c'.repeat(64);
const config = { supabaseUrl: 'x', supabaseServiceRoleKey: 'k', pluginSecretsMasterKey: MASTER } as never;
const WS = '11111111-1111-4111-8111-111111111111';

const { resolveAIRoute, resolveAIConfig, entriesForNeeds, routeFailoverOf, routeEntriesOf } = await import('../../../server/services/ai/routing');
const { resetCatalogSnapshot } = await import('../../../server/services/ai/catalog');
const { invalidateLocal } = await import('../../../server/lib/cacheBus');

function provider(id: string, key: string | null, enabled = true, master = MASTER): Row {
  const env = key ? encryptPluginSecret(key, master) : null;
  return {
    provider: id, enabled,
    api_key_enc: env ? { algorithm: env.algorithm, key_version: 1, nonce: env.nonce, ciphertext: env.ciphertext, auth_tag: env.auth_tag } : null,
    api_key_fingerprint: key ? secretFingerprint(key) : null, base_url: null, org_id: null, options: {},
  };
}
function model(p: string, id: string, extra: Row = {}): Row {
  return { provider: p, model_key: id, display_name: null, is_active: true, lifecycle: 'active', selectable: true, workspace_selectable: false, capabilities: {}, source: 'manual', provider_seen_at: null, ...extra };
}
function card(p: string, id: string): Row {
  return {
    id: `card-${p}-${id}`, provider: p, model_key: id, currency: 'USD', version: 1, effective_from: '2026-12-16', effective_to: null,
    ai_rate_card_components: [
      { component_type: 'INPUT_TOKENS', unit_amount: '0.1', per_units: '1000000' },
      { component_type: 'OUTPUT_TOKENS', unit_amount: '0.5', per_units: '1000000' },
    ],
  };
}
const chain = (...refs: Array<[string, string]>) => ({
  key: 'ai_model_routing',
  value: { version: 3, chain: refs.map(([provider, m]) => ({ provider, model: m })), embedding: null, failover: { max_attempts: 2, interactive_deadline_ms: 20000, background_deadline_ms: 60000 } },
});
const LEGACY = { key: 'default_ai_provider', value: { provider_name: 'openai', config: { api_key: 'sk-legacy', model: 'gpt-5.4-nano' } } };

beforeEach(() => {
  state.missing307 = false;
  state.failing = '';
  state.mode = 'ENFORCED';
  state.tables = {
    provider_configs: [],
    ai_platform_providers: [provider('openai', 'sk-openai'), provider('anthropic', 'sk-ant'), provider('gemini', 'g-key')],
    ai_models: [
      model('openai', 'gpt-6-luna'), model('anthropic', 'claude-x'), model('openai', 'gpt-5.4-nano'), model('gemini', 'gemini-y'),
    ],
    ai_rate_cards: [card('openai', 'gpt-6-luna'), card('anthropic', 'claude-x'), card('openai', 'gpt-5.4-nano'), card('gemini', 'gemini-y')],
    ai_model_health: [],
    app_runtime_config: [LEGACY, chain(['openai', 'gpt-6-luna'], ['anthropic', 'claude-x'], ['openai', 'gpt-5.4-nano'])],
  };
  resetCatalogSnapshot();
});

const models = (route: { entries: Array<{ provider: string; model: string }> } | null) => route?.entries.map((e) => `${e.provider}/${e.model}`);

describe('resolveAIRoute with the catalog', () => {
  it('takes the platform chain in order, each entry with its own decrypted key and the budget', async () => {
    const route = await resolveAIRoute(config, WS);
    expect(route?.source).toBe('platform_chain');
    expect(models(route)).toEqual(['openai/gpt-6-luna', 'anthropic/claude-x', 'openai/gpt-5.4-nano']);
    expect(route?.entries.map((e) => e.apiKey)).toEqual(['sk-openai', 'sk-ant', 'sk-openai']);
    expect(route?.entries.every((e) => e.endpointScope === 'platform')).toBe(true);
    const head = await resolveAIConfig(config, WS);
    expect(routeFailoverOf(head!)).toEqual({ max_attempts: 2, interactive_deadline_ms: 20000, background_deadline_ms: 60000 });
    // The route never travels: the head serializes without it.
    expect(JSON.stringify(head)).not.toContain('sk-ant');
  });

  it('a workspace key (BYOK) is alone: never followed by the platform chain', async () => {
    state.tables.provider_configs = [{ workspace_id: WS, provider_type: 'ai', is_active: true, provider_name: 'openai', config: { api_key: 'sk-ws', model: 'gpt-x' } }];
    const route = await resolveAIRoute(config, WS);
    expect(route?.source).toBe('workspace_byok');
    expect(models(route)).toEqual(['openai/gpt-x']);
  });

  it('skips a provider that is off, a key it cannot decrypt, and disabled, retired or unpriced models', async () => {
    state.tables.ai_platform_providers = [
      provider('openai', 'sk-openai'), provider('anthropic', 'sk-ant', false), provider('gemini', 'g-key', true, 'd'.repeat(64)),
    ];
    state.tables.app_runtime_config = [LEGACY, chain(['anthropic', 'claude-x'], ['gemini', 'gemini-y'], ['openai', 'gpt-6-luna'], ['openai', 'gpt-5.4-nano'])];
    expect(models(await resolveAIRoute(config, WS))).toEqual(['openai/gpt-6-luna', 'openai/gpt-5.4-nano']);

    state.tables.ai_models.find((m) => m.model_key === 'gpt-6-luna')!.selectable = false;
    state.tables.ai_models.find((m) => m.model_key === 'gpt-5.4-nano')!.lifecycle = 'retired';
    resetCatalogSnapshot();
    // Nothing usable left: the legacy row answers.
    const route = await resolveAIRoute(config, WS);
    expect(route?.source).toBe('legacy_default');
    expect(models(route)).toEqual(['openai/gpt-5.4-nano']);
  });

  it('no price, no route under ENFORCED; METER_ONLY keeps an unpriced model', async () => {
    state.tables.ai_rate_cards = state.tables.ai_rate_cards.filter((c) => c.model_key !== 'claude-x');
    expect(models(await resolveAIRoute(config, WS))).toEqual(['openai/gpt-6-luna', 'openai/gpt-5.4-nano']);
    state.mode = 'METER_ONLY';
    resetCatalogSnapshot();
    expect(models(await resolveAIRoute(config, WS))).toEqual(['openai/gpt-6-luna', 'anthropic/claude-x', 'openai/gpt-5.4-nano']);
  });

  it('skips dead and cooling models (persisted), but never empties the route', async () => {
    const soon = new Date(Date.now() + 60_000).toISOString();
    const later = new Date(Date.now() + 6 * 3600_000).toISOString();
    state.tables.ai_model_health = [
      { provider: 'openai', model_key: 'gpt-6-luna', state: 'dead', cooldown_until: later },
      { provider: 'anthropic', model_key: '*', state: 'cooling', cooldown_until: soon },
      { provider: 'openai', model_key: 'gpt-5.4-nano', state: 'cooling', cooldown_until: new Date(Date.now() - 1000).toISOString() },
    ];
    expect(models(await resolveAIRoute(config, WS))).toEqual(['openai/gpt-5.4-nano']);

    state.tables.ai_model_health.push({ provider: 'openai', model_key: 'gpt-5.4-nano', state: 'dead', cooldown_until: later });
    state.tables.ai_model_health.splice(2, 1);
    resetCatalogSnapshot();
    // Everything marked: the one whose mark ends first is still tried.
    expect(models(await resolveAIRoute(config, WS))).toEqual(['anthropic/claude-x']);
  });

  it('a JSON-mode call skips a model that cannot answer in JSON (Anthropic)', async () => {
    expect(models(await resolveAIRoute(config, WS, { json: true }))).toEqual(['openai/gpt-6-luna', 'openai/gpt-5.4-nano']);
    const head = await resolveAIConfig(config, WS);
    expect(entriesForNeeds(head!, routeEntriesOf(head!), { json: true }).map((e) => e.model)).toEqual(['gpt-6-luna', 'gpt-5.4-nano']);
    expect(entriesForNeeds(head!, routeEntriesOf(head!), {}).map((e) => e.model)).toEqual(['gpt-6-luna', 'claude-x', 'gpt-5.4-nano']);
  });

  it('falls back to the legacy row before 307 and without a routing', async () => {
    state.missing307 = true;
    expect((await resolveAIRoute(config, WS))?.source).toBe('legacy_default');
    state.missing307 = false;
    state.tables.app_runtime_config = [LEGACY];
    resetCatalogSnapshot();
    expect((await resolveAIRoute(config, WS))?.source).toBe('legacy_default');
  });

  it('the snapshot is dropped by cache scope "ai"', async () => {
    expect(models(await resolveAIRoute(config, WS))?.[0]).toBe('openai/gpt-6-luna');
    state.tables.app_runtime_config = [LEGACY, chain(['openai', 'gpt-5.4-nano'])];
    expect(models(await resolveAIRoute(config, WS))?.[0]).toBe('openai/gpt-6-luna'); // still cached
    invalidateLocal(['ai']);
    expect(models(await resolveAIRoute(config, WS))).toEqual(['openai/gpt-5.4-nano']);
  });
});

describe('a catalog read that fails', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-20T10:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); });
  const later = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);
  const source = async () => (await resolveAIRoute(config, WS))?.source;

  it.each(['ai_model_health', 'ai_platform_providers', 'app_runtime_config'])('(%s) leaves what was read before in use, and is read again soon', async (table) => {
    expect(await source()).toBe('platform_chain');
    later(16);
    state.failing = table;
    const route = await resolveAIRoute(config, WS);
    expect([route?.source, models(route)]).toEqual(['platform_chain', ['openai/gpt-6-luna', 'anthropic/claude-x', 'openai/gpt-5.4-nano']]);
    // Healthy again: within seconds the catalog is what the database says.
    state.failing = '';
    state.tables.ai_models.find((m) => m.model_key === 'gpt-6-luna')!.selectable = false;
    later(3);
    expect(models(await resolveAIRoute(config, WS))).toEqual(['anthropic/claude-x', 'openai/gpt-5.4-nano']);
  });

  it('with nothing read before, the legacy row answers for seconds only', async () => {
    state.failing = 'ai_model_health';
    expect(await source()).toBe('legacy_default');
    state.failing = '';
    later(3);
    expect(await source()).toBe('platform_chain');
  });

  it('after a change in Super Admin the old catalog does not come back', async () => {
    expect(await source()).toBe('platform_chain');
    invalidateLocal(['ai']);
    state.failing = 'ai_model_health';
    expect(await source()).toBe('legacy_default');
  });
});
