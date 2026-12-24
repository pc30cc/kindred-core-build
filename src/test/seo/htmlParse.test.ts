import { describe, it, expect } from 'vitest';
import { parseHtml } from '../../../server/services/seo/crawler/htmlParse.js';

const SAMPLE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>  Example  Page Title  </title>
  <meta name="description" content="A concise description of this page.">
  <link rel="canonical" href="https://example.com/page">
  <meta name="robots" content="noindex, nofollow">
  <meta property="og:title" content="Example">
  <meta name="twitter:card" content="summary">
  <script type="application/ld+json">{"@type": "Article", "headline": "hi"}</script>
</head>
<body>
  <h1>Main Heading</h1>
  <h2>Sub A</h2>
  <h2>Sub B</h2>
  <p>Some visible body text with a handful of words in it for counting purposes.</p>
  <a href="/relative">Relative link</a>
  <a href="https://external.example/page" rel="nofollow">External</a>
  <img src="/a.png" alt="described">
  <img src="/b.png">
</body>
</html>`;

describe('parseHtml — SEO metadata extraction', () => {
  const parsed = parseHtml(SAMPLE_HTML, 'https://example.com/page');

  it('extracts and trims the title', () => {
    expect(parsed.title).toBe('Example Page Title');
  });

  it('extracts meta description', () => {
    expect(parsed.metaDescription).toBe('A concise description of this page.');
  });

  it('resolves canonical to an absolute URL', () => {
    expect(parsed.canonicalUrl).toBe('https://example.com/page');
  });

  it('extracts meta robots directives', () => {
    expect(parsed.metaRobots).toBe('noindex, nofollow');
  });

  it('takes the directives of every robots tag, of nothing else', () => {
    const robotsOf = (...tags: string[]) => parseHtml(`<head>${tags.join('')}</head>`, 'https://example.com/').metaRobots;
    expect(robotsOf('<meta name="robots" content="index,follow">', '<meta name="description" content="x">', '<meta content=" noindex " name="ROBOTS">')).toBe('index,follow, noindex');
    expect(robotsOf('<meta name="robots" content="">', '<meta name="robots">', '<meta name="robots" content="nofollow">')).toBe('nofollow');
    expect(robotsOf('<meta name="description" content="noindex">')).toBeNull();
  });

  it('counts headings correctly', () => {
    expect(parsed.h1).toBe('Main Heading');
    expect(parsed.h1Count).toBe(1);
    expect(parsed.h2Count).toBe(2);
  });

  it('resolves relative links to absolute URLs and captures rel', () => {
    const relative = parsed.links.find((l) => l.href === 'https://example.com/relative');
    const external = parsed.links.find((l) => l.href === 'https://external.example/page');
    expect(relative).toBeTruthy();
    expect(external?.rel).toBe('nofollow');
  });

  it('detects images missing alt text', () => {
    expect(parsed.images).toHaveLength(2);
    expect(parsed.images.filter((i) => !i.hasAlt)).toHaveLength(1);
  });

  it('detects Open Graph and Twitter Card presence', () => {
    expect(parsed.hasOpenGraph).toBe(true);
    expect(parsed.hasTwitterCard).toBe(true);
  });

  it('parses valid JSON-LD structured data and collects @type', () => {
    expect(parsed.structuredData.has).toBe(true);
    expect(parsed.structuredData.types).toContain('Article');
    expect(parsed.structuredData.errors).toHaveLength(0);
  });

  it('detects the html lang attribute', () => {
    expect(parsed.lang).toBe('en');
  });

  it('produces a non-zero word count from visible text', () => {
    expect(parsed.wordCount).toBeGreaterThan(5);
  });

  it('flags invalid JSON-LD as a structured-data error instead of throwing', () => {
    const broken = parseHtml('<script type="application/ld+json">{not valid json}</script>', 'https://example.com/');
    expect(broken.structuredData.has).toBe(true);
    expect(broken.structuredData.errors).toContain('invalid_json_ld');
  });
});

const parse = (html: string, address = 'https://x.test/blog/post') => parseHtml(html, address);
const hrefs = (html: string, address?: string) => parse(html, address).links.map((l) => l.href);

describe('parseHtml: attributes, as a browser reads them', () => {
  it('without quotes, as a minifier writes them', () => {
    expect(parse(`<!doctype html><html lang=fa><meta charset=utf-8><meta name=description content="A page">
      <meta name=robots content=noindex><link rel=canonical href=/blog/post/><meta property=og:title content=Hi>
      <meta name=twitter:card content=summary><script type=application/ld+json>{"@type":"Article"}</script>
      <a class=b href=/posts/ rel=nofollow>Posts</a><img src=/a.png alt=Shoe>`)).toMatchObject({
      lang: 'fa', charset: 'utf-8', metaDescription: 'A page', metaRobots: 'noindex',
      canonicalUrl: 'https://x.test/blog/post/', hasOpenGraph: true, hasTwitterCard: true,
      structuredData: { has: true, types: ['Article'], errors: [] },
      links: [{ href: 'https://x.test/posts/', anchorText: 'Posts', rel: 'nofollow' }],
      images: [{ src: '/a.png', hasAlt: true }],
    });
  });

  it('a meta tag with two names is both', () => {
    expect(parse('<meta name="twitter:card" property="og:type" content="summary">')).toMatchObject({ hasOpenGraph: true, hasTwitterCard: true });
  });

  it('by their whole name: `data-href` is another one', () => {
    expect(hrefs('<a data-href="/wrong" href="/right">x</a><a data-href="/none">y</a><a title="href=/no" href="/yes">z</a>'))
      .toEqual(['https://x.test/right', 'https://x.test/yes']);
  });

  it('with their entities decoded, once', () => {
    const page = parse(`<title>Shop &#8211; Home &#x1F389; &raquo; &amp;lt;</title><meta name="description" content="R&#38;D &laquo;x&raquo;">
      <link rel="canonical" href="/list?cat=1&amp;page=2"><a href="/list?cat=1&amp;page=2">a</a><a href="/q?x=1&#38;y=2&copy=3">b</a><a href="&#106;avascript:void(0)">c</a>`);
    expect(page.title).toBe('Shop – Home \u{1F389} » &lt;');
    expect(page.metaDescription).toBe('R&D «x»');
    expect(page.canonicalUrl).toBe('https://x.test/list?cat=1&page=2');
    expect(page.links.map((l) => l.href)).toEqual(['https://x.test/list?cat=1&page=2', 'https://x.test/q?x=1&y=2&copy=3']);
  });
});

describe('parseHtml: only the tags of the page', () => {
  it('a comment, a script, a style and a template hold none', () => {
    expect(parse(`<head><!-- <meta name="robots" content="noindex"><link rel="canonical" href="/old"> --><title>Home</title></head>
      <script>var t = '<h1>a</h1><a href="/s">s</a><img src=/s.png><!--';</script><style>/* <h2>b</h2> */</style>
      <template><h1>c</h1><a href="/t">t</a></template><!-- <script> <a href="/c">c</a> -->
      <h1>Real</h1><a href="/r">r</a><script>x = '-->'</script>`)).toMatchObject({
      title: 'Home', metaRobots: null, canonicalUrl: null, h1: 'Real', h1Count: 1, h2Count: 0, images: [],
      links: [{ href: 'https://x.test/r' }], wordCount: 3,
    });
  });

  it('structured data that is commented out is none; what a page shows without JavaScript is read', () => {
    expect(parse('<!-- <script type="application/ld+json">{"@type":"Old"}</script> --><script type="application/ld+json">{"@type":"New"}</script>').structuredData)
      .toEqual({ has: true, types: ['New'], errors: [] });
    expect(hrefs('<noscript><a href="/plain">x</a></noscript>')).toEqual(['https://x.test/plain']);
  });

  it('what older browsers read as a comment is read as one does today', () => {
    expect(hrefs('<!--[if lt IE 9]><a href="/ie">x</a><![endif]--><!--[if !IE]><!--><a href="/all">x</a><!--<![endif]--><!--><a href="/b">x</a>'))
      .toEqual(['https://x.test/all', 'https://x.test/b']);
  });
});

describe('parseHtml: what relative links start from', () => {
  it.each([
    ['the address', '', 'https://x.test/blog/about'],
    ['the <base href>', '<base href="https://x.test/">', 'https://x.test/about'],
    ['a <base href> without quotes, from the address', '<base target=_top href=/en/>', 'https://x.test/en/about'],
    ['the first <base> that has one', '<base target="_blank"><base href="/one/"><base href="/two/">', 'https://x.test/one/about'],
    ['the address, when the <base> is commented out', '<!-- <base href="/old/"> -->', 'https://x.test/blog/about'],
    ['the address, when its <base> is no web address', '<base href="data:text/html,x">', 'https://x.test/blog/about'],
  ])('%s', (_name, base, address) => {
    const page = parse(`<head>${base}<link rel="canonical" href="about"></head><a href="about">x</a>`);
    expect(page.links.map((l) => l.href)).toEqual([address]);
    expect(page.canonicalUrl).toBe(address);
  });
});

describe('parseHtml: what a page loads over plain http', () => {
  it.each([
    ['a link, whatever its quotes', '<a href="http://seal.test/">x</a><a href=http://seal.test/>x</a><map><area href="http://seal.test/"></map>'],
    ['the page\'s other addresses', '<link rel="canonical" href="http://x.test/"><link rel="alternate" hreflang="fa" href="http://x.test/fa"><link rel="preconnect" href="http://cdn.test">'],
    ['a comment, a script\'s own text, a data attribute', '<!-- <img src="http://x.test/a.png"> --><script>const html = \'<img src="http://x.test/a.png">\'</script><img data-src="http://x.test/a.png" src="/a.png">'],
    ['an address of the page\'s own scheme', '<img src="//cdn.test/a.png"><script src="/a.js"></script><img srcset="/a.png 1x, https://cdn.test/b.png 2x">'],
  ])('is not %s', (_name, html) => {
    expect(parse(html).loadsOverHttp).toBe(false);
  });

  it.each([
    '<img src=http://cdn.test/a.png>', '<img src="/a.png" srcset="/a.png 1x, http://cdn.test/b.png 2x">', '<picture><source srcset="http://cdn.test/a.webp"></picture>',
    '<script src="http://cdn.test/a.js"></script>', '<iframe src="http://map.test/"></iframe>', '<video poster="http://cdn.test/a.jpg"></video>',
    '<audio src=\'http://cdn.test/a.mp3\'></audio>', '<embed src="http://cdn.test/a.pdf">', '<object data="http://cdn.test/a.pdf"></object>', '<input type="image" src="http://cdn.test/a.png">',
    '<link rel="stylesheet" href="http://cdn.test/a.css">', '<link rel="shortcut icon" href="HTTP://cdn.test/a.ico">',
    '<base href="http://x.test/"><img src="a.png">',
  ])('is %s', (html) => {
    expect(parse(html).loadsOverHttp).toBe(true);
  });
});
