/** What a save carries (src/lib/changedPart.ts): only what the form changed, over what is stored by then. */
import { describe, expect, it } from 'vitest';
import { changedPart, withMyChanges } from '@/lib/changedPart';

describe('the changed part of a form', () => {
  const seen = { name: 'Pro', prices: { USD: { monthly: 1, yearly: 10 }, IRR: { monthly: 5, yearly: 50 } }, limits: { a: 1, b: 2 }, tags: ['x'] };

  it('is the fields that moved, whatever the order of their keys', () => {
    expect(changedPart(seen, { ...seen, prices: { IRR: { yearly: 50, monthly: 5 }, USD: { yearly: 10, monthly: 1 } }, tags: ['x'] })).toEqual({});
    expect(changedPart(seen, { ...seen, name: 'Pro 2', tags: ['x', 'y'] })).toEqual({ name: 'Pro 2', tags: ['x', 'y'] });
    expect(changedPart({ note: null }, { note: '' })).toEqual({ note: '' });
  });

  it('takes the rest of an object from what is stored now', () => {
    const stored = { ...seen, name: 'Renamed', prices: { USD: { monthly: 3, yearly: 30 }, IRR: { monthly: 5, yearly: 50 } }, limits: { a: 1, b: 9, c: 4 } };
    expect(changedPart(seen, { ...seen, prices: { ...seen.prices, IRR: { monthly: 6, yearly: 50 } } }, stored))
      .toEqual({ prices: { USD: { monthly: 3, yearly: 30 }, IRR: { monthly: 6, yearly: 50 } } });
    // A key taken out here is out; one added elsewhere stays.
    expect(changedPart(seen, { ...seen, limits: { b: 2 } }, stored)).toEqual({ limits: { b: 9, c: 4 } });
  });

  it('leaves what it was given as it was', () => {
    const stored = { limits: { a: 1 } };
    expect(withMyChanges({ limits: { a: 1 } }, { limits: { a: 2 } }, stored)).toEqual({ limits: { a: 2 } });
    expect(stored).toEqual({ limits: { a: 1 } });
  });
});
