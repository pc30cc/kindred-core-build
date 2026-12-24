/**
 * The text/plain part of a mail written in the panel says what the mail says:
 * characters, not entities, and the lines the operator wrote.
 *
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { htmlToPlainText } from '@/lib/emailText';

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

  it('is empty for an editor nobody wrote in', () => {
    expect(htmlToPlainText('')).toBe('');
    expect(htmlToPlainText('<p></p>')).toBe('');
    expect(htmlToPlainText('<p>&nbsp;<br></p><hr><p> </p>')).toBe('');
  });
});
