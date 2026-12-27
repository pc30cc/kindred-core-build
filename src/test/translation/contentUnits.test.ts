/**
 * A text of the workspace as the model gets it and as it comes back
 * (shared/contentUnits.ts): nothing but words is translated, an article keeps
 * its tags whatever the answer says, and a change in one section is one unit.
 */
import { describe, expect, it } from 'vitest';
import { contentUnits, readableHtml, type ContentUnits } from '../../../shared/contentUnits';
import { CONTENT_TRANSLATION_LIMITS as LIMITS, contentUnitIdentity } from '../../../shared/contentTranslation';
import { sanitizeKbArticleHtml } from '../../../server/services/knowledge-base/articleHtml';
import { expectQuickUpTo } from '../text/fixtures';

/** Every word in capitals, the marks as they are: what a model that behaves gives back. */
const shout = (text: string) => text.split(/(⟦[^⟧]*⟧)/).map((s, i) => (i % 2 ? s : s.toUpperCase())).join('');
const translate = (u: ContentUnits, by = shout) => u.join(u.units.map((unit) => (unit.words ? unit.restore(by(unit.text), 'de') : null)));

const ARTICLE = sanitizeKbArticleHtml(`<h2>Returns &amp; refunds</h2>
<p>Write to <a href="https://shop.example/help?a=1&amp;b=2">our <strong>team</strong></a> within 14 days. Use code SAVE-20.</p>
<ul><li>Keep the box</li><li>Do not send <code>npm run x</code></li></ul>
<h2>Shipping</h2>
<p>It costs &lt; 5 &euro;.<br>Always.</p>
<img src="https://shop.example/a.png" alt="A box">
<pre>do not
touch</pre>
<table><tbody><tr><td>Size</td><td>42</td></tr></tbody></table>`);

describe('contentUnits', () => {
  it('a line or a sentence is one unit, its links, numbers and codes marks', () => {
    const { units, join } = contentUnits('Save 20 % with SAVE-20 at https://shop.example', 'text');
    expect(units).toHaveLength(1);
    expect(units[0].text).not.toContain('https://');
    expect(join([units[0].restore(shout(units[0].text), 'de')])).toBe('SAVE 20 % WITH SAVE-20 AT https://shop.example');
    expect(units[0].restore('no marks', 'de')).toBeNull();
    expect(contentUnits('https://shop.example 👍', 'text').units[0].words).toBe(false);
  });

  it('a placeholder stays whole, however long and with the words in it', () => {
    const name = `{{ visitor.name | default: "${'dear friend '.repeat(12)}" }}`;
    const { units, join } = contentUnits(`Hello ${name}, 3 left`, 'template');
    expect(units[0].text).not.toContain('friend');
    expect(join([units[0].restore(shout(units[0].text), 'de')])).toBe(`HELLO ${name}, 3 LEFT`);
  });

  it('an article comes back with its own tags, links, code and pictures', () => {
    const units = contentUnits(ARTICLE, 'html');
    expect(units.units).toHaveLength(2);
    for (const { text } of units.units) expect(text).not.toMatch(/<\/?[a-z]|https?:|npm run|&amp;|do not\ntouch/);
    const out = translate(units);
    expect(out).toContain('<a href="https://shop.example/help?a=1&amp;b=2"');
    expect(out).toContain('OUR <strong>TEAM</strong></a>');
    expect(out).toContain('RETURNS &amp; REFUNDS');
    expect(out).toContain('&lt; 5');
    expect(out).toContain('<code>npm run x</code>');
    expect(out).toContain('<pre>do not\ntouch</pre>');
    const tags = (html: string) => html.match(/<[^>]*>/g);
    expect(tags(out)).toEqual(tags(ARTICLE));
    expect(tags(sanitizeKbArticleHtml(out))).toEqual(tags(ARTICLE));
    // Nobody asked: as it was.
    expect(units.join(units.units.map(() => null))).toBe(ARTICLE);
  });

  it('an answer adds no tag, loses none and turns none around', () => {
    const unit = contentUnits('<p>Go <b>now</b> or <i>later</i></p><p>End</p>', 'html').units[0];
    expect(unit.restore(unit.text.replace('Go', '<img src=x onerror=alert(1)>'), 'de')).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(unit.restore(unit.text.replace(/⟦1⟧/, ''), 'de')).toBeNull();
    const swapped = (a: number, b: number) => unit.text.replace(`⟦${a}⟧`, '#').replace(`⟦${b}⟧`, `⟦${a}⟧`).replace('#', `⟦${b}⟧`);
    expect(unit.restore(swapped(1, 2), 'de')).toBeNull();
    // Another word order may move a whole tag with its words.
    const moved = unit.text.replace(/(⟦1⟧now⟦2⟧) or (⟦3⟧later⟦4⟧)/, '$2 oder $1');
    expect(moved).not.toBe(unit.text);
    expect(unit.restore(moved, 'de')).toContain('<i>later</i> oder <b>now</b>');
    expect(unit.restore(swapped(4, 5), 'de')).toBeNull();
  });

  it('a change in one section, or of a link, asks for that section again and for no other', () => {
    const keys = (html: string) => contentUnits(html, 'html').units.map((u) => contentUnitIdentity({ format: 'html', max: null, source: 'en', text: u.text }));
    const before = keys(ARTICLE);
    expect(keys(ARTICLE.replace('Always', 'Never')).map((k, i) => k === before[i])).toEqual([true, false]);
    expect(keys(ARTICLE.replace('shop.example/help', 'other.example/help'))).toEqual(before);
  });

  it('code stands where it stood behind letters that grow when they are lower-cased', () => {
    const html = '<p>İİİİ İstanbul <code>npm RUN</code> ile <KBD>Esc</KBD> ve <code>x</code> son</p>';
    const units = contentUnits(html, 'html');
    expect(units.units[0].text).toMatch(/^İİİİ İstanbul ⟦\d+⟧ ile ⟦\d+⟧ ve ⟦\d+⟧ son$/);
    expect(units.join(units.units.map((u) => u.restore(u.text, 'tr')))).toBe(html);
  });

  it('a page of thousands of code marks is cut up in no time, closed or not', async () => {
    const page = (mark: string) => (size: number) => `<p>${mark.repeat(Math.ceil(size / mark.length))}</p>`;
    await expectQuickUpTo(LIMITS.storedChars, page('Go <code>x</code> '), (html) => contentUnits(html, 'html'), 'code tags');
    await expectQuickUpTo(LIMITS.storedChars, page('<code>x '), (html) => contentUnits(html, 'html'), 'code tags without an end');
    // No ">" behind them: every "<" was searched for one to the end of the page.
    for (const mark of ['<', '<a ']) {
      await expectQuickUpTo(500_000, (size) => `<p>x</p>${mark.repeat(Math.ceil(size / mark.length))}`, (html) => readableHtml(html), `"${mark}" that never ends`);
      expect(readableHtml(`<p>x</p>${mark}${mark}y`)).toEqual({ text: `\nx\n${mark}${mark}y`, links: [], code: [] });
    }
  });

  it('a long article is cut between blocks, a long paragraph between sentences, and nothing is lost', () => {
    const sentence = 'This is one sentence of a very long page about returns. ';
    const long = `<ul>${`<li>${sentence.repeat(10)}</li>`.repeat(20)}</ul><p>${sentence.repeat(150)}<a href="https://a.example">link</a> end</p>`;
    const units = contentUnits(long, 'html');
    expect(units.units.length).toBeGreaterThan(4);
    for (const u of units.units) {
      expect(u.text.length).toBeLessThanOrEqual(LIMITS.unitMaxChars);
      expect(u.tooLong).toBe(false);
    }
    expect(units.join(units.units.map(() => null))).toBe(long);
    expect(translate(units).replace(/\s+/g, '')).toBe(long.replace(/>[^<]+</g, (t) => t.toUpperCase()).replace(/\s+/g, ''));
    expect(contentUnits(`<p>${'word '.repeat(1200)}</p>`, 'html').units[0].tooLong).toBe(true);
    expect(contentUnits('', 'html').units).toEqual([]);
  });
});
