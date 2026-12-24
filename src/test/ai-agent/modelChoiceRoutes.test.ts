// @vitest-environment node
/**
 * GET/PUT /api/ai-agent/model-choice (server/routes/ai-agent/modelChoice.ts)
 * and the playground's model override (server/services/ai/playgroundModel.ts,
 * POST /api/ai-agent/playground/test), over the real catalog, choice store
 * and resolver with a fake database.
 *
 * Proven: both routes sit behind requireModule('ai_assistant'); a member
 * reads, only the owner or an admin writes (403 owner_or_admin_required);
 * without the plan key the PUT is 403 plan_upgrade_required and the GET is a
 * locked card naming no model, even with a saved choice; a model not on
 * offer is 400 model_not_available; the options are the offered models,
 * cheapest first, with the cost per conversation in the account's currency
 * and the conversations of the monthly credit; a save is audited and
 * publishes 'ai'; a saved choice survives the plan losing the key and is
 * shown as not in use when the model stops being offered; before 308 the
 * PUT is 409. The playground override is the head model or (with the key) an
 * offered model, run on its own provider's key; anything else is 400.
 *
 * The prices use the profile in use (shared/ai/conversationCost.ts
 * profileInUse; owner, 2026-12-17): the assumed 5,500 / 900 tokens, and the
 * stored measurement only once the Super Admin's switch is on and its sample
 * meets PROFILE_MIN_SAMPLE; `estimateAssumed` is false only then.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import express from 'express';
import request from 'supertest';
import { encryptPluginSecret, secretFingerprint } from '../../../server/lib/pluginCrypto';

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  missing308: false,
  planAllows: true,
  member: { userId: 'u-owner', role: 'owner' as string | null, isAdmin: false },
  currency: 'IRR',
  walletRate: null as number | null,
  credit: 1_300_000,
  published: [] as string[][],
  playgroundInput: null as Row | null,
  failModels: false,
}));

function fakeClient() {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let page: [number, number] = [0, Infinity];
      const missing = state.missing308 && table === 'workspace_ai_model_choice';
      const broken = state.failModels && table === 'ai_models';
      const rows = () => (state.tables[table] ??= []);
      const run = () => broken
        ? { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }
        : missing
        ? { data: null, error: { code: '42P01', message: `relation "public.${table}" does not exist` } }
        : { data: structuredClone(rows().filter((r) => filters.every((f) => f(r))).slice(...page)), error: null };
      const b: Record<string, unknown> = {
        select: () => b,
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
        is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; },
        in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return b; },
        order: () => b,
        limit: () => b,
        range: (from: number, to: number) => { page = [from, to + 1]; return b; },
        maybeSingle: async () => { const o = run(); return { data: o.data?.[0] ?? null, error: o.error }; },
        single: async () => { const o = run(); return { data: o.data?.[0] ?? null, error: o.error }; },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
        insert: async (row: Row | Row[]) => { rows().push(...(Array.isArray(row) ? row : [row])); return { data: null, error: null }; },
        upsert: async (row: Row) => {
          if (missing) return run();
          const i = rows().findIndex((r) => r.workspace_id === row.workspace_id);
          if (i >= 0) rows()[i] = { ...rows()[i], ...row }; else rows().push(row);
          return { data: null, error: null };
        },
        delete: () => {
          const d: Record<string, unknown> = {
            eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return d; },
            then: (res: (v: unknown) => unknown) => {
              state.tables[table] = rows().filter((r) => !filters.every((f) => f(r)));
              return Promise.resolve({ data: null, error: null }).then(res);
            },
          };
          return d;
        },
      };
      return b;
    },
    rpc: async (name: string) => (name === 'billing_plan_ai_allowance' ? { data: state.credit, error: null } : { data: null, error: null }),
  };
}

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient(), getSupabaseClient: () => null }));
vi.mock('../../../server/services/ai-billing/mode.js', () => ({
  getBillingMode: async () => 'ENFORCED',
  resetBillingModeCache: () => undefined,
}));
vi.mock('../../../server/middleware/featureGating.js', () => ({
  requireModule: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  checkEntitlementFromDB: async (_u: string, _k: string, _ws: string, feature: string) =>
    feature === 'ai_model_choice' && state.planAllows
      ? { allowed: true, plan: 'business-ai', reason: 'ok' }
      : { allowed: false, plan: 'business', reason: 'feature_not_in_plan' },
}));
vi.mock('../../../server/routes/ai-agent/shared.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/routes/ai-agent/shared.js')>()),
  authorizeMember: async () => ({ ...state.member }),
}));
vi.mock('../../../server/services/billing/account/index.js', () => ({
  accountCurrency: async () => state.currency,
  currentPlanView: async () => ({ plan_id: 'plan-business-ai' }),
}));
vi.mock('../../../server/services/billing/account/aiPacks.js', () => ({ aiWalletRate: async () => state.walletRate }));
vi.mock('../../../server/services/ai-billing/rates.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-billing/rates.js')>()),
  resolveFx: async () => ({ rate: '1000000' }),
}));
vi.mock('../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformEdition: async () => (state.currency === 'IRR' ? 'iran' : 'international'),
}));
vi.mock('../../../server/lib/cacheBus.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/cacheBus.js')>()),
  publishCacheInvalidation: (scopes: string[]) => { state.published.push([...scopes]); },
}));
vi.mock('../../../server/services/ai-agent/playground.js', () => ({
  runPlayground: async (_c: unknown, input: Row) => {
    state.playgroundInput = input;
    const cfg = input.modelConfig as { provider: string; model: string; apiKey: string } | undefined;
    return {
      action: 'blocked', provider: cfg?.provider ?? 'openai', model: cfg?.model ?? 'gpt-5.4-nano',
      debug: { error: 'All AI models failed: openai/gpt-5.4-nano (model_unavailable)' },
    };
  },
}));

const MASTER = 'c'.repeat(64);
const config = { supabaseUrl: 'x', supabaseServiceRoleKey: 'k', pluginSecretsMasterKey: MASTER } as never;
const WS = '11111111-1111-4111-8111-111111111111';

const { modelChoiceRouter } = await import('../../../server/routes/ai-agent/modelChoice');
const { internalQaRouter } = await import('../../../server/routes/ai-agent/internalQa');
const { resetCatalogSnapshot } = await import('../../../server/services/ai/catalog');
const { resetWorkspaceChoiceCache } = await import('../../../server/services/ai/workspaceModelChoice');
const { resetRateCache } = await import('../../../server/services/ai-billing/rates');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = config; next(); });
app.use('/api/ai-agent', modelChoiceRouter);
app.use('/api/ai-agent', internalQaRouter);

function provider(id: string, key: string): Row {
  const env = encryptPluginSecret(key, MASTER);
  return {
    provider: id, enabled: true,
    api_key_enc: { algorithm: env.algorithm, key_version: 1, nonce: env.nonce, ciphertext: env.ciphertext, auth_tag: env.auth_tag },
    api_key_fingerprint: secretFingerprint(key), base_url: null, org_id: null, options: {},
  };
}
function model(p: string, id: string, extra: Row = {}): Row {
  return { provider: p, model_key: id, display_name: null, is_active: true, lifecycle: 'active', selectable: true, workspace_selectable: true, capabilities: {}, source: 'manual', provider_seen_at: null, ...extra };
}
function card(p: string, id: string, input: string, output: string): Row {
  return {
    id: `card-${p}-${id}`, provider: p, model_key: id, currency: 'USD', version: 1, effective_from: '2026-12-16', effective_to: null,
    ai_rate_card_components: [
      { component_type: 'INPUT_TOKENS', unit_amount: input, per_units: '1000000' },
      { component_type: 'OUTPUT_TOKENS', unit_amount: output, per_units: '1000000' },
    ],
  };
}

beforeEach(() => {
  state.missing308 = false;
  state.planAllows = true;
  state.member = { userId: 'u-owner', role: 'owner', isAdmin: false };
  state.currency = 'IRR';
  state.walletRate = null;
  state.credit = 1_300_000;
  state.published = [];
  state.playgroundInput = null;
  state.failModels = false;
  resetRateCache();
  state.tables = {
    provider_configs: [],
    ai_platform_providers: [provider('openai', 'sk-openai'), provider('gemini', 'g-key')],
    ai_models: [
      model('gemini', 'gemini-pro', { display_name: 'Gemini Pro' }),
      model('openai', 'gpt-6-luna', { display_name: 'GPT-6 Luna' }),
      model('openai', 'gpt-5.4-nano', { workspace_selectable: false }),
      model('openai', 'gpt-unpriced'),
    ],
    ai_rate_cards: [
      card('gemini', 'gemini-pro', '1.0', '5.0'),
      card('openai', 'gpt-6-luna', '0.1', '0.5'),
      card('openai', 'gpt-5.4-nano', '0.2', '1.25'),
    ],
    ai_model_health: [],
    ai_sell_policies: [{ scope: 'GLOBAL', effective_to: null, multiplier: '4' }],
    app_runtime_config: [{
      key: 'ai_model_routing',
      value: { version: 1, chain: [{ provider: 'openai', model: 'gpt-5.4-nano' }], embedding: null, failover: { max_attempts: 3, interactive_deadline_ms: 40000, background_deadline_ms: 90000 } },
    }],
    workspace_ai_model_choice: [],
    audit_logs: [],
  };
  resetCatalogSnapshot();
  resetWorkspaceChoiceCache();
});

const get = () => request(app).get(`/api/ai-agent/model-choice?workspaceId=${WS}`);
const put = (choice: unknown) => request(app).put('/api/ai-agent/model-choice').send({ workspaceId: WS, choice });

describe('the routes are an ai_assistant module surface', () => {
  it('both GET and PUT go through requireModule(\'ai_assistant\')', () => {
    const src = readFileSync('server/routes/ai-agent/modelChoice.ts', 'utf8');
    expect(src).toMatch(/modelChoiceRouter\.get\(\s*'\/model-choice'\s*,\s*requireModule\('ai_assistant'\)/);
    expect(src).toMatch(/modelChoiceRouter\.put\(\s*'\/model-choice'\s*,\s*requireModule\('ai_assistant'\)/);
    expect(readFileSync('server/routes/ai-agent/index.ts', 'utf8')).toContain('aiAgentRouter.use(modelChoiceRouter)');
  });
});

describe('GET /model-choice', () => {
  it('with the key: the offered models, cheapest first, priced in the account currency (IRR → Toman on the panel)', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.access).toBe('edit');
    expect(res.body.currency).toBe('IRR');
    // The assumed profile: 5500 in × 0.1 + 900 out × 0.5 per 1M = 0.001 USD × 1,000,000 × 4 = 4000 IRR;
    // 1,300,000 / 4000 = 325. Gemini: 5500 × 1.0 + 900 × 5.0 per 1M = 0.01 USD → 40000 IRR; 32.5 → 32.
    expect(res.body.options).toEqual([
      { provider: 'openai', model: 'gpt-6-luna', displayName: 'GPT-6 Luna', costPerConversation: 4000, conversationsWithCredit: 325 },
      { provider: 'gemini', model: 'gemini-pro', displayName: 'Gemini Pro', costPerConversation: 40000, conversationsWithCredit: 32 },
    ]);
    expect(res.body.choice).toBeNull();
    expect(res.body.monthlyCreditIrr).toBe(1_300_000);
    expect(res.body.estimateAssumed).toBe(true);
  });

  it('an international account sees USD, never Rial', async () => {
    state.currency = 'USD';
    state.walletRate = 1_000_000;
    const res = await get();
    expect(res.body.currency).toBe('USD');
    // 4000 IRR at 1,000,000 IRR a dollar.
    expect(res.body.options[0].costPerConversation).toBeCloseTo(0.004, 6);
  });

  it('a member sees the card read-only', async () => {
    state.member = { userId: 'u-agent', role: 'agent', isAdmin: false };
    const res = await get();
    expect(res.body.access).toBe('view');
    expect(res.body.options).toHaveLength(2);
  });

  it('without the key: locked, and no model name anywhere, even with a saved choice', async () => {
    state.tables.workspace_ai_model_choice = [{ workspace_id: WS, provider: 'gemini', model_key: 'gemini-pro', chosen_by: 'u', chosen_at: 'x' }];
    state.planAllows = false;
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ access: 'locked', options: [], choice: null, monthlyCreditIrr: null });
    expect(JSON.stringify(res.body)).not.toMatch(/gemini|gpt|luna/i);
  });
});

describe('PUT /model-choice', () => {
  it('the owner saves an offered model: stored, audited, published as ai', async () => {
    const res = await put({ provider: 'gemini', model: 'gemini-pro' });
    expect(res.status).toBe(200);
    expect(res.body.choice).toEqual({ provider: 'gemini', model: 'gemini-pro', displayName: 'Gemini Pro', inUse: true });
    expect(state.tables.workspace_ai_model_choice).toEqual([expect.objectContaining({ workspace_id: WS, provider: 'gemini', model_key: 'gemini-pro', chosen_by: 'u-owner' })]);
    expect(state.tables.audit_logs).toEqual([expect.objectContaining({
      workspace_id: WS, user_id: 'u-owner', action: 'ai.model_choice.update',
      new_value: { provider: 'gemini', model: 'gemini-pro' }, old_value: null,
    })]);
    expect(state.published).toContainEqual(['ai']);
  });

  it('an admin may save; null goes back to the platform default', async () => {
    state.member = { userId: 'u-admin', role: 'admin', isAdmin: false };
    await put({ provider: 'openai', model: 'gpt-6-luna' });
    const res = await put(null);
    expect(res.status).toBe(200);
    expect(res.body.choice).toBeNull();
    expect(state.tables.workspace_ai_model_choice).toHaveLength(0);
    expect(state.tables.audit_logs.at(-1)).toMatchObject({ new_value: { platform_default: true } });
  });

  it.each(['agent', 'staff', null])('a %s member is refused with 403 owner_or_admin_required', async (role) => {
    state.member = { userId: 'u-x', role, isAdmin: false };
    const res = await put({ provider: 'gemini', model: 'gemini-pro' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('owner_or_admin_required');
    expect(state.tables.workspace_ai_model_choice).toHaveLength(0);
  });

  it('without the plan key: 403 plan_upgrade_required, nothing written', async () => {
    state.planAllows = false;
    const res = await put({ provider: 'gemini', model: 'gemini-pro' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('plan_upgrade_required');
    expect(state.tables.workspace_ai_model_choice).toHaveLength(0);
    expect(state.published).toEqual([]);
  });

  it.each([
    ['not offered to workspaces', 'openai', 'gpt-5.4-nano'],
    ['without a price', 'openai', 'gpt-unpriced'],
    ['unknown', 'openai', 'gpt-404'],
    ['on a provider that is not configured', 'anthropic', 'claude-x'],
  ])('a model %s is 400 model_not_available', async (_label, p, m) => {
    const res = await put({ provider: p, model: m });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('model_not_available');
    expect(state.tables.workspace_ai_model_choice).toHaveLength(0);
  });

  it('refuses a malformed body', async () => {
    expect((await put({ provider: 'Open AI', model: 'x' })).status).toBe(400);
    expect((await request(app).put('/api/ai-agent/model-choice').send({ workspaceId: WS, choice: null, extra: 1 })).status).toBe(400);
  });

  it('before 308 the PUT is 409 migration_required', async () => {
    state.missing308 = true;
    const res = await put({ provider: 'gemini', model: 'gemini-pro' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('migration_required');
  });

  it('a saved choice is kept when the plan drops the key, and when the model stops being offered it reads not in use', async () => {
    await put({ provider: 'gemini', model: 'gemini-pro' });
    state.planAllows = false;
    expect((await get()).body.access).toBe('locked');
    expect(state.tables.workspace_ai_model_choice).toHaveLength(1);
    state.planAllows = true;
    state.tables.ai_models.find((m) => m.model_key === 'gemini-pro')!.workspace_selectable = false;
    resetCatalogSnapshot();
    const res = await get();
    expect(res.body.choice).toEqual({ provider: 'gemini', model: 'gemini-pro', displayName: 'Gemini Pro', inUse: false });
    expect(res.body.options.map((o: Row) => o.model)).toEqual(['gpt-6-luna']);
  });
});

const LONG_ID = `vendor/${'x'.repeat(130)}-instruct`; // 147 characters, valid in the catalog

describe('review round 2', () => {
  it('a model id up to the catalog\'s 160 characters can be chosen and tested', async () => {
    expect(LONG_ID.length).toBeGreaterThan(128);
    state.tables.ai_models.push(model('openai', LONG_ID, { display_name: 'Long' }));
    state.tables.ai_rate_cards.push(card('openai', LONG_ID, '0.1', '0.5'));
    const res = await put({ provider: 'openai', model: LONG_ID });
    expect(res.status).toBe(200);
    expect(res.body.choice).toMatchObject({ model: LONG_ID, inUse: true });
    const play = await request(app).post('/api/ai-agent/playground/test')
      .send({ workspaceId: WS, question: 'hi', modelOverride: LONG_ID, modelProvider: 'openai' });
    expect(play.status).toBe(200);
    expect(state.playgroundInput?.modelConfig).toMatchObject({ model: LONG_ID });
    // Past 160, or not a catalog id: refused as before.
    expect((await put({ provider: 'openai', model: 'x'.repeat(161) })).status).toBe(400);
    expect((await put({ provider: 'openai', model: 'a//b' })).status).toBe(400);
  });

  it('prices with the workspace\'s own sell multiplier, as its billing charges (GLOBAL otherwise)', async () => {
    state.tables.ai_sell_policies.push({ id: 'ws-policy', scope: 'WORKSPACE', workspace_id: WS, effective_to: null, multiplier: '2', overage_policy: 'BLOCK' });
    const res = await get();
    // 0.001 USD × 1,000,000 × 2 = 2000 IRR; 1,300,000 / 2000 = 650.
    expect(res.body.options[0]).toMatchObject({ model: 'gpt-6-luna', costPerConversation: 2000, conversationsWithCredit: 650 });
  });

  it('while the catalog cannot be read: the choice is unknown (not stale), and nothing is saved or cleared', async () => {
    state.tables.workspace_ai_model_choice = [{ workspace_id: WS, provider: 'gemini', model_key: 'gemini-pro', chosen_by: 'u', chosen_at: 'x' }];
    state.failModels = true;
    resetCatalogSnapshot();
    const view = await get();
    expect(view.status).toBe(200);
    expect(view.body.catalogOk).toBe(false);
    expect(view.body.choice).toMatchObject({ provider: 'gemini', model: 'gemini-pro', inUse: null });
    expect(view.body.options).toEqual([]);
    const clear = await put(null);
    expect(clear.status).toBe(503);
    expect(clear.body.error).toBe('catalog_unavailable');
    expect(state.tables.workspace_ai_model_choice).toHaveLength(1);
    const pick = await put({ provider: 'openai', model: 'gpt-6-luna' });
    expect(pick.status).toBe(503);
    expect(state.tables.workspace_ai_model_choice[0].model_key).toBe('gemini-pro');
  });

  it('with nothing stored, "platform default" still answers while the catalog is down (nothing to delete)', async () => {
    state.failModels = true;
    resetCatalogSnapshot();
    const res = await put(null);
    expect(res.status).toBe(200);
    expect(res.body.catalogOk).toBe(false);
  });
});

/**
 * A measured profile stored by the Super Admin (6000 / 1000 tokens, 400
 * conversations from 12 workspaces, the largest 80), meeting the minimum
 * unless `over` says otherwise; a key set to undefined is left out (a row
 * saved before the minimum existed). Returns the stored value.
 */
function storeProfile(over: Row = {}): Row {
  const value: Row = {
    input_tokens: 6000, output_tokens: 1000, window_days: 30,
    measured_at: '2026-12-17T08:00:00.000Z', measured_by: 'u-super',
    sample_size: 400, workspaces: 12, largest_workspace_conversations: 80,
    use_for_public_prices: false,
    ...over,
  };
  for (const k of Object.keys(value)) if (value[k] === undefined) delete value[k];
  state.tables.app_runtime_config.push({ key: 'ai_conversation_profile', value });
  return value;
}

/** The card's luna and gemini prices (IRR) and conversations. */
const pricesOf = (body: { options: Row[] }) => body.options.map((o) => [o.model, o.costPerConversation, o.conversationsWithCredit]);

describe('the profile the card prices with (the profile in use)', () => {
  // Assumed 5500 / 900: luna 4000 IRR (325 of the credit), gemini 40000 (32).
  const ASSUMED = [['gpt-6-luna', 4000, 325], ['gemini-pro', 40000, 32]];
  // Measured 6000 / 1000: luna 0.0006 + 0.0005 = 0.0011 USD × 1,000,000 × 4 = 4400 IRR, 1,300,000 / 4400 = 295.5 → 295;
  // gemini 0.006 + 0.005 = 0.011 USD → 44000 IRR, 29.5 → 29.
  const MEASURED = [['gpt-6-luna', 4400, 295], ['gemini-pro', 44000, 29]];

  it('the switch off: the assumed profile and estimateAssumed, even with a qualifying measurement stored', async () => {
    storeProfile({ use_for_public_prices: false });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.estimateAssumed).toBe(true);
    expect(pricesOf(res.body)).toEqual(ASSUMED);
  });

  it('the switch on and a qualifying measurement: the measured profile, estimateAssumed false', async () => {
    storeProfile({ use_for_public_prices: true });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.estimateAssumed).toBe(false);
    expect(pricesOf(res.body)).toEqual(MEASURED);
  });

  it.each([
    ['299 conversations', { sample_size: 299, largest_workspace_conversations: 29 }],
    ['9 workspaces', { workspaces: 9 }],
    ['one workspace over a quarter of the sample', { largest_workspace_conversations: 101 }],
    ['an old row without the workspace counts', { workspaces: undefined, largest_workspace_conversations: undefined }],
    ['never measured', { measured_at: null }],
  ])('the switch on but %s: the assumed profile, estimateAssumed true', async (_label, over) => {
    storeProfile({ use_for_public_prices: true, ...over });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.estimateAssumed).toBe(true);
    expect(pricesOf(res.body)).toEqual(ASSUMED);
  });

  it('the switch is read on every view: turning it off moves the card back at once', async () => {
    const value = storeProfile({ use_for_public_prices: true });
    expect(pricesOf((await get()).body)).toEqual(MEASURED);
    value.use_for_public_prices = false;
    const off = await get();
    expect(off.body.estimateAssumed).toBe(true);
    expect(pricesOf(off.body)).toEqual(ASSUMED);
  });
});

describe('the playground model override', () => {
  const play = (body: Row) => request(app).post('/api/ai-agent/playground/test').send({ workspaceId: WS, question: 'hi', ...body });

  it('no override: the route as it is', async () => {
    const res = await play({});
    expect(res.status).toBe(200);
    expect(state.playgroundInput?.modelConfig).toBeUndefined();
  });

  it('the effective head model is always allowed (even without the plan key)', async () => {
    state.planAllows = false;
    const res = await play({ modelOverride: 'gpt-5.4-nano' });
    expect(res.status).toBe(200);
    expect(state.playgroundInput?.modelConfig).toMatchObject({ provider: 'openai', model: 'gpt-5.4-nano', apiKey: 'sk-openai' });
  });

  it('an offered model is allowed with the key, on its own provider\'s key', async () => {
    const res = await play({ modelOverride: 'gemini-pro', modelProvider: 'gemini' });
    expect(res.status).toBe(200);
    expect(state.playgroundInput?.modelConfig).toMatchObject({ provider: 'gemini', model: 'gemini-pro', apiKey: 'g-key' });
  });

  it('an offered model without the key is 400 model_not_available', async () => {
    state.planAllows = false;
    const res = await play({ modelOverride: 'gemini-pro', modelProvider: 'gemini' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('model_not_available');
    expect(state.playgroundInput).toBeNull();
  });

  it('without the plan key the answer names no model and carries no raw AI error', async () => {
    state.planAllows = false;
    const res = await play({});
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('provider');
    expect(res.body).not.toHaveProperty('model');
    expect(res.body.debug).toEqual({ error: 'ai_call_failed' });
    expect(JSON.stringify(res.body)).not.toMatch(/gpt|openai/i);
  });

  it('with the plan key, or for the Super Admin, the model is named', async () => {
    const withKey = await play({});
    expect(withKey.body).toMatchObject({ provider: 'openai', model: 'gpt-5.4-nano' });
    state.planAllows = false;
    state.member = { userId: 'u-super', role: null, isAdmin: true };
    const admin = await play({});
    expect(admin.body).toMatchObject({ provider: 'openai', model: 'gpt-5.4-nano' });
    expect(admin.body.debug.error).toContain('gpt-5.4-nano');
  });

  it.each([
    ['any string', { modelOverride: 'gpt-4o-mini' }],
    ['a model not offered to workspaces that is not the head', { modelOverride: 'gpt-unpriced', modelProvider: 'openai' }],
    ['the head model on another provider', { modelOverride: 'gpt-5.4-nano', modelProvider: 'gemini' }],
  ])('%s is 400 model_not_available', async (_label, body) => {
    const res = await play(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('model_not_available');
  });
});
