/** The week as the panel lists it (src/lib/weekOrder.ts): Saturday first in Persian, Monday first in the others. */
import { describe, expect, it } from 'vitest';
import { weekOrder, weekdayNumber } from '@/lib/weekOrder';

describe('weekOrder', () => {
  it('starts on Saturday in Persian and on Monday elsewhere', () => {
    expect(weekOrder('fa')).toEqual(['sat', 'sun', 'mon', 'tue', 'wed', 'thu', 'fri']);
    for (const locale of ['en', 'tr']) expect(weekOrder(locale)).toEqual(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
  });
  it('a day keeps its number whatever the order', () => {
    for (const locale of ['fa', 'en']) {
      expect(Object.fromEntries(weekOrder(locale).map((d) => [d, weekdayNumber(d)])))
        .toEqual({ sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 });
    }
  });
});
