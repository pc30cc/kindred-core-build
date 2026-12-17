/**
 * shared/ai/modelCatalog.ts, shared/ai/modelRouting.ts and
 * shared/ai/conversationCost.ts: the catalog's vendors are exactly the
 * runtime's, it names no host, its suggested prices are well formed and
 * dated, the routing input is validated, and the cost per conversation is
 * the documented formula (fixed-point, no float drift).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { AI_PROVIDER_IDS } from '../../../shared/ai/providerIds';
import {
  CATALOG_PROVIDERS, EMBEDDING_MODEL, MODEL_CATALOG_AS_OF, SUGGESTED_MODELS, effectiveLifecycle, isValidModelId,
} from '../../../shared/ai/modelCatalog';
import { DEFAULT_FAILOVER, isAiRoutingProtectedKey, parseRoutingInput, readStoredRouting } from '../../../shared/ai/modelRouting';
import {
  DEFAULT_CONVERSATION_PROFILE, conversationCostIrr, conversationCostUsd, conversationsFor, perMillionIrr, sellUsd,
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
  it('is profile.input × in + profile.output × out, per 1M tokens', () => {
    expect(DEFAULT_CONVERSATION_PROFILE).toEqual({ input_tokens: 4000, output_tokens: 500 });
    expect(conversationCostUsd({ input: '0.20', output: '1.25' })).toBe('0.001425');
    expect(conversationCostUsd({ input: '0.10', output: '0.50' })).toBe('0.00065');
    expect(conversationCostUsd({ input: '0.1', output: null })).toBeNull();
  });

  it('in the wallet unit: × FX × multiplier, rounded to a whole Rial; null when anything is missing', () => {
    const irr = conversationCostIrr({ price: { input: '0.20', output: '1.25' }, fxUsdToIrr: '1734042.872597', multiplier: '4' });
    expect(irr).toBe(9884); // 0.001425 × 1734042.872597 × 4 = 9884.04
    expect(conversationCostIrr({ price: { input: '0.20', output: '1.25' }, fxUsdToIrr: null, multiplier: '4' })).toBeNull();
    expect(conversationCostIrr({ price: { input: '0.20', output: '1.25' }, fxUsdToIrr: '1', multiplier: null })).toBeNull();
    expect(perMillionIrr('0.10', '1734042.872597', '4')).toBe(693617);
    expect(sellUsd('0.001425', '4')).toBe('0.0057');
  });

  it('conversations a credit pays for', () => {
    expect(conversationsFor(50_000_000, 9884)).toBe(5058);
    expect(conversationsFor(0, 9884)).toBe(0);
    expect(conversationsFor(1000, null)).toBeNull();
  });
});
