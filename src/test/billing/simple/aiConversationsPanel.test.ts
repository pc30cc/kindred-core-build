// @vitest-environment node
/**
 * The billing page's "≈ N conversations" (PR 4; server/services/ai/
 * conversationPricing.ts workspaceConversationBasis, used by
 * listPlanOptions and aiSection):
 *
 *   - the platform chain and the legacy row answer with the public basis
 *     (the website's number, a cooldown included);
 *   - a workspace's own choice (PR 3's source 'workspace_choice', through
 *     resolveAIRoute) answers at that model's price when it has one, else
 *     the public basis;
 *   - the switch off keeps the fixed 5000 Rial basis whatever the route;
 *   - the plan picker carries ai_conversations / ai_conversation_model per
 *     plan; the AI section carries the cost of one conversation in the
 *     account currency (Rial stored for Toman in Iran; USD or TRY cents
 *     abroad, at billing_ai_wallet_rate), the wallet's conversations
 *     (rounded down) and each pack's.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  profile: null as Row | null,
  route: null as null | { source: string; entries: Array<{ provider: string; model: string }> },
  snapshot: null as unknown,
  rates: {} as Record<string, number | null>,
  plans: [] as Row[],
  lots: [] as Row[],
  account: null as Row | null,
  packs: {} as Row,
}));

function client() {
  return {
    from(table: string) {
      const eqs: Row = {};
      const b: Record<string, unknown> = {
        select: () => b,
        eq: (c: string, v: unknown) => { eqs[c] = v; return b; },
        is: () => b,
        in: () => b,
        order: () => b,
        maybeSingle: async () => {
          if (table === 'app_runtime_config' && eqs.key === 'ai_conversation_profile') return { data: h.profile ? { value: h.profile } : null, error: null };
          if (table === 'ai_sell_policies') return { data: { multiplier: '4' }, error: null };
          return { data: null, error: null };
        },
        then: (resolve: (v: unknown) => unknown) => {
          if (table === 'billing_plans') return resolve({ data: h.plans, error: null });
          if (table === 'workspace_ai_balance_lots') return resolve({ data: h.lots, error: null });
          return resolve({ data: [], error: null });
        },
      };
      return b;
    },
    rpc: async (fn: string, args: Row) => {
      if (fn === 'billing_ai_wallet_rate') return { data: h.rates[String(args.p_currency)] ?? null, error: null };
      return { data: null, error: null };
    },
  };
}

vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => client() }));
vi.mock('../../../../server/lib/cacheBus.js', () => ({
  publishCacheInvalidation: () => undefined,
  onInvalidate: () => () => undefined,
  invalidateLocal: () => undefined,
}));
vi.mock('../../../../server/services/ai-billing/mode.js', () => ({ getBillingMode: async () => 'ENFORCED', resetBillingModeCache: () => undefined }));
vi.mock('../../../../server/services/ai-billing/rates.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/ai-billing/rates.js')>()),
  resolveFx: async () => ({ id: 'fx', from_currency: 'USD', to_currency: 'IRR', rate: '2221000' }),
}));
vi.mock('../../../../server/services/ai/routing.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/ai/routing.js')>()),
  resolveAIRoute: async () => h.route,
}));
vi.mock('../../../../server/services/ai/catalog.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/ai/catalog.js')>()),
  getCatalogSnapshot: async () => h.snapshot,
}));
vi.mock('../../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/platformRegion.js')>()),
  getPlatformEditionOrNull: async () => 'international',
}));
vi.mock('../../../../server/services/billing/account/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/billing/account/index.js')>()),
  readAccount: async () => h.account,
  getBillingSettings: async () => ({ ai_packs: h.packs }),
}));

const { workspaceConversationBasis, resetConversationPricing } = await import('../../../../server/services/ai/conversationPricing.js');
const { modelKey } = await import('../../../../server/services/ai/catalog.js');
const { listPlanOptions } = await import('../../../../server/services/billing/account/plans.js');
const { aiSection } = await import('../../../../server/services/billing/account/aiPacks.js');

const cfg = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } as never;
const MEASURED = { input_tokens: 12_000, output_tokens: 900, window_days: 30, measured_at: '2026-12-16T00:00:00Z', sample_size: 400, use_for_public_prices: true };
const price = (input: string, output: string) => ({ rateCardId: 'c', version: 1, currency: 'USD', effectiveFrom: null, input, output, cachedInput: null, embedding: null });
const model = (key: string, extra: Row = {}) => ({
  provider: 'openai', model_key: key, display_name: null, is_active: true, lifecycle: 'active', selectable: true,
  workspace_selectable: true, capabilities: {}, source: 'manual', provider_seen_at: null, ...extra,
});

function snapshot() {
  return {
    status: 'ok',
    providers: new Map([['openai', { provider: 'openai', enabled: true, apiKey: 'sk', keyState: 'ok', baseUrl: null, orgId: null, options: {} }]]),
    models: new Map([model('gpt-6-luna'), model('gpt-5.4-mini', { display_name: 'Mini (fast)' }), model('gpt-free')].map((m) => [modelKey('openai', m.model_key), m])),
    prices: new Map([
      [modelKey('openai', 'gpt-6-luna'), price('0.10', '0.50')],
      [modelKey('openai', 'gpt-5.4-mini'), price('0.75', '4.50')],
    ]),
    routing: { version: 1, chain: [{ provider: 'openai', model: 'gpt-6-luna' }], embedding: null, failover: { max_attempts: 3, interactive_deadline_ms: 40000, background_deadline_ms: 90000 } },
    health: new Map(),
    loadedAt: Date.now(),
  };
}

// gpt-6-luna with the measured profile: (0.0012 + 0.00045) × 2221000 × 4 = 14658.6 → 14659 Rial.
// gpt-5.4-mini: (0.009 + 0.00405) × 2221000 × 4 = 115936.2 → 115936 Rial.
const LUNA = { costIrr: 14_659, modelDisplayName: 'GPT-6 Luna' };
const MINI = { costIrr: 115_936, modelDisplayName: 'Mini (fast)' };
const FIXED = { costIrr: 5000, modelDisplayName: null };

beforeEach(() => {
  resetConversationPricing();
  h.profile = { ...MEASURED };
  h.route = { source: 'platform_chain', entries: [{ provider: 'openai', model: 'gpt-6-luna' }] };
  h.snapshot = snapshot();
  h.rates = { IRR: 1, USD: 2_200_000, TRY: 64_000 };
  h.plans = [];
  h.lots = [];
  h.account = null;
  h.packs = {};
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('workspaceConversationBasis', () => {
  it('the platform chain and the legacy row answer with the public basis', async () => {
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(LUNA);
    h.route = { source: 'legacy_default', entries: [{ provider: 'openai', model: 'gpt-5.4-mini' }] };
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(LUNA);
  });

  it('a workspace\'s own choice answers at its model\'s price', async () => {
    h.route = { source: 'workspace_choice', entries: [{ provider: 'openai', model: 'gpt-5.4-mini' }, { provider: 'openai', model: 'gpt-6-luna' }] };
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(MINI);
  });

  it('a chosen model without a price, or no route, answers with the public basis', async () => {
    h.route = { source: 'workspace_choice', entries: [{ provider: 'openai', model: 'gpt-free' }] };
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(LUNA);
    h.route = null;
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(LUNA);
  });

  it('the switch off keeps the fixed basis, whatever the route', async () => {
    h.profile = { ...MEASURED, use_for_public_prices: false };
    h.route = { source: 'workspace_choice', entries: [{ provider: 'openai', model: 'gpt-5.4-mini' }] };
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(FIXED);
  });
});

describe('the plan picker (listPlanOptions)', () => {
  it('carries ai_conversations and the model per plan', async () => {
    h.plans = [
      { id: 'p1', slug: 'free', name: 'Free', is_free: true, is_active: true, sort_order: 0, limits: {}, entitlements: {}, prices: {}, ai_allowance: {} },
      { id: 'p2', slug: 'pro-ai', name: 'Pro + AI', is_free: false, is_active: true, sort_order: 1, limits: {}, entitlements: {}, prices: { USD: { monthly: 2900 } }, ai_allowance: { IRR: 11_000_000 } },
    ];
    const options = await listPlanOptions(cfg, 'USD', 'ws-1');
    expect(options.map((o) => [o.slug, o.ai_conversations, o.ai_conversation_model])).toEqual([
      ['free', 0, 'GPT-6 Luna'],
      ['pro-ai', 750, 'GPT-6 Luna'],
    ]);
    h.profile = null;
    resetConversationPricing();
    const fixed = await listPlanOptions(cfg, 'USD', 'ws-1');
    expect(fixed.find((o) => o.slug === 'pro-ai')).toMatchObject({ ai_conversations: 2200, ai_conversation_model: null });
  });
});

describe('the AI card (aiSection)', () => {
  const lots = (available: number) => [{ source_type: 'PURCHASED', remaining_amount: available, reserved_amount: 0, expires_at: null }];

  it('USD: the cost of a conversation in cents, the wallet\'s conversations rounded down, and each pack\'s', async () => {
    h.account = { currency: 'USD' };
    h.lots = lots(1_000_000);
    h.packs = { USD: [{ id: 's', price_minor: 500, credit_minor: 500, active: true }, { id: 'm', price_minor: 2000, credit_minor: 2400, active: true }] };
    const s = await aiSection(cfg, 'ws-1');
    // 14659 Rial ÷ 2,200,000 × 100 = 0.67 cents → 0; $5 = 11,000,000 Rial → 750; $24 = 52,800,000 → 3602 → 3600.
    expect(s.conversations).toEqual({ cost_wallet: 14_659, cost_minor: 0, model: 'GPT-6 Luna', available: 68, packs: { s: 750, m: 3600 } });
    expect(s.currency).toBe('USD');
  });

  it('TRY: in kuruş at the TRY wallet rate', async () => {
    h.account = { currency: 'TRY' };
    h.lots = lots(64_000);
    const s = await aiSection(cfg, 'ws-1');
    // 14659 ÷ 64000 × 100 = 22.9 kuruş → 22.
    expect(s.conversations).toMatchObject({ cost_wallet: 14_659, cost_minor: 22, available: 4 });
    expect(s.currency).toBe('TRY');
  });

  it('Iran: the cost in Rial (shown as Toman), at rate 1', async () => {
    h.account = { currency: 'IRR' };
    h.lots = lots(25_000_000);
    h.profile = null;
    const s = await aiSection(cfg, 'ws-1');
    expect(s.conversations).toEqual({ cost_wallet: 5000, cost_minor: 5000, model: null, available: 5000, packs: {} });
  });

  it('without a rate no amount, the counts still there', async () => {
    h.account = { currency: 'USD' };
    h.rates = {};
    h.lots = lots(1_000_000);
    const s = await aiSection(cfg, 'ws-1');
    expect(s.conversations).toMatchObject({ cost_minor: null, available: 68, packs: {} });
  });
});
