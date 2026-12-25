// @vitest-environment node
/**
 * The readers of articles, shop texts and bot texts over
 * shared/markupScan.ts: what they make of ordinary ones, and that the largest
 * each accepts is read in a moment whatever it holds. Most of them run in the
 * API itself.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => ({}) }));

import { chunkText, normalizeWhitespace, stripHtml } from '../../../server/services/ai-agent/knowledgeIndex/chunker.js';
import { normalizeArticleHtml } from '../../../server/services/ai-kb/htmlNormalize.js';
import { articleScreen } from '../../../server/services/channels/telegram/menu.js';
import { sanitizeCommerceText } from '../../../server/services/commerce/sanitize.js';
import { kbReadingMinutes, kbSnippet } from '../../../server/services/knowledge-base/widgetSuggest.js';
import { sanitizeSmartText } from '../../../server/services/widget/smartEngagement.js';
import { sanitizeSmartText as previewSmartText } from '../../lib/widget/smartRules';
import { botHtmlToPlainText, botHtmlToWhatsAppText } from '../../../shared/channels/botProviders.js';
import { ARTICLE, MARKDOWN_ARTICLE, expectQuickUpTo, full } from './fixtures.js';

const telegram = (content: string) => articleScreen({ id: '1', title: 'عنوان', excerpt: '', content, slug: 's' }).text;

describe('ordinary articles and shop texts', () => {
  it('the knowledge index', () => {
    expect(normalizeWhitespace(stripHtml(ARTICLE))).toBe(
      'راهنمای بازگشت کالا \n تا ۷ روز فرصت دارید. شرایط: \n \n \n بسته باز نشده باشد \n فاکتور همراه باشد\n چاپی \n \n \n \n \n نسبی بی‌نقل \n a < b & c نقل',
    );
    expect(chunkText('<p>یک</p>')).toEqual([{ index: 0, content: 'یک' }]);
  });

  it('the article the builder publishes', () => {
    expect(normalizeArticleHtml(ARTICLE)).toBe(
      '<h2>راهنمای بازگشت کالا</h2><p>تا <strong>۷ روز</strong> فرصت دارید.<br>شرایط:</p><ul><li>بسته باز نشده باشد</li>'
      + '<li>فاکتور <a href="https://example.ir/invoice" rel="nofollow noopener" target="_blank">همراه</a> باشد\n    <ol><li>چاپی</li></ol></li></ul>'
      + '\n\n\nنسبی</a> <a href="https://example.com/x" rel="nofollow noopener" target="_blank">بی‌نقل</a><p>a &lt; b &amp; c</p><blockquote>نقل</blockquote>',
    );
    expect(normalizeArticleHtml(MARKDOWN_ARTICLE)).toBe(
      '<h2>بازگشت کالا</h2><p>متن <strong>مهم</strong> و <em>کج</em> با <code>کد</code> و '
      + '<a href="https://example.ir/a?b=1&amp;c=2" rel="nofollow noopener" target="_blank">پیوند</a> و [نسبی](/a) و [نا](https://x y) و [] (z). ادامه‌ی همان بند <em>کج دوم</em>.</p>'
      + '<h2>Steps</h2><ul><li>one &lt;b&gt;</li><li>two <a href="http://example.com" rel="nofollow noopener" target="_blank">link</a></li><li>three</li></ul>'
      + '<ol><li>first</li><li>second</li></ol><blockquote><p>quoted <a href="https://a.example" rel="nofollow noopener" target="_blank">a</a> line</p></blockquote><h3>۱</h3>',
    );
    expect(normalizeArticleHtml('<p title="a > b">یک</p><p>دو<your_name onclick="x"></p>')).toBe('<p>یک</p><p>دو</p>');
  });

  it('the article a bot sends', () => {
    expect(telegram(ARTICLE)).toBe(
      '<b>عنوان</b>\n\nراهنمای بازگشت کالا\n\nتا ۷ روز فرصت دارید.\nشرایط:\n\n  • بسته باز نشده باشد\n\n  • فاکتور <a href="https://example.ir/invoice">همراه</a> باشد\n    • چاپی\n\n  \n\nalert(1)p{}\n\nنسبی <a href="https://example.com/x">بی‌نقل</a>\n\na &lt; b &amp; c\nنقل',
    );
    expect(telegram('متن ![عکس](https://a.ir/i.png)[پیوند](https://a.ir "عنوان") [] [x]() [y](z')).toBe('<b>عنوان</b>\n\nمتن <a href="https://a.ir">پیوند</a> [] [x]() [y](z');
    // What the editor saves: its characters are the reader's, and its text is no markdown.
    expect(telegram('<p>Shipping &amp; returns&nbsp;policy: orders &gt; 10 €. Don&#39;t worry</p><p>support_team@example.com, *3#, `x`, [1](https://a.ir)</p>'))
      .toBe('<b>عنوان</b>\n\nShipping &amp; returns policy: orders &gt; 10 €. Don\'t worry\nsupport_team@example.com, *3#, `x`, [1](https://a.ir)');
    // A tag the writer typed as text stays text.
    expect(telegram('<p>use &lt;b&gt; for bold</p>')).toBe('<b>عنوان</b>\n\nuse &lt;b&gt; for bold');
    // Markdown keeps its cleanup.
    expect(telegram('## Steps\n**one** and `two`')).toBe('<b>عنوان</b>\n\nSteps\none and two');
    expect(botHtmlToPlainText('<b>سلام</b><br><ul><li class="a">یک</li><li>دو</li></ul>&lt;۳')).toBe('سلام\n• یک\n• دو\n<۳');
    expect(botHtmlToWhatsAppText('<b>سلام</b> <i>x</i><br/>< code >y</code>')).toBe('*سلام* _x_\n`y`');
  });

  it('the text of a shop, an instant answer, a smart action', () => {
    expect(sanitizeCommerceText('کفش <b class="x">ورزشی</b>\n سایز 5 < 6 <br/> <')).toBe('کفش ورزشی سایز 5 <');
    expect(kbSnippet('<b>کوتاه</b>  است', ['x'])).toBe('کوتاه است');
    expect(kbReadingMinutes(`<p>${'word '.repeat(450)}</p>`)).toBe(2);
    expect(sanitizeSmartText('سلام <b>دوست</b> <script>x</script>< style >y</ style > من')).toBe('سلام دوست  من');
    // The panel's preview takes out what the server does.
    for (const text of [
      'سلام <b>دوست</b> <script>x</script>< style >y</ style > من', 'سایز 5 < 6 و 7 > 3', 'a <img src=x onerror=y> b', 'x onclick = y javascript:z\0',
      '<script>never closed', '< / script > <', 'a\n<style\n>p{}</style\n>b', 'x'.repeat(900),
    ]) expect(previewSmartText(text)).toBe(sanitizeSmartText(text));
  });
});

describe('the largest text, whatever it holds', () => {
  const ARTICLE_PIECES = ['<', '<script>', '<style', '<li', '<h1', '<!--', '<a href="', '[', '![', '[a](', '[a](http://x', '# ', '- ', '<br', '*', '> '];
  const SHOP_PIECES = ['<', '<b', '<a href="', ' ', '\0'];
  const SMART_PIECES = ['<', '<link>', '<script', '< ', '</script', ' on', ' '];

  it.each<[string, number, (text: string) => unknown, string[]]>([
    ['the knowledge index', 500_000, chunkText, ARTICLE_PIECES],
    ['a published article', 500_000, normalizeArticleHtml, ARTICLE_PIECES],
    ['a published article in HTML', 500_000, (text) => normalizeArticleHtml(`<p>${text}`), ARTICLE_PIECES],
    ['a heading of blanks', 500_000, (text) => normalizeArticleHtml(`# ${text}a\u2028b`), [' ', '\t']],
    ['an article in a bot', 500_000, telegram, ARTICLE_PIECES],
    ['a bot text', 500_000, botHtmlToPlainText, ARTICLE_PIECES],
    ['a bot text for WhatsApp', 500_000, botHtmlToWhatsAppText, ARTICLE_PIECES],
    ['the reading time', 500_000, kbReadingMinutes, ARTICLE_PIECES],
    ['a snippet', 500_000, (text) => kbSnippet(text, ['سلام']), ARTICLE_PIECES],
    ['a shop text', 512 * 1024, (text) => sanitizeCommerceText(text, 200), SHOP_PIECES],
    ['a smart action', 500_000, (text) => sanitizeSmartText(text), SMART_PIECES],
    ['a smart action in the panel', 500_000, previewSmartText, SMART_PIECES],
  ])('%s, %i characters', async (_name, size, read, pieces) => {
    for (const piece of pieces) await expectQuickUpTo(size, (part) => full(piece, part), read, piece);
  }, 60_000);
});
