// @vitest-environment node
/**
 * A page is read in the encoding it is written in, by the knowledge crawler
 * and by the SEO crawler: the byte order mark says it, else the Content-Type,
 * else the page's own meta tag, else it is UTF-8. Many older Persian, Arabic
 * and Turkish sites are written in a Windows code page.
 */
import { describe, expect, it } from 'vitest';
import { safeCrawlFetch } from '../../../server/services/ai-agent/crawler/safeCrawlFetch.js';
import { extractFromHtml, sha256Hex } from '../../../server/services/ai-agent/crawler/extractText.js';
import { seoFetch } from '../../../server/services/seo/crawler/seoFetch.js';
import { parseHtml } from '../../../server/services/seo/crawler/htmlParse.js';

/** The bytes of a text in an encoding of one byte per character. */
function written(text: string, encoding: string): Uint8Array {
  const table = new TextDecoder(encoding).decode(Uint8Array.from({ length: 256 }, (_, i) => i));
  return Uint8Array.from(text, (char) => {
    const byte = table.indexOf(char);
    if (byte < 0) throw new Error(`${char} is not in ${encoding}`);
    return byte;
  });
}
const utf8 = (text: string) => new TextEncoder().encode(text);
const utf16 = (text: string) => new Uint8Array(Buffer.from(`\ufeff${text}`, 'utf16le'));

const PERSIAN = 'فروشگاه چراغ و گلدان';
const TURKISH = 'Işıklı gülüş';
const page = (text: string, head = '') => `<html><head>${head}<title>${text}</title></head><body><p>${text}</p></body></html>`;

const options = {
  userAgent: 'test', timeoutMs: 5000, maxBytes: 10_000, isUrlAllowed: () => true,
  lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
};
const answering = (bytes: Uint8Array, contentType: string) => (async () => (
  new Response(bytes as BodyInit, { headers: { 'content-type': contentType } }))) as unknown as typeof fetch;

/** The title both crawlers read. */
async function titles(bytes: Uint8Array, contentType: string): Promise<string[]> {
  const url = 'https://shop.example/';
  const known = await safeCrawlFetch(url, { ...options, fetchImpl: answering(bytes, contentType) });
  const audited = await seoFetch(url, { ...options, fetchImpl: answering(bytes, contentType) });
  return [extractFromHtml(known.html!, url).title, parseHtml(audited.html!, url).title!];
}

describe('the encoding of a page', () => {
  it.each([
    ['the Content-Type names it', written(page(PERSIAN), 'windows-1256'), 'text/html; charset=Windows-1256', PERSIAN],
    ['in quotes', written(page(TURKISH), 'windows-1254'), 'text/html;charset="iso-8859-9"', TURKISH],
    ['its meta tag names it', written(page(PERSIAN, '<meta charset=windows-1256>'), 'windows-1256'), 'text/html', PERSIAN],
    ['its older meta tag does', written(page(PERSIAN, '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=windows-1256">'), 'windows-1256'), 'text/html', PERSIAN],
    ['the Content-Type goes before the meta tag', utf8(page(PERSIAN, '<meta charset="windows-1256">')), 'text/html; charset=utf-8', PERSIAN],
    ['a byte order mark before both', utf8(`\ufeff${page(PERSIAN, '<meta charset="windows-1256">')}`), 'text/html; charset=iso-8859-1', PERSIAN],
    ['a byte order mark alone', utf16(page(PERSIAN)), 'text/html', PERSIAN],
    ['a name nobody knows in the Content-Type leaves it to the meta tag', written(page(PERSIAN, '<meta charset="windows-1256">'), 'windows-1256'), 'text/html; charset=none', PERSIAN],
    ['nor in the meta tag: UTF-8', utf8(page(PERSIAN, '<meta charset="fa-IR">')), 'text/html; charset=', PERSIAN],
    ['a meta tag that could be read is not in UTF-16', utf8(page(PERSIAN, '<meta charset="utf-16">')), 'text/html', PERSIAN],
    ['a meta tag in a comment or a script names nothing', utf8(page(PERSIAN, '<!-- <meta charset="windows-1256"> --><script>"<meta charset=windows-1256>"</script>')), 'text/html', PERSIAN],
    ['nothing says it: UTF-8', utf8(page(PERSIAN)), 'text/html', PERSIAN],
  ])('%s', async (_name, bytes, contentType, title) => {
    expect(await titles(bytes, contentType)).toEqual([title, title]);
  });

  it('does not change its size: the bytes that were read', async () => {
    const bytes = written(page(PERSIAN), 'windows-1256');
    const fetchImpl = answering(bytes, 'text/html; charset=windows-1256');
    expect(await safeCrawlFetch('https://shop.example/', { ...options, fetchImpl })).toMatchObject({ bytes: bytes.byteLength });
    expect(await seoFetch('https://shop.example/', { ...options, fetchImpl })).toMatchObject({ contentLength: bytes.byteLength });
  });

  it('changes nothing of a page that was UTF-8 all along: its text keeps its hash', async () => {
    const html = page(PERSIAN, '<meta charset="utf-8">');
    const { html: read } = await safeCrawlFetch('https://shop.example/', { ...options, fetchImpl: answering(utf8(html), 'text/html; charset=UTF-8') });
    expect(sha256Hex(read!)).toBe(sha256Hex(html));
  });
});
