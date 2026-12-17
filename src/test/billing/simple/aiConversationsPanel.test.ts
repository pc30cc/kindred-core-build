// @vitest-environment node
/**
 * The billing page's "≈ N conversations" (PR 4; server/services/ai/
 * conversationPricing.ts workspaceConversationBasis, used by
 * listPlanOptions and aiSection):
 *
 *   - one rule for the website and the panel (owner, 2026-12-17): every
 *     figure follows a model at the profile in use (shared/ai/
 *     conversationCost.ts profileInUse): the assumed 5,500 / 900 tokens, or
 *     the saved measured profile only while the Super Admin's switch is on
 *     AND its sample meets PROFILE_MIN_SAMPLE (300 conversations, 10
 *     workspaces, none over 25%); without a saved choice every number is
 *     the platform default's, at the workspace's multiplier (at the GLOBAL
 *     one it is the website's number);
 *   - a SAVED choice (PR 3; server/services/ai/pricingChoice.ts) is priced
 *     from the catalog, never from the live route: a cooling chosen model
 *     keeps its numbers (owner decision 2); a dead, retired, unoffered or
 *     unpriced one falls back to the platform default;
 *   - the plan picker applies the saved model only to plans with
 *     ai_model_choice; every other plan reads the platform default (review,
 *     PR 4); its counts are rounded down, as the model card's;
 *   - the AI card applies it only while the current plan allows choosing;
 *   - owner decision 5: a workspace whose current plan lacks ai_model_choice
 *     is never told a model name (the counts are unchanged);
 *   - the panel agrees with PR 3's model card and the website (GET
 *     /api/plans): the switch moves all three together;
 *   - only a missing input (FX, the multiplier, a priced model) gives the
 *     fixed fallback, 7000 Rial with no model;
 *   - the AI section carries the cost of one conversation in the
 *     account currency (Rial stored for Toman in Iran; USD or TRY cents
 *     abroad, at billing_ai_wallet_rate), the wallet's conversations
 *     (rounded down) and each pack's.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  profile: null as Row | null,
  /** The workspace's saved model (PR 3), and whether its plan lets it choose. */
  saved: null as null | { provider: string; model: string },
  allows: false,
  snapshot: null as unknown,
  rates: {} as Record<string, number | null>,
  plans: [] as Row[],
  lots: [] as Row[],
  account: null as Row | null,
  packs: {} as Row,
  health: [] as Row[],
  /** The plan's monthly AI credit the model card reads (billing_plan_ai_allowance). */
  credit: 10_000_000 as number | null,
  /** The saved-choice read fails (a lost connection), or 308 is missing. */
  savedError: false,
  savedMissing: false,
  /** The workspace's own sell multiplier (WORKSPACE policy); null: none. */
  wsMultiplier: null as string | null,
  /** The GLOBAL sell multiplier; null: none. */
  globalMultiplier: '4' as string | null,
  /** The open USD→IRR rate; null: none. */
  fx: '2221000' as string | null,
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
          if (table === 'ai_sell_policies') {
            // A workspace's own policy (resolveSellPolicy reads it first), else GLOBAL (×4 by default).
            if (eqs.scope === 'WORKSPACE') return { data: h.wsMultiplier ? { id: 'sp-ws', multiplier: h.wsMultiplier, overage_policy: 'CAP_AND_ABSORB' } : null, error: null };
            return { data: h.globalMultiplier ? { id: 'sp-g', multiplier: h.globalMultiplier, overage_policy: 'CAP_AND_ABSORB' } : null, error: null };
          }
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
      // Only the model card's plan (the picker's plans fall back to their own rows).
      if (fn === 'billing_plan_ai_allowance') return { data: args.p_plan_id === 'p-card' ? h.credit : null, error: null };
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
  resolveFx: async () => (h.fx === null ? null : { id: 'fx', from_currency: 'USD', to_currency: 'IRR', rate: h.fx }),
}));
vi.mock('../../../../server/services/ai/pricingChoice.js', () => ({
  savedChoiceRef: async () => {
    if (h.savedError) throw new Error('workspace_ai_model_choice_read_failed: connection reset');
    return h.saved;
  },
  planAllowsChoice: async () => h.allows,
}));
vi.mock('../../../../server/services/ai/routing.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/ai/routing.js')>()),
  // The prices never read the live route.
  resolveAIRoute: async () => { throw new Error('the prices must not read the call route'); },
}));
vi.mock('../../../../server/services/ai/catalog.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/ai/catalog.js')>()),
  getCatalogSnapshot: async () => h.snapshot,
}));
vi.mock('../../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/platformRegion.js')>()),
  getPlatformEditionOrNull: async () => 'international',
  getPlatformEdition: async () => 'international',
}));
vi.mock('../../../../server/services/billing/account/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/billing/account/index.js')>()),
  readAccount: async () => h.account,
  getBillingSettings: async () => ({ ai_packs: h.packs }),
  // For PR 3's model card (buildModelChoiceView).
  accountCurrency: async () => String(h.account?.currency ?? 'USD'),
  currentPlanView: async () => ({ plan_id: 'p-card' }),
}));
vi.mock('../../../../server/services/ai/workspaceModelChoice.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/ai/workspaceModelChoice.js')>()),
  // PR 3's model card reads these directly (the billing page reads them through pricingChoice).
  workspacePlanAllowsChoice: async () => h.allows,
  readStoredChoice: async () => {
    if (h.savedError) throw new Error('workspace_ai_model_choice_read_failed: connection reset');
    if (h.savedMissing) return { status: 'missing' };
    return { status: 'ok', row: h.saved ? { ...h.saved, chosenBy: null, chosenAt: null } : null };
  },
}));

const { workspaceConversationBasis, resetConversationPricing } = await import('../../../../server/services/ai/conversationPricing.js');
const { resetRateCache } = await import('../../../../server/services/ai-billing/rates.js');
const { modelKey } = await import('../../../../server/services/ai/catalog.js');
const { listPlanOptions } = await import('../../../../server/services/billing/account/plans.js');
const { aiSection } = await import('../../../../server/services/billing/account/aiPacks.js');
const { buildModelChoiceView } = await import('../../../../server/routes/ai-agent/modelChoice.js');
const { publicConversationBasis, workspacePublicBasis } = await import('../../../../server/services/ai/conversationPricing.js');
const { AI_CONVERSATION_COST_IRR } = await import('../../../../shared/planLimits.js');

const cfg = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } as never;
/** A saved measurement that meets PROFILE_MIN_SAMPLE (300 conversations, 10 workspaces, none over 25%), switch on. */
const MEASURED = {
  input_tokens: 12_000, output_tokens: 900, window_days: 30, measured_at: '2026-12-16T00:00:00Z',
  sample_size: 400, workspaces: 12, largest_workspace_conversations: 80, use_for_public_prices: true,
};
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
    health: new Map(h.health.map((r) => [modelKey('openai', String(r.model_key)), r])),
    loadedAt: Date.now(),
  };
}

// gpt-6-luna with the measured profile: (0.0012 + 0.00045) × 2221000 × 4 = 14658.6 → 14659 Rial.
// gpt-5.4-mini: (0.009 + 0.00405) × 2221000 × 4 = 115936.2 → 115936 Rial.
const LUNA = { costIrr: 14_659, modelDisplayName: 'GPT-6 Luna' };
const MINI = { costIrr: 115_936, modelDisplayName: 'Mini (fast)' };
// The assumed profile 5500 / 900: gpt-6-luna (5500 × 0.10 + 900 × 0.50) / 1M = 0.001 USD × 2221000 × 4 = 8884 Rial;
// gpt-5.4-mini (5500 × 0.75 + 900 × 4.50) / 1M = 0.008175 USD × 2221000 × 4 = 72626.7 → 72627 Rial.
const LUNA_ASSUMED = { costIrr: 8884, modelDisplayName: 'GPT-6 Luna' };
const MINI_ASSUMED = { costIrr: 72_627, modelDisplayName: 'Mini (fast)' };
/** The fixed fallback (an input missing): 7000 Rial, no model. */
const FIXED = { costIrr: 7000, modelDisplayName: null };

/** PR 3's model card as the workspace owner sees it. */
const cardView = () => buildModelChoiceView(cfg, 'ws-1', { role: 'owner', isPlatformAdmin: false });

beforeEach(() => {
  resetConversationPricing();
  h.savedError = false;
  h.savedMissing = false;
  h.credit = 10_000_000;
  resetRateCache();
  h.wsMultiplier = null;
  h.globalMultiplier = '4';
  h.fx = '2221000';
  // The switch on with a measured profile that meets the minimum: the measured profile is in use.
  h.profile = { ...MEASURED };
  h.saved = null;
  h.allows = false;
  h.health = [];
  h.snapshot = snapshot();
  h.rates = { IRR: 1, USD: 2_200_000, TRY: 64_000 };
  h.plans = [];
  h.lots = [];
  h.account = null;
  h.packs = {};
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('workspaceConversationBasis (the AI card)', () => {
  const MINI_REF = { provider: 'openai', model: 'gpt-5.4-mini' };

  it('no saved choice: the public basis', async () => {
    h.allows = true;
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(LUNA);
  });

  it('a saved choice on a plan that allows it answers at its own price', async () => {
    h.saved = MINI_REF;
    h.allows = true;
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(MINI);
  });

  it('a saved choice on a plan without ai_model_choice: the public count, and no model named (owner decision 5)', async () => {
    h.saved = MINI_REF;
    h.allows = false;
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual({ costIrr: LUNA.costIrr, modelDisplayName: null });
    h.saved = null;
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual({ costIrr: LUNA.costIrr, modelDisplayName: null });
  });

  it('a cooling chosen model keeps its numbers; a dead one falls back', async () => {
    h.saved = MINI_REF;
    h.allows = true;
    const until = new Date(Date.now() + 600_000).toISOString();
    h.health = [{ provider: 'openai', model_key: 'gpt-5.4-mini', state: 'cooling', cooldown_until: until }];
    h.snapshot = snapshot();
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(MINI);
    h.health = [{ provider: 'openai', model_key: 'gpt-5.4-mini', state: 'dead', cooldown_until: until }];
    h.snapshot = snapshot();
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(LUNA);
  });

  it('a saved model unpriced, not offered to workspaces or retired: the public basis', async () => {
    h.allows = true;
    h.saved = { provider: 'openai', model: 'gpt-free' };
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(LUNA);
    h.saved = MINI_REF;
    const snap = snapshot();
    snap.models.set(modelKey('openai', 'gpt-5.4-mini'), model('gpt-5.4-mini', { workspace_selectable: false }));
    h.snapshot = snap;
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(LUNA);
    const retired = snapshot();
    retired.models.set(modelKey('openai', 'gpt-5.4-mini'), model('gpt-5.4-mini', { lifecycle: 'retired' }));
    h.snapshot = retired;
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(LUNA);
  });

  it('the switch off: the panel still follows the model, at the assumed 5,500 / 900 (the measured profile is not used)', async () => {
    h.profile = { ...MEASURED, use_for_public_prices: false };
    h.saved = MINI_REF;
    h.allows = true;
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(MINI_ASSUMED);
    h.saved = null;
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual(LUNA_ASSUMED);
  });
});

describe('the plan picker (listPlanOptions)', () => {
  const plan = (id: string, slug: string, credit: number, entitlements: Row = {}) => ({
    id, slug, name: slug, is_free: credit === 0, is_active: true, sort_order: 1, limits: {}, entitlements,
    prices: credit === 0 ? {} : { USD: { monthly: 2900 } }, ai_allowance: credit ? { IRR: credit } : {},
  });

  it('the public basis on every plan without a saved choice; model names only with the key (owner decision 5)', async () => {
    h.plans = [plan('p1', 'free', 0), plan('p2', 'pro-ai', 11_000_000), plan('p3', 'business-ai', 33_000_000, { ai_model_choice: true })];
    h.allows = true;
    let options = await listPlanOptions(cfg, 'USD', 'ws-1');
    expect(options.map((o) => [o.slug, o.ai_conversations, o.ai_conversation_model])).toEqual([
      ['free', 0, 'GPT-6 Luna'],
      ['pro-ai', 750, 'GPT-6 Luna'],
      ['business-ai', 2251, 'GPT-6 Luna'], // 33,000,000 / 14,659 = 2251.2, rounded down
    ]);
    // The current plan lacks ai_model_choice: the same counts, no model anywhere.
    h.allows = false;
    options = await listPlanOptions(cfg, 'USD', 'ws-1');
    expect(options.map((o) => [o.slug, o.ai_conversations, o.ai_conversation_model])).toEqual([
      ['free', 0, null],
      ['pro-ai', 750, null],
      ['business-ai', 2251, null],
    ]);
  });

  it('without the key a saved choice still counts on the plans that would allow it, unnamed', async () => {
    h.saved = { provider: 'openai', model: 'gpt-5.4-mini' };
    h.allows = false;
    h.plans = [plan('p2', 'pro-ai', 11_000_000), plan('p3', 'business-ai', 33_000_000, { ai_model_choice: true })];
    const options = await listPlanOptions(cfg, 'USD', 'ws-1');
    expect(options.map((o) => [o.slug, o.ai_conversations, o.ai_conversation_model])).toEqual([
      ['pro-ai', 750, null],
      ['business-ai', 284, null],
    ]);
  });

  it('a saved model counts only on plans with ai_model_choice; the others read the platform default', async () => {
    h.saved = { provider: 'openai', model: 'gpt-5.4-mini' };
    h.allows = true;
    h.plans = [plan('p2', 'pro-ai', 11_000_000), plan('p3', 'business-ai', 33_000_000, { ai_model_choice: true }), plan('p4', 'odd', 33_000_000, { ai_model_choice: 'yes' })];
    const options = await listPlanOptions(cfg, 'USD', 'ws-1');
    // 33,000,000 / 115,936 = 284.6 → 284 (rounded down, like the model card); pro-ai and 'odd' (not exactly true) at luna.
    expect(options.map((o) => [o.slug, o.ai_conversations, o.ai_conversation_model])).toEqual([
      ['pro-ai', 750, 'GPT-6 Luna'],
      ['business-ai', 284, 'Mini (fast)'],
      ['odd', 2251, 'GPT-6 Luna'],
    ]);
  });

  it('no profile measured and the switch off: still the model, at the 5,500 / 900 assumption', async () => {
    h.profile = null;
    h.saved = { provider: 'openai', model: 'gpt-5.4-mini' };
    h.plans = [plan('p3', 'business-ai', 11_000_000, { ai_model_choice: true })];
    const [o] = await listPlanOptions(cfg, 'USD', 'ws-1');
    // gpt-5.4-mini, 5500/900: 72,627 Rial; 11,000,000 / 72,627 = 151.5 → 151.
    expect(o).toMatchObject({ ai_conversations: 151, ai_conversation_model: null });
  });
});

describe('the AI card (aiSection)', () => {
  const lots = (available: number) => [{ source_type: 'PURCHASED', remaining_amount: available, reserved_amount: 0, expires_at: null }];

  it('USD: the cost of a conversation in cents, the wallet\'s conversations rounded down, and each pack\'s', async () => {
    h.account = { currency: 'USD' };
    h.lots = lots(1_000_000);
    h.packs = { USD: [{ id: 's', price_minor: 500, credit_minor: 500, active: true }, { id: 'm', price_minor: 2000, credit_minor: 2400, active: true }] };
    h.allows = true;
    const s = await aiSection(cfg, 'ws-1');
    // 14659 Rial ÷ 2,200,000 × 100 = 0.6663 cents, unrounded (a price is never floored);
    // packs rounded DOWN like the wallet: $5 = 11,000,000 Rial → 750.4 → 750; $24 = 52,800,000 → 3601.9 → 3601.
    expect(s.conversations).toEqual({ cost_wallet: 14_659, cost_minor: 0.6663, model: 'GPT-6 Luna', available: 68, packs: { s: 750, m: 3601 } });
    // Without the key: the same numbers, no model named (owner decision 5).
    h.allows = false;
    expect((await aiSection(cfg, 'ws-1')).conversations).toEqual({ cost_wallet: 14_659, cost_minor: 0.6663, model: null, available: 68, packs: { s: 750, m: 3601 } });
    expect(s.currency).toBe('USD');
  });

  it('TRY: in kuruş at the TRY wallet rate', async () => {
    h.account = { currency: 'TRY' };
    h.lots = lots(64_000);
    const s = await aiSection(cfg, 'ws-1');
    // 14659 ÷ 64000 × 100 = 22.9047 kuruş, unrounded.
    expect(s.conversations).toMatchObject({ cost_wallet: 14_659, cost_minor: 22.9047, available: 4 });
    expect(s.currency).toBe('TRY');
  });

  it('Iran: the cost in Rial (shown as Toman), at rate 1', async () => {
    h.account = { currency: 'IRR' };
    h.lots = lots(25_000_000);
    h.profile = null;
    const s = await aiSection(cfg, 'ws-1');
    // No profile, switch off: gpt-6-luna at 5500/900: 0.001 × 2221000 × 4 = 8884 Rial; 25,000,000 / 8884 = 2814.04 → 2814.
    expect(s.conversations).toEqual({ cost_wallet: 8884, cost_minor: 8884, model: null, available: 2814, packs: {} });
  });

  it('without a rate no amount, the counts still there', async () => {
    h.account = { currency: 'USD' };
    h.rates = {};
    h.lots = lots(1_000_000);
    const s = await aiSection(cfg, 'ws-1');
    expect(s.conversations).toMatchObject({ cost_minor: null, available: 68, packs: {} });
  });
});

describe('per workspace (review round 2)', () => {
  it('a workspace with its own sell multiplier is counted at it; the website keeps GLOBAL', async () => {
    h.wsMultiplier = '2';
    h.allows = true;
    // gpt-6-luna at ×2: (0.0012 + 0.00045) × 2221000 × 2 = 7329.3 → 7329.
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual({ costIrr: 7329, modelDisplayName: 'GPT-6 Luna' });
    h.saved = { provider: 'openai', model: 'gpt-5.4-mini' };
    // gpt-5.4-mini at ×2: 0.01305 × 2221000 × 2 = 57968.1 → 57968.
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual({ costIrr: 57_968, modelDisplayName: 'Mini (fast)' });
    const { publicConversationBasis } = await import('../../../../server/services/ai/conversationPricing.js');
    expect(await publicConversationBasis(cfg)).toEqual(LUNA);
  });

  it('the plan picker counts every plan at the workspace\'s multiplier', async () => {
    h.wsMultiplier = '2';
    h.allows = true;
    h.plans = [{ id: 'p2', slug: 'pro-ai', name: 'pro-ai', is_free: false, is_active: true, sort_order: 1, limits: {}, entitlements: {}, prices: { USD: { monthly: 2900 } }, ai_allowance: { IRR: 11_000_000 } }];
    const [o] = await listPlanOptions(cfg, 'USD', 'ws-1');
    // 11,000,000 / 7,329 = 1500.9 → 1500.
    expect(o).toMatchObject({ ai_conversations: 1500, ai_conversation_model: 'GPT-6 Luna' });
  });

  it('a saved choice the catalog cannot judge: the public count, no model named', async () => {
    h.allows = true;
    h.saved = { provider: 'openai', model: 'gpt-5.4-mini' };
    h.snapshot = { status: 'error', providers: new Map(), models: new Map(), prices: new Map(), routing: null, health: new Map(), loadedAt: 0 };
    const basis = await workspaceConversationBasis(cfg, 'ws-1');
    expect(basis.modelDisplayName).toBeNull();
    h.plans = [{ id: 'p3', slug: 'business-ai', name: 'b', is_free: false, is_active: true, sort_order: 1, limits: {}, entitlements: { ai_model_choice: true }, prices: { USD: { monthly: 2900 } }, ai_allowance: { IRR: 11_000_000 } }];
    const [o] = await listPlanOptions(cfg, 'USD', 'ws-1');
    expect(o.ai_conversation_model).toBeNull();
  });
});

describe('a pack never promises more than the wallet will show (review round 2)', () => {
  it('a pack buying fewer than 10 conversations says so, rounded down', async () => {
    h.account = { currency: 'USD' };
    h.lots = [];
    // $0.05 = 110,000 Rial ÷ 14,659 = 7.5 → 7 (the pricing pages' rounding would say 10).
    h.packs = { USD: [{ id: 'tiny', price_minor: 5, credit_minor: 5, active: true }] };
    const s = await aiSection(cfg, 'ws-1');
    expect(s.conversations.packs).toEqual({ tiny: 7 });
  });
});

describe('one profile for the website, the panel and PR 3\'s model card; the switch moves all three (verification round)', () => {
  const ws = 'ws-1';
  const planRow = (id: string, slug: string, credit: number, entitlements: Row = {}) => ({
    id, slug, name: slug, is_free: false, is_active: true, sort_order: 1, limits: {}, entitlements,
    prices: { USD: { monthly: 2900 } }, ai_allowance: { IRR: credit },
  });

  beforeEach(() => {
    h.allows = true;
    h.saved = { provider: 'openai', model: 'gpt-5.4-mini' };
    h.account = { currency: 'USD' };
    h.credit = 10_000_000;
    h.lots = [{ source_type: 'PLAN_ALLOWANCE', remaining_amount: 10_000_000, reserved_amount: 0, expires_at: null }];
    h.plans = [planRow('p2', 'pro-ai', 11_000_000), planRow('p3', 'business-ai', 11_000_000, { ai_model_choice: true })];
  });

  /** Every customer figure at once, after the memos are dropped (as a save or a switch change does). */
  async function everywhere() {
    resetConversationPricing();
    resetRateCache();
    const view = await cardView();
    const section = await aiSection(cfg, ws);
    const options = await listPlanOptions(cfg, 'USD', ws);
    return {
      website: await publicConversationBasis(cfg),
      panelDefault: await workspacePublicBasis(cfg, ws),
      aiCard: await workspaceConversationBasis(cfg, ws),
      section: { cost_wallet: section.conversations.cost_wallet, available: section.conversations.available },
      modelCard: {
        mini: view.options.find((o) => o.model === 'gpt-5.4-mini')?.conversationsWithCredit,
        luna: view.options.find((o) => o.model === 'gpt-6-luna')?.conversationsWithCredit,
        assumed: view.estimateAssumed,
      },
      picker: options.map((o) => [o.slug, o.ai_conversations, o.ai_conversation_model]),
    };
  }

  // The assumed 5500 / 900: luna 8884, mini 72627 Rial. 10,000,000 / 72,627 = 137.7 → 137;
  // 10,000,000 / 8,884 = 1125.6 → 1125; 11,000,000 / 8,884 = 1238.2 → 1238; 11,000,000 / 72,627 = 151.5 → 151.
  const ASSUMED_EVERYWHERE = {
    website: LUNA_ASSUMED,
    panelDefault: LUNA_ASSUMED,
    aiCard: MINI_ASSUMED,
    section: { cost_wallet: 72_627, available: 137 },
    modelCard: { mini: 137, luna: 1125, assumed: true },
    picker: [['pro-ai', 1238, 'GPT-6 Luna'], ['business-ai', 151, 'Mini (fast)']],
  };
  // The measured 12000 / 900: luna 14659, mini 115936 Rial. 10,000,000 / 115,936 = 86.3 → 86;
  // 10,000,000 / 14,659 = 682.2 → 682; 11,000,000 / 14,659 = 750.4 → 750; 11,000,000 / 115,936 = 94.9 → 94.
  const MEASURED_EVERYWHERE = {
    website: LUNA,
    panelDefault: LUNA,
    aiCard: MINI,
    section: { cost_wallet: 115_936, available: 86 },
    modelCard: { mini: 86, luna: 682, assumed: false },
    picker: [['pro-ai', 750, 'GPT-6 Luna'], ['business-ai', 94, 'Mini (fast)']],
  };

  it('switch off, no profile: the AI card counts the same conversations as the model card; the website counts its model at the same assumed profile', async () => {
    h.profile = null;
    const all = await everywhere();
    expect(all).toEqual(ASSUMED_EVERYWHERE);
    expect(all.section.available).toBe(all.modelCard.mini);
    // Not the fixed basis: the website follows the platform default too.
    expect(all.website).not.toEqual(FIXED);
  });

  it('a measured profile that meets the minimum with the switch off is ignored everywhere: website, panel and model card at the assumed profile', async () => {
    h.profile = { ...MEASURED, use_for_public_prices: false };
    expect(await everywhere()).toEqual(ASSUMED_EVERYWHERE);
  });

  it('the switch on with a measured profile that meets the minimum: the website, the panel and the model card all use it', async () => {
    h.profile = { ...MEASURED };
    const all = await everywhere();
    expect(all).toEqual(MEASURED_EVERYWHERE);
    expect(all.section.available).toBe(all.modelCard.mini);
  });

  it('saving a profile with the switch off moves nothing; turning the switch on moves the website, the panel and the model card together', async () => {
    h.profile = null;
    expect(await everywhere()).toEqual(ASSUMED_EVERYWHERE);
    // The measurement saved, the switch still off.
    h.profile = { ...MEASURED, use_for_public_prices: false };
    expect(await everywhere()).toEqual(ASSUMED_EVERYWHERE);
    // The switch on.
    h.profile = { ...MEASURED, use_for_public_prices: true };
    expect(await everywhere()).toEqual(MEASURED_EVERYWHERE);
    // And off again: back to the assumed profile everywhere.
    h.profile = { ...MEASURED, use_for_public_prices: false };
    expect(await everywhere()).toEqual(ASSUMED_EVERYWHERE);
  });

  it('the switch on with a stored profile below the minimum is ignored everywhere', async () => {
    const old: Row = { ...MEASURED };
    delete old.workspaces;
    delete old.largest_workspace_conversations;
    const cases: Array<[string, Row]> = [
      // The 2026-12-17 measurement: 29 conversations, all of one workspace.
      ['sample_too_small (29)', { ...MEASURED, sample_size: 29, workspaces: 1, largest_workspace_conversations: 29 }],
      ['too_few_workspaces (3)', { ...MEASURED, workspaces: 3, largest_workspace_conversations: 100 }],
      ['workspace_dominates (101 of 400)', { ...MEASURED, largest_workspace_conversations: 101 }],
      ['an old row without workspace counts', old],
      ['never measured (no measured_at)', { ...MEASURED, measured_at: null }],
    ];
    for (const [label, stored] of cases) {
      h.profile = stored;
      expect(await everywhere(), label).toEqual(ASSUMED_EVERYWHERE);
    }
  });

  it('at the GLOBAL multiplier the panel\'s platform-default basis is the website\'s (same model, same cost)', async () => {
    h.saved = null;
    const cases: Array<[string, Row | null, { costIrr: number; modelDisplayName: string | null }]> = [
      ['no profile', null, LUNA_ASSUMED],
      ['measured, switch on', { ...MEASURED }, LUNA],
      ['measured, switch off', { ...MEASURED, use_for_public_prices: false }, LUNA_ASSUMED],
      ['below the minimum, switch on', { ...MEASURED, sample_size: 29, workspaces: 1, largest_workspace_conversations: 29 }, LUNA_ASSUMED],
    ];
    for (const [label, stored, expected] of cases) {
      h.profile = stored;
      resetConversationPricing();
      const website = await publicConversationBasis(cfg);
      expect(website, label).toEqual(expected);
      expect(await workspacePublicBasis(cfg, ws), label).toEqual(website);
      expect(await workspaceConversationBasis(cfg, ws), label).toEqual(website);
    }
    // Another GLOBAL multiplier moves both alike: 0.001 × 2221000 × 3 = 6663 Rial.
    h.profile = null;
    h.globalMultiplier = '3';
    resetConversationPricing();
    resetRateCache();
    const at3 = { costIrr: 6663, modelDisplayName: 'GPT-6 Luna' };
    expect(await publicConversationBasis(cfg)).toEqual(at3);
    expect(await workspacePublicBasis(cfg, ws)).toEqual(at3);
    // A workspace's own multiplier is its own: × 2 is 0.001 × 2221000 × 2 = 4442; the website keeps the GLOBAL one.
    h.wsMultiplier = '2';
    resetRateCache();
    expect(await workspacePublicBasis(cfg, ws)).toEqual({ costIrr: 4442, modelDisplayName: 'GPT-6 Luna' });
    expect(await publicConversationBasis(cfg)).toEqual(at3);
  });
});

describe('the fixed fallback only when an input is missing (owner, 2026-12-17)', () => {
  const ws = 'ws-1';

  it('no FX, no multiplier or no priced model: 7000 Rial and no model, on the website and the panel alike', async () => {
    expect(AI_CONVERSATION_COST_IRR).toBe(7000);
    const cases: Array<[string, () => void]> = [
      ['no FX rate', () => { h.fx = null; }],
      ['no multiplier', () => { h.globalMultiplier = null; h.wsMultiplier = null; }],
      ['no priced model', () => {
        const snap = snapshot();
        snap.prices.clear();
        h.snapshot = snap;
      }],
    ];
    for (const [label, arrange] of cases) {
      // Even a measured profile in use does not stand in for a missing input.
      h.profile = { ...MEASURED };
      h.fx = '2221000';
      h.globalMultiplier = '4';
      h.wsMultiplier = null;
      h.snapshot = snapshot();
      h.allows = true;
      h.saved = { provider: 'openai', model: 'gpt-5.4-mini' };
      h.account = { currency: 'USD' };
      h.lots = [{ source_type: 'PLAN_ALLOWANCE', remaining_amount: 10_000_000, reserved_amount: 0, expires_at: null }];
      h.plans = [
        { id: 'p2', slug: 'pro-ai', name: 'pro-ai', is_free: false, is_active: true, sort_order: 1, limits: {}, entitlements: {}, prices: { USD: { monthly: 2900 } }, ai_allowance: { IRR: 11_000_000 } },
        { id: 'p3', slug: 'business-ai', name: 'b', is_free: false, is_active: true, sort_order: 1, limits: {}, entitlements: { ai_model_choice: true }, prices: { USD: { monthly: 2900 } }, ai_allowance: { IRR: 11_000_000 } },
      ];
      arrange();
      resetConversationPricing();
      resetRateCache();
      expect(await publicConversationBasis(cfg), label).toEqual(FIXED);
      expect(await workspacePublicBasis(cfg, ws), label).toEqual(FIXED);
      expect(await workspaceConversationBasis(cfg, ws), label).toEqual(FIXED);
      // 10,000,000 / 7000 = 1428.6 → 1428; 11,000,000 / 7000 = 1571.4 → 1571.
      expect((await aiSection(cfg, ws)).conversations, label).toMatchObject({ cost_wallet: 7000, model: null, available: 1428 });
      const options = await listPlanOptions(cfg, 'USD', ws);
      expect(options.map((o) => [o.slug, o.ai_conversations, o.ai_conversation_model]), label).toEqual([
        ['pro-ai', 1571, null],
        ['business-ai', 1571, null],
      ]);
    }
  });
});

describe('a failed read of the saved choice is unknown, never "none" (verification round)', () => {
  it('savedChoiceRef throws on a real read failure (PR 3\'s uncached readStoredChoice), and answers null before 308', async () => {
    const real = await vi.importActual<typeof import('../../../../server/services/ai/pricingChoice.js')>('../../../../server/services/ai/pricingChoice.js');
    h.savedError = true;
    await expect(real.savedChoiceRef(cfg, 'ws-1')).rejects.toThrow(/read_failed/);
    h.savedError = false;
    h.savedMissing = true;
    expect(await real.savedChoiceRef(cfg, 'ws-1')).toBeNull();
    h.savedMissing = false;
    h.saved = { provider: 'openai', model: 'gpt-5.4-mini' };
    expect(await real.savedChoiceRef(cfg, 'ws-1')).toEqual({ provider: 'openai', model: 'gpt-5.4-mini' });
  });

  it('so the billing page shows the platform default\'s count and names no model', async () => {
    h.allows = true;
    h.saved = { provider: 'openai', model: 'gpt-5.4-mini' };
    h.savedError = true;
    expect(await workspaceConversationBasis(cfg, 'ws-1')).toEqual({ costIrr: LUNA.costIrr, modelDisplayName: null });
    h.plans = [{ id: 'p3', slug: 'business-ai', name: 'b', is_free: false, is_active: true, sort_order: 1, limits: {}, entitlements: { ai_model_choice: true }, prices: { USD: { monthly: 2900 } }, ai_allowance: { IRR: 11_000_000 } }];
    const [o] = await listPlanOptions(cfg, 'USD', 'ws-1');
    expect(o).toMatchObject({ ai_conversations: 750, ai_conversation_model: null });
  });
});

describe('the plan picker never promises more than the credit buys (verification round)', () => {
  it('rounds down with no minimum, like the model card: 1,000,000 Rial at a 250,000 Rial model reads 4, not 10', async () => {
    h.allows = true;
    h.saved = { provider: 'openai', model: 'gpt-5.4-mini' };
    h.profile = { ...MEASURED };
    const snap = snapshot();
    // A pricier model: (12000 × 2 + 900 × 13.5) / 1M = 0.03615 USD × 2221000 × 4 = 321,156.6 → 321,157 Rial.
    snap.prices.set(modelKey('openai', 'gpt-5.4-mini'), { rateCardId: 'c', version: 1, currency: 'USD', effectiveFrom: null, input: '2.00', output: '13.50', cachedInput: null, embedding: null });
    h.snapshot = snap;
    h.plans = [{ id: 'p3', slug: 'business-ai', name: 'b', is_free: false, is_active: true, sort_order: 1, limits: {}, entitlements: { ai_model_choice: true }, prices: { USD: { monthly: 2900 } }, ai_allowance: { IRR: 1_000_000 } }];
    const [o] = await listPlanOptions(cfg, 'USD', 'ws-1');
    expect(o.ai_conversations).toBe(3); // 1,000,000 / 321,157 = 3.1
  });
});
