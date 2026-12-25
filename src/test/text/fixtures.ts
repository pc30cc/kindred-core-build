/**
 * Ordinary pages and articles, as sites and editors write them, and the
 * largest texts the readers accept: for pageReaders.test.ts and
 * articleReaders.test.ts.
 */
import { expect } from 'vitest';

/** A Persian shop page: entities, comments, nested lists, upper-case and self-closing tags, CDATA in a script. */
export const PERSIAN_PAGE = `<!DOCTYPE html>
<html dir="rtl" lang="fa-IR">
<head>
<meta charset="utf-8" />
<title>
  کفش ورزشی مردانه &amp; زنانه
</title>
<META NAME="Description" CONTENT="خرید کفش &quot;اصل&quot; با ارسال رایگان">
<meta property='og:title' content='کفش'>
<link rel="stylesheet" href="/main.css"><link href="/shoes" rel="canonical">
<style>.a > .b { color: red } /* <p>نه</p> */</style>
<script type="text/javascript">
//<![CDATA[
for (var i = 0; i < 3; i++) document.write('<b>' + i + '</b>');
//]]>
</script>
<script type="application/ld+json">
{"@context":"https://schema.org","@graph":[{"@type":"Product","name":"کفش"},{"@type":["Store","Organization"]}]}
</script>
</head>
<body class="rtl">
<!-- منوی بالا -->
<header><nav><ul>
<li><a href="/">خانه</a></li>
<li><a href='/shoes?page=2&amp;sort=new'>کفش‌ها</a>
  <ul><li><A HREF="https://shop.example.ir/sale" REL="NoFollow">حراج <b>ویژه</b></A></li></ul>
</li>
<li><a href="#top">بالا</a></li><li><a href="mailto:a@example.ir">ایمیل</a></li><li><a name="x">لنگر</a></li>
</ul></nav></header>
<main>
<H1 class="title">کفش <span>ورزشی</span></H1>
<h2>ویژگی‌ها</h2>
<p>وزن&nbsp;کم<br/>و زیره‌ی نرم؛ قیمت &lt; ۲ میلیون تومان.</p>
<img src="/a.jpg" alt="کفش مشکی"><img data-src="/lazy.jpg"/><IMG SRC='/b.jpg' ALT=''>
<svg viewBox="0 0 1 1"><title>آیکن</title><path d="M0 0"/></svg>
<h2 id="s">ارسال</h2>
<ol><li>یک</li><li>دو</li></ol>
</main>
<noscript><p>جاوااسکریپت را روشن کنید</p></noscript>
<form action="/search"><input name="q" /><button>جستجو</button></form>
<footer><p>&copy; فروشگاه</p><a href="/contact">تماس</a></footer>
</body>
</html>`;

/** An English page: two h1s, an old charset declaration, bare "<", an empty element, a template, a broken JSON-LD block. */
export const ENGLISH_PAGE = `<html xml:lang="en" lang="en-GB">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=ISO-8859-1">
<title>Running  shoes</title>
<meta name="robots" content="index,follow">
<meta name="twitter:card" content="summary">
<script type='application/ld+json' id="ld">{broken</script>
<script src="/app.js"></script>
</head>
<body>
<h1></h1>
<h1>All <em>running</em> shoes</h1>
<p>Sizes 5 < 12, and 3 <> 4. "Quoted" &amp; it&#39;s fine.</p>
<p
  class="wide"
>Two
lines</p>
<a
  class="btn"
  href="/size guide"
  rel="noopener nofollow"
>Size
  guide</a>
<a href="javascript:void(0)">No</a> <a href="">Empty</a> <a href="http://[bad">Bad</a>
<template><a href="/hidden">Hidden</a></template>
<aside>Aside text</aside>
<iframe src="https://player.example.com/1"></iframe>
</body></html>`;

/** An article as the editor, a paste from elsewhere and a model leave it. */
export const ARTICLE = `<h1 class="x">راهنمای بازگشت کالا</h1>
<p style="color:red">تا <strong>۷ روز</strong> فرصت دارید.<br />شرایط:</p>
<!-- یادداشت -->
<ul>
  <li>بسته باز نشده باشد</li>
  <li class="y">فاکتور <a href="https://example.ir/invoice" onclick="x()">همراه</a> باشد
    <ol><li>چاپی</li></ol>
  </li>
</ul>
<script>alert(1)</script><style>p{}</style>
<iframe src="https://example.com"></iframe>
<div><a href='/relative'>نسبی</a> <a href=https://example.com/x>بی‌نقل</a></div>
<img src="/a.png"><p>a &lt; b &amp; c</p><BLOCKQUOTE>نقل</BLOCKQUOTE>`;

export const MARKDOWN_ARTICLE = `\`\`\`markdown
# بازگشت کالا

متن **مهم** و _کج_ با \`کد\` و [پیوند](https://example.ir/a?b=1&c=2) و [نسبی](/a) و [نا](https://x y) و [] (z).
ادامه‌ی همان بند *کج دوم*.

## Steps
- one <b>
- two [link](http://example.com)
* three

1. first
2) second

> quoted [a](https://a.example)
> line

---
### \u06f1
\`\`\``;

/** `piece` over and over, `size` characters of it. */
export function full(piece: string, size: number, start = '', end = ''): string {
  return start + piece.repeat(Math.ceil(size / piece.length)) + end;
}

/** Processor time in milliseconds, which a busy machine does not stretch as it does the clock. */
export function cpuTime(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}

/** Runs `read`: the least time it took, over so many runs. */
export function took(read: () => unknown, runs = 1): number {
  return Math.min(...Array.from({ length: runs }, () => {
    const started = cpuTime();
    read();
    return cpuTime() - started;
  }));
}

/** Far more than any of them needs. */
const LIMIT_MS = 2_000;

export async function expectQuick(read: () => unknown, what: string): Promise<void> {
  await new Promise((resolve) => { setImmediate(resolve); }); // the test runner's turn
  expect(took(read), what).toBeLessThan(LIMIT_MS);
}

/** A part of the largest size first: what grows too fast is known before the whole of it is read. */
export async function expectQuickUpTo(
  size: number,
  make: (size: number) => string,
  read: (text: string) => unknown,
  what: string,
): Promise<void> {
  for (const part of [...[5_000, 150_000].filter((part) => part < size), size]) {
    const text = make(part);
    await expectQuick(() => read(text), `${what}, ${part}`);
  }
}
