/**
 * What the renderers draw for the first impression (docs/visitor-widget/P1.md):
 * the topics in `default` / `intl` (home, empty thread) and on t1's home, the
 * help center's search field and states, the place in the queue in `default`
 * and t2, and t1's menu without a help center. The shipped files, hand-made
 * view-models; Core's part is tested with Core.
 *
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { boot, flush, resetWindow, typeInto } from './coreFeaturesHarness';

type Vm = Record<string, unknown>;
type Renderer = Record<'homeHtml' | 'emptyHtml' | 'kbHtml', (vm?: Vm) => string> & {
  skeletonHtml: (view: string, vm: Vm) => string;
  messagesHtml: (s: Vm, extra: unknown, view: Vm) => string;
  extend: (mod: unknown) => number;
};
interface Extras { placeHomeTopics?: (el: Element | null, topics: unknown[]) => void; placeQueue?: (el: Element | null, q: Vm | null) => void }

const read = (f: string) => readFileSync(`public/widget/${f}`, 'utf8');
const W = window as unknown as Record<string, unknown>;
const FA: Record<string, string> = {
  newTab: 'در زبانه‌ی تازه باز می‌شود', queuePlace: 'نوبت شما در صف: {n}', queuePlaceWait: 'نوبت شما در صف: {n}، حدود {min} دقیقه',
  routingInQueue: 'پیام شما در صف پشتیبانی قرار گرفت.', routingAllBusy: 'همه مشغول‌اند. شما در صف هستید.', noArticles: 'مقاله‌ای نیست',
  kbZeroResults: 'چیزی پیدا نشد', kbSwitchToChat: 'گفتگو',
};
const ENV = (config: Vm, locale: string) => ({ t: (k: string) => (locale === 'fa' ? FA[k] ?? k : k), config, locale, primaryColor: '#3B82F6' });

function make(id: 'default' | 't1' | 't2', config: Vm = {}, locale = 'fa'): Renderer {
  new Function(read(`presentation-${id}.js`)).call(window);
  return (W[`__gs_presentation_${id}`] as { create: (env: unknown) => Renderer }).create(ENV(config, locale));
}
/** The shipped extras, taken by their renderer: the module Core calls. */
function extras(id: 't1' | 't2', config: Vm = {}): { mod: Extras; r: Renderer } {
  const r = make(id, config);
  new Function(read(`presentation-${id}-x.js`)).call(window);
  expect(r.extend(W.__gs_mod_extras)).toBeGreaterThan(0);
  return { mod: W.__gs_mod_extras as Extras, r };
}
const draw = (html: string): HTMLElement => { const el = document.createElement('div'); el.innerHTML = html; return el; };

const TOPICS = [
  { label: 'تعرفه‌ها', icon: 'card' }, { label: 'رزرو جلسه', icon: 'clock', url: 'https://example.com/demo' },
];
const HOME: Vm = { rtl: true, isOnline: true, chatEnabled: true, kbEnabled: false, conversations: [], articles: [], categories: [] };
const topicsOf = (el: Element) => Array.from(el.querySelectorAll('[data-topic]')).map((b) => b.getAttribute('data-topic'));

beforeEach(() => { document.body.innerHTML = ''; });

describe('default / intl: the topics', () => {
  it('none: home, the empty thread and the skeletons are what they were', () => {
    const plain = make('default');
    for (const options of [{ csat: true }, { topics: [] }, { topics: null }]) {
      const r = make('default', { templateOptions: options });
      expect(r.homeHtml(HOME)).toBe(plain.homeHtml(HOME));
      expect(r.emptyHtml()).toBe(plain.emptyHtml());
      expect(r.skeletonHtml('home', { chatEnabled: true })).toBe(plain.skeletonHtml('home', { chatEnabled: true }));
    }
    expect(plain.homeHtml(HOME) + plain.emptyHtml()).not.toContain('wy-topic');
  });

  it('under home’s button and under the welcome, each a button Core answers', () => {
    const r = make('default', { templateOptions: { topics: TOPICS } });
    const home = draw(r.homeHtml(HOME));
    expect(topicsOf(home)).toEqual(['تعرفه‌ها', 'رزرو جلسه']);
    expect(home.querySelector('.wy-actions')!.nextElementSibling!.className).toBe('wy-topics');
    const empty = draw(r.emptyHtml());
    expect(topicsOf(empty)).toEqual(['تعرفه‌ها', 'رزرو جلسه']);
    for (const b of Array.from(empty.querySelectorAll('button'))) expect(b.type).toBe('button');
    // Only the one with a page says it opens elsewhere.
    expect(Array.from(empty.querySelectorAll('[data-topic]')).map((b) => b.querySelector('.sr-only')?.textContent ?? null)).toEqual([null, FA.newTab]);
  });

  it('never without a chat to start: chat off, or nobody to take one now', () => {
    const topics = { templateOptions: { topics: TOPICS } };
    expect(topicsOf(draw(make('default', topics).homeHtml({ ...HOME, chatEnabled: false })))).toEqual([]);
    const off = make('default', { ...topics, features: { chat: false } });
    expect(topicsOf(draw(off.homeHtml(HOME) + off.emptyHtml()))).toEqual([]);
    expect(make('default', topics).skeletonHtml('home', { chatEnabled: false })).not.toContain('data-topic');
  });

  it('four at most, as text, an unknown icon the speech bubble', () => {
    const x = '"><img src=x onerror=alert(1)>';
    const r = make('default', { templateOptions: { topics: [{ label: x, icon: 'constructor' }, { label: ' ' }, null, { label: 'b', icon: 'chat' }, { label: 'fifth' }] } });
    const el = draw(r.emptyHtml());
    expect(topicsOf(el)).toEqual([x, 'b']);
    expect(el.querySelector('img')).toBeNull();
    const [odd, chat] = Array.from(el.querySelectorAll('[data-topic] svg')).map((s) => s.innerHTML);
    expect(odd).toBe(chat);
  });

  it('the skeleton keeps their room, out of reach', () => {
    const box = draw(make('default', { templateOptions: { topics: TOPICS } }).skeletonHtml('home', { chatEnabled: true })).querySelector<HTMLElement>('.wy-topics')!;
    expect(box.style.visibility).toBe('hidden');
    expect(topicsOf(box)).toHaveLength(2);
  });
});

describe('t1: the topics on home (placeHomeTopics)', () => {
  const scroller = () => { document.body.innerHTML = '<div class="wy-home-scroll"><div class="cd"></div><div data-home-cards></div></div>'; return document.querySelector('.wy-home-scroll')!; };

  it('at the end of the scroller, before the home cards; again without a second set or a lost focus', () => {
    const { mod } = extras('t1');
    const el = scroller();
    mod.placeHomeTopics!(el, TOPICS);
    const box = el.querySelector('[data-home-topics]')!;
    expect(topicsOf(el)).toEqual(['تعرفه‌ها', 'رزرو جلسه']);
    expect(box.nextElementSibling!.hasAttribute('data-home-cards')).toBe(true);
    const chip = box.querySelector('button')!;
    chip.focus();
    mod.placeHomeTopics!(el, TOPICS);
    expect(document.activeElement).toBe(chip);
    expect(el.querySelectorAll('[data-home-topics]')).toHaveLength(1);
    expect(Array.from(box.querySelectorAll('button')).map((b) => b.querySelector('.sr-only')?.textContent ?? null)).toEqual([null, FA.newTab]);
    // The cards come later than the topics: still after them.
    el.querySelector('[data-home-cards]')!.remove();
    mod.placeHomeTopics!(el, TOPICS);
    expect(el.lastElementChild).toBe(box);
  });

  it('no topic takes them away; no scroller, nothing', () => {
    const { mod } = extras('t1');
    const el = scroller();
    mod.placeHomeTopics!(el, []);
    expect(el.children).toHaveLength(2);
    mod.placeHomeTopics!(el, TOPICS);
    mod.placeHomeTopics!(el, []);
    expect(el.querySelector('[data-home-topics]')).toBeNull();
    expect(() => mod.placeHomeTopics!(null, TOPICS)).not.toThrow();
  });

  it('a label is text', () => {
    const { mod } = extras('t1');
    const el = scroller();
    const x = '"><img src=x onerror=alert(1)>';
    mod.placeHomeTopics!(el, [{ label: x, icon: 'chat' }, null, { label: '' }]);
    expect(topicsOf(el)).toEqual([x]);
    expect(el.querySelector('img')).toBeNull();
  });
});

describe('the help center', () => {
  const articles = (n: number) => Array.from({ length: n }, (_, i) => ({ slug: `a${i}`, title: `Article ${i}` }));
  const field = (vm: Vm) => draw(make('default', { helpSearch: true }).kbHtml({ rtl: true, categories: [], results: [], ...vm })).querySelector<HTMLInputElement>('.kb-search');

  it('default: a search field from the seventh article on, and while a search is on', () => {
    expect(field({ state: 'list', articles: articles(6) })).toBeNull();
    expect(field({ state: 'list', articles: articles(7) })).not.toBeNull();
    for (const state of ['searching', 'results']) {
      const el = field({ state, articles: articles(2), query: 'a "b"' })!;
      expect(el.value).toBe('a "b"');
      expect(el.closest('.wy-scroll')).toBeNull();
    }
    // A plan without it: the list as it was.
    expect(draw(make('default').kbHtml({ rtl: true, categories: [], results: [], state: 'list', articles: articles(9) })).querySelector('.kb-search')).toBeNull();
    expect(field({ state: 'article', articles: articles(9), article: { title: 'x', contentHtml: '' } })).toBeNull();
  });

  // The field is drawn anew with each state: whoever types in it types on.
  it('default: the field keeps the focus and the caret while a search runs, and when it is emptied', async () => {
    resetWindow();
    const h = boot({ renderer: 'default', config: { helpSearch: true }, kb: { articles: articles(7) }, kbSearch: { abc: articles(1) }, holdKbSearch: true });
    try {
      h.runtime.setTab('help');
      // Past the open's own parking of the focus (jsdom lays nothing out: on the panel).
      await new Promise((r) => setTimeout(r, 400));
      await flush();
      const input = () => h.q<HTMLInputElement>('.kb-search')!;
      const first = input();
      first.focus();
      typeInto(first, 'abc');
      first.setSelectionRange(1, 1);
      await new Promise((r) => setTimeout(r, 260));
      expect(h.lastCall('kbHtml')![0]).toMatchObject({ state: 'searching' });
      expect(input()).not.toBe(first);
      expect(h.shadow.activeElement).toBe(input());
      expect(input().selectionStart).toBe(1);
      typeInto(input(), '');
      expect(h.lastCall('kbHtml')![0]).toMatchObject({ state: 'list' });
      expect(h.shadow.activeElement).toBe(input());
    } finally { h.releaseKbSearch(); await flush(); resetWindow(); }
  });

  // A failed load, a failed search and an empty help center are three things
  // (Core's `emptyText`), with a way to the team unless there is no chat.
  it.each(['default', 't1', 't2'] as const)('%s: says what Core says of a failure, and offers the chat', (id) => {
    const r = make(id);
    const vm = { rtl: true, categories: [], articles: [], results: [], query: '' };
    for (const state of ['list', 'results']) {
      const failed = draw(r.kbHtml({ ...vm, state, emptyText: 'FAILED <b>' }));
      expect(failed.textContent).toContain('FAILED <b>');
      expect(failed.textContent).not.toContain(state === 'list' ? FA.noArticles : FA.kbZeroResults);
      expect(failed.querySelector('[data-kb-action="switch-chat"]'), state).not.toBeNull();
      expect(draw(r.kbHtml({ ...vm, state, emptyText: 'FAILED', hideChatCta: true })).querySelector('[data-kb-action="switch-chat"]')).toBeNull();
    }
    expect(draw(r.kbHtml({ ...vm, state: 'list' })).textContent).toContain(FA.noArticles);
    expect(draw(r.kbHtml({ ...vm, state: 'results' })).textContent).toContain(FA.kbZeroResults);
  });

  it('t1: `kb-none` on the panel takes Help out of the menu, in all four styles', () => {
    const style = document.createElement('style');
    style.textContent = read('presentation-t1.css');
    document.head.appendChild(style);
    try {
      for (const navStyle of ['va', 'vb', 'vc', 'vd']) {
        const home = make('t1', { templateOptions: { navStyle } }).homeHtml(HOME);
        expect(home).toContain(`wy-tabs ${navStyle}`);
        for (const none of [false, true]) {
          document.body.innerHTML = `<div class="panel${none ? ' kb-none' : ''}">${home}</div>`;
          const shown = Array.from(document.querySelectorAll('.wy-tab')).filter((t) => getComputedStyle(t).display !== 'none');
          expect(shown.map((t) => t.getAttribute('data-view')), navStyle).toEqual(none ? ['home', 'chat'] : ['home', 'chat', 'help']);
        }
      }
    } finally { style.remove(); }
  });
});

describe('the place in the queue', () => {
  const line = (reason?: string): Vm => ({
    __id: 'q1', sender: 'operator', senderType: 'system', body: 'x', time: new Date().toISOString(), metadata: { kind: 'routing_in_queue', ...(reason ? { reason } : {}) },
  });
  const note = (body: string): Vm => ({ __id: body, sender: 'visitor', senderType: 'contact', body, time: new Date().toISOString() });

  it('default: under the queued line Core names, in the visitor’s digits; without it, the line as it was', () => {
    const r = make('default');
    const s = { messages: [line(), note('hi')] };
    const place = (queue: Vm | null) => draw(r.messagesHtml(s, '', { queue })).querySelector('.msg-system-pill .wy-queue')?.textContent ?? null;
    expect(place({ at: 0, position: 12, waitMinutes: 3, away: false })).toBe('نوبت شما در صف: ۱۲، حدود ۳ دقیقه');
    expect(place({ at: 0, position: 2, waitMinutes: null, away: false })).toBe('نوبت شما در صف: ۲');
    expect(place({ at: 0, position: 2, waitMinutes: 3, away: true })).toBe('نوبت شما در صف: ۲');
    for (const none of [null, { at: 1, position: 2 }, { at: 0, position: 0 }]) {
      expect(r.messagesHtml(s, '', { queue: none })).toBe(r.messagesHtml(s, '', {}));
    }
  });

  it('t2: under the thread’s last queued line, kept in step, taken away when there is none', () => {
    const { mod, r } = extras('t2');
    document.body.innerHTML = r.messagesHtml({ messages: [line(), note('hi'), line('all_busy'), note('yo')] }, '', {});
    const thread = document.body;
    const pills = () => Array.from(thread.querySelectorAll('.msg-system-pill'));
    const row = () => thread.querySelector('[data-queue-place]');
    mod.placeQueue!(thread, { position: 3, waitMinutes: 5, away: false });
    expect(row()!.textContent).toBe('نوبت شما در صف: ۳، حدود ۵ دقیقه');
    expect(row()!.previousElementSibling).toBe(pills()[1].parentElement);
    const kept = row();
    mod.placeQueue!(thread, { position: 2, waitMinutes: 5, away: true });
    expect(row()).toBe(kept);
    expect(thread.querySelectorAll('[data-queue-place]')).toHaveLength(1);
    expect(kept!.textContent).toBe('نوبت شما در صف: ۲');
    mod.placeQueue!(thread, null);
    expect(row()).toBeNull();
    // A thread without the line, or no thread: nothing drawn.
    document.body.innerHTML = r.messagesHtml({ messages: [note('hi')] }, '', {});
    mod.placeQueue!(thread, { position: 3, waitMinutes: 5, away: false });
    expect(row()).toBeNull();
    expect(() => mod.placeQueue!(null, null)).not.toThrow();
  });

  it('t2: without the words (an older runtime) nothing is drawn', () => {
    const r = make('t2', {}, 'en');
    new Function(read('presentation-t2-x.js')).call(window);
    r.extend(W.__gs_mod_extras);
    document.body.innerHTML = r.messagesHtml({ messages: [line()] }, '', {});
    (W.__gs_mod_extras as Extras).placeQueue!(document.body, { position: 3, waitMinutes: 5, away: false });
    expect(document.querySelector('[data-queue-place]')).toBeNull();
  });
});

// The extras are looked at before the renderer takes them, and a thread whose
// markup did not change is not painted again: both used to lose these.
describe('with the shipped runtime', () => {
  it('t1: the topics are on home once the late pack is in, where the workspace asked for them', async () => {
    resetWindow();
    const h = boot({ renderer: 't1', config: { templateOptions: { topics: TOPICS, homeTopics: true } } });
    try {
      h.runtime.setTab('home');
      await flush(40);
      await new Promise((r) => setTimeout(r, 400));
      expect(topicsOf(h.q('.wy-home-scroll')!)).toEqual(['تعرفه‌ها', 'رزرو جلسه']);
      expect(h.shadow.querySelectorAll('[data-home-topics]')).toHaveLength(1);
    } finally { resetWindow(); }
  });

  it('t2: the place comes with the server’s answer, under a thread already painted', async () => {
    resetWindow();
    const at = new Date().toISOString();
    const h = boot({
      renderer: 't2', config: { templateOptions: { queuePlace: true } }, hint: { tab: 'chat', conversationId: 'c1' },
      conversations: [{ id: 'c1', status: 'open' }] as never,
      history: { c1: [{ id: 'm1', role: 'system', sender_type: 'system', text: 'x', time: at, created_at: at, metadata: { kind: 'routing_in_queue' } }] },
      api: (url) => (url.includes('/api/widget/queue') ? { status: 200, body: { position: 2, wait_minutes: 3 } } : undefined),
    });
    try {
      await flush(40);
      await new Promise((r) => setTimeout(r, 400));
      expect(h.fetches.filter((u) => u.includes('/api/widget/queue'))).toHaveLength(1);
      const row = h.q('[data-queue-place]')!;
      expect(row.textContent).toMatch(/[2۲].*[3۳]/);
      expect(row.previousElementSibling!.querySelector('.msg-system-pill')).not.toBeNull();
    } finally { resetWindow(); }
  });
});
