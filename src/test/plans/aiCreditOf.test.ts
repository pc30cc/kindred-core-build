/**
 * The pricing pages' "Monthly AI credit" row (owner, 2026-12-02): a plan's
 * monthly AI credit as an amount plus an estimate of the conversations it
 * pays for (shared/planLimits.ts aiCreditOf, AI_CONVERSATION_COST_IRR).
 */
import { describe, expect, it } from 'vitest';
import { AI_CONVERSATION_COST_IRR, aiConversationsEstimate, aiCreditOf } from '../../../shared/planLimits';

describe('AI_CONVERSATION_COST_IRR', () => {
  it('is the measured cost of one conversation (about 700 Rial a reply, about 7 replies)', () => {
    expect(AI_CONVERSATION_COST_IRR).toBe(5000);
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
    expect(aiCreditOf(1_500_000, 1_000_000)).toEqual({ irr: 1_500_000, usd: 1.5, conversations: 300 });
    // RESPOK at about 2.2 million Rial a dollar: about $2 / $5 / $15.
    expect(aiCreditOf(4_500_000, 2_200_000)).toEqual({ irr: 4_500_000, usd: 2.05, conversations: 900 });
    expect(aiCreditOf(11_000_000, 2_200_000)).toEqual({ irr: 11_000_000, usd: 5, conversations: 2200 });
    expect(aiCreditOf(33_000_000, 2_200_000)).toEqual({ irr: 33_000_000, usd: 15, conversations: 6600 });
    // Rounded half up to the cent, not down.
    expect(aiCreditOf(1_000_000, 3_000_000)?.usd).toBe(0.33);
    expect(aiCreditOf(2_000_000, 3_000_000)?.usd).toBe(0.67);
  });

  it('no usable rate: usd is null, the rest is still there', () => {
    for (const rate of [null, undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(aiCreditOf(5_000_000, rate), String(rate)).toEqual({ irr: 5_000_000, usd: null, conversations: 1000 });
    }
  });

  it('an amount that would read $0 is null, never "$0"', () => {
    expect(aiCreditOf(1000, 2_200_000)).toEqual({ irr: 1000, usd: null, conversations: 10 });
    expect(aiCreditOf(22_000, 2_200_000)?.usd).toBe(0.01);
  });
});
