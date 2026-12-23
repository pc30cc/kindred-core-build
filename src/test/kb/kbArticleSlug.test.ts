/**
 * The slug an article gets from its title (shared/kbArticleSlug.ts), the one
 * rule of the panel, the article API and the AI builder: the title's own
 * words whatever the alphabet, so a Persian title names its address too.
 */
import { describe, expect, it } from 'vitest';
import { kbArticleSlug, kbSlugHasName } from '../../../shared/kbArticleSlug';
import { slugifyTitle } from '../../../server/services/ai-kb/types';

describe('an article\'s slug from its title', () => {
  it.each([
    ['How to pay', 'how-to-pay'],
    ['  A & B:  C/D?  ', 'a-b-c-d'],
    ['بازگشت', 'بازگشت'],
    ['راهنمای خرید', 'راهنمای-خرید'],
    ['چگونه حساب می‌سازیم؟', 'چگونه-حساب-می-سازیم'],
    ['۱۰ نکتهٔ مهم', '۱۰-نکتهٔ-مهم'],
    ['İade ve değişim', 'iade-ve-değişim'],
    ['Sipariş Takibi', 'sipariş-takibi'],
  ])('%s → %s', (title, slug) => {
    expect(kbArticleSlug(title)).toBe(slug);
    expect(slugifyTitle(title)).toBe(slug);
  });

  it('is empty when the title has no letter or digit; the AI builder then gives it a number', () => {
    for (const title of ['', '؟!', ' - ']) expect(kbArticleSlug(title)).toBe('');
    expect(slugifyTitle('؟!')).toMatch(/^article-\d+$/);
  });

  it('is at most 80 characters, never ends in a hyphen and never holds half a character', () => {
    expect(kbArticleSlug(`${'a'.repeat(79)} bc`)).toBe('a'.repeat(79));
    const wide = kbArticleSlug(`a${'\u{20000}'.repeat(100)}`);
    expect(Array.from(wide)).toHaveLength(80);
    expect(() => encodeURIComponent(wide)).not.toThrow();
  });

  it('hyphens alone name nothing', () => {
    for (const slug of ['', '-', '--', null, undefined]) expect(kbSlugHasName(slug)).toBe(false);
    for (const slug of ['a', '-۱-', 'راهنما']) expect(kbSlugHasName(slug)).toBe(true);
  });
});
