/**
 * A help answer that comes after the visitor has left Help (an article, an
 * article's vote, a category's articles) never takes the place of
 * the view they are in; Help shows it when they are back. With the SHIPPED
 * runtime.js, runtime-ext.js, runtime-kb.js and the real renderers
 * (coreFeaturesHarness.ts).
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, type ApiAnswer, type Harness } from './coreFeaturesHarness';

beforeEach(() => { vi.useRealTimers(); resetWindow(); });
afterEach(() => { vi.restoreAllMocks(); });

const RENDERERS = ['default', 't1', 't2'] as const;
const ARTICLE = { slug: 's1', title: 'راهنمای مرجوعی', excerpt: '', content: '<p>تا هفت روز فرصت دارید</p>' };
const KB = { categories: [], articles: [{ slug: 's1', title: 'راهنمای مرجوعی', excerpt: '' }] };

/** Boots with every request `match` names held until release(). */
function held(renderer: (typeof RENDERERS)[number], match: (u: string) => boolean, answer: unknown) {
  const waiting: Array<(a: ApiAnswer) => void> = [];
  const h = boot({
    renderer,
    kb: { ...KB, article: ARTICLE },
    api: (u) => (match(u) ? new Promise<ApiAnswer>((r) => waiting.push(r)) : undefined),
  });
  return { h, asked: () => waiting.length, release: () => { while (waiting.length) waiting.shift()!({ body: answer }); } };
}
const composer = (h: Harness) => h.q('[data-msg-input]');
const inChat = (h: Harness) => !!h.q('[data-chat-messages]') && !!composer(h) && !h.body.textContent!.includes('تا هفت روز فرصت دارید');

for (const renderer of RENDERERS) {
  describe(renderer, () => {
    it('an article that comes once the visitor is back in the chat leaves the chat on screen', async () => {
      const { h, asked, release } = held(renderer, (u) => u.includes('/api/widget/kb/article?'), { article: ARTICLE });
      await flush(30);
      h.runtime.setTab('help', 's1');
      await flush(20);
      expect(asked()).toBe(1);
      h.runtime.setTab('chat');
      await flush(20);
      expect(inChat(h)).toBe(true);
      release();
      await flush(20);
      expect(inChat(h)).toBe(true);
      // Back in Help, the article they asked for is there.
      h.runtime.setTab('help');
      await flush(20);
      expect(h.body.textContent).toContain('تا هفت روز فرصت دارید');
    });

    it('a vote taken after they left leaves the chat on screen', async () => {
      const { h, asked, release } = held(renderer, (u) => u.includes('/feedback'), { ok: true, rating: 'up' });
      await flush(30);
      h.runtime.setTab('help', 's1');
      await flush(20);
      const vote = h.q('[data-kb-rate]');
      expect(vote).not.toBeNull();
      click(vote);
      await flush(5);
      expect(asked()).toBe(1);
      h.runtime.setTab('chat');
      await flush(20);
      release();
      await flush(20);
      expect(inChat(h)).toBe(true);
    });
  });
}

it('t1: a category\'s own articles that come after they left leave the chat on screen', async () => {
  const cat = { id: 'k1', name: 'ارسال', slug: 'send', article_count: 60, description: '' };
  const waiting: Array<(a: ApiAnswer) => void> = [];
  const h = boot({
    renderer: 't1',
    kb: { categories: [cat], articles: [{ slug: 's1', title: 'راهنمای مرجوعی', excerpt: '', category_id: 'k1' }] },
    api: (u) => (u.includes('/api/widget/kb/articles') ? new Promise<ApiAnswer>((r) => waiting.push(r)) : undefined),
  });
  await flush(30);
  h.runtime.setTab('help');
  await flush(20);
  click(h.q('[data-kb-category]'));
  await flush(20);
  expect(waiting).toHaveLength(1);
  h.runtime.setTab('chat');
  await flush(20);
  expect(inChat(h)).toBe(true);
  waiting[0]({ body: { articles: [{ slug: 's2', title: 'هزینه ارسال', excerpt: '', category_id: 'k1' }], next_offset: null } });
  await flush(20);
  expect(inChat(h)).toBe(true);
});
