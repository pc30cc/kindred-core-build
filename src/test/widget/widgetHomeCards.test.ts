// @vitest-environment node
/** The home cards' rules (shared/widgetHomeCards.ts), and the shipped module's markup (public/widget/runtime-home.js). */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import {
  HOME_CARD_LIMITS, cleanHomeCardsInput, homeCardImageKeys, homeCardSlugs, isHomeImageKey, publicHomeCards, readHomeCards, type HomeCard,
} from '../../../shared/widgetHomeCards';
import { widgetAssetKey } from '../../../server/services/storage/keys';

const WS = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';
const KEY = widgetAssetKey({ workspaceId: WS, category: 'home', fileName: 'card.png' });
const ok = (input: unknown) => {
  const r = cleanHomeCardsInput(input, WS);
  if (r.ok === false) throw new Error(`${r.problem} ${r.index} ${r.field}`);
  return r.value;
};
const image = { id: 'i', type: 'image', image_url: 'https://cdn.example.com/a.png', alt: { en: 'A shelf' } };
const video = { id: 'v', type: 'video', video_url: 'https://cdn.example.com/tour.mp4', title: { en: 'A tour' } };

describe('a save', () => {
  it('keeps the order and only what a card reads', () => {
    expect(ok([
      { id: 'c', type: 'contact', title: { en: ' Talk  to us ', xx: 'no' }, text: { en: '' }, href: 'https://example.com' },
      { id: 'i', type: 'image', image_key: KEY, image_url: 'http://ignored', image_src: 'https://derived', alt: { fa: 'قفسه‌ی کتاب' }, href: 'https://example.com/a' },
      { id: 'a', type: 'article', slug: ' راه-اندازی ' },
      video,
    ])).toEqual([
      { id: 'c', type: 'contact', title: { en: 'Talk to us' } },
      { id: 'i', type: 'image', image_key: KEY, alt: { fa: 'قفسه‌ی کتاب' }, href: 'https://example.com/a' },
      { id: 'a', type: 'article', slug: 'راه-اندازی' },
      video,
    ]);
    expect(ok([])).toEqual([]);
  });

  it.each([
    [{}, 'not_a_list', null, null],
    [Array.from({ length: 5 }, (_, i) => ({ ...image, id: `i${i}` })), 'too_many', null, null],
    [[image, { ...image }], 'duplicate_id', 1, 'id'],
    [[{ ...image, id: 'A b' }], 'invalid_id', 0, 'id'],
    [[{ id: 'x', type: 'html', html: '<iframe>' }], 'invalid_type', 0, 'type'],
    [[{ ...image, alt: {} }], 'alt_required', 0, 'alt'],
    [[{ ...image, alt: { en: 'x'.repeat(121) } }], 'text_too_long', 0, 'alt'],
    [[{ ...image, alt: { en: 'x'.repeat(2_000_000) } }], 'text_too_long', 0, 'alt'],
    [[{ ...image, image_url: '' }], 'invalid_image', 0, 'image_url'],
    [[{ ...image, image_url: 'data:image/svg+xml,<svg/>' }], 'invalid_url', 0, 'image_url'],
    [[{ ...image, href: 'javascript:alert(1)' }], 'invalid_url', 0, 'href'],
    [[{ ...image, href: 'https://user:secret@example.com' }], 'invalid_url', 0, 'href'],
    [[{ ...image, image_key: KEY.replace(WS, OTHER) }], 'invalid_image', 0, 'image_key'],
    [[{ ...video, video_url: 'http://example.com/a.mp4' }], 'invalid_url', 0, 'video_url'],
    [[{ ...video, title: { en: ' ' } }], 'title_required', 0, 'title'],
    [[{ id: 'a', type: 'article', slug: 'a/../b' }], 'invalid_slug', 0, 'slug'],
    // `featured=` is a list with commas.
    [[{ id: 'a', type: 'article', slug: 'a,b' }], 'invalid_slug', 0, 'slug'],
    [[{ id: 'c', type: 'contact' }], 'title_required', 0, 'title'],
  ])('refuses %j', (input, problem, index, field) => {
    expect(cleanHomeCardsInput(input, WS)).toEqual({ ok: false, problem, index, field });
  });

  it('the longest list there can be fits the column', () => {
    const words = (n: number) => ({ fa: 'ی'.repeat(n), en: '😀'.repeat(n), tr: 'ş'.repeat(n) });
    const url = (n: number) => `https://example.com/${'x'.repeat(HOME_CARD_LIMITS.url - 21)}${n}`;
    const cards = [1, 2, 3, 4].map((n) => ({
      id: `c${n}`, type: 'image', image_url: url(n), href: url(n), alt: words(HOME_CARD_LIMITS.text), title: words(HOME_CARD_LIMITS.title),
    }));
    const size = Buffer.byteLength(JSON.stringify(ok(cards)));
    expect(size).toBeLessThanOrEqual(HOME_CARD_LIMITS.bytes);
    expect(HOME_CARD_LIMITS.bytes).toBeLessThan(16_384);
  });

  it('an uploaded picture is a key under this workspace’s own home folder only', () => {
    expect(isHomeImageKey(KEY, WS)).toBe(true);
    for (const key of [
      KEY.replace(WS, OTHER), widgetAssetKey({ workspaceId: WS, category: 'launcher', fileName: 'a.png' }), `${KEY}/../x`, `https://x/${KEY}`, '', null,
    ]) expect(isHomeImageKey(key, WS), String(key)).toBe(false);
  });
});

describe('what visitors get', () => {
  const cards = ok([
    { id: 'a', type: 'article', slug: 'setup', title: { fa: 'نصب' } },
    { id: 'i', type: 'image', image_key: KEY, alt: { en: 'A shelf', fa: 'قفسه' }, href: 'https://example.com/a' },
    video,
    { id: 'c', type: 'contact', title: { en: 'Talk to us' }, text: { en: 'We are here' } },
  ]);
  const give = (over: Partial<Parameters<typeof publicHomeCards>[0]> = {}) => publicHomeCards({
    cards, locales: ['fa', 'en'], imageUrl: (key) => `https://files.example.com/${key}`, chatEnabled: true, kbEnabled: true, ...over,
  });

  it('one language, links ready, no storage key of its own', () => {
    expect(give()).toEqual([
      { id: 'a', type: 'article', slug: 'setup', title: 'نصب' },
      { id: 'i', type: 'image', src: `https://files.example.com/${KEY}`, alt: 'قفسه', href: 'https://example.com/a' },
      { id: 'v', type: 'video', kind: 'file', src: 'https://cdn.example.com/tour.mp4', title: 'A tour' },
      { id: 'c', type: 'contact', title: 'Talk to us', text: 'We are here' },
    ]);
    expect(JSON.stringify(give())).not.toContain('image_key');
  });

  it('a card with nothing behind it is not given', () => {
    expect(give({ kbEnabled: false, chatEnabled: false, imageUrl: () => null }).map((c) => c.id)).toEqual(['v']);
  });

  it('a video page is a link, never a player', () => {
    const page = ok([{ ...video, video_url: 'https://videos.example.com/watch?v=a.mp4' }]);
    expect(give({ cards: page })[0]).toMatchObject({ kind: 'link' });
  });

  it('a stored list is read leniently, card by card', () => {
    expect(readHomeCards([...cards, { id: 'x', type: 'html' }], WS)).toEqual(cards);
    expect(readHomeCards([{ ...image, image_url: 'http://x' }, cards[0]], WS)).toEqual([cards[0]]);
    expect(readHomeCards('x', WS)).toEqual([]);
    expect(homeCardImageKeys(cards)).toEqual([KEY]);
    expect(homeCardSlugs(cards)).toEqual(['setup']);
  });
});

describe('public/widget/runtime-home.js', () => {
  const dom = new JSDOM('<div id="r"></div>');
  const win = {} as { __gs_mod_home: { v: number; html: (vm: unknown) => string } };
  new Function('window', readFileSync(resolve(process.cwd(), 'public/widget/runtime-home.js'), 'utf8'))(win);
  const draw = (cards: unknown[]) => {
    const root = dom.window.document.getElementById('r')!;
    root.innerHTML = win.__gs_mod_home.html({ cards, t: { video: 'Play the video', newTab: 'opens in a new tab' } });
    return root;
  };

  it('draws every kind with the hooks Core binds, and nothing that plays or loads by itself', () => {
    const all: HomeCard[] = ok([
      { id: 'a', type: 'article', slug: 'setup', title: { en: 'Set up' } }, { ...image, href: 'https://example.com/a' }, video,
      { id: 'c', type: 'contact', title: { en: 'Talk to us' } },
    ]);
    const root = draw(publicHomeCards({ cards: all, locales: ['en'], imageUrl: () => null, chatEnabled: true, kbEnabled: true }));
    expect(root.children).toHaveLength(4);
    expect(root.querySelector('[data-home-article="setup"]')!.textContent).toBe('Set up');
    expect(root.querySelector('[data-home-action="chat"]')!.textContent).toBe('Talk to us');
    const a = root.querySelector('a')!;
    expect([a.target, a.rel]).toEqual(['_blank', 'noopener noreferrer']);
    const img = root.querySelector('img')!;
    expect([img.getAttribute('loading'), img.getAttribute('referrerpolicy'), img.alt]).toEqual(['lazy', 'no-referrer', 'A shelf']);
    const player = root.querySelector('video')!;
    expect([player.hasAttribute('autoplay'), player.getAttribute('preload'), player.hasAttribute('controls')]).toEqual([false, 'none', true]);
    expect(root.querySelector('iframe')).toBeNull();
    expect(draw([]).innerHTML).toBe('');
    expect(draw([{ type: 'later' }, null]).innerHTML).toBe('');
  });

  it('writes every value as text', () => {
    const x = '"><img src=x onerror=alert(1)>';
    const root = draw([
      { id: 'a', type: 'article', slug: x, title: x, excerpt: x }, { id: 'i', type: 'image', src: x, alt: x, title: x, href: x },
      { id: 'v', type: 'video', kind: 'file', src: x, title: x, poster: x }, { id: 'w', type: 'video', kind: 'link', src: x, title: x, poster: x },
      { id: 'c', type: 'contact', title: x, text: x },
    ]);
    expect(root.querySelectorAll('[onerror]')).toHaveLength(0);
    expect(root.querySelector('[data-home-article]')!.getAttribute('data-home-article')).toBe(x);
  });
});
