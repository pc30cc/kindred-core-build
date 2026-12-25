// @vitest-environment node
/** What the widget may say about how fast the team replies (shared/replyEstimate.ts). */
import { describe, expect, it } from 'vitest';
import {
  openHourSlots, publicReplyEstimate, replyEstimateFor, replyEstimateMinutes, replyEstimateTimeZone, type ReplyEstimateRow,
} from '../../../shared/replyEstimate';

const row = (over: Partial<ReplyEstimateRow> = {}): ReplyEstimateRow => ({
  department_id: null, comparable: true, sample: 40, answered: 36, median_seconds: 240, ...over,
});

describe('publicReplyEstimate', () => {
  it('rounds the median up to a step, never down, and says nothing past an hour', () => {
    expect([0, 300, 301, 600, 899, 1800, 3600, 3601, null, -1, Number.NaN].map((s) => replyEstimateMinutes(s)))
      .toEqual([5, 5, 10, 10, 15, 30, 60, null, null, null, null]);
  });

  it('needs 20 conversations; comparable hours decide alone once they have them', () => {
    expect(publicReplyEstimate([row({ sample: 19 })])).toBeNull();
    expect(publicReplyEstimate([row({ sample: 20 })])).toEqual({ minutes: 5 });
    expect(publicReplyEstimate([row({ sample: 19 }), row({ comparable: false, median_seconds: 1000 })])).toEqual({ minutes: 30 });
    // A slow hour is not described by the quiet ones.
    expect(publicReplyEstimate([row({ median_seconds: 9000 }), row({ comparable: false, median_seconds: 60 })])).toBeNull();
    // Half or more unanswered: the database gives no median.
    expect(publicReplyEstimate([row({ answered: 20, median_seconds: null })])).toBeNull();
    expect(publicReplyEstimate([])).toBeNull();
  });

  it('a department has its own number; a slow one keeps the usual line, one with too few takes the workspace’s', () => {
    const estimate = publicReplyEstimate([
      row(),
      row({ department_id: 'same' }),
      row({ department_id: 'slow', median_seconds: 8000 }),
      row({ department_id: 'own', median_seconds: 700 }),
      row({ department_id: 'few', sample: 3, median_seconds: 7000 }),
    ]);
    expect(estimate).toEqual({ minutes: 5, departments: { own: 15, slow: 0 } });
    expect(replyEstimateFor(estimate, null)).toBe(5);
    expect(replyEstimateFor(estimate, 'own')).toBe(15);
    expect(replyEstimateFor(estimate, 'slow')).toBeNull();
    expect(replyEstimateFor(estimate, 'few')).toBe(5);
    expect(replyEstimateFor(estimate, 'constructor')).toBe(5);
    expect(replyEstimateFor(null, 'own')).toBeNull();
    // The workspace as a whole slow, one department quick.
    const quick = publicReplyEstimate([row({ median_seconds: 8000 }), row({ department_id: 'own' })]);
    expect(quick).toEqual({ departments: { own: 5 } });
    expect(replyEstimateFor(quick, 'other')).toBeNull();
  });
});

describe('the hours it compares', () => {
  it('an hour at least half open is one; no hours is always open', () => {
    expect(openHourSlots(null)).toBeNull();
    expect(openHourSlots({ enabled: false, weekly: {} })).toBeNull();
    expect(openHourSlots({ enabled: true, weekly: {
      sun: [{ from: '09:00', to: '11:30' }], sat: [{ from: '22:31', to: '23:59' }, { from: 'x', to: '10:00' }],
    } })).toEqual([9, 10, 11, 167]);
    expect(openHourSlots({ enabled: true, weekly: {} })).toEqual([]);
  });

  it('in the business hours’ time zone, else the platform’s', () => {
    expect(replyEstimateTimeZone({ timezone: 'Europe/Istanbul' }, 'Asia/Tehran')).toBe('Europe/Istanbul');
    expect(replyEstimateTimeZone({ timezone: 'Nowhere/Land' }, 'Asia/Tehran')).toBe('Asia/Tehran');
    expect(replyEstimateTimeZone(null, '')).toBe('UTC');
  });
});
