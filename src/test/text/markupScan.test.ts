// @vitest-environment node
/**
 * shared/markupScan.ts: the building blocks every reader of somebody else's
 * HTML or markdown uses. They answer what the patterns they replaced
 * answered (compared here on many small documents put together from ordinary
 * pieces), except that a ">" inside a quoted attribute value no longer ends
 * its tag; and the time they take grows with the length of the text only.
 */
import { describe, expect, it } from 'vitest';
import {
  elements,
  lastMatch,
  removeComments,
  removeElements,
  replaceMarkdownLinks,
  replaceStartTags,
  replaceTags,
  startTags,
  stripAngles,
  stripTags,
} from '../../../shared/markupScan.js';

/** The same numbers on every run. */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

const PIECES = [
  '<a href="/x">', "<A HREF='https://b.ir/y' class=\"c\">", '</a>', '</A>', '<a>', '<b>', '</b>', '<h1>', '<H1 id="1">', '</h1>',
  '<script>', '<script type="application/ld+json">', '</script>', '<style>', '</style>', '<nav class="n">', '</nav>',
  '<header-menu>', '</header-menu>', '<header>', '</header>', '<title>', '</title>', '<title lang="x">', '<li>', '<li class="k">', '</li>',
  '<!-- متن -->', '<!-- <b> -->', '<!--', '-->', '<!-->', '<!DOCTYPE html>', '<![CDATA[', ']]>', '<br/>', '<img alt="">', '<p\n  class="w"\n>', '</p>',
  ' ', '\n', 'متن', 'word', '&lt;', ' < ', ' > ', '<', '>', '<>', '</', '</>', '=', '"', 'x="',
  '[a](https://b.ir)', '[b](x "y")', '![i](u)', '[]', '[', '](', ')', '(', 'https://z.ir/',
];

function documents(count: number, seed: number): string[] {
  const random = sequence(seed);
  return Array.from({ length: count }, () => Array.from(
    { length: 1 + Math.floor(random() * 14) },
    () => PIECES[Math.floor(random() * PIECES.length)],
  ).join(''));
}

/** Whether a quoted attribute value holds a ">": there the new answer is the better one. */
const QUOTES_AN_END = /=\s*("[^"]*>[^"]*"|'[^']*>[^']*')/;
const DOCUMENTS = documents(3000, 20261223);
const PLAIN_DOCUMENTS = DOCUMENTS.filter((html) => !QUOTES_AN_END.test(html));

function matches(html: string, pattern: RegExp): string[][] {
  return [...html.matchAll(pattern)].map((m) => m.slice(1));
}

describe('the same answer as the pattern it replaces', () => {
  it('has enough ordinary documents to compare', () => {
    expect(PLAIN_DOCUMENTS.length).toBeGreaterThan(2000);
  });

  it('stripAngles', () => {
    for (const text of DOCUMENTS) expect(stripAngles(text, ' ')).toBe(text.replace(/<[^>]*>/g, ' '));
  });

  it('stripTags', () => {
    for (const html of PLAIN_DOCUMENTS) expect(stripTags(html, ' ')).toBe(html.replace(/<[^>]+>/g, ' '));
  });

  it('replaceTags', () => {
    for (const html of PLAIN_DOCUMENTS) expect(replaceTags(html, () => '|')).toBe(html.replace(/<\/?[a-zA-Z][^>]*>/g, '|'));
  });

  it('startTags and replaceStartTags', () => {
    for (const html of PLAIN_DOCUMENTS) {
      expect([...startTags(html, 'a')]).toEqual(matches(html, /<a\b([^>]*)>/gi).flat());
      expect(replaceStartTags(html, 'li', '• ')).toBe(html.replace(/<li\b[^>]*>/gi, '• '));
    }
  });

  it('elements', () => {
    for (const html of PLAIN_DOCUMENTS) {
      for (const [name, pattern] of [
        ['a', /<a\b([^>]*)>([\s\S]*?)<\/a>/gi],
        ['h1', /<h1\b([^>]*)>([\s\S]*?)<\/h1>/gi],
        ['title', /<title\b([^>]*)>([\s\S]*?)<\/title>/gi],
      ] as const) {
        expect([...elements(html, name)].map((e) => [e.attrs, e.inner])).toEqual(matches(html, pattern));
      }
      expect([...elements(html, 'script', (attrs) => attrs.includes('ld+json'))].map((e) => e.inner))
        .toEqual(matches(html, /<script\b[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/gi).flat());
    }
  });

  it('removeElements', () => {
    for (const html of DOCUMENTS) {
      expect(removeElements(html, ['script', 'style', 'nav', 'header'], ' '))
        .toBe(html.replace(/<(script|style|nav|header)\b[\s\S]*?<\/\1>/gi, ' '));
    }
  });

  it('removeComments', () => {
    for (const html of DOCUMENTS) expect(removeComments(html)).toBe(html.replace(/<!--[\s\S]*?-->/g, ''));
  });

  it('replaceMarkdownLinks', () => {
    for (const text of DOCUMENTS) {
      expect(replaceMarkdownLinks(text, (label, target) => (label && target ? `{${label}|${target}}` : null)))
        .toBe(text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '{$1|$2}'));
      expect(replaceMarkdownLinks(text, () => '', { image: true })).toBe(text.replace(/!\[[^\]]*\]\([^)]*\)/g, ''));
      expect(replaceMarkdownLinks(text, (label, target) => (label && /^https?:\/\/./.test(target) ? `{${label}|${target}}` : null), { bare: true }))
        .toBe(text.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '{$1|$2}'));
    }
  });
});

describe('where a tag ends', () => {
  it('a ">" inside a quoted attribute value is part of the value', () => {
    const html = '<div class="[&>svg]:p-2" title=\'a > b\'>یک</div> <a data-if = "x > 1" href="/x">دو</a>';
    expect(stripTags(html, '')).toBe('یک دو');
    expect([...startTags(html, 'a')]).toEqual([' data-if = "x > 1" href="/x"']);
    expect([...elements(html, 'div')]).toEqual([{ attrs: ' class="[&>svg]:p-2" title=\'a > b\'', inner: 'یک' }]);
  });

  it('a quote that is no attribute value does not hold the tag open', () => {
    expect(stripTags('<p "><b>x</b> and "y"', '')).toBe('x and "y"');
    expect(stripTags("don't < 5 > isn't", '')).toBe("don't  isn't");
  });

  it('quotes that never close: the tag ends at its first ">"', () => {
    expect(stripTags('<a href="/x>one</a> two', '')).toBe('one two');
    expect(stripTags(`<a t='>'<a t='>'`, '')).toBe(`''`);
  });

  it('the last of an attribute written twice', () => {
    expect(lastMatch(' xml:lang="en" lang="fa"', /\blang="([^"]*)"/g)?.[1]).toBe('fa');
    expect(lastMatch('', /\blang="([^"]*)"/g)).toBeNull();
  });
});

describe('the time grows with the length only', () => {
  const READERS: Record<string, (text: string) => unknown> = {
    stripAngles: (t) => stripAngles(t, ' '),
    stripTags: (t) => stripTags(t, ' '),
    replaceTags: (t) => replaceTags(t, () => ' '),
    startTags: (t) => [...startTags(t, 'a')].length,
    replaceStartTags: (t) => replaceStartTags(t, 'a', ' '),
    elements: (t) => [...elements(t, 'a')].length,
    'elements, some of them': (t) => [...elements(t, 'a', (attrs) => attrs.includes('href'))].length,
    removeElements: (t) => removeElements(t, ['a', 'script'], ' '),
    'removeElements, spaced': (t) => removeElements(t, ['a', 'script'], ' ', { spaced: true }),
    removeComments,
    replaceMarkdownLinks: (t) => replaceMarkdownLinks(t, (label, target) => (target.startsWith('https:') ? label : null)),
    'replaceMarkdownLinks, bare': (t) => replaceMarkdownLinks(t, (label, target) => (target.startsWith('https:') ? label : null), { bare: true }),
  };
  /** What is repeated, and what ends the text. */
  const TEXTS: [string, string][] = [
    ['<', ''], ['<', '>'], ['<a ', ''], ['<a>', ''], ['<a "', '">'], ['<a t="', ''], ["<a t='>'", ''], [`<a t="'='>`, ''], ['<a t="><a t="', ''],
    ['<a t=   ', '>'], ['<script>', ''], ['<script', '</script>'], ['< ', ''], ['<!--', ''], ['<!', '>'],
    ['[', ''], ['[a](', ''], ['[a](x ', ')'], ['[a](http://x', ' )'], ['![', ']'], ['[a]', '(x)'], [' ', '<'],
  ];

  it.each(Object.keys(READERS))('%s', (name) => {
    const read = READERS[name];
    for (const [piece, end] of TEXTS) {
      const text = piece.repeat(Math.ceil(1_000_000 / piece.length)) + end;
      const started = performance.now();
      read(text);
      expect(performance.now() - started, `${piece} … ${end}`).toBeLessThan(2_000);
    }
  }, 60_000);
});
