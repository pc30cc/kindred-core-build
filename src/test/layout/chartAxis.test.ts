/** The value axis of a chart shows its numbers whole: wide enough for them, with no margin cutting into it. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { valueAxisWidth } from '@/lib/chartAxis';

describe('the value axis of the panel charts', () => {
  it('has room for every digit of a number of one to five digits', () => {
    for (const top of [0, 9, 13, 99, 480, 7_500, 98_000]) {
      const digits = String(top).length;
      // Recharts sets the label 8 px from the plot; a digit of the panel's fonts is about 0.6 of its size.
      expect(valueAxisWidth([1, top], 10) - 8, String(top)).toBeGreaterThanOrEqual(digits * 6);
    }
    expect(valueAxisWidth([], 10)).toBeLessThan(40);
    // 0 to 12 for a top of 9: the scale has a digit more than the data.
    expect(valueAxisWidth([9], 10)).toBe(valueAxisWidth([13], 10));
  });

  it('no chart pulls its axis out of the drawing', () => {
    const found = ['pages', 'components', 'features', 'themes'].flatMap((dir) =>
      (readdirSync(join('src', dir), { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx')).map((f) => join('src', dir, f)))
      .filter((file) => /margin=\{\{[^}]*left: *-/.test(readFileSync(file, 'utf8')));
    expect(found).toEqual([]);
  });
});
