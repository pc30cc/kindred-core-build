/**
 * The home cards on the page (docs/visitor-widget/P1.md §3), with the SHIPPED
 * runtime.js, runtime-home.js, runtime-kb.js and the real renderers
 * (coreFeaturesHarness.ts): asked for only when there are cards and an open
 * panel shows home; the last thing in home's scroller, the same node through
 * its repaints; an article only while it is published; a video that plays is
 * not cut off by a repaint; a picture that fails leaves no hole; and nothing
 * is sent for the visitor.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, type BootOptions, type Harness } from './coreFeaturesHarness';
import type { PublicHomeCard } from '../../../shared/widgetHomeCards';

beforeEach(() => { vi.useRealTimers(); resetWindow(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const RENDERERS = ['default', 't1', 't2'] as const;
const ARTICLE: PublicHomeCard = { id: 'a', type: 'article', slug: 'returns' };
const CONTACT: PublicHomeCard = { id: 'c', type: 'contact', title: 'با ما گفتگو کنید' };
const PICTURE: PublicHomeCard = { id: 'p', type: 'image', src: 'https://files.test/p.png', alt: 'یک قفسه', href: 'https://example.com/sale' };
const FILM: PublicHomeCard = { id: 'v', type: 'video', kind: 'file', src: 'https://files.test/v.mp4', title: 'معرفی' };
const STYLE = 'https://cdn.test/widget/runtime-home.12345678.css';

function start(renderer: (typeof RENDERERS)[number], cards: PublicHomeCard[] | undefined, opts: BootOptions & { featured?: () => unknown; status?: number } = {}) {
  const { featured, ...rest } = opts;
  return boot({
    renderer,
    ...rest,
    config: { ...(cards ? { homeCards: cards, homeStyleUrl: STYLE, loaderVersion: 'v9', modules: { home: 'https://cdn.test/widget/runtime-home.12345678.js' } } : {}), ...rest.config },
    api: (u, init) => rest.api?.(u, init) ?? (u.includes('/kb/categories')
      ? { body: { categories: [], articles: [{ slug: 'returns', title: 'مرجوعی', excerpt: 'هفت روز' }], article_total: 1, ...(featured ? { featured: featured() } : {}) } }
      : undefined),
  });
}
const links = (h: Harness) => Array.from(h.shadow.querySelectorAll<HTMLLinkElement>('link[data-gs-home]'));
const styled = async (h: Harness) => { await flush(20); links(h).at(-1)?.dispatchEvent(new Event('load')); await flush(5); };
const box = (h: Harness) => h.q('[data-home-cards]');
const live = () => [{ slug: 'returns', title: 'شرایط مرجوعی', excerpt: 'تا هفت روز' }];
const asked = (h: Harness, name: string) => h.scripts.filter((s) => s.includes(name)).length;
const quiet = (h: Harness) => expect(h.posts.filter((p) => p.url === 'chat:sendMessage' || /\/message(\?|$)/.test(p.url))).toEqual([]);

for (const renderer of RENDERERS) {
  describe(renderer, () => {
    it('no cards: nothing is asked for and home has none', async () => {
      const h = start(renderer, undefined);
      await flush(40);
      expect(asked(h, 'runtime-home')).toBe(0);
      expect(links(h)).toEqual([]);
      expect(box(h)).toBeNull();
      expect(h.fetches.filter((u) => u.includes('/kb/categories')).every((u) => !u.includes('featured'))).toBe(true);
    });

    it('drawn with their stylesheet, last in home\'s scroller; an article with its live title, opened by a press', async () => {
      const h = start(renderer, [ARTICLE, PICTURE, CONTACT], { featured: live, kb: {}, api: (u) => (u.includes('/kb/article?')
        ? { body: { article: { slug: 'returns', title: 'شرایط مرجوعی', excerpt: '', content: '<p>متن کامل</p>' } } } : undefined) });
      await flush(30);
      expect(asked(h, 'runtime-home')).toBe(1);
      expect(box(h), 'waits for its stylesheet').toBeNull();
      expect(links(h).map((l) => l.href)).toEqual([STYLE]);
      expect(h.fetches.find((u) => u.includes('/kb/categories'))).toContain('featured=returns');
      await styled(h);
      const cards = box(h)!;
      expect(cards.parentElement!.classList.contains('wy-home-scroll')).toBe(true);
      expect(cards.parentElement!.lastElementChild).toBe(cards);
      expect(cards.children).toHaveLength(3);
      expect(cards.textContent).toContain('شرایط مرجوعی');
      expect(cards.textContent).toContain('تا هفت روز');
      quiet(h);
      click(cards.querySelector('[data-home-article]'));
      await flush(20);
      expect(h.panel.getAttribute('data-view')).toBe('help');
      expect(h.body.textContent).toContain('متن کامل');
      expect(h.fetches.filter((u) => u.includes('/kb/article?'))).toHaveLength(1);
      quiet(h);
    });

    it('the contact card opens one conversation and sends nothing', async () => {
      const h = start(renderer, [CONTACT]);
      await styled(h);
      click(box(h)!.querySelector('[data-home-action="chat"]'));
      await flush(20);
      expect(h.panel.getAttribute('data-view')).toBe('chat');
      quiet(h);
    });

    it('away with the offline message alone: no contact card, the picture stays', async () => {
      const h = start(renderer, [CONTACT, PICTURE], {
        config: { availability: { state: 'offline', offline_mode: 'show_offline_message', live_chat_enabled: false, offline_message: 'فردا هستیم' } },
      });
      await styled(h);
      expect((h.lastCall('homeHtml')![0] as { chatEnabled: boolean }).chatEnabled).toBe(false);
      expect(box(h)!.children).toHaveLength(1);
      expect(box(h)!.querySelector('[data-home-action="chat"]')).toBeNull();
      expect(box(h)!.querySelector('img')).not.toBeNull();
    });

    it('the node lives through home\'s repaints; a video that plays holds them back until it stops', async () => {
      const h = start(renderer, [FILM, CONTACT]);
      await styled(h);
      const cards = box(h)!;
      const paints = () => h.calls.filter((c) => c.surface === 'homeHtml').length;
      h.runtime.refreshIdentity();
      await flush(20);
      expect(box(h)).toBe(cards);
      expect(cards.parentElement!.lastElementChild).toBe(cards);
      // One listener still: a press opens the chat once (below, by its paint).
      const film = cards.querySelector('video')!;
      expect(film.getAttribute('preload')).toBe('none');
      expect(film.hasAttribute('autoplay')).toBe(false);
      const playing = { paused: false };
      Object.defineProperty(film, 'paused', { get: () => playing.paused });
      const pause = vi.fn(() => { playing.paused = true; film.dispatchEvent(new Event('pause')); });
      film.pause = pause;
      const before = paints();
      h.runtime.refreshIdentity();
      await flush(20);
      expect(paints()).toBe(before);
      playing.paused = true;
      film.dispatchEvent(new Event('pause'));
      await new Promise((r) => setTimeout(r, 420));
      expect(paints()).toBe(before + 1);
      expect(box(h)).toBe(cards);
      // Another view, and a closed panel, stop it.
      playing.paused = false;
      h.runtime.setTab('chat');
      expect(pause).toHaveBeenCalledTimes(1);
      h.runtime.setTab('home');
      await flush(20);
      expect(box(h)).toBe(cards);
      playing.paused = false;
      h.runtime.close();
      expect(pause).toHaveBeenCalledTimes(2);
      await new Promise((r) => setTimeout(r, 420));
      h.runtime.open();
      await flush(20);
      expect(box(h)).toBe(cards);
      quiet(h);
    });
  });
}

describe('a video with a cover', () => {
  const COVERED: PublicHomeCard = { ...FILM, poster: 'https://third.test/cover.jpg' } as PublicHomeCard;
  it('the cover is a lazy picture with no referrer over a player that names no poster; a press takes it off and starts the video', async () => {
    const h = start('default', [COVERED]);
    await styled(h);
    const cards = box(h)!;
    const film = cards.querySelector('video')!;
    const cover = cards.querySelector<HTMLButtonElement>('[data-home-play]')!;
    expect(film.hasAttribute('poster')).toBe(false);
    expect(cover.getAttribute('aria-label')).toBe('پخش ویدیو: معرفی');
    const img = cover.querySelector('img')!;
    expect([img.src, img.getAttribute('loading'), img.getAttribute('referrerpolicy')]).toEqual(['https://third.test/cover.jpg', 'lazy', 'no-referrer']);
    const play = vi.fn(() => Promise.reject(new Error('NotAllowedError')));
    film.play = play;
    click(cover.querySelector('svg'));
    await flush(5);
    expect(play).toHaveBeenCalledTimes(1);
    expect(cards.querySelector('[data-home-play]')).toBeNull();
    // And it stays off through a repaint.
    h.runtime.refreshIdentity();
    await flush(20);
    expect(box(h)!.querySelector('[data-home-play]')).toBeNull();
    quiet(h);
  });
});

describe('what the cards may not do', () => {
  it('an article taken back leaves home at the next visit; one the server cannot tell about stays', async () => {
    const start0 = Date.now();
    let now = start0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    let featured: unknown = live();
    const h = start('default', [ARTICLE, CONTACT], { featured: () => featured });
    await styled(h);
    expect(box(h)!.children).toHaveLength(2);
    const visit = async () => { now += 61_000; h.runtime.setTab('chat'); await flush(10); h.runtime.setTab('home'); await flush(20); };
    featured = undefined;
    await visit();
    expect(box(h)!.children).toHaveLength(2);
    featured = [];
    await visit();
    expect(box(h)!.children).toHaveLength(1);
    expect(box(h)!.querySelector('[data-home-article]')).toBeNull();
  });

  it('the owner\'s own title comes before the article\'s; markup in it is text', async () => {
    const h = start('default', [{ ...ARTICLE, title: '<img src=x onerror=alert(1)>' } as PublicHomeCard], { featured: live });
    await styled(h);
    expect(box(h)!.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(box(h)!.querySelector('img')).toBeNull();
    expect(box(h)!.textContent).not.toContain('شرایط مرجوعی');
  });

  it('a closed panel asks for nothing; opening it does', async () => {
    const h = start('default', [CONTACT], { open: false });
    await flush(30);
    expect(asked(h, 'runtime-home')).toBe(0);
    h.runtime.open();
    await styled(h);
    expect(asked(h, 'runtime-home')).toBe(1);
    expect(box(h)).not.toBeNull();
  });

  it('a module that fails costs the cards alone', async () => {
    const h = start('default', [CONTACT], { home: 'fail' });
    await styled(h);
    // The hashed name, then the canonical one.
    expect(asked(h, 'runtime-home')).toBe(2);
    expect(box(h)).toBeNull();
    expect(h.q('.wy-home-scroll')).not.toBeNull();
  });

  it('a stylesheet that is gone is asked for by its canonical name; one that never answers waits three seconds', async () => {
    const h = start('default', [CONTACT]);
    await flush(20);
    links(h)[0].dispatchEvent(new Event('error'));
    expect(links(h).map((l) => l.href)).toEqual(['https://cdn.test/widget/runtime-home.css?v=v9']);
    links(h)[0].dispatchEvent(new Event('error'));
    await flush(5);
    expect(box(h)).not.toBeNull();

    resetWindow();
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const slow = start('default', [CONTACT]);
    await vi.advanceTimersByTimeAsync(2900);
    expect(box(slow)).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    expect(box(slow)).not.toBeNull();
  });

  it('a picture that cannot load goes, and with it a card that has no words', async () => {
    const h = start('default', [PICTURE, { ...PICTURE, id: 'q', title: 'حراج' } as PublicHomeCard]);
    await styled(h);
    const [bare, titled] = Array.from(box(h)!.children) as HTMLElement[];
    for (const card of [bare, titled]) card.querySelector('img')!.dispatchEvent(new Event('error'));
    expect(bare.style.display).toBe('none');
    expect(titled.style.display).toBe('');
    expect(titled.querySelector('img')!.style.display).toBe('none');
    // And it stays so through a repaint.
    h.runtime.refreshIdentity();
    await flush(20);
    expect((box(h)!.children[0] as HTMLElement).style.display).toBe('none');
  });
});
