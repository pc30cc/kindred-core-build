/**
 * Help's states (docs/visitor-widget/P1.md §6), in every template, with the
 * SHIPPED runtime.js, runtime-ext.js, runtime-kb.js and the real renderers
 * (coreFeaturesHarness.ts):
 *
 *  - a list that could not be read says so, with the way into the chat, and
 *    is read again only when the visitor asks (never by a render);
 *  - "Retry" there asks once more, with the chat on or off, and `default`'s
 *    home keeps the way into Help meanwhile;
 *  - a category whose own articles did not come says so too, never "empty";
 *  - a later failure keeps the last good list;
 *  - nothing published: Help is not offered, yet a link to it still opens it;
 *  - a search that failed is not "no answer"; an article taken back says so
 *    and leaves the list; a search's outcome is said to a screen reader;
 *  - the visitor's draft survives a visit to Help, and no message is sent.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, typeInto, type ApiAnswer, type BootOptions, type Harness } from './coreFeaturesHarness';

beforeEach(() => { vi.useRealTimers(); resetWindow(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const RENDERERS = ['default', 't1', 't2'] as const;
const LOAD_ERROR = 'مقاله‌ها بارگذاری نشد. کمی بعد دوباره امتحان کنید یا در گفتگو بپرسید.';
const LOAD_ERROR_NO_CHAT = 'مقاله‌ها بارگذاری نشد. کمی بعد دوباره امتحان کنید.';
const SEARCH_ERROR = 'جستجو انجام نشد. دوباره امتحان کنید.';
const GONE = 'این مقاله دیگر در دسترس نیست.';
const NONE = 'مقاله‌ای یافت نشد';
const ZERO = 'مقاله‌ای با جست‌وجوی شما مطابقت ندارد.';
const art = (slug: string, title = `عنوان ${slug}`) => ({ slug, title, excerpt: '' });
const list = (...slugs: string[]) => ({ body: { categories: [], articles: slugs.map((s) => art(s)), article_total: slugs.length } });
const FAIL: ApiAnswer = { status: 503, body: { error: 'unavailable' } };

/** Boots with the help list's answers in order (the last one repeats). */
function help(renderer: (typeof RENDERERS)[number], answers: ApiAnswer[], opts: BootOptions & { more?: (u: string) => ApiAnswer | undefined } = {}) {
  let n = 0;
  const h = boot({
    renderer,
    ...opts,
    // A plan with the help search of `default` (t1 and t2 always have theirs).
    config: { helpSearch: true, ...opts.config },
    api: (u) => (u.includes('/kb/categories') ? answers[Math.min(n++, answers.length - 1)] : opts.more?.(u)),
  });
  return { h, asked: () => n };
}
const text = (h: Harness) => h.body.textContent || '';
const quiet = (h: Harness) => {
  expect(h.posts.filter((p) => p.url === 'chat:sendMessage' || /\/(message|conversations)(\?|$)/.test(p.url))).toEqual([]);
  expect(h.fetches.some((u) => /\/api\/widget\/message(\?|$)/.test(u))).toBe(false);
};
const composer = (h: Harness) => h.q<HTMLTextAreaElement>('[data-msg-input]')!;

for (const renderer of RENDERERS) {
  describe(renderer, () => {
    it('a list that failed says so and offers the chat; a repaint asks nothing, coming back does', async () => {
      const { h, asked } = help(renderer, [FAIL, FAIL, list('s1')]);
      await flush(30);
      expect(asked()).toBe(1);
      h.runtime.refreshIdentity();
      await flush(20);
      expect(asked()).toBe(1);
      h.runtime.setTab('help');
      await flush(20);
      expect(asked()).toBe(2);
      expect(text(h)).toContain(LOAD_ERROR);
      expect(text(h)).not.toContain(NONE);
      expect(h.q('[data-kb-action="switch-chat"]')).not.toBeNull();
      // Painted again (the visitor's identity answered): not asked again.
      h.runtime.refreshIdentity();
      await flush(20);
      expect(asked()).toBe(2);
      h.runtime.setTab('home');
      await flush(20);
      expect(asked()).toBe(3);
      h.runtime.setTab('help');
      await flush(20);
      expect(text(h)).toContain('عنوان s1');
      expect(text(h)).not.toContain(LOAD_ERROR);
      quiet(h);
    });

    it('its way into the chat works, and nothing is sent for the visitor', async () => {
      const { h } = help(renderer, [FAIL]);
      await flush(30);
      h.runtime.setTab('help');
      await flush(20);
      click(h.q('[data-kb-action="switch-chat"]'));
      await flush(20);
      expect(h.panel.getAttribute('data-view')).toBe('chat');
      expect(composer(h)).not.toBeNull();
      quiet(h);
    });

    it('chat off: the words name no chat, and no button leads to one', async () => {
      const { h } = help(renderer, [FAIL], { config: { features: { chat: false, knowledgeBase: true } } });
      await flush(30);
      h.runtime.setTab('help');
      await flush(20);
      expect(text(h)).toContain(LOAD_ERROR_NO_CHAT);
      expect(text(h)).not.toContain('در گفتگو بپرسید');
      expect(h.q('[data-kb-action="switch-chat"]')).toBeNull();
    });

    for (const chat of [true, false]) {
      it(`Retry asks again, chat ${chat ? 'on' : 'off'}: it fails and says so, then the articles are there, focused`, async () => {
        const { h, asked } = help(renderer, [FAIL, FAIL, FAIL, list('s1')], { config: { features: { chat, knowledgeBase: true } } });
        await flush(30);
        h.runtime.setTab('home');
        await flush(20);
        // From home by its own way in, where the template's home has one.
        const door = h.body.querySelector('[data-view="help"], [data-home-action="help"]');
        if (renderer === 'default') expect(door).not.toBeNull();
        if (door) click(door); else h.runtime.setTab('help');
        await flush(20);
        const n = asked();
        const retry = () => h.q<HTMLButtonElement>('[data-kb-retry]');
        expect(retry()!.textContent).toBe('تلاش مجدد');
        click(retry());
        expect(retry()!.getAttribute('aria-busy')).toBe('true');
        click(retry());
        await flush(20);
        expect(asked()).toBe(n + 1);
        if (n + 1 < 4) {
          expect(text(h)).toContain(chat ? LOAD_ERROR : LOAD_ERROR_NO_CHAT);
          expect(h.shadow.activeElement).toBe(retry());
          expect(retry()!.hasAttribute('aria-busy')).toBe(false);
          click(retry());
          await flush(20);
        }
        expect(retry()).toBeNull();
        expect(text(h)).toContain('عنوان s1');
        expect(h.shadow.activeElement).toBe(h.q('[data-kb-slug="s1"]'));
        quiet(h);
      });
    }

    it('nothing published: nothing to retry; an article link that could not be read is asked again by its button', async () => {
      let n = 0;
      const { h } = help(renderer, [list()], {
        more: (u) => (u.includes('/kb/article?') ? ((n += 1) === 1 ? FAIL : { body: { article: { ...art('s1'), content: '<p>متن مقاله</p>' } } }) : undefined),
      });
      await flush(30);
      h.runtime.setTab('kb');
      await flush(20);
      expect(h.q('[data-kb-retry]')).toBeNull();
      h.runtime.setTab('help', 's1');
      await flush(30);
      expect(text(h)).toContain(LOAD_ERROR);
      click(h.q('[data-kb-retry]'));
      await flush(20);
      expect(text(h)).toContain('متن مقاله');
    });

    it('nothing published: home does not offer Help and the panel says so to the menu; a link to it still opens, with the way to the team', async () => {
      const { h } = help(renderer, [list()]);
      await flush(30);
      expect((h.lastCall('homeHtml')![0] as { kbEnabled: boolean }).kbEnabled).toBe(false);
      expect(h.panel.classList.contains('kb-none')).toBe(true);
      h.runtime.setTab('kb');
      await flush(20);
      expect(h.panel.getAttribute('data-view')).toBe('help');
      expect(text(h)).toContain(NONE);
      expect(text(h)).not.toContain(LOAD_ERROR);
      expect(h.q('[data-kb-action="switch-chat"]')).not.toBeNull();
    });

    it('articles published, or a list that failed: Help is offered', async () => {
      for (const answers of [[list('s1')], [FAIL]]) {
        resetWindow();
        vi.restoreAllMocks();
        const { h } = help(renderer, answers);
        await flush(30);
        expect((h.lastCall('homeHtml')![0] as { kbEnabled: boolean }).kbEnabled).toBe(true);
        expect(h.panel.classList.contains('kb-none')).toBe(false);
      }
    });

    it('an article is published, then taken back: Help follows after a minute, and a failed read in between keeps the list', async () => {
      const start = Date.now();
      let now = start;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      const { h, asked } = help(renderer, [list('s1'), list('s1', 's2'), FAIL, list('s1')]);
      await flush(30);
      const open = async () => { h.runtime.setTab('home'); await flush(20); h.runtime.setTab('help'); await flush(20); };
      await open();
      expect(text(h)).not.toContain('عنوان s2');
      expect(asked()).toBe(1);
      now = start + 61_000;
      await open();
      expect(text(h)).toContain('عنوان s2');
      now = start + 122_000;
      h.runtime.setTab('home');
      await flush(20);
      expect(asked()).toBe(3);
      // The read failed: the last good list, no error in its place.
      expect((h.lastCall('homeHtml')![0] as { articles: unknown[] }).articles).toHaveLength(2);
      h.runtime.setTab('help');
      // What is known is on screen at once, before the answer.
      expect(text(h)).toContain('عنوان s2');
      await flush(20);
      expect(asked()).toBe(4);
      expect(text(h)).not.toContain('عنوان s2');
      expect(text(h)).toContain('عنوان s1');
      quiet(h);
    });

    it('an article taken back meanwhile: told so above the list, which is read again without it', async () => {
      const { h, asked } = help(renderer, [list('s1', 's2'), list('s2')], {
        more: (u) => (u.includes('/kb/article?') ? { status: 404, body: { error: 'not_found' } } : undefined),
      });
      await flush(30);
      h.runtime.setTab('help');
      await flush(20);
      click(h.q('[data-kb-slug="s1"]'));
      await flush(20);
      expect(asked()).toBe(2);
      const said = h.q('[data-kb-notice]')!;
      expect(said.textContent).toBe(GONE);
      expect(said.getAttribute('role')).toBe('status');
      expect(h.q('[data-kb-slug="s1"]')).toBeNull();
      expect(h.q('[data-kb-slug="s2"]')).not.toBeNull();
      // Gone with the next thing the visitor does.
      h.runtime.setTab('home');
      h.runtime.setTab('help');
      await flush(20);
      expect(h.q('[data-kb-notice]')).toBeNull();
    });

    it('a link to an article that is gone, with nothing else published, says it in place of "nothing here"', async () => {
      const { h } = help(renderer, [list()], { more: (u) => (u.includes('/kb/article?') ? { status: 404 } : undefined) });
      await flush(30);
      h.runtime.setTab('help', 's1');
      await flush(30);
      expect(text(h)).toContain(GONE);
      expect(h.q('[data-kb-notice]')).toBeNull();
      expect(h.q('.wy-skeleton')).toBeNull();
    });

    it('an article that could not be read: the list stays, with why, and is not read again', async () => {
      const { h, asked } = help(renderer, [list('s1')], { more: (u) => (u.includes('/kb/article?') ? FAIL : undefined) });
      await flush(30);
      h.runtime.setTab('help');
      await flush(20);
      click(h.q('[data-kb-slug="s1"]'));
      await flush(20);
      expect(h.q('[data-kb-notice]')!.textContent).toBe(LOAD_ERROR);
      expect(h.q('[data-kb-slug="s1"]')).not.toBeNull();
      expect(asked()).toBe(1);
    });

    it('a draft in the composer, Help, an article and back: the draft is there and nothing was sent', async () => {
      const { h } = help(renderer, [list('s1')], {
        more: (u) => (u.includes('/kb/article?') ? { body: { article: { ...art('s1'), content: '<p>متن مقاله</p>' } } } : undefined),
      });
      await flush(30);
      h.runtime.setTab('chat');
      await flush(20);
      typeInto(composer(h), 'سفارش من کی');
      h.runtime.setTab('help');
      await flush(20);
      click(h.q('[data-kb-slug="s1"]'));
      await flush(20);
      expect(text(h)).toContain('متن مقاله');
      click(h.q('[data-kb-action="back"], [data-view-back]'));
      await flush(20);
      expect(h.q('[data-kb-slug="s1"]')).not.toBeNull();
      h.runtime.setTab('chat');
      await flush(20);
      expect(composer(h).value).toBe('سفارش من کی');
      quiet(h);
    });
  });
}

describe('a category past the first page', () => {
  const CAT = { id: 'c9', name: 'پرداخت', article_count: 3 };
  const first = { body: { categories: [CAT], articles: [art('s1')], article_total: 60 } };
  const rows = (h: Harness) => Array.from(h.body.querySelectorAll('[data-kb-slug]')).map((el) => el.getAttribute('data-kb-slug'));
  for (const renderer of ['t1', 't2'] as const) {
    it(`${renderer}: loading rows first, then why it did not come, then (Retry) its articles; "empty" is never said`, async () => {
      let answer: (a: ApiAnswer) => void = () => {};
      const { h } = help(renderer, [first], { more: (u) => (u.includes('/kb/articles?') ? new Promise((r) => { answer = r; }) as never : undefined) });
      await flush(30);
      h.runtime.setTab('help');
      await flush(20);
      const empty = () => { expect(text(h)).not.toContain(NONE); expect(text(h)).not.toContain('۰ مقاله'); };
      click(h.q('[data-kb-category="c9"]'));
      await flush(20);
      empty();
      expect(h.q('.wy-sk-group, .sk')).not.toBeNull();
      expect(text(h)).not.toContain(LOAD_ERROR);
      answer(FAIL);
      await flush(20);
      empty();
      expect(text(h)).toContain(LOAD_ERROR);
      expect(h.q('[data-kb-action="switch-chat"]')).not.toBeNull();
      click(h.q('[data-kb-retry]'));
      await flush(20);
      answer(FAIL);
      await flush(20);
      expect(text(h)).toContain(LOAD_ERROR);
      // Left and opened again: asked again, too.
      click(h.q('[data-view-back]'));
      await flush(20);
      click(h.q('[data-kb-category="c9"]'));
      await flush(20);
      answer({ body: { articles: [art('p1'), art('p2'), art('p3')], next_offset: null } });
      await flush(20);
      expect(rows(h)).toEqual(['p1', 'p2', 'p3']);
      expect(text(h)).not.toContain(LOAD_ERROR);
      expect(h.q('[data-kb-retry]')).toBeNull();
    });

    it(`${renderer}: one the server now says is empty is empty`, async () => {
      const { h } = help(renderer, [first], { more: (u) => (u.includes('/kb/articles?') ? { body: { articles: [], next_offset: null } } : undefined) });
      await flush(30);
      h.runtime.setTab('help');
      await flush(20);
      click(h.q('[data-kb-category="c9"]'));
      await flush(20);
      expect(text(h)).toContain(renderer === 't1' ? NONE : '۰ مقاله');
      expect(text(h)).not.toContain(LOAD_ERROR);
      expect(h.q('.wy-sk-group')).toBeNull();
    });
  }
});

describe('the search', () => {
  const many = list('s1', 's2', 's3', 's4', 's5', 's6', 's7');
  const field = (h: Harness) => h.q<HTMLInputElement>('.kb-search, [data-kb-search]')!;
  for (const renderer of RENDERERS) {
    it(`${renderer}: a search that failed is not "no answer"; the words stay, and Enter asks again`, async () => {
      let n = 0;
      const { h } = help(renderer, [many], {
        more: (u) => {
          if (!u.includes('/kb/search')) return undefined;
          n += 1;
          return n === 1 ? FAIL : { body: { results: n === 2 ? [] : [art('s3')] } };
        },
      });
      await flush(30);
      h.runtime.setTab('help');
      await flush(20);
      // What a screen reader is told (t2 says it in its results' own live line).
      const said = () => (renderer === 't2' ? h.body.querySelector('[role="status"]')!.textContent : Array.from(h.panel.children).filter((el) => el.className === 'sr-only' && el.getAttribute('role') === 'status').at(-1)!.textContent);
      const told = () => new Promise((r) => setTimeout(r, 90));
      typeInto(field(h), 'مرجوعی');
      const enter = () => field(h).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      enter();
      await flush(20);
      expect(text(h)).toContain(SEARCH_ERROR);
      expect(text(h)).not.toContain(ZERO);
      expect(field(h).value).toBe('مرجوعی');
      await told();
      expect(said()).toBe(SEARCH_ERROR);
      enter();
      await flush(20);
      expect(text(h)).toContain(ZERO);
      expect(text(h)).not.toContain(SEARCH_ERROR);
      await told();
      expect(said()).toBe(ZERO);
      typeInto(field(h), 'ارسال');
      enter();
      await flush(20);
      await told();
      expect(said()).toContain('۱ مقاله');
    });
  }

  it('default: the field keeps its focus and caret through the search\'s repaints, a composed word is not searched, Escape empties it before it closes the panel', async () => {
    const { h } = help('default', [many], { more: (u) => (u.includes('/kb/search') ? { body: { results: [art('s3')] } } : undefined) });
    const closing = vi.fn();
    h.panel.addEventListener('keydown', closing);
    // The panel takes the focus once, 300 ms after it opened.
    await new Promise((r) => setTimeout(r, 320));
    h.runtime.setTab('help');
    await flush(20);
    field(h).focus();
    const searches = () => h.fetches.filter((u) => u.includes('/kb/search')).length;
    const composing = new InputEvent('input', { bubbles: true, isComposing: true });
    field(h).value = 'م';
    field(h).dispatchEvent(composing);
    await new Promise((r) => setTimeout(r, 260));
    expect(searches()).toBe(0);
    typeInto(field(h), 'مرجوعی');
    field(h).setSelectionRange(2, 2);
    await new Promise((r) => setTimeout(r, 260));
    await flush(20);
    expect(searches()).toBe(1);
    expect(h.shadow.activeElement).toBe(field(h));
    expect(field(h).selectionStart).toBe(2);
    const escape = () => field(h).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    escape();
    await flush();
    expect(closing).not.toHaveBeenCalled();
    expect(field(h).value).toBe('');
    escape();
    expect(closing).toHaveBeenCalledTimes(1);
  });
});
