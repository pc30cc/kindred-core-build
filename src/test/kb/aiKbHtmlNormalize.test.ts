// @vitest-environment node
/**
 * Cleaning a generated article (server/services/ai-kb/htmlNormalize.ts): the
 * space between two formatted words is part of the sentence; white space
 * around paragraphs, headings and lists is layout and goes. The same text is
 * cleaned when it is written, accepted and published, so cleaning a clean
 * article changes nothing.
 */
import { describe, expect, it } from 'vitest';
import { normalizeArticleHtml } from '../../../server/services/ai-kb/htmlNormalize';

describe('normalizeArticleHtml — white space between tags', () => {
  it.each([
    ['two formatted words', '<p>one <strong>two</strong> <em>three</em></p>', '<p>one <strong>two</strong> <em>three</em></p>'],
    ['a line break in the source between them', '<p><strong>ارسال</strong>\n  <a href="https://acme.test/a">رایگان</a></p>',
      '<p><strong>ارسال</strong> <a href="https://acme.test/a" rel="nofollow noopener" target="_blank">رایگان</a></p>'],
    ['markdown', '**two** *three*', '<p><strong>two</strong> <em>three</em></p>'],
    ['paragraphs, headings and lists', '<h1>A</h1>\n\n<p> <strong>b</strong> </p>\n<ul>\n  <li>c</li>\n  <li><em>d</em> </li>\n</ul>\n',
      '<h2>A</h2><p><strong>b</strong></p><ul><li>c</li><li><em>d</em></li></ul>'],
    ['a line break tag', '<p><strong>a</strong> <br>\n <em>b</em></p>', '<p><strong>a</strong><br><em>b</em></p>'],
    ['code, line by line', '<p>x</p>\n<pre><code>a</code>\n  <code>b</code></pre>\n<p>y</p>',
      '<p>x</p><pre><code>a</code>\n  <code>b</code></pre><p>y</p>'],
  ])('%s', (_name, input, expected) => {
    expect(normalizeArticleHtml(input)).toBe(expected);
    expect(normalizeArticleHtml(expected)).toBe(expected);
  });

  it('is one pass over the text, however its tags are left open', () => {
    const started = Date.now();
    expect(normalizeArticleHtml('<pre>'.repeat(100_000))).toHaveLength(500_000);
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
