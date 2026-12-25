/**
 * The text/plain part of a mail written in the panel says what the mail says:
 * characters, not entities, and the lines the operator wrote.
 *
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { htmlToPlainText, mailTypedSince } from '@/lib/emailText';

describe('htmlToPlainText', () => {
  it('writes characters, not entities', () => {
    expect(htmlToPlainText('<p>Tom &amp; Jerry&nbsp;&lt;3</p>')).toBe('Tom & Jerry <3');
  });

  it('keeps paragraphs, line breaks and list items on their own lines', () => {
    expect(htmlToPlainText('<h2>Hi</h2><p>one<br>two</p><p>three <strong>bold</strong> <em>and</em> more</p>')).toBe('Hi\n\none\ntwo\n\nthree bold and more');
    expect(htmlToPlainText('<p>Steps:</p><ul><li><p>first</p></li><li><p>second</p></li></ul><p>bye</p>')).toBe('Steps:\n\nfirst\nsecond\n\nbye');
  });

  it('keeps the lines of a code block', () => {
    expect(htmlToPlainText('<pre><code>a\n  b</code></pre><p>end</p>')).toBe('a\n  b\n\nend');
  });

  it('takes the spaces at the ends of lines away, a very long run in one pass', () => {
    expect(htmlToPlainText('<pre>a \t\n  b  c \n</pre>')).toBe('a\n  b  c');
    const started = performance.now();
    expect(htmlToPlainText(`<pre>${' '.repeat(100_000)}x</pre>`)).toBe('x');
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it('is empty for an editor nobody wrote in', () => {
    expect(htmlToPlainText('')).toBe('');
    expect(htmlToPlainText('<p></p>')).toBe('');
    expect(htmlToPlainText('<p>&nbsp;<br></p><hr><p> </p>')).toBe('');
  });
});

describe('mailTypedSince', () => {
  it.each([
    ['nothing', '<p>Hi</p>', '<p>Hi</p>', ''],
    ['an empty line', '<p>Hi</p>', '<p>Hi</p><p></p>', ''],
    ['another paragraph', '<p>Hi</p>', '<p>Hi</p><p>One more</p>', '<p>One more</p>'],
    ['words on the last line', '<p>Hi</p>', '<p>Hi one more</p>', '<p>one more</p>'],
    ['words after a last space', '<p>Hi </p>', '<p>Hi one more</p>', '<p>one more</p>'],
    ['words on an empty last line', '<p>Hi</p><p></p>', '<p>Hi</p><p>One more</p>', '<p>One more</p>'],
    ['a list after it', '<ul><li><p>a</p></li></ul>', '<ul><li><p>a</p></li></ul><p>b</p>', '<p>b</p>'],
    ['the last word changed', '<p>Monday</p>', '<p>Mondays</p>', '<p>Mondays</p>'],
    ['a joined letter', '<p>\u0645\u06cc</p>', '<p>\u0645\u06cc\u200c\u0631\u0633\u062f</p>', '<p>\u0645\u06cc\u200c\u0631\u0633\u062f</p>'],
    ['other words', '<p>Hi</p>', '<p>Hello</p>', '<p>Hello</p>'],
    ['cleared by hand', '<p>Hi</p>', '<p></p>', ''],
  ])('leaves %s', (_what, sent, now, left) => {
    expect(mailTypedSince(sent, now)).toBe(left);
  });
});
