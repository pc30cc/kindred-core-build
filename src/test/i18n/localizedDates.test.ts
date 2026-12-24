/**
 * The panel's Date methods (src/lib/date.ts, installLocalizedDateDefaults)
 * keep the language's own rule for what is left out: a call that names no
 * date or time part gets the method's usual ones, whatever else it asks for
 * (a zone, a 24-hour clock); a call that names one gets what it names.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installLocalizedDateDefaults, setAppCalendar } from '@/lib/date';

const AT = new Date('2026-12-17T03:00:12Z');
type Method = 'toLocaleString' | 'toLocaleDateString' | 'toLocaleTimeString';
const zone = { timeZone: 'Asia/Tehran' };
const CASES: Array<[Method, string, Intl.DateTimeFormatOptions]> = [
  ['toLocaleString', 'en-GB', zone],
  ['toLocaleString', 'fa-IR', zone],
  ['toLocaleString', 'en-US', { ...zone, hour12: false }],
  ['toLocaleString', 'en-GB', { ...zone, hour: undefined }],
  ['toLocaleString', 'en-GB', { ...zone, hour: '2-digit', minute: '2-digit' }],
  ['toLocaleString', 'en-GB', { ...zone, month: 'short', day: 'numeric' }],
  ['toLocaleString', 'en-GB', { ...zone, dateStyle: 'short', timeStyle: 'short' }],
  ['toLocaleDateString', 'en-GB', zone],
  ['toLocaleDateString', 'en-GB', { ...zone, weekday: 'short' }],
  ['toLocaleDateString', 'en-GB', { ...zone, hour: '2-digit' }],
  ['toLocaleDateString', 'en-GB', { ...zone, dateStyle: 'medium' }],
  ['toLocaleTimeString', 'en-GB', zone],
  ['toLocaleTimeString', 'en-GB', { ...zone, hour12: true }],
  ['toLocaleTimeString', 'en-GB', { ...zone, hour: '2-digit', minute: '2-digit' }],
  ['toLocaleTimeString', 'en-GB', { ...zone, timeStyle: 'short' }],
];

const own = { toLocaleString: Date.prototype.toLocaleString, toLocaleDateString: Date.prototype.toLocaleDateString, toLocaleTimeString: Date.prototype.toLocaleTimeString };
const DateTimeFormat = Intl.DateTimeFormat;
const expected = CASES.map(([method, locale, options]) => AT[method](locale, options));

beforeAll(() => {
  setAppCalendar('jalali');
  installLocalizedDateDefaults();
});
afterAll(() => {
  setAppCalendar(null);
  Object.assign(Date.prototype, own);
  Intl.DateTimeFormat = DateTimeFormat;
});

describe('what a call leaves out', () => {
  it.each(CASES.map((c, i) => [...c, expected[i]] as const))('%s %s %j → %s', (method, locale, options, text) => {
    expect(AT[method](locale, options)).toBe(text);
  });

  it('a moment in one zone has its date and its time', () => {
    expect(AT.toLocaleString('en-GB', zone)).toBe('17/12/2026, 06:30:12');
  });
});
