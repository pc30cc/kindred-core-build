import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { KB_ARTICLE_ATTRIBUTES } from '../../../shared/kbArticleHtml';

/**
 * The widget runtime is a plain static file (no build step), so we extract the
 * KB sanitizer block and evaluate it here to assert it is DOM-parser based and
 * not bypassable by the classic regex-sanitizer payloads.
 */
function loadSanitizer(): (input: string) => string {
  const src = fs.readFileSync(path.resolve(__dirname, '../../../public/widget/runtime.js'), 'utf8');
  const start = src.indexOf('var KB_ALLOWED_TAGS');
  const endMarker = 'function sanitizeHtml(input) {';
  const endStart = src.indexOf(endMarker, start);
  expect(start).toBeGreaterThan(-1);
  expect(endStart).toBeGreaterThan(-1);
  const close = src.indexOf('\n    }', src.indexOf('return Util.escapeHtml(input);', endStart));
  const block = src.slice(start, close + 6);
  const factory = new Function('Util', `${block}; return sanitizeHtml;`);
  return factory({ escapeHtml: (s: string) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`) });
}

const sanitizeHtml = loadSanitizer();

describe('widget KB sanitizeHtml (DOM-parser, allowlist based)', () => {
  it('strips <svg/onload=...> (no leading whitespace before the handler)', () => {
    const out = sanitizeHtml('<svg/onload=alert(1)>');
    expect(out.toLowerCase()).not.toContain('svg');
    expect(out.toLowerCase()).not.toContain('onload');
  });

  it('strips inline event handlers on allowed tags', () => {
    const out = sanitizeHtml('<p onclick="alert(1)" onmouseover=alert(2)>hi</p>');
    expect(out.toLowerCase()).not.toContain('onclick');
    expect(out.toLowerCase()).not.toContain('onmouseover');
    expect(out).toContain('hi');
  });

  it('drops javascript: hrefs split by tab/newline characters', () => {
    for (const payload of [
      '<a href="javascript:alert(1)">x</a>',
      '<a href="java\tscript:alert(1)">x</a>',
      '<a href="java\nscript:alert(1)">x</a>',
      '<a href=" JaVaScRiPt:alert(1)">x</a>',
      '<a href="&#106;avascript:alert(1)">x</a>',
    ]) {
      const out = sanitizeHtml(payload);
      expect(out.toLowerCase()).not.toContain('javascript:');
      expect(out.toLowerCase()).not.toMatch(/href/);
    }
  });

  it('drops script/iframe/style elements but keeps safe markup', () => {
    const out = sanitizeHtml('<p>ok</p><script>alert(1)</script><iframe src="//evil"></iframe>');
    expect(out.toLowerCase()).not.toContain('<script');
    expect(out.toLowerCase()).not.toContain('<iframe');
    expect(out).toContain('<p>ok</p>');
  });

  it('keeps legitimate links and forces safe rel/target', () => {
    const out = sanitizeHtml('<a href="https://example.com">go</a>');
    expect(out).toContain('href="https://example.com"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
  });

  it('drops data: image sources', () => {
    const out = sanitizeHtml('<img src="data:text/html;base64,PHNjcmlwdD4=">');
    expect(out.toLowerCase()).not.toContain('data:');
  });

  it('keeps a numbered list\'s start, direction and type, as both help centers do', () => {
    const out = sanitizeHtml('<ol><li>One</li><li>Two</li></ol><pre>x</pre><ol start="3" class="z"><li>Three</li></ol>');
    // `--wy-ol`: the number before the first, for a template that numbers the steps itself.
    expect(out).toBe('<ol><li>One</li><li>Two</li></ol><pre>x</pre><ol start="3" style="--wy-ol:2"><li>Three</li></ol>');
    expect(sanitizeHtml('<ol type="a"><li>A</li></ol>')).toBe('<ol type="a"><li>A</li></ol>');
    expect(sanitizeHtml('<ol start="0"><li>Zero</li></ol>')).toContain('style="--wy-ol:-1"');
    // Down to 1, or from its own start.
    expect(sanitizeHtml('<ol reversed=""><li>b</li><li>a<ul><li>x</li></ul></li></ol>')).toContain('<ol reversed="" style="--wy-ol:3">');
    expect(sanitizeHtml('<ol reversed="" start="9"><li>b</li></ol>')).toContain('style="--wy-ol:10"');
  });

  it('writes only a whole number of its own into a list\'s style', () => {
    for (const start of ['3;color:red', 'x', '', '1e999', '99999999999999999999999', '3"onclick="alert(1)']) {
      const out = sanitizeHtml(`<ol start="${start}" style="position:fixed"><li>a</li></ol>`);
      const style = /style="([^"]*)"/.exec(out)?.[1];
      if (style !== undefined) expect(style, start).toMatch(/^--wy-ol:-?\d{1,7}$/);
      expect(out.toLowerCase()).not.toContain('onclick');
      expect(out).not.toContain('position');
    }
  });

  it('keeps a table cell\'s spans, so the columns stay under their headings', () => {
    const out = sanitizeHtml('<table><tbody><tr><th colspan="2" style="x">Size</th><td rowspan="3" onclick="x">1</td></tr></tbody></table>');
    expect(out).toContain('<th colspan="2">Size</th>');
    expect(out).toContain('<td rowspan="3">1</td>');
  });

  it('keeps no attribute the shared list does not allow (shared/kbArticleHtml.ts)', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../../public/widget/runtime.js'), 'utf8');
    const list = new Function(`return ${/var KB_ALLOWED_ATTRS = (\{[\s\S]*?\});/.exec(src)![1]}`)() as Record<string, string[]>;
    const missing = Object.entries(list).flatMap(([tag, names]) => names
      .filter((n) => !KB_ARTICLE_ATTRIBUTES['*'].includes(n) && !(KB_ARTICLE_ATTRIBUTES[tag.toLowerCase()] ?? []).includes(n)).map((n) => `${tag} ${n}`));
    expect(missing).toEqual([]);
    expect(list.OL).toEqual(KB_ARTICLE_ATTRIBUTES.ol);
    expect(list.TD).toEqual(KB_ARTICLE_ATTRIBUTES.td);
    expect(list.TH).toEqual(KB_ARTICLE_ATTRIBUTES.th);
  });
});
