/**
 * A Persian text about a wait says when something will be possible ("in about
 * N hours"), never "until about N hours from now", which reads as "for the
 * next N hours": «تا {{hours}} ساعت دیگر».
 */
import { expect, it } from 'vitest';
import fa from '@/i18n/locales/fa';

const texts = (node: unknown, path = ''): Array<[string, string]> =>
  typeof node === 'string'
    ? [[path, node]]
    : node && typeof node === 'object'
      ? Object.entries(node).flatMap(([key, value]) => texts(value, path ? `${path}.${key}` : key))
      : [];

it('no Persian text turns "in N hours" into "until N hours from now"', () => {
  const all = texts(fa);
  expect(all.length).toBeGreaterThan(1000);
  expect(all.filter(([, text]) => /تا\s+(حدود\s+)?\{+\w+\}+\s+(\S+\s+)?دیگر/.test(text) || text.includes('تا حدود'))).toEqual([]);
});
