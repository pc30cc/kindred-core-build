// @vitest-environment node
/**
 * The workspace's own model in the route resolver (server/services/ai/routing.ts
 * resolveWorkspaceChoice over server/services/ai/workspaceModelChoice.ts,
 * migration 308, plan key ai_model_choice):
 *
 *   BYOK alone → workspace choice + platform chain without it → platform
 *   chain → legacy default_ai_provider.
 *
 * Proven: a valid choice is the head and the chain follows without it (on
 * each entry's own key, with the budget); a choice is ignored, never
 * deleted, when the plan does not have the key, when the model is no longer
 * offered to workspaces, disabled, retired, unpriced, on a provider that is
 * off, dead or cooling, or cannot serve a JSON call; BYOK still wins; before
 * 308 nothing changes; a workspace that never chose costs no plan read; the
 * choice is cached per workspace and dropped by cache scope 'ai'.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptPluginSecret, secretFingerprint } from '../../../server/lib/pluginCrypto';

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  missing308: false,
  planAllows: true,
  planReads: 0,
  choiceReads: 0,
}));

function fakeClient() {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let page: [number, number] = [0, Infinity];
      const missing = state.missing308 && table === 'workspace_ai_model_choice';
      const run = () => {
        if (table === 'workspace_ai_model_choice') state.choiceReads += 1;
        return missing
          ? { data: null, error: { code: '42P01', message: `relation "public.${table}" does not exist` } }
          : { data: structuredClone((state.tables[table] ?? []).filter((r) => filters.every((f) => f(r))).slice(...page)), error: null };
      };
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
  getBillingMode: async () => 'ENFORCED',
  resetBillingModeCache: () => undefined,
}));
vi.mock('../../../server/middleware/featureGating.js', () => ({
  checkEntitlementFromDB: async (_u: string, _k: string, _ws: string, feature: string) => {
    state.planReads += 1;
    return feature === 'ai_model_choice' && state.planAllows
      ? { allowed: true, plan: 'business-ai', reason: 'ok' }
      : { allowed: false, plan: 'business', reason: 'feature_not_in_plan' };
  },
}));

const MASTER = 'c'.repeat(64);
const config = { supabaseUrl: 'x', supabaseServiceRoleKey: 'k', pluginSecretsMasterKey: MASTER } as never;
const WS = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const { resolveAIRoute, resolveAIConfig, routeEntriesOf } = await import('../../../server/services/ai/routing');
const { healthIsShared } = await import('../../../server/services/ai/index');
const { resetCatalogSnapshot } = await import('../../../server/services/ai/catalog');
const { resetWorkspaceChoiceCache } = await import('../../../server/services/ai/workspaceModelChoice');
const { invalidateLocal } = await import('../../../server/lib/cacheBus');

function provider(id: string, key: string, enabled = true): Row {
  const env = encryptPluginSecret(key, MASTER);
  return {
    provider: id, enabled,
    api_key_enc: { algorithm: env.algorithm, key_version: 1, nonce: env.nonce, ciphertext: env.ciphertext, auth_tag: env.auth_tag },
    api_key_fingerprint: secretFingerprint(key), base_url: null, org_id: null, options: {},
  };
}
function model(p: string, id: string, extra: Row = {}): Row {
  return { provider: p, model_key: id, display_name: null, is_active: true, lifecycle: 'active', selectable: true, workspace_selectable: true, capabilities: {}, source: 'manual', provider_seen_at: null, ...extra };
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
const ROUTING = {
  key: 'ai_model_routing',
  value: {
    version: 3,
    chain: [{ provider: 'openai', model: 'gpt-6-luna' }, { provider: 'anthropic', model: 'claude-x' }, { provider: 'openai', model: 'gpt-5.4-nano' }],
    embedding: null,
    failover: { max_attempts: 2, interactive_deadline_ms: 20000, background_deadline_ms: 60000 },
  },
};
const LEGACY = { key: 'default_ai_provider', value: { provider_name: 'openai', config: { api_key: 'sk-legacy', model: 'gpt-5.4-nano' } } };

function choose(provider: string, model: string, ws = WS) {
  state.tables.workspace_ai_model_choice = [{ workspace_id: ws, provider, model_key: model, chosen_by: 'u1', chosen_at: '2026-12-16T10:00:00Z' }];
}

beforeEach(() => {
  state.missing308 = false;
  state.planAllows = true;
  state.planReads = 0;
  state.choiceReads = 0;
  state.tables = {
    provider_configs: [],
    ai_platform_providers: [provider('openai', 'sk-openai'), provider('anthropic', 'sk-ant'), provider('gemini', 'g-key')],
    ai_models: [
      model('openai', 'gpt-6-luna'), model('anthropic', 'claude-x'), model('openai', 'gpt-5.4-nano'),
      model('gemini', 'gemini-y'), model('openai', 'gpt-5.4'),
    ],
    ai_rate_cards: ['gpt-6-luna', 'gpt-5.4-nano', 'gpt-5.4'].map((m) => card('openai', m)).concat(card('anthropic', 'claude-x'), card('gemini', 'gemini-y')),
    ai_model_health: [],
    app_runtime_config: [LEGACY, ROUTING],
    workspace_ai_model_choice: [],
  };
  resetCatalogSnapshot();
  resetWorkspaceChoiceCache();
});

const models = (route: { entries: Array<{ provider: string; model: string }> } | null) => route?.entries.map((e) => `${e.provider}/${e.model}`);

describe('the workspace choice in the route', () => {
  it('puts a valid choice at the head, then the platform chain without it, each on its own key', async () => {
    choose('gemini', 'gemini-y');
    const route = await resolveAIRoute(config, WS);
    expect(route?.source).toBe('workspace_choice');
    expect(models(route)).toEqual(['gemini/gemini-y', 'openai/gpt-6-luna', 'anthropic/claude-x', 'openai/gpt-5.4-nano']);
    expect(route?.entries.map((e) => e.apiKey)).toEqual(['g-key', 'sk-openai', 'sk-ant', 'sk-openai']);
    expect(route?.failover).toEqual(ROUTING.value.failover);
    expect(route?.capabilities?.['gemini/gemini-y']).toMatchObject({ json: true });
  });

  it('a chain model chosen moves to the head and is not tried twice', async () => {
    choose('anthropic', 'claude-x');
    expect(models(await resolveAIRoute(config, WS))).toEqual(['anthropic/claude-x', 'openai/gpt-6-luna', 'openai/gpt-5.4-nano']);
  });

  it('another workspace without a choice keeps the platform chain', async () => {
    choose('gemini', 'gemini-y');
    const route = await resolveAIRoute(config, OTHER);
    expect(route?.source).toBe('platform_chain');
    expect(models(route)?.[0]).toBe('openai/gpt-6-luna');
  });

  it('a workspace that never chose costs no plan read', async () => {
    await resolveAIRoute(config, WS);
    expect(state.planReads).toBe(0);
  });

  it('is ignored, and kept, once the plan drops the key', async () => {
    choose('gemini', 'gemini-y');
    expect((await resolveAIRoute(config, WS))?.source).toBe('workspace_choice');
    state.planAllows = false;
    const route = await resolveAIRoute(config, WS);
    expect(route?.source).toBe('platform_chain');
    expect(models(route)).toEqual(['openai/gpt-6-luna', 'anthropic/claude-x', 'openai/gpt-5.4-nano']);
    expect(state.tables.workspace_ai_model_choice).toHaveLength(1);
    // The plan gets it back: the saved choice applies again.
    state.planAllows = true;
    expect((await resolveAIRoute(config, WS))?.source).toBe('workspace_choice');
  });

  it.each([
    ['no longer offered to workspaces', { workspace_selectable: false }],
    ['disabled by the Super Admin', { selectable: false }],
    ['inactive', { is_active: false }],
    ['retired', { lifecycle: 'retired' }],
  ])('is ignored when the model is %s', async (_label, patch) => {
    choose('gemini', 'gemini-y');
    Object.assign(state.tables.ai_models.find((m) => m.model_key === 'gemini-y')!, patch);
    const route = await resolveAIRoute(config, WS);
    expect(route?.source).toBe('platform_chain');
    expect(models(route)).not.toContain('gemini/gemini-y');
    expect(state.tables.workspace_ai_model_choice).toHaveLength(1);
  });

  it('is ignored when the model has no price (no price, no route)', async () => {
    choose('gemini', 'gemini-y');
    state.tables.ai_rate_cards = state.tables.ai_rate_cards.filter((c) => c.model_key !== 'gemini-y');
    expect((await resolveAIRoute(config, WS))?.source).toBe('platform_chain');
  });

  it('is ignored when its provider is off', async () => {
    choose('gemini', 'gemini-y');
    state.tables.ai_platform_providers.find((p) => p.provider === 'gemini')!.enabled = false;
    expect((await resolveAIRoute(config, WS))?.source).toBe('platform_chain');
  });

  it.each(['dead', 'cooling'])('is skipped while the model is %s', async (healthState) => {
    choose('gemini', 'gemini-y');
    state.tables.ai_model_health = [{
      provider: 'gemini', model_key: 'gemini-y', state: healthState, failure_class: 'model_unavailable',
      cooldown_until: new Date(Date.now() + 600_000).toISOString(), consecutive_failures: 3,
      last_error: null, last_failure_at: null, last_success_at: null, updated_at: null,
    }];
    expect((await resolveAIRoute(config, WS))?.source).toBe('platform_chain');
  });

  it('is skipped for a JSON call the model cannot answer', async () => {
    choose('anthropic', 'claude-x');
    state.tables.ai_models.find((m) => m.model_key === 'claude-x')!.capabilities = { json: false };
    expect((await resolveAIRoute(config, WS, { json: true }))?.source).toBe('platform_chain');
    expect((await resolveAIRoute(config, WS))?.source).toBe('workspace_choice');
  });

  it('without a platform chain the legacy default and its fallbacks follow the choice, under the legacy health rule', async () => {
    choose('gemini', 'gemini-y');
    state.tables.app_runtime_config = [{
      key: 'default_ai_provider',
      value: { provider_name: 'openai', config: { api_key: 'sk-legacy', model: 'gpt-5.4-nano', fallback_models: 'gpt-5.4, gpt-6-luna' } },
    }];
    const route = await resolveAIRoute(config, WS);
    expect(route?.source).toBe('workspace_choice');
    expect(models(route)).toEqual(['gemini/gemini-y', 'openai/gpt-5.4-nano', 'openai/gpt-5.4', 'openai/gpt-6-luna']);
    expect(route?.entries.slice(1).map((e) => e.apiKey)).toEqual(['sk-legacy', 'sk-legacy', 'sk-legacy']);
    expect(route?.entrySources).toEqual({
      'openai/gpt-5.4-nano': 'legacy_default', 'openai/gpt-5.4': 'legacy_default', 'openai/gpt-6-luna': 'legacy_default',
    });
    // The choice's own marks are shared (the platform's key); the legacy
    // entries follow the legacy rule: shared only where the platform's keys
    // can be decrypted.
    const head = await resolveAIConfig(config, WS);
    const [choice, legacy] = routeEntriesOf(head!);
    expect(healthIsShared(config, head!, choice)).toBe(true);
    expect(healthIsShared(config, head!, legacy)).toBe(true);
    const noMaster = { ...(config as object), pluginSecretsMasterKey: '' } as never;
    expect(healthIsShared(noMaster, head!, choice)).toBe(true);
    expect(healthIsShared(noMaster, head!, legacy)).toBe(false);
  });

  it('the legacy head equal to the choice is not tried twice; with no legacy row the choice stands alone', async () => {
    choose('openai', 'gpt-5.4');
    state.tables.app_runtime_config = [{ key: 'default_ai_provider', value: { provider_name: 'openai', config: { api_key: 'sk-legacy', model: 'gpt-5.4' } } }];
    expect(models(await resolveAIRoute(config, WS))).toEqual(['openai/gpt-5.4']);
    state.tables.app_runtime_config = [];
    resetCatalogSnapshot();
    const route = await resolveAIRoute(config, WS);
    expect(models(route)).toEqual(['openai/gpt-5.4']);
    expect(route?.entrySources).toBeUndefined();
  });

  it('a chain of exactly the chosen model gives the choice alone: no legacy tail', async () => {
    choose('openai', 'gpt-6-luna');
    state.tables.app_runtime_config = [
      { key: 'default_ai_provider', value: { provider_name: 'openai', config: { api_key: 'sk-legacy', model: 'gpt-5.4-nano', fallback_models: 'gpt-5.4' } } },
      { ...ROUTING, value: { ...ROUTING.value, chain: [{ provider: 'openai', model: 'gpt-6-luna' }] } },
    ];
    const route = await resolveAIRoute(config, WS);
    expect(models(route)).toEqual(['openai/gpt-6-luna']);
    expect(route?.entrySources).toBeUndefined();
  });

  it('a chain whose other entries are all unusable gives the choice alone: no legacy tail', async () => {
    choose('openai', 'gpt-6-luna');
    state.tables.app_runtime_config = [
      { key: 'default_ai_provider', value: { provider_name: 'openai', config: { api_key: 'sk-legacy', model: 'gpt-5.4-nano', fallback_models: 'gpt-5.4' } } },
      ROUTING,
    ];
    // claude-x disabled, gpt-5.4-nano unpriced: only the chosen model is usable in the chain.
    state.tables.ai_models.find((m) => m.model_key === 'claude-x')!.selectable = false;
    state.tables.ai_rate_cards = state.tables.ai_rate_cards.filter((c) => c.model_key !== 'gpt-5.4-nano');
    const route = await resolveAIRoute(config, WS);
    expect(models(route)).toEqual(['openai/gpt-6-luna']);
    expect(route?.entrySources).toBeUndefined();
  });

  it('with a usable platform chain no legacy entry is added', async () => {
    choose('gemini', 'gemini-y');
    expect((await resolveAIRoute(config, WS))?.entrySources).toBeUndefined();
  });

  it('BYOK still wins over a choice (the workspace pays its own provider)', async () => {
    choose('gemini', 'gemini-y');
    state.tables.provider_configs = [{ workspace_id: WS, provider_type: 'ai', is_active: true, provider_name: 'openai', config: { api_key: 'sk-ws', model: 'gpt-x' } }];
    const route = await resolveAIRoute(config, WS);
    expect(route?.source).toBe('workspace_byok');
    expect(models(route)).toEqual(['openai/gpt-x']);
  });

  it('before 308 nothing changes: the platform chain answers', async () => {
    state.missing308 = true;
    const route = await resolveAIRoute(config, WS);
    expect(route?.source).toBe('platform_chain');
  });

  it('caches the choice per workspace for 15 s, dropped at once by cache scope ai', async () => {
    choose('gemini', 'gemini-y');
    await resolveAIRoute(config, WS);
    await resolveAIRoute(config, WS);
    expect(state.choiceReads).toBe(1);
    choose('openai', 'gpt-5.4');
    expect(models(await resolveAIRoute(config, WS))?.[0]).toBe('gemini/gemini-y');
    invalidateLocal(['ai']);
    expect(models(await resolveAIRoute(config, WS))?.[0]).toBe('openai/gpt-5.4');
    expect(state.choiceReads).toBe(2);
  });
});
