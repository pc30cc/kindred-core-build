/**
 * The pricing pages' "Monthly AI credit" row (owner, 2026-12-02): a plan's
 * monthly AI credit as an amount plus an estimate of the conversations it
 * pays for (shared/planLimits.ts aiCreditOf).
 *
 * Since PR 4 (2026-12-16, docs/design/2026-12-16-ai-models.md §2.10) the
 * estimate follows a basis, the cost of one conversation with the effective
 * model (shared/ai/conversationCost.ts conversationCostIrr: rate card × FX ×
 * sell multiplier × token profile); AI_CONVERSATION_COST_IRR (5000) is the
 * fallback basis, and the answer says which one it used
 * (cost_per_conversation_irr, model).
 */
import { describe, expect, it } from 'vitest';
import {
  AI_CONVERSATION_COST_IRR,
  FALLBACK_CONVERSATION_BASIS,
  aiConversationsEstimate,
  aiCreditOf,
} from '../../../shared/planLimits';
import { conversationCostIrr } from '../../../shared/ai/conversationCost';

/** The fixed fallback's extra fields. */
const FIXED = { cost_per_conversation_irr: 5000, model: null };

describe('AI_CONVERSATION_COST_IRR', () => {
  it('is the fallback cost of one conversation (about 700 Rial a reply, about 7 replies)', () => {
    expect(AI_CONVERSATION_COST_IRR).toBe(5000);
    expect(FALLBACK_CONVERSATION_BASIS).toEqual({ costIrr: 5000, modelDisplayName: null });
  });
});

describe('aiConversationsEstimate', () => {
  it('rounds to a friendly number: nearest 10 below 100, 50 below 1000, else 100', () => {
    const table: Array<[number, number]> = [
      // WebYar's Human + AI plans.
      [1_500_000, 300],
      [5_000_000, 1000],
      [20_000_000, 4000],
      // RESPOK's.
      [4_500_000, 900],
      [11_000_000, 2200],
      [33_000_000, 6600],
      // Below 100: the nearest 10.
      [100_000, 20],
      [120_000, 20],
      [130_000, 30],
      [470_000, 90],
      [497_000, 100],
      // 100 to 999: the nearest 50.
      [500_000, 100],
      [620_000, 100],
      [630_000, 150],
      [1_620_000, 300],
      [1_630_000, 350],
      [4_990_000, 1000],
      // 1000 and up: the nearest 100.
      [5_240_000, 1000],
      [5_260_000, 1100],
      [123_456_789, 24700],
    ];
    for (const [irr, n] of table) expect(aiConversationsEstimate(irr), String(irr)).toBe(n);
  });

  it('any credit is at least 10 conversations', () => {
    for (const irr of [1, 1000, 5000, 24_999, 25_000, 50_000]) expect(aiConversationsEstimate(irr), String(irr)).toBe(10);
    expect(aiConversationsEstimate(75_000)).toBe(20);
  });

  it('no credit, or an unreadable one, is 0', () => {
    for (const irr of [0, -5000, Number.NaN, Number.POSITIVE_INFINITY]) expect(aiConversationsEstimate(irr), String(irr)).toBe(0);
  });
});

describe('aiCreditOf', () => {
  it('a plan with no credit (or an unreadable one) has none', () => {
    for (const irr of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(aiCreditOf(irr, 1_000_000), String(irr)).toBeNull();
      expect(aiCreditOf(irr, null), String(irr)).toBeNull();
    }
  });

  it('the amount in Rial, in dollars at the wallet rate (2 decimals) and the conversations', () => {
    expect(aiCreditOf(1_500_000, 1_000_000)).toEqual({ irr: 1_500_000, usd: 1.5, conversations: 300, ...FIXED });
    // RESPOK at about 2.2 million Rial a dollar: about $2 / $5 / $15.
    expect(aiCreditOf(4_500_000, 2_200_000)).toEqual({ irr: 4_500_000, usd: 2.05, conversations: 900, ...FIXED });
    expect(aiCreditOf(11_000_000, 2_200_000)).toEqual({ irr: 11_000_000, usd: 5, conversations: 2200, ...FIXED });
    expect(aiCreditOf(33_000_000, 2_200_000)).toEqual({ irr: 33_000_000, usd: 15, conversations: 6600, ...FIXED });
    // Rounded half up to the cent, not down.
    expect(aiCreditOf(1_000_000, 3_000_000)?.usd).toBe(0.33);
    expect(aiCreditOf(2_000_000, 3_000_000)?.usd).toBe(0.67);
  });

  it('no usable rate: usd is null, the rest is still there', () => {
    for (const rate of [null, undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(aiCreditOf(5_000_000, rate), String(rate)).toEqual({ irr: 5_000_000, usd: null, conversations: 1000, ...FIXED });
    }
  });

  it('an amount that would read $0 is null, never "$0"', () => {
    expect(aiCreditOf(1000, 2_200_000)).toEqual({ irr: 1000, usd: null, conversations: 10, ...FIXED });
    expect(aiCreditOf(22_000, 2_200_000)?.usd).toBe(0.01);
  });
});

describe('aiCreditOf: the basis', () => {
  it('without a basis, and with the fallback, answers at 5000 Rial with no model', () => {
    expect(aiCreditOf(5_000_000, null)).toEqual({ irr: 5_000_000, usd: null, conversations: 1000, ...FIXED });
    expect(aiCreditOf(5_000_000, null, FALLBACK_CONVERSATION_BASIS)).toEqual(aiCreditOf(5_000_000, null));
  });

  it('a model basis counts at its cost and names the model', () => {
    expect(aiCreditOf(5_000_000, 2_200_000, { costIrr: 2500, modelDisplayName: 'GPT-6 Luna' })).toEqual({
      irr: 5_000_000, usd: 2.27, conversations: 2000, cost_per_conversation_irr: 2500, model: { display_name: 'GPT-6 Luna' },
    });
  });

  it('an unusable cost falls back to 5000 and drops the model', () => {
    for (const cost of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(aiCreditOf(5_000_000, null, { costIrr: cost, modelDisplayName: 'X' }), String(cost)).toEqual({
        irr: 5_000_000, usd: null, conversations: 1000, ...FIXED,
      });
    }
  });

  it('the estimate at a cost keeps the friendly rounding', () => {
    const table: Array<[number, number, number]> = [
      // [credit IRR, cost IRR, conversations]
      [5_000_000, 2500, 2000],
      [5_000_000, 1234, 4100],
      [1_500_000, 7000, 200],
      [1_500_000, 40_000, 40],
      [100_000, 50_000, 10],
      [33_000_000, 3469, 9500],
    ];
    for (const [irr, cost, n] of table) expect(aiConversationsEstimate(irr, cost), `${irr}@${cost}`).toBe(n);
    expect(aiConversationsEstimate(5_000_000, null)).toBe(1000);
  });
});

describe('the cost formula (conversationCostIrr)', () => {
  // USD = in_tokens × in/1M + out_tokens × out/1M; IRR = USD × FX × multiplier, rounded to a whole Rial.
  const table: Array<{ label: string; input: string; output: string; fx: string; mult: string; profile: [number, number]; irr: number }> = [
    // gpt-5.4-nano (0.20 / 1.25) at WebYar's FX and ×4, default profile 4000/500:
    // 0.0008 + 0.000625 = 0.001425 USD × 1734042.872597 × 4 = 9884.04 → 9884.
    { label: 'nano, WebYar', input: '0.20', output: '1.25', fx: '1734042.872597', mult: '4', profile: [4000, 500], irr: 9884 },
    // gpt-6-luna (0.10 / 0.50): 0.0004 + 0.00025 = 0.00065 × 1734042.872597 × 4 = 4508.51 → 4509.
    { label: 'luna, WebYar', input: '0.10', output: '0.50', fx: '1734042.872597', mult: '4', profile: [4000, 500], irr: 4509 },
    // RESPOK's FX 2221000: 0.00065 × 2221000 × 4 = 5774.6 → 5775.
    { label: 'luna, RESPOK', input: '0.10', output: '0.50', fx: '2221000', mult: '4', profile: [4000, 500], irr: 5775 },
    // A measured profile 12000/900: 0.0012 + 0.00045 = 0.00165 × 2221000 × 4 = 14658.6 → 14659.
    { label: 'luna, measured', input: '0.10', output: '0.50', fx: '2221000', mult: '4', profile: [12000, 900], irr: 14659 },
    // Multiplier 1, a whole FX: 0.001425 × 1000000 = 1425.
    { label: 'nano, ×1', input: '0.20', output: '1.25', fx: '1000000', mult: '1', profile: [4000, 500], irr: 1425 },
  ];
  for (const row of table) {
    it(row.label, () => {
      expect(conversationCostIrr({
        price: { input: row.input, output: row.output },
        fxUsdToIrr: row.fx,
        multiplier: row.mult,
        profile: { input_tokens: row.profile[0], output_tokens: row.profile[1] },
      })).toBe(row.irr);
    });
  }

  it('anything missing answers null (the caller keeps the fallback)', () => {
    const ok = { price: { input: '0.1', output: '0.5' }, fxUsdToIrr: '2221000', multiplier: '4' };
    expect(conversationCostIrr({ ...ok, price: { input: null, output: '0.5' } })).toBeNull();
    expect(conversationCostIrr({ ...ok, fxUsdToIrr: null })).toBeNull();
    expect(conversationCostIrr({ ...ok, multiplier: null })).toBeNull();
    expect(conversationCostIrr({ ...ok, multiplier: '0' })).toBeNull();
  });
});
