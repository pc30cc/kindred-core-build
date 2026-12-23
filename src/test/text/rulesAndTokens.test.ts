// @vitest-environment node
/**
 * Patterns with a repeat in them, over text from outside: a crawl rule with
 * stars, the slashes that end an address. Each reads the text once, and says
 * what it always said.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => ({}) }));

import { canonicalize, isPathAllowed } from '../../../server/services/ai-agent/crawler/urlRules.js';
import { expectQuick, full } from './fixtures.js';

const matches = (path: string, rule: string) =>
  isPathAllowed(`https://shop.example.ir${path}`, { include: [rule], exclude: [] }).allowed;

/** A part of the largest size first: what grows too fast is known before the whole of it is read. */
async function expectQuickUpTo(size: number, make: (size: number) => string, read: (text: string) => unknown, what: string) {
  for (const part of new Set([5_000, 150_000, size])) {
    const text = make(part);
    await expectQuick(() => read(text), `${what}, ${part}`);
  }
}

/** Every text of up to `length` of the characters given. */
function texts(chars: string, length: number): string[] {
  const all = [''];
  for (let from = 0, i = 0; i < length; i++) {
    const until = all.length;
    for (; from < until; from++) for (const char of chars) all.push(all[from] + char);
  }
  return all;
}

describe('crawl rules', () => {
  it('a star stands for any characters, and the rule for the whole path', () => {
    expect(matches('/blog/2026/post', '/blog/*')).toBe(true);
    expect(matches('/blog', '/blog/*')).toBe(false);
    expect(matches('/en/blog/post.html', '*/blog/*.html')).toBe(true);
    expect(matches('/en/blog/post.html5', '*/blog/*.html')).toBe(false);
    expect(matches('/shop/a.b', '/shop/a.*')).toBe(true);
    expect(matches('/shop/axb', '/shop/a.*')).toBe(false);
    expect(matches('/', '*')).toBe(true);
    // Without a star: the path itself and what is under it.
    expect(matches('/blog/post', '/blog')).toBe(true);
    expect(matches('/blogger', '/blog')).toBe(false);
  });

  it('every short rule with stars reads as the same rule with ".*"', () => {
    const paths = texts('ab/', 5).map((path) => `/${path}`);
    for (const rule of texts('a/*', 4).filter((rule) => rule.includes('*'))) {
      const pattern = new RegExp(`^${rule.split('*').join('.*')}$`);
      expect(paths.filter((path) => matches(path, rule)), rule).toEqual(paths.filter((path) => pattern.test(path)));
    }
  });

  it('many stars and a long address', async () => {
    const base = full('a', 200, 'https://shop.example.ir/');
    await expectQuick(() => isPathAllowed(base, { include: [], exclude: ['/*a*a*a*a*b'] }), 'a short address');
    const long = full('a', 2_000_000, 'https://shop.example.ir/');
    for (const rule of ['/*a*a*a*a*a*a*b', `/${'*a'.repeat(249)}b`, `/*${'a'.repeat(240)}b*${'a'.repeat(240)}b`, `/*b${'a'.repeat(490)}*`]) {
      await expectQuick(() => isPathAllowed(long, { include: [], exclude: [rule] }), rule);
    }
  }, 60_000);
});

describe('slashes at the end of an address', () => {
  it('are taken off, and the root keeps its own', () => {
    expect(canonicalize('/a//b///', 'https://shop.example.ir').url).toBe('https://shop.example.ir/a//b');
    expect(canonicalize('https://shop.example.ir').url).toBe('https://shop.example.ir/');
    expect(canonicalize('https://shop.example.ir///').url).toBe('https://shop.example.ir/');
  });

  it('a long run of them inside it', async () => {
    const path = (size: number) => full('/', size, '', 'x/');
    await expectQuickUpTo(2_000_000, path, (text) => canonicalize(`https://shop.example.ir${text}`), 'a link of a page');
  }, 60_000);
});
