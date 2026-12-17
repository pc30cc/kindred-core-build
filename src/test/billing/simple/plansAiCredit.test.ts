/**
 * The Human + AI cards' "Monthly AI credit" row (owner, 2026-12-02): GET
 * /api/plans carries `ai_credit` on every plan:
 *
 * - null when the plan's monthly AI credit (planAiAllowance) is 0;
 * - else { irr, usd, conversations } (shared/planLimits.ts aiCreditOf), usd
 *   at the rate the AI wallet charges with (billing_ai_wallet_rate('USD'),
 *   read once per request through aiWalletRate);
 * - a rate that cannot be read leaves usd null, and the plan list is still
 *   returned (200).
 *
 * The legacy hidden limit ai_credits_per_month is unchanged.
 *
 * Since PR 4 (2026-12-16; docs/design/2026-12-16-ai-models.md §2.10) the
 * conversations follow the effective platform default (the first chain
 * model that is enabled, priced and neither retired nor dead; a cooldown
 * does not move it): its rate card × FX × the GLOBAL sell multiplier × the
 * token profile in use. Since 2026-12-17 (owner: one basis for the website
 * and the billing page) that is so whatever the Super Admin's switch: the
 * profile in use is the assumed 5,500 / 900 tokens, or the saved measured
 * profile only while the switch is on AND its sample meets the minimum
 * (shared/ai/conversationCost.ts profileInUse, PROFILE_MIN_SAMPLE). Two
 * additive fields say what was used: cost_per_conversation_irr and model
 * ({ display_name } only, never a provider, host or key). Only a missing
 * input (no priced default model, no FX, no multiplier) gives the fixed
 * 7000 Rial basis with model null, and the plan list never fails for it.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';

type Row = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = Record<string, any>;

const h = vi.hoisted(() => ({
  /** What billing_ai_wallet_rate answers. */
  rate: 2_200_000 as unknown,
  rateError: null as null | { message: string },
  rateThrows: false,
  /** The plan list read fails. */
  listError: null as null | { code: string; message: string },
  list: [] as Array<Record<string, unknown>>,
  rpcs: [] as Array<{ name: string; args: unknown }>,
  /** app_runtime_config.ai_conversation_profile's value (null: none stored). */
  profile: null as Record<string, unknown> | null,
  /** The GLOBAL sell multiplier (null: none). */
  multiplier: '4' as string | null,
  /** The scopes the sell-policy reads asked for (the website reads GLOBAL only). */
  sellScopes: [] as unknown[],
  /** The open USD→IRR rate (null: none). */
  fx: '2221000' as string | null,
  /** The catalog snapshot the resolver reads. */
  snapshot: null as unknown,
  /** The legacy default_ai_provider value. */
  legacy: null as Record<string, unknown> | null,
}));

function client() {
  return {
    from(table: string) {
      let columns = '';
      const eqs: Record<string, unknown> = {};
      const b: Record<string, unknown> = {
        select: (cols?: string) => {
          columns = cols ?? '*';
          return b;
        },
        eq: (col: string, val: unknown) => {
          eqs[col] = val;
          return b;
        },
        is: () => b,
        order: () => b,
        maybeSingle: async () => {
          if (table === 'app_runtime_config' && eqs.key === 'ai_conversation_profile') {
            return { data: h.profile ? { value: h.profile } : null, error: null };
          }
          if (table === 'app_runtime_config' && eqs.key === 'default_ai_provider') {
            return { data: h.legacy ? { value: h.legacy } : null, error: null };
          }
          if (table === 'ai_sell_policies') {
            h.sellScopes.push(eqs.scope);
            // Only the GLOBAL policy exists here; any other scope would read nothing.
            if (eqs.scope !== 'GLOBAL') return { data: null, error: null };
            return { data: h.multiplier === null ? null : { multiplier: h.multiplier }, error: null };
          }
          return { data: null, error: null };
        },
        then: (resolve: (v: unknown) => void) => {
          if (h.listError) return resolve({ data: null, error: h.listError });
          const wanted = columns.split(',').map((c) => c.trim());
          const rows = h.list.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => wanted.includes(k))));
          return resolve({ data: rows, error: null });
        },
      };
      return b;
    },
    rpc: async (name: string, args: unknown) => {
      h.rpcs.push({ name, args });
      if (name !== 'billing_ai_wallet_rate') return { data: null, error: null };
      if (h.rateThrows) throw new Error('connection reset');
      if (h.rateError) return { data: null, error: h.rateError };
      return { data: h.rate, error: null };
    },
    auth: { getUser: async () => ({ data: { user: null }, error: new Error('no') }) },
  };
}

vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => client() }));
vi.mock('../../../../server/lib/serviceClient.js', () => ({ serviceClientFor: () => client() }));
vi.mock('../../../../server/services/auth/sessions.js', () => ({
  SESSION_COOKIE_NAME: 'gs_session',
  validateSessionToken: async () => null,
  verifyOriginForMutation: () => true,
}));
vi.mock('../../../../server/middleware/adminBypass.js', () => ({
  isGlobalAdmin: async () => false,
  logGateBypass: async () => {},
}));
vi.mock('../../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/platformRegion.js')>()),
  getPlatformEdition: async () => 'international',
  getPlatformEditionOrNull: async () => 'international',
}));
vi.mock('../../../../server/services/billing/signupPlan.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/billing/signupPlan.js')>()),
  signupTrialDays: async () => null,
}));
vi.mock('../../../../server/services/billing/entitlementChange.js', () => ({
  handlePlanDefinitionChanged: vi.fn(async () => ({ ok: true, backgrounded: false, skipped: true })),
  handleWorkspaceEntitlementChanged: vi.fn(async () => ({ ok: true })),
}));
vi.mock('../../../../server/middleware/featureGating.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/middleware/featureGating.js')>()),
  clearEntitlementCache: () => {},
}));

vi.mock('../../../../server/services/ai-billing/rates.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/ai-billing/rates.js')>()),
  resolveFx: async () => (h.fx === null ? null : { id: 'fx1', from_currency: 'USD', to_currency: 'IRR', rate: h.fx }),
}));
vi.mock('../../../../server/services/ai/catalog.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/ai/catalog.js')>()),
  getCatalogSnapshot: async () => h.snapshot,
  readOpenPrices: async () => (h.snapshot as { prices: Map<string, unknown> } | null)?.prices ?? new Map(),
}));

const { plansRouter } = await import('../../../../server/routes/plans.js');
const { resetConversationPricing } = await import('../../../../server/services/ai/conversationPricing.js');
const { modelKey } = await import('../../../../server/services/ai/catalog.js');

const app = express();
app.use((req, _res, next) => {
  (req as express.Request & { serverConfig: Record<string, unknown> }).serverConfig = {
    supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', corsOrigins: ['*'],
  };
  next();
});
app.use(cookieParser());
app.use(express.json());
app.use('/api/plans', plansRouter);
const server = http.createServer(app).listen(0);
afterAll(() => server.close());

function getPlans(): Promise<{ status: number; json: Body }> {
  const port = (server.address() as import('node:net').AddressInfo).port;
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/plans', method: 'GET', headers: { connection: 'close' } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode || 0, json: JSON.parse(data || '{}') }));
    });
    req.on('error', reject);
    req.end();
  });
}

const plan = (id: string, slug: string, group: string, aiAllowance: Row, limits: Row = {}): Row => ({
  id, name: slug, slug, prices: { USD: { monthly: 900 } }, entitlements: {}, limits, is_free: false, is_active: true,
  sort_order: 1, ai_allowance: aiAllowance, pricing_group: group, is_popular: false,
});
const LIST = [
  plan('p1', 'startup', 'human', {}),
  plan('p2', 'startup-ai', 'human_ai', { IRR: 4_500_000 }),
  plan('p3', 'pro-ai', 'human_ai', { IRR: 11_000_000 }),
  plan('p4', 'business', 'human_ai', { IRR: 33_000_000 }),
  plan('p5', 'zero', 'human', { IRR: 0 }),
  // A plan saved by older code: the credit only in the legacy limit.
  plan('p6', 'legacy', 'human_ai', {}, { ai_credits_per_month: 1_500_000 }),
];


// gpt-6-luna (0.10 / 0.50 USD per 1M) at FX 2221000 × the GLOBAL multiplier 4
// with the ASSUMED profile 5500 in / 900 out:
// (5500 × 0.10 + 900 × 0.50) / 1M = 0.001 USD × 2221000 × 4 = 8884 Rial.
/** The basis with no measured profile in use (the default): the model at the assumed profile. */
const ASSUMED = { cost_per_conversation_irr: 8884, model: { display_name: 'GPT-6 Luna' } };
/** The fixed fallback's additive fields (an input missing): 7000 Rial, no model. */
const FIXED = { cost_per_conversation_irr: 7000, model: null };

const creditsOf = (json: Body) => Object.fromEntries((json.plans as Row[]).map((p) => [p.slug, p.ai_credit]));

// ─── A fixture catalog: OpenAI on, two priced chat models in the chain ─────

/** A saved measurement that meets PROFILE_MIN_SAMPLE (300 conversations, 10 workspaces, none over 25%), switch on. */
const MEASURED = {
  input_tokens: 12_000, output_tokens: 900, window_days: 30, measured_at: '2026-12-16T10:00:00.000Z',
  measured_by: 'admin', sample_size: 420, workspaces: 12, largest_workspace_conversations: 60, use_for_public_prices: true,
};
const price = (input: string, output: string) => ({
  rateCardId: `card-${input}`, version: 1, currency: 'USD', effectiveFrom: null, input, output, cachedInput: null, embedding: null,
});
const model = (key: string, extra: Row = {}) => ({
  provider: 'openai', model_key: key, display_name: null, is_active: true, lifecycle: 'active', selectable: true,
  workspace_selectable: false, capabilities: {}, source: 'manual', provider_seen_at: null, ...extra,
});
function snapshot(opts: { chain?: string[]; models?: Row[]; prices?: Record<string, ReturnType<typeof price>>; health?: Row[]; providerEnabled?: boolean } = {}) {
  const models = opts.models ?? [model('gpt-6-luna'), model('gpt-5.4-nano')];
  const prices = opts.prices ?? { 'gpt-6-luna': price('0.10', '0.50'), 'gpt-5.4-nano': price('0.20', '1.25') };
  return {
    status: 'ok',
    providers: new Map([['openai', {
      provider: 'openai', enabled: opts.providerEnabled ?? true, apiKey: 'sk-fixture', keyState: 'ok', baseUrl: null, orgId: null, options: {},
    }]]),
    models: new Map(models.map((m): [string, Row] => [modelKey('openai', String(m.model_key)), m])),
    prices: new Map(Object.entries(prices).map(([k, v]): [string, ReturnType<typeof price>] => [modelKey('openai', k), v])),
    routing: {
      version: 1,
      chain: (opts.chain ?? ['gpt-6-luna', 'gpt-5.4-nano']).map((m) => ({ provider: 'openai', model: m })),
      embedding: null,
      failover: { max_attempts: 3, interactive_deadline_ms: 40_000, background_deadline_ms: 90_000 },
    },
    health: new Map((opts.health ?? []).map((r): [string, Row] => [modelKey('openai', String(r.model_key)), r])),
    loadedAt: Date.now(),
  };
}

beforeEach(() => {
  resetConversationPricing();
  // Switch off and nothing measured: the effective platform default at the assumed profile.
  h.profile = null;
  h.multiplier = '4';
  h.sellScopes.length = 0;
  h.fx = '2221000';
  h.snapshot = snapshot();
  h.legacy = null;
  h.rate = 2_200_000;
  h.rateError = null;
  h.rateThrows = false;
  h.listError = null;
  h.list = LIST.map((p) => ({ ...p }));
  h.rpcs.length = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('GET /api/plans: ai_credit', () => {
  it('each plan carries its monthly AI credit, in Rial, dollars and conversations; null without one', async () => {
    const res = await getPlans();
    expect(res.status).toBe(200);
    // At 8884 Rial: 4500000 / 8884 = 506.5 → 500; 11000000 / 8884 = 1238.2 → 1200;
    // 33000000 / 8884 = 3714.5 → 3700; 1500000 / 8884 = 168.8 → 150.
    expect(creditsOf(res.json)).toEqual({
      startup: null,
      'startup-ai': { irr: 4_500_000, usd: 2.05, conversations: 500, ...ASSUMED },
      'pro-ai': { irr: 11_000_000, usd: 5, conversations: 1200, ...ASSUMED },
      business: { irr: 33_000_000, usd: 15, conversations: 3700, ...ASSUMED },
      zero: null,
      legacy: { irr: 1_500_000, usd: 0.68, conversations: 150, ...ASSUMED },
    });
    for (const p of res.json.plans as Row[]) expect(p, String(p.slug)).toHaveProperty('ai_credit');
  });

  it('reads the AI wallet\'s USD rate once per request', async () => {
    await getPlans();
    expect(h.rpcs).toEqual([{ name: 'billing_ai_wallet_rate', args: { p_currency: 'USD' } }]);
  });

  it('the legacy hidden limit ai_credits_per_month is unchanged', async () => {
    const res = await getPlans();
    const bySlug = Object.fromEntries((res.json.plans as Row[]).map((p) => [p.slug, p.limits as Row]));
    expect(bySlug['startup-ai']).toEqual({ ai_credits_per_month: 4_500_000 });
    expect(bySlug.startup).toEqual({ ai_credits_per_month: 0 });
    expect(bySlug.legacy).toEqual({ ai_credits_per_month: 1_500_000 });
  });

  it('a rate that cannot be read: usd null, the rest kept, the list still 200', async () => {
    const cases: Array<[string, () => void]> = [
      ['error', () => { h.rateError = { message: 'function billing_ai_wallet_rate(text) does not exist' }; }],
      ['throws', () => { h.rateThrows = true; }],
      ['no rate', () => { h.rate = null; }],
      ['zero', () => { h.rate = 0; }],
      ['not a number', () => { h.rate = 'soon'; }],
    ];
    for (const [label, arrange] of cases) {
      h.rate = 2_200_000;
      h.rateError = null;
      h.rateThrows = false;
      arrange();
      const res = await getPlans();
      expect(res.status, label).toBe(200);
      expect(res.json.plans, label).toHaveLength(LIST.length);
      expect(creditsOf(res.json), label).toEqual({
        startup: null,
        'startup-ai': { irr: 4_500_000, usd: null, conversations: 500, ...ASSUMED },
        'pro-ai': { irr: 11_000_000, usd: null, conversations: 1200, ...ASSUMED },
        business: { irr: 33_000_000, usd: null, conversations: 3700, ...ASSUMED },
        zero: null,
        legacy: { irr: 1_500_000, usd: null, conversations: 150, ...ASSUMED },
      });
    }
  });

  it('a failed plan read is still a 500', async () => {
    h.listError = { code: '57014', message: 'canceling statement due to statement timeout' };
    expect(await getPlans()).toMatchObject({ status: 500, json: { error: 'Failed to load plans' } });
  });
});

describe('GET /api/plans: ai_credit follows the effective platform default', () => {
  // gpt-6-luna (0.10 / 0.50 USD per 1M) at FX 2221000 × 4 with the measured
  // profile 12000 in / 900 out: (0.0012 + 0.00045) × 2221000 × 4 = 14658.6 → 14659 Rial.
  const LUNA = { cost_per_conversation_irr: 14_659, model: { display_name: 'GPT-6 Luna' } };

  it('switch off and no profile: the chain head at the assumed 5,500 / 900 and the GLOBAL multiplier, with its display name (not the fixed basis)', async () => {
    let res = await getPlans();
    expect(res.status).toBe(200);
    expect(creditsOf(res.json)['pro-ai']).toEqual({ irr: 11_000_000, usd: 5, conversations: 1200, ...ASSUMED });
    expect(creditsOf(res.json)['pro-ai']).not.toMatchObject(FIXED);
    // Only the GLOBAL sell policy is read (the website has no workspace).
    expect(h.sellScopes.length).toBeGreaterThan(0);
    expect(new Set(h.sellScopes)).toEqual(new Set(['GLOBAL']));
    // The multiplier moves it: × 2 is 0.001 × 2221000 × 2 = 4442 Rial; 11000000 / 4442 = 2476.4 → 2500.
    resetConversationPricing();
    h.multiplier = '2';
    res = await getPlans();
    expect(creditsOf(res.json)['pro-ai']).toEqual({
      irr: 11_000_000, usd: 5, conversations: 2500, cost_per_conversation_irr: 4442, model: { display_name: 'GPT-6 Luna' },
    });
    // No provider, host or key anywhere in the public answer.
    const text = JSON.stringify(res.json);
    for (const secret of ['openai', 'sk-fixture', 'gpt-6-luna']) expect(text).not.toContain(secret);
  });

  it('switch on with a measured profile that meets the minimum: counted at the chain head\'s cost at that profile, with its display name only', async () => {
    h.profile = { ...MEASURED };
    const res = await getPlans();
    expect(res.status).toBe(200);
    expect(creditsOf(res.json)).toEqual({
      startup: null,
      // 4500000 / 14659 = 307 → 300; 11000000 / 14659 = 750.4 → 750; 33000000 / 14659 = 2251 → 2300.
      'startup-ai': { irr: 4_500_000, usd: 2.05, conversations: 300, ...LUNA },
      'pro-ai': { irr: 11_000_000, usd: 5, conversations: 750, ...LUNA },
      business: { irr: 33_000_000, usd: 15, conversations: 2300, ...LUNA },
      zero: null,
      legacy: { irr: 1_500_000, usd: 0.68, conversations: 100, ...LUNA },
    });
    // No provider, host or key anywhere in the public answer.
    const text = JSON.stringify(res.json);
    for (const secret of ['openai', 'sk-fixture', 'gpt-6-luna']) expect(text).not.toContain(secret);
  });

  it('the switch off: a measured profile that meets the minimum is ignored, the model is counted at the assumed profile', async () => {
    h.profile = { ...MEASURED, use_for_public_prices: false };
    const res = await getPlans();
    expect(creditsOf(res.json)['pro-ai']).toEqual({ irr: 11_000_000, usd: 5, conversations: 1200, ...ASSUMED });
  });

  it('the switch on with a stored profile that cannot be used: the assumed profile, still the model', async () => {
    const cases: Array<[string, Row]> = [
      // The 2026-12-17 measurement: 29 conversations, all of one workspace.
      ['sample_too_small (29)', { ...MEASURED, sample_size: 29, workspaces: 1, largest_workspace_conversations: 29 }],
      ['sample_too_small (299)', { ...MEASURED, sample_size: 299, workspaces: 12, largest_workspace_conversations: 60 }],
      ['too_few_workspaces (3)', { ...MEASURED, workspaces: 3, largest_workspace_conversations: 100 }],
      ['workspace_dominates (106 of 420)', { ...MEASURED, largest_workspace_conversations: 106 }],
      ['an old row without workspace counts', (() => {
        const old: Row = { ...MEASURED };
        delete old.workspaces;
        delete old.largest_workspace_conversations;
        return old;
      })()],
      ['never measured (no measured_at)', { ...MEASURED, measured_at: null }],
      ['an unreadable profile', { input_tokens: 'many', use_for_public_prices: true }],
    ];
    for (const [label, stored] of cases) {
      resetConversationPricing();
      h.profile = stored;
      const res = await getPlans();
      expect(res.status, label).toBe(200);
      expect(creditsOf(res.json)['pro-ai'], label).toEqual({ irr: 11_000_000, usd: 5, conversations: 1200, ...ASSUMED });
    }
  });

  it('an input missing (FX, the multiplier, a priced default model): the fixed fallback, 7000 Rial and no model, and the list still answers 200', async () => {
    const cases: Array<[string, () => void]> = [
      ['no FX rate', () => { h.fx = null; }],
      ['no multiplier', () => { h.multiplier = null; }],
      ['no chain model priced', () => { h.snapshot = snapshot({ prices: {} }); }],
      ['the provider off', () => { h.snapshot = snapshot({ providerEnabled: false }); }],
      ['every chain model retired', () => {
        h.snapshot = snapshot({ models: [model('gpt-6-luna', { lifecycle: 'retired' }), model('gpt-5.4-nano', { lifecycle: 'retired' })] });
      }],
      ['no catalog (before 307)', () => { h.snapshot = { status: 'missing', providers: new Map(), models: new Map(), prices: new Map(), routing: null, health: new Map(), loadedAt: 0 }; }],
    ];
    for (const [label, arrange] of cases) {
      resetConversationPricing();
      // Even a measured profile in use does not stand in for a missing input.
      h.profile = { ...MEASURED };
      h.fx = '2221000';
      h.multiplier = '4';
      h.snapshot = snapshot();
      arrange();
      const res = await getPlans();
      expect(res.status, label).toBe(200);
      // 11000000 / 7000 = 1571.4 → 1600; 4500000 / 7000 = 642.9 → 650.
      expect(creditsOf(res.json)['pro-ai'], label).toEqual({ irr: 11_000_000, usd: 5, conversations: 1600, ...FIXED });
      expect(creditsOf(res.json)['startup-ai'], label).toEqual({ irr: 4_500_000, usd: 2.05, conversations: 650, ...FIXED });
    }
  });

  it('a dead head moves the number to the next model; a cooling head does not', async () => {
    h.profile = { ...MEASURED };
    const future = new Date(Date.now() + 3_600_000).toISOString();
    // gpt-5.4-nano (0.20 / 1.25): (0.0024 + 0.001125) × 2221000 × 4 = 31316.1 → 31316; 11000000 / 31316 = 351 → 350.
    h.snapshot = snapshot({ health: [{ provider: 'openai', model_key: 'gpt-6-luna', state: 'dead', cooldown_until: future }] });
    let res = await getPlans();
    expect(creditsOf(res.json)['pro-ai']).toEqual({
      irr: 11_000_000, usd: 5, conversations: 350, cost_per_conversation_irr: 31_316, model: { display_name: 'GPT-5.4 nano' },
    });
    resetConversationPricing();
    h.snapshot = snapshot({ health: [{ provider: 'openai', model_key: 'gpt-6-luna', state: 'cooling', cooldown_until: future }] });
    res = await getPlans();
    expect(creditsOf(res.json)['pro-ai']).toEqual({ irr: 11_000_000, usd: 5, conversations: 750, ...LUNA });
  });

  it('a dead head with the switch off: the next model at the assumed profile', async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    // gpt-5.4-nano, 5500/900: (0.0011 + 0.001125) × 2221000 × 4 = 19766.9 → 19767; 11000000 / 19767 = 556.5 → 550.
    h.snapshot = snapshot({ health: [{ provider: 'openai', model_key: 'gpt-6-luna', state: 'dead', cooldown_until: future }] });
    const res = await getPlans();
    expect(creditsOf(res.json)['pro-ai']).toEqual({
      irr: 11_000_000, usd: 5, conversations: 550, cost_per_conversation_irr: 19_767, model: { display_name: 'GPT-5.4 nano' },
    });
  });

  it('no chain saved: the legacy default model, when it is priced', async () => {
    h.profile = { ...MEASURED };
    h.snapshot = { ...snapshot(), routing: null };
    h.legacy = { provider_name: 'openai', config: { api_key: 'sk-legacy', model: 'gpt-6-luna' } };
    const res = await getPlans();
    expect(creditsOf(res.json)['pro-ai']).toEqual({ irr: 11_000_000, usd: 5, conversations: 750, ...LUNA });
    expect(JSON.stringify(res.json)).not.toContain('sk-legacy');
  });
});
