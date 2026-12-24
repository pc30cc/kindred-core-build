// @vitest-environment node
/**
 * The readers of pages the crawlers fetch, over shared/markupScan.ts: what
 * they make of ordinary pages, and that a page of the largest size each
 * accepts is read in a moment whatever it holds. The workers they run in are
 * shared by every workspace.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../server/services/ai-kb/credits.js', () => ({}));
vi.mock('../../../server/middleware/adminBypass.js', () => ({ logGateBypass: async () => {}, isGlobalAdmin: async () => false }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => ({}) }));

import { extractFromHtml } from '../../../server/services/ai-agent/crawler/extractText.js';
import { parseHtml } from '../../../server/services/seo/crawler/htmlParse.js';
import { extractLocs } from '../../../server/services/seo/crawler/sitemap.js';
import { stripHtml as pageText } from '../../../worker/intelligence/processor.js';
import { ENGLISH_PAGE, PERSIAN_PAGE, expectQuickUpTo, full, took } from './fixtures.js';

const URL_OF_PAGE = 'https://shop.example.ir/p/1';

describe('ordinary pages', () => {
  it('the SEO parser reads a Persian page', () => {
    expect(parseHtml(PERSIAN_PAGE, URL_OF_PAGE)).toEqual({
      title: 'کفش ورزشی مردانه & زنانه',
      metaDescription: 'خرید کفش "اصل" با ارسال رایگان',
      canonicalUrl: 'https://shop.example.ir/shoes',
      metaRobots: null,
      h1: 'کفش ورزشی',
      h1Count: 1,
      h2Count: 2,
      lang: 'fa-ir',
      charset: 'utf-8',
      wordCount: 35, // the comment's four are none
      links: [
        { href: 'https://shop.example.ir/', anchorText: 'خانه', rel: null },
        { href: 'https://shop.example.ir/shoes?page=2&sort=new', anchorText: 'کفش‌ها', rel: null },
        { href: 'https://shop.example.ir/sale', anchorText: 'حراج ویژه', rel: 'nofollow' },
        { href: 'https://shop.example.ir/contact', anchorText: 'تماس', rel: null },
      ],
      images: [{ src: '/a.jpg', hasAlt: true }, { src: '/lazy.jpg', hasAlt: false }, { src: '/b.jpg', hasAlt: false }],
      hasOpenGraph: true,
      hasTwitterCard: false,
      structuredData: { has: true, types: ['Product', 'Store', 'Organization'], errors: [] },
      loadsOverHttp: false,
      htmlSizeBytes: 1785,
    });
  });

  it('the SEO parser reads an English page', () => {
    expect(parseHtml(ENGLISH_PAGE, URL_OF_PAGE)).toEqual({
      title: 'Running shoes',
      metaDescription: null,
      canonicalUrl: null,
      metaRobots: 'index,follow',
      h1: null,
      h1Count: 2,
      h2Count: 0,
      lang: 'en-gb',
      charset: 'iso-8859-1',
      wordCount: 26,
      links: [
        { href: 'https://shop.example.ir/size%20guide', anchorText: 'Size guide', rel: 'noopener nofollow' },
      ],
      images: [],
      hasOpenGraph: false,
      hasTwitterCard: true,
      structuredData: { has: true, types: [], errors: ['invalid_json_ld'] },
      loadsOverHttp: false,
      htmlSizeBytes: 794,
    });
  });

  it('the website source keeps the content and the links', () => {
    const persian = extractFromHtml(PERSIAN_PAGE, URL_OF_PAGE);
    expect(persian).toMatchObject({
      title: 'کفش ورزشی مردانه &amp; زنانه',
      text: '<!DOCTYPE html> کفش ورزشی مردانه & زنانه <!-- منوی بالا --> کفش ورزشی ویژگی‌ها وزن کم و زیره‌ی نرم؛ قیمت < ۲ میلیون تومان. ارسال یک دو',
      locale: 'fa-ir',
      links: [
        'https://shop.example.ir/', 'https://shop.example.ir/shoes?page=2&sort=new',
        'https://shop.example.ir/sale', 'https://shop.example.ir/contact',
      ],
    });
    expect(persian.textLength).toBe(persian.text.length);
    expect(extractFromHtml(ENGLISH_PAGE, URL_OF_PAGE)).toMatchObject({
      title: 'Running shoes',
      text: 'Running shoes All running shoes Sizes 5 < 12, and 3 <> 4. "Quoted" & it\'s fine. Two lines Size guide No Empty Bad',
      locale: 'en-gb',
      links: ['https://shop.example.ir/size%20guide'],
    });
  });

  it('the knowledge base builder reads the same page', () => {
    const page = pageText(ENGLISH_PAGE);
    expect(page.title).toBe('Running  shoes');
    expect(page.links).toEqual(['/size guide', 'javascript:void(0)', 'http://[bad']);
    expect(page.text).toBe('Running shoes All running shoes Sizes 5 4. "Quoted" &amp; it&#39;s fine. Two lines Size guide No Empty Bad Hidden Aside text');
  });

  it('a page that writes ">" inside its attributes (utility classes, inline conditions)', () => {
    const page = '<body><a class="[&>svg]:size-4" href="/one">یک</a><p x-show="count > 0" title=\'a > b\'>متن</p><img alt="a > b" src="/i.png"></body>';
    expect(extractFromHtml(page, URL_OF_PAGE)).toMatchObject({ text: 'یک متن', links: ['https://shop.example.ir/one'] });
    expect(parseHtml(page, URL_OF_PAGE)).toMatchObject({
      links: [{ href: 'https://shop.example.ir/one', anchorText: 'یک', rel: null }],
      images: [{ src: '/i.png', hasAlt: true }],
      wordCount: 2,
    });
    expect(pageText(page)).toEqual({ title: '', text: 'یک متن', links: ['/one'] });
  });

  it('a page a minifier took the quotes from', () => {
    const page = '<html lang=tr><!-- <title>Eski</title> <a href=/old>x</a> --><title>Bir</title><script>x = \'<a href="/s">\'</script><a data-href="/no" href=/one/?a=1&amp;b=2>x</a><a href=/two>y</a>';
    expect(extractFromHtml(page, URL_OF_PAGE)).toMatchObject({
      title: 'Bir', locale: 'tr', links: ['https://shop.example.ir/one/?a=1&b=2', 'https://shop.example.ir/two'],
    });
    expect(pageText(page)).toMatchObject({ title: 'Bir', links: ['/one/?a=1&b=2', '/two'] });
  });

  it('a sitemap', () => {
    expect(extractLocs(`<?xml version="1.0"?><urlset>
      <url><loc>https://example.ir/</loc><lastmod>2026-01-01</lastmod></url>
      <url><LOC>
        https://example.ir/a?b=1&amp;c=2
      </LOC></url>
      <url><loc> </loc></url><url><loc></loc></url><url><loc><![CDATA[https://example.ir/c?d=1&e=2]]></loc></url>
      <url><loc>
        <![CDATA[ https://example.ir/d ]]>
      </loc></url><url><loc><![CDATA[]]></loc></url>
      <!-- <url><loc>https://example.ir/old</loc></url> -->
      <url><loc>https://example.ir/%DA%A9?q=&#1705;</loc></url>
    </urlset>`)).toEqual([
      'https://example.ir/', 'https://example.ir/a?b=1&c=2', 'https://example.ir/c?d=1&e=2', 'https://example.ir/d', 'https://example.ir/%DA%A9?q=ک',
    ]);
    expect(extractLocs('<url><loc>https://example.ir/a</loc></url>'.repeat(20_001))).toHaveLength(20_000);
  });
});

describe('a page of the largest size, whatever it holds', () => {
  const PIECES = [
    '<a ', '<a>', '<script', '<meta ', '<h1>', "<a title='>'",
    '<', '<script ', '<script type="application/ld+json"', '<a href=', '<a href="/x">', '<a title="', '<h1', '<img ', '<img>',
    '<meta charset', '<title>', '<html ', '<link ', '<svg>', '<b', '<!--', '<!-->', '<base ', '<template>', '<template shadowrootmode>', 'href="', '&nbsp;', '&',
  ];
  const MB = 1_000_000;
  const READERS: [string, number, (page: string) => unknown][] = [
    ['the SEO parser', 4 * MB, (page) => parseHtml(page, URL_OF_PAGE)],
    ['the website source', 2 * MB, (page) => extractFromHtml(page, URL_OF_PAGE)],
    ['the knowledge base builder', 2 * MB, (page) => pageText(page)],
  ];

  it.each(READERS)('%s, %i characters', async (_name, size, read) => {
    for (const piece of PIECES) {
      await expectQuickUpTo(size, (part) => full(piece, part, '<html><body>'), read, piece);
    }
  }, 120_000);

  it.each(READERS)('%s: twice the page takes less than three times as long', async (_name, size, read) => {
    for (const piece of PIECES.slice(0, 3)) {
      await expectQuickUpTo(size / 2, (part) => full(piece, part, '<html><body>'), read, piece);
      const half = full(piece, size / 2, '<html><body>');
      const whole = full(piece, size, '<html><body>');
      // The constant is what is too short to compare: a time that grew with the square would pass it many times over.
      expect(took(() => read(whole), 3), piece).toBeLessThan(3 * took(() => read(half), 3) + 500);
    }
  }, 120_000);

  it('one tag as long as the page', async () => {
    for (const piece of ['href="', "href='", 'href=', 'href  ', 'a', ' ', '&#1', 'charset=', 'http-equiv="content-type"']) {
      const page = (part: number) => full(piece, part, '<html><body><meta ', `><a ${piece.repeat(1000)}>x</a>`);
      await expectQuickUpTo(4 * MB, page, (html) => parseHtml(html, URL_OF_PAGE), piece);
    }
  }, 60_000);

  it('a sitemap of 20 MB', async () => {
    for (const piece of [' ', '<loc>', '<loc>a', '<loc> ', '<loc>x</loc>', '<loc><![CDATA[', '<!--']) {
      await expectQuickUpTo(20 * MB, (part) => full(piece, part, '<urlset><loc>a'), extractLocs, piece);
    }
  }, 60_000);
});
