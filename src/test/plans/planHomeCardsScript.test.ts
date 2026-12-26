/**
 * scripts/plan-home-cards.mts: which plans it takes and what it would store.
 * The writes themselves run on a real database in
 * src/test/integration/planHomeCards.pg.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { getCapability } from '../../../server/services/billing/capabilityRegistry';
import { HOME_CARDS_KEY, parseArgs, skippedBecause, withHomeCards, type PlanRow } from '../../../scripts/plan-home-cards.mts';

const plan = (over: Partial<PlanRow> = {}): PlanRow => ({
  id: 'p1', slug: 'any', is_active: true, is_free: false, is_hidden: false,
  prices: { USD: { monthly: 19, yearly: 190 }, IRR: { monthly: 4_900_000, yearly: 0 } }, entitlements: { chat: true }, ...over,
});

describe('which plans', () => {
  it.each([
    ['a paid plan', {}, null],
    ['one whose name says free', { slug: 'free' }, null],
    ['a yearly price alone', { prices: { USD: { monthly: null, yearly: 190 } } }, null],
    ['the free plan', { is_free: true }, 'free'],
    ['one switched off', { is_active: false }, 'not active'],
    ['no price', { prices: { USD: { monthly: 0, yearly: 0 } } }, 'no price'],
    ['no prices at all', { prices: null }, 'no price'],
    ['a price in the other brand\'s currency only', { prices: { IRR: { monthly: 4_900_000, yearly: 0 } } }, 'no price'],
    ['a hidden one', { is_hidden: true }, 'hidden (--include-hidden)'],
  ] as Array<[string, Partial<PlanRow>, string | null]>)('%s', (_what, over, why) => {
    expect(skippedBecause(plan(over), { edition: 'international' })).toBe(why);
  });

  it('hidden ones only when asked for, and never a free or switched off one with them', () => {
    const options = { edition: 'international' as const, includeHidden: true };
    expect(skippedBecause(plan({ is_hidden: true }), options)).toBeNull();
    expect(skippedBecause(plan({ is_hidden: true, is_free: true }), options)).toBe('free');
    expect(skippedBecause(plan({ is_hidden: true, is_active: false }), options)).toBe('not active');
  });
});

describe('what it stores', () => {
  it('is what was stored plus the one key, and nothing when it is on', () => {
    const stored = { chat: true, ai_assistant: false, something_unknown: { kept: [1] } };
    expect(withHomeCards(stored)).toEqual({ ...stored, widget_home_cards: true });
    expect(stored).not.toHaveProperty('widget_home_cards');
    expect(withHomeCards({ chat: true, widget_home_cards: false })).toEqual({ chat: true, widget_home_cards: true });
    expect(withHomeCards(null)).toEqual({ widget_home_cards: true });
    expect(withHomeCards({ widget_home_cards: true })).toBeNull();
  });

  it('is a key the plan editor knows', () => {
    expect(getCapability(HOME_CARDS_KEY)).toMatchObject({ type: 'feature', defaultValue: false, planConfigurable: true });
  });
});

it('the command line: a dry run unless told, and no argument it does not know', () => {
  expect(parseArgs([])).toEqual({});
  expect(parseArgs(['--apply', '--actor= abc ', '--include-hidden'])).toEqual({ apply: true, actor: 'abc', includeHidden: true });
  expect(() => parseArgs(['--aply'])).toThrow('unknown argument --aply');
});
