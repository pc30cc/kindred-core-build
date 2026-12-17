/**
 * The pricing pages' "Monthly AI credit" row (owner, 2026-12-02): a plan's
 * monthly AI credit as an amount plus an estimate of the conversations it
 * pays for (shared/planLimits.ts aiCreditOf).
 *
 * Since PR 4 (2026-12-16, docs/design/2026-12-16-ai-models.md §2.10) the
 * estimate follows a basis, the cost of one conversation with the effective
 * model (shared/ai/conversationCost.ts conversationCostIrr: rate card × FX ×
 * sell multiplier × token profile); AI_CONVERSATION_COST_IRR is the fallback
 * basis, and the answer says which one it used (cost_per_conversation_irr,
 * model). Since 2026-12-17 (owner: an interim basis of about 7,000 Rial a
 * conversation) the fallback is 7000 and the assumed profile 5,500 input /
 * 900 output tokens: gpt-6-luna at ×4 is 6,936 Rial on WebYar and 8,884 on
 * RESPOK.
 */
import { describe, expect, it } from 'vitest';
import {
  AI_CONVERSATION_COST_IRR,
  FALLBACK_CONVERSATION_BASIS,
  aiConversationsEstimate,
  aiCreditOf,
} from '../../../shared/planLimits';
import { DEFAULT_CONVERSATION_PROFILE, conversationCostIrr } from '../../../shared/ai/conversationCost';

/** The fixed fallback's extra fields. */
const FIXED = { cost_per_conversation_irr: 7000, model: null };

/** Each edition's USD→IRR rate and the multiplier of the 2026-12-17 rollout. */
const WEBYAR_FX = '1734042.872597';
const RESPOK_FX = '2221000';
const LUNA = { input: '0.10', output: '0.50' };

describe('AI_CONVERSATION_COST_IRR', () => {
  it('is the interim fallback cost of one conversation: 7000 Rial (owner, 2026-12-17)', () => {
    expect(AI_CONVERSATION_COST_IRR).toBe(7000);
    expect(FALLBACK_CONVERSATION_BASIS).toEqual({ costIrr: 7000, modelDisplayName: null });
  });
});

describe('the interim basis (owner, 2026-12-17)', () => {
  it('the assumed profile is 5,500 input / 900 output tokens', () => {
    expect(DEFAULT_CONVERSATION_PROFILE).toEqual({ input_tokens: 5500, output_tokens: 900 });
  });

  it('gpt-6-luna at the assumed profile and ×4 is 6,936 Rial on WebYar and 8,884 on RESPOK', () => {
    // 5500 × 0.10 / 1M + 900 × 0.50 / 1M = 0.00055 + 0.00045 = 0.001 USD.
    // × 1734042.872597 × 4 = 6936.17 → 6936; × 2221000 × 4 = 8884.
    expect(conversationCostIrr({ price: LUNA, fxUsdToIrr: WEBYAR_FX, multiplier: '4' })).toBe(6936);
    expect(conversationCostIrr({ price: LUNA, fxUsdToIrr: RESPOK_FX, multiplier: '4' })).toBe(8884);
    // The profile omitted or null is the assumed one.
    expect(conversationCostIrr({ price: LUNA, fxUsdToIrr: WEBYAR_FX, multiplier: '4', profile: null })).toBe(6936);
    expect(conversationCostIrr({ price: LUNA, fxUsdToIrr: WEBYAR_FX, multiplier: '4', profile: DEFAULT_CONVERSATION_PROFILE })).toBe(6936);
  });

  it('the plans\' credits at those bases', () => {
    const webyar = { costIrr: 6936, modelDisplayName: 'GPT-6 Luna' };
    const respok = { costIrr: 8884, modelDisplayName: 'GPT-6 Luna' };
    // [credit IRR, basis, conversations]: 1.5M / 6936 = 216.3 → 200; 5M / 6936 = 720.9 → 700;
    // 20M / 6936 = 2883.5 → 2900; 4.5M / 8884 = 506.5 → 500; 11M / 8884 = 1238.2 → 1200;
    // 33M / 8884 = 3714.5 → 3700.
    const table: Array<[number, typeof webyar, number]> = [
      [1_500_000, webyar, 200],
      [5_000_000, webyar, 700],
      [20_000_000, webyar, 2900],
      [4_500_000, respok, 500],
      [11_000_000, respok, 1200],
      [33_000_000, respok, 3700],
    ];
    for (const [irr, basis, n] of table) {
      expect(aiCreditOf(irr, null, basis), `${irr}@${basis.costIrr}`).toEqual({
        irr, usd: null, conversations: n, cost_per_conversation_irr: basis.costIrr, model: { display_name: 'GPT-6 Luna' },
      });
    }
  });
});

describe('aiConversationsEstimate', () => {
  it('rounds to a friendly number at the 7000 fallback: nearest 10 below 100, 50 below 1000, else 100', () => {
    const table: Array<[number, number]> = [
      // [credit IRR, conversations]; raw = credit / 7000.
      // WebYar's Human + AI plans: 214.3, 714.3, 2857.1.
      [1_500_000, 200],
      [5_000_000, 700],
      [20_000_000, 2900],
      // RESPOK's: 642.9, 1571.4, 4714.3.
      [4_500_000, 650],
      [11_000_000, 1600],
      [33_000_000, 4700],
      // Below 100: the nearest 10 (24 → 20, 25 → 30 half up, 26 → 30, 94 → 90, 99.4 → 100).
      [168_000, 20],
      [174_999, 20],
      [175_000, 30],
      [182_000, 30],
      [658_000, 90],
      [695_800, 100],
      // 100 to 999: the nearest 50 (100, 124, 126, 324, 326, 998).
      [700_000, 100],
      [868_000, 100],
      [882_000, 150],
      [2_268_000, 300],
      [2_282_000, 350],
      [6_986_000, 1000],
      // 1000 and up: the nearest 100 (1048, 1052, 17636.7).
      [7_336_000, 1000],
      [7_364_000, 1100],
      [123_456_789, 17600],
    ];
    for (const [irr, n] of table) expect(aiConversationsEstimate(irr), String(irr)).toBe(n);
  });

  it('any credit is at least 10 conversations', () => {
    // Up to 14.99 conversations' worth at 7000 rounds to 10 (or 0, lifted to 10); 15 is 20.
    for (const irr of [1, 1000, 7000, 34_999, 35_000, 70_000, 104_999]) expect(aiConversationsEstimate(irr), String(irr)).toBe(10);
    expect(aiConversationsEstimate(105_000)).toBe(20);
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
    expect(aiCreditOf(1_500_000, 1_000_000)).toEqual({ irr: 1_500_000, usd: 1.5, conversations: 200, ...FIXED });
    // RESPOK at about 2.2 million Rial a dollar: about $2 / $5 / $15.
    expect(aiCreditOf(4_500_000, 2_200_000)).toEqual({ irr: 4_500_000, usd: 2.05, conversations: 650, ...FIXED });
    expect(aiCreditOf(11_000_000, 2_200_000)).toEqual({ irr: 11_000_000, usd: 5, conversations: 1600, ...FIXED });
    expect(aiCreditOf(33_000_000, 2_200_000)).toEqual({ irr: 33_000_000, usd: 15, conversations: 4700, ...FIXED });
    // Rounded half up to the cent, not down.
    expect(aiCreditOf(1_000_000, 3_000_000)?.usd).toBe(0.33);
    expect(aiCreditOf(2_000_000, 3_000_000)?.usd).toBe(0.67);
  });

  it('no usable rate: usd is null, the rest is still there', () => {
    for (const rate of [null, undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(aiCreditOf(5_000_000, rate), String(rate)).toEqual({ irr: 5_000_000, usd: null, conversations: 700, ...FIXED });
    }
  });

  it('an amount that would read $0 is null, never "$0"', () => {
    expect(aiCreditOf(1000, 2_200_000)).toEqual({ irr: 1000, usd: null, conversations: 10, ...FIXED });
    expect(aiCreditOf(22_000, 2_200_000)?.usd).toBe(0.01);
  });
});

describe('aiCreditOf: the basis', () => {
  it('without a basis, and with the fallback, answers at 7000 Rial with no model', () => {
    // 5,000,000 / 7000 = 714.3 → 700.
    expect(aiCreditOf(5_000_000, null)).toEqual({ irr: 5_000_000, usd: null, conversations: 700, ...FIXED });
    expect(aiCreditOf(5_000_000, null, FALLBACK_CONVERSATION_BASIS)).toEqual(aiCreditOf(5_000_000, null));
  });

  it('a model basis counts at its cost and names the model', () => {
    expect(aiCreditOf(5_000_000, 2_200_000, { costIrr: 2500, modelDisplayName: 'GPT-6 Luna' })).toEqual({
      irr: 5_000_000, usd: 2.27, conversations: 2000, cost_per_conversation_irr: 2500, model: { display_name: 'GPT-6 Luna' },
    });
  });

  it('an unusable cost falls back to 7000 and drops the model', () => {
    for (const cost of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(aiCreditOf(5_000_000, null, { costIrr: cost, modelDisplayName: 'X' }), String(cost)).toEqual({
        irr: 5_000_000, usd: null, conversations: 700, ...FIXED,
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
    // No cost: the 7000 fallback (5,000,000 / 7000 = 714.3 → 700).
    expect(aiConversationsEstimate(5_000_000, null)).toBe(700);
  });
});

describe('the cost formula (conversationCostIrr)', () => {
  // USD = in_tokens × in/1M + out_tokens × out/1M; IRR = USD × FX × multiplier, rounded to a whole Rial.
  const table: Array<{ label: string; input: string; output: string; fx: string; mult: string; profile: [number, number]; irr: number }> = [
    // gpt-5.4-nano (0.20 / 1.25) at WebYar's FX and ×4, the assumed profile 5500/900:
    // 0.0011 + 0.001125 = 0.002225 USD × 1734042.872597 × 4 = 15432.98 → 15433.
    { label: 'nano, WebYar', input: '0.20', output: '1.25', fx: '1734042.872597', mult: '4', profile: [5500, 900], irr: 15433 },
    // gpt-6-luna (0.10 / 0.50): 0.00055 + 0.00045 = 0.001 × 1734042.872597 × 4 = 6936.17 → 6936.
    { label: 'luna, WebYar', input: '0.10', output: '0.50', fx: '1734042.872597', mult: '4', profile: [5500, 900], irr: 6936 },
    // RESPOK's FX 2221000: 0.001 × 2221000 × 4 = 8884.
    { label: 'luna, RESPOK', input: '0.10', output: '0.50', fx: '2221000', mult: '4', profile: [5500, 900], irr: 8884 },
    // A measured profile 12000/900: 0.0012 + 0.00045 = 0.00165 × 2221000 × 4 = 14658.6 → 14659.
    { label: 'luna, measured', input: '0.10', output: '0.50', fx: '2221000', mult: '4', profile: [12000, 900], irr: 14659 },
    // The former assumption 4000/500: 0.0004 + 0.00025 = 0.00065 × 1734042.872597 × 4 = 4508.51 → 4509 (half up).
    { label: 'luna, 4000/500', input: '0.10', output: '0.50', fx: '1734042.872597', mult: '4', profile: [4000, 500], irr: 4509 },
    // Multiplier 1, a whole FX: 0.002225 × 1000000 = 2225.
    { label: 'nano, ×1', input: '0.20', output: '1.25', fx: '1000000', mult: '1', profile: [5500, 900], irr: 2225 },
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
