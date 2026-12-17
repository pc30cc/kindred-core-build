/**
 * shared/ai/modelCatalog.ts, shared/ai/modelRouting.ts and
 * shared/ai/conversationCost.ts: the catalog's vendors are exactly the
 * runtime's, it names no host, its suggested prices are well formed and
 * dated, the routing input is validated, the cost per conversation is the
 * documented formula (fixed-point, no float drift), and the profile every
 * customer figure uses is the assumed 5,500 / 900 until a measured profile
 * meets PROFILE_MIN_SAMPLE (300 conversations, 10 workspaces, none over a
 * quarter) and the Super Admin's switch is on (owner, 2026-12-17).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { AI_PROVIDER_IDS } from '../../../shared/ai/providerIds';
import {
  CATALOG_PROVIDERS, EMBEDDING_MODEL, MODEL_CATALOG_AS_OF, SUGGESTED_MODELS, effectiveLifecycle, isValidModelId,
} from '../../../shared/ai/modelCatalog';
import { DEFAULT_FAILOVER, isAiRoutingProtectedKey, parseRoutingInput, readStoredRouting } from '../../../shared/ai/modelRouting';
import {
  DEFAULT_CONVERSATION_PROFILE, PROFILE_MIN_SAMPLE, PROFILE_WINDOW_DAYS, conversationCostIrr, conversationCostUsd, conversationsFor,
  perMillionIrr, profileInUse, profileSampleProblem, readStoredProfile, sellUsd, storedProfileQualifies,
  type StoredConversationProfile,
} from '../../../shared/ai/conversationCost';

describe('the catalog', () => {
  it('lists exactly the vendors the AI Runtime can execute', () => {
    expect(CATALOG_PROVIDERS.map((p) => p.id).sort()).toEqual([...AI_PROVIDER_IDS].sort());
  });

  it('names no provider host (Core imports it)', () => {
    const src = readFileSync('shared/ai/modelCatalog.ts', 'utf8');
    expect(src).not.toMatch(/https?:\/\/|\.com\b|\.ai\b|googleapis/);
  });

  it('suggests well-formed, dated prices and never routes a retired model', () => {
    expect(MODEL_CATALOG_AS_OF).toBe('2026-12-16');
    for (const m of SUGGESTED_MODELS) {
      expect(isValidModelId(m.id), m.id).toBe(true);
      if (m.price) {
        expect(m.price.asOf).toBe(MODEL_CATALOG_AS_OF);
        for (const v of [m.price.input, m.price.output, m.price.cachedInput, m.price.embedding].filter(Boolean)) {
          expect(v, m.id).toMatch(/^\d+(\.\d+)?$/);
        }
      }
    }
    const luna = SUGGESTED_MODELS.find((m) => m.id === 'gpt-6-luna')!;
    expect(luna.price).toMatchObject({ input: '0.10', cachedInput: '0.01', output: '0.50' });
    const nano = SUGGESTED_MODELS.find((m) => m.id === 'gpt-5.4-nano')!;
    expect(nano).toMatchObject({ lifecycle: 'deprecated', retiresAt: '2027-04-01', replacement: 'gpt-6-luna' });
    expect(SUGGESTED_MODELS.find((m) => m.id === 'gpt-5-nano')).toMatchObject({ lifecycle: 'retired' });
    expect(SUGGESTED_MODELS.find((m) => m.id === EMBEDDING_MODEL)?.price?.embedding).toBe('0.02');
  });

  it('a shutdown day that has passed reads retired', () => {
    expect(effectiveLifecycle('deprecated', '2027-01-14', '2027-01-14')).toBe('retired');
    expect(effectiveLifecycle('deprecated', '2027-01-14', '2027-01-13')).toBe('deprecated');
    expect(effectiveLifecycle('active', undefined, '2030-01-01')).toBe('active');
  });

  it('refuses model ids that are not one', () => {
    for (const bad of ['', ' gpt', 'gpt 5', 'https://x', 'a'.repeat(200), '../x']) expect(isValidModelId(bad), bad).toBe(false);
    for (const good of ['gpt-6-luna', 'gpt-5.4-nano', 'anthropic/claude-3.5', 'models/gemini-2:latest']) expect(isValidModelId(good), good).toBe(true);
  });
});

describe('routing input', () => {
  it('fills the owner\'s defaults and bounds the budget', () => {
    const ok = parseRoutingInput({ chain: [{ provider: 'openai', model: 'gpt-6-luna' }] });
    expect(ok).toEqual({ ok: true, value: { chain: [{ provider: 'openai', model: 'gpt-6-luna' }], embedding: null, failover: DEFAULT_FAILOVER } });
    expect(DEFAULT_FAILOVER).toEqual({ max_attempts: 3, interactive_deadline_ms: 40000, background_deadline_ms: 90000 });
    expect(parseRoutingInput({ chain: [{ provider: 'openai', model: 'a' }], failover: { max_attempts: 9 } }))
      .toEqual({ ok: false, problem: { code: 'invalid_failover', field: 'failover.max_attempts' } });
    expect(parseRoutingInput({ chain: [{ provider: 'openai', model: 'a' }], embedding: { provider: 'openai', model: 'text-embedding-3-large' } }))
      .toEqual({ ok: false, problem: { code: 'embedding_unsupported', field: 'embedding.model' } });
  });

  it('reads a stored row leniently, never inventing an entry', () => {
    expect(readStoredRouting(null)).toBeNull();
    expect(readStoredRouting({ chain: [{ provider: 'openai', model: 'x' }, { provider: 'nope', model: 'y' }, { provider: 'openai', model: 'x' }, 'junk'] }))
      .toMatchObject({ chain: [{ provider: 'openai', model: 'x' }], embedding: null, failover: DEFAULT_FAILOVER, version: 0 });
  });

  it('protects its keys from the generic runtime-config route', () => {
    expect(isAiRoutingProtectedKey('ai_model_routing')).toBe(true);
    expect(isAiRoutingProtectedKey('ai_conversation_profile')).toBe(true);
    expect(isAiRoutingProtectedKey('default_ai_provider')).toBe(false);
  });
});

describe('cost per conversation', () => {
  it('is profile.input × in + profile.output × out, per 1M tokens (the assumed profile 5,500 / 900)', () => {
    expect(DEFAULT_CONVERSATION_PROFILE).toEqual({ input_tokens: 5500, output_tokens: 900 });
    // nano: 5500 × 0.20 / 1M + 900 × 1.25 / 1M = 0.0011 + 0.001125.
    expect(conversationCostUsd({ input: '0.20', output: '1.25' })).toBe('0.002225');
    // luna: 5500 × 0.10 / 1M + 900 × 0.50 / 1M = 0.00055 + 0.00045.
    expect(conversationCostUsd({ input: '0.10', output: '0.50' })).toBe('0.001');
    // An explicit profile wins: 4000 × 0.20 / 1M + 500 × 1.25 / 1M.
    expect(conversationCostUsd({ input: '0.20', output: '1.25' }, { input_tokens: 4000, output_tokens: 500 })).toBe('0.001425');
    expect(conversationCostUsd({ input: '0.1', output: null })).toBeNull();
  });

  it('in the wallet unit: × FX × multiplier, rounded to a whole Rial; null when anything is missing', () => {
    const irr = conversationCostIrr({ price: { input: '0.20', output: '1.25' }, fxUsdToIrr: '1734042.872597', multiplier: '4' });
    expect(irr).toBe(15433); // 0.002225 × 1734042.872597 × 4 = 15432.98
    // gpt-6-luna, the interim basis: 0.001 × 1734042.872597 × 4 = 6936.17 (WebYar); × 2221000 × 4 = 8884 (RESPOK).
    expect(conversationCostIrr({ price: { input: '0.10', output: '0.50' }, fxUsdToIrr: '1734042.872597', multiplier: '4' })).toBe(6936);
    expect(conversationCostIrr({ price: { input: '0.10', output: '0.50' }, fxUsdToIrr: '2221000', multiplier: '4' })).toBe(8884);
    expect(conversationCostIrr({ price: { input: '0.20', output: '1.25' }, fxUsdToIrr: null, multiplier: '4' })).toBeNull();
    expect(conversationCostIrr({ price: { input: '0.20', output: '1.25' }, fxUsdToIrr: '1', multiplier: null })).toBeNull();
    expect(perMillionIrr('0.10', '1734042.872597', '4')).toBe(693617);
    expect(sellUsd('0.002225', '4')).toBe('0.0089');
  });

  it('conversations a credit pays for', () => {
    // 50,000,000 / 15433 = 3239.8 → 3239 (floored).
    expect(conversationsFor(50_000_000, 15433)).toBe(3239);
    expect(conversationsFor(0, 15433)).toBe(0);
    expect(conversationsFor(1000, null)).toBeNull();
  });
});

/** A measurement that meets the minimum exactly: 300 conversations, 10 workspaces, the largest 75 (25%). */
const AT_MINIMUM = { input_tokens: 6000, output_tokens: 1000, sample_size: 300, workspaces: 10, largest_workspace_conversations: 75 };

/** A stored row (as readStoredProfile reads it) with `over` on top of a qualifying measurement. */
function stored(over: Partial<StoredConversationProfile> = {}): StoredConversationProfile {
  return {
    ...AT_MINIMUM,
    window_days: 30,
    measured_at: '2026-12-17T08:00:00.000Z',
    measured_by: 'u-admin',
    use_for_public_prices: true,
    ...over,
  };
}

describe('the minimum a measured profile needs (profileSampleProblem)', () => {
  it('is 300 conversations from 10 workspaces, none over a quarter', () => {
    expect(PROFILE_MIN_SAMPLE).toEqual({ conversations: 300, workspaces: 10, maxWorkspaceShare: 0.25 });
    expect(Object.isFrozen(PROFILE_MIN_SAMPLE)).toBe(true);
    expect(profileSampleProblem(AT_MINIMUM)).toBeNull();
  });

  it('no_sample: no conversation, an unreadable count, or no tokens', () => {
    for (const n of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(profileSampleProblem({ ...AT_MINIMUM, sample_size: n }), String(n)).toBe('no_sample');
    }
    expect(profileSampleProblem({ ...AT_MINIMUM, input_tokens: 0, output_tokens: 0 })).toBe('no_sample');
    // Tokens not given: only the counts are judged.
    expect(profileSampleProblem({ sample_size: 300, workspaces: 10, largest_workspace_conversations: 75 })).toBeNull();
    expect(profileSampleProblem({ sample_size: 0 })).toBe('no_sample');
  });

  it('sample_too_small: 299 conversations is refused, 300 is enough', () => {
    expect(profileSampleProblem({ ...AT_MINIMUM, sample_size: 299, largest_workspace_conversations: 74 })).toBe('sample_too_small');
    expect(profileSampleProblem({ ...AT_MINIMUM, sample_size: 300 })).toBeNull();
    // The 2026-12-17 measurement: 29 conversations of one workspace. The size is judged first.
    expect(profileSampleProblem({ input_tokens: 5335, output_tokens: 921, sample_size: 29, workspaces: 1, largest_workspace_conversations: 29 }))
      .toBe('sample_too_small');
  });

  it('too_few_workspaces: 9 workspaces is refused, 10 is enough; unknown counts as none', () => {
    expect(profileSampleProblem({ ...AT_MINIMUM, workspaces: 9 })).toBe('too_few_workspaces');
    expect(profileSampleProblem({ ...AT_MINIMUM, workspaces: 10 })).toBeNull();
    expect(profileSampleProblem({ ...AT_MINIMUM, workspaces: undefined })).toBe('too_few_workspaces');
    expect(profileSampleProblem({ ...AT_MINIMUM, workspaces: null })).toBe('too_few_workspaces');
    expect(profileSampleProblem({ ...AT_MINIMUM, workspaces: Number.NaN })).toBe('too_few_workspaces');
  });

  it('workspace_dominates: exactly 25% of the sample is allowed, just over is refused; unknown counts as all', () => {
    expect(profileSampleProblem({ ...AT_MINIMUM, sample_size: 300, largest_workspace_conversations: 75 })).toBeNull();
    expect(profileSampleProblem({ ...AT_MINIMUM, sample_size: 300, largest_workspace_conversations: 76 })).toBe('workspace_dominates');
    expect(profileSampleProblem({ ...AT_MINIMUM, sample_size: 400, largest_workspace_conversations: 100 })).toBeNull();
    expect(profileSampleProblem({ ...AT_MINIMUM, sample_size: 400, largest_workspace_conversations: 101 })).toBe('workspace_dominates');
    expect(profileSampleProblem({ ...AT_MINIMUM, largest_workspace_conversations: undefined })).toBe('workspace_dominates');
    expect(profileSampleProblem({ ...AT_MINIMUM, largest_workspace_conversations: null })).toBe('workspace_dominates');
  });
});

describe('the stored profile (readStoredProfile)', () => {
  it('nothing usable stored is null', () => {
    expect(readStoredProfile(null)).toBeNull();
    expect(readStoredProfile({})).toBeNull();
    expect(readStoredProfile({ input_tokens: 0, output_tokens: 0, sample_size: 400 })).toBeNull();
  });

  it('an old row (saved before the minimum existed): workspaces 0, the largest workspace = the whole sample; never qualifies', () => {
    const old = readStoredProfile({
      input_tokens: 5335, output_tokens: 921, sample_size: 400,
      measured_at: '2026-12-16T20:00:00.000Z', measured_by: 'u-admin', use_for_public_prices: true,
    });
    expect(old).toEqual({
      input_tokens: 5335, output_tokens: 921, window_days: PROFILE_WINDOW_DAYS,
      measured_at: '2026-12-16T20:00:00.000Z', measured_by: 'u-admin',
      sample_size: 400, workspaces: 0, largest_workspace_conversations: 400, use_for_public_prices: true,
    });
    expect(profileSampleProblem(old!)).toBe('too_few_workspaces');
    expect(storedProfileQualifies(old)).toBe(false);
    expect(profileInUse(old)).toEqual({ profile: DEFAULT_CONVERSATION_PROFILE, measured: false });
    // With the workspaces but not the largest: the share rule still refuses it.
    const noLargest = readStoredProfile({ ...old, workspaces: 12, largest_workspace_conversations: undefined });
    expect(noLargest?.largest_workspace_conversations).toBe(400);
    expect(profileSampleProblem(noLargest!)).toBe('workspace_dominates');
    expect(storedProfileQualifies(noLargest)).toBe(false);
  });

  it('a row without a sample reads 0 conversations and the switch off unless it is exactly true', () => {
    expect(readStoredProfile({ input_tokens: 4000, output_tokens: 500 })).toMatchObject({
      sample_size: 0, workspaces: 0, largest_workspace_conversations: 0, measured_at: null, use_for_public_prices: false,
    });
    expect(readStoredProfile({ input_tokens: 4000, output_tokens: 500, use_for_public_prices: 'true' })?.use_for_public_prices).toBe(false);
  });

  it('a qualifying row reads back as written and qualifies', () => {
    const row = readStoredProfile(stored());
    expect(row).toEqual(stored());
    expect(storedProfileQualifies(row)).toBe(true);
  });
});

describe('the profile in use (storedProfileQualifies, profileInUse)', () => {
  it('nothing stored: the assumed profile', () => {
    expect(storedProfileQualifies(null)).toBe(false);
    expect(profileInUse(null)).toEqual({ profile: { input_tokens: 5500, output_tokens: 900 }, measured: false });
  });

  it('the switch off: the assumed profile, even when the measurement qualifies', () => {
    const off = stored({ use_for_public_prices: false });
    expect(storedProfileQualifies(off)).toBe(true);
    expect(profileInUse(off)).toEqual({ profile: DEFAULT_CONVERSATION_PROFILE, measured: false });
  });

  it('the switch on and a qualifying measurement: the measured profile (its tokens only)', () => {
    expect(profileInUse(stored())).toEqual({ profile: { input_tokens: 6000, output_tokens: 1000 }, measured: true });
  });

  it('the switch on but the measurement below the minimum: the assumed profile', () => {
    for (const [label, row] of [
      ['299 conversations', stored({ sample_size: 299, largest_workspace_conversations: 74 })],
      ['9 workspaces', stored({ workspaces: 9 })],
      ['one workspace over a quarter', stored({ largest_workspace_conversations: 76 })],
      ['no conversation', stored({ sample_size: 0 })],
    ] as const) {
      expect(storedProfileQualifies(row), label).toBe(false);
      expect(profileInUse(row), label).toEqual({ profile: DEFAULT_CONVERSATION_PROFILE, measured: false });
    }
  });

  it('the switch on and a qualifying sample that was never measured (no measured_at): the assumed profile', () => {
    const unmeasured = stored({ measured_at: null });
    expect(storedProfileQualifies(unmeasured)).toBe(false);
    expect(profileInUse(unmeasured)).toEqual({ profile: DEFAULT_CONVERSATION_PROFILE, measured: false });
  });
});
